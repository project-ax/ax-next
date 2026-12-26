import { isOutsiderTurn, makeAgentContext, PluginError, type AgentContext, type HookBus, type ToolDescriptor } from '@ax/core';
import { replaceSurfaceRewriters } from '@ax/core/surface-text';

const PLUGIN_NAME = '@ax/skill-broker';
const HOOK_NAME = 'tool:execute:request_connector';
// Mirrors @ax/connectors' id rule, re-checked at this trust boundary.
const CONNECTOR_ID_RE = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const NAME_MAX_CHARS = 60;
const AVAILABLE_MAX = 50;
// The slot an admin's own OAuth client secret is kept in. Nobody is asked for it.
const OAUTH_CLIENT_SECRET_SLOT = 'OAUTH_CLIENT_SECRET';
const SOME_OWNER = "the agent's owner";
const TEAM_ADMIN = "an admin of this agent's team";

export const REQUEST_CONNECTOR_DESCRIPTOR: ToolDescriptor = {
  name: 'request_connector',
  description:
    'Ask to add an existing connector (a link to an outside service) to this agent. Use it when ' +
    "a skill or a request needs a connector this agent doesn't have. Pass the connector's id; if " +
    'you are not sure of it, a "not-found" result lists the connectors that exist. ' +
    'It adds nothing by itself: the user is shown a card and decides. After asking, end your ' +
    'turn with one short sentence, and follow the message in the result.',
  activityPhrase: 'Asking to use a connector',
  executesIn: 'host',
  inputSchema: {
    type: 'object',
    properties: {
      connectorId: { type: 'string', description: 'The id of the connector to add.' },
    },
    required: ['connectorId'],
  },
};

// What the model reads. Host-written; the only outside text in any of them is a
// cleaned, capped name. channel-slack's turn note keys on "has been asked to
// approve": keep the two in step if this is reworded.
export const CONNECTOR_REQUESTED_MESSAGE: string =
  "Not added yet. The user has been asked to approve this connector, and it can't be used until they do. " +
  "It takes their yes and nobody else's: they have the question, and no admin was asked. " +
  'Tell them in one short sentence that it needs their OK, then end your turn. ' +
  "Don't try to do the same thing another way in the meantime, with another tool or otherwise: wait for their answer.";
export const CONNECTOR_OUTSIDER_MESSAGE: string =
  "Not added. Connectors can't be requested in this conversation, because someone here doesn't have access to this agent.";
const ALREADY_ADDED_MESSAGE =
  'This agent already has that connector, so nobody was asked. If you were told that somebody has to sign in to it first, ' +
  'tell the user that. Otherwise, if its tools are not here yet, they arrive with the next message.';
const NOT_FOUND_MESSAGE =
  'There is no connector with that id, and nobody was asked. "available" lists connectors that exist (ids and names). ' +
  'If one of them fits, ask again with its id. If none does and you have connector_propose, it asks an admin to set one up.';
const LIST_CUT_NOTE = ` There are more: only the first ${AVAILABLE_MAX} are listed.`;

/**
 * `ok: false` is what makes both runners flag the step as failed (`isToolRefusal` in @ax/ipc-protocol). So it is on the
 * answers where nobody was asked and the connector isn't there, and never on the other two.
 */
type RequestConnectorResult = { connectorId: string; message: string } & (
  | { status: 'requested' | 'already-added' }
  | { ok: false; status: 'not-allowed' | 'not-found'; available?: { id: string; name: string }[] }
);

/** The `chat:permission-request` variant this tool fires. */
interface ConnectorPermissionRequest {
  kind: 'connector';
  connectorId: string;
  name: string;
  needs: 'nothing' | 'sign-in' | 'key';
}

// Local structural mirrors of the hooks read here (no cross-plugin imports).
interface AgentsResolveOutput {
  agent: {
    ownerId: string;
    ownerType?: 'user' | 'team';
    displayName?: string;
    connectorAttachments?: string[];
    connectorExclusions?: string[];
  };
}
interface ConnectorsListOutput {
  connectors: { id: string; name: string }[];
}
interface ConnectorsListEffectiveOutput {
  connectors: { summary: { id: string } }[];
}
interface ConnectorsGetOutput {
  connector: {
    keyMode?: 'personal' | 'workspace';
    capabilities?: { credentials?: { slot: string; kind: string; headerName?: string }[] };
  };
}

const REQUIRED_HOOKS = [
  'agents:resolve',
  'agents:can-manage-connectors',
  'connectors:list',
  'connectors:get',
  'connectors:list-effective',
] as const;

/** One plain line of at most {@link NAME_MAX_CHARS} code points, or '' if nothing is left. */
function cleanName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const line = replaceSurfaceRewriters(value).replace(/\s+/g, ' ').trim();
  return [...line].slice(0, NAME_MAX_CHARS).join('').trim();
}

/**
 * What a person would have to do to add it. The same answer channel-web's
 * `credentialChecks` + `keyMode` handling gives: a sign-in slot means signing
 * in; a per-agent key connector with an api-key slot means typing a key; a
 * shared key, or no slot, means neither.
 */
function needsFor(connector: ConnectorsGetOutput['connector']): ConnectorPermissionRequest['needs'] {
  const slots = connector.capabilities?.credentials ?? [];
  if (slots.some((s) => s.kind === 'oauth')) return 'sign-in';
  if (connector.keyMode === 'workspace') return 'nothing';
  const typed = slots.some(
    (s) => s.kind === 'api-key' && !(s.slot === OAUTH_CLIENT_SECRET_SLOT && Boolean(s.headerName)),
  );
  return typed ? 'key' : 'nothing';
}

/**
 * The vault rows a shared-key connector's keys are kept in: the refs
 * @ax/connectors' `deriveCredentialPlan` writes, minus the admin's own OAuth
 * client secret. That is the same set channel-web's attach gate checks
 * (`sharedKeyGate`), so a card is raised only for an Add that gate would allow.
 * connector-credential-refs-contract.test.ts (@ax/channel-web) holds them together.
 */
export function sharedKeyRefs(connectorId: string, connector: ConnectorsGetOutput['connector']): string[] {
  const slots = connector.capabilities?.credentials ?? [];
  const ownRow = (s: (typeof slots)[number]): boolean => s.kind === 'api-key' && Boolean(s.headerName);
  const several = slots.filter((s) => !ownRow(s)).length >= 2;
  return slots
    .map((s) => (several || ownRow(s) ? `account:${connectorId}:${s.slot}` : `account:${connectorId}`))
    .filter((ref) => !ref.endsWith(`:${OAUTH_CLIENT_SECRET_SLOT}`));
}

/**
 * Has an admin saved every shared key? Presence only: the vault answers with a
 * boolean, never a key. `unknown` when it couldn't be asked, which is never
 * read as "it's there".
 */
async function sharedKeyState(
  bus: HookBus,
  ctx: AgentContext,
  connectorId: string,
  refs: string[],
): Promise<'saved' | 'missing' | 'unknown'> {
  const failed = (code: string): 'unknown' => {
    ctx.logger.warn('request_connector_key_check_failed', { plugin: PLUGIN_NAME, connectorId, code });
    return 'unknown';
  };
  if (refs.length === 0) return 'saved';
  if (!bus.hasService('credentials:has')) return failed('no-service');
  for (const ref of refs) {
    let present: unknown;
    try {
      const out = await bus.call<{ ref: string; userId: string }, { present: boolean }>('credentials:has', ctx, {
        ref,
        userId: ctx.userId,
      });
      present = out?.present;
    } catch (err) {
      return failed(err instanceof PluginError ? err.code : 'unknown');
    }
    if (present === false) return 'missing';
    if (present !== true) return failed('bad-response');
  }
  return 'saved';
}

/** Who can change this agent's connectors, in words. Never an email or an id. */
async function whoCanAdd(
  bus: HookBus,
  ctx: AgentContext,
  agent: AgentsResolveOutput['agent'],
): Promise<string> {
  // A team agent's owner id names a team, not a person.
  if (agent.ownerType === 'team') return TEAM_ADMIN;
  if (!bus.hasService('auth:get-user')) return SOME_OWNER;
  try {
    const user = await bus.call<{ userId: string }, { displayName?: string | null } | null>(
      'auth:get-user',
      ctx,
      { userId: agent.ownerId },
    );
    return cleanName(user?.displayName) || SOME_OWNER;
  } catch (err) {
    ctx.logger.warn('request_connector_owner_lookup_failed', {
      plugin: PLUGIN_NAME,
      code: err instanceof PluginError ? err.code : 'unknown',
    });
    return SOME_OWNER;
  }
}

export async function registerRequestConnector(bus: HookBus): Promise<void> {
  const initCtx = makeAgentContext({ sessionId: 'init', agentId: PLUGIN_NAME, userId: 'system' });
  await bus.call('tool:register', initCtx, REQUEST_CONNECTOR_DESCRIPTOR);

  bus.registerService<{ input?: unknown }, RequestConnectorResult>(
    HOOK_NAME,
    PLUGIN_NAME,
    async (toolCtx, call) => {
      const input = (call?.input ?? {}) as { connectorId?: unknown };
      const asked = typeof input.connectorId === 'string' ? input.connectorId.trim() : '';
      if (asked.length === 0) {
        throw new PluginError({
          code: 'invalid-payload',
          plugin: PLUGIN_NAME,
          hookName: HOOK_NAME,
          message: 'request_connector requires a "connectorId"',
        });
      }
      const connectorId = asked.slice(0, 128);

      // Someone without access to this agent is present: nothing is read for
      // them, not even which connectors exist. `source` is host-stamped.
      if (isOutsiderTurn(toolCtx)) {
        return { ok: false, status: 'not-allowed', connectorId, message: CONNECTOR_OUTSIDER_MESSAGE };
      }

      if (!REQUIRED_HOOKS.every((hook) => bus.hasService(hook))) {
        throw new PluginError({
          code: 'unavailable',
          plugin: PLUGIN_NAME,
          hookName: HOOK_NAME,
          message: 'connectors are not available here',
        });
      }

      const { userId, agentId } = toolCtx;
      const { agent } = await bus.call<{ agentId: string; userId: string }, AgentsResolveOutput>(
        'agents:resolve',
        toolCtx,
        { agentId, userId },
      );

      // The same list the web app's Add picker offers this person.
      const listed = await bus.call<{ userId: string }, ConnectorsListOutput>('connectors:list', toolCtx, {
        userId,
      });
      const found = CONNECTOR_ID_RE.test(asked) ? listed.connectors.find((c) => c.id === asked) : undefined;
      const notFound = (): RequestConnectorResult => {
        // Never the id just asked for: listed or not, it isn't there.
        const others = listed.connectors.filter((c) => c.id !== asked);
        return {
          ok: false,
          status: 'not-found',
          connectorId,
          message: others.length > AVAILABLE_MAX ? NOT_FOUND_MESSAGE + LIST_CUT_NOTE : NOT_FOUND_MESSAGE,
          available: others
            .map((c) => ({ id: c.id, name: cleanName(c.name) || c.id }))
            .sort((a, b) => a.name.localeCompare(b.name))
            .slice(0, AVAILABLE_MAX),
        };
      };
      if (found === undefined) return notFound();
      const name = cleanName(found.name) || found.id;

      const effective = await bus.call<
        { userId: string; attachmentIds: string[]; exclusions: string[] },
        ConnectorsListEffectiveOutput
      >('connectors:list-effective', toolCtx, {
        userId,
        attachmentIds: [...(agent.connectorAttachments ?? [])],
        exclusions: [...(agent.connectorExclusions ?? [])],
      });
      if (effective.connectors.some((c) => c.summary.id === found.id)) {
        return { status: 'already-added', connectorId, message: ALREADY_ADDED_MESSAGE };
      }

      // `isAdmin: false` on purpose: the card is only for someone who can also
      // sign in or add a key on this agent, which a workspace admin who is not
      // one of its owners (or its team's admins) cannot.
      const { allowed } = await bus.call<
        { actor: { userId: string; isAdmin: boolean }; agentId: string },
        { allowed: boolean }
      >('agents:can-manage-connectors', toolCtx, { actor: { userId, isAdmin: false }, agentId });
      if (allowed !== true) {
        const who = await whoCanAdd(bus, toolCtx, agent);
        const agentName = cleanName(agent.displayName) || 'this agent';
        return {
          ok: false,
          status: 'not-allowed',
          connectorId,
          message:
            "Not added, and nobody was asked: this user can't change this agent's connectors. " +
            `Tell them in one short sentence that ${who} can add ${name} to ${agentName}.`,
        };
      }

      let got: ConnectorsGetOutput;
      try {
        got = await bus.call<{ userId: string; connectorId: string }, ConnectorsGetOutput>(
          'connectors:get',
          toolCtx,
          { userId, connectorId: found.id },
        );
      } catch (err) {
        // Deleted between the list and the read.
        if (err instanceof PluginError && err.code === 'not-found') return notFound();
        throw err;
      }

      const needs = needsFor(got.connector);
      // A shared key nobody saved: adding the connector would change nothing the
      // person could use, and only an admin can fix it. So no channel gets a card.
      if (needs === 'nothing' && got.connector.keyMode === 'workspace') {
        const key = await sharedKeyState(bus, toolCtx, found.id, sharedKeyRefs(found.id, got.connector));
        if (key !== 'saved') {
          return {
            ok: false,
            status: 'not-allowed',
            connectorId,
            message:
              key === 'missing'
                ? `${name} isn't ready yet. An admin still needs to add its key.`
                : `${name} couldn't be checked just now, so nobody was asked. ` +
                  'Tell the user in one short sentence, and that they can try again in a little while.',
          };
        }
      }

      const card: ConnectorPermissionRequest = { kind: 'connector', connectorId: found.id, name, needs };
      // Under the tool's own ctx, so it reaches this conversation.
      await bus.fire('chat:permission-request', toolCtx, card);
      return { status: 'requested', connectorId, message: CONNECTOR_REQUESTED_MESSAGE };
    },
    { timeoutMs: 30_000 },
  );
}
