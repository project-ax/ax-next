#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import {
  query,
  type SDKAssistantMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { parseModelRef } from '@ax/core';
import type {
  ContentBlock,
  ImageBlock,
  TextBlock,
} from '@ax/ipc-protocol';
import { createInterruptProcesses, ToolTerminationError } from './interrupt-processes.js';
import { createCanUseTool } from './can-use-tool.js';
import { buildPolicySettings, pinRemoteSettings } from './cli-policy-settings.js';
import { createConfigChangeHook } from './config-change.js';
import { createHostMcpServer } from './host-mcp-server.js';
import {
  buildActivityPhraseMap,
  buildToolCacheEnv,
  buildHomeBinEnv,
  buildTtyHintEnv,
  commitTrace,
  buildPythonVenvEnv,
  createHeldCallRegistry,
  createHoldLatch,
  drainHoldLatch,
  runRunner,
  waitForAssignment,
  runnerHomeDir,
  type Loop,
  type LoopContext,
  type RunnerDeps,
} from '@ax/agent-runner-core';
import { HELD_TOOL_RESULT_TEXT } from './held-calls.js';
import { buildBackgroundTasksEnv } from './background-tasks-env.js';
import { buildBundledSkillsEnv } from './bundled-skills-env.js';
import { buildInstructionFilesEnv } from './instruction-files-env.js';
import { buildSkillListingEnv } from './skill-listing-env.js';
import { buildTelemetryEnv } from './telemetry-env.js';
import { createPostToolUseHook } from './post-tool-use.js';
import { createPreToolUseHook } from './pre-tool-use.js';
import { createSandboxMcpServer } from './sandbox-mcp-server.js';
import { loadProjectedMcpServers } from './projected-mcp-servers.js';
import { readProjectedSkills } from './projected-skills.js';
import { keepCliMarkupAsText } from './cli-markup-text.js';
import { keepSlashAsText } from './slash-text.js';
import {
  ALLOWED_SDK_BUILTINS,
  DENIED_SDK_BUILTINS,
  MCP_HOST_SERVER_NAME,
  MCP_SANDBOX_SERVER_NAME,
  activityPhraseForSdkName,
  sdkDisallowedToolNames,
} from './tool-names.js';
import {
  hasResumableTranscript,
  readLastTurnUuid,
  waitForTranscriptUuid,
} from './turn-end-uuid.js';
import { createJsonlTranscriptSource } from './jsonl-transcript-source.js';
import { prepareTranscriptDir, sdkTranscriptDir } from './transcript-dir.js';
import { createTurnUsageAccumulator } from './turn-usage.js';
import { createConnectorAuthReporter } from './connector-auth-report.js';

// ---------------------------------------------------------------------------
// Runner entry binary (claude-sdk variant).
//
// Everything that is NOT the agent loop — env read, IPC client, uploads,
// skills projection, inbox wiring, the turn-end transcript ship,
// `event.chat-end`, and the 0/1/2 exit-code contract — lives in
// `runRunner` (@ax/agent-runner-core). This file is the Claude Agent SDK
// loop it drives: the `query()` options literal, the `for await` message
// pump, the two MCP servers, the PreToolUse/PostToolUse hook adapters, and
// the SDK-specific transcript reads (`turn-end-uuid.ts`,
// `jsonl-transcript-source.ts`).
//
// Shape: one persistent `query()` driven by an async generator that pulls
// user messages from the shell's inbox. That keeps a single SDK session
// alive for the life of the runner instead of spawning a fresh one per
// chat turn — the SDK's internal conversation history carries across
// turns automatically.
//
// The runner holds NO LLM credentials (invariant I5). The vendored
// @anthropic-ai/claude-agent-sdk calls api.anthropic.com through the
// host-side credential-proxy (see proxy-startup.ts); the SDK's outbound
// x-api-key carries an `ax-cred:<hex>` placeholder that the proxy
// substitutes for the real Anthropic key mid-flight. If the sandbox is
// compromised, the real key never entered this process.
//
// Exit codes (the spawning host branches on these) are owned by runRunner:
//   0 — chat completed normally (inbox returned cancel; SDK drained).
//   1 — terminated abnormally (SDK threw, IPC errored after retries, etc.).
//   2 — fatal during bootstrap (missing env, initial tool.list failure).
// ---------------------------------------------------------------------------

/**
 * The credential-proxy registry's placeholder shape
 * (`packages/credential-proxy/src/registry.ts`). Deliberately duplicated from
 * `proxy-startup.ts` rather than exported across the package boundary: the
 * point of a defense-in-depth check is that it is an INDEPENDENT check. If the
 * format ever changes, both copies fail loudly instead of one silently
 * inheriting the other's mistake.
 */
const PLACEHOLDER_RE = /^ax-cred:[0-9a-f]{32}$/;

export {
  createArtifactPublishExecutor,
  createShowVisualExecutor,
  createSkillProposeExecutor,
} from '@ax/agent-runner-core';
export type {
  ArtifactPublishOutput,
  CreateArtifactPublishExecutorOptions,
  CreateShowVisualExecutorOptions,
  ShowVisualOutput,
} from '@ax/agent-runner-core';

export function createClaudeSdkLoop(deps: RunnerDeps): Loop {
  const {
    client,
    env,
    agentConfig,
    tools,
    localDispatcher,
    proxyStartup,
    pythonVenvReady,
    // The shell calls it `homeDir`; inside this loop it IS the SDK subprocess's
    // HOME + cwd, which is what every comment below calls it.
    homeDir: sdkHome,
    systemPrompt,
    resumeSessionId,
  } = deps;

  return {
    async run(ctx: LoopContext): Promise<number> {
      // Per-turn transcript-flush wait (2026-05-22 conversations:get-latency fix).
      // The Anthropic Agent SDK writes the assistant turn's jsonl line AFTER it
      // yields `result`, so the per-turn transcript ship the shell runs at the
      // turn boundary would otherwise read the jsonl BEFORE the reply lands and
      // ship a delta missing it. Under idle-keepalive the warm runner doesn't
      // drain the SDK loop (no final ship) until idle-reap, so the reply stayed
      // unreadable via conversations:get for the whole idle window (minutes). We
      // wait for the new assistant line before each per-turn ship so EVERY
      // turn's delta carries its own reply. Timeout/interval are env-tunable
      // (tests set 0 to skip the wait); production defaults are 5 s / 50 ms. On
      // timeout we fall through to the prior behavior — the next turn's ship or
      // the final ship still captures the line — so the wait is a strict
      // improvement.
      const parsedFlushTimeout = Number.parseInt(
        process.env.AX_TURN_FLUSH_TIMEOUT_MS ?? '',
        10,
      );
      const parsedFlushInterval = Number.parseInt(
        process.env.AX_TURN_FLUSH_INTERVAL_MS ?? '',
        10,
      );
      const flushTimeoutMs = Number.isFinite(parsedFlushTimeout)
        ? parsedFlushTimeout
        : 5000;
      const flushIntervalMs =
        Number.isFinite(parsedFlushInterval) && parsedFlushInterval > 0
          ? parsedFlushInterval
          : 50;

      const hostMcpServer = createHostMcpServer({ client, tools });

      const sandboxMcpServer = createSandboxMcpServer({
        dispatcher: localDispatcher,
        tools,
      });

      // The CLAUDE_CONFIG_DIR the SDK subprocess gets (providerEnv), falling
      // back to this process's (where the k8s materializer wrote). Both reads
      // below happen once, at boot, AFTER runRunner materialized the
      // projection under `<configDir>/skills/` and BEFORE the model has had a
      // turn.
      const configDir =
        proxyStartup.providerEnv['CLAUDE_CONFIG_DIR'] ?? process.env['CLAUDE_CONFIG_DIR'];

      // TASK-760: connector MCP servers. The host projection writes them as a
      // `.mcp.json` per connector bundle under `$CLAUDE_CONFIG_DIR/skills/`, but
      // the SDK CLI never reads a skill dir's `.mcp.json` (only project scope —
      // deliberately off — and plugin roots), so the runner loads them itself
      // and passes them explicitly below. See projected-mcp-servers.ts for the
      // trust shape.
      const connectorMcp = await loadProjectedMcpServers(configDir);

      // TASK-1207: the skills AX installed, by folder name. The PreToolUse hook
      // refuses a `Skill` call for anything else, which is how the CLI's own
      // bundled skills stay out of reach. A projection that couldn't be read
      // refuses every call and says why. See projected-skills.ts.
      const projectedSkills = await readProjectedSkills(configDir);

      // TASK-271: bare-ax-name → host-authored activityPhrase, attached to
      // the tool-use chunks/blocks below so the transcript can render a
      // human-readable label. The SDK wire name is normalized via
      // classifySdkToolName (strips our mcp__<server>__ prefixes); unknown
      // and disabled names simply miss and emit without a phrase.
      const phraseByAxName = buildActivityPhraseMap(tools);

      // Per-turn content-block accumulators. Drained at the SDK `result`
      // boundary into the shell's endTurn so @ax/conversations can persist the
      // turn (Task 3 of Week 10–12). We track assistant and tool turns
      // separately because they emit as distinct chat:turn-end events:
      //   - assistant: text + thinking + tool_use blocks observed in
      //     `assistant` SDK messages within the current turn.
      //   - tool: tool_result blocks observed in `user` SDK messages whose
      //     content is the SDK echoing the tool-result back into the
      //     transcript. Replay (Task 15) needs these to reconstruct the
      //     conversation; the user-side text the human typed already
      //     reaches the conversation table via POST /api/chat/messages
      //     (Task 9), so we deliberately skip plain-text user blocks here.
      let turnContentBlocks: ContentBlock[] = [];
      let turnToolResultBlocks: ContentBlock[] = [];
      // One latch for the whole loop, tripped by the PreToolUse hook on a
      // hold and drained per turn at the `result` boundary below. The SDK's
      // own `continue:false` is what actually stops the loop — unlike the
      // aisdk runner, where the latch IS the stop mechanism. Here it only
      // records WHICH decision stopped the turn.
      const holdLatch = createHoldLatch();
      // Which of this turn's tool calls were held, so the tool_result branch
      // below can publish the human's line for them instead of the model's
      // hold note (which the CLI returns flagged `is_error`). Same per-turn
      // lifetime as the latch, cleared at the same `result` boundary.
      const heldCalls = createHeldCallRegistry();
      // The uuid of the turn's MOST-RECENT assistant message (SDKAssistantMessage
      // .uuid). The SDK assigns this id to the jsonl line it writes for the
      // message. The per-turn transcript ship waits for THIS uuid to land in the
      // jsonl first, so the turn's closing-text line is durable even on a
      // tool-using turn (whose intermediate tool_use line lands first). Reset at
      // each `result` boundary; the gate skips the wait when the turn produced no
      // assistant message. See waitForTranscriptUuid (TASK-11).
      let turnLastAssistantUuid: string | undefined;
      // What the current turn has cost so far (TASK-692, per-user spend limits).
      // Fed by every `assistant` message (sub-agents included), drained into
      // `endTurn({ usage })` at the `result` boundary — draining is also the
      // reset, so a turn never inherits the previous one's tokens. `model` is
      // the agent's full `provider/model-id` ref, which is what the host prices.
      const turnUsage = createTurnUsageAccumulator(agentConfig.model);
      // TASK-842: a connector server that refused us (at init, or a connector
      // tool error mid-turn) is reported to the host, which re-checks it
      // itself. Fire-and-forget; see connector-auth-report.ts.
      const connectorAuth = createConnectorAuthReporter((report) =>
        client.event('event.connector-auth-failure', report),
      );

      // Inbox → SDK user-message generator. Closing via `return` on cancel
      // tells the SDK no more user messages are coming, which lets the outer
      // `for await (msg of queryIter)` drain naturally and exit. The shell owns
      // the pull (inbox long-poll, reqId capture, copying new uploads into the
      // scratch root, attachment translation); we only wrap what it hands back
      // in the SDK's message shape.
      //
      // Phase E (2026-05-09): no more replay-from-DB. The SDK's
      // `resume(sessionId)` rehydrates the transcript from its own on-disk
      // store (`$CLAUDE_CONFIG_DIR/projects/<cwd-slug>/<sessionId>.jsonl`,
      // rebuilt from the host store by the shell's resume restore) when
      // `resumeSessionId !== null`. The
      // generator only yields live inbox messages; prior turns are the
      // SDK's responsibility to surface to the model.
      async function* userMessages(): AsyncGenerator<SDKUserMessage> {
        for (;;) {
          const next = await ctx.nextMessage();
          if (next === null) return;
          yield {
            type: 'user',
            parent_tool_use_id: null,
            // TASK-708: the shell's id for this message. With
            // `--replay-user-messages` (below) the CLI echoes it back as the
            // message is consumed — including when it is folded into a turn
            // already running — which is how the shell learns which turn
            // answered it.
            uuid: next.id as NonNullable<SDKUserMessage['uuid']>,
            // Cast: SDKUserMessage.message.content is typed `string` today, but
            // the SDK accepts content-block arrays at runtime (the SDK's outbound
            // schema permits both shapes; the type just hasn't been widened yet).
            // Phase 3 may upstream a proper type widening to the SDK pin.
            //
            // TASK-1217: text that starts with `/` gets an invisible U+200B in
            // front, so the CLI reads it as words and never runs it as one of
            // its own commands (bundled-skill expansion outside tool.pre-call,
            // `/clear` switching sessions). Only this copy changes; see
            // slash-text.ts.
            //
            // TASK-1220: the same invisible U+200B goes in front of every `@`
            // mention (the CLI would read that file with no PreToolUse) and
            // inside every CLI markup tag (the text would pose as the CLI's
            // own message). See cli-markup-text.ts.
            message: {
              role: 'user',
              content: keepSlashAsText(keepCliMarkupAsText(next.content)),
            } as never,
          };
        }
      }

      // Python venv PATH layer, computed up front so the $HOME/bin layer below can
      // read the venv-adjusted PATH and append AFTER it (the env literal can't
      // reference its own earlier keys). buildPythonVenvEnv returns {} when the
      // venv isn't ready, in which case the base proxy-allowlist PATH is the input
      // to buildHomeBinEnv. See python-venv.ts / home-bin-env.ts.
      const pythonVenvEnv = buildPythonVenvEnv({
        ephemeralRoot: pythonVenvReady ? env.ephemeralRoot : undefined,
        currentPath: proxyStartup.providerEnv.PATH,
        caCertFile:
          proxyStartup.providerEnv.SSL_CERT_FILE ??
          proxyStartup.providerEnv.NODE_EXTRA_CA_CERTS,
      });

      // Provider-agnostic model refs (PR 2): `agentConfig.model` is a
      // `provider/model-id` ref (e.g. `anthropic/claude-sonnet-4-6`), not a
      // raw Anthropic model id. Parse it BEFORE constructing query() so a
      // malformed or non-Anthropic ref fails the turn loudly instead of
      // reaching the SDK. This runner drives the Claude Agent SDK, which
      // only ever talks to api.anthropic.com — there is no way for it to
      // honor a non-Anthropic provider, so silently dropping the prefix
      // (or ignoring the provider) would run the WRONG model under a
      // config that explicitly named a different one. See
      // docs/plans/2026-08-18-provider-agnostic-runner-design.md §6.
      const { provider: modelProvider, modelId } = parseModelRef(
        agentConfig.model,
      );
      if (modelProvider !== 'anthropic') {
        throw new Error(
          `agent-claude-sdk-runner: agentConfig.model "${agentConfig.model}" ` +
            `targets provider "${modelProvider}", but this runner drives the ` +
            `Anthropic Claude Agent SDK only. Select a runner that supports ` +
            `"${modelProvider}", or set the agent's model to an ` +
            `"anthropic/<model-id>" ref.`,
        );
      }

      // ...and because this runner is Anthropic-only, the Anthropic
      // credential placeholder is genuinely ITS requirement. It used to be
      // asserted in @ax/agent-runner-core's setupProxy(), but that runs
      // before `session.get-config` — core cannot know the agent's provider
      // at that point, and an unconditional ANTHROPIC_API_KEY requirement
      // killed every non-Anthropic session at boot. Here `agentConfig` is in
      // scope and the provider is pinned to `anthropic` one line up, so the
      // assert is exactly as strict as before without constraining any other
      // runner.
      //
      // I1: read the placeholder from the proxy-startup env map (the value
      // this process will actually hand the SDK), never from process.env —
      // asserting one value and forwarding another is how a real key sneaks
      // through. The shape is the `ax-cred:<32-hex>` the credential-proxy
      // registry mints; a non-empty check would let a regressed wiring
      // forward a real `sk-ant-...` key upstream silently.
      const apiKeyPlaceholder = proxyStartup.providerEnv.ANTHROPIC_API_KEY;
      if (
        typeof apiKeyPlaceholder !== 'string' ||
        !PLACEHOLDER_RE.test(apiKeyPlaceholder)
      ) {
        throw new Error(
          `agent-claude-sdk-runner: ANTHROPIC_API_KEY must be the ` +
            `ax-cred:<32-hex> placeholder minted by proxy:open-session ` +
            `(got ${
              apiKeyPlaceholder === undefined || apiKeyPlaceholder.length === 0
                ? 'nothing'
                : 'a value of another shape'
            }). A real provider key reaching the sandbox is a capability ` +
            `leak, not a convenience — the credential proxy substitutes the ` +
            `real value mid-flight and this process must never hold it.`,
        );
      }

      let stopRequested = false;
      let interruptPending: Promise<void> | null = null;
      const interruptProcesses = createInterruptProcesses();
      const queryIter = query({
        prompt: userMessages(),
        options: {
          spawnClaudeCodeProcess: (options) => interruptProcesses.spawn(options),
          // Phase C: SDK resume(sessionId). When the conversation has a
          // bound runner session id, the SDK rehydrates the transcript
          // from its own on-disk store (`$CLAUDE_CONFIG_DIR/projects`, see
          // below). Spread-conditional so the field is OMITTED on first
          // boot — the SDK's `resume?: string` typing is "string or
          // missing", not "string or null"; passing `undefined` would be
          // a type-level rather than a wire-level signal. `resumeSessionId` is
          // the host's bound id unless the shell's F2a guard demoted it to null
          // (bound id with no resumable transcript → start fresh).
          ...(resumeSessionId !== null ? { resume: resumeSessionId } : {}),
          // ANTHROPIC_API_KEY is the `ax-cred:<hex>` placeholder (substituted
          // by the credential-proxy mid-flight); no ANTHROPIC_BASE_URL — SDK
          // calls api.anthropic.com directly through HTTPS_PROXY.
          //
          // The env literal here partitions into two distinct concerns that
          // happen to share the same SDK subprocess env namespace:
          //
          // (a) HOME for the SDK subprocess: the agent's home. See the
          //     per-bullet rationale below.
          //
          // (b) Phase 0 skill discovery (I-P0-1 / I-P0-3) — CLAUDE_CONFIG_DIR
          //     forwarded from the sandbox-provided runner env so the SDK's
          //     `'user'` setting source resolves to a host-owned root
          //     (`<runner-HOME>/.ax/session`; k8s `/home/runner/.ax/session`)
          //     OUTSIDE the agent's home. Without the forward, the SDK falls
          //     back to `<HOME>/.claude`, which — because (a) sets HOME to the
          //     agent's home — would make the agent's own files the SDK's
          //     trusted configuration (settings hooks, CLAUDE.md, skills, MCP
          //     servers). The runner refuses to start without it, or with one
          //     that overlaps the home (`assertConfigDirOutsideAgentHome`). The
          //     forward itself lives in proxy-startup.ts (ENV_ALLOWLIST) so the
          //     value arrives via `...proxyStartup.providerEnv` below.
          //
          // (a)/(b) interact via the SDK's per-session jsonl path. The
          // SDK derives `$CLAUDE_CONFIG_DIR/projects/<encoded-cwd>/
          // <sid>.jsonl` from the same var that drives skill discovery.
          // `prepareTranscriptDir` (transcript-dir.ts, run from the shell's
          // `prepareSession` seam) makes that path a link to the sandbox's
          // transcripts root (`AX_TRANSCRIPTS_ROOT`) when one is stamped, and
          // every transcript reader uses the link TARGET. The (b) split and the
          // jsonl location are independent; no env change here.
          //
          // (a) HOME for the SDK subprocess:
          //   - HOME is the agent's home (`sdkHome`, from `runnerHomeDir`: the
          //     durable AX_USERFILES_ROOT mount, `/files` in k8s, required) for
          //     tools that read it (`~/bin`, dotfiles). The SDK's own state is
          //     NOT in HOME: with CLAUDE_CONFIG_DIR set, its `.claude.json`,
          //     backups, sessions and transcripts all land in CLAUDE_CONFIG_DIR
          //     (measured against SDK 0.2.119). The one remaining HOME write is
          //     the CLI's env-paths cache (MCP logs): on Linux it follows
          //     XDG_CACHE_HOME (`buildToolCacheEnv`, the scratch root); on
          //     macOS it is `HOME/Library/Caches`.
          //   - The runner process keeps its own HOME (k8s: /home/runner, the
          //     pod-level value; we don't touch process.env), so this value
          //     reaches the SDK subprocess only — a child the runner itself
          //     spawns never reads agent-written dotfiles.
          //   - HOME is spread AFTER ...proxyStartup.providerEnv so this
          //     value wins on conflict. providerEnv currently doesn't set
          //     HOME, but defensive ordering matches the intent.
          //   - Skill discovery is unaffected (CLAUDE_CONFIG_DIR, forwarded
          //     separately, drives it — not HOME).
          //   - We DO NOT override CLAUDE_CONFIG_DIR here — the sandbox
          //     plugin's value (carried through proxyStartup.providerEnv)
          //     is the source of truth for the (b) split above. If a future
          //     refactor adds CLAUDE_CONFIG_DIR after the spread it would
          //     break I-P0-1.
          env: {
            // TASK-26: terminal-hint env for the Bash tool's detached,
            // no-controlling-TTY child shell. TTY-detecting CLIs (cliffy/Deno
            // e.g. @schpet/linear-cli, ink, chalk, CI-aware tools) emit ZERO
            // stdout — even plain `--help` — when they detect they're not on a
            // terminal; these inert hint strings flip the common detectors so
            // they emit output. Spread FIRST so they're a default FLOOR: a
            // genuinely-forwarded TERM/COLUMNS/LINES from the host (carried in
            // proxyStartup.providerEnv, if the host ever has a real TTY) wins
            // via the later last-write spread. NOT a pseudo-TTY (capability
            // minimization, I5 — see tty-hint-env.ts / SECURITY.md).
            ...buildTtyHintEnv(),
            ...proxyStartup.providerEnv,
            // TASK-55: kill the SDK CLI's telemetry / error-reporting phone-home
            // (notably the datadoghq.com egress that otherwise raised a phantom
            // reactive-wall card every JIT session). Spread AFTER providerEnv so
            // these are a non-negotiable security FLOOR that wins on any conflict
            // — unlike the tty-hints above, which are overridable defaults. See
            // telemetry-env.ts for the verified gate chain and ordering contract.
            ...buildTelemetryEnv(),
            // TASK-1207: switch off the CLI's bundled `loop` (cron-backed) and
            // `claude-api` skills, and the CLI's own scheduler, which would
            // otherwise run prompts planted in `<cwd>/.claude/scheduled_tasks.json`
            // with no user turn. Same floor as telemetry; see bundled-skills-env.ts.
            ...buildBundledSkillsEnv(),
            // Room in the CLI's skill listing for 100 skills with full
            // descriptions. Same floor; see skill-listing-env.ts.
            ...buildSkillListingEnv(),
            // TASK-1217: never load CLAUDE.md, rules/*.md or auto-memory MEMORY.md
            // from CLAUDE_CONFIG_DIR, which the agent's shell can write (the CLI
            // re-reads them after compaction). Same floor; see instruction-files-env.ts.
            ...buildInstructionFilesEnv(),
            // TASK-1217: no background tasks, so a finished command never wakes
            // the model for a turn nobody asked for, and one past its timeout is
            // killed, not backgrounded. Same floor; see background-tasks-env.ts.
            ...buildBackgroundTasksEnv(),
            // Long tool calls (spec §6.3): the SDK's Bash tool may run as long
            // as the turn does, and one model request may take 30 minutes.
            // Only these two names, only when the host sent a turn limit; the
            // SDK's own 10-minute defaults apply otherwise.
            ...(env.turnLimitMs !== undefined
              ? {
                  BASH_MAX_TIMEOUT_MS: String(env.turnLimitMs),
                  API_TIMEOUT_MS: '1800000',
                }
              : {}),
            HOME: sdkHome,
            // Redirect npx/uvx fetch caches onto the session scratch root so they
            // don't fill the agent's home, which is durable and counts toward the
            // person's storage. See tool-cache-env.ts. Spread AFTER HOME so the
            // scratch root always wins for the cache vars (HOME stays the
            // working frame).
            ...buildToolCacheEnv(env.ephemeralRoot),
            // Activate the session Python venv (PATH + VIRTUAL_ENV + pip CA
            // trust) so `pip install` reaches the venv and trusts the proxy
            // MITM CA. Gated on the scaffold actually succeeding (pythonVenvReady).
            // Spread AFTER providerEnv so PATH/VIRTUAL_ENV win. caCertFile is the
            // same proxy CA PEM the Node/uv tools already trust (SSL_CERT_FILE /
            // NODE_EXTRA_CA_CERTS, forwarded by proxy-startup). See python-venv.ts.
            // Computed up front (above the query() literal) so the $HOME/bin
            // layer below can append after the venv bin.
            ...pythonVenvEnv,
            // Put `$HOME/bin` (= <sdkHome>/bin, `/files/bin` in k8s, on the
            // durable home) on PATH so binaries the agent installs there PERSIST
            // and are found in later sessions. Spread LAST and fed the post-venv
            // PATH so it lands at the END of PATH. APPEND, not prepend (I5 /
            // codex review): $HOME/bin is model-writable and outlives the
            // session, so prepending
            // would let an injected `$HOME/bin/git` persistently shadow the trusted
            // image/venv binary; appending keeps installed tools discoverable while
            // trusted base+venv bins win on name collisions. This is the load-
            // bearing layer: the SDK's Bash tool is a NON-INTERACTIVE shell that
            // never sources a .bashrc, so PATH must arrive via this env. See
            // home-bin-env.ts (and the matching .bashrc in container/agent/
            // Dockerfile, which uses `$HOME/bin` literally — it follows HOME
            // wherever it points, so no Dockerfile change is needed here).
            ...buildHomeBinEnv(
              sdkHome,
              pythonVenvEnv.PATH ?? proxyStartup.providerEnv.PATH,
            ),
          },
          // cwd is the agent's working frame — `sdkHome`, the same directory as
          // HOME (`/files` in k8s). Relative-path file work, builds and `git
          // clone .` land on the durable home. Nothing is steered anywhere else
          // (TASK-995): a write to `.ax/**`, `.claude/**` or `CLAUDE.md` is an
          // ordinary file here, and nothing loads it (`settingSources` below,
          // and CLAUDE_CONFIG_DIR outside the home).
          cwd: sdkHome,
          // Directories the SDK's file tools may reach BEYOND `cwd` (cwd is always
          // granted implicitly). The SDK bounds file tools to cwd + this list, so
          // any directory the agent legitimately needs and that isn't the cwd must
          // be listed here — else reads and writes there fail.
          //
          // The set, deduped (cwd is excluded; the SDK already grants it):
          //   - The session scratch root `env.ephemeralRoot` (k8s: `/tmp`;
          //     subprocess: a per-session directory) — the files shared in this
          //     conversation (`<scratch>/uploads/`), tool caches, the Python
          //     venv and throwaway clones. Gone with the session.
          //   - The read-only memory root `env.memoryRoot` (`/memory`), when
          //     the facts export is mounted. Omitted otherwise.
          //
          // Each entry is host-controlled env (never model/user input); an
          // omitted entry grants no phantom directory. The matching system-prompt
          // notes (the shell's composed prompt) name the same roots.
          //
          // The scratch root is agent-writable, so what the CLI reads from an
          // added directory matters. Measured on the real binary (SDK 0.2.119):
          // it loads `.claude/skills/` from one only under the 'project'
          // setting source, and CLAUDE.md, `.claude/CLAUDE.md` and
          // `.claude/rules/` only when CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD
          // is set (CLAUDE.local.md also needs 'local'). It never reads an added
          // directory's settings files, `.mcp.json`, agents or commands. We pass
          // `settingSources: ['user']`, and the variable never reaches the SDK
          // (the proxy-startup env allowlist drops it; main.test.ts pins that).
          // The real-binary canary (agent-files-guards-real-sdk.e2e.test.ts)
          // plants every one of these in the scratch root and pins that none
          // takes effect, with controls that make each gate's loads visible.
          ...((): { additionalDirectories?: string[] } => {
            const extra: string[] = [];
            for (const dir of [env.ephemeralRoot, env.memoryRoot]) {
              if (dir !== undefined && dir !== sdkHome && !extra.includes(dir)) {
                extra.push(dir);
              }
            }
            return extra.length > 0 ? { additionalDirectories: extra } : {};
          })(),
          // The SDK's `model` option wants the RAW Anthropic model id
          // (`claude-sonnet-4-6`), not the `provider/model-id` ref
          // (`anthropic/claude-sonnet-4-6`) stored on AgentConfig — the
          // `anthropic/` prefix is host/admin-picker vocabulary for
          // provider routing, meaningless to the SDK itself. `modelId` is
          // the parsed, provider-stripped value computed above (and the
          // provider !== 'anthropic' case already threw before reaching
          // here). See docs/plans/2026-08-18-provider-agnostic-runner-design.md §6.
          model: modelId,
          // `Skill` is added to the allow list so the SDK auto-permits the
          // built-in Skill tool without prompting — that's the path the SDK
          // uses to invoke a skill it discovered under `settingSources`
          // (below). The SDK treats `allowedTools` as a set, not an ordered
          // list — position is irrelevant; we put Skill first for reader-
          // facing emphasis only. The remaining names are the per-agent
          // allow list the host wrote at session creation; an empty
          // `agentConfig.allowedTools` means "no per-agent restriction"
          // (orchestrator default) and the SDK falls back to its own
          // defaults for everything other than the explicit deny list in
          // `disallowedTools`.
          allowedTools: ['Skill', ...agentConfig.allowedTools],
          // Plus the agent's per-tool DENY verdicts (frozen by the
          // orchestrator from @ax/tool-policy — catalog hygiene), mapped from canonical AX names to SDK
          // names. Host-catalog denies were already dropped from `tools` by
          // runner-core; this covers SDK built-ins (`Bash`) and connector MCP
          // tools. Enforcement stays host-side on tool.pre-call.
          //
          // TASK-1200: `tools` is the ALLOWLIST of SDK built-ins — the SDK loads
          // no other built-in, deferred ones (`CronCreate`, …, reachable through
          // `ToolSearch`) included. Every other known built-in is ALSO named in
          // `disallowedTools`, so either list alone still keeps them out.
          tools: [...ALLOWED_SDK_BUILTINS],
          disallowedTools: [
            ...new Set<string>([
              ...DENIED_SDK_BUILTINS,
              ...sdkDisallowedToolNames(agentConfig.disallowedTools ?? []),
            ]),
          ],
          // canUseTool stays as a belt-and-suspenders allow-path. The real
          // pre-call hook-bus forwarding happens in the PreToolUse hook below,
          // which ALWAYS fires (canUseTool only fires when the CLI decides a
          // tool needs a permission prompt — built-ins like Bash with benign
          // input don't reach it). See pre-tool-use.ts for the rationale.
          canUseTool: createCanUseTool({ client }),
          hooks: {
            // An interrupt during CLI startup can be acknowledged while idle.
            // Latch it until this prompt is consumed, before any model/tool work.
            UserPromptSubmit: [{ hooks: [async () => {
              interruptProcesses.preserveStartupProcesses();
              return stopRequested
                ? { continue: false, stopReason: 'Request interrupted by user' }
                : {};
            }] }],
            PreToolUse: [
              {
                hooks: [
                  // The call reaches tool.pre-call exactly as the model wrote
                  // it (TASK-995: no path is rewritten), so the host
                  // adjudicates the call the SDK will really run. Only the
                  // host's own `modifiedCall` changes it.
                  createPreToolUseHook({
                    client,
                    holdLatch,
                    isInterrupted: () => stopRequested,
                    onHold: (id) => heldCalls.record(id),
                    projectedSkills,
                  }),
                ],
              },
            ],
            PostToolUse: [
              {
                hooks: [
                  createPostToolUseHook({
                    client,
                    // Agent-visible egress-block note: after a Bash tool, drain the
                    // hosts this session was allowlist-blocked on and inject a
                    // remediation note. The host returns `{ hosts: [] }` when no
                    // egress proxy is loaded, so this degrades to no-note silently.
                    drainEgressBlocks: async () => {
                      const r = (await client.call('proxy.drain-egress-blocks', {})) as {
                        hosts: string[];
                      };
                      return r.hosts;
                    },
                  }),
                ],
              },
            ],
            // TASK-1217: the CLI reloads its skills (and settings) when they
            // change on disk mid-session, and the agent's shell can change
            // them. Block every reload: what the CLI loaded at start is what
            // it keeps. See config-change.ts.
            ConfigChange: [{ hooks: [createConfigChangeHook()] }],
          },
          mcpServers: {
            // Connector servers first, keyed by host-minted toolNamespace
            // (`c` + 10 hex, so they cannot collide with our two names — and
            // ours are spread last so they would win if they ever did). The
            // SDK names their tools `mcp__<ns>__<tool>`; classifySdkToolName
            // lifts that to `mcp.<ns>.<tool>` for tool.pre-call / tool-policy.
            ...connectorMcp.servers,
            [MCP_HOST_SERVER_NAME]: hostMcpServer,
            [MCP_SANDBOX_SERVER_NAME]: sandboxMcpServer,
          },
          // Phase 3: the read-only `user` projection ($CLAUDE_CONFIG_DIR/skills/,
          // chmod 0555, written by @ax/installed-skills) is the SOLE USER
          // skill-discovery path. The CLI's bundled skills ship in the binary:
          // `buildBundledSkillsEnv()` switches off the two it allows, and the
          // PreToolUse hook refuses every other skill outside the projection
          // (TASK-1207). 'project' is NOT a source: it would load
          // `<cwd>/.claude/**` (settings hooks, skills), `<cwd>/CLAUDE.md` and
          // `<cwd>/.mcp.json` from the agent's home, which the agent writes
          // freely — `.claude/skills/evil/SKILL.md` would be discovered directly,
          // bypassing the host projection and the quarantine scan entirely.
          //
          // The `'user'` root (CLAUDE_CONFIG_DIR) is private to the session and
          // outside the agent's home, but the agent's shell (same user) can write
          // it; the runner refuses to start otherwise (TASK-994), and TASK-1217's
          // boot guard, ConfigChange block and instruction-files floor keep that inert.
          //
          // I-P0-1 in docs/plans/2026-05-17-skill-install-phase-0-impl.md.
          settingSources: ['user'],
          // A command in a skill's text doesn't run because the skill was opened:
          // the host would never be asked. See cli-policy-settings.ts, and `prepareSession` below
          // for what keeps the agent from undoing it.
          managedSettings: buildPolicySettings(),
          // TASK-708: echo each user message back (`isReplay`) as the CLI
          // consumes it. That echo is the ONLY observable sign that a message
          // which arrived mid-turn was folded into the running turn (the CLI's
          // `queued_command` attachment, drained at a tool boundary) rather
          // than queued for a turn of its own — and a folded message gets no
          // `result`, so without it its reqId is never closed. Measured
          // against the pinned CLI with a mock model API (2026-10-03): with
          // the flag a fold echoes the message BEFORE the running turn's
          // `result`; a message that gets its own turn echoes AFTER it; and
          // without the flag a fold emits nothing at all.
          extraArgs: { 'replay-user-messages': null },
          // The prompt-engine composed this at spawn for this session
          // (the shell's `buildSystemPrompt` call). It also folds in the files,
          // scratch and python-venv operational notes (naming the same roots as
          // cwd and additionalDirectories above) and handles the SDK quirk that
          // `append` is a no-op on a custom string prompt vs. the preset form.
          systemPrompt,
        },
      });

      // Stop must reach the actual Linux tool descendants itself: the SDK's
      // native cancellation can orphan a nested shell while reporting exit 137.
      // `stop` freezes them, sends the interrupt while they cannot finish, then
      // kills them — killing first let the SDK see a finished tool and start
      // one more model call before the interrupt landed (TASK-746). Keep the
      // SDK child alive for transcript and reuse.
      ctx.onInterrupt(() => {
        stopRequested = true;
        interruptPending = interruptProcesses.stop(() => queryIter.interrupt()).catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          if (err instanceof ToolTerminationError) {
            process.stderr.write(`runner: tool termination failed: ${message}\n`);
            // Failing to establish process ownership must not publish a false
            // successful Stop. Close the SDK rather than allowing more tool work.
            queryIter.close();
            return;
          }
          process.stderr.write(`runner: query.interrupt() failed: ${message}\n`);
        });
      });

      for await (const msg of queryIter) {
        if (msg.type === 'system' && msg.subtype === 'init') {
          // Capture the SDK session_id so the per-turn flush wait can locate the
          // jsonl. The FIRST init wins — `query({ resume })` can re-emit
          // system/init within the same run, and a re-entrant init must not
          // change the captured id. On a resumed session the shell already
          // seeded the id to the resume value (and it equals msg.session_id), so
          // the null-gate is a no-op there.
          //
          // The host bind (`conversation.store-runner-session`) is NOT done here
          // anymore — the shell defers it to the first turn-end transcript ship
          // the host accepts. Binding at init persisted the binding before the transcript
          // was durable on the host, so a turn killed in that window left a
          // stale `runner_session_id` that crashed the retry's resume (F2a).
          if (ctx.getTranscriptSessionId() === null) {
            ctx.setTranscriptSessionId(msg.session_id);
          }
          connectorAuth.onInit(msg.mcp_servers);
          continue;
        }
        if (msg.type === 'assistant') {
          const assistant: SDKAssistantMessage = msg;
          // Meter it before anything else in this branch can throw or `continue`
          // past it: a response the runner paid for must be counted.
          turnUsage.observeAssistant(assistant);
          // Record this assistant message's uuid as the turn's latest — the
          // per-turn transcript ship waits for the LAST one's jsonl line first
          // (the SDK flushes the final assistant line after `result`). On a
          // tool-using turn this advances tool_use → … → closing-text so the
          // wait targets the closing text, not the intermediate tool_use line.
          turnLastAssistantUuid = assistant.uuid;
          // Only plain text blocks round-trip into host history. Tool-use
          // blocks stay inside the SDK's session — the host observes tool
          // activity via event.tool-post-call, not via the transcript.
          const text = assistant.message.content
            .flatMap((block) => (block.type === 'text' ? [block.text] : []))
            .join('\n');
          if (text.length > 0) {
            ctx.recordAssistantText(text);
          }
          // Accumulate full ContentBlock[] for the per-turn transcript that
          // ships to @ax/conversations via the shell's endTurn. Every block kind
          // ContentBlockSchema knows about is mapped explicitly:
          //   - text / thinking / redacted_thinking / tool_use
          //
          // Replay (Task 15) requires Anthropic-compatibility (J3): a
          // missing redacted_thinking block leaves a hole the model can
          // detect on a follow-up turn, so we MUST preserve it verbatim.
          // Unknown block kinds are dropped defensively so a future SDK
          // addition can't bypass the canonical schema.
          for (const block of assistant.message.content) {
            if (block.type === 'text') {
              turnContentBlocks.push({ type: 'text', text: block.text });
              // Per-block streaming (Task 6 / J9). The SDK delivers text
              // blocks as the model produces them; we forward each to the
              // shell, which stamps the reqId and emits
              // `event.stream-chunk`. Empty-text blocks are skipped —
              // emitting `{ text: '' }` chunks is noise.
              if (block.text.length > 0) {
                await ctx.emitChunk({ kind: 'text', text: block.text });
              }
            } else if (block.type === 'thinking') {
              turnContentBlocks.push({
                type: 'thinking',
                thinking: block.thinking,
                ...(typeof block.signature === 'string'
                  ? { signature: block.signature }
                  : {}),
              });
              // Same per-block streaming for thinking. The host's UI
              // toggles thinking visibility (Task 21 / J4), but the
              // chunk still travels with `kind: 'thinking'` so a
              // subscriber can route it to the right pane.
              if (block.thinking.length > 0) {
                await ctx.emitChunk({ kind: 'thinking', text: block.thinking });
              }
            } else if (block.type === 'redacted_thinking') {
              // Redacted-thinking blocks have no human-readable text — the
              // model returned an opaque blob. We persist it (J3 — the
              // SDK detects holes on follow-up turns) but DO NOT emit a
              // stream chunk: there's nothing to render, and `kind`
              // wouldn't accept it anyway.
              turnContentBlocks.push({
                type: 'redacted_thinking',
                data: (block as { data: string }).data,
              });
            } else if (block.type === 'tool_use') {
              // Tool-use blocks are observed via event.tool-post-call
              // (when the tool actually runs) and persisted at turn-end.
              const toolInput = (block.input ?? {}) as Record<string, unknown>;
              // TASK-271: attach the host-authored phrase where the catalog
              // has one. Best-effort: the host re-fences at the IPC ingress,
              // so an unknown name just emits without a phrase.
              const phrase = activityPhraseForSdkName(
                phraseByAxName,
                block.name,
              );
              connectorAuth.onToolUse(block.id, block.name);
              turnContentBlocks.push({
                type: 'tool_use',
                id: block.id,
                name: block.name,
                input: toolInput,
                ...(phrase !== undefined ? { activityPhrase: phrase } : {}),
              });
              // Per-block streaming for tool calls. Mirrors the text/thinking
              // path above so the host's chat:stream-chunk subscriber can
              // fan tool activity to live SSE clients (channel-web's Thread
              // folds these into the ChainOfThought disclosure and renders
              // each one with ToolFallback — artifact_publish being the one
              // that renders standalone, as its own download chip).
              await ctx.emitChunk({
                kind: 'tool-use',
                toolCallId: block.id,
                toolName: block.name,
                input: toolInput,
                ...(phrase !== undefined ? { activityPhrase: phrase } : {}),
              });
            }
          }
        } else if (msg.type === 'user' && 'isReplay' in msg && msg.isReplay === true) {
          // TASK-708: the CLI acknowledging a user message it has consumed
          // (see `replay-user-messages` above). The shell decides whether
          // that was a fold; an id it did not mint is ignored there. Nothing
          // else in a replay is ours to publish — the person's own words
          // reach the conversation through POST /api/chat/messages.
          ctx.markMessageConsumed(msg.uuid);
        } else if (msg.type === 'user') {
          // The SDK echoes tool_result blocks back as `user` messages once
          // a tool finishes (the model issued a tool_use; the runner ran
          // the tool; the SDK threads the result into the transcript as a
          // user turn so the next assistant turn can see it). Replay
          // depends on these landing in the conversation row. Plain-text
          // user content is NOT collected: the human's typed message
          // arrives via POST /api/chat/messages (Task 9), and tool_result
          // blocks are the only thing the runner is the authoritative
          // source for here.
          const userMsg = msg as { message?: { content?: unknown } };
          const content = userMsg.message?.content;
          if (Array.isArray(content)) {
            for (const block of content as Array<{ type?: string }>) {
              if (block.type === 'tool_result') {
                const tr = block as {
                  type: 'tool_result';
                  tool_use_id?: string;
                  content?: unknown;
                  is_error?: boolean;
                };
                if (typeof tr.tool_use_id === 'string') {
                  // Narrow array content to the text/image subset per
                  // ToolResultBlockSchema (`string | (TextBlock |
                  // ImageBlock)[]`). Image entries MUST round-trip — a
                  // tool that returns image content (screenshot tool, Read
                  // on a binary, etc.) loses context on replay otherwise.
                  // Other entry types are dropped defensively so a future
                  // SDK shape doesn't silently bypass the canonical schema.
                  let normalizedContent: string | Array<TextBlock | ImageBlock> =
                    '';
                  if (typeof tr.content === 'string') {
                    normalizedContent = tr.content;
                  } else if (Array.isArray(tr.content)) {
                    const narrowed: Array<TextBlock | ImageBlock> = [];
                    for (const item of tr.content as Array<{
                      type?: string;
                      text?: unknown;
                      source?: unknown;
                    }>) {
                      if (item.type === 'text' && typeof item.text === 'string') {
                        narrowed.push({ type: 'text', text: item.text });
                      } else if (
                        item.type === 'image' &&
                        item.source !== undefined
                      ) {
                        // The SDK's image-block shape matches ImageBlock
                        // already; the .source discriminated-union is
                        // validated at the storage boundary by
                        // ContentBlockSchema, so no further narrowing here.
                        narrowed.push(item as unknown as ImageBlock);
                      }
                    }
                    normalizedContent = narrowed;
                  }
                  // TASK-260: a held call is not a failed one. When the
                  // PreToolUse hook holds, the CLI synthesises THIS
                  // tool_result out of the reason we handed it — the MODEL's
                  // hold note — and flags it `is_error`. Forwarding that
                  // verbatim paints a call that is merely waiting on a person
                  // as FAILED, with the model's own instructions ("do not
                  // retry…") under an `error` heading on the human's
                  // transcript. The model keeps that note: it is already in
                  // the SDK's jsonl, which we do not touch. The person gets a
                  // sentence written for them, and no error flag at all —
                  // `is_error` is OMITTED, not set false, because a key set
                  // false is still a key every downstream renderer has to read
                  // the right way round.
                  //
                  // Both the durable block and the wire chunk below are
                  // derived from these two locals, so the substitution cannot
                  // half-apply and leave history and the live stream
                  // disagreeing about whether this call failed.
                  const wasHeld = heldCalls.has(tr.tool_use_id);
                  const publishedContent: string | Array<TextBlock | ImageBlock> =
                    wasHeld ? HELD_TOOL_RESULT_TEXT : normalizedContent;
                  const publishedIsError =
                    !wasHeld && typeof tr.is_error === 'boolean'
                      ? tr.is_error
                      : undefined;
                  connectorAuth.onToolResult(tr.tool_use_id, publishedIsError === true);
                  // TASK-270: the persisted "held" flag. A hold is not a
                  // completion and not a failure — the reader keys the
                  // Waiting treatment off this, never off the copy.
                  const normalized: ContentBlock = {
                    type: 'tool_result',
                    tool_use_id: tr.tool_use_id,
                    content: publishedContent,
                    ...(publishedIsError !== undefined
                      ? { is_error: publishedIsError }
                      : {}),
                    ...(wasHeld ? { held: true } : {}),
                  };
                  turnToolResultBlocks.push(normalized);
                  // Per-block streaming for the result. Flatten array content
                  // (text + image entries) to a string for the wire — the
                  // canonical full-fidelity copy still ships via turn-end /
                  // tool_result blocks.
                  const flatOutput =
                    typeof publishedContent === 'string'
                      ? publishedContent
                      : publishedContent
                          .filter(
                            (c): c is TextBlock => c.type === 'text',
                          )
                          .map((c) => c.text)
                          .join('\n');
                  await ctx.emitChunk({
                    kind: 'tool-result',
                    toolCallId: tr.tool_use_id,
                    output: flatOutput,
                    ...(publishedIsError !== undefined
                      ? { isError: publishedIsError }
                      : {}),
                    ...(wasHeld ? { held: true } : {}),
                  });
                }
              }
            }
          }
        } else if (msg.type === 'result') {
          await interruptPending;
          interruptPending = null;
          const wasStopped = stopRequested;
          stopRequested = false;
          const heldDecisionId = drainHoldLatch(holdLatch);
          // SDK failures arrive as result messages, sometimes BEFORE the CLI
          // throws on exit. endTurn emits the success heartbeat that closes
          // SSE and removes the host's waiter, so an error must leave through
          // runRunner's terminated chat-end BEFORE that heartbeat is sent.
          // Stop and a pre-call hold intentionally end a turn and still need
          // its normal close (transcript ship and turn-end); the SDK labels
          // those as errors too.
          const interrupted =
            msg.terminal_reason === 'aborted_streaming' ||
            msg.terminal_reason === 'aborted_tools' ||
            (wasStopped && msg.terminal_reason === 'hook_stopped');
          const held = heldDecisionId !== null &&
            (msg.terminal_reason === 'hook_stopped' ||
              msg.terminal_reason === 'tool_deferred');
          if ((msg.subtype !== 'success' || msg.is_error) && !interrupted && !held) {
            const detail = msg.subtype !== 'success' ? msg.errors.join('; ') : '';
            const error = new Error(
              `Claude SDK turn failed (${msg.subtype}${msg.terminal_reason !== undefined ? `, ${msg.terminal_reason}` : ''})` +
              (detail.length > 0 ? `: ${detail.slice(0, 2000)}` : ''),
            );
            error.name = 'ClaudeSdkTurnError';
            // Keep the SDK diagnosis after the short-lived pod is reaped.
            // JSON escapes untrusted newlines so they cannot forge log lines.
            process.stderr.write(`${JSON.stringify({ event: 'sdk_turn_failed', message: error.message })}\n`);
            throw error;
          }
          // Turn boundary. The shell owns the transcript ship and the turn-end
          // events; we hand it this turn's accumulators and the two
          // SDK-specific transcript reads.
          const contentBlocks = turnContentBlocks;
          const toolResultBlocks = turnToolResultBlocks;
          turnContentBlocks = [];
          turnToolResultBlocks = [];
          connectorAuth.endTurn();
          // Read-then-clear, per turn: a hold must not bleed into the next
          // turn, and the read has to happen first (that ordering is what
          // `drainHoldLatch` exists to make un-mis-writable). This is the one
          // place this runner consults the latch — `continue:false` is what
          // actually stopped the loop, so without this the turn would end
          // indistinguishably from a finished reply and nothing would record
          // that a human is now the blocker. TASK-225 replaces the log with
          // the Decision correlation.
          // Same per-turn rule, same reason, and it belongs HERE for the same
          // ordering argument the latch's drain makes: this turn's
          // tool_results all arrived earlier in this loop (the SDK echoes them
          // back as `user` messages well before its `result`), so by the time
          // we reach the turn boundary every substitution that needed the
          // registry has already been made. Clearing any earlier would drop a
          // hold before its result came back; not clearing at all would let a
          // hold bleed into the next turn and quietly replace some later
          // call's real output with the waiting-line.
          heldCalls.clear();
          if (heldDecisionId !== null) {
            process.stderr.write(
              `runner: turn ended by a pre-call hold (decision ${heldDecisionId})\n`,
            );
          }
          const lastAssistantUuid = turnLastAssistantUuid;
          await ctx.endTurn({
            contentBlocks,
            toolResultBlocks,
            // `null` (nothing observed this turn) makes the host charge its flat
            // assumed cost. Drained HERE, at the boundary, so it also resets.
            usage: turnUsage.drain(),
            ...(lastAssistantUuid !== undefined ? { lastAssistantUuid } : {}),
            beforeTranscriptShip: async () => {
              // Wait for the SDK's delayed FINAL-assistant-jsonl write to land so
              // this turn's closing reply is in the shell's transcript ship (see
              // the flush comment at the top of run()). We wait for the
              // SPECIFIC uuid of the turn's last assistant message — NOT "any new
              // line", which a tool-using turn's intermediate tool_use line would
              // satisfy prematurely, dropping the closing text (TASK-11). Skip when
              // the turn produced no assistant message (nothing to wait for) or
              // when we have no session id to locate the jsonl. Bounded; falls
              // through on timeout (the final ship after the loop drains is the
              // safety net).
              const sessionId = ctx.getTranscriptSessionId();
              if (lastAssistantUuid !== undefined && sessionId !== null) {
                const landed = await waitForTranscriptUuid(
                  sdkTranscriptDir(env),
                  sessionId,
                  lastAssistantUuid,
                  { timeoutMs: flushTimeoutMs, intervalMs: flushIntervalMs },
                );
                commitTrace(
                  `[commit-trace] waitForTranscriptUuid target=${lastAssistantUuid} ${landed ? 'LANDED' : 'TIMEOUT (final line never flushed)'}\n`,
                );
              } else {
                commitTrace(
                  `[commit-trace] waitForTranscriptUuid SKIPPED (finalAsstUuid=${lastAssistantUuid ?? '-'} session=${sessionId ?? 'null'})\n`,
                );
              }
            },
            readTurnId: (sessionId, role) =>
              // The shell asks in DISPLAY roles. The SDK echoes tool results
              // back into the transcript as `user` lines, so 'tool' resolves
              // to 'user' here — that mapping is SDK-private and belongs in
              // this adapter rather than in the shell's vocabulary.
              readLastTurnUuid(
                sdkTranscriptDir(env),
                sessionId,
                role === 'tool' ? 'user' : role,
              ),
          });
          // Reset the turn's final-assistant-uuid tracker so the NEXT turn's
          // flush wait is gated on its own assistant message (an empty turn with
          // no assistant message then correctly skips the wait).
          turnLastAssistantUuid = undefined;
        }
        // system / partial / progress / etc. are SDK bookkeeping —
        // the host doesn't need to see them. (`user` messages ARE handled
        // above, but only to extract tool_result blocks for replay.)
      }

      return 0;
    },
  };
}

export async function main(): Promise<number> {
  await waitForAssignment();
  return runRunner((deps) => createClaudeSdkLoop(deps), {
    // TASK-67 split: the delta/prefixHash/resync protocol lives in
    // @ax/agent-runner-core; locating the SDK's jsonl (its private cwd-slug
    // encoding) is SDK-specific and hides behind this source.
    //
    // Rooted at the transcript directory (`sdkTranscriptDir`: the stamped
    // AX_TRANSCRIPTS_ROOT, else the SDK's own `$CLAUDE_CONFIG_DIR/projects`)
    // but slugged by the SDK's actual cwd — run-runner's `homeDir`, i.e.
    // selected by runnerHomeDir, which becomes `query({ cwd })`. Slugging
    // by any other directory wrote the resume-restore where the SDK never
    // looked ("No conversation found").
    createTranscriptSource: (env) =>
      createJsonlTranscriptSource(sdkTranscriptDir(env), runnerHomeDir(env)),
    // F2a guard, non-conversation branch: the legacy on-disk scan of the
    // transcript directory's jsonl.
    hasLocalTranscript: (env, sessionId) =>
      hasResumableTranscript(sdkTranscriptDir(env), sessionId),
    // Lay down the transcript directory (and the `$CLAUDE_CONFIG_DIR/projects`
    // link to AX_TRANSCRIPTS_ROOT when one is stamped). Bootstrap-fatal, and
    // it runs before the resume restore writes the rebuilt jsonl (#1085). See
    // transcript-dir.ts and the (a)/(b) comment block around the query() env
    // literal above.
    prepareSession: async (env) => {
      await prepareTranscriptDir(env);
      await pinRemoteSettings(env.claudeConfigDir);
    },
    // Phase 2: feature-detect whether the pinned claude-agent-sdk supports
    // `document` content blocks. The SDK exposes its accepted block types via
    // a type-only export, so we probe by environment variable for now. Pinning
    // the SDK version makes this a static answer in practice; we keep the
    // override so a future SDK bump doesn't silently regress. Conservative
    // default: false. Override via env for early access.
    supportsDocumentBlocks: process.env.AX_SDK_DOCUMENT_BLOCKS === '1',
  });
}

// ESM main-module guard. `require.main === module` doesn't work in ESM.
// Compare URLs to detect "was this file invoked directly".
if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main()
    .then((code) => process.exit(code))
    .catch((err: unknown) => {
      process.stderr.write(
        `runner: fatal: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(2);
    });
}
