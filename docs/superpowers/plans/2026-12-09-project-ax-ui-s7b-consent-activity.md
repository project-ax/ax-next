# `@project-ax/ui` S7b — Consent + activity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the roadmap's S7b package components (`CodeBlock`, `Disclosure`, `Popover`) and move the AX chat composites that S7 left frozen onto package components, or into `src/composites/` where nothing fits. Five sequential PRs:

- **S7b-1:** `CodeBlock` (planned in full below).
- **S7b-2:** `Disclosure`, and the activity steps.
- **S7b-3:** approvals and decisions.
- **S7b-4:** grants, and the conversation footer.
- **S7b-5:** `Popover`, and the shadcn collapsibles left outside chat and editors.

S7b-2 to S7b-5 are scoped here. Each one gets a task-level plan when it is picked up, cut from `origin/main` after the previous PR merges.

**User directive (verbatim). Every reviewer and every walk reads it first, and every PR body quotes it:**

> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

**Architecture:**

- **The package owns how untrusted text reaches the screen.**
  - `CodeBlock` draws tool input, file text, artifact text and bundle diffs as text nodes.
  - It never clips: a bounded block scrolls. Its callers cap what they pass and say so in words.
- **The consent surfaces keep what the person sees, in the same order, before they say yes.** The request block is the WYSIWYG half of TASK-1046's `requestShownInFull`: the host replays a held connector call only when the card would have shown it whole.
- **Radix stays inside the package.**
  - `Disclosure` wraps `@radix-ui/react-collapsible` 1.1.12, and `Popover` wraps `@radix-ui/react-popover` 1.1.15.
  - `packages/ui/package.json` already lists both, so S7b adds no dependency.
- **AX vocabulary stays in channel-web** and reaches the package as data or slots. Examples: `data-consent-region`, the decision copy constants, and `diffLines`.

**Tech Stack:**

- React 19.
- TypeScript, with `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `verbatimModuleSyntax` on.
- Tailwind 3.4, with the restricted `ax-` preset.
- Vitest and Testing Library.
- Storybook, axe, and Playwright screenshots run in Docker.
- ESLint bulk suppressions and the CI ratchet.

**Spec:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (§5.4 "Generic chat and media patterns" and the AX composites paragraph, §5.5, §6.3 rules 4, 6, 8 and 10, §6.4 item 7).

- Roadmap: `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`, the S7b row.
- Follow-ups: `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`, "S7 follow-ups" (lines 180–198) and line 13.
- Decisions: `.claude/memory/decisions/2026-12-09-S7b-1.md`. Later PRs log their own rows under `S7b-2` to `S7b-5`.
- Template: the S7 plan, `docs/superpowers/plans/2026-12-07-project-ax-ui-s7-chat-media.md`.

## Does S7b need S6b? No. (Answered first, as asked)

The roadmap says `S7 + S6b → S7b`. The premise came from the S7-1 decisions shard: "The decision blocks hold editors that S6b's editing model governs." That is stale. What S6b owns is `FormDialog`, rule 4 (dialog ≤ ~6 fields) and rule 6 (the Save model). Only three pieces S7b comes near fall under it:

| S6b-governed piece in S7b's files | What S7b does with it |
|---|---|
| ApprovalCard's "Edit first" dialog (`ApprovalCard.tsx:381-396`: the shadcn `Dialog`, `TextArea "Draft"`, `FormActions "Ask for this version"`) | Leaves it on the shadcn `Dialog`. The `dialog` module isn't banned. S6b moves it onto `FormDialog` |
| `MemoryFixDialog` (from `MemoryCorrection.tsx`), opened by MemoryUsedChip | Leaves it. S6b owns it |
| `BundleReviewDialog`, which hosts `BundleDiffView` | S7b-1 changes `BundleDiffView` only. The dialog is S6b's |

Nothing else needs S6b:

- `DecisionRequestBlock` and `DecisionTaskBlock` are read-only.
- GrantRow's key field is a consent answer, not an object editor.
- The activity steps and the in-thread approval row edit nothing.

**S7b-1 fixes the roadmap** (Task 8): the S7b row's dependency becomes "S7", and the diagram line becomes `S7 → S7b`. The S6b row names the two dialogs it now owns. The S7-1 shard row can't be edited (memory rule R1); the correction lives in this card's shard.

## Five PRs, not stacked

Each PR is cut from `origin/main` only after the previous one has merged. Each lands its package components with their first callers and passes its own before/after walk.

| PR | Ships | Callers moved | Lint | Depends on |
|---|---|---|---|---|
| **S7b-1 CodeBlock** (Tasks 1–8) | `CodeBlock`; `Text role="code"` wraps anywhere; preset `max-h-code`; the cascade guard extended | `DecisionRequestBlock`, `ArtifactPreview` (text), `AgentFiles` (file body), `BundleDiffView` | `no-raw-elements` adds `pre`, with zero frozen entries | S7 (done). Start now |
| **S7b-2 Activity** | `Disclosure`; the "working" shimmer as a package text treatment | AgentConversation's Activity (`StepRow`, `IntentRow`, `GroupRow`, `Detail`), the status row, `StillWorking`, `MemoryUsedChip` (not its dialog) | None (`collapsible` still has editor callers) | S7b-1 |
| **S7b-3 Approvals** | Probably a live-region export and a focus-landing option (its plan decides) | `ApprovalCard` (not "Edit first"), the in-thread approval row (`ThreadApproval`), `DecisionTaskBlock`, `DecisionRequestBlock`'s root, `DecisionRow`'s decision body (rule 8), `ConsentAnnouncement` | Measure | S7b-2; S5b-2a merged (it edits `TodayView` and `consent-focus.test.tsx`) |
| **S7b-4 Grants** | Nothing new expected (it reuses S7b-3's landing and live region) | `GrantRow`, the thread grants region, the composer notes and announcer, `NoteBox`, the read-only Slack note | Measure | S7b-3 |
| **S7b-5 Popover** | `Popover` | bits.tsx `TheirDescription` and `EffectMark`, plus `ConnectorToolPermissions`' copy of `TheirDescription` (merged into one). `Disclosure` takes the shadcn collapsibles in TaskUpdates, TasksPage, the workspace ConnectorsTab, ModelCatalogPane and LearnedInChat (TodayTaskGroup's toggle isn't a disclosure, so it stays: see the S7b-5 plan) | `popover` and `collapsible` join `uiModules` only if S6b has moved its editors by then; otherwise S8 | S7b-4; S5b-2b merged (ConnectorsTab, ConnectorDetails and LearnedInChat are its files) |

Why this order:

- **CodeBlock goes first.** It is additive and touches no file S5b-2a is editing. The approvals PR needs its request block.
- **Activity goes next.** It touches nothing S5b-2a has in flight. S5b-2b, not started yet, may frame `AgentConversation.tsx`.
- **Approvals wait for S5b-2a,** because of `TodayView` and the consent-focus tests.
- **Popover goes last.** Its callers are agent-settings files that S5b-2b restructures.

### Overlaps with S5b and S6b

| Card | Files it shares with S7b | Rule |
|---|---|---|
| **S5b-2a** (in flight: branch `design/project-ax-ui-s5b-2`, worktree `/Users/vpulim/dev/ai/ax-next-ui-s5b-2`) | `TodayView` (hosts `DecisionRow` and `GrantRow`), `TaskUpdates` (S7b-5), `consent-focus.test.tsx` (S7b-3/4), the roadmap, `eslint-suppressions.json` | S7b-1 touches none of its source files. S7b-3 starts after it merges |
| **S5b-2b** (not started) | `AgentFiles` (S7b-1: `FileBodyView` only), `AgentView`, and possibly `AgentConversation`'s frame (S7b-2/4); `ConnectorsTab`, `ConnectorDetails`, `LearnedInChat`, `AgentSettings` (S7b-5) | Whoever lands second rebases and keeps both sides. S7b-5 waits for it |
| **S5b-3** | `SharedArtifactPage` hosts `ArtifactPreview` | S7b-1 doesn't edit the page |
| **S6b** | ApprovalCard's "Edit first" dialog, `MemoryFixDialog`, `BundleReviewDialog`. Editors using shadcn `Collapsible` (`LegacyConnectorEditDialog`, `RemoteMcpConnectorForm` with its local `Disclosure` name, `SkillForm`, `TaskForm`, `RoutineEditor`, `AgentAdvancedLimits`) and `Popover` (`TaskForm`, `TaskFinishDate`) | S7b leaves all of these alone. S6b moves its editors onto the package `Disclosure`/`Popover` if they exist when it runs; otherwise S8 does |

## What exists today, and what replaces it (S7b-1)

| Today (channel-web) | After S7b-1 |
|---|---|
| `DecisionRequestBlock`: raw `code` (tool, `break-all`, 12.5px) and raw `pre` (input, `max-h-64 overflow-auto`, `whitespace-pre-wrap break-all`) inside `InsetBlock` | `Text role="code"` and `CodeBlock text bounded`. The root `div` and its `className` prop stay until S7b-3 moves `DecisionRow` |
| `ArtifactPreview` text branch: `div.flex.flex-col.gap-2.py-2` with a raw `pre` (`whitespace-pre-wrap break-words`, 12px) | `Stack gap="sm"` with `CodeBlock text` |
| `AgentFiles` `FileBodyView`: fragment, a `div.mb-4` around the long-file `Notice`, a raw muted `pre` | `Stack gap="md"` with `CodeBlock text` |
| `BundleDiffView`: per file, a bordered `div` with a header `div`/`span` (path truncated) and a `pre` holding one `div[data-diff-line]` per line (`+ `/`- `/two spaces, primary/destructive tints); "Unchanged." `p`; the truncation note inside the scroll box | Per file: `InsetBlock` > `Stack` > `Inline` (`Text role="code"` path, whole and wrapped; `StatusBadge`) > `CodeBlock lines bounded`, or `Text role="meta"` "Unchanged.". The truncation note moves under the box as `Text role="meta"` |
| Markdown's private fenced-code block (framed, scrolls sideways) | Unchanged. Folding it in would need a framed knob and a children API for one internal caller |

### Not in S7b

- **The welcome hero** (follow-ups line 13). It is the empty chat page, not consent or activity. S5b-2b frames that page and may take it; otherwise S8.
- **`.ax-brand`** (S8) and **`Chart`** (waits for a caller).
- **Raw `<code>`.** S7b-1 bans only `pre`. After S7b-1, raw `code` still sits in:
  - AgentConversation `Detail` (S7b-2) and bits.tsx (S7b-5);
  - `SkillsAppStore` and `AgentSlackBot` (S8: S5b-2b merged without moving them);
  - `LegacyConnectorEditDialog` (S6b);
  - `admin/SlackTab` (S8).

  The ban lands with its last caller.
- **Markdown `size="sm"`** (follow-ups line 185). This is moot: the activity steps render plain text, not markdown.

## S7 follow-ups: where each one goes

| Follow-up (S3 follow-ups doc) | PR |
|---|---|
| `cascadeHazards` misses top-level rules, shorthands and logical sides (line 197). It must close before S7b adds composites | **S7b-1, Task 1** |
| The status shimmer row; Activity, the step list (line 191) | S7b-2 |
| The grants region; the composer announcers and notes (line 191) | S7b-4 |
| `Markdown size="sm"` (line 185) | Closed as moot in S7b-1 (Task 8) |
| The ring defaults depend on the legacy base (line 198) | S8 keeps it. S7b composites draw focus with the package outline classes (`focus-visible:ax-outline …`), never `ax-ring-*`, so they add no new dependency (Global Constraints) |
| The welcome hero (line 13) | Not S7b (above). S7b-1 rewrites the line's "S5b/S7" |

## Lint: what widens

**No PR runs `pnpm lint:ui:suppress`.** Each one runs `pnpm lint:ui:prune` only. Totals on `origin/main` `8ea0592ed`: `no-classname` 571, `no-raw-elements` 633, `no-arbitrary-values` 261, `composites-only-preset` 1.

- **S7b-1** appends `'pre'` to `no-raw-elements`. That widening must add **zero** entries. A `pre` left anywhere fails `pnpm lint`, and that is the signal to migrate it, never to freeze it.
- **S7b-2 to S7b-5** widen nothing they can't empty.
- Run the Appendix A census before each PR's first task and after its last one, and paste both outputs into the PR body.

## Security guarantees (S7b-1): today's, and where each is pinned

Every guarantee below holds today. It must still hold after S7b-1, with a test that fails if it breaks. `security-checklist` runs in every S7b PR (Task 6 here): each one moves surfaces that show tool input, model output or third-party text.

| Guarantee | Where it lives after S7b-1 | Pinned by |
|---|---|---|
| Tool input, file text, artifact text and bundle contents render as text nodes. No element, attribute or link is ever built from them | `CodeBlock` | `code-block.test.tsx` "draws hostile text as one text node"; `decision-renderers.test.tsx` (TASK-699 `HOSTILE`, re-pinned); `BundleDiffView.test.tsx` "escaped text"; the new AgentFiles plain-text test |
| **The request block shows the whole input it was sent** (TASK-1046 F2: `requestShownInFull` assumes it) | `CodeBlock` never clips. `bounded` means `overflow-y: auto`, with no line cap and no ellipsis | "keeps every character" and "bounded scrolls, never clips" (Task 2); "reads heading, tool, input and provenance in order, whole" (Task 3); the browser test that scrolls to the last line |
| The tool name shows whole | `Text role="code"`, never `truncate` | Task 3 (a 120-character tool) |
| The request block reads heading, tool, input (or "No details"), the truncated note, then provenance, in both renderers | `DecisionRequestBlock` | Task 3 |
| "Edit first" is never offered off the request | `ApprovalCard` (unchanged) | The existing TASK-699 test |
| An untrusted bundle renders at most 500 diff lines and says so, where it can't be scrolled past | `BundleDiffView` | Task 5 |
| No new dependency | — | Task 6: `git diff origin/main -- pnpm-lock.yaml '**/package.json'` is empty |

## Global Constraints

### Process (every task)

- **Worktree.**
  - S7b-1 is built in `/Users/vpulim/dev/ai/ax-next-ui-s7b-1` (branch `design/project-ax-ui-s7b-1`, base `origin/main` `8ea0592ed`).
  - S7b-2 to S7b-5 each get `~/dev/ai/ax-next-ui-s7b-<n>`, on branch `design/project-ax-ui-s7b-<n>`, cut from `origin/main` after the previous PR merges.
  - Every Bash call starts with `cd` into the worktree. `.ax-ds-task` must exist in the worktree root (`scripts/hooks/guard-ds-writes.mjs`), and `pnpm install` runs once.
- **Before channel-web tests:**
  - Build the package with `pnpm --filter @project-ax/ui build`.
  - Set `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock`.
  - Put `--filter` before the script name.
  - Every channel-web test run also runs `pnpm --filter @ax/channel-web exec tsc --build`; its tsc covers test files.
- **After any `ax-` class change in `packages/ui`,** run `pnpm --filter @project-ax/ui gen`. `classes.test.ts` fails otherwise.
- **Suppressions:**
  - Never hand-merge: `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - Never run `lint:ui:suppress`.
  - After a prune, `git diff eslint-suppressions.json` may only lower counts or delete entries.
  - Check the ratchet after committing (it reads `HEAD`): `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs origin/main` prints `ok`.
- **`kubectl` always takes `--context kind-ax-next-dev`.** The default context is GKE production.
- **Rebase check.** Before each PR's first channel-web task, before the lint lock, and before the PR:
  1. Run `git fetch origin main && git log --oneline HEAD..origin/main`.
  2. If anything landed, rebase.
  3. Then regenerate `ui.css` (`gen`) and the suppressions (the rule above).
  4. Keep both sides of any source conflict (S5b's page frames stay; S7b's swap goes beside them) and union the import lists.
- **Pre-PR gate:**
  - `pnpm build`
  - `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`
  - `pnpm lint`
  - `pnpm --filter @project-ax/ui typecheck`
  - `pnpm --filter @ax/channel-web exec tsc --build`
- **`pnpm --filter @project-ax/ui stories:update`** runs once per PR (Docker, about 28 minutes), after that PR's last package change. Commit the PNGs it writes. Any PNG that changes for a story you didn't touch needs a reason in the PR body.

### Package rules (every new or changed export)

- **Props:**
  - No `className`, `style` or `as`; type tests prove it.
  - Enums have at most 4 members.
  - Prefer data and slot props over styling knobs.
  - `ref` is a prop (React 19).
- **SSR and CSP safety:**
  - Nothing reads `window` or `document` at module scope or during render.
  - `renderToString` of every export, in every state the tests render, contains no `style=`. Add each one to `src/__tests__/ssr.test.tsx`.
- **Untrusted text:**
  - It is a text node.
  - Never markup, never an attribute (no `title` or `aria-label` built from it), never a URL.
  - Code is `dir="ltr"`, so it is isolated from the text around it.
- **Motion:**
  - Every `ax-transition*` class pairs with an `ax-duration-*` class under the same variant (`composites-css.test.ts` enforces this in composites; review enforces it in the package).
  - Reduced motion gets no animation.
- **Half-wired policy:** each export ships with a real channel-web caller in the same PR.

### Composite rules (S7b-2 to S7b-4)

- `composites.css` loads after `ui.css`. A composite must never re-emit a class that a later `ui.css` rule overrides on a package element. Task 1's guard fails the test when one does: pick another class, never silence the guard.
- Focus rings use the package outline classes (`focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring`), never `ax-ring-*`. The legacy base layer's ring defaults go away in S8.
- `Message` spaces its parts with `gap-md`. A part moved out of AgentConversation (the status row, Activity) drops its own outer margin (`mb-2.5`, `mt-2`).

### Migration rules (every channel-web task)

- **Swap in place.** Keep the same rows in the same order, with the same text, accessible names, focus targets, announcements and gating. Look may change (the directive).
- **Tests move to role, label and attribute queries.**
  - Drop look-only class asserts (sizes, colours, widths).
  - Keep behavioural asserts, re-pinned to the package's class or attribute: scrolls (`ax-overflow-y-auto`), wraps, `data-line`.
- **These names stay** (tests, scripts and `consent-focus.ts` use them):
  - `data-testid` values `decision-request`, `thread-grants`, `workspace-steps`, `workspace-memory-used` and `still-working`. (`composer-announcer` was on this list. S7b-4's planning re-pinned its 7 test readers to a `composerAnnouncer()` helper, because the package `Announcer` carries no `data-*`, and the id goes.)
  - the attributes `data-consent-region`, `data-thread` and `data-memory-heading`;
  - every exported copy constant (`DECISION_REQUEST_*`, `DECISION_TASK_*`, `GRANT_*`, `HOST_WALL_EXPLANATION`, `KEY_SAFETY`).

### Walk (every PR)

Each PR's done-when includes a before/after walk on kind (light and dark, 1440 and 390).

- Every `kubectl` call uses `--context kind-ax-next-dev`.
- Walk output (screenshots, notes) is never committed (it is dev data, in a public repo). Keep it under `~/ax-ui-eval/s7b-before-after/s7b-<n>/`.
- Delete any minted login session row afterwards.
- Compare function, not look.

**Harness** (`<n>` is 1–5):

1. Port-forward the backend: `kubectl --context kind-ax-next-dev port-forward svc/ax-next-host 19090:9090`.
2. Create the "before" worktree at the merge base: `git worktree add --detach ~/dev/ai/ax-next-ui-s7b-<n>-before $(git merge-base HEAD origin/main)`, then run `pnpm install` in it.
3. In each worktree, run `pnpm --filter @ax/channel-web build`, then `AX_BACKEND_URL=http://localhost:19090 pnpm --filter @ax/channel-web exec vite preview --port <port>`. Use a different port for each.
4. Log in with a minted `ax_auth_session` cookie. The recipe is in the auto-memory note `reference_headless_authed_chat_kind.md`. Write down the session row id.
5. Capture light and dark, at 1440 and 390, into `~/ax-ui-eval/s7b-before-after/s7b-<n>/`.
6. When the walk ends:
   - delete the minted session row, through `kubectl --context kind-ax-next-dev exec` into the database pod;
   - remove the "before" worktree.

**Verdicts:** read the user directive first. Each check gets one verdict:

- **same**;
- **look-only:** at most Minor, never a blocker;
- **lost:** a finding. Fix it before the PR, in its own commit, with a test.

**The base checklist** (every S7b PR; each PR adds its own lines):

- **Approval in chat:**
  - A held tool call shows its card. The primary answer runs it; the other answer doesn't.
  - Undo works inside its window.
  - After an answer, focus lands on the outcome line. If the card goes, focus returns to the thread region.
- **Today queue:**
  - The same decision's row opens with Enter and with Space.
  - It shows the same request block and the same buttons in the same order.
- **Grants:** a host-access request in the thread's grants list. "Just this once", "Always for this agent" and "Not now" all work, and focus returns to the region. Stub the grant writes in the browser, so that "Always for this agent" never keeps a site for real.
- **Activity:**
  - A turn with several tool steps shows the step list, and a step expands.
  - While running, the title shimmers. With reduced motion it is plain text.
- **Memory used:** the chip expands. Fix opens its dialog. Escape closes it, and focus goes back where it went before the change.

## Review Focus

1. **A long request in an approval, at 390px.**
   - Input: 40 lines and about 2,000 characters (the server's `wireRequest` fence), with a 120-character tool name.
   - Expected:
     - the whole input can be reached by wheel, touch and keyboard;
     - nothing is clipped;
     - the provenance line sits under the box;
     - the tool name shows whole.
   - Tested in Task 2 (every character kept; bounded scrolls; the browser test scrolls to the last line) and Task 3.
2. **Hostile text in any of the four callers.**
   - Input: `<img src=x onerror=alert(1)>`, `<script>`, `[x](javascript:alert(1))`, `&lt;b&gt;`, `**bold**`.
   - Expected: it shows literally. No element, link or decoded entity appears.
   - Tested in Tasks 2, 3, 4 and 5.
3. **A 300-character unbroken token** (base64, a long URL, a long path), at 390px.
   - Expected: it wraps inside its box, and the page never scrolls sideways.
   - Tested in Task 2 (the browser test `long-word-phone`; the `Text role="code"` unit test) and Task 5 (the path).
4. **A 50,000-line bundle file.**
   - Expected: exactly 500 lines render, and the "not shown inline" note sits outside the scroll box.
   - Tested in Task 5.
5. **Keyboard and screen-reader users in a long Today queue.**
   - A bounded block that overflows is one Tab stop, with a visible focus ring.
   - One that fits adds no Tab stop, and an unbounded block never does.
   - Tested in Task 2 (fake layout, plus the browser tests).

## Accessibility contract

| Export | DOM / role | Name | Keyboard | State |
|---|---|---|---|---|
| `CodeBlock` | `pre[dir=ltr]`. `text`: one text node. `lines`: one `span[data-line]` per line, its text starting with `+ `, `- ` or two spaces, so the change is never colour alone | — (the caller's heading precedes it) | A Tab stop only while a `bounded` block overflows, with the outline focus ring | — |
| `Disclosure`: see `2026-12-10-project-ax-ui-s7b-2-disclosure-activity.md`; S7b-3's `Announcer` and focus landings (`Text landing`, a `Notice` with `tabIndex={-1}`, a plain `ListRow` title with `titleRef`, and `Message`'s agent `ref`): see `2026-12-11-project-ax-ui-s7b-3-approvals.md`; `Popover` | Defined in their PR's plan | | | |

---

# S7b-1 — CodeBlock (Tasks 1–8)

**Before starting:**

1. Confirm `.ax-ds-task` exists in the worktree root.
2. Run the rebase check.
3. Run the Appendix A census and save the output for the PR body.

### Task 1: Close the `cascadeHazards` gap before S7b adds composites [tier: integration]

Test-only. The guard checks that `composites.css`, which loads after `ui.css`, re-emits no class that a later `ui.css` rule overrides on a package element. Today it looks only at later `@media` rules with the same property, so it misses two cases:

- a top-level `.ax-mb-md` overriding a re-emitted `.ax-m-none`;
- `.ax-ps-xl` overriding a re-emitted `.ax-px-sm`.

A probe on `8ea0592ed` found that pairing by string literal flags only real pairs:

- with literal pairs, today's composites produce no hazard, and `ax-m-none` is flagged (Markdown's `GAP`);
- pairing by file flags 26 false pairs.

**Files:**
- Modify: `packages/channel-web/src/__tests__/composites-css.test.ts`

**Interfaces:**
- Produces (test-local):
  - `expandProps(prop: string): string[]` returns the longhands for a shorthand, and the physical side for a logical one (LTR). Any other property maps to itself.
  - `literalPairsOf(literals: string[]): Set<string>` returns `"a b"` for every ordered pair of distinct preset tokens (`presetTokens`) inside one literal.
  - `packagePairs(): Set<string>` runs `literalPairsOf` over every string literal in `packages/ui/src/**/*.{ts,tsx}`. It skips `__tests__/`, `*.stories.tsx`, `*.test.*` and `*.test-d.ts`. Resolve the folder as `join(root, '../ui/src')`.
  - `cascadeHazards(ui: postcss.Root, composites: postcss.Root, pairs: Set<string>): string[]`.

**The expansion table** (exact):

| Group | Property | Expands to |
|---|---|---|
| Shorthands | `padding`, `margin` | the `-top`, `-right`, `-bottom`, `-left` longhands |
| | `inset` | `top`, `right`, `bottom`, `left` |
| | `border-radius` | `border-top-left-radius`, `border-top-right-radius`, `border-bottom-right-radius`, `border-bottom-left-radius` |
| | `border-width` | `border-{top,right,bottom,left}-width` |
| | `border-color` | `border-{top,right,bottom,left}-color` |
| | `gap` | `row-gap`, `column-gap` |
| | `overflow` | `overflow-x`, `overflow-y` |
| Logical axes | `padding-inline`, `margin-inline` | left and right |
| | `padding-block`, `margin-block` | top and bottom |
| | `inset-inline` | `left`, `right` |
| | `inset-block` | `top`, `bottom` |
| Logical sides | `*-inline-start` | `*-left` (padding, margin; `inset-inline-start` gives `left`) |
| | `*-inline-end` | `*-right` (`inset-inline-end` gives `right`) |
| | `*-block-start` | `*-top` |
| | `*-block-end` | `*-bottom` |
| | `border-start-start-radius` | `border-top-left-radius` |
| | `border-start-end-radius` | `border-top-right-radius` |
| | `border-end-start-radius` | `border-bottom-left-radius` |
| | `border-end-end-radius` | `border-bottom-right-radius` |
| | `border-inline-start-width` | `border-left-width` |
| | `border-inline-end-width` | `border-right-width` |

- [ ] **Step 1: Write the failing tests.**
  - `it('expands shorthands and maps logical sides to physical ones (LTR)')`:
    - `expandProps('padding')` gives the four padding longhands;
    - `expandProps('padding-inline-start')` gives `['padding-left']`;
    - `expandProps('border-start-start-radius')` gives `['border-top-left-radius']`;
    - `expandProps('gap')` gives `['row-gap', 'column-gap']`;
    - `expandProps('color')` gives `['color']`.
  - `it('pairs classes only within one literal')`: `literalPairsOf(["'ax-m-none ax-mb-md'", "'ax-flex'"])` has `'ax-m-none ax-mb-md'` and `'ax-mb-md ax-m-none'`, and not `'ax-flex ax-m-none'`.
  - `it('the cascade guard catches a same-level shorthand or logical override on a package element')`. First hoist the `fixture()` helper out of the existing responsive test, to the `describe('composites.css')` scope. Each fixture passes literal pairs as the third argument:
    - `cascadeHazards(ui, await fixture('ax-m-none'), packagePairs())` has a line that starts with `.ax-m-none ` and contains `.ax-mb-md`. Markdown's `GAP` literal holds both; if it ever stops doing so, pick another package literal that holds a shorthand and a later longhand;
    - `cascadeHazards(ui, await fixture('ax-px-sm'), new Set(['ax-px-sm ax-ps-xl']))` has a line containing `.ax-ps-xl`;
    - the same fixture with `new Set()` gives `[]`. At the same level, only paired classes count.
  - Rename the existing `"re-emits no class that would override a ui.css @media variant in package components"` to `'re-emits no class that a later ui.css rule overrides on a package element'`. Call it as `cascadeHazards(ui, await compile(), packagePairs())`. It still expects `[]`.
  - The existing responsive and reduced-motion fixture test passes `packagePairs()`. Its expectations don't change.

  Run `pnpm --filter @ax/channel-web exec vitest run src/__tests__/composites-css.test.ts` and watch them FAIL.
- [ ] **Step 2: Implement.** Keep `declsOf`. For each composites declaration `c` whose `context|selector` also exists in `ui.css` (rule index `at`), check every `ui.css` declaration `u` with `u.index > at`:
  - **Another non-top-level context** (today's kind): flag when `expandProps(u.prop)` and `expandProps(c.prop)` intersect and the values differ. This was "same `prop`". Keep the message.
  - **The same context, including the top level** (new): both selectors must be one plain class each. `classOf(selector: string): string | null` decides:
    - drop the leading `.`, then remove every backslash-escaped pair (`/\\./g`);
    - if a `:`, `[`, `.`, space, `>`, `+` or `~` is left, return `null`;
    - otherwise return the class with its escapes undone (`selector.slice(1).replace(/\\(.)/g, '$1')`).
    - So `.md\:ax-x` gives `md:ax-x`, and `.hover\:ax-x:hover` gives `null`. Skip the pair when either side is `null`.
    - Flag when the expanded properties intersect, the values differ, and `pairs.has(`${classOf(c.selector)} ${classOf(u.selector)}`)`.
    - The message: `${c.selector} { ${c.prop} } re-emitted after ui.css overrides ${u.selector} { ${u.prop} } on a package element that has both`.
  - Return the lines de-duplicated.
  - Rewrite the doc comment so it states the blind spot. Two classes that reach one element from different literals (`cx(GAP, PRE)`, a `ROLE` map) are never paired. The package keeps a shorthand and the longhand that refines it in one literal, as `GAP` does.
- [ ] **Step 3: Verify.** `composites-css.test.ts` passes, and so does `pnpm --filter @ax/channel-web exec tsc --build`.
- [ ] **Step 4: Commit:** `test(channel-web): the composites cascade guard checks same-level rules, shorthands and logical sides`.

### Task 2: Package `CodeBlock` [tier: sensitive]

`security-checklist` applies: this is the one renderer for untrusted code-shaped text. The choices below come from the four current callers:

- **Every caller wraps today,** so `CodeBlock` always wraps (`overflow-wrap: anywhere`) and never scrolls sideways.
- **Two callers cap the height:** 16rem (the request) and 320px (the diff). One token covers both: `max-h-code` = 20rem. The request box grows by 4rem, which is look-only.
- **No caller has a copy button, highlighting, line numbers or a frame,** so `CodeBlock` has none. Callers frame it with `InsetBlock` where they need a frame.

**Files:**
- Create:
  - `packages/ui/src/components/CodeBlock.tsx`
  - `packages/ui/src/components/CodeBlock.stories.tsx`
  - `packages/ui/src/__tests__/code-block.test.tsx`
- Modify:
  - `packages/ui/src/internal/scroll-stop.ts`
  - `packages/ui/src/components/Text.tsx`
  - `packages/ui/src/tailwind/preset.ts`: add `maxHeight.code: '20rem'`, next to `composer`
  - `packages/ui/src/index.ts`
  - `packages/ui/src/__tests__/props.test-d.ts`
  - `packages/ui/src/__tests__/ssr.test.tsx`
  - `packages/ui/src/__tests__/text.test.tsx`
  - `packages/ui/stories-test/stories.spec.ts`
- Generated: `packages/ui/ui.css` (`gen`), and the story screenshots (`stories:update`).

**Interfaces:**
- Produces:

  ```ts
  export interface CodeLine { text: string; change?: 'added' | 'removed' }
  export type CodeBlockProps =
    | { text: string; lines?: never; bounded?: boolean }
    | { lines: readonly CodeLine[]; text?: never; bounded?: boolean };
  export function CodeBlock(props: CodeBlockProps): ReactElement;
  // packages/ui/src/internal/scroll-stop.ts (internal)
  export function useTabStopWhileScrolling<T extends HTMLElement>(axis?: 'x' | 'y'): [RefObject<T | null>, 0 | undefined];
  ```

- **DOM:**
  - The root is one `pre` with `dir="ltr"`.
  - `text`: the `pre`'s only child is one text node holding `text`.
  - `lines`: one `span` per line, with `data-line` set to `"added"`, `"removed"` or `"same"`. Its text is the marker (`'+ '`, `'- '` or two spaces) followed by `line.text`.
  - The package never drops a character or a line. Callers cap and say so.
- **Classes** (pin these values):

  | Part | Classes |
  |---|---|
  | Base | `ax-m-none ax-min-w-none ax-font-mono ax-text-code ax-text-fg ax-whitespace-pre-wrap ax-break-anywhere` |
  | `bounded` adds | `ax-max-h-code ax-overflow-y-auto`, plus the outline focus literal `focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring` |
  | Each line | `ax-block ax-px-xs` |
  | Added line | `ax-bg-status-success-soft ax-text-status-success` |
  | Removed line | `ax-bg-status-danger-soft ax-text-status-danger` |
  | Unchanged line | `ax-text-fg-muted` |

- **`tabIndex`:** call `useTabStopWhileScrolling<HTMLPreElement>('y')` unconditionally, and put its ref on the `pre`.
  - `bounded`: use the value the hook returns;
  - not bounded: always `undefined`, so jsdom's faked overflow can't make one a Tab stop.
- **`axis` on the hook:**
  - `'y'` measures `scrollHeight > clientHeight`.
  - The default, `'x'`, keeps Markdown's code blocks and tables exactly as they are.
- **`Text role="code"`** adds `ax-break-anywhere`, block and inline. The package rule "every string wraps" covers it, and a long path in a flex row then shrinks and wraps. `truncate` still wins (`nowrap`).

- [ ] **Step 1: Write the failing tests** in `code-block.test.tsx`:
  - `it('draws hostile text as one text node')`:
    - the input is `HOSTILE = '<img src=x onerror=alert(1)>\n<script>alert(1)</script>\n[x](javascript:alert(1))\n&lt;b&gt; **bold**'`;
    - `pre.childNodes.length === 1`, and `pre.firstChild.nodeType === Node.TEXT_NODE`;
    - `pre.textContent === HOSTILE`;
    - `container.querySelector('img, script, a, b, strong')` is `null`;
    - `pre.getAttribute('dir') === 'ltr'`.
  - `it('keeps every character of a long input')`: 40 lines, about 2,000 characters; `textContent` is equal to the input.
  - `it('a bounded block scrolls and never clips')`:
    - its class list contains `ax-max-h-code` and `ax-overflow-y-auto`;
    - it contains none of `ax-overflow-hidden`, `ax-truncate` or `ax-line-clamp`;
    - an unbounded block has neither `ax-max-h-code` nor `ax-overflow-y-auto`.
  - `it('marks each diff line in words, not only colour')`:
    - the lines are `[{ text: 'a', change: 'removed' }, { text: 'b', change: 'added' }, { text: '' }]`;
    - the spans' `data-line` values are `['removed', 'added', 'same']`;
    - their `textContent` values are `['- a', '+ b', '  ']`;
    - the `pre` holds nothing but those three `span`s.
  - `it('is a Tab stop only while a bounded block overflows')`. Copy `fakeLayout()` from `markdown.test.tsx` (a `FakeResizeObserver` and prototype getters), using `scrollHeight` and `clientHeight` (`clientHeight` 320):
    - bounded, with `scrollHeight` 400, gets `tabindex="0"`;
    - bounded, with `scrollHeight` 320, has no `tabindex`;
    - unbounded, with `scrollHeight` 400, has no `tabindex`;
    - with the real jsdom layout (no fakes), nothing gets a `tabindex`.
  - In `text.test.tsx`, `it('code wraps anywhere, block and inline')`:
    - `Text role="code"` has `ax-break-anywhere`, with and without `inline`;
    - with `truncate` it also has `ax-truncate`.
  - In `props.test-d.ts`:
    - `@ts-expect-error` for `className`, `style` and `as`;
    - `@ts-expect-error` for both `text` and `lines`, and for neither;
    - `@ts-expect-error` for `change: 'modified'`.
  - In `ssr.test.tsx`: `renderToString` of `<CodeBlock text="x" bounded />` and of a `lines` block contains neither `style=` nor `tabindex`.

  Run `pnpm --filter @project-ax/ui test` and watch them FAIL.
- [ ] **Step 2: Implement** `CodeBlock`, the hook's `axis`, the `Text` class and the preset token. Export them from `index.ts` as `export { CodeBlock, type CodeBlockProps, type CodeLine } from './components/CodeBlock.js';`. Run `pnpm --filter @project-ax/ui gen`. Then run `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck`. PASS, including `classes.test.ts` and the Markdown tests, unchanged.
- [ ] **Step 3: Add the stories** (`title: 'Components/CodeBlock'`). Each one is axe-clean.
  - `Text`: a six-line JSON object.
  - `BoundedShort`: three lines, `bounded`.
  - `BoundedLong`: sixty lines `line 1` … `line 60`, `bounded`.
  - `Hostile`: the Step 1 string.
  - `LongWordPhone` (`tags: ['phone']`): a 300-character unbroken base64-like run.
  - `Diff`: removed, added and unchanged lines, including an empty one.
  - `DiffInInset`: the Task 5 composition.
    - `InsetBlock` > `Stack gap="sm"` > `Inline justify="between" align="start" gap="sm"`, holding a 120-character `Text role="code"` path and a `StatusBadge`;
    - then `CodeBlock lines bounded` with 200 lines;
    - then `Text role="meta"` "… 12 more lines not shown inline (file too large to diff in full).".
- [ ] **Step 4: Add the browser tests** to `stories.spec.ts`:
  - `components-codeblock--bounded-long`:
    - the `pre` is at most 320.5px tall;
    - `scrollHeight > clientHeight`;
    - it has `tabindex="0"`;
    - a `Tab` press from the page focuses it;
    - `End` raises `scrollTop` above 0;
    - after `el.scrollTop = el.scrollHeight`, `el.scrollTop + el.clientHeight >= el.scrollHeight - 1`, so the last line can be reached inside the box (the text is one node, so don't use `getByText('line 60')`).
  - `components-codeblock--bounded-short`: the `pre` has no `tabindex` attribute.
  - `components-codeblock--long-word-phone`:
    - the `pre`'s `scrollWidth <= clientWidth`;
    - `document.documentElement.scrollWidth <= 390`.
- [ ] **Step 5: Run `pnpm --filter @project-ax/ui stories:update`** (Docker, about 28 minutes). Commit the new `codeblock` PNGs. The `Text` story PNGs should not change; if they do, find out why before you commit. Re-run it before the PR only if a later task changes package code.
- [ ] **Step 6: Commit:** `feat(ui): CodeBlock — untrusted code, file text and diffs as text nodes; bounded blocks scroll, never clip`.

### Task 3: `DecisionRequestBlock` on `CodeBlock` and `Text`; pin the consent text and order [tier: sensitive]

This is the approval card's "what it wants to run" block, in both renderers (`ApprovalCard` in the thread, `DecisionRow` in Today). It is the WYSIWYG half of TASK-1046's `requestShownInFull`.

**Files:**
- Modify: `packages/channel-web/src/components/workspace/DecisionRequestBlock.tsx`
- Test: `packages/channel-web/src/components/workspace/__tests__/decision-renderers.test.tsx` (`:426-490`, the TASK-699 tests, and the `held` fixture and `both()` helper they use)

**Interfaces:**
- Consumes: `CodeBlock` and `Text` (Task 2).
- Produces: no change to `DecisionRequestBlock`'s props (`request`, `className`) or its exported constants. The root `div[data-testid="decision-request"]` and `className` stay: `DecisionRow` passes `"mt-3 max-w-[660px]"`, and S7b-3 moves both.

- [ ] **Step 1: Rebase check.**
- [ ] **Step 2: Write the failing tests:**
  - Re-pin `:458-459`. `screen.getByTestId('decision-request').querySelector('pre')` has `tagName` `'PRE'` and `textContent === HOSTILE`.
  - `it('reads heading, tool, input, truncated note and provenance in that order, whole, in both renderers')`:
    - for each `ui` of `both(decisionFixture({ ...held, request: { tool: TOOL, input: INPUT, truncated: true } }))`, where `TOOL` is `'mcp.' + 'x'.repeat(116)` (120 characters) and `INPUT` is 40 numbered lines of about 2,000 characters;
    - the `indexOf` of `DECISION_REQUEST_HEADING`, `TOOL`, `INPUT`, `DECISION_REQUEST_TRUNCATED` and `DECISION_REQUEST_PROVENANCE` in `block.textContent` are all ≥ 0 and strictly increasing;
    - `block.querySelector('code').textContent === TOOL`;
    - `block.querySelector('pre').textContent === INPUT`;
    - the `pre`'s class list contains `ax-overflow-y-auto`;
    - `block.querySelector('a, img, [href], [src], [style]')` is `null`.
  - `it('with no input, reads heading, tool, "No details" and provenance, with no code box')`:
    - `input: null` and `truncated: false`;
    - the order is `HEADING < TOOL < DECISION_REQUEST_NO_INPUT < PROVENANCE`;
    - there is no `pre`.

  Run `pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/decision-renderers.test.tsx`. The order test FAILS, because today's `pre` has no `ax-overflow-y-auto`. The re-pin and the no-input test already pass; they guard the swap.
- [ ] **Step 3: Implement.**
  - The `code` becomes `<Text role="code">{request.tool}</Text>`; drop `data-testid="decision-request-tool"`, which nothing reads.
  - The `pre` becomes `<CodeBlock text={request.input} bounded />`; drop `data-testid="decision-request-input"`.
  - In the header comment, "drawn as plain React text in a monospace block" becomes "drawn as text nodes in the package `CodeBlock`, which scrolls and never clips".
- [ ] **Step 4: Verify.**
  - `decision-renderers.test.tsx` passes, and so do the `ApprovalCard`, `DecisionRow` and `consent-focus` tests: `pnpm --filter @ax/channel-web exec vitest run src/components/workspace`.
  - `tsc --build` passes.
- [ ] **Step 5: Commit:** `refactor(channel-web): the request block draws the tool and its input with Text and CodeBlock; consent order pinned`.

### Task 4: `ArtifactPreview` and `AgentFiles` text on `CodeBlock` [tier: sensitive]

Artifact text and agent files are agent-authored, so they are untrusted. Neither caller bounds its text today: the preview pane and the Files view scroll.

**Files:**
- Modify:
  - `packages/channel-web/src/components/workspace/ArtifactPreview.tsx`: the text branch at `:131-140`, and the header comment at `:26` ("in a `<pre>`" becomes "in the package `CodeBlock`")
  - `packages/channel-web/src/components/workspace/AgentFiles.tsx`: `FileBodyView`, `:92-115`
- Test:
  - `packages/channel-web/src/components/workspace/__tests__/ArtifactPreview.test.tsx`: `:116` stays as it is (`container.querySelector('pre')?.textContent`)
  - `packages/channel-web/src/components/workspace/__tests__/AgentFiles.test.tsx`

**Interfaces:**
- Consumes: `CodeBlock` (Task 2), and `Stack` and `Notice` from the package.

- [ ] **Step 1: Write the failing test** in `AgentFiles.test.tsx`: `it('renders a plain-text file body as text, never markup')`.
  - Copy the `durableTree` + `renderTab` setup of `'renders a markdown body as a document…'` (`:187`), with `notes.txt` and the body `'<b>bold?</b>\n# not a heading\n[x](javascript:alert(1))'`.
  - `container.querySelector('pre')?.textContent` equals the body.
  - `container.querySelector('pre b, pre h1, pre a')` is `null`.
  - `container.querySelector('pre')?.getAttribute('dir')` is `'ltr'` (CodeBlock isolates code from the text around it).

  Watch it FAIL on `dir`.
- [ ] **Step 2: Implement.**
  - **ArtifactPreview:** `div.flex.flex-col.gap-2.py-2` becomes `<Stack gap="sm">`, and the `pre` becomes `<CodeBlock text={text.value.text} />`. The `py-2` goes (look-only).
  - **AgentFiles:**
    - `FileBodyView`'s fragment becomes `<Stack gap="md">`;
    - the `div.mb-4` around the `Notice` goes;
    - the `pre` becomes `<CodeBlock text={body} />`. The muted colour goes (look-only).
    - The binary and empty branches and the `.md` → `Markdown` branch don't change.
- [ ] **Step 3: Verify.** The ArtifactPreview and AgentFiles tests pass; `tsc --build` passes.
- [ ] **Step 4: Commit:** `refactor(channel-web): artifact text and agent file bodies render in CodeBlock`.

### Task 5: `BundleDiffView` on `CodeBlock` lines and `InsetBlock` [tier: sensitive]

Bundle contents and paths come from an untrusted share. The 500-line render cap stays in the caller.

**Files:**
- Modify: `packages/channel-web/src/components/admin/BundleDiffView.tsx`. Its host, `BundleReviewDialog`, is S6b's and doesn't change.
- Test: `packages/channel-web/src/components/admin/__tests__/BundleDiffView.test.tsx`

**Interfaces:**
- Consumes:
  - `CodeBlock` and `CodeLine` (Task 2);
  - `diffLines` and `BundleFileEntry` from `@/lib/bundle-diff` (unchanged);
  - `InsetBlock`, `Stack`, `Inline`, `Text` and `StatusBadge`.
- Produces: a file-private `toCodeLine(line: ReturnType<typeof diffLines>[number]): CodeLine`:
  - `add` → `{ text, change: 'added' }`;
  - `remove` → `{ text, change: 'removed' }`;
  - `context` → `{ text }`.

- [ ] **Step 1: Write the failing tests:**
  - Re-pin the cap test:
    - `container.querySelectorAll('[data-line]').length` is exactly `500`;
    - `screen.getByText(/not shown inline/i).closest('pre')` is `null`, so the note is outside the scroll box.
  - `it('marks removed and added lines in words')`:
    - the entry is `modified`, with `before: 'x\ny'` and `after: 'x\nz'`;
    - the `[data-line="removed"]` text is `'- y'`, the `[data-line="added"]` text is `'+ z'`, and the `[data-line="same"]` text is `'  x'`.
  - `it('shows the whole path')`:
    - a path of `'skills/' + 'a'.repeat(200) + '/SKILL.md'`;
    - `screen.getByText(path)` exists;
    - its `className` doesn't match `/(^|\s)(ax-)?truncate(\s|$)/`. Today's path span has `truncate`, so this fails first.
  - The badge, path and "escaped text, no `img`" tests stay as they are.

  Watch the four new or re-pinned tests FAIL: today there is no `data-line`, the note sits inside the `pre`, and the path truncates.
- [ ] **Step 2: Implement.**
  - Per file: `<InsetBlock>` > `<Stack gap="sm">` > `<Inline justify="between" align="start" gap="sm">`, holding `<Text role="code">{entry.path}</Text>` and the `StatusBadge` (`STATUS_TONE` unchanged).
  - Then the body:
    - `unchanged` → `<Text role="meta">Unchanged.</Text>`;
    - otherwise `<CodeBlock lines={shown.map(toCodeLine)} bounded />`, then the same truncation copy as `<Text role="meta">` when `hidden > 0`.
  - Drop the `cn` import.
  - In the header comments, "one <div> per line" becomes "one line element per line", and "inside a <pre>" becomes "in `CodeBlock`".
- [ ] **Step 3: Verify.** `BundleDiffView.test.tsx` passes, and so do the `BundleReviewDialog` tests (`grep -rln BundleReviewDialog packages/channel-web/src --include='*.test.tsx'`). `tsc --build` passes.
- [ ] **Step 4: Commit:** `refactor(channel-web): bundle diffs render as CodeBlock lines in an InsetBlock; the cap note sits under the box`.

### Task 6: Lint lock for `pre`, and the `security-checklist` [tier: sensitive]

This task writes one-way ratchet state.

**Files:**
- Modify: `eslint.config.mjs`. In the channel-web block, append `'pre'` to the `no-raw-elements` `elements`, and add "S7b-1 (CodeBlock)" to the block comment.
- Modify: `packages/eslint-plugin-ui/rules/no-raw-elements.js`. Add `add('pre', 'CodeBlock')`.
- Modify: `packages/eslint-plugin-ui/__tests__/rules.test.js`. Add an invalid case `<pre>x</pre>`, with the message ending "Use CodeBlock from @project-ax/ui.".
- Modify: `scripts/__tests__/ui-lint-wiring.test.js`. Add a case next to the S7-2 one (`:130-142`): a new channel-web file with a raw `<pre>` errors with `ax-ui/no-raw-elements`.
- Modify: `eslint-suppressions.json` (pruned only).

- [ ] **Step 1: Rebase check.**
- [ ] **Step 2: Write the failing wiring and rule tests.** Run `pnpm test:scripts && pnpm test:eslint-rules` and watch them FAIL.
- [ ] **Step 3: Widen the list,** and add the replacement.
- [ ] **Step 4: Prove nothing is frozen.**
  - The Appendix A `pre` grep prints nothing.
  - The authoritative check is the Node-API probe in `.claude/memory/patterns/2026-12-07-S7-2.md`. Run it with `elements: ['pre']`. Plant a known-bad file first to prove the probe sees it, then delete the plant. It reports 0 hits in channel-web source.
  - Run `pnpm lint:ui:prune`, then `pnpm lint`. PASS.
  - `git diff eslint-suppressions.json` adds no entry.
- [ ] **Step 5: Check the ratchet** after committing: `ui-suppressions-ratchet: ok`.
- [ ] **Step 6: Walk the `security-checklist`.** Save the note to `~/ax-ui-eval/s7b-before-after/s7b-1/security-note.md` (local only); it goes into the PR body.
  - **Sandbox escape:** N/A. No frame, IPC, URL, process or sandbox path changes. `CodeBlock` builds no element or attribute from content.
  - **Prompt injection:**
    - tool input, file text, artifact text and bundle contents stay text nodes;
    - the request block still shows the whole input in the same order (Task 3), so TASK-1046's `requestShownInFull` stays true;
    - the tool name shows whole;
    - "Edit first" is still keyed to the host's `preview`;
    - bidi and invisible characters display as they did before. That is unchanged, and filed as a follow-up (Task 8);
    - every row of the "Security guarantees" table has a passing test.
  - **Supply chain:** `git diff origin/main -- pnpm-lock.yaml '**/package.json'` is empty.
- [ ] **Step 7: Commit:** `chore(lint): ban raw pre in channel-web; CodeBlock replaces it`.

### Task 7: S7b-1 before/after walk [tier: integration]

**Files:**
- Output: `~/ax-ui-eval/s7b-before-after/s7b-1/REPORT.md`. Local only, never committed.

- [ ] **Step 1: Run the Walk** (Global Constraints), with the base checklist plus these lines:
  - **A request block in chat.**
    - Set up: on an agent with an MCP connector, set one tool to ask first (Connector tool permissions). Ask the agent to call it with a long argument, for example "an issue whose body is the numbers 1 to 60, one per line".
    - The card reads "What it wants to run", then the tool, then the input, then the provenance line.
    - The input scrolls inside its box, Tab reaches the box, and the last line can be reached.
    - Approve runs the call.
  - **The same decision in Today's queue:** the row expands to the same block.
  - **Artifact text:**
    - a CSV or text artifact previews in chat and on its share page `/a/<code>`;
    - a large one says "Showing the beginning of this file.".
  - **Agent files:**
    - a `.json` or `.txt` file shows its body;
    - a long line wraps;
    - a `.md` file still renders as a document;
    - an empty file says "This file is empty.".
  - **Bundle review:**
    - Admin, a skill share request with added, modified, removed and unchanged files: `+`/`-` lines, "Unchanged.", and a long path that wraps;
    - a long file shows 500 lines and the note under the box.
  - At 390px, nothing scrolls the page sideways.
- [ ] **Step 2: Write the report:** a table per surface, with the behaviour, the verdict and notes. Fix any "lost" finding in its own commit, with a test, and re-walk that surface.
- [ ] **Step 3: Clean up:** delete the session row and remove the "before" worktree.

### Task 8: S7b-1 docs, stale lines, gate and PR [tier: mechanical]

**Files:** all modify.

- **`CLAUDE.md:154`:**
  - "`Composer`, `FilePicker`, `Thread` and `Message`" becomes "`Composer`, `FilePicker`, `Thread`, `Message` and `CodeBlock`";
  - "raw `<input>`, `<label>`, `<form>`, `<img>`, `<iframe>` and `<progress>`" becomes "… `<iframe>`, `<progress>` and `<pre>`".
- **`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`** (the stale premise):
  - **The S7b row (`:54`):**
    - the dependency "S7, S6b" becomes "S7 (S7b-3 after S5b-2a; S7b-5 after S5b-2b)";
    - append: "Ships as S7b-1…S7b-5 (plan `2026-12-09-project-ax-ui-s7b-consent-activity.md`). Nothing in S7b needs S6b: ApprovalCard's "Edit first" dialog and `MemoryFixDialog` stay on the shadcn `Dialog` for S6b. **S7b-1 built** (`CodeBlock`; lint bans raw `pre`)".
  - **The S6b row (`:50`):** append "Also owns ApprovalCard's "Edit first" dialog and `MemoryFixDialog`, which S7b leaves on the shadcn `Dialog`, and moves its editors' shadcn `Collapsible`/`Popover` onto the package `Disclosure`/`Popover` if S7b has shipped them".
  - **The diagram (`:64`):** `S7 + S6b          → S7b` becomes `S7                → S7b`.
- **`docs/superpowers/plans/2026-12-07-project-ax-ui-s7-chat-media.md:81`:**
  - "(a new roadmap card, depends on S7 and S6b)" becomes "(a new roadmap card; it depends on S7 only, see `2026-12-09-project-ax-ui-s7b-consent-activity.md`)";
  - in the next sentence, "needs package `Disclosure`, `Popover` and `CodeBlock`" becomes "needs package `Disclosure` and `CodeBlock` (`Popover`'s callers are settings popovers)".
- **`docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`:**
  - **§5.4, the "Generic chat and media patterns" paragraph (`:225-231`):** add "`CodeBlock` (untrusted code, file text and diffs as text nodes; a bounded block scrolls, never clips)".
  - **§6.4 item 7 (`:423-424`):** append "S7b-1 shipped `CodeBlock`".
- **`DESIGN.md`:** `grep -n -i "code block\|monospace\|<pre" DESIGN.md` finds nothing today. Change nothing unless that grep finds a line.
- **`docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`:**
  - **Line 13** (welcome hero): "S5b/S7" becomes "S5b-2b, which frames the empty chat page, or S8. S7 and S7b don't take it".
  - **Line 185** (`size="sm"`): append "**Moot (S7b plan, 2026-12-09):** the activity steps render plain text, not markdown."
  - **Line 191** (chat leftovers): assign each one:
    - the status shimmer row and Activity → S7b-2;
    - the grants region and the composer announcers and notes → S7b-4;
    - `.ax-brand` → S8;
    - the welcome hero → line 13;
    - `Chart` waits for a caller.
  - **Line 197:** prefix "**CLOSED in S7b-1:**" and say how: same-level rules, shorthands and logical sides, paired by package literal; the blind spot is classes from different literals.
  - **Line 198:** append "S7b composites draw focus with the package outline classes, so they add no new dependency on the legacy base."
  - **Add an "S7b-1 follow-ups" section:**
    - The request block doesn't say when its input box scrolls; the task block does (`DECISION_TASK_SCROLL_NOTE`). S7b-3 decides whether `CodeBlock` grows the same note.
    - Bidi-override and invisible characters in tool input display as-is (Trojan-Source-style reordering), as before S7b-1. A card should decide whether consent blocks show them visibly.
    - Markdown keeps its private fenced-code block. Fold it into `CodeBlock` if a third shape appears.
    - A focused bounded `CodeBlock` is a bare `pre[tabindex=0]`, like Markdown's scroll box (line 180).
    - Raw `<code>` is still allowed, until its last caller moves.
    - Any "lost" or "look-only" items from the walk.

- [ ] **Step 1: Make the edits.** Then run `grep -rn -E "S7 \+ S6b|S7, S6b|depends on S7 and S6b" docs CLAUDE.md`. It prints nothing, apart from this plan's own quotations in "Does S7b need S6b?".
- [ ] **Step 2: Run the pre-PR gate.** Everything passes. Run the Appendix A census again for the PR body.
- [ ] **Step 3: Open the PR:**
  - title: `(ds) @project-ax/ui S7b-1: CodeBlock — tool input, file text and bundle diffs on one package block; lint bans raw pre`;
  - the Appendix B body, with the security note and both censuses.
- [ ] **Step 4: Watch code scanning.** If the CodeQL rollup fails while every Analyze job is green, a new alert was raised. Look it up with `gh api repos/{owner}/{repo}/code-scanning/alerts?ref=<branch>`, and fix the code. Never dismiss the alert.

---

# S7b-2 to S7b-5 — scope

Each PR copies S7b-1's shape:

1. package components first (stories, axe, SSR, type tests, unit tests, and browser tests where behaviour needs a real browser);
2. then the callers;
3. then deletions and any lint widening;
4. then `stories:update` once, the walk, and the docs.

Every one runs `security-checklist`, and its tasks that move consent or untrusted text are tiered sensitive. Its plan answers the questions below from the code, first.

### S7b-2 — `Disclosure` and the activity steps

- **`Disclosure`** wraps Radix Collapsible inside the package. Its callers need (S7b-2 shipped the uncontrolled, unmount-while-closed shape its own callers use, with `summaryRef`. Controlled `open`, `defaultOpen` and kept-mounted content land with S7b-5's or S6b's callers.):
  - controlled and uncontrolled `open`;
  - content that unmounts while closed (AgentAdvancedLimits relies on it), and a kept-mounted case (TodayTaskGroup; S7b-5 found its toggle isn't a disclosure, so it stays and nothing needs kept-mounted content yet);
  - a trigger whose content is a slot (Activity's title has a mark, a keyed fade, the shimmer and a published mark);
  - `aria-expanded` and `aria-controls` from Radix;
  - a root `ref`, and the `data-memory-heading` attribute on the trigger (`MEMORY_HEADING_ATTR`). In the chip it is only the backstop: after a Fix, focus lands on the receipt's outcome line, then on the row (TASK-644, TASK-651). S7b-2 passes the summary as a ref (`useMemoryReceipt`'s `heading`), not as an attribute.
- **The callers:**
  - Activity, outer and nested: `StepRow`, `IntentRow`, `GroupRow`, and the `ROW_TRIGGER` chevron rotation;
  - `Detail`: today a truncated raw `code` with a `title` holding step text. Its replacement must not put untrusted text into an attribute;
  - the status row, and `StillWorking` ("Thinking…" after 1200ms);
  - `MemoryUsedChip`.
- **The shimmer stays.** Vinay's 2026-11-08 note (`composites/ActivitySteps.tsx` since S7b-2): the shimmer alone says "working", with no dot. Move `.shimmer` (`index.css:139-167`, deleted in S7b-2) into the package as a text treatment, with the gradient band, preset keyframes and the reduced-motion fallback (plain muted text), then delete it from `index.css`. It is not a `StatusMark`.
- Parts moved out of `Message` drop their margins (Composite rules).
- **`security-checklist`:** step text and details are tool output and model-authored intent.
- **Walk lines:**
  - a 10-step turn;
  - a failed step;
  - a step waiting on approval;
  - reduced motion;
  - the memory chip's Fix and jump.

### S7b-3 — Approvals and decisions

- **Callers:**
  - `ApprovalCard`: the receipt and the open body. The "Edit first" `Dialog` stays for S6b;
  - the in-thread approval row (`ThreadApproval`: `Avatar` plus the card, with a ref'd wrapper whose layout-effect cleanup calls `returnFocusToConsentRegion`). Use `Message from="agent"` if it can carry the ref; otherwise a composite. (It couldn't: `MessageProps` had no `ref`. S7b-3 adds one to the agent arm, so the row is a `Message`.);
  - `DecisionTaskBlock` (`TaskProse`, with its `useOverflows` scroll note);
  - `DecisionRequestBlock`'s root and `className` prop: `DecisionRow`'s spacing moves to a `Stack`;
  - `DecisionRow`'s decision body, shared with `ApprovalCard` (rule 8);
  - `ConsentAnnouncement`.
- **Package needs** to decide:
  - **A focus landing:** the `answerRef` targets (outcome, question, stale lead, notice).
    - Corrected by S7b-3's planning: only ApprovalCard's targets are `tabIndex=-1` text with `RESOLUTION_FOCUS_RING`.
    - DecisionRow's are an icon `span` named by `aria-label={outcome.line}`, the `ListRow` title button, and a ringed `div` around a danger `Notice`.
    - GrantRow's failure landing is a ring-less `section` around a `Notice`.
    - Eight files use `RESOLUTION_FOCUS_RING`, not three.
    - So the landing takes three shapes: `Text landing` (with `ref`), a `Notice` with `tabIndex={-1}` that draws the outline ring, and a plain `ListRow` title given `titleRef`. See `2026-12-11-project-ax-ui-s7b-3-approvals.md`.
  - **A live region:** `ConsentAnnouncement`'s two always-mounted `sr-only` regions (`role=alert` receipt, `role=status` open), silent on mount, with notice-first precedence. Its later callers are S7b-4's composer announcer and read-only note.
- **Pin:**
  - the card's text order: question, detail, stale lead, preview/task/request, provenance, expiry, notice;
  - the button order: primary, or "… anyway" when stale; "Always Allow"; "Edit first"; the ghost;
  - the hidden hint;
  - focus after Approve, Decline, "Not now" and Undo (`consent-focus.ts`, `[data-consent-region]`, `[data-thread]`). "Not now" is GrantRow's label (S7b-4), so S7b-3 leaves its focus cases as they are; a decision's dismiss button is its server-given ghost label;
  - both live regions' text.
- **Waits for S5b-2a.**

### S7b-4 — Grants and the conversation footer

- **`GrantRow`:**
  - the host arm (`HOST_WALL_EXPLANATION`, the host badge, "Just this once", "Always for this agent", "Not now");
  - the stalled arm;
  - the skill arm: description, authored notice, host badges, the key `TextField` with `KEY_SAFETY`, `ConnectorAccessNotice`, packages, `GRANT_REASSURANCE`, and the failure `section` that takes focus;
  - its shadcn buttons become package `Button`s. Decide how "Allowing…" and "Connecting…" map to `busy`, which keeps the name and sets `aria-busy`. The live region can say the progress.
- **The thread grants region:** `data-consent-region`, `role=group`, and a scroll box capped at 50vh. Likely a composite, because the attribute is AX's.
- **TodayView's "Your queue" region** (`TodayView.tsx:553-559`): the same `data-consent-region` group, with the same ring. No PR owned it until S7b-3's planning found it. One composite can serve both regions.
- **Reuse S7b-3's parts:**
  - `Text landing` for GrantRow's stalled line;
  - a `Notice` with `tabIndex={-1}` for its failure `section`;
  - `Announcer` for the composer announcer and the read-only note's status.
  - `Announcer` carries no `data-*`, so the `composer-announcer` test id needs a wrapper or a re-pin.
  - `DecisionParts`' `AnswerNotice` (a ringed `Notice`) is the pattern for the failure `section`; a `Text landing` or a landing `Notice` shares one `LANDING_RING`.
  - GrantRow's buttons: `disabled={busy}`, not the package `busy` prop, was S7b-3's call for the decision buttons; decide it again here.
  - See that plan's Appendix B.
- **The rest of the footer:**
  - the composer notes (`holdReason`, `composerNote`), the `composer-announcer` and the attachment chips row;
  - `NoteBox`;
  - the read-only Slack note's status, Stop and "New chat".
- **`security-checklist`:** host names, skill descriptions, authored notices and connector names are third-party or model text in a consent UI, and the key field takes a secret.
- **Corrected by S7b-4's planning** (`2026-12-11-project-ax-ui-s7b-4-grants-footer.md`):
  - The host and reach badges and the saved-account badge were `StatusBadge`s, which truncate and copy their text into `title`. They become text (`Text role="code"` for hosts), whole and in no attribute.
  - The buttons keep `disabled={busy}` and their "Allowing…" and "Connecting…" labels, like S7b-3's decision buttons. Moving all three consent surfaces to `busy` is a follow-up.
  - The failure becomes a landing `Notice` that keeps its alert role. `AnswerNotice` is the pattern, not the part: it's `announce={false}`, because a decision speaks through `ConsentAnnouncement`, and a grant has no other voice.
  - The grants box caps at `ax-max-h-composer` (`min(40vh, 320px)`), not 50vh.
  - `composer-announcer` is re-pinned, not wrapped.
  - The read-only note's Stop goes `busy`, like the composer's.
  - The scope also takes AgentConversation's stopped, fold and error rows, its expired read, and TodayView's two tasks-notice spans, so all three files end clean.
  - GrantRow doesn't have TASK-1321's retry bug.
  - No package API is added. Four composites carry it: `ConsentRegion`, `GrantScope`, `ThreadGrants` and `NoteBox`.

### S7b-5 — `Popover`, and the remaining collapsibles

- **`Popover`** wraps Radix Popover inside the package. The preset already has `max-h-popover` and `min-w-popover-trigger`.
- **Callers:**
  - bits.tsx `TheirDescription` (quoted third-party text: "What {who} says it does") and `EffectMark` (a button around a `StatusBadge`, its `aria-label` `${srLabel} Details.`);
  - `ConnectorToolPermissions`' copy of `TheirDescription`, merged into bits'.
- **`Disclosure` takes the shadcn collapsibles** in TaskUpdates, TasksPage, the workspace ConnectorsTab, ModelCatalogPane and LearnedInChat. (TodayTaskGroup was listed here. Its toggle is an action button with a kept-mounted box, not a disclosure, so it stays; see the S7b-5 plan.)
- **Lint:**
  - Add `popover` and `collapsible` to `uiModules` only if S6b has already moved TaskForm, TaskFinishDate and the editor collapsibles. Otherwise S8 bans them.
  - Ban raw `code` if its last caller is gone.
- **Waits for S5b-2b.**
- **Planned** in `2026-12-11-project-ax-ui-s7b-5-popover-collapsibles.md`. The code corrected three premises:
  - TodayTaskGroup isn't a `Disclosure` caller (above);
  - `Disclosure` needs controlled `open`, `heading` (ConnectorsTab's `h3`) and `note` (LearnedInChat's status line), not `defaultOpen` or kept-mounted content;
  - no ban can land: S6b hasn't moved its editors, and raw `code` is in four more files.

---

## Appendix A: census

Run it before a PR's first task and after its last one, from the worktree root. Paste both outputs into the PR body.

```bash
node -e '
const s = require("./eslint-suppressions.json");
const tot = {};
for (const rules of Object.values(s)) for (const [r, v] of Object.entries(rules)) tot[r] = (tot[r] || 0) + v.count;
console.log("TOTAL", JSON.stringify(tot));
for (const f of process.argv.slice(1)) {
  const r = s["packages/channel-web/src/" + f];
  console.log(f, r ? Object.entries(r).map(([n, v]) => n.replace("ax-ui/", "") + "=" + v.count).join(" ") : "clean");
}' components/workspace/DecisionRequestBlock.tsx components/workspace/ArtifactPreview.tsx components/workspace/AgentFiles.tsx \
   components/admin/BundleDiffView.tsx components/workspace/AgentConversation.tsx components/workspace/MemoryUsedChip.tsx \
   components/workspace/ApprovalCard.tsx components/workspace/DecisionTaskBlock.tsx components/workspace/DecisionRow.tsx \
   components/workspace/ConsentAnnouncement.tsx components/workspace/GrantRow.tsx components/workspace/bits.tsx \
   components/settings/ConnectorToolPermissions.tsx

# Raw <pre> left in channel-web source (comment lines excluded). S7b-1's lock needs this empty.
# `$` catches a `<pre` that ends its line (attributes on the next lines). The grep is a quick look only;
# the Node-API probe (Task 6) is the authoritative check.
grep -rnE "<pre([ >/]|$)" packages/channel-web/src --include='*.tsx' \
  | grep -vE "__tests__|\.test\.|/components/ui/|/composites/" | grep -vE "^[^:]+:[0-9]+:\s*(\*|//)"
```

Baseline on `origin/main` `8ea0592ed`:

| File | arbitrary / classname / raw |
|---|---|
| DecisionRequestBlock | 2 / 3 / 1 |
| ArtifactPreview | 1 / 3 / 2 |
| AgentFiles | 7 / 14 / 13 |
| BundleDiffView | 1 / 7 / 6 |
| AgentConversation | 17 / 35 / 36 |
| MemoryUsedChip | 3 / 0 / 1 |
| ApprovalCard | 12 / 14 / 15 |
| DecisionTaskBlock | 0 / 2 / 2 |
| DecisionRow | 12 / 14 / 15 |
| ConsentAnnouncement | 0 / 2 / 2 |
| GrantRow | 10 / 18 / 19 |
| bits.tsx | 14 / 18 / 20 |
| ConnectorToolPermissions | 0 / 9 / 7 |

## Appendix B: PR body

```markdown
> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

Reviewers: compare function, not look. A look-only difference is at most Minor.

## What ships
<components, and the channel-web callers moved onto them>

## Lint
<any widening, and the census before and after, from Appendix A>

## Security
<the security-checklist note>

Boundary review: none — no hook changes.

## Walk
Local report: ~/ax-ui-eval/s7b-before-after/s7b-<n>/REPORT.md (not committed: dev data). Same: N, look-only: N, lost: 0.

## Follow-ups
<anything deferred, with where it goes>

🤖 Generated with [Claude Code](https://claude.com/claude-code)
```
