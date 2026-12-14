# CLAUDE.md

This file provides guidance to Claude Code when working with code in this repository.

## Repository

- **Name:** ax-next — AX v2, greenfield rewrite
- **Shape:** Monorepo (pnpm + changesets + tsconfig refs). Each package is a plugin; `@ax/core` is the kernel. Scaffolding is Week 1 of build — not yet wired up.
- **Architecture spec:** `docs/plans/2026-04-22-plugin-architecture-design.md` (founding design / the *why*). For current as-built state — host/runner split, `@ax/chat-orchestrator`, IPC boundaries, transcript source-of-truth, stable-vs-transitional hooks — see `docs/plans/2026-05-24-current-architecture.md`.
- **Conventions spec:** `docs/plans/2026-04-23-v2-claude-md-and-skills.md`

## Legacy reference

The v1 AX codebase lives at `~/dev/ai/ax/`. It is a **read-only reference** — consult it for edge cases and port specific helpers (e.g., `safePath`, canary scanner, k8s pod lifecycle bits from the correlation-ID work), but:

- Do NOT mutate it from this repo.
- Do NOT carry over its orchestration shape. The expensive parts of v1 (`server-completions.ts`, the IPC handler dispatcher, the multi-mode sandbox manager) are exactly what v2 removes. Porting them is wasted work.
- Do NOT port v1's `.claude/skills/ax/*` sub-skills. They encode v1 architecture that's being replaced. v2 skills are friction-driven (see Skills, below).

## Build / Test

```bash
pnpm build
pnpm test
pnpm --filter @ax/<plugin> test
```

Note the argument order: `--filter` must come **before** the script name. The root
`test` script is `pnpm -r run test`, so `pnpm test --filter @ax/<plugin>` passes the
filter to the script rather than to pnpm — it is silently ignored and the entire repo
suite runs, including the Docker-dependent `@ax/auth-better` tests.

**`pnpm -r run test` BAILS at the first failing package**, so every package after it
**never runs** — and the local failure you are most likely to hit is `@ax/auth-better`'s
Docker *teardown* hook timing out with **64/64 assertions passing**. The repo-wide gate
is therefore silently *partial*, and a local "the suite is fine" verdict recorded before
`auth-better` may rest on a run that stopped early. Use:

```bash
pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts
```

**Do not stop at `pnpm -r --no-bail run test`.** The root `test` script is
`pnpm -r run test && pnpm test:eslint-rules && pnpm test:scripts`, so the recursive
part is only **one of three** suites — substituting it alone silently skips
`test:eslint-rules` and `test:scripts` entirely. That is the opposite of the problem
you were trying to fix.

Note these two traps point in **opposite** directions and are both quiet: the
`--filter`-order one runs *more* than you asked, the bail one runs *less*.

(Tooling lands in Week 1–2 per architecture doc Section 10.)

### Docker-backed tests

Container-starting tests require an explicit `DOCKER_HOST` shared by the Docker
CLI and Testcontainers. CI uses `unix:///var/run/docker.sock`; local runs must
name their intended socket or TCP endpoint with a port. Docker CLI contexts and
automatic endpoint discovery are not used by the readiness check. Per-home
Testcontainers override files are rejected rather than silently selecting a
different daemon. For TCP TLS, use `DOCKER_TLS_VERIFY=1` and an absolute
`DOCKER_CERT_PATH`; CLI-only `DOCKER_TLS` is unsupported. Keep these settings
stable within a test process. The helper does not edit local Docker settings.
TCP port 2376 requires verified TLS; certificate settings without verification
are rejected. The checked-start wrapper enables the pinned SDK strict-selection
patch, which fails instead of switching to a discovered socket and refuses a
client cached under another configuration or outside strict mode.
Socket path components after their fixed transport prefix must not contain
empty/dot segments, escapes, or query/fragment delimiters. The fixed named-pipe
namespace is preserved. Verified
Docker TLS rejects Node's verification-disable override; the strict SDK transport
also uses an HTTPS Agent with certificate verification explicitly enabled.

## Codex Memory Bootstrap

Project-local memory lives in `.claude/memory/`. For any substantial Codex task,
inspect that directory first and load only the memory needed for the task.

It has two layers, and reading only the first misses every row written since the shard
cutover: the five root files (`context.md`, `decisions.md`, `patterns.md`,
`mistakes.md`, `meta.md`) are frozen **archives** — still read, no longer appended to —
and every new row lands in a **shard**,
`.claude/memory/<kind>/<YYYY-MM-DD>-<TASK-ID>.md`, one small file per task per kind.

Default approach:

- Read the small root archives directly when they are relevant — `context.md`,
  `patterns.md`, `mistakes.md`, `meta.md` — and read each one's shard directory
  alongside it.
- Search `decisions.md` for task-relevant terms before reading large sections; the
  `decisions/` shards are small enough to read whole.
- Treat `/Users/vpulim/.claude/projects/-Users-vpulim-dev-ai-ax-next/memory/MEMORY.md`
  as an index. Follow linked notes selectively instead of loading the whole
  directory.
- Write new rows to a shard, never to an archive, and commit it with the work that
  produced it — these files are tracked in the repo, not gitignored.

  ```bash
  target=$(scripts/memory-write-target.sh --shard decisions TASK-415)
  mkdir -p "$(dirname "$target")"   # --shard only prints the path; it creates nothing
  ```

  Don't call that variable `path`. Under zsh (the Bash tool's shell here), `path` is
  tied to `PATH`, so assigning it wipes the command search path and the next line
  fails with `command not found: dirname`.

**Parallel-agent rule (read this if auto-ship dispatched you).** Write + commit
`.claude/memory/` **only in your own worktree/branch copy — never the shared main
checkout** (`/home/vpulim/dev/ai/ax-next`), and write it as a shard. auto-ship runs
several `yolo-ship` agents at once, and while they all appended to the same five root
files those files were the serialization point: eight append-collisions in one day's
runs, two of them on branches that hit a *second* one while merely waiting in the merge
queue — every one of them just "both sides appended at EOF", and every one costing a
rebase, a force-push and a fresh ~10-minute CI run. Shards remove the collision instead
of resolving it: two branches never write the same bytes, so there is nothing to merge.
(A solo human editing memory on `main` with no agents running is fine — the hazard is
the shared checkout under parallelism.) Unsure where you are? Run
`scripts/memory-write-target.sh` — it prints the right `.claude/memory` dir for your
current tree and warns (with `--check`, exits nonzero) if you're in the shared main
checkout while linked worktrees exist.

`scripts/memory-append-check.sh` enforces this, and CI runs it on every PR:

- **R1** — no line under `.claude/memory/` may be **deleted** (deliberately stronger
  than "my rows survived"; the `claude-memory` skill has the incident that earned it).
- **R2** — a root `.claude/memory/<name>.md` archive may not be touched at all.

A deliberate hygiene pass does need to edit an archive: put a `Memory-Rewrite: <reason>`
trailer on a commit in the range and the guard waives both rules. It has to be a real
trailer, in the trailer block — prose that merely quotes the line does not waive.
**Agents shipping a card do not add it.** Tripping the guard means the rows went to the
wrong place, and the fix is a shard; hygiene is a human call on a branch of its own.

If the task touches architecture, hooks, plugins, security boundaries, CI/PR
workflow, UI conventions, manual acceptance, or prior regressions, bias toward
reading more memory before editing.

## The invariants (read before touching code)

1. **Hook surface is transport-agnostic and storage-agnostic.** No git/sqlite/k8s vocabulary in hook payloads. If a payload field name only makes sense for one backend, it leaks. (See workspace abstraction — architecture doc Section 4.5.)

2. **No cross-plugin imports.** Plugins talk through the hook bus only. Will be enforced by lint (`eslint.config.mjs` `no-restricted-imports`) once scaffolded. The hook bus IS the inter-plugin API.

3. **No half-wired plugins.** A plugin is either fully registered + tested + reachable from the canary acceptance test, or it doesn't merge. No "wire this up later" PRs.

4. **One source of truth per concept.** If two plugins both store state about the same thing (skills, tools, sessions), one of them is wrong. Coordinate through service hooks, not shared rows.

5. **Capabilities are explicit and minimized.** Every plugin, tool, IPC handler, and sandbox boundary grants the smallest set of capabilities it needs — no more. The list to think about: filesystem paths, network reach, process spawn, env access, untrusted-input handling.

   Untrusted content (model output, tool output, user input crossing a trust boundary, third-party plugin code) is treated as untrusted at every hop. The whole point of v2 over openclaw is that we're the secure one — if a hook surface, IPC action, or plugin grants more reach than it strictly requires, that's the bug.

   When touching sandbox boundaries, IPC transport, plugin loading, or any code path that handles untrusted content, invoke the `security-checklist` skill.

6. **One UI design language: shadcn primitives + semantic tokens.** Every user-facing surface (chat, admin, settings, onboarding wizard, error pages) shares the shadcn install in `packages/channel-web` — that's the source of truth. New components compose `@project-ax/ui` components (exports in `packages/ui/src/index.ts`; Card, Alert, menus, tooltips, tabs, tables, fields and forms already come from it — `TextField`, `Select`, `Combobox`, `Checkbox`, `Switch`, `RadioGroup`, `Form`, `FormActions`, the agent-text renderer `Markdown`, `Frame`, `Image`, `Progress`, `Composer`, `FilePicker`, `Thread`, `Message`, `CodeBlock`, `Disclosure`, `Announcer` and `Popover` — and lint rejects the shadcn ones (`Dialog`, `Sheet`, `Popover` and `Collapsible` included — the modules are deleted) and raw `<input>`, `<label>`, `<form>`, `<img>`, `<iframe>`, `<progress>` and `<pre>`) and, only where the package has no replacement yet, the shadcn primitives in `packages/channel-web` (`Button`, …; a confirm is the package's `ConfirmAction`, every other small dialog its `FormDialog`, and a side panel the `aside` of `WorkspacePage` with `presentation: 'sheet'`), with the project's semantic color tokens (`bg-background`, `text-muted-foreground`, `border-border`, …); they don't reinvent styled `<div>`s, hand-roll forms, or use raw color values like `bg-blue-500` or `#000`.

   If a needed primitive isn't installed yet, add it via the shadcn CLI (`pnpm dlx shadcn@latest add <name> -c packages/channel-web`) — don't hand-write a one-off. If a new SPA surface needs UI, host it inside `channel-web` rather than spinning up a separate Vite build with its own design system. The whole point of standardizing on shadcn was that we stop having three different versions of "what does a button look like."

   When building or modifying any UI, invoke the `shadcn` skill — it loads the installed-component list, the rule files, and the monorepo workspace flag (`-c packages/channel-web`).

   **Migration in progress (2026-11):** the design system is moving to `@project-ax/ui` (`packages/ui`; design: `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`). shadcn primitives the package hasn't replaced yet are still fine in channel-web. `pnpm lint` bans arbitrary Tailwind values (`p-[3px]`), the `style` prop, `className` on raw elements, direct `@radix-ui/*` imports, and the raw tags and shadcn imports the package has already replaced; the lists widen as each step ships — see `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`. When no component fits, put the markup in a composite in `packages/channel-web/src/composites/` (`defineComposite`; Tailwind only through the restricted `ax-` preset) and wrap it on the page in `<CustomSection reason="…">`. Existing violations are frozen in `eslint-suppressions.json` and may only go down — CI's `scripts/ui-suppressions-ratchet.mjs` fails a PR that raises a rule's total. After removing violations, run `pnpm lint:ui:prune`, or lint fails with "There are suppressions left that do not occur anymore".

## Boundary review (required for new hooks)

When adding or changing a service-hook signature, or adding a subscriber hook with a non-trivial payload, answer in the PR description:

- **Alternate impl this hook could have:** name one. (If you can't, consider whether this needs to be a hook at all vs. just a function inside one plugin.)
- **Payload field names that might leak:** list any, or "none". (e.g., `sha`, `bucket`, `pod_name`, `socket_path`. If present, justify or rename.)
- **Subscriber risk:** could a subscriber key off a backend-specific field and break when the alternate impl ships?
- **Wire surface (if this is also an IPC action):** use the shared contract in `@ax/ipc-protocol` (`actions.ts`, `events.ts` or a domain module). Validation/dispatch live with the owning handler. Describe any translation between the wire payload and hook payload.

If you can't name an alternate impl, the abstraction may be premature — just write a function. If field names leak, rename now (cheap) before subscribers depend on them (expensive).

Patches that only change a plugin's **internal** implementation (no hook-surface change) don't need boundary review.

## Half-Wired Code Policy

If you write infrastructure (IPC transport, sandbox provider, bridge, etc.) that's not actually called by the running system, either wire it in within the same PR or don't merge it. "We'll wire it later" code becomes a trap — it confuses readers, drifts from the rest of the system, and represents work that looks done but isn't.

## Bug Fix Policy

Whenever you fix a bug that wasn't caught by an existing test, you MUST add a test that would have caught it the first time. No exception. The test goes in before the fix is considered done.

## Task Board Policy

Tracked work lives on the GitHub **"TO DO"** Projects v2 board (org `project-ax`,
project **#1**, linked to this repo's Projects tab) — **not** in a `TODO.md` file.
The board is the single source of truth. **Both humans and Claude Code agents edit
it.** There is no committed task list and no mermaid DAG to keep in sync.

**Lanes (the `Status` field):**

- **Backlog** — gated / not-yet-actionable / wait-until-earned work. The orchestrator never pulls from here. New work the team isn't ready to start lands here. Dep-gated `(walk)`-tagged manual-acceptance walks wait here too; once their deps are met they move to **To Do** and auto-drain via the serialized walk lane (`k8s-acceptance-loop` drives Playwright against the cluster — they aren't `yolo-ship`-able, and they're gated only on cluster reachability, never on a human — see below).
- **To Do** — the actionable inbox. Anyone drops a card here; the `auto-ship` orchestrator drains it.
- **Needs Input** — blocked on a human. A card auto-ship's triage gate found underspecified (it injects fill-in-the-blank fields into the card body), or one a building agent escalated because it hit a decision only a human can make. The orchestrator never pulls from here. Fill in the card and drag it back to **To Do**; triage re-checks it and, if complete, it rejoins the flow.
- **In Progress** — a `yolo-ship` agent is building it.
- **In Review** — its PR is open, queued for the serialized merge.
- **Done** — merged.
- **Parked** — quarantined by the failure breaker (see the `auto-ship` skill).

**Card shape:**

- **Title** is prefixed with a stable `[TASK-ID]` (`ARCH-n`, `CLI-n`, `SYNC-n`, `FAULTA-n`, or a fresh `TASK-n`). Walk cards also carry `(walk)` in the title. A card dropped into **To Do** without a stable ID is fine — auto-ship's triage gate assigns the next `[TASK-n]` (and adds `(walk)` if it detects a manual-acceptance walk) the first time it sees the card.
- **Dependencies** live in the **"Depends on"** text field as space/comma-separated Task IDs. Empty = *not yet analyzed*; `none` = *analyzed, no deps*. Don't conflate the two.

**Readiness is derived, not a lane.** A To Do card is *ready* iff every Task ID in
its "Depends on" points at a **Done** card. Dangling references (the dep card no
longer exists) are pruned during review, not treated as a block.

**Dependency hygiene.** Anyone may add a card or hand-set its deps. When the To Do
lane changes, the orchestrator reviews the whole lane: it analyzes + writes deps for
any card whose "Depends on" is still empty (writing `none` when there are none), and
prunes any referenced Task ID whose card has vanished. Keep the field honest — a
stale dep silently blocks a ready task.

The `auto-ship` skill owns draining the board (monitor To Do → review deps → ship up
to 3 ready cards at a time via `yolo-ship`). See `.claude/skills/auto-ship/`.

## Skills

v2 is friction-driven. A skill gets written only when:

1. 3+ sessions have hit the same friction in the same area, AND
2. The friction is non-obvious from reading the code.

Skills are NOT written for documentation of what the code does, conventions that aren't yet established, or speculation about what might be useful later. Test: a skill should answer "I tried X and it didn't work — what's the trick?"

Day-1 skills:

- `ax-conventions` — the six invariants, plugin manifest format, hook bus mechanics, boundary-review checklist.
- `claude-memory` — per-project working memory in `.claude/memory/` (committed to the repo). Captures project facts, decisions, patterns, mistakes, and self-observations across sessions. See `docs/plans/2026-04-23-claude-memory-skill-design.md`.
- `security-checklist` — three-threat-model walk (sandbox escape, prompt injection, supply chain) producing a structured PR security note. Fires on sandbox / IPC / plugin loading / untrusted content / new-dependency changes. See `docs/plans/2026-04-23-security-checklist-skill-design.md`.

Everything else is deferred until earned.

## Voice & Tone for User-Facing Content

When generating or editing any user-facing content (README, SECURITY.md, docs, error messages, CLI output, comments visible to users), use the following voice:

### Personality

- **Self-deprecating but competent.** We joke about our paranoia, not about security itself. We're the friend who triple-checks the door is locked and laughs about it — but the door IS locked.
- **Warm and approachable.** Assume the reader is smart but not necessarily technical. Never gatekeep. Never make someone feel dumb for not knowing what a CVE is.
- **Honest about complexity.** Security is hard. We say so. We don't pretend things are simple when they aren't, but we do our best to make them understandable.
- **Sarcastic toward bad practices, never toward people.** We roast hardcoded API keys, not the person who committed them. We've all been there.

### Writing guidelines

- Plain language first, jargon second. If you use a technical term, briefly explain it or link to an explanation.
- Short sentences. Short paragraphs. Walls of text are a security vulnerability for attention spans.
- Funny is fine. Funny instead of clear is not.
- When discussing real vulnerabilities, threats, or security configurations, drop the jokes and be direct. Lives and livelihoods depend on this stuff.
- Default to "we" not "you" — we're on the same team as the reader.
- Admit what we don't know. Uncertainty stated clearly is more trustworthy than false confidence.

### Examples

**Good:** "We pin our dependencies because we have trust issues. But also because unpinned dependencies are how supply chain attacks happen, and we'd rather be paranoid than compromised."

**Good:** "This step is optional but recommended. Kind of like locking your car in a safe neighborhood — probably fine if you skip it, but you'll feel better if you don't."

**Bad:** "If you don't understand why this matters, you probably shouldn't be deploying to production."

**Bad:** "Simply configure your TLS mutual authentication with certificate pinning." (nothing about this is "simply")
