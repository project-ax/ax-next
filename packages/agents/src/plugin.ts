import { applyPolicy, builtinPolicy, loadPolicy, type ModelPolicy } from './model-policy.js';
import {
  makeAgentContext,
  PluginError,
  type AgentContext,
  type HookBus,
  type Plugin,
} from '@ax/core';
import { sql, type Kysely } from 'kysely';
import { checkAccess, isAgentOwner, isAxAccount, type AclDeps } from './acl.js';
import { snapshotNewlyAttachedConnectors } from './connector-snapshot.js';
import {
  CONNECTOR_CLEANUP_KEY,
  dropDanglingConnectorIds,
  makeConnectorDeletedHandler,
} from './connector-cleanup.js';
import { convertLegacyConnectorDefaults } from './legacy-default-conversion.js';
import { createMoveStore } from './moves/store.js';
import { startSharedSkillsMove, type SharedSkillsMove } from './shared-skills-move.js';
import { listAuthoredSkills } from './authored-skills.js';
import { projectAuthoredBundle } from './authored-caps.js';
import { registerAdminAgentRoutes } from './admin-routes.js';
import { runAgentsMigration, type AgentsDatabase } from './migrations.js';
import {
  createAgentStore,
  resolveAllowedModels,
  validateCreateInput,
  validateConnectorId,
  validateUpdatePatch,
  type AgentStore,
} from './store.js';
import { randomBytes } from 'node:crypto';
import { createIdentityService } from './identity/service.js';
import { createIdentityStore } from './identity/store.js';
import { registerIdentityTools } from './identity/tools.js';
import { createSharingService } from './sharing/service.js';
import { createSharingStore } from './sharing/store.js';
import {
  AGENTS_IDENTITY_COMPLETE_BOOTSTRAP_HOOK,
  AGENTS_IDENTITY_GET_HOOK,
  AGENTS_IDENTITY_SELF_CHANGES_FOR_USER_HOOK,
  AGENTS_IDENTITY_SET_HOOK,
  CanManageRoutinesInputSchema,
  GetDisplayNameInputSchema,
  GetDisplayNameOutputSchema,
  CanManageRoutinesOutputSchema,
  CanManageWebhookTokenInputSchema,
  CanManageWebhookTokenOutputSchema,
  AgentsResolveAuthoredSkillsOutputSchema,
  IdentityCompleteBootstrapOutputSchema,
  IdentityGetOutputSchema,
  IdentitySelfChangesForUserOutputSchema,
  IdentitySetOutputSchema,
  ResolveOutputSchema,
} from './types.js';
import type {
  Actor,
  Agent,
  AgentsConfig,
  AgentsCreatedEvent,
  AgentsDeletedEvent,
  AgentsListAuthoredSkillsInput,
  AgentsListAuthoredSkillsOutput,
  AgentsResolveAuthoredSkillsInput,
  AgentsResolveAuthoredSkillsOutput,
  AgentsResolvedEvent,
  AgentsWebhookTokenRotatedEvent,
  AttachConnectorInput,
  AttachConnectorOutput,
  AuthoredResolvedSkill,
  AgentIdentityRecord,
  CanManageConnectorsInput,
  CanManageConnectorsOutput,
  CanSetSharedCredentialInput,
  CanSetSharedCredentialOutput,
  CreateInput,
  CreateOutput,
  DeleteInput,
  DeleteOutput,
  DetachConnectorInput,
  DetachConnectorOutput,
  EnsureWebhookTokenInput,
  EnsureWebhookTokenOutput,
  IdentityCompleteBootstrapOutput,
  IdentitySelfChangesForUserOutput,
  IdentitySetOutput,
  ListForUserInput,
  ListForUserOutput,
  ListPersonalOwnersInput,
  ListPersonalOwnersOutput,
  ResolveByWebhookTokenInput,
  ResolveByWebhookTokenOutput,
  ResolveInput,
  ResolveOutput,
  RotateWebhookTokenInput,
  RotateWebhookTokenOutput,
  SkillAttachment,
  UpdateInput,
  UpdateOutput,
} from './types.js';

const PLUGIN_NAME = '@ax/agents';

// ---------------------------------------------------------------------------
// @ax/agents plugin
//
// Registers the `agents:*` service hooks. The ACL gate
// (`checkAccess`) runs on every `agents:resolve`; create/update/delete
// each enforce their own ownership rules inline before persisting.
//
// TASK-989: also the only store of an agent's identity, soul, its people's
// Instructions and its onboarding state (`agents:identity:*`, identity/).
// Every write is scanned through `identity:scan` (fail closed) and announces
// `system-prompt:augment-changed`.
//
// Manifest decisions:
//   - `calls: ['database:get-instance']` is the ONLY hard dep. We DO NOT
//     declare `teams:is-member` because @ax/core's `verifyCalls` enforces
//     hard presence; declaring it would force every deployment to load
//     @ax/teams. The team branch of `checkAccess` calls the hook via
//     try/catch and degrades to deny when it isn't loaded.
//   - TASK-1246: `auth:get-user` is an `optionalCalls` entry: the `everyone`
//     audience admits AX accounts, and only the auth plugin knows them.
//     Without it, `everyone` admits only an agent's owners (acl.ts).
//   - We FIRE `agents:resolved` (subscriber hook). Per the auth/http-server
//     pattern, `subscribes` lists what this plugin LISTENS to — observers
//     subscribe at their end. We listen to nothing.
// ---------------------------------------------------------------------------

const RESET_CLEANUP_KEY = `${PLUGIN_NAME}/bootstrap-reset-cleanup`;

/**
 * How long `agents:delete` waits on one `agents:deleted` subscriber before it
 * moves on to the next. The slowest legitimate one is the Filestore reclaim pod
 * (`activeDeadlineSeconds` 120 in @ax/sandbox-k8s, plus create and poll), so this
 * sits just above that: a healthy delete is never cut short, a wedged one is
 * bounded.
 */
export const AGENTS_DELETED_SUBSCRIBER_TIMEOUT_MS = 150_000;

export function createAgentsPlugin(config: AgentsConfig = {}): Plugin {
  let db: Kysely<AgentsDatabase> | undefined;
  // store ref is kept for shutdown symmetry only; the actual closure
  // capture is `localStore` inside init(). Prefixed with `_` so lint
  // doesn't flag it; re-init reassigns it via init().
  let _store: AgentStore | undefined;
  let busRef: HookBus | undefined;
  let sharedSkillsMove: SharedSkillsMove | undefined;
  const allowedModels = resolveAllowedModels(config.allowedModels);
  const bootPolicy = builtinPolicy(allowedModels);
  const deletedSubscriberTimeoutMs =
    config.deletedSubscriberTimeoutMs ?? AGENTS_DELETED_SUBSCRIBER_TIMEOUT_MS;
  const unregisterRoutes: Array<() => void> = [];

  return {
    manifest: {
      name: PLUGIN_NAME,
      version: '0.0.0',
      registers: [
        'agents:resolve',
        'agents:list-for-user',
        'agents:create',
        'agents:update',
        'agents:delete',
        'agents:resolve-by-webhook-token',
        'agents:rotate-webhook-token',
        'agents:ensure-webhook-token',
        'agents:can-manage-webhook-token',
        'agents:any-attached-to-skill',
        'agents:set-skill-attachments',
        'agents:attach-connector',
        'agents:detach-connector',
        'agents:can-manage-routines',
        'agents:can-manage-connectors',
        'agents:can-set-shared-credential',
        'agents:list-ids',
        'agents:get-display-name',
        'agents:list-personal-owners',
        'agents:list-authored-skills',
        'agents:resolve-authored-skills',
        // TASK-989 — identity, soul, Instructions and onboarding state, and
        // the agent's own two host tools (identity/tools.ts).
        'agents:identity:get',
        'agents:identity:set',
        'agents:identity:complete-bootstrap',
        // TASK-990 — a person's personal agents' recent changes to themselves
        // (Today's FYI rows; channel-web's GET /api/workspace/self-changes).
        'agents:identity:self-changes-for-user',
        'tool:execute:update_identity',
        'tool:execute:complete_bootstrap',
      ],
      // database:get-instance is hard. http:register-route + auth:require-user
      // are hard NOW because we mount admin routes; the plugin won't boot
      // without @ax/http-server + @ax/auth. teams:is-member stays graceful
      // (handled inside checkAccess via try/catch) and intentionally NOT
      // declared.
      calls: ['database:get-instance', 'http:register-route', 'auth:require-user'],
      // Soft deps used via hasService by the authored-skill discovery hooks
      // (agents:list-authored-skills + agents:resolve-authored-skills). TASK-74:
      // these read the @ax/skills DB store (skills:list-authored), the one
      // place authored skills live. A preset that strips @ax/skills degrades
      // to no authored skills (the safe default).
      optionalCalls: [
        {
          // GET /admin/agents surfaces team agents the user belongs to by
          // resolving the user's teamIds here. teams:list-for-user is
          // k8s-preset-only; a preset without @ax/teams degrades the list to
          // the user's personal agents (owner_type='user' rows only).
          hook: 'teams:list-for-user',
          degradation:
            'team agents the user belongs to are omitted from GET /admin/agents (personal agents only)',
        },
        {
          hook: 'skills:list-authored',
          degradation: 'authored-skill discovery is skipped (no skills store)',
        },
        {
          // The one-time move to shared skills (shared-skills-move.ts).
          hook: 'skills:move-to-shared',
          degradation:
            'skills and connectors from before shared skills are not moved (nothing to move without @ax/skills)',
        },
        {
          hook: 'connectors:resolve',
          degradation:
            "a newly attached connector cannot copy its per-tool defaults, and an agent keeps none of the connectors a skill brought it",
        },
        // TASK-809 — the attach-time seed for an OAuth connector's tools asks
        // `connectors:describe-tools` (@ax/mcp-client). That hook is deliberately
        // NOT declared here, neither in `calls` nor in `optionalCalls`:
        // @ax/mcp-client calls `agents:resolve`, so a declared edge would close a
        // plugin call-graph cycle (agents -> mcp-client -> agents) and bootstrap
        // would refuse every preset that loads both. It is `bus.hasService`-
        // guarded at call time (see connector-snapshot.ts); without it the tools
        // simply start at Ask first.
        {
          hook: 'tool-policy:snapshot-connector-for-agent',
          degradation:
            "a newly attached connector does not copy its per-tool defaults; the agent follows the connector's live defaults instead (a later loosening by the connector's editor then applies to it too)",
        },
        {
          // TASK-808 — transitional: the boot-time conversion of legacy
          // connector defaults into explicit attachments reads + clears the
          // retired flag through these two.
          hook: 'connectors:list-legacy-defaults',
          degradation:
            'legacy connector defaults are not converted into attachments (nothing to convert without @ax/connectors)',
        },
        {
          hook: 'connectors:clear-legacy-default',
          degradation:
            'a converted legacy connector default keeps its flag, so the (idempotent) conversion re-runs on the next boot',
        },
        {
          // Slice 2b — the boot sweep asks which attached/excluded connector ids
          // still exist. Subscribing to `connectors:deleted` is not a graph edge;
          // this call is the existing agents -> connectors direction.
          hook: 'connectors:live-ids',
          degradation:
            'a connector id deleted while the host was down stays on the agents that had it (the delete event itself still detaches it when it arrives)',
        },
        {
          hook: 'models:get-policy',
          degradation:
            "the model allow-list, the Default model and the runner rule fall back to the built-in list (today's behaviour)",
        },
        {
          // TASK-989 — registered by @ax/validator-identity, which both
          // production assemblies load. Optional only so a harness without it
          // still boots: every write then fails CLOSED at call time.
          hook: 'identity:scan',
          degradation:
            'every identity, soul and Instructions write is refused (fail closed): nothing can be saved without the content check',
        },
        {
          // TASK-989 — the tool catalog (@ax/mcp-client's dispatcher, which
          // calls nothing, so this edge closes no cycle). Optional so the
          // many harnesses that boot @ax/agents without a catalog still boot.
          hook: 'tool:register',
          degradation:
            'update_identity and complete_bootstrap are not offered to agents; their tool:execute services still answer',
        },
        {
          // TASK-1214 — GET /admin/agents/tools (the agent form's tool picker)
          // reads the catalog's names. Same producer as tool:register above
          // (@ax/tool-dispatcher, which calls nothing), so no cycle.
          hook: 'tool:list',
          degradation:
            "GET /admin/agents/tools answers 503, so the agent form can't offer tools to pick and leaves each agent's tool list as it is; while it's missing, Settings can't create a new agent with tools or change an agent's tool list",
        },
        {
          // TASK-1246 — an agent shared with 'everyone' admits every AX
          // account, and only the auth plugin can say an id is one (acl.ts
          // `isAxAccount`). Optional, not `calls`: many harnesses boot this
          // plugin with only auth:require-user stubbed. @ax/auth-better calls
          // only the database, http-server and credentials, so no cycle; the
          // k8s preset test pins that it is loaded in production.
          hook: 'auth:get-user',
          degradation:
            "the 'everyone' audience admits only an agent's owners, and sharing writes that name a person answer 503 (nothing can check the person is an AX account)",
        },
      ],
      subscribes: ['bootstrap:reset-cleanup', 'connectors:deleted'],
    },

    async init({ bus }) {
      busRef = bus;
      const initCtx = makeAgentContext({
        sessionId: 'init',
        agentId: PLUGIN_NAME,
        userId: 'system',
      });

      const { db: shared } = await bus.call<unknown, { db: Kysely<unknown> }>(
        'database:get-instance',
        initCtx,
        {},
      );
      db = shared as Kysely<AgentsDatabase>;
      await runAgentsMigration(db);
      const localStore = createAgentStore(db);
      _store = localStore;
      // TASK-1246 — the owner and list-member rows `checkAccess` reads, and
      // the owner check every settings write makes (`isAgentOwner`).
      const sharing = createSharingStore(db);
      const callerFacts = sharing.callerFacts;
      const aclDeps: AclDeps = { callerFacts };

      bus.registerService<ResolveInput, ResolveOutput>(
        'agents:resolve',
        PLUGIN_NAME,
        async (ctx, input) => resolveAgent(localStore, bus, ctx, input, bootPolicy, aclDeps),
        { returns: ResolveOutputSchema },
      );

      bus.registerService<ListForUserInput, ListForUserOutput>(
        'agents:list-for-user',
        PLUGIN_NAME,
        async (ctx, input) => listForUser(localStore, bus, ctx, input),
      );

      bus.registerService<CreateInput, CreateOutput>(
        'agents:create',
        PLUGIN_NAME,
        async (ctx, input) =>
          createAgent(localStore, bus, ctx, input, { policy: await loadPolicy(bus, ctx, bootPolicy) }),
      );

      bus.registerService<UpdateInput, UpdateOutput>(
        'agents:update',
        PLUGIN_NAME,
        async (ctx, input) =>
          updateAgent(localStore, bus, ctx, input, {
            policy: await loadPolicy(bus, ctx, bootPolicy),
            callerFacts,
          }),
      );

      bus.registerService<DeleteInput, DeleteOutput>(
        'agents:delete',
        PLUGIN_NAME,
        async (ctx, input) =>
          deleteAgent(localStore, bus, ctx, input, { deletedSubscriberTimeoutMs }),
      );

      bus.registerService<ResolveByWebhookTokenInput, ResolveByWebhookTokenOutput>(
        'agents:resolve-by-webhook-token',
        PLUGIN_NAME,
        async (_ctx, input) => {
          if (typeof input.token !== 'string' || input.token.length === 0) {
            return null;
          }
          const agent = await localStore.getByWebhookToken(input.token);
          if (agent === null) return null;
          return { agent };
        },
      );

      bus.registerService<RotateWebhookTokenInput, RotateWebhookTokenOutput>(
        'agents:rotate-webhook-token',
        PLUGIN_NAME,
        async (ctx, input) => {
          const existing = await localStore.getById(input.agentId);
          if (existing === null) {
            throw new PluginError({
              code: 'not-found',
              plugin: PLUGIN_NAME,
              hookName: 'agents:rotate-webhook-token',
              message: `agent '${input.agentId}' not found`,
            });
          }
          if (!(await webhookTokenAllowed(existing, bus, ctx, input.actor, callerFacts))) {
            throw new PluginError({
              code: 'forbidden',
              plugin: PLUGIN_NAME,
              hookName: 'agents:rotate-webhook-token',
              message: `forbidden: actor '${input.actor.userId}' cannot rotate webhook token for agent '${input.agentId}'`,
            });
          }
          const token = randomBytes(32).toString('base64url');
          await localStore.setWebhookToken(input.agentId, token);
          // Fire subscriber event so that callers (e.g., @ax/routines) can
          // re-bind webhook routes for this agent. Payload is opaque —
          // agentId only, never the token itself. Subscriber failures are
          // isolated by HookBus.fire (logged, not propagated).
          const rotatedEvent: AgentsWebhookTokenRotatedEvent = { agentId: input.agentId };
          await bus.fire('agents:webhook-token-rotated', ctx, rotatedEvent);
          return { token };
        },
      );

      bus.registerService<EnsureWebhookTokenInput, EnsureWebhookTokenOutput>(
        'agents:ensure-webhook-token',
        PLUGIN_NAME,
        async (ctx, input) => {
          const existing = await localStore.getById(input.agentId);
          if (existing === null) {
            throw new PluginError({
              code: 'not-found',
              plugin: PLUGIN_NAME,
              hookName: 'agents:ensure-webhook-token',
              message: `agent '${input.agentId}' not found`,
            });
          }
          // Same authority as token rotation: ensure is also the token's READ path.
          if (!(await webhookTokenAllowed(existing, bus, ctx, input.actor, callerFacts))) {
            throw new PluginError({
              code: 'forbidden',
              plugin: PLUGIN_NAME,
              hookName: 'agents:ensure-webhook-token',
              message: `forbidden: actor '${input.actor.userId}' cannot access webhook token for agent '${input.agentId}'`,
            });
          }
          // Return existing token if present; generate a new one if null.
          const currentToken = await localStore.getWebhookToken(input.agentId);
          if (typeof currentToken === 'string' && currentToken.length > 0) {
            return { token: currentToken };
          }
          const token = randomBytes(32).toString('base64url');
          await localStore.setWebhookToken(input.agentId, token);
          return { token };
        },
      );

      // TASK-1246 — the predicate the two token hooks above enforce
      // ({@link webhookTokenAllowed}), exposed so the routine receiver's access
      // read answers exactly what `ensure` will do. Not
      // agents:can-manage-connectors: that one also says yes to a personal
      // agent's co-owners, who are refused the token. `false` for anyone the
      // token hooks refuse; a missing agent is `not-found`.
      bus.registerService(
        'agents:can-manage-webhook-token',
        PLUGIN_NAME,
        async (ctx, raw) => {
          const input = CanManageWebhookTokenInputSchema.parse(raw);
          const existing = await getForConnectorEdit(
            localStore,
            input.agentId,
            'agents:can-manage-webhook-token',
          );
          return {
            allowed: await webhookTokenAllowed(existing, bus, ctx, input.actor, callerFacts),
          };
        },
        { returns: CanManageWebhookTokenOutputSchema },
      );

      bus.registerService<{ skillId: string }, { attached: boolean }>(
        'agents:any-attached-to-skill',
        PLUGIN_NAME,
        async (_ctx, input) => ({
          attached: await localStore.anyAttachedToSkill(input.skillId),
        }),
      );

      // Read-only enumeration of agent ids. The @ax/routines tick loop
      // calls this to drive lazy materialization of default-sourced
      // per-agent rows. Background-loop caller, not user-facing — no ACL
      // filtering. See I-R10 + I-R11 in the defaults-routines-half plan.
      bus.registerService<Record<string, never>, { agentIds: string[] }>(
        'agents:list-ids',
        PLUGIN_NAME,
        async () => ({ agentIds: await localStore.listAllIds() }),
      );

      // HOST-ONLY (never in ipc-core ACTIONS, never an HTTP route): any
      // agent's display name, no ACL. Artifacts label shared items with it.
      bus.registerService('agents:get-display-name', PLUGIN_NAME, async (_ctx, raw) => {
        const input = GetDisplayNameInputSchema.parse(raw);
        const agent = await localStore.getById(input.agentId);
        if (agent === null) {
          throw new PluginError({
            code: 'not-found',
            plugin: PLUGIN_NAME,
            hookName: 'agents:get-display-name',
            message: `agent '${input.agentId}' not found`,
          });
        }
        return { displayName: agent.displayName };
      }, { returns: GetDisplayNameOutputSchema });

      // Personal-agent enumeration with owners. Backs the
      // @ax/routines tick loop's defaults-materialize step — it must
      // stamp each materialized routine with the agent owner's user id
      // so that `agents:resolve` (called from fire.ts) finds a real
      // user. Team agents are deliberately excluded; routing a default
      // fire under a team is a policy question, not a lookup.
      bus.registerService<ListPersonalOwnersInput, ListPersonalOwnersOutput>(
        'agents:list-personal-owners',
        PLUGIN_NAME,
        async () => ({ agents: await localStore.listPersonalAgentOwners() }),
      );

      bus.registerService<
        { actor: Actor; agentId: string; attachments: SkillAttachment[] },
        { agent: Agent }
      >(
        'agents:set-skill-attachments',
        PLUGIN_NAME,
        async (ctx, input) => {
          const existing = await localStore.getById(input.agentId);
          if (existing === null) {
            throw new PluginError({
              code: 'not-found',
              plugin: PLUGIN_NAME,
              message: `agent '${input.agentId}' not found`,
            });
          }
          // ACL: same as agents:update — one of its owners, or an admin.
          await assertWriteAllowed(existing, bus, ctx, input.actor, callerFacts);
          const updated = await localStore.setSkillAttachments(
            input.agentId,
            input.attachments,
          );
          return { agent: updated };
        },
      );

      // TASK-739 — attach ONE connector. Order: id shape → agent exists →
      // ownership ACL → owner-or-admin (TASK-798) → one row-locked
      // read-modify-write (append if absent, drop from exclusions). No keyMode
      // guard since TASK-827.
      bus.registerService<AttachConnectorInput, AttachConnectorOutput>(
        'agents:attach-connector',
        PLUGIN_NAME,
        async (ctx, input) => {
          const connectorId = validateConnectorId(input.connectorId);
          const existing = await getForConnectorEdit(
            localStore,
            input.agentId,
            'agents:attach-connector',
          );
          await assertWriteAllowed(existing, bus, ctx, input.actor, callerFacts);
          // TASK-798 — on a team agent whatever is attached reaches every
          // member's runs, so only its owner (a team admin) or a workspace admin
          // may attach. This one check also covers TASK-765's "a member must not
          // undo the owner's exclusion": attaching drops the id from
          // `connectorExclusions`, and only someone who may exclude gets here.
          await assertConnectorsManageAllowed(
            existing,
            bus,
            ctx,
            input.actor,
            callerFacts,
            'agents:attach-connector',
          );
          // TASK-827 — no keyMode guard: a shared-key (workspace) connector is
          // one anyone may add to their own agent. Who may READ its shared key
          // is decided at read time (credentials:authorize-global:account,
          // TASK-697: an admin-owned shared definition only).
          const out = await localStore.attachConnector(input.agentId, connectorId);
          // TASK-737's snapshot-on-attach, on THIS path too: a newly attached
          // connector copies its per-tool defaults. Only when the id is new to
          // the attachment list — re-copying an existing attachment would
          // overwrite the attach-time copy with today's (maybe looser) default.
          await snapshotNewlyAttachedConnectors(bus, ctx, {
            agentId: input.agentId,
            before: existing.connectorAttachments,
            after: out.agent.connectorAttachments,
            resolveAs: existing.ownerType === 'user' ? existing.ownerId : input.actor.userId,
            actorId: input.actor.userId,
          });
          return out;
        },
      );

      // TASK-739 — detach ONE connector; `exclude` also hides it from the
      // agent's other source (a legacy-owned connector — TASK-808 retired
      // connector defaults). On a team agent either one changes
      // what every member's runs reach, so both are the owner's (a team
      // admin's) or a workspace admin's call — TASK-765 for an exclusion,
      // widened to every detach by TASK-798. One check, below.
      bus.registerService<DetachConnectorInput, DetachConnectorOutput>(
        'agents:detach-connector',
        PLUGIN_NAME,
        async (ctx, input) => {
          const connectorId = validateConnectorId(input.connectorId);
          const existing = await getForConnectorEdit(
            localStore,
            input.agentId,
            'agents:detach-connector',
          );
          await assertWriteAllowed(existing, bus, ctx, input.actor, callerFacts);
          await assertConnectorsManageAllowed(
            existing,
            bus,
            ctx,
            input.actor,
            callerFacts,
            'agents:detach-connector',
          );
          return localStore.detachConnector(
            input.agentId,
            connectorId,
            input.exclude === true,
          );
        },
      );

      // Routine authority comes from the authenticated context. Workspace-admin
      // status alone never grants another person's execution identity.
      bus.registerService('agents:can-manage-routines', PLUGIN_NAME, async (ctx, raw) => {
        const input = CanManageRoutinesInputSchema.parse(raw);
        const agent = await getForConnectorEdit(localStore, input.agentId, 'agents:can-manage-routines');
        return routinesManageAllowed(agent, bus, ctx);
      }, { returns: CanManageRoutinesOutputSchema });

      // TASK-765 / TASK-798 — may this actor change this agent's connectors
      // (attach, detach, exclude)? On a personal agent: its owners (TASK-1246:
      // the creator and co-owners). Signing in ON a team agent is a narrower
      // question since TASK-813 — agents:can-set-shared-credential, below.
      // The predicate the hooks above enforce, exposed so a caller
      // shows the affordance only to someone it will work for. An actor who
      // can't reach the agent at all gets `false`, not an error; a missing
      // agent is `not-found`. (TASK-803: renamed from its TASK-765 name,
      // which was about exclusions only, now the question is wider.)
      bus.registerService<CanManageConnectorsInput, CanManageConnectorsOutput>(
        'agents:can-manage-connectors',
        PLUGIN_NAME,
        async (ctx, input) => {
          const existing = await getForConnectorEdit(
            localStore,
            input.agentId,
            'agents:can-manage-connectors',
          );
          try {
            await assertWriteAllowed(existing, bus, ctx, input.actor, callerFacts);
          } catch (err) {
            if (err instanceof PluginError && err.code === 'forbidden') {
              return { allowed: false };
            }
            throw err;
          }
          return {
            allowed: await connectorsManageAllowed(existing, bus, ctx, input.actor, callerFacts),
          };
        },
      );

      // TASK-813 — may this actor choose the SHARED credential on this agent:
      // start an OAuth sign-in ON it (@ax/mcp-oauth) or save an agent-scope
      // ("team") key? The sign-in or key stored on a team agent is the account
      // every member's runs act as, so choosing it belongs to the team's
      // admins — not to a workspace admin, who may still add or remove the
      // agent's connectors (agents:can-manage-connectors) but does not get to
      // decide whose account the whole team acts as. `false` (not an error) for
      // an actor who can't reach the agent; `not-found` for a missing agent.
      bus.registerService<CanSetSharedCredentialInput, CanSetSharedCredentialOutput>(
        'agents:can-set-shared-credential',
        PLUGIN_NAME,
        async (ctx, input) => {
          const existing = await getForConnectorEdit(
            localStore,
            input.agentId,
            'agents:can-set-shared-credential',
          );
          try {
            await assertWriteAllowed(existing, bus, ctx, input.actor, callerFacts);
          } catch (err) {
            if (err instanceof PluginError && err.code === 'forbidden') {
              return { allowed: false };
            }
            throw err;
          }
          return { allowed: await sharedCredentialSetAllowed(existing, bus, ctx, input.actor) };
        },
      );

      // Read-side hook for the "promote authored skill" Phase E flow. Reads the
      // agent's self-authored skill drafts from the @ax/skills DB store
      // (skills:list-authored, a hasService-guarded soft dep). Personal agents
      // only: a team agent has no single owner to look its drafts up under
      // (deferred). A preset without @ax/skills degrades to no authored skills.
      bus.registerService<AgentsListAuthoredSkillsInput, AgentsListAuthoredSkillsOutput>(
        'agents:list-authored-skills',
        PLUGIN_NAME,
        async (_ctx, input) => {
          const agent = await localStore.getById(input.agentId);
          // Personal agents only: skills:list-authored is keyed by the owning
          // user, and a team-owned agent has no single canonical owner userId
          // to pass it. Return [] until that policy lands.
          if (agent === null || agent.ownerType !== 'user') {
            return { skills: [] };
          }
          return {
            skills: await listAuthoredSkills(bus, agent.ownerId, input.agentId),
          };
        },
      );

      // Authored-skill discovery projection (TASK-74 re-backing). The source is
      // the @ax/skills DB store (skills:list-authored).
      //
      // TASK-100 — a skill manifest carries NO capability block. It can name
      // `connectors`, but a name brings nothing with it: an agent's connectors
      // are its own (TASK-1391), and a connector exists only
      // once an admin creates it — an agent's request is a held tool call that
      // an admin approves by creating the connector. So there is no per-skill
      // capability proposal to intersect with an approved set, no
      // proposalDelta, and no per-skill capability approval card — we project
      // the skill's connector references verbatim.
      //
      // QUARANTINE is the row's `status === 'quarantined'` (set by the
      // skills:propose gate when skills:scan flagged it) — a quarantined skill is
      // OMITTED. `pending` / `active` both project. Nothing here reaches a
      // sandbox: the one caller is the skill grant, which asks whether an id is
      // one of the agent's drafts. skills:list-authored is a soft dep
      // (hasService-guarded): a preset without the skills store yields no authored
      // skills — the safe default.
      bus.registerService<AgentsResolveAuthoredSkillsInput, AgentsResolveAuthoredSkillsOutput>(
        'agents:resolve-authored-skills',
        PLUGIN_NAME,
        async (_ctx, input) => {
          if (!bus.hasService('skills:list-authored')) {
            return { skills: [] };
          }
          // Structural mirror of @ax/skills' SkillsListAuthoredOutput (I2 — no
          // @ax/skills import).
          interface AuthoredRow {
            skillId: string;
            description: string;
            manifestYaml: string;
            bodyMd: string;
            files: Array<{ path: string; contents: string }>;
            status: 'active' | 'pending' | 'quarantined';
            reason?: string;
          }
          const { skills: rows } = await bus.call<
            { ownerUserId: string; agentId: string },
            { skills: AuthoredRow[] }
          >('skills:list-authored', _ctx, {
            ownerUserId: input.ownerUserId,
            agentId: input.agentId,
          });

          const skills: AuthoredResolvedSkill[] = [];
          for (const b of rows) {
            if (b.status === 'quarantined') continue; // omit

            const proj = projectAuthoredBundle(b.manifestYaml);
            if (proj === null) continue; // unparseable — skip (defensive)

            skills.push({
              id: b.skillId,
              description: proj.description,
              connectors: proj.connectors,
              bodyMd: b.bodyMd,
              manifestYaml: proj.manifestYaml,
              files: b.files,
              // TASK-76 (§D3): the gate verdict. The row is `active` | `pending`
              // here (quarantined was `continue`d above).
              status: b.status === 'active' ? 'active' : 'pending',
            });
          }
          return { skills };
        },
        { returns: AgentsResolveAuthoredSkillsOutputSchema },
      );

      // TASK-989 — identity, soul, people's Instructions and onboarding state.
      // Inputs are validated inside the service (they arrive unnarrowed);
      // `returns` schemas pin the outcome shapes callers map without parsing
      // error text.
      const identityService = createIdentityService({
        bus,
        agents: localStore,
        identity: createIdentityStore(db),
        sharing,
      });
      bus.registerService<unknown, AgentIdentityRecord>(
        AGENTS_IDENTITY_GET_HOOK,
        PLUGIN_NAME,
        async (ctx, input) => identityService.get(ctx, input),
        { returns: IdentityGetOutputSchema },
      );
      bus.registerService<unknown, IdentitySetOutput>(
        AGENTS_IDENTITY_SET_HOOK,
        PLUGIN_NAME,
        async (ctx, input) => identityService.set(ctx, input),
        { returns: IdentitySetOutputSchema },
      );
      bus.registerService<unknown, IdentityCompleteBootstrapOutput>(
        AGENTS_IDENTITY_COMPLETE_BOOTSTRAP_HOOK,
        PLUGIN_NAME,
        async (ctx, input) => identityService.completeBootstrap(ctx, input),
        { returns: IdentityCompleteBootstrapOutputSchema },
      );
      // TASK-990 — the per-section marks an agent's own saves leave, listed for
      // its owner (personal agents, last SELF_CHANGE_WINDOW_DAYS days).
      bus.registerService<unknown, IdentitySelfChangesForUserOutput>(
        AGENTS_IDENTITY_SELF_CHANGES_FOR_USER_HOOK,
        PLUGIN_NAME,
        async (ctx, input) => identityService.selfChangesForUser(ctx, input),
        { returns: IdentitySelfChangesForUserOutputSchema },
      );
      // The agent's own tools over the get / set / complete-bootstrap hooks
      // just registered (they call them on the bus): `update_identity`
      // (identity or soul, never Instructions) and `complete_bootstrap`.
      await registerIdentityTools(bus, initCtx);

      // Mount /admin/agents[/:id]. Routes are registered LAST so the bus
      // calls inside their handlers reach our own services, which were
      // registered above. The unregister callbacks are tracked so a
      // re-init in tests doesn't trip duplicate-route on the http-server.
      // TASK-1246 — the sharing settings behind the owners-only routes.
      const sharingService = createSharingService({ bus, agents: localStore, sharing });
      const unregisters = await registerAdminAgentRoutes(
        bus,
        initCtx,
        bootPolicy,
        localStore,
        sharingService,
      );
      unregisterRoutes.push(...unregisters);

      // Bootstrap-reset cleanup: when an operator runs `ax admin
      // reset-bootstrap --force`, drop every agent row so the wizard's
      // model step can re-create the default chat agent without
      // tripping any uniqueness constraints. The reset is a deliberate
      // "redo from scratch" — operator paid the I6 escape hatch. The
      // identity rows (TASK-989) and the sharing rows (owners and list
      // members, TASK-1246) go in the same statement.
      const localDb = db;
      bus.subscribe(
        'bootstrap:reset-cleanup',
        RESET_CLEANUP_KEY,
        async () => {
          await sql`
            TRUNCATE agents_v1_identity, agents_v1_owners, agents_v1_audience_members, agents_v1_agents
          `.execute(localDb);
          return undefined;
        },
      );

      // Slice 2b — a deleted connector is detached from every agent. The
      // handler never throws (log + swallow).
      bus.subscribe(
        'connectors:deleted',
        CONNECTOR_CLEANUP_KEY,
        makeConnectorDeletedHandler({ store: localStore, logger: initCtx.logger }),
      );

      // TASK-808 — convert any legacy connector defaults into explicit
      // attachments. LAST, so our own hooks are registered; the kernel inits
      // producers of our declared optional calls (@ax/connectors,
      // @ax/tool-policy) first, so they are live too. Awaited for determinism;
      // never fails boot (the conversion logs and returns on any error).
      try {
        await convertLegacyConnectorDefaults({
          bus,
          store: localStore,
          logger: initCtx.logger,
        });
      } catch (err) {
        initCtx.logger.warn('agents_legacy_default_conversion_failed', {
          err: err instanceof Error ? err.message : String(err),
        });
      }

      // Slice 2b — boot sweep for ids whose `connectors:deleted` was missed.
      // After the conversion above (which may attach). Never throws.
      await dropDanglingConnectorIds({
        bus,
        ctx: initCtx,
        store: localStore,
        logger: initCtx.logger,
      });

      // The one-time move to shared skills. After the conversion, whose connectors
      // the agents then have already. After the sweep, which also drops what an
      // unfinished move was still to add: once this goes on, it could add a new
      // connector that has the id of a deleted one. Never throws, and stops being
      // waited for after a while.
      sharedSkillsMove = startSharedSkillsMove(
        {
          bus,
          agents: localStore,
          owners: sharing,
          moves: createMoveStore(localDb),
          logger: initCtx.logger,
        },
        config.sharedSkillsMove,
      );
      await sharedSkillsMove.started;
    },

    async shutdown() {
      // While its database is still there.
      await sharedSkillsMove?.stop();
      sharedSkillsMove = undefined;
      // Drop admin routes first so a subsequent re-init can re-register
      // without colliding. unregister is idempotent (http-server's
      // contract); we still wrap in try/catch so a transport error
      // doesn't abort the rest of the shutdown.
      while (unregisterRoutes.length > 0) {
        const fn = unregisterRoutes.pop();
        try {
          fn?.();
        } catch {
          // best-effort
        }
      }
      busRef?.unsubscribe('bootstrap:reset-cleanup', RESET_CLEANUP_KEY);
      busRef?.unsubscribe('connectors:deleted', CONNECTOR_CLEANUP_KEY);
      busRef = undefined;
      // The shared db handle is owned by @ax/database-postgres; don't close
      // it here. Just drop our references so a re-init doesn't read a
      // stale store.
      db = undefined;
      _store = undefined;
    },
  };
}

async function resolveAgent(
  store: AgentStore,
  bus: HookBus,
  ctx: AgentContext,
  input: ResolveInput,
  boot: ModelPolicy,
  aclDeps: AclDeps,
): Promise<ResolveOutput> {
  const agent = await store.getById(input.agentId);
  if (agent === null) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName: 'agents:resolve',
      message: `agent '${input.agentId}' not found`,
    });
  }
  const acl = await checkAccess(agent, input.userId, bus, ctx, aclDeps);
  if (!acl.allowed) {
    // Deliberately the SAME error code regardless of whether the agent
    // exists-but-not-yours vs. doesn't exist. We DO surface 'not-found'
    // when getById returned null because the alternative — uniform
    // 'forbidden' — leaks the per-row authz path that callers actually
    // need to handle differently. (Personal-agent existence is not the
    // sensitive bit; team membership is.)
    throw new PluginError({
      code: 'forbidden',
      plugin: PLUGIN_NAME,
      hookName: 'agents:resolve',
      message: `agent '${input.agentId}' not accessible to user '${input.userId}'`,
    });
  }
  // FIRE subscriber event AFTER the access check passes. Payload is
  // generic-only (ids + visibility) — no system_prompt, no tool list.
  // Subscriber failures are isolated by HookBus.fire (logged, not
  // propagated).
  const event: AgentsResolvedEvent = {
    agentId: agent.id,
    userId: input.userId,
    visibility: agent.visibility,
  };
  await bus.fire('agents:resolved', ctx, event);
  // The swap lives only in what chats see. `agent` (the stored row) is never written back.
  const policy = await loadPolicy(bus, ctx, boot);
  // TASK-1246 — whether the person asked about is one of its owners, from the
  // same check that let them in (always false on a team agent).
  return { agent: { ...applyPolicy(agent, policy), isOwner: acl.owner } };
}

/**
 * `agents:list-for-user` — `checkAccess` as one list (TASK-1246). The same
 * account check decides the `everyone` arm, once per list, so a listed agent
 * is one `agents:resolve` lets the person use and vice versa.
 */
async function listForUser(
  store: AgentStore,
  bus: HookBus,
  ctx: AgentContext,
  input: ListForUserInput,
): Promise<ListForUserOutput> {
  const teamIds = input.teamIds ?? [];
  const everyone = await isAxAccount(bus, ctx, input.userId);
  const agents = await store.listReachable({ userId: input.userId, teamIds, everyone });
  return { agents };
}

async function createAgent(
  store: AgentStore,
  bus: HookBus,
  ctx: AgentContext,
  input: CreateInput,
  cfg: { policy: ModelPolicy },
): Promise<CreateOutput> {
  const startsSetup = parseCreateBootstrap(input);
  const validated = validateCreateInput(input.input, {
    allowedModels: cfg.policy.allowed,
  });
  let ownerId: string;
  let ownerType: 'user' | 'team';
  if (validated.visibility === 'personal') {
    ownerId = input.actor.userId;
    ownerType = 'user';
  } else {
    // team — caller must be a member of teamId. Same try/catch posture as
    // the resolve gate: missing teams plugin → forbidden.
    if (validated.teamId === null) {
      // unreachable — validateCreateInput would have thrown — but
      // narrowing for the type checker.
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        message: 'teamId is required for team-visibility agents',
      });
    }
    const member = await isTeamMember(bus, ctx, validated.teamId, input.actor.userId);
    if (!member) {
      throw new PluginError({
        code: 'forbidden',
        plugin: PLUGIN_NAME,
        hookName: 'agents:create',
        message: `user '${input.actor.userId}' is not a member of team '${validated.teamId}'`,
      });
    }
    ownerId = validated.teamId;
    ownerType = 'team';
  }
  const createArgs: Parameters<AgentStore['create']>[0] = { ownerId, ownerType, validated };
  if (input.tx !== undefined) createArgs.tx = input.tx;
  if (startsSetup) createArgs.bootstrap = 'pending';
  const agent = await store.create(createArgs);
  // Fire subscriber event so callers (e.g., @ax/routines) can seed
  // per-agent state (e.g., default routine materializations). Payload is intentionally
  // minimal and storage-agnostic (L4) — subscribers needing richer data
  // re-resolve via `agents:resolve`. Subscriber failures are isolated by
  // HookBus.fire (logged, not propagated), so agent creation succeeds even
  // if every subscriber throws (L6).
  //
  // CONTRACT: when `input.tx` is supplied, the caller owns the commit
  // boundary. Firing here would surface `agents:created` to subscribers
  // BEFORE the outer transaction commits — if the caller rolls back, the
  // heartbeat seed and any other subscriber-driven state would orphan
  // against a non-existent agent row. Callers that pass `tx` MUST fire
  // `agents:created` themselves AFTER their commit succeeds. See
  // @ax/onboarding completion-tx for the canonical pattern.
  if (input.tx === undefined) {
    const createdEvent: AgentsCreatedEvent = {
      agentId: agent.id,
      ownerId: agent.ownerId,
      ownerType: agent.ownerType,
    };
    await bus.fire('agents:created', ctx, createdEvent);
  }
  return { agent };
}

/**
 * TASK-989 — `agents:create`'s top-level `bootstrap`: absent or `'none'` (no
 * first-run setup) → false; `'pending'` → true; anything else is refused
 * before anything is written. The value arrives off the bus unnarrowed.
 */
function parseCreateBootstrap(input: CreateInput): boolean {
  const raw: unknown = (input as { bootstrap?: unknown }).bootstrap;
  if (raw === undefined || raw === 'none') return false;
  if (raw === 'pending') return true;
  throw new PluginError({
    code: 'invalid-payload',
    plugin: PLUGIN_NAME,
    hookName: 'agents:create',
    message: "bootstrap must be 'none' or 'pending' when present",
  });
}

async function updateAgent(
  store: AgentStore,
  bus: HookBus,
  ctx: AgentContext,
  input: UpdateInput,
  cfg: { policy: ModelPolicy; callerFacts: AclDeps['callerFacts'] },
): Promise<UpdateOutput> {
  const existing = await store.getById(input.agentId);
  if (existing === null) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName: 'agents:update',
      message: `agent '${input.agentId}' not found`,
    });
  }
  await assertWriteAllowed(existing, bus, ctx, input.actor, cfg.callerFacts);
  const validated = validateUpdatePatch(input.patch, {
    allowedModels: cfg.policy.allowed,
    currentModel: existing.model,
  });
  const updated = await store.update(input.agentId, validated);
  return { agent: updated };
}

async function deleteAgent(
  store: AgentStore,
  bus: HookBus,
  ctx: AgentContext,
  input: DeleteInput,
  cfg: { deletedSubscriberTimeoutMs: number },
): Promise<DeleteOutput> {
  const existing = await store.getById(input.agentId);
  if (existing === null) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName: 'agents:delete',
      message: `agent '${input.agentId}' not found`,
    });
  }
  await assertDeleteAllowed(existing, bus, ctx, input.actor);

  // Credential purge is best-effort: a failure is logged and the agent row is
  // deleted anyway. Leftover agent-scope rows are unreadable (no agent) and a
  // re-created agent gets a fresh id, so they can never be resolved again.
  if (bus.hasService('credentials:purge-by-owner')) {
    try {
      await bus.call('credentials:purge-by-owner', ctx, {
        scope: 'agent',
        ownerId: input.agentId,
      });
    } catch (err) {
      ctx.logger.warn('agents_delete_credential_purge_failed', {
        agentId: input.agentId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  await store.deleteById(input.agentId);

  // Fire `agents:deleted` AFTER the row is gone so subscribers reclaim per-agent
  // state owned in other tiers. Each plugin that keeps rows keyed on an agent id
  // deletes ITS OWN (there is no FK to this table, on purpose, and no plugin may
  // reach into another's tables): the sandbox provider `rm -rf`s the durable
  // `/workspace` subtree (filestore-user-files design §11); @ax/routines drops the
  // routines so the heartbeat stops (TASK-680); and, since TASK-718, conversations
  // (which then announce `conversations:purged` for attachments), sessions,
  // skills, connectors, host grants, decisions, MCP handshakes and remembered
  // facts, plus the orchestrator killing the agent's warm sandboxes.
  // scripts/__tests__/agent-keyed-tables-are-cleaned.test.js fails when a new
  // agent-keyed table appears with no owner cleaning it up.
  //
  // Payload is minimal + storage-agnostic (L4) — `agentId` is the subtree key;
  // `ownerId`/`ownerType` come from the row we already loaded (re-resolving would
  // 404 now). Subscriber failures are isolated by HookBus.fire and never affect
  // the (already-committed) delete (L6). Fired after the credential purge above
  // so a single delete cascades both reclaims.
  const deletedEvent: AgentsDeletedEvent = {
    agentId: input.agentId,
    ownerId: existing.ownerId,
    ownerType: existing.ownerType,
  };
  //
  // Bounded (TASK-718): the subscribers run one after another, and they now
  // include a Filestore reclaim pod that waits on the apiserver. Without a bound
  // one that never settles holds this request open and keeps every later
  // subscriber from ever running.
  await bus.fire('agents:deleted', ctx, deletedEvent, {
    subscriberTimeoutMs: cfg.deletedSubscriberTimeoutMs,
  });
}

// ---------------------------------------------------------------------------
// Write-side authz: stricter than read-side.
//
// A personal agent (TASK-1246):
//   - its settings (update, skill attachments, connectors): any of its owners,
//     the creator or a co-owner, as the owners table says (`isAgentOwner`), or
//     a workspace admin. The identity a person writes: its owners only
//     (identity/service.ts; no admin bypass there);
//   - delete, routines and the webhook token: its creator only (`ownerId`),
//     plus the workspace-admin bypasses that already existed (delete and the
//     token, not routines). Routines on a personal agent run as its creator,
//     the token fires them, and a delete can't be undone;
//   - someone it is only shared with (its audience) may use it, never change it.
// A team agent: any member writes (Task 5 acceptable scope; Task 14 may
// tighten to team admins only once @ax/teams ships role semantics), and only a
// team admin changes its connectors.
// ---------------------------------------------------------------------------

async function getForConnectorEdit(
  store: AgentStore,
  agentId: string,
  hookName: string,
): Promise<Agent> {
  const existing = await store.getById(agentId);
  if (existing === null) {
    throw new PluginError({
      code: 'not-found',
      plugin: PLUGIN_NAME,
      hookName,
      message: `agent '${agentId}' not found`,
    });
  }
  return existing;
}

async function assertWriteAllowed(
  agent: Agent,
  bus: HookBus,
  ctx: AgentContext,
  actor: { userId: string; isAdmin: boolean },
  callerFacts: AclDeps['callerFacts'],
): Promise<void> {
  if (actor.isAdmin) return;
  if (agent.visibility === 'personal') {
    if (await isAgentOwner(agent, actor.userId, callerFacts)) return;
    throw new PluginError({
      code: 'forbidden',
      plugin: PLUGIN_NAME,
      message: `agent '${agent.id}' is not owned by '${actor.userId}'`,
    });
  }
  await assertTeamMemberWrite(agent, bus, ctx, actor);
}

/**
 * TASK-1246 — `agents:delete`'s rule. On a personal agent it is stricter than
 * {@link assertWriteAllowed}: its creator only (`ownerId`), never a co-owner,
 * because a delete can't be undone. The workspace-admin bypass and, on a team
 * agent, the member check are the ones every write had before.
 */
async function assertDeleteAllowed(
  agent: Agent,
  bus: HookBus,
  ctx: AgentContext,
  actor: Actor,
): Promise<void> {
  if (actor.isAdmin) return;
  if (agent.visibility === 'personal') {
    if (agent.ownerType === 'user' && agent.ownerId === actor.userId) return;
    throw new PluginError({
      code: 'forbidden',
      plugin: PLUGIN_NAME,
      hookName: 'agents:delete',
      message: `only the creator of agent '${agent.id}' or an admin can delete it`,
    });
  }
  await assertTeamMemberWrite(agent, bus, ctx, actor);
}

/** The team half of the write rules: any member of the owning team (Task 5 scope). */
async function assertTeamMemberWrite(
  agent: Agent,
  bus: HookBus,
  ctx: AgentContext,
  actor: Actor,
): Promise<void> {
  if (agent.ownerType !== 'team') {
    throw new PluginError({
      code: 'forbidden',
      plugin: PLUGIN_NAME,
      message: `agent '${agent.id}' has malformed ownership`,
    });
  }
  const member = await isTeamMember(bus, ctx, agent.ownerId, actor.userId);
  if (!member) {
    throw new PluginError({
      code: 'forbidden',
      plugin: PLUGIN_NAME,
      message: `user '${actor.userId}' is not a member of team '${agent.ownerId}'`,
    });
  }
}

async function isTeamMember(
  bus: HookBus,
  ctx: AgentContext,
  teamId: string,
  userId: string,
): Promise<boolean> {
  try {
    const result = await bus.call<
      { teamId: string; userId: string },
      { member: boolean }
    >('teams:is-member', ctx, { teamId, userId });
    return result.member === true;
  } catch (err) {
    // Only "no plugin loaded" gracefully degrades to deny. Anything else
    // (handler threw, validation failed, transient DB outage) MUST
    // propagate so it surfaces as a 5xx instead of being indistinguishable
    // from a legitimate authz denial.
    if (err instanceof PluginError && err.code === 'no-service') {
      return false;
    }
    throw err;
  }
}

/**
 * TASK-969. Task authors need current membership, not authority over shared connectors.
 *
 * TASK-1246 — on a personal agent this stays its CREATOR's (`ownerId`), not
 * every owner's: a routine on a personal agent runs as its creator
 * (`routines/src/services.ts:332` stamps `agent.ownerId` as the routine's
 * owner), so a co-owner's routine would act as someone else.
 */
async function routinesManageAllowed(agent: Agent, bus: HookBus, ctx: AgentContext): Promise<{ allowed: boolean; stopOthers: boolean }> {
  if (agent.visibility === 'personal') return {
    allowed: agent.ownerType === 'user' && agent.ownerId === ctx.userId,
    stopOthers: false,
  };
  if (agent.ownerType !== 'team') return { allowed: false, stopOthers: false };
  try {
    const result = await bus.call<{ teamId: string; userId: string }, { member: boolean; role?: 'admin' | 'member' }>(
      'teams:is-member', ctx, { teamId: agent.ownerId, userId: ctx.userId });
    return { allowed: result.member === true, stopOthers: result.member === true && result.role === 'admin' };
  } catch (err) {
    if (err instanceof PluginError && err.code === 'no-service') return { allowed: false, stopOthers: false };
    throw err;
  }
}

/**
 * TASK-765 / TASK-798 — may `actor` change which connectors `agent` reaches
 * (attach, detach, exclude a legacy-owned connector)? On a team agent that
 * changes what every member's runs reach, so it is a decision about the whole
 * team, not about the actor's own use of the agent. (Choosing the sign-in or
 * key on it is narrower still — {@link sharedCredentialSetAllowed}, TASK-813.)
 *
 *   - a workspace admin: always;
 *   - a personal agent: any of its owners, the creator or a co-owner
 *     (TASK-1246, `isAgentOwner`), never someone it is only shared with;
 *   - a team agent: a member whose team role is `admin` (the agent's "owner":
 *     a team agent has no single owning person).
 *
 * Deliberately NOT part of `assertWriteAllowed`, whose "any team member may
 * write" semantics stay as they were for the agent's other fields — this is a
 * narrower question asked on top of it. Anything we can't prove is a refusal:
 * a missing teams plugin (`no-service`) and malformed ownership are `false`;
 * every OTHER lookup failure propagates so it surfaces as a 5xx rather than a
 * quiet denial.
 */
async function connectorsManageAllowed(
  agent: Agent,
  bus: HookBus,
  ctx: AgentContext,
  actor: Actor,
  callerFacts: AclDeps['callerFacts'],
): Promise<boolean> {
  if (actor.isAdmin) return true;
  if (agent.visibility === 'personal') {
    return isAgentOwner(agent, actor.userId, callerFacts);
  }
  if (agent.ownerType !== 'team') return false;
  try {
    const result = await bus.call<
      { teamId: string; userId: string },
      { member: boolean; role?: 'admin' | 'member' }
    >('teams:is-member', ctx, { teamId: agent.ownerId, userId: actor.userId });
    return result.member === true && result.role === 'admin';
  } catch (err) {
    if (err instanceof PluginError && err.code === 'no-service') return false;
    throw err;
  }
}

/**
 * TASK-813 — may `actor` choose the shared credential stored ON `agent` (the
 * OAuth sign-in or agent-scope key every member's runs act as)?
 *
 *   - a personal agent: never. Its sign-in or key is stored ON THE AGENT too
 *     (agent scope since slice 5: connectors/src/credential-plan.ts), so
 *     everyone who can use the agent spends it, its audience included. But
 *     choosing it there is `agents:can-manage-connectors`' question (its
 *     owners, {@link connectorsManageAllowed}), not this one;
 *   - a team agent: a member whose team role is `admin`.
 *
 * `actor.isAdmin` is deliberately IGNORED: whose account a team's runs act as
 * is the team's admins' decision, not a workspace admin's. Anything we can't
 * prove is a refusal: a missing teams plugin (`no-service`) and malformed
 * ownership are `false`; every OTHER lookup failure propagates (5xx, not a
 * quiet denial).
 */
async function sharedCredentialSetAllowed(
  agent: Agent,
  bus: HookBus,
  ctx: AgentContext,
  actor: Actor,
): Promise<boolean> {
  if (agent.visibility !== 'team' || agent.ownerType !== 'team') return false;
  try {
    const result = await bus.call<
      { teamId: string; userId: string },
      { member: boolean; role?: 'admin' | 'member' }
    >('teams:is-member', ctx, { teamId: agent.ownerId, userId: actor.userId });
    return result.member === true && result.role === 'admin';
  } catch (err) {
    if (err instanceof PluginError && err.code === 'no-service') return false;
    throw err;
  }
}

/** {@link connectorsManageAllowed} as a `forbidden` refusal, for the write hooks. */
async function assertConnectorsManageAllowed(
  agent: Agent,
  bus: HookBus,
  ctx: AgentContext,
  actor: Actor,
  callerFacts: AclDeps['callerFacts'],
  hookName: string,
): Promise<void> {
  if (await connectorsManageAllowed(agent, bus, ctx, actor, callerFacts)) return;
  throw new PluginError({
    code: 'forbidden',
    plugin: PLUGIN_NAME,
    hookName,
    message: "only the agent's owners or an admin can change its connectors",
  });
}

/**
 * May `actor` rotate or read (`ensure`) `agent`'s webhook token? The one rule
 * behind both token hooks and `agents:can-manage-webhook-token`, the read a
 * caller asks before showing the affordance. Whoever holds the token can fire
 * the agent's routines, so:
 *
 *   - a workspace admin: always (existing);
 *   - a personal agent: its creator only (`ownerId`), never a co-owner
 *     (TASK-1246): its routines run as the creator
 *     ({@link routinesManageAllowed});
 *   - a team agent: a team admin, the team half of
 *     {@link connectorsManageAllowed}, asked with the admin bit off. Only a
 *     team agent reaches that call, so widening that predicate to a personal
 *     agent's co-owners (TASK-1246) never widens this one.
 */
async function webhookTokenAllowed(
  agent: Agent,
  bus: HookBus,
  ctx: AgentContext,
  actor: Actor,
  callerFacts: AclDeps['callerFacts'],
): Promise<boolean> {
  if (actor.isAdmin) return true;
  if (agent.ownerType === 'user') return agent.ownerId === actor.userId;
  if (agent.ownerType !== 'team') return false;
  const asMember: Actor = { userId: actor.userId, isAdmin: false };
  return connectorsManageAllowed(agent, bus, ctx, asMember, callerFacts);
}
