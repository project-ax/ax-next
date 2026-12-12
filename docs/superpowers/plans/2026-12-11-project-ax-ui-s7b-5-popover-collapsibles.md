# @project-ax/ui S7b-5: `Popover`, and the remaining collapsibles — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a package `Popover` and move the rail's and the connector form's third-party descriptions and effect badges onto it, as one `TheirDescription`. Give `Disclosure` the three things its next callers need, and move TaskUpdates, TasksPage, ConnectorsTab's "Granted by you", ModelCatalogPane and LearnedInChat onto it.

**The user's standing directive.** Quote it in the PR body and in the walk report, and judge every before/after by it:

> "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

**Architecture:**
- `Popover` wraps Radix Popover inside `packages/ui`. Like `Disclosure`, the package draws the trigger from a `summary`, so third-party words stay text nodes and wrap anywhere.
- The open popover is a non-modal dialog in a portal, named by its trigger.
- `Disclosure` gains controlled `open`/`onOpenChange`, `heading` and `note`. Each one has a caller in this PR.
- Every channel-web change swaps parts in place: same text, order, names, focus targets, announcements and gating. The deliberate changes are listed under Review Focus 2.

**Tech Stack:** React 19, `@radix-ui/react-popover` 1.1.15 and `@radix-ui/react-collapsible` 1.1.12 (both already `packages/ui` dependencies), the restricted `ax-` Tailwind preset, Storybook + Playwright + axe, vitest + Testing Library.

**Spec:**
- `docs/superpowers/plans/2026-12-09-project-ax-ui-s7b-consent-activity.md` § S7b-5 (`:808-822`), the S7b plan. Its Global Constraints, Walk (`:217-256`), Accessibility contract, Security guarantees, Composite rules and Appendix B apply.
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` §5.4, §6.3, §6.4.

**Base:** `origin/main` `2710a89ae` (S7b-4 merged as #1316). Branch `design/project-ax-ui-s7b-5`, worktree `/Users/vpulim/dev/ai/ax-next-ui-s7b-5`.

**Decisions:** `.claude/memory/decisions/2026-12-11-S7b-5.md`. The builder appends its own rows there.

---

## The S7b plan's questions, answered from the code

| Question | Answer | Evidence |
|---|---|---|
| Which shadcn popovers move, and which stay? | **Move:** bits.tsx `TheirDescription` and `EffectMark`, and ConnectorToolPermissions' `TheirDescription` (merged into bits'). **Stay:** TaskForm and TaskFinishDate (S6b's editors; they need controlled `open`, chip/`IconButton` triggers and `onOpenAutoFocus`), and the `icon-button-triggers.test.tsx` harness, which pins TaskFinishDate's case. | `grep -rl "@/components/ui/popover" packages/channel-web/src`: 5 files |
| Which collapsibles move? | TaskUpdates (its `Fold`, plus its hand-rolled "N earlier"), TasksPage `RowsToggle`, ConnectorsTab "Granted by you", ModelCatalogPane's providers, LearnedInChat. **Not TodayTaskGroup** (see Premises). | 12 files import `@/components/ui/collapsible` |
| Which collapsibles stay, and who owns them? | RoutineEditor, LegacyConnectorEditDialog, RemoteMcpConnectorForm, SkillForm, AgentAdvancedLimits and TaskForm go to S6b. TodayTaskGroup goes with its block move (S3 follow-ups `:50`), or S8. | — |
| Lint? | **No widening.** `popover` and `collapsible` keep callers outside S7b-5, and raw `code` is still in SkillsAppStore (3), AgentSlackBot, LegacyConnectorEditDialog and admin/SlackTab. | `grep -rn "<code className" packages/channel-web/src --include='*.tsx'`: 8 (6 after) |
| Does `EffectMark`'s `aria-label` carry third-party text? | **No.** `${srLabel} Details.` comes from `EFFECT_DISCLOSURES` (`lib/permission-frames.ts`), keyed by the closed `CapabilityEffect` enum. The server's `toWireEffects` drops unknown members, so the label is always our copy. It starts with the visible "Costs money", so the label is in the name. | `permission-frames.ts`; `effect-mirror-drift.test.ts` |
| Does any untrusted text reach an attribute today? | **Yes, one moved here.** ConnectorToolPermissions' trigger has `aria-label={`What ${connectorName} says ${title} does`}`. The merge keeps that exact name, built from text nodes. Its `ToggleGroup`'s `aria-label={`Permission for ${title}`}` isn't moved; it becomes a follow-up. | `ConnectorToolPermissions.tsx:80`, `:134` |
| Persisted open state? | None. Every open state is component state. | no storage reads in the moved files |
| `data-*` hooks? | `data-memory-heading` on LearnedInChat's toggle. The landing moves to `useMemoryReceipt`'s `heading` ref (S7b-2's pattern), and the attribute stays on FactsMemory. No test reads `data-state`. | `MemoryCorrection.tsx:97`, `:450-462` |

## What exists today, and what replaces it

| Today (`2710a89ae`) | After |
|---|---|
| bits `TheirDescription` (`bits.tsx:124-156`): shadcn `Popover`, a raw dotted-underline `button` "What {who} says it does", raw `p`s, `Text visuallyHidden` and an `InsetBlock` > raw `blockquote` | Exported `TheirDescription({ who, description, tool?, hold? })` on the package `Popover`, built from `Text`, `InsetBlock` and `Stack` |
| ConnectorToolPermissions `TheirDescription` (`:63-99`): shadcn icon `Button` with an untrusted `aria-label`; its own copy | Deleted. `ToolRow` uses bits' with `tool={title}`: an `Info` icon trigger whose name comes from hidden words |
| `EffectMark` (`bits.tsx:194-211`): raw `button` with `aria-label`, wrapping a `StatusBadge` | Package `Popover` with `summary={<StatusBadge …>}` and `'aria-label'` |
| bits' raw `code` at `:243` (`mechanicalLabel`) and `:339` (`GrantLine`'s `label`) | `Text role="code" inline` |
| TaskUpdates "N earlier" (`:131-150`): shadcn `Button` with `aria-expanded`/`aria-controls`, and a raw `div hidden` | `Disclosure` (uncontrolled) |
| TaskUpdates `Fold` (`:192-210`): shadcn `Collapsible` | `Disclosure` (uncontrolled) |
| TasksPage `RowsToggle` (`:389-431`): controlled `Collapsible`, its ref focused by "Show N paused" | `Disclosure` with `open`, `onOpenChange` and `summaryRef` |
| ConnectorsTab "Granted by you" (`:197-230`): `Heading` > `CollapsibleTrigger` > ghost `Button` | `Disclosure heading` |
| ModelCatalogPane (`:77-138`): one controlled `Collapsible` per provider, open unless collapsed, always open while filtering | `Disclosure` with `open` and `onOpenChange` |
| LearnedInChat (`:218-318`): controlled `Collapsible`; the toggle carries `memoryHeadingLanding`; a `p role="status"` between toggle and content | `Disclosure` with `open`, `onOpenChange`, `summaryRef` (also `useMemoryReceipt`'s `heading`) and `note` |

## Premises the code contradicted

1. **TodayTaskGroup's collapsible is not a disclosure.**
   - Its trigger ("Reply" / "Not yet") is an action button that sits between "Mark done" and "Open task" (`TodayTaskGroup.tsx:300-305`).
   - Its content stays mounted and hides by mode. A Not yet box hides its form but keeps the sent status visible while closed (`:350-372`). That is how the draft survives a close (`TodayTaskGroup.test.tsx`).
   - `Disclosure` would pull the trigger out of the action row, which changes the button order.
   - Dropping Radix instead would mean a hand-wired toggle: package `Button` `aria-expanded`/`aria-controls`, `TaskReplyBox id`, and a wrapper that either loses the block's `pl-5` indent or adds a raw `div`, which the ratchet refuses. That's more custom wiring, not less, and it enables no ban here.
   - So it stays. The follow-up records the recipe (Task 11).
2. **The S7b plan expected `defaultOpen` and kept-mounted content** (S3 follow-ups `:222`). Neither has a caller:
   - every caller that starts open also reads its state, so it is controlled;
   - kept-mounted content was TodayTaskGroup's.
3. **Two needs the S7b plan didn't list:**
   - ConnectorsTab's toggle is inside an `h3`, pinned by `AgentViewHeadings.test.tsx:191`, so `Disclosure` gets `heading`;
   - LearnedInChat's status line sits between its toggle and its content, so `Disclosure` gets `note`.
4. **"Ban raw `code` if its last caller is gone"** can't fire. S5b-2b merged without moving SkillsAppStore's or AgentSlackBot's raw `code`. The S7b plan (`:108`) and the follow-ups (`:206`) said it would; the planning commit corrects both.
5. **"The preset already has `max-h-popover` and `min-w-popover-trigger`"** is true, but `Popover` needs neither the trigger-width floor nor `ax-max-w-narrow`: 360px overflows a 320px viewport, where today's `w-72` fits. It adds `maxWidth.popover`.

## Not in S7b-5

- **TodayTaskGroup** (Premise 1), and its header's `title` sinks (TASK-436). Both go with its block move.
- **S6b's editors and their popovers:** TaskForm, TaskFinishDate, RoutineEditor, LegacyConnectorEditDialog, RemoteMcpConnectorForm's own `Disclosure`, SkillForm and AgentAdvancedLimits.
- **The rest of bits.tsx:** PermissionLine's and GrantLine's raw row layout, `VerdictMark`, `Elapsed` and `SectionLabel`.
- **TaskPage's hand-rolled Reopen / Not yet toggles.**
- **ConnectorToolPermissions' `ToggleGroup`,** and its `aria-label` sink.
- **The bans** on the shadcn `popover` and `collapsible` and on raw `code` (S6b, S8).

## YAGNI pass

| Item | Load-bearing? | Why |
|---|---|---|
| `Popover` `summary` + `children` | yes | Three callers |
| `Popover` `'aria-label'` | yes | `EffectMark`'s name is our clause, not the badge's two words (`AgentRail.test.tsx:454-457`) |
| `Popover` controlled `open`, `onOpenAutoFocus`, `modal`, `side` | no | S6b's TaskFinishDate/TaskForm need them; S6b adds them |
| `maxWidth.popover` token | yes | Reflow at 320px; mirrors `maxHeight.popover` |
| `Disclosure` `open`/`onOpenChange` | yes | TasksPage, ModelCatalogPane, LearnedInChat |
| `Disclosure` `heading` | yes | ConnectorsTab's pinned `h3` |
| `Disclosure` `note` | yes | LearnedInChat's text order |
| `Disclosure` `defaultOpen`, `forceMount` | no | No caller (Premise 2) |
| Package `Button` `aria-expanded`/`aria-controls`, `TaskReplyBox id` | no | Only TodayTaskGroup needed them. Cut with it |
| A `TheirDescription` composite | no | It is built from package parts only (`Popover`, `Text`, `InsetBlock`, `Stack`), so it's a plain component in bits.tsx |
| Moving TaskUpdates' hand-rolled "N earlier" | small, kept | Same shape as `Disclosure`, in a file this PR edits. It is the re-implementation the directive names |
| bits' two raw `code` | small, kept | The S7b plan assigns them here (`:107`) |
| Re-pointing `icon-button-triggers.test.tsx` | no | It pins TaskFinishDate's shadcn case (S6b) |

## Package API added

- **`Popover({ summary, children, 'aria-label'? })`:**
  - The package draws a quiet trigger button from `summary`: phrasing content only, words wrapping anywhere, a dotted underline under text, at least 24px from md and the touch size below.
  - It opens a non-modal dialog in a portal, named by the trigger (`aria-labelledby`), capped by the new `ax-max-w-popover` and the existing `ax-max-h-popover`.
  - Escape and a click outside close it, and Escape returns focus to the trigger. Its children aren't rendered while closed.
- **`Disclosure` gains:**
  - controlled `open` + `onOpenChange` (both or neither);
  - `heading?: boolean`, which puts the summary button in a `Heading` at the surrounding level;
  - `note?: ReactNode`, which shows under the summary whether open or closed, before the content.
- **One preset token:** `maxWidth.popover` = `min(var(--ax-width-narrow), var(--radix-popover-content-available-width))`.

## Global Constraints

The S7b plan's Global Constraints apply as written. This section repeats the ones this PR leans on and adds its own.

- **Process.**
  - Every `file:line` here is on `2710a89ae`. Once an earlier task has edited a file, find the code by name.
  - `.ax-ds-task` exists in the worktree root, and `pnpm install` is done.
  - channel-web reads the package's `dist`. Run `pnpm --filter @project-ax/ui build` before the first channel-web test, and again after Tasks 3 and 4. Put `--filter` before the script name.
  - Every channel-web test run also runs `pnpm --filter @ax/channel-web exec tsc --build`, because channel-web's tsc covers its tests.
  - After any `ax-` class change in `packages/ui`, run `pnpm --filter @project-ax/ui gen`. Then run the cascade guard: `pnpm --filter @ax/channel-web exec vitest run src/__tests__/composites-css.test.ts`.
  - Set `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock` for `stories:update` and for Docker-backed tests.
  - jsdom doesn't move focus on `fireEvent.click`. A test that needs "the trigger had focus" calls `trigger.focus()` before the click.
  - Radix gives focus back on close from a `setTimeout(0)`, so assert it with `await waitFor(() => expect(trigger).toHaveFocus())`, never synchronously.
  - **Mutation-check each new pin once:** predict which product line breaks it, change that line, see the test go red, then revert. Record the results in the decisions shard.
  - **Lint one file without its frozen suppressions:**

    ```bash
    empty=$(mktemp -t s7b5-supp).json && echo '{}' > "$empty"
    npx eslint --suppressions-location "$empty" <files> | grep -c "ax-ui/"
    ```
- **Suppressions.**
  - Never hand-merge `eslint-suppressions.json`. Regenerate it: `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - Never run `pnpm lint:ui:suppress`.
  - After committing, `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs origin/main` must print `ok`.
  - A shadcn part that becomes a raw element raises its file's count, and lint fails. Use a package part (`Stack`, `Text`) instead.
- **Rebase check.** No other ds PR is open. Run this before Task 3, before Task 5, before Task 9 and before the PR:

  ```bash
  git fetch origin
  gh pr list --state open --search "(ds) in:title" --json number,title
  git log --oneline HEAD..origin/main
  ```

  If `origin/main` moved, run `git merge origin/main` once and keep both sides of every hunk. Then regenerate the suppressions (as above) and rerun the suites of the tasks already done.
- **Package rules** (§6.3, the S7b plan's Composite rules):
  - no `className`, `style` or `as` props;
  - `ref` is a prop;
  - SSR-safe: no `style=` in `renderToString`;
  - motion classes pair with a duration, and reduced motion is respected (this PR adds no motion);
  - draw focus with `focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring`, never `ax-ring-*`.
- **Migration rules.**
  - Swap in place: keep the same text, order, accessible names, focus targets, announcements and gating. Only the deliberate changes in Review Focus 2 may differ.
  - Drop asserts that only check look. Re-pin behavioural asserts to the package's class or attribute (`ax-sr-only`, `ax-whitespace-pre-wrap`).
- **Wrap at 390px.** A flex item holding a long token needs `ax-min-w-none`, and an item of an unstretched column needs `ax-max-w-full`. `packages/channel-web/src/test-utils/flex-shrink.ts` (`rowItemsThatWontShrink`) reads those classes. The package's `ax-break-anywhere` summary/trigger wraps whatever the helper says: check it in the package browser tests and in the walk.
- **Names that stay:**
  - the copy "What {who} says it does", "{who} describes this tool as:", "This description was written by {who}, not by us, and we have not checked it." and "Those are their words, not ours.";
  - `LEARNED_TITLE` and the id `learned-in-chat-title`;
  - `MEMORY_HEADING_ATTR` and `memoryHeadingLanding` (FactsMemory);
  - `effectDisclosure` and `EFFECT_DISCLOSURES`;
  - `clampDescription`.
- **Security.**
  - Tasks 1–9 move or pin untrusted text, focus or the popover's focus, portal and dismissal, so they are `[tier: sensitive]`. Task 9 walks the `security-checklist` over the whole diff.
  - No new dependency (`git diff origin/main -- pnpm-lock.yaml '**/package.json'` stays empty). No regex lookbehind (`no-lookbehind.test.ts`).
  - Boundary review: none. No hook changes.

## Review Focus

1. **A long unbroken token on a 390px phone, and 320px for an open popover.**
   - Cases:
     - a 60-character `who` (the server fences `theirName` to `RAIL_LABEL_MAX_CHARS` = 60, `routes-workspace.ts:2696`);
     - a 60-character tool title and connector name in the connector form;
     - a 60-character provider name and model label;
     - a 120-character run in a description.
   - Expected:
     - triggers and summaries wrap;
     - an open popover stays inside the viewport;
     - the page never scrolls sideways.
   - Tested: the package browser tests (Task 3) and the walk (W1, W2, W5).
   - Pre-existing: the rail's trust line (`bits.tsx:291-293`) is a raw flex row whose sentence span has no `min-w-0`. If a 60-character `who` makes it scroll sideways in both builds, record "same (pre-existing)" and add a follow-up.
2. **Hostile text** in `who`, a description, a tool title, a connector name, a provider name, a memory and a task update, using `<img src=x onerror=alert(1)>`, `[x](javascript:alert(1))` and `**b**`.
   - Expected: it shows literally. No element is built from it, and no attribute holds it.
   - **The deliberate changes:**
     - ConnectorToolPermissions' trigger keeps the name "What {connector} says {tool} does", now from hidden words instead of `aria-label`;
     - every popover dialog now has a name, its trigger's;
     - the connector form's popover takes the rail's wording: "{who} describes this tool as:", the hidden attribution line and "Those are their words, not ours. We haven't checked them."
   - Tested: Task 3 (package), Task 5 (fail-first attribute pins), the walk (W9).
3. **Keyboard and focus on every popover.**
   - Tab reaches the trigger, and Enter and Space open it.
   - Focus moves into the dialog. Escape closes it and focus returns to the trigger. A click outside closes it without stealing focus.
   - In the connector form, the description trigger still comes before the row's verdict toggle.
   - Tested: Task 1 (Escape and focus, row order), Task 3 (browser: Tab, Enter, Space, Escape, outside click), the walk (W8).
4. **Toggles opened from elsewhere.**
   - "Show N paused" opens the paused toggle and puts focus on it.
   - Filtering the model catalog opens a collapsed provider; clearing the filter closes it again.
   - LearnedInChat starts open as the side panel, and after the final Forget its toggle is where focus waits.
   - Tested: the existing pins (`TasksPage.test.tsx:978-1001`, `ModelPanes.test.tsx:109`, `LearnedInChat.test.tsx:256`, `:784-811`) and Task 4's controlled-mode tests.
5. **What's on the page while closed.**
   - Every moved disclosure renders its content only while open: the update lists, the paused and done rows, the grants, the models, the memories. LearnedInChat's status line stays visible while closed.
   - A popover's content isn't in the document while closed.
   - Tested: Task 2 and Task 4 (`note`), Task 3 (closed popover).

## Accessibility contract

| Part | DOM / role | Name | Keyboard | State |
|---|---|---|---|---|
| `Popover` trigger | `button` with `aria-haspopup="dialog"`, `aria-expanded`, `aria-controls` (Radix) | The summary's text, or `'aria-label'` (our words, containing the visible words) | Tab stop. Enter and Space toggle | `aria-expanded` |
| `Popover` content | `div[role=dialog]` in a portal, `aria-labelledby` = the trigger's id | The trigger's name | Takes focus on open (Radix). Escape closes and refocuses the trigger. A click outside closes | Not in the document while closed |
| `Disclosure` summary | `button` with `aria-expanded`, `aria-controls` | The summary's text | Enter and Space | Content unmounted while closed; an empty `hidden` box stays for `aria-controls` |
| `Disclosure heading` | `h{n}` > the summary button. `n` comes from the context, as a `Heading` there would | The button's | As above | — |
| `Disclosure note` | The caller's node, after the summary and before the content, outside the button | — | — | Shown open or closed |
| `TheirDescription`, words | `Popover` trigger | "What {who} says it does" | — | — |
| `TheirDescription` with `tool` | `Popover` trigger: `Info` (`aria-hidden`) + `Text inline visuallyHidden` | "What {who} says {tool} does" | — | — |
| `EffectMark` | `Popover` trigger around a `StatusBadge`, with `'aria-label'` | `${srLabel} Details.` | — | — |

---

**Before starting:**

0. The planning outputs are uncommitted in the worktree. Commit them first, on their own:
   - this plan;
   - `.claude/memory/decisions/2026-12-11-S7b-5.md`;
   - the stale-line fixes in `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`, `docs/superpowers/plans/2026-12-09-project-ax-ui-s7b-consent-activity.md` and `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`.

   Use the message `docs(plan): S7b-5 — Popover, and the remaining collapsibles; stale S7b lines corrected`. `git status --short` then shows nothing else.
1. Confirm `.ax-ds-task` exists in the worktree root.
2. Run the rebase check.
3. Run the Appendix A census, and save its output for the PR body.
4. `pnpm --filter @project-ax/ui build`.

### Task 1: Pin the popovers on DOM-neutral queries [tier: sensitive]

Test-only. Every test here passes on `2710a89ae`, before any product code moves. Task 5 must keep them green.

**Files:**
- Modify: `packages/channel-web/src/components/workspace/__tests__/AgentRail.test.tsx`
- Modify: `packages/channel-web/src/components/settings/__tests__/RemoteMcpConnectorForm.test.tsx`

**Interfaces:**
- Consumes: `expectDocumentOrder` (`src/test-utils/document-order.ts`).
- Produces: a local helper in each file, `attributesHolding(root: Element, needle: string): string[]`. It returns `tag[attr]` for every attribute on `root` or a descendant whose value contains `needle`. Task 5 reuses it.

- [ ] **Step 1: Write the rail pins** in `AgentRail.test.tsx`, beside the test at `:190-213`, copying its setup and fixture (verdict `hold`, `theirName` `linear`):
  - `it('their description opens from its words, in order, and Escape puts focus back')`:
    - `const trigger = screen.getByRole('button', { name: 'What linear says it does' })`;
    - `aria-expanded` is `'false'`, and `aria-haspopup` is `'dialog'`;
    - `trigger.focus(); fireEvent.click(trigger)`, then `const dialog = await screen.findByRole('dialog')`;
    - `expectDocumentOrder` on, within `dialog`:
      - `/linear describes this tool as:/`;
      - `/This description was written by linear, not by us/`;
      - `'Creates an issue in Linear'`;
      - `/whether it has to ask you first\./`;
    - `fireEvent.keyDown(dialog, { key: 'Escape' })`, then `await waitFor(() => expect(trigger).toHaveFocus())`, and `screen.queryByRole('dialog')` is null.
  - `it('their words are never an attribute')`: the same setup, with a row whose `theirName` is `'w'.repeat(60)` and whose `theirDescription` is `'<img src=x onerror=alert(1)> [x](javascript:alert(1)) **b**'`. Open it.
    - `attributesHolding(document.body, 'onerror')` and `attributesHolding(document.body, 'w'.repeat(60))` are `[]`;
    - `document.querySelector('img')` is null.
  - `it('an effect badge opens its detail, and Escape puts focus back on it')`, on the setup and fixture of `:461-477` (one row, `effect: ['spends']`):
    - `const trigger = await screen.findByRole('button', { name: /Details\.$/ })`, and its `textContent` is `'Costs money'`;
    - `trigger.focus(); fireEvent.click(trigger)`: the dialog holds `/paid request/`;
    - Escape, then `await waitFor(() => expect(trigger).toHaveFocus())`.
- [ ] **Step 2: Write the connector-form pins** in `RemoteMcpConnectorForm.test.tsx`, beside `:1559-1571`, on its fixture (`Linear`, `Search issues`):
  - `it('the description trigger comes before its verdict toggle, and Escape puts focus back')`:
    - `const trigger = await screen.findByRole('button', { name: 'What Linear says Search issues does' })`;
    - `const row = trigger.closest('li')!`;
    - `expectDocumentOrder([trigger, within(row).getByRole('group', { name: 'Permission for Search issues' })])`;
    - open it with `trigger.focus()` and a click: the dialog holds the description and `/Those are their words, not ours/`;
    - Escape, then `await waitFor(() => expect(trigger).toHaveFocus())`.
- [ ] **Step 3: Run** `pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/AgentRail.test.tsx src/components/settings/__tests__/RemoteMcpConnectorForm.test.tsx`. Expected: PASS on the unchanged product. Then `pnpm --filter @ax/channel-web exec tsc --build`.
- [ ] **Step 4: Mutation-check** each new pin (Global Constraints). For example, `onCloseAutoFocus={(e) => e.preventDefault()}` on the shadcn content turns the Escape pins red, and moving the sr-only line below the quote turns the order pin red.
- [ ] **Step 5: Commit:** `test(channel-web): pin the rail and connector-form popovers before the move (S7b-5)`.

### Task 2: Pin the collapsibles on DOM-neutral queries [tier: sensitive]

Test-only, and passing on `2710a89ae`. Tasks 6–8 must keep these green.

TasksPage needs no new pin: `TasksPage.test.tsx:241-272`, `:870-898`, `:920-935` and `:978-1001` already pin its names, state, order, the closed rows and "Show N paused" focus.

**Files:**
- Modify: `packages/channel-web/src/components/workspace/__tests__/TaskUpdates.test.tsx`
- Modify: `packages/channel-web/src/components/workspace/__tests__/AgentRail.test.tsx` (its `AgentSettings — "Granted by you"` describe, `:737`)
- Modify: `packages/channel-web/src/components/admin/__tests__/ModelPanes.test.tsx`
- Modify: `packages/channel-web/src/components/workspace/__tests__/LearnedInChat.test.tsx`

- [ ] **Step 1: Write the pins.**
  - **TaskUpdates**, on the fixtures of `:399` and `:135`:
    - `it('"N earlier" mounts its list only while open, inside the box aria-controls names')`:
      - `'2 earlier'` has `aria-expanded="false"`, and `queryByRole('list', { name: 'Earlier updates' })` is null;
      - click it: the list is present, and `document.getElementById(button.getAttribute('aria-controls')!)!.contains(list)` is true;
      - click again: the list is null.
    - `it('a quiet fold mounts its check-ins only while open')`: the same for `'5 earlier check-ins, all on track'` and the list named `'Earlier check-ins'`.
  - **AgentRail**, in the `AgentSettings — "Granted by you"` describe, on its `siteGrant()` fixture (`:738-746`, the grant `api.linear.app`):
    - `it('"Granted by you" starts closed inside a heading, and mounts its grants only while open')`:
      - `const toggle = await screen.findByRole('button', { name: /Granted by you/ })`;
      - `aria-expanded` is `'false'`, and `toggle.closest('h1,h2,h3,h4,h5,h6')` is not null;
      - `screen.queryByText('api.linear.app')` is null until a click, then present, and null again after a second click.
  - **ModelPanes**, on the fixture of `:65`:
    - `it('a provider group starts open, and its models unmount when it is collapsed')`:
      - `/Anthropic/` has `aria-expanded="true"`, and one of its model checkboxes is present;
      - click: `aria-expanded="false"`, and that checkbox is gone.
  - **LearnedInChat**, on the fixture of `:216`:
    - `it('the status line shows while closed, outside the toggle, and sits between it and the content when open')`:
      - push `paused`. `screen.getByText('Memory is paused')` is present, the toggle has `aria-expanded="false"`, and `toggle.contains(status)` is false;
      - click the toggle: `expectDocumentOrder([toggle, status, screen.getByRole('button', { name: LEARNED_PAUSED_ACTION })])`.
- [ ] **Step 2: Run** `pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/TaskUpdates.test.tsx src/components/workspace/__tests__/AgentRail.test.tsx src/components/admin/__tests__/ModelPanes.test.tsx src/components/workspace/__tests__/LearnedInChat.test.tsx`, then tsc. Expected: PASS.
- [ ] **Step 3: Mutation-check** each pin. For example, `forceMount` on TaskUpdates' `CollapsibleContent` turns the fold pin red, and moving LearnedInChat's status `p` after the content turns the order pin red.
- [ ] **Step 4: Commit:** `test(channel-web): pin the collapsibles before they move to Disclosure (S7b-5)`.

### Task 3: The package `Popover` [tier: sensitive]

Popover's focus handling, portal and dismissal are a boundary, and it carries third-party words. `security-checklist`: Task 9.

**Files:**
- Create:
  - `packages/ui/src/components/Popover.tsx`
  - `packages/ui/src/components/Popover.stories.tsx`
  - `packages/ui/src/__tests__/popover.test.tsx`
- Modify:
  - `packages/ui/src/index.ts`
  - `packages/ui/src/tailwind/preset.ts`
  - `packages/ui/src/__tests__/props.test-d.ts`
  - `packages/ui/src/__tests__/ssr.test.tsx`
  - `packages/ui/stories-test/stories.spec.ts`
- Generated: `packages/ui/ui.css` (`gen`). The screenshots come in Task 4's single `stories:update`.

**Interfaces:**
- Produces, from `@project-ax/ui`:

  ```ts
  export interface PopoverProps {
    summary: ReactNode;        // phrasing content only; its text names the trigger
    'aria-label'?: string;     // our words only; must contain the summary's visible words
    children: ReactNode;       // what the dialog shows
  }
  export function Popover(props: PopoverProps): ReactElement;
  ```
- Produces: the class `ax-max-w-popover`.

- [ ] **Step 1: Write the failing unit tests** in `popover.test.tsx` (jsdom), on `disclosure.test.tsx`'s pattern and its `HOSTILE` string. Radix's popper measures with `ResizeObserver`, which jsdom lacks, so stub it in `beforeAll` as `combobox.test.tsx:14-20` does.
  - `it('closed: one button named by its summary, and nothing else rendered')`:
    - `render(<Popover summary={<Text inline>What Linear says it does</Text>}><Text>Finds issues.</Text></Popover>)`;
    - the button named `'What Linear says it does'` has `aria-expanded="false"` and `aria-haspopup="dialog"`;
    - `queryByRole('dialog')` and `queryByText('Finds issues.')` are null.
  - `it('opens on click into a dialog named by its trigger')`:
    - `getByRole('dialog', { name: 'What Linear says it does' })`;
    - `dialog.getAttribute('aria-labelledby') === button.id`, and `button.getAttribute('aria-controls') === dialog.id`;
    - `aria-expanded` is `"true"`.
  - `it('Escape closes it and puts focus back on the trigger')`: `button.focus()`, click, then `fireEvent.keyDown(dialog, { key: 'Escape' })`. The dialog is gone, and `await waitFor(() => expect(button).toHaveFocus())`.
  - `it('the trigger closes it again')`.
  - `it('aria-label names the trigger, and so the dialog')`:
    - `summary={<StatusBadge tone="neutral" size="sm">Costs money</StatusBadge>}` and `aria-label="Costs money — every use makes a paid request. Details."`;
    - the button has that name and `textContent` `'Costs money'`;
    - open: the dialog has the same name.
  - `it('third-party words stay text: no element, and no attribute holds them')`:
    - `HOSTILE` goes into the summary (`<Text inline>{`What ${HOSTILE} says it does`}</Text>`) and into the children;
    - open: no `img` in `document.body`;
    - on the button, the dialog and all their descendants, no attribute value contains `onerror` or `javascript:`.
- [ ] **Step 2: Write the type and SSR tests.**
  - `props.test-d.ts`, `it('Popover takes a summary, children and an aria-label, with no styling knobs, ref or open state')`:
    - `expectTypeOf<P>().not.toHaveProperty` for `className`, `style`, `as`, `ref`, `open` and `onOpenChange`;
    - `@ts-expect-error` for each of those, for a missing `summary`, for missing `children` and for `'data-x'`;
    - accepted: `{ summary, children }` and `{ summary, children, 'aria-label': 'x' }`.
  - `ssr.test.tsx`: `renderToString(<Popover summary={<Text inline>s</Text>}><p>inside</p></Popover>)` contains `aria-expanded="false"` and `aria-haspopup="dialog"`, and contains neither `style=` nor `inside`.
- [ ] **Step 3: Run** `pnpm --filter @project-ax/ui test`. Expected: FAIL, because `Popover` isn't exported.
- [ ] **Step 4: Implement.**
  - **`Popover.tsx`:**
    - `const triggerId = useId()`. `Root` > `Trigger id={triggerId} aria-label={ariaLabel} className={TRIGGER}` > `{summary}`, then `Portal` > `Content align="start" sideOffset={4} aria-labelledby={triggerId} className={CONTENT}` > `{children}`.
    - Uncontrolled and non-modal, as the shadcn popover is today. No `ScrollLock`, no animation.
    - `TRIGGER` = `Disclosure`'s `SUMMARY`, with `ax-p-xs` in place of its `ax-p-none`, plus:
      - `ax-justify-center`, and `ax-min-w-touch md:ax-min-w-none` beside its touch height;
      - `ax-underline ax-decoration-dotted ax-underline-offset-2`.

      This gives at least 24px from md around a 16px icon or a meta line (WCAG 2.5.8), and the touch size below md. The underline reaches direct text only, not into a `StatusBadge`.
    - `CONTENT` = `Menu`'s `CONTENT`, with `ax-max-h-popover ax-max-w-popover` for `ax-max-h-menu ax-max-w-narrow`, and `ax-p-md` for `ax-p-xs`.
    - **The doc comment says:**
      - the summary is phrasing content (`Text inline`, `StatusBadge`, an icon with `Text inline visuallyHidden` words), drawn as given, and nothing from it becomes an attribute;
      - `'aria-label'` is our words only, never a model's, a tool's or a person's, and it must contain the visible words;
      - the dialog is named by its trigger;
      - focus moves into the dialog on open;
      - Escape or a click outside closes it, and Escape returns focus to the trigger;
      - its children aren't rendered while closed.
  - **`preset.ts`:** add `popover: \`min(${v('width-narrow')}, var(--radix-popover-content-available-width))\`` to `maxWidth`, beside `file-chip` and `bubble`. It mirrors `maxHeight.popover`. Radix shifts the content along its trigger's edge, so the available width it reports is the viewport's.
  - **`index.ts`:** `export { Popover, type PopoverProps } from './components/Popover.js';`
  - Run `pnpm --filter @project-ax/ui gen`.
- [ ] **Step 5: Stories** in `Popover.stories.tsx`. Each is axe-clean.
  - `Closed`.
  - `Open` (tag `opens`; the play function clicks the trigger).
  - `Badge` (`opens`): `EffectMark`'s shape, with `'aria-label'`.
  - `Icon` (`opens`): `<Info size={16} aria-hidden="true" />` plus `Text inline visuallyHidden` words.
  - `LongToken` (`opens`, `phone`): a 60-character unbroken `who` in the trigger, and a 120-character unbroken run in the content.
- [ ] **Step 6: Browser tests** in `stories.spec.ts`:
  - `test('components-popover--closed: Tab, Enter, Escape, Space and a click outside')`:
    - Tab focuses the trigger, and its `outline-style` isn't `none`;
    - Enter shows the dialog, and `document.activeElement` is inside it;
    - Escape hides it and focuses the trigger;
    - Space shows it again;
    - a click at the page's corner hides it.
  - `test('components-popover--long-token: wraps at 390 and stays on screen at 320')`:
    - at 390 wide: `document.documentElement.scrollWidth <= innerWidth`, the trigger's `scrollWidth <= clientWidth`, and the open dialog's box sits within `[0, innerWidth]`;
    - then `setViewportSize({ width: 320, height: 700 })`, reopen, and the dialog's box sits within `[0, 320]`.

  To iterate: `pnpm --filter @project-ax/ui build-storybook && pnpm --filter @project-ax/ui exec playwright test -g 'popover--[a-z-]+:'`.
- [ ] **Step 7: Run** `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck`, then the cascade guard. Expected: PASS.
- [ ] **Step 8: Commit:** `feat(ui): Popover — a summary button that opens a small dialog it names (S7b-5)`.

### Task 4: `Disclosure` — controlled `open`, `heading` and `note` [tier: sensitive]

**Files:**
- Modify:
  - `packages/ui/src/components/Disclosure.tsx`
  - `packages/ui/src/components/Disclosure.stories.tsx`
  - `packages/ui/src/__tests__/disclosure.test.tsx`
  - `packages/ui/src/__tests__/props.test-d.ts` (the S7b-2 `open` expectations at `:1170-1190`)
  - `packages/ui/src/__tests__/ssr.test.tsx`
- Generated: `packages/ui/ui.css`, and every new story screenshot for Tasks 3 and 4.

**Interfaces:**
- Produces:

  ```ts
  interface DisclosureBaseProps {
    summary: ReactNode;
    children: ReactNode;
    summaryRef?: Ref<HTMLButtonElement>;
    heading?: boolean;   // the summary button sits in a Heading at the surrounding level
    note?: ReactNode;    // under the summary, open or closed, before the content; not part of the button
  }
  export type DisclosureProps = DisclosureBaseProps &
    ({ open?: never; onOpenChange?: never } | { open: boolean; onOpenChange: (open: boolean) => void });
  ```

- [ ] **Step 1: Write the failing unit tests** in `disclosure.test.tsx`:
  - `it('controlled: open follows the prop, and a click only asks')`:
    - `open={false}` with `onOpenChange={spy}`;
    - a click calls `spy(true)`, and `aria-expanded` stays `'false'` with no content;
    - rerender with `open`: the content is present and `aria-expanded` is `'true'`;
    - a click calls `spy(false)`.
  - `it('heading: the summary button sits in a heading at the level a Heading there gets')`:
    - inside `<Section title="Connectors">`, `getByRole('heading', { level: 3, name: 'Granted by you' })` contains the button named `'Granted by you'`;
    - with no `Section`, the level is 2.
  - `it('note: shown open or closed, after the summary and before the content, outside the button')`:
    - `note={<p role="status">Memory is paused</p>}`;
    - while closed, the status is present and `button.contains(status)` is false;
    - once open, `button.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING` and `status.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING` are both truthy.
  - `it('a hostile note stays text')`: `HOSTILE` in the note. No `img`, and no attribute holds `onerror`.
- [ ] **Step 2: Type and SSR tests.**
  - `props.test-d.ts`:
    - drop `not.toHaveProperty('open')` and the "it opens itself" `@ts-expect-error`;
    - `@ts-expect-error` for `open` without `onOpenChange`, for `onOpenChange` without `open`, and for `defaultOpen`;
    - accepted: both together, `heading: true`, and `note`;
    - keep the `className`, `style`, `as`, `ref` and `'data-memory-heading'` errors.
  - `ssr.test.tsx`:
    - `heading` + `note` closed: the output contains `<h2` and the note's text, and contains neither `inside` nor `style=`;
    - `open` + `onOpenChange` open: the output contains `inside` and `aria-expanded="true"`, and no `style=`.

    If Radix writes a `style` on open content on the server, stop. Log it in the shard and ask before working around it.
- [ ] **Step 3: Run** `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck`. Expected: FAIL.
- [ ] **Step 4: Implement.**
  - Use the internal state only when `open === undefined`, and call `onOpenChange` on every change. The chevron reads the resolved state.
  - With `heading`, wrap the trigger in `<Heading>`.
  - Render `note` between the trigger and `Collapsible.Content`.
  - Update the doc comment (open state, `heading`, `note`). Keep "children are rendered only while open".
- [ ] **Step 5: Stories.**
  - `WithHeading` (`expands`, inside a `Section title="Connectors"`).
  - `WithNote` (closed, with a one-line note).
- [ ] **Step 6: Run** `gen`, the unit and type suites, `-g 'disclosure--[a-z-]+:'` and the cascade guard. Expected: PASS.
- [ ] **Step 7: Screenshots, once for Tasks 3 and 4:** `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm --filter @project-ax/ui stories:update` (about 30 minutes).
  - `git status packages/ui` shows new PNGs for the five Popover stories and the two new Disclosure stories, and no other changed PNG.
  - An old screenshot that changed is a finding. Explain it or fix it.
- [ ] **Step 8:** `pnpm --filter @project-ax/ui build`.
- [ ] **Step 9: Commit:** `feat(ui): Disclosure — controlled open, a heading and a note (S7b-5)`, with the screenshots.

### Task 5: The rail's and the connector form's popovers on `Popover`; one `TheirDescription` [tier: sensitive]

This task moves third-party text and removes an attribute sink. `security-checklist`: Task 9.

**Files:**
- Modify:
  - `packages/channel-web/src/components/workspace/bits.tsx`
  - `packages/channel-web/src/components/settings/ConnectorToolPermissions.tsx`
- Test:
  - `packages/channel-web/src/components/workspace/__tests__/AgentRail.test.tsx`
  - `packages/channel-web/src/components/settings/__tests__/RemoteMcpConnectorForm.test.tsx`

**Interfaces:**
- Consumes: `Popover` (Task 3), and `attributesHolding` (Task 1).
- Produces, exported from `bits.tsx`:

  ```ts
  export function TheirDescription(props: {
    who: string;           // whose words; the caller fences or clamps it
    description: string;   // their words, as given
    tool?: string;         // set: an Info icon trigger named "What {who} says {tool} does"
    hold?: boolean;        // set: the rail's "the only parts we can vouch for…" clause
  }): ReactElement;
  ```

- [ ] **Step 1: Write the failing tests.** These are the deliberate changes.
  - **RemoteMcpConnectorForm:**
    - `it('the description trigger holds no connector or tool name in an attribute')`: `attributesHolding(trigger, 'Linear')` and `attributesHolding(trigger, 'Search issues')` are `[]`. It fails today on `aria-label`.
    - `it('its popover is a dialog named by its trigger')`: `findByRole('dialog', { name: 'What Linear says Search issues does' })`.
    - `it('a description keeps its line breaks')`: the description is `'Finds issues.\nAlso lists them.'`, and the element holding it has class `ax-whitespace-pre-wrap`.
  - **AgentRail:**
    - the dialog is named `'What linear says it does'`;
    - on the fixture of `:461-477`, the effect's dialog is named like its trigger: `findByRole('dialog', { name: /^Costs money.*Details\.$/ })`.
- [ ] **Step 2: Run** Task 1's command. Expected: these new tests FAIL. Task 1's pins PASS.
- [ ] **Step 3: Implement `TheirDescription`** in bits.tsx on `Popover`.
  - **The trigger:**
    - without `tool`: `` summary={`What ${who} says it does`} ``;
    - with `tool`: `summary={<><Info size={16} aria-hidden="true" /><Text inline visuallyHidden>{`What ${who} says ${tool} does`}</Text></>}`.
  - **The dialog's children** are a `Stack gap="sm"` holding, in this order:
    - `<Text role="meta">{who} describes this tool as:</Text>`;
    - `<Text visuallyHidden>This description was written by {who}, not by us, and we have not checked it.</Text>`;
    - `<InsetBlock><Text wrap="lines">{description}</Text></InsetBlock>`;
    - `<Text role="meta">` with exactly:
      - `hold === undefined`: "Those are their words, not ours. We haven't checked them."
      - otherwise: "Those are their words, not ours. We haven't checked them — the only parts we can vouch for are the tool's name and whether {hold ? 'it has to ask you first' : 'it can run on its own'}."
  - Keep the existing doc comment's argument (the attack this affordance exists to lose), and add the `tool` and `hold` forms.
- [ ] **Step 4: Move the callers.**
  - **PermissionLine:** `<TheirDescription who={row.theirName ?? 'somewhere else'} description={row.theirDescription} hold={row.verdict === 'hold'} />`, inside the existing `row.theirDescription !== null` guard.
  - **EffectMark:** `<Popover summary={<StatusBadge tone="neutral" size="sm">{d.label}</StatusBadge>} aria-label={`${d.srLabel} Details.`}><Text role="meta">{d.detail}</Text></Popover>`.
    - Keep its doc comment's D5/D6 and neutral-tone reasoning, reworded for the package trigger.
    - Say the label is our copy from `EFFECT_DISCLOSURES`.
  - **bits' two raw `code`** (`:243`, `:339`): `<Text role="code" inline>`. The comment at `:252` keeps its point ("an empty code block").
  - **bits imports:** drop `@/components/ui/popover`.
  - **ConnectorToolPermissions:**
    - delete its `TheirDescription`, and import bits';
    - `ToolRow` renders `<TheirDescription who={connectorName} tool={title} description={clampDescription(tool.description)} />` in the same place in `trailing`;
    - drop the now-unused imports (`Popover*`, `Info`, `Button`).
- [ ] **Step 5: Run** these, then tsc. Expected: PASS.

  ```bash
  pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/AgentRail.test.tsx src/components/settings/__tests__ src/components/workspace/__tests__/ConnectorsTab.test.tsx src/components/workspace/__tests__/ConnectorDetails.test.tsx src/__tests__/server/effect-mirror-drift.test.ts
  ```
- [ ] **Step 6: Lint-clean check** on bits.tsx and ConnectorToolPermissions.tsx. The counts drop by Appendix A's amounts (bits: 52 → 38, ConnectorToolPermissions: 16 → 11).
- [ ] **Step 7: Commit:** `feat(channel-web): the rail's and the connector form's descriptions on the package Popover, as one TheirDescription (S7b-5)`.

### Task 6: TaskUpdates and TasksPage on `Disclosure` [tier: sensitive]

**Files:**
- Modify:
  - `packages/channel-web/src/components/workspace/TaskUpdates.tsx`
  - `packages/channel-web/src/components/workspace/TasksPage.tsx`

**Interfaces:**
- Consumes: `Disclosure` (Task 4).

- [ ] **Step 1: TaskUpdates.**
  - **"N earlier"** becomes `<Disclosure summary={collapsed ? `${restCount} ${restCount === 1 ? 'check-in' : 'check-ins'}` : `${restCount} earlier`}><Entries label="Earlier updates" … /></Disclosure>`.
    - It is uncontrolled, and the `History` icon goes.
    - `restId`, the `open` state and the raw `div` go.
  - **`Fold`** becomes `<Disclosure summary={`${updates.length} earlier check-ins, all on track`}><Timeline label="Earlier check-ins">…</Timeline></Disclosure>`, inside its `li`.
- [ ] **Step 2: TasksPage `RowsToggle`.**
  - `<Disclosure open={open} onOpenChange={onOpenChange} summaryRef={triggerRef} summary={…}>`, where the summary is `<><StatusMark tone={STATE_TONE[state]} />{`${count} ${word}`}<Text inline visuallyHidden>{` ${noun}`}</Text></>`.
  - The content is `TaskList`, unchanged.
  - `DoneToggle` and "Show N paused" don't change.
- [ ] **Step 3: Drop the shadcn imports** in both files: `Collapsible*`, and `Button` / `cn` / `ChevronRight` / `ChevronDown` / `History` where nothing else uses them.
- [ ] **Step 4: Run** `pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/Task*.test.tsx src/components/workspace/__tests__/TodayView*.test.tsx`, then tsc. Expected: PASS, including Task 2's TaskUpdates pins.
- [ ] **Step 5: Lint-clean check** on both files. TaskUpdates prints 1 (was 4), and TasksPage prints 11 (was 13).
- [ ] **Step 6: Commit:** `feat(channel-web): task updates and the paused/done toggles on Disclosure (S7b-5)`.

### Task 7: ConnectorsTab's "Granted by you" and ModelCatalogPane's providers on `Disclosure` [tier: sensitive]

**Files:**
- Modify:
  - `packages/channel-web/src/components/workspace/ConnectorsTab.tsx`
  - `packages/channel-web/src/components/admin/ModelCatalogPane.tsx`

**Interfaces:**
- Consumes: `Disclosure` (Task 4).

- [ ] **Step 1: ConnectorsTab.**
  - `<Disclosure heading summary={<>{rail?.grants.shared === true ? 'Granted by you and your team' : 'Granted by you'}{grantCount !== null && <Text inline>{grantCount}</Text>}</>}><Grants … /></Disclosure>`.
  - The `Heading` wrapper goes, because `heading` draws it.
  - `toggle.textContent` stays `'Granted by you1'` and `'Granted by you2'` (`ConnectorDetails.test.tsx:706`, `:771`): the count follows the words with no space.
- [ ] **Step 2: ModelCatalogPane.**
  - Each provider becomes `<Disclosure key={p.id} open={open} onOpenChange={…the existing setCollapsed updater…} summary={<>{p.name}<Text inline role="meta">{`(${p.models.length})`}</Text></>}>`. The text stays `{name}({count})`.
  - The content goes in a `Stack gap="sm"` (was `mt-2 flex flex-col gap-2`). `open = filtering || !collapsed.has(p.id)` stays.
- [ ] **Step 3: Drop the shadcn `Collapsible` imports,** and the chevrons and `Button` where nothing else uses them.
- [ ] **Step 4: Run** these, then tsc. Expected: PASS, including Task 2's pins and the `h3` outline.

  ```bash
  pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/ConnectorsTab.test.tsx src/components/workspace/__tests__/ConnectorDetails.test.tsx src/components/workspace/__tests__/AgentViewHeadings.test.tsx src/components/workspace/__tests__/AgentRail.test.tsx src/components/admin/__tests__/ModelPanes.test.tsx src/components/admin/__tests__/ModelsTab.test.tsx
  ```
- [ ] **Step 5: Lint-clean check.** ConnectorsTab prints 29 (was 33), and ModelCatalogPane prints 6 (was 8).
- [ ] **Step 6: Commit:** `feat(channel-web): "Granted by you" and the model catalog's providers on Disclosure (S7b-5)`.

### Task 8: LearnedInChat on `Disclosure` [tier: sensitive]

**Files:**
- Modify: `packages/channel-web/src/components/workspace/LearnedInChat.tsx`

**Interfaces:**
- Consumes: `Disclosure` (Task 4), and `useMemoryReceipt`'s `heading` option (`MemoryCorrection.tsx:450-455`).

- [ ] **Step 1: Move the block.**
  - Add `const titleRef = useRef<HTMLButtonElement>(null)`, and pass `heading: titleRef` to the `useMemoryReceipt` call at `:125`.
  - `<Disclosure open={open} onOpenChange={setOpen} summaryRef={titleRef} summary={…} note={…}>`:
    - `summary` = `<><Text inline id="learned-in-chat-title">{LEARNED_TITLE}</Text>{memory.status === 'ready' && <Text inline role="meta">{`· ${memory.rows.length}`}</Text>}{unseen > 0 && <StatusBadge tone="neutral">{learnedNewBadge(unseen)}</StatusBadge>}</>`;
    - `note` = `summary !== null ? <p role="status" …>{summary}</p> : undefined`. It is the same raw `p`, moved, so it stays frozen.
  - The content goes in `Stack gap="sm"`: the helper text, `Body` and "See all", unchanged.
  - `memoryHeadingLanding` and its import leave this file. FactsMemory keeps them.
  - The empty-panel branch (`:203-215`) doesn't change.
- [ ] **Step 2: Run** these, then tsc. Expected: PASS, including:
  - Task 2's status-line pin;
  - `:256` (the panel starts open);
  - `:784-811` (focus waits on the toggle after the receipt runs out and after the final Forget).

  ```bash
  pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/LearnedInChat.test.tsx src/components/workspace/__tests__/AgentViewLearned.test.tsx src/components/workspace/__tests__/memory-copy.test.tsx src/components/workspace/__tests__/FactsMemory.test.tsx
  ```
- [ ] **Step 3: Lint-clean check.** It prints 20 (was 23).
- [ ] **Step 4: Commit:** `feat(channel-web): "Learned in this chat" on Disclosure, with its status line as the note (S7b-5)`.

### Task 9: Prune, census, and the `security-checklist` [tier: sensitive]

This task writes one-way ratchet state.

**Files:** `eslint-suppressions.json` (pruned only).

- [ ] **Step 1: Rebase check.**
- [ ] **Step 2: Prune.** `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - `git diff eslint-suppressions.json` only lowers counts or deletes entries.
  - `pnpm lint` passes.
- [ ] **Step 3: Run the census** (Appendix A). Expect Appendix A's "after" column. Any other number needs a line in the PR body saying why.
- [ ] **Step 4: Commit:** `chore(channel-web): suppressions pruned after the Popover and Disclosure moves (S7b-5)`. Then check that the ratchet prints `ui-suppressions-ratchet: ok`.
- [ ] **Step 5: Walk the `security-checklist`.** Invoke the skill. Save the note to `~/ax-ui-eval/s7b-before-after/s7b-5/security-note.md` (local only); it goes into the PR body.
  - **Sandbox escape:** N/A. No frame, IPC, URL, process, file path or sandbox code changes.
  - **Prompt injection and untrusted text:**
    - **Third-party text moved:** an MCP server's id (`theirName`) and its tool descriptions; a connector's name and its tools' titles and descriptions; model and provider names; memories; task updates.
    - All of it renders as React text nodes, pinned in Tasks 1, 3 and 5.
    - **One attribute sink is removed:** ConnectorToolPermissions' `aria-label` with the connector's and the tool's names.
    - The new `aria-labelledby` points at an id we generate. The name it yields is computed from text nodes.
    - `EffectMark`'s `aria-label` is our copy, keyed by a closed enum.
    - **Still there (follow-up):** the `ToggleGroup`'s `aria-label={`Permission for ${title}`}`.
  - **Focus and dismissal:**
    - The popover is non-modal, as the shadcn one was.
    - Focus moves in on open. Escape returns it to the trigger, and a click outside closes without stealing focus.
    - Nothing traps focus, and nothing locks scroll.
    - The portal mounts only while open.
  - **Supply chain:** `git diff origin/main -- pnpm-lock.yaml '**/package.json'` is empty. Both Radix packages are already `packages/ui` dependencies.

### Task 10: S7b-5 before/after walk [tier: integration]

**Files:**
- Output: `~/ax-ui-eval/s7b-before-after/s7b-5/REPORT.md`, plus screenshots and JSON. Local only, never committed.

The walk compares function, not look. Quote this at the top of the report and judge by it:

> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

**Safety, for every step:**
- Every `kubectl` call carries `--context kind-ax-next-dev`. The default context is GKE prod.
- Bound every node or Playwright run with `timeout` (for example `timeout 600 node w1.mjs`).
- Write down the PID of everything you start: the port-forward and the two `vite preview`s. Kill only those PIDs.
- **Nothing writes to the server.** Stub every write a step needs in the browser: a memory Fix/Forget/Undo, a grant revoke. The harness's route guard blocks any other non-GET under `/api`, `/auth`, `/admin` or `/settings`. Never press a Save. After each script, `blockedWrites` is empty or lists only writes the step expects.
- Scrub the cookie from every saved log and JSON.

- [ ] **Step 1: Harness.** Copy S7b-4's (`~/ax-ui-eval/s7b-before-after/s7b-4/`):
  - `lib.mjs` (`newPage({ stubs, rewrites })`, the route guard, `blockedWrites`): change `D`, `PORTS` and the port;
  - `probe.mjs` (`cookie()`), `kube.sh` (`psq`) and `build.sh`;
  - `fx4.mjs`, as the pattern for a stateful fixture.

  Then:
  - Port-forward `svc/ax-next-host` 9090 to local port 19099.
  - Create the "before" worktree at `~/dev/ai/ax-next-ui-s7b-5-before` from `git merge-base HEAD origin/main`.
  - Build both. Serve before on :5299 and after on :5300 with `AX_BACKEND_URL=http://localhost:19099`. If a port is taken, pick another one and write it down.
  - Log in as the bootstrap admin, owner of Default Agent `agt_l4Zng-wsTGj9BD9kZeCqKw`:
    - mint the session row `sess_s7b_5_walk_<hex>`, following `reference_headless_authed_chat_kind.md`;
    - write down the row id.
  - Capture light and dark, at 1440 and 390. Don't wait for `networkidle`.
- [ ] **Step 2: Write `fx5.mjs`.** Its rewrites append fixture rows to real GETs, with shapes copied from the unit-test fixtures named below:
  - **`GET /api/workspace/agents/:id/rail`** (AgentRail.test.tsx):
    - a mechanical row with `theirName: WHO60` (`'w'.repeat(60)`) and `theirDescription: `${HOSTILE}\n${TOK120}``, verdict `hold`;
    - a described row with `effect: ['spends', 'outward']`;
    - one own grant.
  - **The connector inventory GET** the connector form reads (RemoteMcpConnectorForm.test.tsx `inventory()`): a tool titled `TOK60` with a two-line hostile description. Stub the connector list too if the cluster has no remote MCP connector.
  - **The tasks list GET** (TasksPage.test.tsx): two paused rows and two done rows, with nothing running.
  - **A task's detail GET** (TaskUpdates.test.tsx): six updates, three of them quiet on-track, plus a Done task.
  - **The model catalog GET** ModelCatalogPane's parent reads (ModelPanes.test.tsx): a provider named `TOK60`, and a model label of 60 characters.
  - **The memory recall GET** LearnedInChat reads (LearnedInChat.test.tsx): two statements, one with a hostile value.
- [ ] **Step 3: Walk each state in both builds.** Check the S7b plan's base checklist (`:243-256`) as a smoke: none of its files change here, so any difference there is a finding. Then:
  - **W1. The rail's "What it may do alone", at 1440 and 390:**
    - the trigger "What {WHO60} says it does" wraps, and nothing scrolls sideways (`document.documentElement.scrollWidth === innerWidth`);
    - opened, the dialog's text order is attribution, hidden line, quote, closing with "it has to ask you first";
    - the open dialog sits inside the viewport at 390, and at 320;
    - each effect badge opens its detail; its name ends "Details." and its text is the label;
    - "Granted by you" is an `h3` holding a closed button, its count follows, and its grants show only once open.
  - **W2. The connector form's tool list:**
    - Tab order in a row: the description trigger, then the three verdict toggles;
    - the trigger's name is "What {connector} says {TOK60} does";
    - attributes on the trigger holding the connector name or `TOK60`: before, `aria-label`; after, none;
    - opened, the description keeps its line break;
    - the row doesn't scroll sideways at 390.
  - **W3. Tasks:**
    - "Show 2 paused" opens the paused toggle, the link goes, and focus is on "2 paused tasks";
    - the done toggle starts closed;
    - each toggle opens and closes with Enter and Space, and its rows exist only while open.
  - **W4. A task's updates:**
    - "N earlier" and the quiet fold open in place, and their names are unchanged;
    - a Done task's list is behind "N check-ins".
  - **W5. Admin → Models:**
    - every provider starts open, and one collapses;
    - typing a filter that matches it opens it again, and clearing the filter closes it;
    - `TOK60` wraps at 390.
  - **W6. "Learned in this chat":**
    - inline it starts closed; in the Memory side panel it starts open;
    - its count and "N new" badge show;
    - Fix a memory with the write stubbed: the receipt shows in the block (S3 follow-ups `:232`);
    - let it run out while focused: focus waits on the toggle.
    - If the paused status can't be produced, mark it "not exercised" and cite Task 2's pin.
  - **W7. TodayTaskGroup's Reply** (not moved): the same in both builds.
  - **W8. Keyboard, on every popover and disclosure above:**
    - Enter and Space open;
    - Escape closes a popover and focus returns to its trigger;
    - a click outside closes a popover, and focus stays where the click put it.
  - **W9. Hostile text** in every field the fixtures fill:
    - it shows literally;
    - no `img`, `script`, `[src]` or `[style]` appears in the moved parts;
    - no attribute in them holds the strings (except the ToggleGroup's known `aria-label`, which is a follow-up).
- [ ] **Step 4: Write the report.**
  - Give each surface a table of behaviour, verdict (same, look-only, better or lost) and evidence.
  - Fix any "lost" finding in its own commit, with a test, and walk that surface again.
  - **Expected look-only:**
    - the summaries are quiet meta text, with the chevron after the words (it was before them, rotating);
    - no full-width row buttons;
    - the popover surface and padding;
    - the trigger's padding and touch height;
    - the badge trigger's ring shape;
    - the "Granted by you" count is not tabular;
    - TaskUpdates' "N earlier" loses its clock icon;
    - LearnedInChat's toggle shows its ring on keyboard focus only.
  - **Expected better (deliberate):**
    - the connector form's trigger holds no third-party name in an attribute;
    - every popover dialog has a name.
- [ ] **Step 5: Clean up.**
  - Delete the minted session row: `psq "DELETE FROM auth_better_v1_sessions WHERE id='<id>'"`.
  - Kill only your own PIDs, and check that nothing still listens on 5299, 5300 or 19099.
  - Remove the "before" worktree with `git worktree remove`.

### Task 11: Docs, stale lines, gate and PR [tier: mechanical]

**Files:** all modify.

- **The roadmap's S7b row** (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:54`):
  - After "**S7b-4 merged** (…)", add " **S7b-5 built** (`Popover`; `Disclosure` gains controlled `open`, `heading` and `note`; the rail's and the connector form's descriptions are one `TheirDescription`, with no third-party name in an attribute; TaskUpdates, TasksPage, "Granted by you", the model catalog and "Learned in this chat" on `Disclosure`; TodayTaskGroup's toggle stays, as it isn't a disclosure)".
  - On `:26`, "(S7b-2 to S7b-4 switched nothing on); the steps after S7b-4" becomes "(S7b-2 to S7b-5 switched nothing on); the steps after S7b-5". S7b-5 switches nothing on.
- **The spec** (`docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`):
  - §5.4 `:230`: after the `Disclosure` entry, add "`Popover` (a summary button that opens a small dialog of words, named by its trigger; nothing from the summary becomes an attribute)".
  - `:210`, the `Section` row: after `collapsible?`, add "(not built: a disclosure that heads its part of the page is `Disclosure heading`, S7b-5)".
  - §6.4 item 7 (`:424`): append "S7b-5 shipped `Popover` and gave `Disclosure` a controlled `open`, a `heading` and a `note`."
- **The follow-ups** (`docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`):
  - mark `:222` done in S7b-5;
  - mark `:232` with the walk's W6 result;
  - **add an "S7b-5 follow-ups" section** at the end:
    - **TodayTaskGroup's Reply / Not yet.** It isn't a disclosure. The recipe that reproduces today exactly: package `Button` gains `aria-expanded`/`aria-controls` (as `IconButton` has), `TaskReplyBox` takes an `id` for its `Form`, and the box gets `formHidden={!open}` in both modes. TaskPage's Reopen and Not yet share the shape. Do it with the block move (`:50`), or in S8.
    - **ConnectorToolPermissions' `ToggleGroup` `aria-label={`Permission for ${title}`}`** puts a tool's title in an attribute. Use a package `RadioGroup` or hidden words (S6b, with RemoteMcpConnectorForm).
    - **The rail's trust line** (`bits.tsx` PermissionLine/GrantLine raw rows) holds a long `who` at its min-content width. The row moves to package parts (S8), along with the rest of bits.tsx.
    - **Combobox and Menu** cap at `ax-max-w-narrow` (360px), wider than a 320px viewport. `ax-max-w-popover` fits.
    - **`icon-button-triggers.test.tsx`** moves to the package Popover when TaskFinishDate does (S6b).
    - **The bans still waiting:** the shadcn `popover` (S6b), the shadcn `collapsible` (S6b plus TodayTaskGroup) and raw `code` (SkillsAppStore and AgentSlackBot in S8, LegacyConnectorEditDialog in S6b, admin/SlackTab in S8).
    - Any "lost" or "look-only" items from the walk.
- **`CLAUDE.md` invariant #6:** add `Popover` to the list of package components, as S7b-3 added `Announcer` (`grep -n "Announcer" CLAUDE.md`). The exception reads "(all but `Collapsible` and `Popover`, which still have callers)".
- **`DESIGN.md`:** run `grep -n -i "popover\|disclosure\|collapsible" DESIGN.md`. Change nothing unless a line describes something S7b-5 changed.

- [ ] **Step 1: Make the edits.** Then `grep -rn "S7b-5" docs CLAUDE.md` shows no line that still says TodayTaskGroup moves to `Disclosure`, apart from history in the S7b plan.
- [ ] **Step 2: Rebase check,** then run the pre-PR gate:

  ```bash
  pnpm build
  DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts
  pnpm lint
  pnpm --filter @ax/channel-web exec tsc --build
  node scripts/ui-suppressions-ratchet.mjs origin/main
  ```

  - Docker-backed packages queue for container slots under `pnpm -r` load. Rerun any failing package alone: `pnpm -r --workspace-concurrency=1 --filter <pkg> run test` (for routines, add `-- --maxWorkers=2`). Only a failure that repeats alone counts.
  - Everything passes. Run the Appendix A census again for the PR body.
- [ ] **Step 3: Open the PR.**
  - **Title:** `(ds) @project-ax/ui S7b-5: Popover, and the remaining collapsibles — one TheirDescription and the effect badges on a package Popover; task updates, the task toggles, "Granted by you", the model catalog and "Learned in this chat" on Disclosure`.
  - **Body:** the S7b plan's Appendix B (`:870-887`), with:
    - the directive quoted verbatim at the top;
    - "Reviewers: compare function, not look. A look-only difference is at most Minor.";
    - "What ships": `Popover`, the three `Disclosure` additions, and the moved callers;
    - **the deliberate changes** (Review Focus 2);
    - **the premise corrected:** TodayTaskGroup isn't a disclosure, and stays;
    - "Lint: no widening", with the remaining callers;
    - both censuses;
    - the security note;
    - the walk's counts;
    - the follow-ups;
    - "Boundary review: none — no hook changes."
- [ ] **Step 4: Watch code scanning.** If the CodeQL rollup fails while every Analyze job is green, a new alert was raised. Look it up with `gh api repos/{owner}/{repo}/code-scanning/alerts?ref=<branch>` and fix the code. Never dismiss the alert.

---

## Appendix A: S7b-5 census

Run it before Task 1 and after Task 9, from the worktree root. Paste both outputs into the PR body.

```bash
node -e '
const s = require("./eslint-suppressions.json");
const tot = {};
for (const rules of Object.values(s)) for (const [r, v] of Object.entries(rules)) tot[r] = (tot[r] || 0) + v.count;
console.log("TOTAL", JSON.stringify(tot));
for (const f of process.argv.slice(1)) {
  const r = s["packages/channel-web/src/" + f];
  console.log(f, r ? Object.entries(r).map(([n, v]) => n.replace("ax-ui/", "") + "=" + v.count).join(" ") : "clean");
}' components/workspace/bits.tsx components/settings/ConnectorToolPermissions.tsx components/workspace/TaskUpdates.tsx \
   components/workspace/TasksPage.tsx components/workspace/ConnectorsTab.tsx components/admin/ModelCatalogPane.tsx \
   components/workspace/LearnedInChat.tsx components/workspace/TodayTaskGroup.tsx components/workspace/TaskReplyBox.tsx

# Files on the shadcn collapsible: 12 before, 7 after (six S6b editors and TodayTaskGroup).
grep -rl "@/components/ui/collapsible" packages/channel-web/src | wc -l
# Source files on the shadcn popover: 4 before, 2 after (TaskForm, TaskFinishDate).
grep -rl "@/components/ui/popover" packages/channel-web/src --include='*.tsx' | grep -v __tests__ | wc -l
# Raw code elements: 8 before, 6 after.
grep -rn "<code className" packages/channel-web/src --include='*.tsx' | grep -v __tests__ | wc -l
```

Measured on `2710a89ae` while planning, and the expected "after", predicted from the per-line lint of each file. Counts are arbitrary / classname / raw.

| File | Before | After |
|---|---|---|
| bits | 14 / 18 / 20 | 9 / 11 / 18 |
| ConnectorToolPermissions | 0 / 9 / 7 | 0 / 6 / 5 |
| TaskUpdates | 2 / 0 / 2 | 0 / 0 / 1 |
| TasksPage | 3 / 1 / 9 | 2 / 1 / 8 |
| ConnectorsTab | 10 / 11 / 12 | 8 / 10 / 11 |
| ModelCatalogPane | 0 / 3 / 5 | 0 / 2 / 4 |
| LearnedInChat | 6 / 6 / 11 | 6 / 5 / 9 |
| TodayTaskGroup | 6 / 12 / 13 | unchanged |
| TaskReplyBox | 1 / 1 / 1 | unchanged |
| **TOTAL** | `{"ax-ui/no-classname":341,"ax-ui/no-raw-elements":423,"ax-ui/composites-only-preset":1,"ax-ui/no-arbitrary-values":140}` | `{"ax-ui/no-classname":328,"ax-ui/no-raw-elements":413,"ax-ui/composites-only-preset":1,"ax-ui/no-arbitrary-values":130}` |

If main moved, subtract 13, 10 and 10 from the new base's classname, raw and arbitrary totals instead.

## Appendix B: for S6b and later

- **The package `Popover` draws its own trigger.** S6b's TaskFinishDate and TaskForm need:
  - controlled `open`;
  - a chip or `IconButton` trigger;
  - `onOpenAutoFocus` that puts focus in an input.

  Add them to `Popover` with those callers. Keep the summary-drawn trigger for words, and keep the dialog named by its trigger.
- **`Disclosure` now has controlled `open`, `heading` and `note`.**
  - S6b's editors (AgentAdvancedLimits relies on unmount-while-closed) should fit as they are.
  - RemoteMcpConnectorForm's local `Disclosure` name will clash with the package's on import.
- **The last ban needs TodayTaskGroup's toggle.** When the shadcn `collapsible` ban lands, TodayTaskGroup must have left it first (the follow-up's recipe).
- **`StatusBadge` copies string children into `title`.** `EffectMark`'s label is ours. Don't put a third party's words in a badge.
