# AX v2 — Current Architecture (2026-05)

**Status:** Current state, as-built
**Date:** 2026-05-24
**Supersedes (for "what is true today"):** `docs/plans/2026-04-22-plugin-architecture-design.md`

---

## Why this doc exists

The 2026-04-22 design doc is the *founding* spec — the brainstorm that set the
shape (tiny kernel, hook bus, everything-else-a-plugin, deployment-via-plugin-
selection). It's still the best read for the *why* behind the architecture, and
the invariants in it still hold.

But it described a topology we didn't end up building literally. Most visibly:
it puts a ~500-LOC **chat completion loop inside the kernel** (Section 3), with
core firing `llm:pre-call` / `tool:execute` / `chat:end` in a `while` loop. That
loop no longer exists in `@ax/core`. The model turn-loop moved *out* of the host
entirely and into a sandboxed runner; the host's job shrank to control-plane
orchestration around it.

This doc is the current map. If the 04-22 doc and this doc disagree about what
the code does *today*, this doc wins. If you want to understand the reasoning
behind a boundary, read the 04-22 doc — its Sections 1, 2, 4, 4.5, 5, 6, 9 are
still accurate as design rationale.

The big architectural cards (ARCH-1 through ARCH-13) have landed except ARCH-9,
10, and 11, which are deliberately deferred — see "What's still transitional or
deferred," below. We reflect their outcomes here.

---

## TL;DR — what changed from the founding design

- **The kernel does not run chat.** `@ax/core` has no chat loop. The old
  `chat-loop.ts` was deleted. The kernel is now: bootstrap + manifest validation,
  the hook bus (with timeout + return-schema enforcement), identity/context
  primitives, and IPC framing/wire primitives. (It used to carry a
  storage-neutral workspace contract too; TASK-995 deleted it along with the whole
  git workspace tier, see Section 5.) The kernel's acceptance test no
  longer asserts a chat outcome — it asserts that `bootstrap()` refuses to start a
  plugin set with unmet `calls:`.

- **Host vs. runner is the central split.** The model agent loop runs in a
  **runner** (`@ax/agent-claude-sdk-runner`) inside a sandbox (subprocess locally,
  pod in k8s), driving the Claude Agent SDK. The **host** is everything outside
  the sandbox: orchestration, tools, credentials, conversations, channels, and the
  agent's durable files. The runner reaches the host only over a narrow authenticated IPC wire.

- **`@ax/chat-orchestrator` owns the per-chat control plane.** It registers the
  host-side `agent:invoke` service hook (not the `chat:run` the 04-22 doc named).
  One `agent:invoke` = resolve the agent (ACL gate), decide route-vs-fresh, open
  or reuse a sandbox, enqueue the user turn, wait for the runner's `chat:end`,
  clean up.

- **The SDK writes the transcript; the host stores it as rows.** The runner owns
  the session and the SDK writes its jsonl under `AX_TRANSCRIPTS_ROOT` (k8s:
  `/tmp/transcripts`). At each turn end the runner ships the new lines to the
  host (`session.append-transcript`), and `conversations:get` reads the stored
  rows. There is no host-side replayed message array, and no git history.

- **Agent files are a plain directory, not a repository.** Each agent has one
  durable files home (`/files` in a sandbox, backed by the filestore NFS export
  or a local directory). Four tiers exist: that home, a size-capped scratch root
  (`AX_EPHEMERAL_ROOT`, `/tmp` on k8s, holding `uploads/` and `transcripts/`), the
  runner's own HOME, and the database. Nothing is committed, versioned or
  governed by path rules. The runner refuses to boot without both
  `AX_USERFILES_ROOT` and `AX_EPHEMERAL_ROOT`.

- **Boundaries are now schema-enforced.** Service hooks reachable over IPC, plus
  the security/tenant-boundary hooks, plus the long tail, carry `returns` zod
  schemas (ARCH-6/12/13). The IPC dispatcher's dependency surface is declared in
  one place (ARCH-2). Sandbox/IPC payload shapes live in dedicated `*-protocol`
  packages, not in the kernel (ARCH-5).

---

## Section 1 — The host/runner split

This is the load-bearing structural fact of v2 as-built, and it's the thing the
04-22 doc's "core chat loop" section obscured.

```
            HOST  (trusted)                       SANDBOX  (untrusted)
  ┌───────────────────────────────┐        ┌──────────────────────────────┐
  │  channel-web / CLI             │        │  @ax/agent-claude-sdk-runner  │
  │     │ agent:invoke             │        │     │                        │
  │     ▼                          │        │     ▼                        │
  │  @ax/chat-orchestrator         │        │  Claude Agent SDK            │
  │   - agents:resolve (ACL)       │        │   - runs the model turn loop │
  │   - sandbox:open-session ──────┼───────▶│   - calls tools              │
  │   - session:queue-work         │  spawn │   - writes the jsonl         │
  │   - awaits chat:end            │  pod   │     transcript               │
  │                                │        │     │                        │
  │  @ax/ipc-http / @ax/ipc-server │◀───────┼─────┘ IPC (auth'd wire)      │
  │   dispatcher → host services   │  back- │   tool.list / tool.execute   │
  │   (tool / session /            │ channel│   / session.get-config /     │
  │    conversations)              │        │    .append-transcript        │
  └───────────────────────────────┘        └──────────────────────────────┘
```

**The host never runs the model.** It hands the runner a session (bearer token,
config, mount list) and waits. The runner drives the SDK, which spawns
the bundled `claude` CLI, runs the agentic turn loop, and calls back to the host
over IPC for the things only the host can do safely: list tools, execute
host-side tools, ship transcript lines, claim the next queued
message, report stream chunks and turn/chat end.

Why it's shaped this way: the trust boundary is the sandbox edge (04-22 doc
"capability model" decision). Putting the agent loop in the sandbox means the
untrusted model-driven loop has *no* in-process access to credentials, the DB,
other tenants' data, or the host filesystem — it has a bearer token and a socket,
and every reach is a validated IPC action. The host code that does have that
access (orchestrator, tools, credentials) is small, first-party, and never executes
model output directly.

### What runs where

| Concern | Lives in | Notes |
|---|---|---|
| Model turn loop, tool dispatch decisions | **Runner** (sandbox) | Claude Agent SDK |
| Per-chat orchestration (`agent:invoke`) | **Host** — `@ax/chat-orchestrator` | route-vs-fresh, lifecycle |
| Sandbox spawn / pod lifecycle | **Host** — `@ax/sandbox-subprocess` / `@ax/sandbox-k8s` | registers `sandbox:open-session` |
| IPC wire (runner ↔ host) | **Host** — `@ax/ipc-server` (unix) / `@ax/ipc-http` (tcp); dispatcher in `@ax/ipc-core` | auth + per-action handlers |
| Host tool execution | **Host** — `@ax/web-tools`, `@ax/tool-artifact-publish`, `@ax/memory`, `@ax/skill-broker` (catalog: `@ax/mcp-client`'s tool-dispatcher plugin) | `tool:execute:<name>`. Host MCP servers (`/admin/mcp-servers`, `ax-next mcp`) were retired in TASK-792; MCP reaches agents only through connectors. Two host-side exceptions, both made by `@ax/mcp-client` as a service-hook call (not an IPC action) with a person's connector credentials. (1) TASK-1046: when a person approves a connector call held during a task run (no live agent will make it; a call held in a chat stays the agent's), `@ax/decisions` calls `connectors:call-tool` for that one call, with the decision owner's credentials. (2) `@ax/apps-bridge` makes calls for an external apps platform through `connectors:call-tool-result`, the same checks and limits as (1), but its answer also carries the tool's result content (capped at 2 MiB) because it goes to the platform, never to a model or a screen inside AX. Before each one the bridge asks `tool-policy:evaluate` and goes ahead only on a plain allow. |
| Agent files mount | **Host** — `@ax/workspace-filestore` (k8s, NFS) / `@ax/workspace-localdir` (local) | each registers only `sandbox:resolve-mounts`; no versioning, no apply path |
| Conversation/transcript metadata | **Host** — `@ax/conversations` | reads the transcript rows the runner shipped |
| Credentials / egress proxy | **Host** — `@ax/credentials*`, `@ax/credential-proxy` | runner sees only `ax-cred:<hex>` placeholders; the proxy swaps one in only for the session that owns it, on egress to that credential's bound `allowedHosts` (TASK-687) — being on the session allowlist is not enough (the host's own `connectors:call-tool` and `connectors:call-tool-result` read the real value through `credentials:get` for one approved call, or one call made for the apps platform). A connector slot's placeholder is put in the sandbox env only under a name that isn't reserved for the sandbox, the runner, the agent SDK or a loader (`isReservedCredentialEnvName`, `@ax/sandbox-protocol`: refused at connector write and at the warm-pool gate, dropped at the env projection and by the runner — TASK-894); substitution itself stays value-based |
| External apps entry point | **Host** — `@ax/apps-bridge` | The only door an outside service has into connector use. Binds `AX_HTTP_HOST` on its own port (default 9092, `AX_APPS_BRIDGE_PORT`), never on the Ingress (the chart's NetworkPolicy admits only `appsBridge.allowFrom`), base path `/api/apps-bridge/v1`, off unless `AX_APPS_BRIDGE_PLATFORM_ID` is set. Every request carries an OIDC ID token for one configured platform (exact `subject`, asymmetric algorithms only). An app is linked by a one-time link code (`axl_…`, 15 minutes, single use, only its hash stored) minted in AX by someone who manages the agent; grants (connector, tools, `builder` or `viewer` mode) are set in AX, and a viewer approves in AX before the app acts as them. A call needs the linker to still manage the agent and `tool-policy:evaluate` to say allow. Its tables are `apps_bridge_v1_*`; the wire contract is `@ax/apps-bridge-contract` (`wire.ts`, `zod` only, `CONTRACT_VERSION = 1`). Registers no service hook. |

---

## Section 2 — The kernel (`@ax/core`) today

The kernel is still tiny and still trusted-by-everything, but its responsibilities
are now precisely:

1. **Bootstrap + manifest validation** (`bootstrap.ts`, `plugin.ts`). Reads each
   plugin's in-code `manifest`, topo-sorts on declared `calls`/`registers`,
   detects cycles, and **fails the boot** if a required `calls:` hook has no
   registered producer. The manifest is the canonical compatibility surface —
   there is no `ax` field in `package.json` (see `2026-05-20-manifest-canonical-form-design.md`).
   `manifest.optionalCalls` is `{ hook, degradation }[]` (ARCH-4): a non-fatal
   dependency that still forms a real call-graph edge when the producer is present.
   Once every `init()` has resolved and the graph is verified, `bootstrap()` calls
   each plugin's optional `startAdmission()` in init order. `KernelHandle.shutdown()`
   first calls each plugin's optional `stopAdmission()` in reverse order, then the
   `shutdown()`s. `@ax/http-server` binds its public port in `startAdmission()` and
   closes it in `stopAdmission()`, so during a host restart a request is refused
   rather than answered 404 by a router whose routes aren't registered yet, or are
   already gone (TASK-942).

2. **The hook bus** (`hook-bus.ts`). Two flavors, unchanged in spirit from the
   04-22 doc: **service** (exactly one producer, DI-shaped) and **subscriber**
   (many observers/transformers, middleware-shaped). What's new:
   - Every service call has a **timeout** (default 120s, overridable per
     registration; `Infinity` opts out). A hang becomes `PluginError('timeout')`.
   - A service registration may carry a **`returns` zod schema**; a bad shape
     becomes `PluginError('invalid-return')`. See
     `2026-05-20-hook-bus-enforcement-design.md`.

3. **Identity / context primitives** (`context.ts`, `errors.ts`). `AgentContext`
   (`reqId`, `sessionId`, `conversationId?`, bound `logger`, …), `PluginError`,
   `makeReqId`, `makeAgentContext`.

4. **IPC primitives** (`ipc/`). Length-prefixed framing (`encodeFrame`,
   `FrameDecoder`, `MAX_FRAME`) and the `WireRequest`/`WireResponse` zod schemas.
   NOT the dispatcher or transport — those are plugins.

5. **No workspace contract.** Until TASK-995 the kernel carried a storage-neutral
   workspace contract (`workspace.ts`, `workspace-policy.ts`,
   `workspace-apply-facade.ts`) and a `workspace:pre-apply` → apply →
   `workspace:applied` chokepoint. Nothing in production called it once agent files
   moved to a plain directory, so it was deleted. A future multi-plugin data
   contract earns its place in core the same way that one did: by having a real
   second caller.

What is **not** in the kernel anymore (vs. the 04-22 doc Section 3): the chat
loop. Its responsibilities dispersed — orchestration to `@ax/chat-orchestrator`,
the model loop to the runner, LLM calls to the runner's SDK (the host no longer
registers `llm:call` for the chat path; only the per-provider
`llm:call:anthropic` / `llm:call:openrouter` exist, served by `@ax/llm-anthropic`
and `@ax/llm-openrouter` for host-side helper calls — titles, memory extraction,
the skill safety scan, web-tools — never the agent. The agent's own model
traffic is metered at the credential proxy and by what the runner reports; both
feed `@ax/usage-limits`, see Section 6).

---

## Section 3 — `@ax/chat-orchestrator`: the per-chat control plane

Registers the **`agent:invoke`** service hook. The 04-22 doc called this
`chat:run` and put it in core; in the as-built system it's a plugin hook with a
backend-agnostic payload (`{ message, maxTurns? }` in, `AgentOutcome` out — no
transport or storage vocabulary, I1).

One `agent:invoke` call does roughly:

1. **`chat:start`** (subscriber hook, veto-capable) fires for observers.
2. **`agents:resolve`** (hard dep since Week 9.5) — the tenant ACL gate. Every
   chat resolves through an agent record before a sandbox is spawned. This forces
   any preset wiring the orchestrator to also wire `@ax/agents` (intended coupling).
   It admits a personal agent's owners and its audience (`just-me | everyone | list`). Its answer carries `shared` and `isOwner`, and settings writes on a personal agent need an owner. A shared personal agent follows the team-agent rules for memory, Slack, approvals and website Allow (TASK-1248).
3. **Route-vs-fresh decision (ARCH J6).** If `ctx.conversationId` is set and its
   `active_session_id` points at a live session, **route** the message into that
   warm runner's inbox (skip the sandbox spawn). Otherwise **open fresh**.
4. **(fresh path) `sandbox:open-session`** — the sandbox plugin binds the IPC
   listener, spawns the runner, and *internally* mints the session +
   bearer token via `session:create`. The orchestrator deliberately does **not**
   call `session:create` (a double-create throws `duplicate-session`); session
   minting belongs to the sandbox plugin. The token flows only into the runner's
   env, never back to the host (I9).
5. **`conversations:bind-session`** (when conversation-scoped) — writes
   `active_session_id` + `active_req_id` so the SSE stream router can find the
   in-flight turn. The late binds (this fresh-path bind, which can land minutes
   after routing read the row, and a services restart's two rebinds) pass
   `expectedSessionId`, a compare-and-set on the bound session, so they never
   take the row back from a newer request that bound its own sandbox first
   (TASK-1226). The fresh-path bind does this only when routing managed to read
   the row; if that read failed it binds unconditionally, as before. The routed
   and retire binds stay unconditional. The two decision-continuation binds
   (channel-web's approve route, channel-slack's Allow) also pass
   `expectedSessionId`, the session they just read (TASK-1256).
6. **`session:queue-work`** — enqueue the user message (stamped with `reqId` so
   the runner can tag stream chunks back to the right request).
7. **Await `chat:end`.** The runner POSTs `/event.chat-end` over IPC; the IPC
   dispatcher fires `chat:end`; the orchestrator's own `chat:end` subscriber
   resolves the waiting deferred.
8. **Cleanup** — kill the handle if still alive (fresh path only; warm runners
   are left alive in keepAlive mode and reaped by an idle timer).

### Lifecycle subtleties worth knowing

- **Exactly one `chat:end` per invoke.** The happy path is fired by the IPC
  server (when the runner reports done). Error paths (`chat:start` rejection,
  sandbox-open failure, queue-work failure, chat timeout, sandbox early exit)
  synthesize a terminated outcome and fire `chat:end` themselves. Audit-style
  subscribers always see exactly one — double-firing would double-count.
- **keepAlive vs one-shot.** The CLI canary is one-shot: on the first
  `chat:turn-end` the orchestrator queues a `cancel` so the persistent runner
  exits cleanly. The channel-web/k8s preset sets `keepAlive: true`: a turn
  completes on `chat:turn-end`, the runner stays warm, and a per-session idle
  reaper (graceful cancel → force kill) collects it later. It holds off while the conversation's row binds a request to that session (`active_req_id`), for 15 minutes at most (`reapHoldMaxMs`): a decision continuation runs without an `agent:invoke`, and that binding is how the host sees it (TASK-1150).
- **`cancel` vs `interrupt` (Stop).** They are two different inbox entries and
  must never be confused. `cancel` ends the *session* (the runner drains and
  exits). `interrupt` (`agent:interrupt`, called by
  `POST /api/chat/conversations/:id/interrupt`) stops the *running turn* and
  leaves the runner warm; the runner reads it through the same inbox as any
  other entry. `active_req_id` is bound at POST time, so a Stop can arrive
  during a cold spawn, before any session or inbox exists: the orchestrator
  defers it in-process and queues the `interrupt` right *behind* the user
  message once that lands (same single-replica posture as the waiter map).
- **Fault A (sandbox dies mid-turn).** The orchestrator subscribes to
  `session:terminate` and fires a `chat:turn-error` broadcast so a SSE stream on
  the routed/warm path surfaces a turn-error promptly instead of hanging until
  `chatTimeoutMs`. The client renders it as an error+retry row.

---

## Section 4 — IPC action boundaries (runner → host)

The IPC wire is the trust boundary. The 04-22 doc's two constraints (Section 5)
both held, and got sharper:

1. **The wire surface is intentionally smaller than the in-process hook surface.**
   The runner gets only the handful of actions it genuinely needs. It cannot
   inject middleware into the host's hook bus.
2. **Each IPC action maps to host service hooks; schemas live with the plugin,
   not in a central file.** The untrusted wire shapes are zod-validated in
   `@ax/ipc-protocol`.

### The dispatcher (`@ax/ipc-core`)

Two transports wrap one dispatcher:

- **`@ax/ipc-server`** — unix-socket listener (local/CLI profile).
- **`@ax/ipc-http`** — TCP listener (k8s profile; runner pods dial it as a
  cluster-internal back-channel, never public).

The dispatcher routes authenticated requests to per-action handlers. There are
three shapes:

- **GET action:** `/session.next-message` (claims the next queued work item).
- **POST actions** (synchronous response): `/tool.pre-call`, `/tool.execute-host`,
  `/tool.list`, `/session.get-config`, `/conversation.store-runner-session`, plus
  the transcript, artifact-publish and attachment-list actions, and the three for
  skills (`/skill.list`, `/skill.open`, `/skill.propose`; see Section 9).
  (The `/workspace.*` actions, including commit-notify, are gone: TASK-995.)
- **POST events** (fire-and-forget 202, subscriber fired async):
  `/event.tool-post-call`, `/event.turn-end`, `/event.chat-end`,
  `/event.stream-chunk`, `/event.connector-auth-failure` (TASK-842: a
  connector server refused the runner; a hint the host re-checks, never acts
  on directly).

### ARCH-2: one source of truth for the dispatcher's dependencies

Both transports used to hand-maintain their own `manifest.calls` and drifted —
they declared the obvious session/tool calls and silently omitted the
conversation and session-config services the handlers reach. ARCH-2 fixed this:
`@ax/ipc-core` exports a single `DISPATCHER_DEPENDENCIES` const with
`requiredCalls`, `optionalCalls` (with degradation notes), and `dynamicCallPatterns`
(the `tool:execute:` prefix, resolved per-tool at dispatch time). Both transports
spread it into their manifests. A `dependency-sync.test.ts` source-scan keeps the
const honest against the handlers — a new `bus.call(...)` that the metadata
doesn't cover fails the test.

Required vs. optional turns on one question: *is the producer guaranteed present
wherever a transport loads?* The local CLI loads `@ax/ipc-server` **without**
`@ax/conversations`, so `conversations:store-runner-session` and
`conversations:get-metadata` are optional (the route 500s / degrades when absent),
while `session:resolve-token`, `session:claim-work`, `tool:list`,
and `session:get-config` are required (present in every IPC
deployment).

---

## Section 5 — Transcript & source-of-truth rules

This is the area where the runner-owned-session design (Phase A/C, the 2026-05-01
redesign) most diverges from anything in the 04-22 doc, so it's worth
stating plainly.

- **The runner owns the session.** The Claude Agent SDK assigns a `sessionId`
  and writes the conversation transcript as a jsonl file under
  `AX_TRANSCRIPTS_ROOT` (k8s: `/tmp/transcripts`, on the pod-private scratch
  root; the SDK's `projects/` directory is linked there). When that variable is
  unset, the jsonl stays in `$CLAUDE_CONFIG_DIR/projects`.

- **The durable transcript is host-side rows, shipped by the runner.** There is
  no host-side replayed message array and no `runner:read-transcript` host hook.
  The runner ships the new jsonl lines to the host at each turn end
  (`session.append-transcript`, integrity-checked), and fetches the rebuilt bytes
  back on resume (`session.get-transcript`). Transcript parsing **whitelists**
  turn-bearing entry types (`user`/`assistant`/`tool`) because the SDK adds
  bookkeeping kinds (`queue-operation`, `last-prompt`, `attachment`) over time.

- **Shipping happens at turn-end, not mid-turn.** A turn killed before its first
  ship never persists a transcript, which is why the `runner_session_id` binding
  moved from `system/init` to the **first host-accepted turn-end ship** (F2a).
  Binding at init pointed at a transcript that didn't exist yet; a retry then
  resumed a session id with no parseable transcript and the SDK hard-crashed
  ("No conversation found with session ID"). Now `runner_session_id` is set iff a
  resumable transcript is durable, so a retry cleanly starts fresh.

- **One writer per concept (I4).** `active_session_id` / `active_req_id` (routing)
  live on the conversation row via `conversations:bind-session`. The
  `runner_session_id` (SDK resume pointer) is written once via
  `conversations:store-runner-session`. The transcript content lives only in the
  host's transcript rows. Audit records live under the `chat:<reqId>` storage
  namespace owned by `@ax/audit-log`. No two plugins store the same fact.

- **Attachments are referenced by ID.** An upload is stored once and the user
  message carries one ID-based attachment block, the same shape artifact chips
  use. Chips render from the stored block; download is by ID, with an ownership
  and hash check. The runner gets a per-turn scratch copy under
  `<scratch>/uploads/` so the model can read it, but that copy is a convenience,
  never the record. The old path-mention reconstruction
  (`formatAttachmentMention`/`parseAttachmentMention`) is gone; legacy turns
  that only have the text form still render as text, and a client cannot send an
  attachment block of its own (the host builds them).

---

## Section 6 — Stable vs. transitional hooks

The 04-22 doc listed an aspirational hook surface. Here's the current reality,
classed by how settled each surface is.

### Stable — relied on by IPC and/or a tenant/security boundary

These carry `returns` zod schemas (ARCH-6/12) and have at least one real producer
and consumer. Treat their *shape* as a contract; changing it is a boundary review.

- **`models:get-policy`** (`@ax/model-policy`) — which models may be chosen and which is the Default, `{} → { allowed, default, source: 'admin' | 'builtin', version }`. Soft-consumed by `@ax/agents` for write validation, the picker and the lazy swap in `agents:resolve`; absent, agents use their built-in list. **`models:list-available:<provider>`** (`@ax/llm-anthropic`, `@ax/llm-openrouter`) — the live admin catalog, `{} → { status: 'live' | 'no-key' | 'error', models: { ref, label }[] }`, called by `@ax/model-policy`.
- **Orchestration:** `agent:invoke`, `agent:interrupt`, `agent:is-listening`
  (`@ax/chat-orchestrator`). The last is `{ sessionId } → { listening }`: whether
  what is put in that session's inbox now will be read. A session's row says it is
  alive until somebody ends it, and nobody does for one that a host restart lost.
  `@ax/decisions` asks before it leaves an approved call to the agent; with nobody
  listening the host makes the call, or it waits for the agent's next run. An
  optional call for `@ax/decisions`. Host-side only, not an IPC action.
- **Agent files:** there are no `workspace:*` hooks any more (TASK-995 deleted
  `read`, `list`, `apply`, `diff`, `pre-apply`, `applied`, `deleted`, `usage` and
  the bundle fast-path pair, plus `@ax/workspace-bundle-protocol`). The mount
  plugins (`@ax/workspace-filestore`, `@ax/workspace-localdir`) register only
  `sandbox:resolve-mounts`. `blob:put` is the one remaining facade (veto
  `blob:pre-put`, backend `blob:put-internal`, notify `blob:stored`; see "Storage
  limit" below).
- **Session:** `session:create`, `session:resolve-token`, `session:claim-work`,
  `session:queue-work`, `session:get-config`, `session:is-alive`,
  `session:terminate`. Two backends register these (`@ax/session-inmemory`,
  `@ax/session-postgres`), each carrying its own structurally-identical schema
  copy (I2 — no cross-plugin import; the drift is the documented boundary cost).
- **Agents / tenancy:** `agents:resolve` (the ACL gate every conversation hook
  chains through). It admits a personal agent's owners and its audience, its answer carries `shared` and `isOwner`, and settings writes on a personal agent need an owner.
  People search is `GET /admin/people` in @ax/auth-better (names only), and the workspace roster carries each agent's `access` and `sharedBy`.
- **Conversations:** `conversations:get-metadata`,
  `conversations:store-runner-session` (and the `conversations:bind-session` /
  `:get` / `:list` family).
- **Artifacts (`@ax/attachments`, the one owner of artifact metadata).** An
  artifact is a file the agent published from `/files` for a person: it belongs
  to the agent (not the chat), keeps its last 20 versions (the current one is
  never pruned), and its bytes are copied into the blob store at publish.
  Design: `docs/superpowers/specs/2026-11-05-agent-artifacts-design.md`.
  - `artifacts:publish` — the runner's IPC `artifact.publish` (wire `path` →
    hook `sourcePath`, relative to the files root; size and media type are
    host-derived). Returns `ax://artifact/<id>`, never a share code.
  - `artifacts:list` / `:get` / `:read` / `:rename` / `:restore` / `:delete` /
    `:set-link` / `:resolve-share-code` / `:mint-view-token` — HTTP only,
    called by channel-web's owner routes (`/api/workspace/.../artifacts`) and
    the login-gated share routes (`/api/shared/:code`, 30 lookups/min per
    person). Every one runs a single access rule (agent membership via
    `agents:resolve`, or holding the current share code), and every refusal is
    the same not-found, so a wrong code and someone else's artifact look alike.
  - `system-prompt:augment:optional:artifacts` — the agent's own artifact list,
    framed as data.
  - **Download all** (`GET /api/workspace/agents/:id/artifacts/download-all`)
    zips each artifact's current version. It is rationed because the host
    builds the zip in memory: at most 500 entries and 100 MiB (413 above), one
    bundle in flight per person and two per host (429 otherwise), built into one
    buffer preallocated from the size check's count. That check counts an HTML page
    at twice its stored size plus 32 KiB (`HTML_COPY_SIZE_FACTOR`,
    `HTML_COPY_PAGE_BYTES`), since the zip holds its bigger guard-page copy:
    every copy carries ~15.7 KB of shell (frame guard, prefix, outer page), so
    a 1.1 KB page grows 15×, a 10.5 KB one 2.71×, a 1 MiB one 1.24×. A page
    over 4 MiB counts 0 (`HTML_COPY_MAX_PAGE_BYTES`, mirroring
    `MAX_HTML_TRANSFORM_BYTES`): it is never copied, so it is left out without
    being read (the read hook would load the whole blob first). The
    client asks `?probe=1` first (the same checks, no zip built, no slot held:
    204 or the 429/413 JSON), then hands the URL to a plain `<a download>` so
    the browser streams it. The real bytes are capped too: a copy that grows
    past its count (text that is all `"` reaches ~6×) or an entry re-published
    bigger since the list fails the zip mid-way with a torn 413 and a
    codes-only `artifacts_bundle_too_large` warn; no race is needed.
  - **Chat cards are read back from the store, never trusted from tool text.**
    channel-web derives a thread's artifact cards from its `artifact_publish`
    results, but that text is runner-produced (untrusted). So every claimed id is
    checked with `artifacts:get` as the viewer, one call per distinct id, and
    must belong to the thread's agent. Title, kind, extension and version come
    from the stored artifact (the card shows the current version). Unknown,
    foreign or refused ids are dropped (no card, no chip). A hook outage shows
    no cards at all, with a code-only log line, rather than falling back to the
    tool text.
  - **Chat visuals are not artifacts.** `show_visual` publishes its chart with
    `visual: true` on `artifact.publish` (only the runner's executor sets it;
    the `artifact_publish` tool input has no such field). A visual head is left
    out of `artifacts:list` (panel, Download all, chat cards) and the prompt
    list, and every owner, share and view-token hook answers it with the
    uniform not-found. The chart card loads it through `attachments:download`
    (`/api/files?…&as=source`), which reads the store directly and sends the
    stored bytes as text. That URL saves as an inert `.txt`, never as a page. A publish without the
    marker clears it; a visual publish never hides a visible artifact.
    Legacy rows stored by show_visual before the marker (path exactly
    `visuals/<64 hex>.html`) migrate hidden; no other legacy row does.
  - Two **host-only** lookups, called only by `@ax/attachments` and never an IPC
    action or an HTTP route (pinned in `presets/k8s` preset.test.ts):
    `conversations:agent-ids` (maps legacy conversation-scoped artifacts to their
    agent at init) and `agents:get-display-name` (the agent's name on the share
    page; absent, it says "an agent").
- **Deleting an agent (TASK-718).** `agents:deleted { agentId, ownerId, ownerType }`
  is a subscriber hook `@ax/agents` fires once the agent row is gone; each
  subscriber gets 150 s before the next one runs, so a wedged one cannot hold the
  rest hostage. There is no foreign key from any table to `agents_v1_agents` (a
  plugin owns its own rows), so **every plugin that keeps rows keyed on an agent
  subscribes and deletes its own**: conversations (+ events + transcripts, hard
  delete, no retention), sessions (terminated first, which revokes the runner's
  token), skills (what is keyed on the agent: offers that wait and what the old way
  left; the skills themselves are people's and stay), connectors, host grants,
  decisions, MCP handshakes, remembered
  facts, routines, artifacts (`@ax/attachments` deletes the agent's artifacts
  and all their versions), the durable-files directory (a reclaim pod that runs
  as root with `DAC_OVERRIDE` + `FOWNER` only) and the orchestrator's warm
  sandboxes.
  `@ax/disk-quota` drops its `agent-files:<agentId>` ledger row on the same hook.
  (Until TASK-995 the agent's git repository was removed here too, and fired
  `workspace:deleted`; both are gone.)
  Rows keyed only on a conversation id are cleaned by a second hook,
  `conversations:purged { conversationIds }`, which `@ax/conversations` fires
  after its purge commits (at most 500 ids per fire; today `@ax/attachments`
  subscribes). It deletes that chat's uploads, but artifacts outlive their chat,
  so for artifact versions it only clears the chat id.
  `scripts/__tests__/agent-keyed-tables-are-cleaned.test.js` fails
  the PR that adds an agent-scoped table with no cleanup. **Not covered by these
  hooks** (the store is shared, or no delete hook exists): blob bytes behind
  attachments, artifacts and skills (only `@ax/blob-gc` in enforce mode frees
  them, see "What frees storage" below), `routines_v1_fires` history (kept on
  purpose), and key-value leftovers.
- **Credentials:** `credentials:get`, `credentials:resolve:<kind>`,
  `credentials:list`, `credentials:list-kinds`, plus the `credentials:store-blob:*`
  storage seam.
- **Sandbox:** `sandbox:open-session` — special-cased: its result carries a live
  `handle` (functions + a Promise), so its schema is `.passthrough()` validating
  only the opaque `runnerEndpoint`. A strict schema would strip the handle.
- **Tool catalog:** `tool:register`, `tool:list`, and the dynamic
  `tool:execute:<name>` family.
- **Usage limits (TASK-692, `@ax/usage-limits`):**
  - `chat:start` veto reasons `usage-limit-daily` | `usage-limit-rate` |
    `usage-suspended` | `usage-check-unavailable` are owned by `@ax/usage-limits`
    and surface as outcome reason `chat:start:<code>` (channel-web maps them to
    sentences). The gate fails closed.
  - `chat:resume` (veto-capable subscriber): fired by `@ax/decisions` as the
    decision's **owner** before it wakes a parked agent with a `decision-resolved`
    entry, because that wake-up starts a turn without passing `agent:invoke`
    (so `chat:start` never sees it). Payload `{ decisionId, outcome, streamed }`,
    where `streamed` says whether a caller follows the continuation (TASK-1263);
    `@ax/usage-limits` judges it exactly like a `chat:start`. A refusal makes
    `deliverResolution` return `{ delivered: false, reason: 'refused' }`: the agent
    is not woken, and the deferred-delivery sweep treats it like any delivery
    nobody received, so the host replay still makes the call the person approved
    (the gate stops model turns, not a human-approved call).
    `@ax/chat-orchestrator` also subscribes, observe-only, after every gate
    (TASK-1257, TASK-1263): it records each streamed resume's `(reqId,
    conversationId, agentId)` from the ctx, so a services restart can end only
    continuations the host itself woke in that conversation. It ends folded ones
    when the restarted turn fails, or when the restart is called off after its
    segment ended. It ends unfolded ones queued on the old sandbox during that
    turn once the swap has cut that sandbox's runner off (its terminate
    succeeded, or its kill was sent). The ctx
    must therefore stay host-built.
  - `llm:usage` (subscriber): fired by `@ax/llm-anthropic` / `@ax/llm-openrouter`
    after a successful host-side call; payload `{ model, usage }`. Fire-and-forget.
  - `event.turn-end`'s optional `usage` (`{ model, inputTokens, outputTokens,
    cacheReadTokens, cacheWriteTokens }`) is runner-reported, so **untrusted**;
    it rides `chat:turn-end` and is metered there (absent → flat assumed cost).
  - Model calls that code in the sandbox makes on its own (TASK-715): the
    operator's provider key is unlocked only at the credential proxy, so the proxy
    meters it. `proxy:open-session` marks the provider credential `metered`
    (`{ requests: [...] }`, from `PROVIDER_ENDPOINTS[p].inferenceRequests`); a
    tunnel to that host splices the key only into those requests, asks a per-user
    gate before each, and reads usage out of each response. `usage:provider-status`
    `{}` and `usage:provider-record` `{ model?, usage | null, requestBytes | null, partial? }`
    (service hooks, act for `ctx.userId`) return `{ blocked: false }` or
    `{ blocked: true, reason }`; blocked means suspended or past 2x the daily
    limit. Spend is the larger of runner-reported and proxy-measured, plus helper
    calls. Design and the residual gaps: `2026-09-29-provider-call-metering.md`.
- **Storage limit (TASK-690, `@ax/disk-quota`):** one per-owner budget that
  spans blobs (uploads and published files) and each agent's `/files` (TASK-993).
  Design note: `2026-09-29-workspace-disk-quota.md` (history; its git-workspace
  half is gone, TASK-995); the `/files` half is design §12 of
  `2026-10-29-agent-files-simplification-design.md`.
  - **There is no save-refused path any more (TASK-995).** The runner no longer
    commits anything, so no write is vetoed at save time and no
    `event.turn-end` / `event.chat-end` `saveRefused` field exists. The
    `conversations:drain-save-refusals` hook, its IPC action and the `workspace_ref`
    and `save_refused_drained_seq` columns were dropped. Only the stored
    `'save-refused'` display-event kind is still tolerated so old conversations
    replay; nothing writes it.
  - **Over the limit, chat still works (TASK-993).** The `chat:start`
    `storage-full` veto is gone, so a person whose storage is full can still ask
    their agent to tidy up. `blob:pre-put` still refuses their uploads and
    published files, and the Storage tab warns. channel-web keeps the
    `chat:start:storage-full` label only so a refusal persisted before TASK-993
    replays as itself.
  - **Agent files are metered, not write-enforced (TASK-993).** The host-internal
    service hook **`sandbox:user-files-usage { agentId } → { bytes }`** (not an
    IPC action; types in `@ax/sandbox-mount-protocol`) is registered by
    `@ax/sandbox-k8s` and `@ax/sandbox-subprocess`. Both answer with
    `@ax/user-files-read`'s `measureConfinedUserFiles`: allocated bytes, every
    folder opened through its held parent descriptor with `O_NOFOLLOW`, bounded
    by entries/depth/time (a bounded reading is a logged lower bound). k8s
    measures only through the read-only host mount
    (`sandbox.filestore.hostReadPath`) and otherwise throws
    `user-files-usage-unavailable` rather than start a pod. `@ax/disk-quota`
    calls it (an `optionalCall`) after each assistant `chat:turn-end` and on its
    sweep, coalesced per agent and at most two at once, and writes an
    `agent-files:<agentId>` row (kind `agent-files`) charged to the owner
    `agents:resolve` names, folded into the "Agent files" total.
    `agents:deleted` drops that row. Filestore has no per-folder limit and the
    sandbox writes NFS directly, so an agent can overshoot between measurements;
    the Filestore capacity alert in `deploy/GKE.md` is the backstop.
  - **Agent file downloads stream (TASK-1014).** The host-internal service hook
    **`sandbox:read-user-file-range { owner, relPath, offset, length } → { size, version, bytes }`**
    (not an IPC action; types in `@ax/sandbox-mount-protocol`) is registered by
    `@ax/sandbox-k8s` and `@ax/sandbox-subprocess`, both answering with
    `@ax/user-files-read`'s confined ranged read: each call re-walks the path
    with `O_NOFOLLOW` per component and holds nothing between calls. `version`
    is opaque, compare-only. k8s reads only through the read-only host mount
    (`sandbox.filestore.hostReadPath`), never a pod per range. channel-web's
    `sendUserFileDownload` loops over 1 MiB ranges, checks `version` on every
    range plus one final validation call, and pipes them into `@ax/http-server`'s
    `res.bodyStream()` (exact Content-Length, backpressure, abort-by-destroy so
    a truncated body never looks complete, final chunk held until validated,
    a 60 s idle window for a client that stops reading, and `http:response-sent`
    reports a cut-off body `incomplete`). Ceiling 1 GiB (413 above); a change
    found before the head is a 409 `file-changed`. `Cache-Control: private, no-store`. Previews
    (`sandbox:read-user-files`) keep their 1 MiB cap. The browser saves it
    natively (TASK-1022): the client asks `?probe=1` first (the same pre-head
    checks, a JSON 200 instead of the body), then clicks a same-origin
    `<a download>`. A real download's refusal goes out torn (its status, then
    a cut body), which macOS Safari (direct and through port-forward) and
    Playwright Chromium and Firefox (direct) all fail rather than save as the
    file (TASK-1025). iOS Safari was not walked, and the GCLB hop in front of
    production is reasoned, not measured.
    A file saved under a web-page name (`html`, `htm`, `shtml`, `shtm`,
    `ehtml`) is the exception (TASK-1300). It is read whole (4 MiB, a 413 above;
    a change before the head is a 409) and sent as its guard-page copy, made by
    the host-internal hook `attachments:download-copy`. Its probe makes the
    copy too. A page the guard refuses is a 422, and one it cannot copy right
    now is a 503. The stored bytes are never sent in their place.
  - **`blob:put` is a facade** (`registerBlobPutFacade` in `@ax/core`): veto `blob:pre-put { size }` → the backend's
    `blob:put-internal` → notify `blob:stored { sha256, size }`. Both backends
    (`@ax/blob-store-fs`, `-s3`) register the `-internal` hook. A refusal is
    `PluginError` `rejected` carrying the sentence: the IPC `blob.put` handler
    answers 409, the skills routes and the chat send answer 413 `storage-full`,
    and an agent whose offered skill brings files that don't fit gets a refusal in
    words. `@ax/skills` passes the owning person to the write
    (`writeTree(files, ownerUserId?)`); a `system` ctx is not attributed.
  - The gate fails closed and is not a reservation (concurrent writes can each
    pass; overshoot is bounded by concurrent writes x the per-write cap). The
    limit is the admin-editable `settings:disk-quota`.
  - **What frees storage (TASK-993).** The agent cleaning up its own `/files`,
    which is re-measured at the next turn end or sweep; and deleting a whole
    agent, where `agents:deleted` drops its `agent-files:<agentId>` row. (Boot
    also deletes any leftover `workspace` ledger rows from the git era.) Blob
    bytes are a different story. `blob:delete` has one caller, the branding
    logo, which is unmetered. Artifacts can be deleted (the owner's Delete,
    `artifacts:delete`, or deleting the agent) and are pruned to their last 20
    versions, but that only drops the rows. The bytes are freed only when
    `@ax/blob-gc` runs in **enforce** mode (an admin setting; the default is
    report-only): a sweep asks every holder over `blob:collect-refs`, retires
    what nobody references past the grace window, and purges it past retention
    (pinned by `presets/k8s` blob-gc-enforce-acceptance.test.ts). Uploads still
    cannot be deleted by a person. So the refusal sentences tell a person to ask
    their agent to clean up files it no longer needs, or to ask an admin for more
    room. There is no delete button in the Files tab (a host write path into an
    agent-writable tree), and the copy never suggests deleting an agent.
  - **A refusal for a full disk carries a code.** The veto is `Rejection.code:
    'storage-full'`, which the `@ax/core` blob facade forwards as
    `PluginError.reasonCode` (`code` stays `'rejected'`). The Rules,
    agent-identity and routines routes that used to key on it no longer write
    through the storage limit (TASK-989). The chat send (an attachment) and
    the skills routes still answer 413 with a `storage-full` code (each in its
    own body shape), keyed on `code === 'rejected'` rather than on
    `reasonCode`. `@ax/ipc-core`'s `blob.put` keys on `reasonCode` to
    give the AGENT its own fixed sentence (TASK-993): don't delete or move files
    on your own; tell the person they can ask you to clean up specific files, or
    ask an admin. The fail-closed "could not check your storage" refusal has no
    code.

### Stable — covered by ARCH-13's long-tail rollout

`returns` schemas now also cover skills (10), routines (7), teams (5), the storage
backends, `llm:call:anthropic` + `models:list-supported`, mcp `tool:register` /
`tool:list`, `http:register-route`, `memory:index:search` (both backends; deleted with Strata in TASK-608),
`bootstrap:status`/`reset`, attachments (3), and `eventbus:subscribe` (both
backends) — ~34 hooks. Live-handle hooks (`http:register-route`,
`eventbus:subscribe`) use a bare `z.object({}).passthrough()` so the capability
object rides through by reference (modeling it with `z.function()` breaks identity).
`void`-returning hooks (`eventbus:emit`, `storage:set`, `db:transact`, …) are
intentionally unschema'd — there's nothing to validate.

### Transitional / single-replica-bound

- **Streaming hooks** (`chat:stream-chunk`, the SSE chunk-buffer behind
  `/api/chat/stream`) are **in-process and single-replica**. The Helm chart
  *fails `helm template` for `replicas > 1`* (ARCH-1) so nobody can ship a
  multi-replica host while this is in-process. Lifting that needs ARCH-9.
- **`eventbus:emit` / `:subscribe`** exist with both an in-process and a Postgres
  LISTEN/NOTIFY backend, but the NOTIFY backend caps payloads at 8000 bytes —
  hostile to streaming text. It is **not** the chat-stream transport. Today the
  eventbus's only production use is cross-replica re-broadcast of small events
  (e.g. `session:terminate`, live title refresh).
- **Artifact view tokens** are signed with a key `@ax/attachments` makes at
  boot and holds only in memory (300 s tokens, one artifact version each). A
  host restart retires every token in flight (the viewer just mints another),
  and a second replica could not verify the first one's tokens. The chart's
  `replicas: 1` pin already covers this; lifting it needs a shared key.
  Tokens are checked against the store on every request, not against the
  person: a link-minted token dies when its link is turned off, rotated or the
  artifact is restored, but an owner-minted token survives the minter losing
  access to the agent for the rest of its 300 s life (accepted: minutes-scoped).
- **Agent files** no longer pin the host to one replica: `/files` is a
  filestore (NFS) export that every host and runner pod can mount. (The old
  RWO-PVC git workspace backend, which did, is gone.)

---

## Section 7 — Deployment profiles (as-built)

The 04-22 doc's "deployment shapes fall out of plugin selection" held. Two
profiles exist (three, counting the memory preset below):

- **Local / CLI** — `@ax/cli` assembles: `storage-sqlite`, `session-inmemory`,
  `sandbox-subprocess`, `ipc-server` (unix socket), `workspace-localdir`,
  `chat-orchestrator`, the credential proxy, mcp-client, `llm-anthropic`,
  web-tools, and the sqlite facts engine (no memory product layer yet).
  Single laptop; drives the canary.
- **k8s** — `presets/k8s` assembles the production BASE set (no longer
  bootable on its own; `presets/memory` composes it): the Postgres trio
  (`database-postgres` + `storage-postgres` + `eventbus-postgres` +
  `session-postgres`), `workspace-filestore` (the NFS-backed `/files` home),
  `sandbox-k8s`, `ipc-http` (TCP), `chat-orchestrator`
  (keepAlive), `http-server` (public listener), `auth-better`, `teams`,
  `onboarding`, `agents`, `skills`, `conversations`, `attachments`,
  `channel-web`, `conversation-titles`, and (env-gated on
  `ANTHROPIC_API_KEY`) web-tools.

- **memory** (the default since TASK-576, and the only bootable preset since
  TASK-608 deleted Strata) — `presets/memory` is the k8s base set minus the
  postgres facts engine, plus `@ax/memory-facts-sqlite` + `@ax/embeddings` +
  `@ax/memory` (facts memory, Rules, exports). `host.preset=k8s` /
  `AX_PRESET=k8s` now fail loudly (render error / exit 2) with a pointer to
  the runbook. The
  NFS export volume (the runner's read-only `/memory` view) is optional and is
  the only file view of facts; without it there is none, and recall still works. Switching an existing
  deployment is an operator runbook (deploy/README.md), not code.

`@ax/cli` and `presets/**` are the only packages allowed to import sibling
plugins directly (eslint `no-restricted-imports` allowlist); everything else talks
through the bus. ARCH-8 added a CI-grade prod-bootstrap lane that boots the real
production plugin set against a Postgres testcontainer, swapping only the k8s
sandbox seam for a fake — proving the production assembly is well-formed without a
real cluster.

The three listeners in the host pod are distinct: `@ax/ipc-http` (runner ↔ host
back-channel, Service :80), `@ax/http-server` (public — `/chat`, `/health`,
`/admin/*`, `/auth/*`, `/api/chat/*`, Service :9090), and `@ax/attachments`'s
content origin (`content-http`, Service :9091). State-changing public routes
are CSRF-gated by an `@ax/http-server` subscriber.

The content origin serves agent-made artifacts (`/v/<token>` to view, `/d/<token>`
to download) on a **different registrable domain** from the app (kind:
`127.0.0.1:9091` vs `localhost:9090`; GKE: its own Ingress host,
`contentOrigin.publicOrigin`, which the chart refuses to render without). It
reads no cookies and takes only a short-lived signed token. It never sniffs: a
view gets the stored media type and a download `application/octet-stream`, with
`nosniff` / `private, no-store` / `no-referrer` on every response. It
gives HTML a fixed CSP (no CSP-governed network, no forms, `frame-ancestors` =
the app origins and `'self'`, `sandbox allow-scripts allow-downloads`). CSP does not cover
WebRTC or `<link>` resource hints (dns-prefetch, preconnect and prerender reach
the network outside it: a lookup, a connection, in Chromium a whole GET), so HTML
also goes through `@ax/frame-guard`'s `prepareArtifactHtml` (child frames and
hint links cut, a guard script that locks WebRTC injected first; chat visuals
share the same runtime), and the page is sent `X-DNS-Prefetch-Control: off`
(Firefox was seen to honour it; Chromium does not). An HTML download is not the
stored page but its guard-page copy (TASK-1287). Since TASK-1300 this holds for
every HTML file a person downloads from the app (the Files tab, file chips and
`/api/files`). The saved name decides, and the copy comes from
`attachments:download-copy` on the same page memory. SVG and XML files are
TASK-1298's. That copy is one file. Its outer
document carries `DOWNLOAD_PAGE_CSP` in a meta tag and has no script. It holds the
page, put through the same transform with a no-quirks doctype, the same CSP, the
prefetch meta and one small fixed script in its own head, in a `srcdoc` frame with
the app's sandbox. The script makes in-page links (`#s2`) scroll in place: a srcdoc
resolves them against the file's URL, so they would otherwise go nowhere. Download
all zips the same copy (`artifacts:read` with `purpose: 'download'`). A page that
can't be copied is a `204` (nothing saved, the tab stays) and is left out of a zip,
unless it was only turned away for the moment (the host busy making copies), which
fails the zip at once with a `503` (sent torn, like every refusal the zip's read loop
answers: a busy page, the real bytes past the cap, a read hook's failure; a throw
that is not a hook's, from the zip writer, still leaves as http-server's whole
`500 {"error":"internal"}`), so a zip that does arrive has every file. That busy
limit is host-wide (5 s of copying in any 10 s) and the page memory a retry would
lean on holds 16 pages for the whole host, so for an agent with ~30 or more heavy
pages that no preview has copied lately, asking again may fail every time, and each
try pushes other people's previews out of that memory. The follow-up is a paced,
low-priority lane for bundle copies in the prepare pool and/or a bundle-scoped
memory. Either way nothing says why at click time (the preview may well have shown
the page), and a zip doesn't say what it left out: only the log has the reason, as a
code. Telling the person is follow-up F4 in the TASK-1287 plan.
The page memory is the plugin's, so Download all works without a content origin.
The transform runs a third-party parser over
bytes an agent chose, so it runs neither on the thread that serves requests nor in
the process that has it: every page goes to a worker PROCESS (`createHtmlPreparer`
forks the built `prepare-worker.js` of `@ax/frame-guard`: one page at a time, an
empty environment, no standard streams, only the page over its channel, a heap limit
V8 enforces on it with the young generation pinned so that the limit is the same on
every machine, the lower priority the worker asks for set on every one of its
threads (on Linux a priority belongs to a thread, and V8's helpers are made before
the worker can ask), a wall-clock deadline, a short line of waiting pages, and a busy
rule). The heap is sized from the
container's memory limit (30% of it, less the young generation and 64 MB of the
worker's other memory, at most 384 MB: 195 MB in a 1 GiB container, the full 384 from
about 1.6 GiB, read again for each worker), because the worker is a process of the
host's container and a V8 abort ends it alone but the container's limit does not:
under `memory.oom.group` (Kubernetes sets it on cgroup v2 by default) the kernel ends every
process in the container, the host too, and `oom_score_adj` only chooses who is first
(measured: 600 MiB, the host holding 300 MB, a heavy page: exit 137, whatever the
worker's heap). The worker is sized so that its heap, its young generation and the
64 MB measured for its other memory fit in its share. That is a measurement and not a
bound: memory outside the heap (an encoded answer, its copy in the channel) is not
limited by it, and a host that is itself past the other 70% is not saved by it. A page that needs more
memory than the worker has is aborted by V8, one that holds its CPU is killed at the
deadline, one that crashes it is gone, and the pool answers each with a refusal
(`worker_oom`, `worker_timeout`, `worker_crashed`) and starts another worker for the
next page: for a worker that FAILS, the host sees a refused page and nothing more.
(It was a thread, and a thread is not a boundary: when a page needed far more heap
than the thread's limit, V8 aborted the whole host, at the 384 MB default for a page 4
MiB long that the transform wrote out at three times its length. Even with the
transform's own bounds, 4 MiB of text inside a `<table>`, which parse5 holds a token
at a time, needs 352 to 368 MB of the 384, so what happens at the limit has to be
safe, not unlikely.) The worker says what heap limit it really has when it starts,
and one that is not the limit asked for is not used. A worker that cannot be made, or
ends, starts wrongly or never says it is ready before the page's deadline (so the page was
never sent to it: `worker_failed`, not the page's `worker_timeout`), is a failure no page can cause: five in a
row and pages are turned away as `busy` for 30 seconds, then one is tried (a crash
with a page in hand is that page's refusal and does not count, or a few pages that
crash the parser would turn every tenant away). It asks the kernel to end it first
when it must end one, to give the CPU to the host first, and to leave its memory out of
a core dump (it ends by aborting at its heap limit, and where core dumps are on, as they
usually are in a container, that wrote 300 to 650 MB for every page refused: seconds of
disk, which the CI runner lost to the pool's deadline, and other people's pages in it;
with the filter at 0 the core is 0.1 MB); and it is ended when the
host lets go of the channel and when it has had nothing to do for 20 seconds (one that
has prepared a heavy page holds 250 to 380 MB until it ends). The host checks each
answer (its shape, at most 8 MiB, the guard in it), which stops a worker that is
wrong. It is not a sandbox, and it holds against a worker that fails, not one that has
been taken over (a flaw in the JavaScript engine that a page reaches, say): that one
is the same user in the same pod, and can signal the host, read the host's
environment from `/proc`, and write to the channel bytes that Node's reader throws
on, which ends the host (measured, for `advanced` and for `json` serialization
alike). What would close it is the worker's own user or pod, a syscall filter, or a
channel the host reads itself with a bound; none is built. The transform bounds its
own work as well (parse depth, node, attribute and call counts, the length of a tag
name, the characters the serializer would have to escape, a result of at most four
times the page and never over 8 MiB, in characters and in bytes, and a CPU-time
budget: 500 ms by default, 1.5 s only inside the worker). A page it refuses, or one
over 4 MiB, is a 422 with one of three fixed lines ("too large to preview or
download here"; "can't show this page right now, try again" for a page that was
turned away unseen, busy or the worker failed; or "can't show this page safely"; the
reason goes to the log as a code, at warn), not the 404 a bad token gets. A fault of
the worker (it crashed, it could not start, it said something wrong) is logged with its
code at error, except a heap abort, which is the design at work and a warning like the
refusal that goes with it: any page can cause one, and an error is what an alert
pages on. A refusal that is about the page is remembered by content hash, in a place of its own (4,096 of
them) so that refusals never push a served page out of the sixteen; `worker_timeout`,
a wall-clock deadline that can meet a starved machine, `worker_oom`, which a page at
the edge of the heap limit or a machine short of memory can give a good page, and
`worker_crashed`, which something other than the page can also cause, are remembered
for a minute only. That defense is enumeration-based;
the full fix for that is network-level (TASK-1065). HTML is only ever shown in a
frame. The app shows it in an iframe with
`sandbox="allow-scripts allow-downloads"`, never `allow-same-origin`. Any other
request for it gets a small wrapper page from the content origin instead. That
means no `Sec-Fetch-Dest: iframe` (the browser sets that header and a page cannot
forge it), so a tab opened on the `/v/` URL, or a browser too old to send the
header. The wrapper has no script, `frame-ancestors 'none'` and
`Cross-Origin-Opener-Policy: same-origin`. It holds the page in an iframe with the
same sandbox, under a `frame-src` that allows only that page's own URL (the
page's `frame-ancestors` lists `'self'` so the wrapper may frame it). A document
can always navigate itself, and no header on its own response stops that. But a
framed document's navigation answers to its parent's `frame-src`: the app shell's
in the app, the wrapper's in a tab of its own. Either way the page cannot send
itself, or what it holds, to another site by navigating (TASK-1084). Resource
hints are the gap that is left: a hint written in the markup is cut, but one a
script makes at run time still reaches the network in Chromium and WebKit
(TASK-1085; a follow-up card covers it). One more gap, in plain words: in full
Chromium, a navigation that a `frame-src` refuses still looks up and connects to
the named host, with no request sent. That holds in the app, in a tab and in a
downloaded copy. A follow-up card covers it.

---

## Section 8 — Protocol packages (ARCH-3/5)

Shared payload shapes that would otherwise be duplicated (and drift) across
plugins live in dedicated packages on the cross-plugin-import allowlist. The
decision rule: a *wire* shape → `@ax/ipc-protocol` (zod-validated, untrusted
runner↔host wire); an in-process *hook-bus* type → its own `*-protocol` package;
never the storage-neutral kernel (I1 forbids backend vocabulary in `@ax/core`).

- **`@ax/ipc-protocol`** — the zod-validated untrusted wire shapes (request/
  response framing payloads, the ID-based attachment block).
- **`@ax/sandbox-protocol`** (ARCH-5) — `ProxyConfigSchema`, `InstalledSkillSchema`,
  `McpServerSchema`, `AgentConfigSchema`, `OpenSessionInputSchema`,
  `OpenSessionResultSchema`. Zod schemas, no `@ax/core` dep. Both sandbox backends
  and the orchestrator (type-only) share them; convergence picked the *stricter*
  proxy-config schema (exactly-one-of endpoint/socket).
- **`@ax/sandbox-mount-protocol`** — the mount list and the
  `sandbox:resolve-mounts` / `sandbox:user-files-usage` / `sandbox:read-user-file-range`
  hook types the two sandbox backends and the mount plugins share.

`@ax/workspace-protocol` and `@ax/workspace-bundle-protocol` (the ARCH-3 git-bundle
payload types) were deleted in TASK-995 with the tier they served.

`@ax/agent-claude-sdk-runner`'s hand-rolled, non-zod `validateMcpEntry` is the one
deliberate duplication — it's defense-in-depth on the *sandbox side* of the trust
boundary and intentionally does not import the host contract package. Keeping it
in sync with `McpServerSchema` is ARCH-11 (deferred — see below).

---

## Section 9 — Skills: whose they are, and how a turn gets them

A skill is a set of instructions: a title, a description, steps, and maybe some
files. It belongs to **a person** or to **the company**, never to an agent. Teach
it once and all your agents know it. There is nothing to attach, install or
approve per agent. A skill can name the connectors it works with, but it brings
none: what an agent can reach is decided on the agent.

`@ax/skills` owns them: a person's are in `skills_v1_user_skills`, the company's in
`skills_v1_skills`.

**Which skills a turn has.** Those of the person it runs for, plus the company's.
When an outsider asked (`isOutsiderTurn(ctx)`: someone who has no access to the
agent, for example in a Slack channel), only the company's, and no title says who a
skill is from. The one place that decides is `buildTurnList` (`turn-list.ts`). A turn
with no owner has none.

**How a sandbox gets them.** The runner fetches them while it starts
(`fetched-skills.ts` in `@ax/agent-runner-core`):

1. `/skill.list` → `skills:for-turn` gives ids, titles, descriptions and the ids of
   the connectors a skill works with, as far as this person can see them. An outsider's
   turn gets none of those ids.
2. `/skill.open` → `skills:open` gives the text and files of one. It makes the same
   list again and looks the id up there, so knowing the id of someone else's skill
   opens nothing.
3. Both are written to the runner's skills folder, read-only. If one won't load, a
   note takes its place, and the chat starts anyway.

Above a skill's steps, in that copy only, we put up to two lines of our own
(`told-steps.ts`). One says to open the skill again next time: the old steps are still
in the chat after a skill changes, and agents went on following them. The other names
its connectors and says to ask for a missing one with `request_connector`. When an agent
writes a skill down from its copy, the lines come off before the draft goes to the host. One
that the agent changed is refused, so that nothing it meant to add gets lost.

What an agent opened stays in the chat's transcript, these lines with the steps. So when an
outsider joins a chat, their turn has what was opened there before.

The host fills in the person and "outsider" from the session. The runner can't say
either. Connectors, and the two skills AX ships itself (how to write a skill, how to
set up a connector), arrive with the sandbox instead (`installedSkills` in
`sandbox:open-session`).

A sandbox reads its list once. So before each message the orchestrator compares
the turn's list with the one the open sandbox started with. If they differ, it
starts a new sandbox, unless a reply is still running; then the message after that
gets it.

**How a person gets a new skill.** Their agent offers one and they say yes; no page
creates one from nothing. The agent calls `skill_propose`, the runner sends
`/skill.propose`, and `skills:propose` checks the draft, has it scanned and keeps it
as an *offer*. The person sees a card with all of it, and only their yes saves it:
what the card showed, or their own edit of it. An agent may bring one up by itself at
most once per chat, and none that the person was offered in another chat already, or that
still waits for their answer. Any routine may suggest one too, at most one per run and only on an
agent nobody else can use; the weekly look-back (`@ax/routines`) is there for just that.
On an outsider's turn there are no offers. Admins write the company's skills themselves,
at `/admin/skills`.

**Sharing.** A person can share their skill with everyone. An admin sees all of it and
says yes or no, and a yes publishes a **copy**. The author keeps using their own.
When they change it, everyone else keeps the old version until an admin says yes
again; an admin's own skill doesn't wait. When they stop sharing, the copy goes and
the author keeps theirs. The pages do all this over `/api/skills…`, which
`@ax/skills` serves itself.

`AX_ALLOW_USER_INSTALLED_SKILLS` turns the personal half on. When it is off, people
can't add, edit or share skills, and AX's own two aren't there. Skills people already
have keep working, and they can still delete them and stop sharing.

**What is left of the old way.** Skills used to be attached to agents, and what they
could reach was approved agent by agent. The first start after the upgrade adds the
connectors an agent had only through a skill to the agent itself. A connector on an agent
works for everyone who uses it, so where other people do, only those from the company's
skills are added; the ones from one person's skill are left out, and the log lists them.
The same start turns the drafts agents were using into skills of their people
(`shared-skills-move.ts` in `@ax/agents`, `skills:move-to-shared`). The old tables, and
the columns `skill_attachments` and `default_attached`, are kept for that move; nothing
new goes into them. Old approvals give nothing any more. The agent's page shows them
until someone takes them back. A request to share that still waits in the old queue can
be answered like any other.

---

## What's still transitional or deferred

These are **not done** and shouldn't be described as such. They sit in Backlog.

- **ARCH-9 — distributed chat-stream broker.** ARCH-1 shipped a fail-fast
  single-replica *guard*, not a broker. Multi-replica chat needs a real
  cross-replica stream transport (a Redis stream or pg-logical channel — **not**
  the 8000-byte-capped Postgres NOTIFY eventbus). **Gated** on a multi-replica
  stream transport existing first. Until then, the chart's `replicas > 1` guard stays and chat streaming is
  single-replica.

- **ARCH-10 — compatibility-matrix generator.** The architecture spec lists a
  compatibility matrix as a consumer of manifest `optionalCalls` + degradation
  notes (ARCH-4 shipped the data). No generator exists yet; it'll be earned when a
  real consumer needs it, not built speculatively.

- **ARCH-11 — keep runner `validateMcpEntry` in sync with `McpServerSchema`.**
  The intentional sandbox-side duplication (above) needs a drift detector (shared
  test fixture / golden vectors) or an accepted-duplication cross-reference. Gated
  on ARCH-5 (done); the work itself is still open.

Other deferrals from the founding design that remain deferred: hot-reload of
plugins, config hot-update, an explicit inter-plugin capability model (the trust
boundary is still the IPC line, not between host plugins), inter-plugin
transactions, and dynamic filesystem plugin discovery.

---

## Reading order for a new contributor

1. **This doc** — what the system is today.
2. **`2026-04-22-plugin-architecture-design.md`** Sections 1, 2, 4.5, 5, 6, 9 —
   the *why* behind the kernel/bus/workspace/IPC/DB/packaging decisions.
3. **`.claude/memory/decisions.md`** — the running log of every architectural
   decision since, with rationale and rejected alternatives. When this doc says
   "ARCH-N did X," the decisions log has the detail.
4. The `ax-conventions` skill — the invariants, manifest format, hook bus
   mechanics, and boundary-review checklist in their canonical form.
