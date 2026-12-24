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
import { createHostMcpServer } from './host-mcp-server.js';
import {
  buildActivityPhraseMap,
  commitTrace,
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
import { createSandboxMcpServer } from './sandbox-mcp-server.js';
import { loadProjectedMcpServers } from './projected-mcp-servers.js';
import { readProjectedSkills } from './projected-skills.js';
import { keepCliMarkupAsText } from './cli-markup-text.js';
import { buildSessionOptions } from './session-options.js';
import { keepSlashAsText } from './slash-text.js';
import { activityPhraseForSdkName } from './tool-names.js';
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
// loop it drives: the `query()` call (`session-options.ts` builds its
// options), the `for await` message pump, the two MCP servers, and the
// SDK-specific transcript reads (`turn-end-uuid.ts`,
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
// host-side credential-proxy (see proxy-startup.ts); as its key the SDK
// sends an `ax-cred:<hex>` placeholder (api-key-helper.ts) that the proxy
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
      // forward a real `sk-ant-...` key upstream silently. The value also
      // becomes part of a shell command (api-key-helper.ts), and this shape
      // has nothing in it for a shell to act on.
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
        options: buildSessionOptions({
          client,
          env,
          agentConfig,
          providerEnv: proxyStartup.providerEnv,
          apiKeyPlaceholder,
          pythonVenvReady,
          homeDir: sdkHome,
          systemPrompt,
          resumeSessionId,
          modelId,
          connectorServers: connectorMcp.servers,
          hostMcpServer,
          sandboxMcpServer,
          projectedSkills,
          holdLatch,
          isInterrupted: () => stopRequested,
          onHold: (id) => heldCalls.record(id),
          onPromptConsumed: () => interruptProcesses.preserveStartupProcesses(),
          spawnClaudeCodeProcess: (options) => interruptProcesses.spawn(options),
        }),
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
    // transcript-dir.ts and the (a)/(b) comment block around the env in
    // session-options.ts.
    prepareSession: async (env) => {
      await prepareTranscriptDir(env);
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
