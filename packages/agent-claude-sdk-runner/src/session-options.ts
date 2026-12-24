// ---------------------------------------------------------------------------
// Everything the runner hands the Claude CLI, except the prompt: its env, its
// tools, its hooks, its settings. main.ts passes the result to `query()`, and so
// do the tests that run the real CLI (`openSession`, __tests__/scripted-model.ts).
// ---------------------------------------------------------------------------

import type {
  McpServerConfig,
  Options,
} from '@anthropic-ai/claude-agent-sdk';
import {
  buildHomeBinEnv,
  buildPythonVenvEnv,
  buildToolCacheEnv,
  buildTtyHintEnv,
  type HoldLatch,
  type RunnerDeps,
} from '@ax/agent-runner-core';
import { buildBackgroundTasksEnv } from './background-tasks-env.js';
import { buildBundledSkillsEnv } from './bundled-skills-env.js';
import { createCanUseTool } from './can-use-tool.js';
import { buildPolicySettings } from './cli-policy-settings.js';
import { createConfigChangeHook } from './config-change.js';
import { buildInstructionFilesEnv } from './instruction-files-env.js';
import { createPostToolUseHook } from './post-tool-use.js';
import { createPreToolUseHook } from './pre-tool-use.js';
import type { ProjectedSkills } from './projected-skills.js';
import { buildSkillListingEnv } from './skill-listing-env.js';
import { buildTelemetryEnv } from './telemetry-env.js';
import {
  ALLOWED_SDK_BUILTINS,
  DENIED_SDK_BUILTINS,
  MCP_HOST_SERVER_NAME,
  MCP_SANDBOX_SERVER_NAME,
  sdkDisallowedToolNames,
} from './tool-names.js';

export interface SessionOptionsInput
  extends Pick<RunnerDeps, 'client' | 'pythonVenvReady' | 'homeDir' | 'systemPrompt' | 'resumeSessionId'> {
  env: Pick<RunnerDeps['env'], 'ephemeralRoot' | 'memoryRoot' | 'turnLimitMs'>;
  agentConfig: Pick<RunnerDeps['agentConfig'], 'allowedTools' | 'disallowedTools'>;
  /** What `setupProxy()` lets through to the CLI: the proxy, its CA, the credential placeholders. */
  providerEnv: Record<string, string>;
  /** What the CLI sends as its API key. The caller has checked it is a placeholder (api-key-helper.ts). */
  apiKeyPlaceholder: string;
  /** The Anthropic model id, without the `anthropic/` of the agent's model ref. */
  modelId: string;
  /** The connectors' MCP servers, by tool namespace. */
  connectorServers: Record<string, McpServerConfig>;
  hostMcpServer: McpServerConfig;
  sandboxMcpServer: McpServerConfig;
  projectedSkills: ProjectedSkills;
  holdLatch: HoldLatch;
  /** The person pressed Stop. */
  isInterrupted: () => boolean;
  /** A tool call was held for a person's answer. */
  onHold: (toolCallId: string) => void;
  /** The CLI took a prompt, and hasn't called the model or a tool for it yet. */
  onPromptConsumed: () => void;
  spawnClaudeCodeProcess: NonNullable<Options['spawnClaudeCodeProcess']>;
}

export function buildSessionOptions(input: SessionOptionsInput): Options {
  const {
    client,
    env,
    agentConfig,
    pythonVenvReady,
    homeDir,
    systemPrompt,
    resumeSessionId,
    modelId,
    projectedSkills,
    holdLatch,
  } = input;

  // With this name in its env, the CLI asks Anthropic for its organization's
  // settings and skips our helper. See api-key-helper.ts.
  const { ANTHROPIC_API_KEY: _, ...providerEnv } = input.providerEnv;

  // Python venv PATH layer, computed up front so the $HOME/bin layer below can
  // read the venv-adjusted PATH and append AFTER it (the env literal can't
  // reference its own earlier keys). buildPythonVenvEnv returns {} when the
  // venv isn't ready, in which case the base proxy-allowlist PATH is the input
  // to buildHomeBinEnv. See python-venv.ts / home-bin-env.ts.
  const pythonVenvEnv = buildPythonVenvEnv({
    ephemeralRoot: pythonVenvReady ? env.ephemeralRoot : undefined,
    currentPath: providerEnv.PATH,
    caCertFile:
      providerEnv.SSL_CERT_FILE ??
      providerEnv.NODE_EXTRA_CA_CERTS,
  });

  return {
    spawnClaudeCodeProcess: input.spawnClaudeCodeProcess,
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
    // No ANTHROPIC_API_KEY (the policy settings below have a helper that
    // prints its placeholder) and no ANTHROPIC_BASE_URL — SDK calls
    // api.anthropic.com directly through HTTPS_PROXY.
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
    //     value arrives via `...providerEnv` below.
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
    //   - HOME is the agent's home (`homeDir`, from `runnerHomeDir`: the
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
    //   - HOME is spread AFTER ...providerEnv so this
    //     value wins on conflict. providerEnv currently doesn't set
    //     HOME, but defensive ordering matches the intent.
    //   - Skill discovery is unaffected (CLAUDE_CONFIG_DIR, forwarded
    //     separately, drives it — not HOME).
    //   - We DO NOT override CLAUDE_CONFIG_DIR here — the sandbox
    //     plugin's value (carried through providerEnv)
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
      // providerEnv, if the host ever has a real TTY) wins
      // via the later last-write spread. NOT a pseudo-TTY (capability
      // minimization, I5 — see tty-hint-env.ts / SECURITY.md).
      ...buildTtyHintEnv(),
      ...providerEnv,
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
      HOME: homeDir,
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
      // Computed up front (above this literal) so the $HOME/bin
      // layer below can append after the venv bin.
      ...pythonVenvEnv,
      // Put `$HOME/bin` (= <homeDir>/bin, `/files/bin` in k8s, on the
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
        homeDir,
        pythonVenvEnv.PATH ?? providerEnv.PATH,
      ),
    },
    // cwd is the agent's working frame — `homeDir`, the same directory as
    // HOME (`/files` in k8s). Relative-path file work, builds and `git
    // clone .` land on the durable home. Nothing is steered anywhere else
    // (TASK-995): a write to `.ax/**`, `.claude/**` or `CLAUDE.md` is an
    // ordinary file here, and nothing loads it (`settingSources` below,
    // and CLAUDE_CONFIG_DIR outside the home).
    cwd: homeDir,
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
        if (dir !== undefined && dir !== homeDir && !extra.includes(dir)) {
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
    // the parsed, provider-stripped value (main.ts already threw for a
    // provider that isn't 'anthropic'). See docs/plans/2026-08-18-provider-agnostic-runner-design.md §6.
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
        input.onPromptConsumed();
        return input.isInterrupted()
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
              isInterrupted: input.isInterrupted,
              onHold: input.onHold,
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
      ...input.connectorServers,
      [MCP_HOST_SERVER_NAME]: input.hostMcpServer,
      [MCP_SANDBOX_SERVER_NAME]: input.sandboxMcpServer,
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
    // it. The runner refuses to start with a root inside that home (TASK-994).
    // SECURITY.md says which writes to it are held off, and which still get
    // through (TASK-1217).
    //
    // I-P0-1 in docs/plans/2026-05-17-skill-install-phase-0-impl.md.
    settingSources: ['user'],
    // Opening a skill doesn't run its commands or its hooks: the host would
    // never be asked. See cli-policy-settings.ts. The command that prints the
    // API key's placeholder is in here too, and keeps the agent from undoing
    // the rest: see api-key-helper.ts.
    managedSettings: buildPolicySettings(input.apiKeyPlaceholder),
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
  };
}
