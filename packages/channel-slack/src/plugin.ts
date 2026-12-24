import { randomBytes } from 'node:crypto';
import {
  MEMORY_PRE_CAPTURE_HOOK,
  PluginError,
  SystemPromptAugmentOutputSchema,
  makeAgentContext,
  type HookBus,
  type Logger,
  type Plugin,
  type SystemPromptAugmentInput,
  type SystemPromptAugmentOutput,
} from '@ax/core';
import type { Kysely } from 'kysely';
import { createAdminBotRoutes } from './admin-bot-routes.js';
import { createAdminRoutes } from './admin-routes.js';
import { createAgentSlackRoutes } from './agent-routes.js';
import { subscribeAgentsDeleted } from './agents-deleted.js';
import { createClickHandler } from './answers.js';
import { createBotCallbackRoute } from './bot-callback.js';
import { createBotChanges } from './bot-changes.js';
import { createBotRequestClickHandler } from './bot-request-click.js';
import { createBotRequestDms } from './bot-request-dms.js';
import { createBotRequestAdminRoutes } from './bot-request-routes.js';
import { createBotRequests } from './bot-requests.js';
import { createBots } from './bots.js';
import { subscribeCaptureVeto } from './capture-veto.js';
import { createChannelCheck } from './channel-check.js';
import { createChannelStore, type ChannelStore } from './channel-store.js';
import { moveConfigTokens, releaseConfigToken } from './config-tokens.js';
import { createDecisionAnswer } from './decision-answer.js';
import { createDmAgentStore } from './dm-agents.js';
import { EVENTS_ROUTE_PATH, createEventsHandler, createSeenEvents } from './events.js';
import type { RouteSpec } from './http-types.js';
import { INTERACTIONS_ROUTE_PATH, createInteractionsHandler } from './interactions.js';
import { createLifetime, type Lifetime } from './lifetime.js';
import {
  CHANNEL_CHECK_MAX,
  CHANNEL_CHECK_TTL_MS,
  EVENT_DEDUPE_MAX,
  EVENT_DEDUPE_TTL_MS,
  EVENTS_MAX_BODY_BYTES,
  INTERACTIONS_MAX_BODY_BYTES,
  MAX_EXTERNAL_TURNS_PER_CHANNEL,
  MAX_TURNS_PER_CONVERSATION,
  MENTION_LOOKUPS_PER_MESSAGE,
  MENTION_NAME_CACHE_MAX,
  MENTION_NAME_TTL_MS,
  PROMPT_MAX,
  PROMPT_TTL_MS,
  SIGNING_SECRET_CACHE_MAX,
  SIGNING_SECRET_CACHE_TTL_MS,
} from './limits.js';
import { logCode } from './log-code.js';
import { createMentionNames } from './mention-names.js';
import { runMigrations, type ChannelSlackDatabase } from './migrations.js';
import { createMutex } from './mutex.js';
import { createConnectorAnswer, createHostAnswer, createSkillAnswer } from './permission-prompts.js';
import { createPromptRegistry } from './prompts.js';
import { systemClock } from './reply-stream.js';
import { createEventRouter } from './router.js';
import { cacheSigningSecrets, type SigningSecretCache } from './secret-cache.js';
import { SECRET_NAMES, createSecretStore, type SecretOwner, type SecretStore } from './secrets.js';
import { createSlackApi } from './slack-api.js';
import { createInstallStore, type InstallStore, type RemovedInstall } from './store.js';
import { SLACK_AUGMENT_HOOK, createSlackTurnNote } from './turn-note.js';
import { createKeyedQueue } from './turn-queue.js';
import { TURN_EVENT_HOOKS, createTurnRegistry, subscribeTurnEvents } from './turn-registry.js';
import { followContinuation, type TurnDeps } from './turn.js';

// ---------------------------------------------------------------------------
// @ax/channel-slack — connect a Slack workspace from AX admin settings, let
// every AX user DM the shared bot to talk to their own personal agent
// (TASK-1093), and let a team agent answer @mentions in the channels its own
// Slack bot was invited to (TASK-1094, TASK-1167), public or private
// (TASK-1188), remembering what members say in either (TASK-1203). Design:
// docs/plans/2026-11-09-channel-slack-design.md.
//
// It registers one service, `system-prompt:augment:optional:slack`
// (turn-note.ts, TASK-1131): a Slack turn's system prompt says what the
// sender label is and who can approve. It stays registered after shutdown
// (the bus can't remove a service) and answers `{}` once no turn is.
//
// It mounts, through `http:register-route`:
//
//   GET  /admin/slack, POST /admin/slack/{connect,install-url,rename,
//        replace-token,disconnect,forget-leftover-app},
//   GET  /admin/slack/oauth/callback  — admin only, CSRF-checked (admin-routes.ts)
//   GET  /admin/slack/bots, POST /admin/slack/bots/{disconnect,replace-token}
//        — Admin › Slack's list of the team agents' own bots, its Disconnect
//        for one (TASK-1172), and a bot approver's Replace of their own token
//        (TASK-1173): admin only, CSRF-checked (admin-bot-routes.ts), the only
//        callers of the two bots.ts methods that ask no one's rights and of
//        bot-changes.ts's Replace by install id
//   GET  /admin/slack/bot-requests, POST /admin/slack/bot-requests/:requestId/
//        {approve,decline}  — the team admins' asks for their agents' own bots,
//        which an AX admin approves with their own configuration token or
//        declines (TASK-1169, bot-request-routes.ts): admin only, CSRF-checked
//   POST /slack/events/:installId     — Slack's deliveries, and
//   POST /slack/interactions/:installId — a click on an approval prompt's
//        Allow or Deny (interactions.ts, TASK-1095), or on Decline in the
//        shared bot's DM to an AX admin about a bot request (TASK-1170):
//        the TWO routes that bypass CSRF, because their caller is Slack,
//        authenticated by the signature over the raw body and the install id
//        in the path (ingress.ts)
//   GET  /settings/slack/:agentId  — a team agent's Slack section, from its
//        settings: its own bot and the channels the bot answers in; any
//        member reads (agent-routes.ts). A personal agent's says which of
//        its owner's personal agents answers their DMs (TASK-1238)
//   POST /settings/slack/:agentId/bot{,/install-url,/cancel,/disconnect,/rename,/icon,
//        /replace-token,/claim} — the agent's own Slack bot (TASK-1167,
//        bots.ts): a team admin of its team asks for it, picks it back up in
//        Slack, cancels it, or disconnects it (TASK-1172), and once it's live
//        renames it or changes its picture (TASK-1171, bot-changes.ts) with
//        its approver's token, replaces their own token if they are its
//        approver, or claims it once its requester is no longer a team admin
//        (TASK-1173); CSRF-checked
//   POST /settings/slack/:agentId/bot-request{,/cancel}  — or asks an AX admin
//        to approve it, without a token, and takes that ask back (TASK-1169,
//        bot-requests.ts); CSRF-checked
//   POST /settings/slack/:agentId/dm-agent  — a personal agent's owner makes
//        it the one that answers their DMs to the shared app (TASK-1238,
//        dm-agents.ts): their own personal agent only, no body read;
//        CSRF-checked
//   GET  /slack/bots/oauth/callback  — where Slack sends a bot's approver after
//        Allow (bot-callback.ts): signed in, its OAuth state bound to the
//        approver (the proof a GET carries), under the one app lock
//
// It keeps the shared install's row, and one row per team agent's own bot
// (TASK-1167), in its own `channel_slack_v1_installs` table, each open ask for
// an AX admin's approval of one in `channel_slack_v1_bot_requests` (TASK-1169;
// no secret, removed with its agent too), each install's three secrets in the
// credentials vault and, there too, one
// configuration token per admin who made a Slack app through AX, shared by
// every app of theirs (secrets.ts, TASK-1175), and one binding row per
// channel a team agent's bot answers in, in `channel_slack_v1_channels`
// (channel-store.ts), removed with the bot or when its agent is deleted
// (agents-deleted.ts). Each person's choice of which of their personal agents
// answers their DMs to the shared app is one row of theirs in
// `channel_slack_v1_dm_agents` (dm-agents.ts, TASK-1238; no secret, checked
// on every read, forgotten when that agent is deleted). A token an install
// kept under its own ref before TASK-1175 moves to its admin at boot, before
// any route registers (config-tokens.ts). Its only egress is
// `https://slack.com/api/<method>`, through `fetchImpl` (slack-api.ts).
//
// A verified event goes to the router (router.ts): a 1:1 DM from an admitted
// member whose verified email maps to an AX user becomes a turn of the
// personal agent they chose for their DMs, while it is still their own
// personal agent, else of their oldest (TASK-1238), in the thread's
// conversation (origin 'slack'), queued behind any other turn in it
// (turn-queue.ts). The reply streams into the Slack thread (reply-stream.ts)
// from the turn's chat events, which one subscriber per event hands to the
// running turn (turn-registry.ts).
//
// A team agent's own bot (TASK-1167) answers @mentions in the public
// channels someone invited it to: its first mention in one binds the channel
// to its agent (router.ts). Each mention becomes a turn of that agent
// (router.ts, channel-route.ts): attended, as the sender, when they can use
// the agent; external, as the bot's requester, for any other admitted
// company member (an AX user outside the team, or one with no account whose
// email is on an approved domain, `auth:is-approved-email`). Members' turns
// queue per conversation; outsiders' turns in one lane per channel. The
// shared bot connects no channel (TASK-1186; design §4b.1): a mention of it
// in a channel runs no turn, and an admitted sender is told privately to DM
// it, or to invite the team agent's own bot.
//
// What members say in a bot's channels is remembered, except in a private
// one (TASK-1188); what outsiders say never is. Before a channel turn's
// agent runs, its conversation is recorded in `channel_slack_v1_threads`,
// with whether the channel is private then and whether the thread is
// outsiders' (router.ts), and a `memory:pre-capture` subscriber
// (capture-veto.ts) refuses memory every outsiders' thread, any thread that
// had a turn while its channel was private, for good, and any thread whose
// channel is private now or no longer connected to its agent. Memory asks
// before every extraction pass and every `memory_note`, so the veto stops
// both. A member's turn also records the names its sender label shows, and
// the veto answers a thread it lets through with them, so memory files what
// the member says about themself there under their own AX key, never under
// their name (TASK-1146, TASK-1204).
//
// TASK-1170: a team admin's ask for their agent's own bot has the shared bot
// DM every AX admin it can find in the workspace (`auth:list-admins`, each
// re-proved through Slack and mapped back, bot-request-dms.ts): Approve is a
// link to Admin › Slack, and Decline a button that only a current AX admin's
// click acts on (bot-request-click.ts, the same decline Admin › Slack runs).
// Once the request is approved or declined, each DM is redrawn with who did
// it, and its requester hears from the shared bot when someone else declined
// it, or when the bot an AX admin approved for them goes live (bot-callback.ts).
// All of it runs after the app lock is free, tracked by the lifetime, and
// never changes an answer; the records for the redraw live in memory.
//
// TASK-1095: when a DM or an attended turn's agent has a call held for the
// sender's OK, the reply ends with the ask and a prompt follows it in the
// thread (turn.ts, prompt-post.ts): the decision's summary, with Allow and
// Deny. The open prompts live in one in-memory registry (prompts.ts). A click
// comes in on the interactions route and goes through the click gate
// (answers.ts), which lets only the person who asked answer, re-proving who
// they are first; its answer for a decision (decision-answer.ts) calls
// `decisions:approve` or `decisions:dismiss` as the asker, and after an Allow
// the agent's next turn is followed into the thread (turn.ts
// `followContinuation`) and bound to the conversation (TASK-1150:
// `conversations:bind-session`). External turns never get buttons. A host the
// sandbox was refused mid-turn (the egress wall's `chat:permission-request`
// card) gets a prompt after the reply too, and its Allow, as the asker, lets
// that host through for the conversation's live session, then keeps it on
// the agent's allowed sites (added by the asker; on a team agent it covers
// every member and an outsider's turn), even once that session has ended
// (permission-prompts.ts: `proxy:add-host`, then `host-grants:grant`,
// TASK-1208, TASK-1212). So does a catalog skill the
// agent asked to use (request_capability's card): its Allow reads the
// conversation back as the asker and checks its agent, as the web app's
// `/api/chat/permission-decision` does, then attaches the skill
// (`conversations:get`, then `agent:apply-capability-grant`). A skill that
// needs a key gets a link to the web app instead: Slack never collects one.
// ---------------------------------------------------------------------------

export const PLUGIN_NAME = '@ax/channel-slack';

export interface ChannelSlackConfig {
  /**
   * Where Slack reaches AX (the events URL and the OAuth redirect in the app
   * manifest) and where the admin is sent back to. http or https; only an
   * https origin can connect a workspace (Slack refuses plain http).
   */
  publicOrigin: string;
  /** Test seam. Default: the global fetch, looked up at call time. */
  fetchImpl?: typeof fetch;
  /** Epoch milliseconds. Test seam. */
  now?: () => number;
  /**
   * Whether init moves each install's old per-install configuration token to
   * its person (config-tokens.ts, TASK-1175). Default true: the host does.
   * `ax admin reset-bootstrap` passes false, so only the host moves tokens,
   * and a CLI newer than the host never empties rows that host still reads.
   */
  moveConfigTokens?: boolean;
}

const RESET_CLEANUP = 'bootstrap:reset-cleanup';
const AGENTS_DELETED = 'agents:deleted';
const RESET_CLEANUP_KEY = `${PLUGIN_NAME}/bootstrap-reset-cleanup`;
/** The subscriber name for the four chat events Slack turns read. */
export const TURN_EVENTS_KEY = `${PLUGIN_NAME}/turns`;

const HELD_DEGRADATION = 'a call held in a Slack turn links to Today instead of showing Allow and Deny buttons';
const SKILL_DEGRADATION = 'a skill request in a Slack turn links to the web app instead of showing buttons';
const CONNECTOR_DEGRADATION = 'a connector request in a Slack turn links to the web app instead of showing buttons';

const RESET_LEFT_APP_HINT =
  'The reset removed this install from AX, not from Slack. Delete the app at ' +
  'https://api.slack.com/apps and revoke its configuration token.';

function invalidConfig(message: string): PluginError {
  return new PluginError({ code: 'invalid-config', plugin: PLUGIN_NAME, message });
}

/** The origin as given, once it parses as an absolute http(s) URL. */
function checkPublicOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalidConfig('publicOrigin must be an absolute http(s) URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw invalidConfig('publicOrigin must use http or https');
  }
  return raw;
}

/** Run every undo, newest first. One that throws doesn't stop the rest. */
function unwind(undos: Array<() => void>): void {
  while (undos.length > 0) {
    const undo = undos.pop();
    try {
      undo?.();
    } catch {
      // A route that won't unregister is http-server's to report; keep going.
    }
  }
}

export function createChannelSlackPlugin(config: ChannelSlackConfig): Plugin {
  const publicOrigin = checkPublicOrigin(config.publicOrigin);
  const fetchImpl: typeof fetch = config.fetchImpl ?? ((input, init) => fetch(input, init));
  const now = config.now ?? (() => Date.now());

  let lifetime: Lifetime | undefined;
  // Everything init registered, undone in reverse by shutdown (or by a failed init).
  const undos: Array<() => void> = [];

  return {
    manifest: {
      name: PLUGIN_NAME,
      version: '0.0.0',
      registers: [SLACK_AUGMENT_HOOK],
      calls: [
        'http:register-route',
        'auth:require-user',
        'auth:get-user',
        'database:get-instance',
        'credentials:get',
        'credentials:set',
        'credentials:delete',
        'auth:find-user-by-email',
        'auth:is-approved-email',
        // A bot request's DMs (TASK-1170): who the AX admins are, with a verified email.
        'auth:list-admins',
        'agents:list-for-user',
        'agents:resolve',
        'agents:can-set-shared-credential',
        'conversations:find-or-create',
        'agent:invoke',
      ],
      optionalCalls: [
        { hook: 'branding:get', degradation: 'the default bot name is "ax"' },
        {
          // The Stop chat-orchestrator registers next to agent:invoke, so this
          // adds no new edge to the plugin graph.
          hook: 'agent:interrupt',
          degradation: 'a Slack turn that reaches the 15-minute cap ends its Slack reply but runs on until it finishes',
        },
        // A team's name: a bot request's, in Admin › Slack's list (bot-requests.ts).
        {
          hook: 'teams:list-for-user',
          degradation: "Admin › Slack's list of bot requests names no team",
        },
        // The approval buttons (TASK-1095). Each is looked at with
        // `bus.hasService` before it is called; without them a call held in
        // a Slack turn links to Today, as before.
        { hook: 'decisions:recent-for-conversation', degradation: HELD_DEGRADATION },
        { hook: 'decisions:get', degradation: HELD_DEGRADATION },
        { hook: 'decisions:approve', degradation: HELD_DEGRADATION },
        { hook: 'decisions:dismiss', degradation: HELD_DEGRADATION },
        // Allow on a refused host's prompt (permission-prompts.ts). Without
        // it the turn offers no prompt for the host (turn.ts checks first).
        { hook: 'proxy:add-host', degradation: 'a blocked host in a Slack turn is not offered for approval' },
        // Then the host is kept on the agent's allowed sites, added by the
        // asker (@ax/host-grants, TASK-1208; the agent's, so a team agent's
        // whole team reaches it, TASK-1212). Without it, an Allow's line says
        // "for now" (permission-prompts.ts checks first).
        {
          hook: 'host-grants:grant',
          degradation: 'a website allowed from Slack is let through for the live session only, not kept for the agent',
        },
        // Allow on a skill prompt: the conversation read back (its owner and
        // agent), then the grant (permission-prompts.ts). Without either, a
        // skill card gets a link to the web app instead (skillPromptFor).
        { hook: 'agent:apply-capability-grant', degradation: SKILL_DEGRADATION },
        { hook: 'conversations:get', degradation: SKILL_DEGRADATION },
        // Allow on a connector prompt: after the same read back, the
        // connector's own, then the add. Without either, a link as well.
        { hook: 'connectors:get', degradation: CONNECTOR_DEGRADATION },
        { hook: 'agents:attach-connector', degradation: CONNECTOR_DEGRADATION },
        // An Allow binds the continuation it woke to the conversation, as the web app does (decision-answer.ts).
        {
          hook: 'conversations:bind-session',
          degradation:
            "an Allow's continuation isn't bound to its conversation, so a skill Allow or the idle reaper can end it, and the 15-minute cap can't stop it",
        },
      ],
      subscribes: [RESET_CLEANUP, AGENTS_DELETED, MEMORY_PRE_CAPTURE_HOOK, ...TURN_EVENT_HOOKS],
    },

    async init({ bus }) {
      const initCtx = makeAgentContext({
        sessionId: 'init',
        agentId: PLUGIN_NAME,
        userId: 'system',
      });
      const logger = initCtx.logger;

      // TASK-1094: the capture veto (capture-veto.ts), subscribed
      // FIRST, before the database is ready, as @ax/routines does with its
      // own: ipc-http listens from its own init, so a runner reporting into a
      // freshly restarted host can end a turn, and start a memory pass, while
      // this plugin is still starting. Until the store is ready the lookup
      // waits, inside the veto's deadline, so a slow start refuses instead
      // of letting the pass through. It is the one subscription shutdown
      // leaves on the bus (see shutdown below); a failed init takes it off.
      let channelsReady!: (channels: ChannelStore) => void;
      const ready = new Promise<ChannelStore>((resolve) => {
        channelsReady = resolve;
      });
      const stopCaptureVeto = subscribeCaptureVeto(bus, {
        getThread: async (conversationId) => (await ready).getThread(conversationId),
        get: async (installId, channelId) => (await ready).get(installId, channelId),
      });

      try {
        const { db: shared } = await bus.call<unknown, { db: Kysely<unknown> }>(
          'database:get-instance',
          initCtx,
          {},
        );
        const db = shared as Kysely<ChannelSlackDatabase>;
        await runMigrations(db);

        const store = createInstallStore(db);
        const channelStore = createChannelStore(db);
        // Which personal agent answers each person's DMs (TASK-1238).
        const dmAgents = createDmAgentStore(db);
        channelsReady(channelStore);
        // One store for the events route, the admin routes and the team
        // agents' bots, so every change the others make to an install's
        // secrets (a disconnect, a failed connect's undo, a bot's removal)
        // drops the signing secret the events route keeps.
        const secrets = cacheSigningSecrets(createSecretStore(bus, { logger }), {
          ttlMs: SIGNING_SECRET_CACHE_TTL_MS,
          max: SIGNING_SECRET_CACHE_MAX,
          now,
        });
        // TASK-1175: a configuration token an install kept under its own ref
        // moves to the install's person. After the migrations, which bring
        // the table it lists up to date, and before any route registers: a
        // route serves as soon as it does, and reads only the person's token.
        // It never throws, so it never fails the boot: a fault is logged, and
        // that person's old tokens wait for the next boot. Off for the CLI
        // reset (`moveConfigTokens: false`): only the host moves them.
        if (config.moveConfigTokens !== false) await moveConfigTokens({ store, secrets, logger });
        const api = createSlackApi({ fetchImpl });
        const life = createLifetime();
        lifetime = life;
        const registry = createTurnRegistry({ logger });
        // Approval prompts that are open, in memory: a restart closes them (the
        // same request still waits in Today). Unguessable ids need real bytes.
        const prompts = createPromptRegistry({ now, randomBytes, ttlMs: PROMPT_TTL_MS, max: PROMPT_MAX });
        // DM turns and members' channel turns, one lane per conversation.
        const queue = createKeyedQueue({ maxPerKey: MAX_TURNS_PER_CONVERSATION });
        // Outsiders' channel turns, one lane per channel (router.ts).
        const externalQueue = createKeyedQueue({ maxPerKey: MAX_EXTERNAL_TURNS_PER_CHANNEL });
        // Slack's word on a bound channel (TASK-1184): asked when each channel
        // turn starts, and again before an Allow carries a held turn on
        // (answers.ts, TASK-1188). One instance, so both share its kept answers.
        const channelCheck = createChannelCheck({ api, now, ttlMs: CHANNEL_CHECK_TTL_MS, max: CHANNEL_CHECK_MAX });
        // Names for the people a message mentions (TASK-1190), kept across turns.
        const mentionNames = createMentionNames({
          api,
          now,
          ttlMs: MENTION_NAME_TTL_MS,
          max: MENTION_NAME_CACHE_MAX,
          perMessage: MENTION_LOOKUPS_PER_MESSAGE,
        });

        // What a turn, and the follow-up to an Allow, run on: one set, so both
        // post prompts into, and stream replies to, the same registries.
        const turnDeps: TurnDeps = { bus, api, registry, prompts, publicOrigin, logger, clock: systemClock };

        // The one app lock: every Slack app's create, change and delete, and
        // every use of a person's configuration token, by Admin › Slack and
        // by the team agents' own bots alike. Bot names are unique across
        // both, and one person's token serves every app they made, so nothing
        // narrower would do. It isn't re-entrant (mutex.ts): code that runs
        // under it never takes it again.
        const appLock = createMutex();
        // A team agent's own Slack bot (TASK-1167), on the same cached secret
        // store as the events route, so removing a bot drops the signing
        // secret that route keeps for it.
        const bots = createBots({
          bus,
          installs: store,
          secrets,
          api,
          lock: appLock,
          publicOrigin,
          logger,
          now,
          randomBytes,
        });
        // A bot request's Slack DMs (TASK-1170): the shared bot DMs the AX
        // admins when one opens, redraws their DMs when it is approved or
        // declined, and tells its requester. Told only once the app lock is
        // free, tracked by the lifetime (shutdown drains it), never awaited.
        const botRequestDms = createBotRequestDms({
          bus,
          api,
          installs: store,
          secrets,
          lifetime: life,
          publicOrigin,
          logger,
          now,
        });
        // Asking an AX admin to approve such a bot (TASK-1169): its approve
        // makes the bot through `bots`' one create path, under the same lock.
        const botRequests = createBotRequests({
          bus,
          installs: store,
          secrets,
          bots,
          dms: botRequestDms,
          lock: appLock,
          publicOrigin,
          logger,
          randomBytes,
        });
        // Renaming a live bot or changing its picture (TASK-1171), and its
        // approver's Replace (TASK-1173), use the approver's configuration
        // token, so they take the same lock as every other use of a person's
        // token, on the same cached secret store. A Claim (TASK-1173) asks the
        // claimer's rights again on the bus, under that lock too.
        const botChanges = createBotChanges({
          bus,
          installs: store,
          secrets,
          api,
          lock: appLock,
          publicOrigin,
          logger,
          now,
          randomBytes,
        });

        const routes: RouteSpec[] = [
          ...createAdminRoutes({
            bus,
            store,
            secrets,
            api,
            lock: appLock,
            publicOrigin,
            logger,
            now,
            randomBytes,
          }),
          // Admin › Slack's list of the team agents' own bots and its Disconnect
          // (TASK-1172), and a bot approver's Replace (TASK-1173): behind the
          // same admin gate, on the same `bots` and `botChanges`, which take the
          // one app lock themselves.
          ...createAdminBotRoutes({ bus, bots, changes: botChanges, logger }),
          // Admin › Slack's bot requests: the same admin gate and CSRF check.
          ...createBotRequestAdminRoutes({ bus, requests: botRequests, logger }),
          {
            method: 'POST',
            path: EVENTS_ROUTE_PATH,
            // Slack can't send our CSRF header. The route is authenticated by
            // the v0 signature over the raw body and the install id in the path.
            bypassCsrf: true,
            maxBodyBytes: EVENTS_MAX_BODY_BYTES,
            handler: createEventsHandler({
              store,
              secrets,
              lifetime: life,
              seen: createSeenEvents({ ttlMs: EVENT_DEDUPE_TTL_MS, max: EVENT_DEDUPE_MAX }),
              dispatch: createEventRouter({
                ...turnDeps,
                secrets,
                installs: store,
                queue,
                channels: channelStore,
                // Read on every DM, never written here (TASK-1238).
                dmAgents,
                externalQueue,
                channelCheck,
                mentionNames,
              }),
              logger,
              now,
            }),
          },
          {
            method: 'POST',
            path: INTERACTIONS_ROUTE_PATH,
            // Same as the events route: Slack can't send our CSRF header, and
            // the signature and the install id in the path authenticate it.
            bypassCsrf: true,
            maxBodyBytes: INTERACTIONS_MAX_BODY_BYTES,
            handler: createInteractionsHandler({
              store,
              secrets,
              lifetime: life,
              logger,
              now,
              onClick: createClickHandler({
                bus,
                api,
                secrets,
                prompts,
                channels: channelStore,
                channelCheck,
                publicOrigin,
                logger,
                answers: {
                  decision: createDecisionAnswer({
                    bus,
                    publicOrigin,
                    follow: (c) => void followContinuation(turnDeps, c),
                  }),
                  host: createHostAnswer({ bus }),
                  skill: createSkillAnswer({ bus, publicOrigin }),
                  connector: createConnectorAnswer({ bus, publicOrigin }),
                },
              }),
              // Decline in a bot request's DM (TASK-1170): the clicker re-proved
              // as an AX admin, then the same decline Admin › Slack runs, as her.
              onBotRequestClick: createBotRequestClickHandler({
                bus,
                api,
                secrets,
                requests: botRequests,
                logger,
              }),
            }),
          },
          // These keep http-server's CSRF check: the caller is a signed-in browser.
          // The bot routes reach the same `bots` as agents:deleted, and `botChanges`,
          // both under the one app lock, and the ask routes the same `botRequests`
          // as Admin › Slack. The section itself reads only the stores: no Slack
          // client and no vault (invariant 5). A personal agent's section reads
          // its owner's DM choice as the router does, and its DM agent route
          // writes it, for its owner alone (TASK-1238).
          ...createAgentSlackRoutes(
            { bus, installs: store, channels: channelStore, dmAgents, logger },
            bots,
            botRequests,
            botChanges,
          ),
          // Where Slack sends a bot's approver back after Allow: signed in, the
          // OAuth state bound to them, and the bot finished under the same lock.
          // A bot that went live is handed to its request's DMs once the lock is free.
          createBotCallbackRoute({
            bus,
            installs: store,
            lock: appLock,
            bots,
            dms: botRequestDms,
            publicOrigin,
            logger,
            now,
          }),
        ];

        for (const route of routes) {
          const { unregister } = await bus.call<RouteSpec, { unregister(): void }>(
            'http:register-route',
            initCtx,
            route,
          );
          undos.push(unregister);
        }
        subscribeResetCleanup(bus, store, secrets, logger);
        undos.push(() => {
          bus.unsubscribe(RESET_CLEANUP, RESET_CLEANUP_KEY);
        });
        undos.push(subscribeAgentsDeleted(bus, { channels: channelStore, dmAgents, bots }, logger));
        undos.push(subscribeTurnEvents(bus, registry, TURN_EVENTS_KEY));
        // Undone first: turns not yet started are dropped from both lanes,
        // and each install's count is logged once (those senders never get a
        // reply). Running ones are left to finish (or be cut short by the
        // exit); nothing awaits them.
        undos.push(() => {
          const dropped = new Map<string, number>();
          for (const lane of [queue, externalQueue]) {
            for (const { group, count } of lane.close()) dropped.set(group, (dropped.get(group) ?? 0) + count);
          }
          for (const [installId, count] of dropped) {
            try {
              logger.warn('slack_turns_dropped', { installId, reason: 'shutting-down', count });
            } catch {
              // A log line never stops the shutdown.
            }
          }
        });
        // Last: the bus can't take a service back, so a failed init registers nothing (TASK-1131).
        const turnNote = createSlackTurnNote(registry);
        bus.registerService<SystemPromptAugmentInput, SystemPromptAugmentOutput>(
          SLACK_AUGMENT_HOOK,
          PLUGIN_NAME,
          async (ctx) => turnNote(ctx),
          { returns: SystemPromptAugmentOutputSchema },
        );
      } catch (err) {
        // A failed init fails the boot (the kernel shuts the other plugins
        // down, memory with them), so it leaves nothing on the bus, its veto
        // included.
        unwind(undos);
        stopCaptureVeto();
        lifetime = undefined;
        throw err;
      }
    },

    stopAdmission() {
      lifetime?.stopAdmission();
    },

    async shutdown() {
      // No new deliveries first, then drain the dispatches already acked.
      // The memory veto stays subscribed: a channel turn still running (nothing
      // awaits it) can end after this, and memory, shut down in its own turn,
      // can still run a pass on it. Until the database closes the veto answers
      // as before; after that every lookup fails, and it refuses (fails closed).
      lifetime?.stopAdmission();
      unwind(undos);
      await lifetime?.drain();
    },
  };
}

/**
 * `ax admin reset-bootstrap` wipes every credential, so an install row left
 * behind would read as "connected" with no secrets. Remove them all, logging
 * each deleted one's app id (the row was the only record of it, and the app
 * stays live in Slack). Every kind: the reset deletes every agent too,
 * without announcing it, so a team agent's bot (TASK-1167) left behind would
 * name an agent that is gone. Each line says its install's kind. The lines
 * come from the delete's own RETURNING, so they name exactly what is gone:
 * never a row a racing connect added between a read and the delete, and
 * nothing at all when the delete fails. A failure
 * is logged code-only and doesn't fail the reset (the bus never lets a
 * subscriber's throw do that either); re-running the reset retries it.
 *
 * credentials-store-db wipes the vault before this runs, and the admin routes
 * don't wait for a reset: a step that still finds its install's row can store
 * a secret after the wipe (the configuration token a Rename's or a Replace's
 * rotate just minted, an OAuth callback's bot token, a Connect's secrets). So
 * once the rows are gone, whatever is still stored of each removed install's
 * secrets goes too. So does the configuration token of each removed install's
 * person (one per person, TASK-1175), unless an install or a leftover app
 * still names them (config-tokens.ts): the reset deletes no leftover app,
 * which is still on Slack, and only its maker's token can delete it. A check
 * that fails keeps the token, logged by install, stage and code; re-running
 * the reset wipes it with the vault. A Rename or Replace that stores its
 * token later finds the row gone and takes the token back itself, by the same
 * rule (admin-routes.ts). Only what is still stored is deleted: the vault
 * deletes by writing an empty row in a secret's place, and a reset leaves no
 * credential rows behind.
 *
 * The reset runs in the CLI's own process, which loads this plugin for that
 * reason, so the `clear()` below empties the CLI's signing-secret cache, not
 * the running host's. The host's copy of a wiped secret lasts at most
 * `SIGNING_SECRET_CACHE_TTL_MS` (60 s), and with the rows gone every event is
 * refused as an unknown install anyway, before any secret is read.
 */
function subscribeResetCleanup(
  bus: HookBus,
  store: InstallStore,
  secrets: SigningSecretCache,
  logger: Logger,
): void {
  bus.subscribe(RESET_CLEANUP, RESET_CLEANUP_KEY, async () => {
    secrets.clear();
    let removed: RemovedInstall[] = [];
    try {
      // The row is the only record of the Slack app's id, and the app stays
      // live in Slack after the delete. Say which ones, by id only (no
      // secret, no client id), so the operator can remove them.
      removed = await store.removeAll();
      for (const install of removed) {
        logger.warn('slack_install_removed_by_reset', {
          installId: install.installId,
          appId: install.appId,
          teamId: install.teamId,
          kind: install.kind,
          hint: RESET_LEFT_APP_HINT,
        });
      }
    } catch (err) {
      try {
        logger.error('slack_reset_cleanup_failed', { code: logCode(err) });
      } catch {
        // Nothing left to report it with.
      }
    }
    // Outside the try, so a log line that throws can't leave a secret behind.
    for (const install of removed) await deleteLeftoverSecrets(secrets, install);
    // Then each removed install's person's own token (TASK-1175), once per
    // person, named in a log line by their first removed install.
    const people = new Map<string, RemovedInstall>();
    for (const install of removed) {
      if (!people.has(install.connectedByUserId)) people.set(install.connectedByUserId, install);
    }
    for (const install of people.values()) {
      await releaseConfigToken({ store, secrets }, install, {
        // Read first, so a token the wipe already took leaves no tombstone row.
        onlyIfStored: true,
        // A failed check keeps the token (an error); a failed read is
        // followed by the delete anyway (a warning).
        onFault: (err, step) => {
          try {
            const fields = {
              installId: install.installId,
              stage: step === 'read' ? 'read-config-token' : 'release-config-token',
              code: logCode(err),
            };
            if (step === 'read') logger.warn('slack_reset_cleanup_failed', fields);
            else logger.error('slack_reset_cleanup_failed', fields);
          } catch {
            // Nothing left to report it with; what happens to the token doesn't change.
          }
        },
      });
    }
    return undefined;
  });
}

/**
 * Delete whatever is still stored of a removed install's secrets. A read that
 * fails is no proof a secret is gone, so that one is deleted anyway. Never
 * throws: `remove` logs a failed delete by install, name and code.
 */
async function deleteLeftoverSecrets(secrets: SecretStore, install: RemovedInstall): Promise<void> {
  // Read as no one in particular, as `remove` deletes: the admin who
  // connected the install may be gone with the reset, and a global-only read
  // doesn't depend on who asks.
  const owner: SecretOwner = { installId: install.installId, connectedByUserId: 'system' };
  for (const name of SECRET_NAMES) {
    let stored = true;
    try {
      stored = (await secrets.get(owner, name)) !== null;
    } catch {
      // Unknown: delete it.
    }
    if (stored) await secrets.remove(install, name);
  }
}
