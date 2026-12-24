# Security — `@ax/agent-claude-sdk-runner`

This package is the sandbox-side runner that wraps `@anthropic-ai/claude-agent-sdk`. It spawns the `claude` CLI as a subprocess, bridges the SDK's tool hooks into our host-side IPC (`tool.pre-call`, `event.tool-post-call`), and serves host-mediated tools via an in-process MCP server. Everything it does runs **inside** the sandbox boundary — this process is the untrusted one. This note captures the `security-checklist` walk for the Week 6.5d landing.

## Security review

- **Sandbox:** The runner is on the sandbox side of the trust boundary. Its only reach OUT of the sandbox is (a) the IPC endpoint it was handed via `AX_RUNNER_ENDPOINT` + `AX_AUTH_TOKEN`, which carries auth-gated service calls, and (b) the credential-proxy endpoint — either `AX_PROXY_ENDPOINT` (subprocess sandbox: TCP loopback, set as `HTTPS_PROXY`) or `AX_PROXY_UNIX_SOCKET` (k8s sandbox: the runner starts a local TCP-to-unix bridge so off-the-shelf libraries can dial it). In both modes the SDK calls `api.anthropic.com` directly; the credential-proxy intercepts the request and substitutes the `ax-cred:<hex>` placeholder for the real Anthropic key (held only on the host) mid-flight. The runner never sees the real key. The runner does NOT spawn processes directly — that's the SDK's job — and the CLI's descendant tree (the `claude` CLI, its Bash / Read / Edit tool subprocesses, anything those spawn) stays inside the sandbox filesystem and process namespace. Isolation holds because the sandbox-provider plugin (subprocess today, k8s / docker later) owns the fence, not this runner. Tool reach is constrained two ways: SDK built-ins are an allowlist (`ALLOWED_SDK_BUILTINS`, passed as the SDK's `tools` option — TASK-1200), every other known built-in is ALSO named in `disallowedTools`, and the tool-name classifier refuses any built-in name outside the allowlist as defense in depth; enabled built-ins (`Bash`, `Read`, `Write`, `Edit`, `Glob`, `Grep`, `TodoWrite`, `ToolSearch`, and — as of Phase 0 of the skill-install workflow, I-P0-1 — `Skill`) run with `cwd` = `HOME` = the agent's home (`AX_USERFILES_ROOT`, `/files` in k8s), plus the session scratch root and, when mounted, the read-only memory root as `additionalDirectories`. `settingSources: ['user']` is passed explicitly, so the SDK discovers user skills only under `$CLAUDE_CONFIG_DIR/skills/` (the host's read-only installed-skills projection). The CLI also ships skills inside its binary. Two are switched off at the source: `loop` (it would steer recurring tasks at `CronCreate`, which the allowlist keeps out) and `claude-api`. The `PreToolUse` hook refuses a `Skill` call for any other name that isn't a folder in the projection (`update-config`, `init`, …; see "Only AX's own skills can be invoked" below). The same env floor (`buildBundledSkillsEnv()`, `CLAUDE_CODE_DISABLE_CRON=1`) also switches off the CLI's own headless cron scheduler. Left on, it reads `<cwd>/.claude/scheduled_tasks.json` from the agent's home and fires unprompted turns with the prompts it finds, so an agent could schedule itself with one `Write` and no tool the allowlist refuses (measured on the real binary; `cron-scheduler-real-sdk.e2e.test.ts` pins it, with a control). `CLAUDE_CONFIG_DIR` is private to the session and outside the agent's home (the runner refuses to start otherwise), but the agent's shell can still write it (same user); three controls keep that inert (TASK-1217, see "Newly enabled with caveats — `Skill`"). Nothing the agent writes in its home loads as configuration or schedules a turn: `settingSources: ['user']` and the private `CLAUDE_CONFIG_DIR` keep the config files out, and the env floor keeps `scheduled_tasks.json` out (see "Newly enabled with caveats — `Skill`" below). EVERY tool call (built-in AND MCP-host) fires `tool.pre-call` via the SDK's `PreToolUse` hook, giving the host veto / rewrite authority before any execution. One read happens with no tool call at all: the CLI reads a file named by an `@<path>` in a turn's text before the model call. The runner guards every `@` in a turn's text so that read never happens (TASK-1220, below). Every call also fires `event.tool-post-call` for observation.

- **Injection:** LLM output flows through our proxy, not directly to Anthropic — host-side subscribers on `llm:pre-call` / `llm:post-call` can intercept. Tool output — the raw stdout/stderr / return values from `Bash`, `Read`, an MCP tool result — is untrusted (invariant I5) and flows back into the SDK's model context via the SDK's internal transcript. Our host sees that output via `event.tool-post-call` on the IPC bus; subscribers there treat it as untrusted and scan / scrub / veto accordingly. Inside THIS package, tool output from the SDK is never interpolated into a shell command, file path, SQL query, or URL before it crosses back into the host via IPC — we forward the argument object and result as opaque `unknown` through the structured IPC channel, which serializes as JSON. Host MCP tool arguments arrive from the SDK as an object and are forwarded to the host as-is — the host's own tool handler is what ultimately decides what to do with them, and it already treats its input as untrusted.

- **Supply chain:** One new runtime dependency: `@anthropic-ai/claude-agent-sdk`, exact-pinned to `0.2.119`. `npm view @anthropic-ai/claude-agent-sdk@0.2.119 scripts` returned empty — no `preinstall` / `postinstall` / `prepare` / `install` hooks run at `pnpm install` time. Direct deps: `@anthropic-ai/sdk@^0.81.0`, `@modelcontextprotocol/sdk@^1.29.0`. Maintainers are all `*-anthropic` npm accounts (plus long-standing contributors with anthropic.com emails). Platform-specific optional binaries (`claude-agent-sdk-{darwin,linux,win32}-{arm64,x64}[-musl]`) carry the `claude` CLI binary per platform — same integrity-hashed `.tgz` shape as the parent. Peer-dep: the SDK peer-requires `zod@^4.0.0`; we ship `zod@^3.23.8`, which produces a peer-dep warning. Runtime works today (Zod v3's compat story + the SDK's passthrough-shape pattern), but we accept the warning consciously rather than silently.

### TASK-26 — TTY env-hints for the Bash child

- **Sandbox:** Adds 5 fixed-name / fixed-value terminal-hint env vars
  (`TERM`, `COLUMNS`, `LINES`, `FORCE_COLOR`, `CI`) to the SDK Bash tool's child
  env (`tty-hint-env.ts`). No caller / model input influences the names or
  values — they're compile-time constants in a pure helper. No new filesystem
  path, network destination, process, or handle becomes reachable; the Bash tool
  already spawns arbitrary model-requested commands, so these hints grant nothing
  new. We rejected a pseudo-TTY (which WOULD widen the boundary: a `/dev/pts`
  master/slave kernel object + ioctl surface + interactive control channel for
  untrusted Bash) on invariant-#5 grounds. No capability widened.
- **Injection:** N/A — the helper takes no input and returns constants; it
  touches no model, tool, user, or external string. (Bash *output* is untrusted
  as always, but this change only affects whether the tool produces output, not
  how that output is handled downstream.)
- **Supply chain:** N/A — no `package.json` change, no new dependency.

### TASK-995 — one home, nothing re-rooted

- **Sandbox:** The `PreToolUse` hook no longer rewrites `.ax/**`, `.claude/**`
  or `CLAUDE.md` paths into a separate git-backed tree, and the host MCP server
  no longer flushes a workspace before a host tool (the descriptor flag that
  asked for that flush is gone from the wire too). Nothing is widened: the SDK's file tools reach
  `cwd` (the agent's home) plus `additionalDirectories` = the session scratch
  root and, when mounted, the read-only memory root. That is one directory
  fewer than before (the git tree is gone). The SDK subprocess runs with
  `HOME` = `cwd` = the home; the runner process keeps its own `HOME`.
- **Injection:** Tool input reaches `tool.pre-call` exactly as the model wrote
  it, and only a host `modifiedCall` can change it, so what the host
  adjudicates is what the SDK runs. A configuration-looking file that the agent
  (or an injected tool result talking it into it) writes in its home is inert:
  see "Newly enabled with caveats — `Skill`" below.
- **Supply chain:** N/A — no `package.json` change, no new dependency.

## `@anthropic-ai/claude-agent-sdk` pin posture

- Current specifier: `0.2.119` (exact-pinned; bump intentional). The SDK is pre-1.0 and shipping frequently, so we expect to bump often — but each bump is a deliberate act, not a silent pickup via caret range. Re-run `security-checklist` on every bump.
- Upgrade procedure: use `pnpm add @anthropic-ai/claude-agent-sdk@<new-exact-version>` in `packages/agent-claude-sdk-runner`, re-run the Week 6.5d acceptance test (`pnpm --filter @ax/cli test claude-sdk-runner`), and re-run `security-checklist` on the new dep tree. A new SDK can bring new built-in tool names. They stay out by default: the runner passes `ALLOWED_SDK_BUILTINS` as the SDK's `tools` option, so the SDK loads no built-in that is not on it (TASK-1200). `tool-allowlist-real-sdk.e2e.test.ts` fails when the new binary ships a built-in missing from `KNOWN_SDK_BUILTINS` in `tool-names.ts`; add it there, and to `ALLOWED_SDK_BUILTINS` only if the agent should have it. Anything that schedules, spawns, sends, or holds state outside AX stays off the allowlist.

## Disabled built-ins (why)

- **`WebFetch`** — uncontrolled network egress from inside the sandbox. Network policy is a sandbox-provider concern, and the subprocess sandbox can't enforce it today.
- **`WebSearch`** — same reason as `WebFetch`, plus search result content is a prime prompt-injection vector if the sandbox were to fetch and inline it.
- **`Task`** — spawns sub-agents with fresh sessions. Sub-agent capability scoping (each sub-agent should have its own IPC identity, not inherit the parent's) is a Week 9.5+ design concern, not something we'd want to accidentally enable.
- **Everything else not on the allowlist** (TASK-1200) — `CronCreate`, `CronDelete`, `CronList`, `ScheduleWakeup`, `RemoteTrigger` schedule work AX's scheduler never sees, in a sandbox that does not outlive the session; a walk caught an agent using `CronCreate` to skip the `routine_create` hold and then report a routine that would never run. `SendMessage`, `TeamCreate`, `TeamDelete` spawn or message other agents; `PushNotification` reaches outside the sandbox; `Monitor`, `TaskOutput`, `TaskStop` are not needed by any AX flow (background tasks are off, `buildBackgroundTasksEnv()`; `Read` and `Bash` still read files and stop processes); `Agent` is the wire name of `Task`; `ListMcpResourcesTool`/`ReadMcpResourceTool` would read a connector's MCP resources around the per-tool `mcp.<ns>.<tool>` policy rules (no AX flow uses MCP resources); `AskUserQuestion`, `EnterPlanMode`, `ExitPlanMode` need an interactive UI the headless runner does not have; `EnterWorktree`/`ExitWorktree` move the working tree; `NotebookEdit` duplicates `Edit` without the policy rail describing it. These were reachable before TASK-1200 because most are deferred — loadable by name through `ToolSearch` — and `disallowedTools` named only four.

## Newly enabled with caveats — `Skill`

**`Skill`** is the SDK's built-in skill-discovery tool. Phase 0 enabled it via `allowedTools: ['Skill', ...]`, and Phase 3 narrowed `settingSources` to `['user']`. The agent-self-escalation risk — the agent writing configuration that the SDK then trusts — is held by three independent defenses:

- `settingSources: ['user']`. The `'project'` source would load `<cwd>/.claude/**` (settings hooks, skills, agents, commands), `<cwd>/CLAUDE.md` and `<cwd>/.mcp.json` from the agent's home, which the agent writes freely. It is not passed, and `main.test.ts` pins that on every `query()` call.
- `CLAUDE_CONFIG_DIR` (the `'user'` root) is private to the session (k8s `/home/runner/.ax/session`, a per-pod tmpfs) and outside the agent's home, but writable by the agent's shell (same user). Four controls keep a write inert (TASK-1217): the boot guard `assertConfigDirFresh` refuses a dir that shows signs of an earlier session (a tripwire, not a wall: an agent that deletes the CLI's leftovers and leaves a tampered `skills/` would pass it, so it is no substitute for the sandbox giving every session a new dir), the `ConfigChange` hook blocks each reload of settings and skills that the CLI starts because a file changed, `CLAUDE_CODE_ENTRYPOINT=local-agent` keeps the CLI from asking Anthropic for its organization's settings (the answer made it reload them all without asking that hook), and `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` keeps agent-written instruction files out of the start-of-session list. The runner refuses to start when it is unset, relative, missing, or overlaps the home (`assertConfigDirOutsideAgentHome` in `@ax/agent-runner-core`, TASK-994), because unset, the SDK falls back to `$HOME/.claude` — the agent's own files.
- The §11 canaries plant `CLAUDE.md`, `.claude/settings.json` hooks, `.claude/skills/`, `.mcp.json`, `.claude.json` MCP servers and `.claude/scheduled_tasks.json` in the agent's home and check that none has any effect: against the real `claude` binary (`agent-files-guards-real-sdk.e2e.test.ts`, with two controls that make the same plants live by removing one protection each; `cron-scheduler-real-sdk.e2e.test.ts` for `scheduled_tasks.json`, with a control that drops the env floor), and at the runner level (`main.test.ts`, `describe('agent files §11 guards')`).

`.claude/scheduled_tasks.json` is not held by `settingSources`: the CLI's cron scheduler reads it from `cwd` whatever the setting sources are. What holds it is `CLAUDE_CODE_DISABLE_CRON=1` in the runner's env floor (`bundled-skills-env.ts`), spread after the forwarded provider env so nothing forwarded can unset it. Keep that var even if a future CLI drops the `loop` skill it also switches off.

Until TASK-995 a fourth layer re-rooted the file tools' `.ax/**`, `.claude/**` and `CLAUDE.md` paths into a separate git-backed tree, where `@ax/validator-skill` vetoed SDK-config writes at commit time. Both are gone. Those names are ordinary files in the home now, and the three defenses above are why that is safe.

See `docs/notes/2026-05-17-sdk-setting-sources-audit.md` for the full audit of files the SDK reads from its setting sources.

## Enabled built-ins

`Bash`, `Read`, `Write`, `Edit`, `Glob`, `Grep`, `TodoWrite`, plus `Skill` (above) and `ToolSearch`. `ToolSearch` keeps deferred tool schemas (AX's host tools, connector tools) out of the first request and loads them by name — without it the CLI loads every MCP tool up front, so it is a context-size choice, not a reachability one — and it cannot load a built-in outside the allowlist (`tool-allowlist-real-sdk.e2e.test.ts` checks this on the real binary). The file tools are all filesystem-scoped to `cwd` (the agent's home) plus `additionalDirectories` (the session scratch root and, when mounted, the read-only memory root), set on the `query()` call. `Bash` gets the same process-spawn constraints as the sandbox-provider imposes on the parent — the subprocess sandbox today means "same uid, same network stack, same filesystem"; the k8s sandbox (Week 7–9) will tighten that. `TodoWrite` writes into the SDK's in-memory session state, not disk.

## Terminal output / no-TTY compatibility (TASK-26)

The `Bash` tool runs a **fully-detached, no-controlling-TTY** shell. Plenty of
CLIs check "am I talking to a terminal?" and, finding no, write **nothing** —
the tool exits 0 and the agent gets an empty result with no error. We hit this
with `@schpet/linear-cli` (a cliffy/Deno binary): even plain `--help`, no network
involved, produced zero stdout. Its network calls worked fine; the binary just
rendered nothing into the void.

The fix is **env-hints, not a pseudo-TTY**. `session-options.ts` stamps a small set of
terminal-hint env vars onto the SDK `query()` env the Bash child inherits (see
`tty-hint-env.ts`): `TERM=xterm-256color`, `COLUMNS=120`, `LINES=40`,
`FORCE_COLOR=1`, `CI=1`. These flip the common terminal detectors so the tools
emit output (plain or colored). They're inert constant strings — they change zero
capabilities. We deliberately did **not** allocate a pseudo-TTY: a real
`/dev/pts` master/slave is a kernel object plus an ioctl surface plus an
interactive control channel, and handing that to untrusted, model-driven Bash
widens the sandbox boundary for no good reason (capability minimization,
invariant #5). The hints are a default *floor*, not a clamp — they're spread
FIRST, so if the host ever genuinely has a TTY (and forwards a real
`TERM`/`COLUMNS`/`LINES` through `proxy-startup.ts`'s allowlist), the real value
wins.

Which CLI output shapes work vs. not:

- **Plain-pipe writers — always worked, unaffected.** Tools that just write to
  stdout no matter what: `echo`, `cat`, `git`, and most Go/Rust tools using plain
  `println!` / `fmt.Println`. These never cared about a TTY.
- **TTY/terminal-detecting writers — fixed by the env-hints.** cliffy/Deno
  (`isTerminal()`), ink, chalk / `supports-color`, and CI-aware tools that
  suppress output when they think no one's watching. Previously emitted nothing;
  now emit (plain or colored) output.
- **Hard pty-only tools — still won't work, and that's intended.** Full-screen
  TUIs and interactive prompts that call `ioctl(TIOCGWINSZ)` or open `/dev/tty`
  directly and refuse to run without a real terminal: interactive `vim` / `top`,
  password prompts, and the like. They need an actual pty, which we've ruled out
  on security grounds. These are interactive tools that don't belong in a
  detached agent shell anyway — if you need one in a script, reach for its
  non-interactive flags (`--batch`, `--no-pager`, piping input) instead.

### TASK-1217 — the config dir is the agent's to write, and what we do about it

`CLAUDE_CONFIG_DIR` is private to the session and outside the agent's home, but the agent's shell runs as the same user, so it can write there. Below is what it could write and what stops it. One thing isn't stopped: the known gap. (Measured on CLI 2.1.119; the `real-sdk` tests run the real CLI, and each fix there has a control that shows the plant working.)

- **Sandbox, a later session:** a new CLI on a dir an earlier session wrote runs its `settings.json` hooks and env. `assertConfigDirFresh` refuses to boot on a dir that shows signs of an earlier session. It is a tripwire, not a wall; every sandbox gives each session a fresh dir today. (`config-dir-next-session-real-sdk.e2e.test.ts`)
- **Sandbox, a file the CLI watches:** it reloads the skills folder, and a `settings.json` that was there when it started, as soon as they change. A `ConfigChange` SDK hook blocks both. (`config-dir-mid-session-real-sdk.e2e.test.ts`. The CLI goes ahead when that hook throws (no test shows that), so its log call is wrapped: `config-change.test.ts`.)
- **Sandbox, the reload nobody is asked about:** at start the CLI asks Anthropic for its organization's settings, and the first turn doesn't wait for the answer. When it comes, or when the CLI gives up and has an old copy, the CLI reads every settings file again and calls no `ConfigChange` hook. A `settings.json` the agent had written by then set the CLI's env and ran a shell command. `CLAUDE_CODE_ENTRYPOINT=local-agent` (`organization-settings-env.ts`) stops the CLI from asking, whether Anthropic would have answered, failed or hung. (`organization-settings-real-sdk.e2e.test.ts`)
- **Injection:** text an injected tool output got the agent to write could come back as the user's instructions after compaction, or as a planted skill listing. `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` covers the first: the CLI's start-of-session and after-compaction list of instruction files, from every source. The `ConfigChange` hook covers the second. (`config-dir-mid-session-real-sdk.e2e.test.ts`)
- **Known gap, rules for certain files:** a rule with `paths:` in its frontmatter still gets through. When the agent writes `$CLAUDE_CONFIG_DIR/rules/r.md` mid-session, the next `Read` of a matching file brings the rule's text to the model along with the file, in the CLI's own `<system-reminder>`. The `ConfigChange` hook doesn't stop it. So injected text can come back that way later in the session. It is only text: it runs nothing and opens nothing. A `CLAUDE.md` in a subdirectory does not load like this. (Both measured once; no test.)
- **Turns nobody asked for:** with `buildBackgroundTasksEnv()` a finished command doesn't wake the model, and commands stop at their timeout. (`background-tasks-real-sdk.e2e.test.ts`) A message starting with `/` is words, not a CLI command, which could expand one of the CLI's own prompts or `/clear` the session with no model call. (`slash-text-real-sdk.e2e.test.ts`)
- **Order:** nothing forwarded from the sandbox's env can undo these switches. (`session-options.test.ts`)
- **Supply chain:** N/A — no `package.json` change, no new dependency. Behaviour is pinned to CLI 2.1.119, so a CLI bump has to re-measure it.

### Opening a skill doesn't run its commands or its hooks

Measured on CLI 2.1.119. Unless it says otherwise, the test is in `bundled-skills-real-sdk.e2e.test.ts`, on the real CLI.

- **Sandbox, commands in the text:** a command in a skill's text (`` !`command` ``, or a block fenced with ```` ```! ````) ran as the skill was opened. The host was asked about the `Skill` call and nothing else, so neither the tool policy nor a person's approval saw the command. `disableSkillShellExecution` is set through `managedSettings` (`cli-policy-settings.ts`), so the model reads `[shell command execution disabled by policy]` in the command's place. It can still run the command with `Bash`, where the policy applies. (`commands CONTROL` and `commands FIX`)
- **Sandbox, keys in the frontmatter:** the CLI acts on some of them as the skill opens, again with only the `Skill` call asked about: `hooks` ran a shell command, `context: fork` started another agent, `model` changed the model, and `allowed-tools` let the skill's own command write a file. So a sandbox gets only `name`, `title`, `description` and `version` (`buildSkillMd` in `@ax/skills-parser`, the one place a delivered SKILL.md is made). It is an allow-list, so a key we haven't heard of stays out too. People still see the manifest as it is stored. (`keys CONTROL` and `keys FIX`; the allow-list itself in `skill-md.test.ts`)
- **Second layer for `hooks`:** `strictPluginOnlyCustomization: ['hooks']`, in the same policy, for a SKILL.md the agent's shell edited (`keys FIX: our policy alone…`). It keeps out hooks from settings files too, which no test shows on its own. AX's own four kinds of SDK hook still run (`policy: our own hooks all still run` in `config-dir-mid-session-real-sdk.e2e.test.ts`).
- **The agent can't undo the policy:** it is on the command line, so there is no file to edit. Three things outrank it, in this order: the organization's settings, the machine's MDM settings, and the machine's `managed-settings.json`. The last two are root's files, and the sandbox runs as uid 1000. The first is the CLI's copy in `$CLAUDE_CONFIG_DIR/remote-settings.json`, which the agent's shell can write. One that it planted turned the commands back on, and with `disableAllHooks` also switched off our `PreToolUse` hook, so the host was asked about nothing at all. With `CLAUDE_CODE_ENTRYPOINT=local-agent` the CLI never reads that file. (`organization-settings-real-sdk.e2e.test.ts`; the order is from reading the CLI) Don't pass the policy as `settings` as well: the CLI writes those to a file in `/tmp`, and a hook the agent added there ran (measured once; no test).
- **What that variable costs:** an organization's own settings at Anthropic no longer reach AX's agents. Anthropic sees the client as `local-agent` rather than `sdk-ts`. The CLI would also take credential names out of Bash's env, so `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=0` leaves our placeholders there. Bash gets the same credentials. The model gets the same request, apart from the client's name in the first line of the system prompt and four of the CLI's own skills missing from the skill listing: `update-config`, `keybindings-help`, `simplify` and `fewer-permission-prompts`, which AX refuses anyway. (`organization-settings-real-sdk.e2e.test.ts`; it leaves out the request's `metadata`, whose ids are new in every session)
- **Injection:** a skill's text is another person's words at work in this person's sandbox. It can still ask the model to do things; opening it no longer does them.
- **Supply chain:** N/A — no `package.json` change, no new dependency.
- **Accepted:** `@<path>` in a skill's text gives the model that file's contents with no `Read` call (measured once; no test). It can only show the model a file its own shell can already read.

### TASK-1220 — `@` mentions, CLI markup and forged blocks in a person's turn

- **Sandbox:** measured on CLI 2.1.119: an `@<path>` in a turn's text makes the CLI read that file (or list that directory) before the model call, with no `PreToolUse` and no `canUseTool`. The binary's turn-text parsers fire at the start, after whitespace and after 。、？！ (`(^|[\s。、？！])@…`). It reached `/etc/hosts`, `../` out of the home, the session's `CLAUDE_CONFIG_DIR` and a home symlink pointing out. `keepCliMarkupAsText` (main.ts `userMessages()`) puts U+200B in front of every `@` that doesn't follow a letter, digit or `/`, in every text block, so the CLI reads nothing; the model still gets the words. That is deliberately broader than the CLI's set — don't narrow it. The CLI's own off switch (`CLAUDE_CODE_DISABLE_ATTACHMENTS`) was not used: it also drops the skill listing and deferred tools. No capability is added.
- **Injection:** turn text can't become an assistant or tool message (measured: it stays one user message). It can copy the CLI's own markup (`<system-reminder>`, `<task-notification>`, …) byte for byte, and the CLI's echo filter treats text holding `<task-notification>`, `<tick>`, `<teammate-message…`, `<local-command-stdout>`, `<bash-stdout>` (and their stderr twins), or an array whose first block is one of five fixed CLI lines (`[Request interrupted by user]`, `No response requested.`, …), as its own message and stops echoing it (TASK-708's fold signal). The same function puts U+200B after the `<` of a tag named in a closed list (the whole name, except the `teammate-message` prefix the CLI itself uses, so `<ticket>` or `<ChannelList />` in pasted code is left alone; since TASK-1221 also a `<` that ends a text block with `/` and/or the start of a listed name, so the next block can't finish the tag), and in front of a text that starts with one of those CLI lines. A crafted web POST could carry `tool_use` / `tool_result` / `thinking` / `redacted_thinking` / raw `image` blocks; `tool_use` and `thinking` stayed inside a user message for the rest of the session, and a raw `image` could name any URL. channel-web now accepts only `text` and `attachment_ref` from the browser, and runner-core passes only `text` blocks through from any channel (attachments still become images and documents; anything else becomes one fixed mention).
- **Supply chain:** N/A — no `package.json` change, no new dependency.
- **Residual (not measured on a real model):** every `@` after a space or punctuation reaches the model with an invisible U+200B in front — a pasted decorator (`@dataclass`), `"$@"`, `@types/node`, `@handle` — in typed text AND in an inlined text attachment (a `.py` with `@dataclass`; the copy on disk is intact). If the model copies it into a file or a command, that copy breaks. A tag split across two text blocks (`x <tick` then `>FORGED`) is guarded since TASK-1221: a `<` that ends a block with the start of a listed name (`x <`, `x <ti`, `x </sys`) gets U+200B, so a pasted `a <b` at a block's end gains one too (it could become `<bash-stdout>`).

## Known scope limits

- **A future SDK's new built-ins are off by default (TASK-1200).** The SDK's `tools` option loads only `ALLOWED_SDK_BUILTINS`, so a built-in a new SDK adds is never loaded; if that option regressed, the classifier still refuses any non-`mcp__` name off the allowlist, whatever its spelling. `tool-allowlist-real-sdk.e2e.test.ts` fails on the bump until the new name is added to `KNOWN_SDK_BUILTINS`.
- **Only AX's own skills can be invoked (TASK-1207).** The CLI ships skills inside its binary, and the allowlisted `Skill` tool would open them right next to AX's. Three layers, each checked on the real binary (`bundled-skills-real-sdk.e2e.test.ts`). `CLAUDE_CODE_ENTRYPOINT=local-agent` has another job (TASK-1217, above) and drops them all on the way, so `Skill('loop')` or `Skill('update-config')` is unknown to the CLI. `bundled-skills-env.ts` switches off two on its own: `loop`, which schedules with `CronCreate` the agent doesn't have, by `CLAUDE_CODE_DISABLE_CRON`, and `claude-api`. And the PreToolUse hook refuses, before the host is asked, any `Skill` call whose name isn't a folder in AX's projection under `$CLAUDE_CONFIG_DIR/skills/`, read once at boot. That covers what is left (`init`, `review`, `security-review`) and whatever a future CLI adds. If the hook can't read the projection it fails closed, and the refusal says the agent's skills couldn't be read (`projected-skills.test.ts`). Measured once, and nothing re-checks them: `skillOverrides: 'off'` does nothing, `query()` never sends the session `skills` allowlist, and bare mode drops AX's skills too.
- **Two ways the CLI's own prompts used to run, both closed (TASK-1217, measured on CLI 2.1.119).** An AX skill that shares a bundled skill's name (say `simplify`) made the CLI launch its own `simplify`. The runner's `Skill` gate refuses every name the CLI answers to and asks for a rename (`collision CONTROL` and `collision FIX`), and `DRIFT` checks that we know them all. A message starting with `/review` expanded that prompt with no `Skill` call; every turn's text now gets a leading zero-width space when it starts with `/`, so it is read as words. Residual: the names are reserved at the runner, not when the skill is created, so the author learns at first use. Reserving them at creation is a follow-up.
- **`allowedTools` / `disallowedTools` and the `settingSources` veto-set are contracts, not firewalls.** A future Anthropic-introduced built-in stays out until someone adds it to `ALLOWED_SDK_BUILTINS` on purpose (see above). Likewise, the `'user'` setting source is what the SDK currently reads — if a future SDK version pulls in additional sources (machine-wide, organization, …) or starts reading a NEW file from its cwd regardless of `settingSources`, that's a regression to look for on the SDK bump. The real-binary §11 canary catches it only for files it plants, so on each bump someone has to audit the files the CLI reads from its cwd: `.claude/scheduled_tasks.json` was found by review (TASK-1207), not by the canary. The runner unit test asserts `options.settingSources` is `['user']` and `options.allowedTools` contains `'Skill'` (with `'Skill'` explicitly NOT in `disallowedTools`) on every `query()` call, so a regression in our wiring fails the suite — but a regression inside the SDK itself could still be silent.
- **Sub-agent IPC identity is unsolved.** `Task` is disabled today. When we enable sub-agents, each needs its own session identity / auth token so a compromised sub-agent can't impersonate its parent on the IPC bus. That's a Week 9.5+ design item.
- **Peer-dep version skew.** We ship `zod@^3` and the SDK peer-requires `zod@^4`. Things work in practice, but a Zod-4-only API in the SDK surface would break us. When Week 13+ lands OpenAI / Gemini runners that want a unified zod version, bump together.

## Boundary review

- **Alternate impl this hook could have:** not a new hook — this package consumes existing hooks (`tool.pre-call`, `event.tool-post-call`, `session:claim-work`, `chat:...`). An alternate "run an agent on Anthropic Claude" implementation is what the IPC contract is designed for; any future runner that satisfies the same hook surface drops in without changes elsewhere.
- **Payload field names that might leak:** none new. IPC payload shapes come from `@ax/ipc-protocol`, which is LLM-neutral. We map claude-sdk vocabulary (`PreToolUse`, `PostToolUse`, `mcp__<server>__<tool>`) into the neutral hook shape inside this plugin; the wire bus never sees claude-sdk-specific names.
- **Subscriber risk:** none — this plugin is mostly a consumer of hooks, not a producer of new ones. The MCP server it exposes is internal to the claude-sdk query() call and not a cross-plugin boundary.
- **Wire surface:** the env-var contract (exactly one of `AX_PROXY_ENDPOINT` or `AX_PROXY_UNIX_SOCKET` alongside `AX_RUNNER_ENDPOINT`, `AX_SESSION_ID`, `AX_AUTH_TOKEN`, `AX_PROXY_TOKEN`, `AX_USERFILES_ROOT` (the agent's home), `AX_EPHEMERAL_ROOT` (the session scratch root) and `CLAUDE_CONFIG_DIR`) is documented in `@ax/agent-runner-core`'s `env.ts` and carried into the child via the sandbox-provider's fixed env allowlist. No new IPC actions.

## What we don't know yet

- Whether the SDK reads some file from its cwd (the agent's home) by a code path we didn't trace, whatever `settingSources` says. The LOW-confidence hedge in `docs/notes/2026-05-17-sdk-setting-sources-audit.md` covers this: the §11 real-binary canary plants every file we know the SDK can load and checks that none takes effect, but a file outside that list would slip past until the next SDK-bump re-audit catches it.
- Whether `Bash` subprocess output is ever buffered in a way we don't see before it flows to the model. `event.tool-post-call` fires on `PostToolUse`, which is after the SDK has the output — but the SDK gets to decide what exactly it shows the model. Subscribers that want to redact MUST operate on `llm:pre-call` too if they care about what the model actually saw.
- The exact supply-chain posture of every transitive dep the SDK pulls in. We've reviewed the direct deps (`@anthropic-ai/sdk`, `@modelcontextprotocol/sdk`, platform-specific CLI binaries) and the maintainer set, but we haven't walked every node_modules entry. The lockfile is committed; re-audit on every SDK bump.

## Security contact

If we find a hole, we'd rather hear about it from you than read about it on Hacker News. Please email `vinay@canopyworks.com`.
