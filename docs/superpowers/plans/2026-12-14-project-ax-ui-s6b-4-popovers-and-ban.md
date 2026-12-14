# S6b-4 — the last popovers, the toggle and the side sheet, then the ban

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** channel-web stops importing the shadcn `dialog`, `sheet`, `popover` and `collapsible` modules, those four files are deleted, and lint bans them.

- Census on main `37d219ab5` (2026-12-14):
  - `dialog`: 0 importers;
  - `collapsible`: 1 (`TodayTaskGroup`);
  - `popover`: 3 (`TaskForm`, `TaskFinishDate`, `components/__tests__/icon-button-triggers.test.tsx`);
  - `sheet`: 1 (`AgentView`'s side panel below `lg`).
- Only `components/ui/__tests__/dialog-focus-restore.test.tsx` imports `dialog` and `sheet` besides that; it goes with them.

**Architecture:**
- The package gains three small things, each used at once:
  - `Button` takes `aria-expanded` and `aria-controls`, as `IconButton` already does (Task 1).
  - `Popover` gains a second form: a caller-supplied trigger element and a controlled `open`. This is the same `trigger: ReactElement` shape `Menu` takes (Task 2).
  - `WorkspacePage`'s `aside` gains `presentation: 'sheet'`. The package draws the panel as a modal sheet at the right edge (Task 3).
- channel-web moves its callers onto them, then Task 4 bans the four modules and deletes the files.

**Tech Stack:** React 19, TypeScript (`exactOptionalPropertyTypes` on), `@project-ax/ui` on Radix, Tailwind via the restricted `ax-` preset, Vitest + Testing Library (jsdom), Storybook 10 + Playwright + axe in the digest-pinned Docker image.

**Spec:** `docs/superpowers/specs/2026-12-11-project-ax-ui-s6b-editing-design.md`, "How it ships" item 4 (S6b-4) and Goals' exit line, under `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` §5.4 and §6.3. Follow-up notes that bind this plan:
- `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`:
  - `:285`: TodayTaskGroup's recipe;
  - `:289`: the trigger test moves;
  - `:290`: the waiting bans;
  - `:295`: the Popover label rule;
  - `:304`: AgentView's sheet needs a package home.

**User directive (binding on every task, review and before/after comparison), verbatim:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

## Calls this plan makes (the spec leaves them to the plan)

1. **TodayTaskGroup's Reply / Not yet is not a disclosure.** Use the S7b-5 recipe (follow-ups `:285`):
   - the package `Button` carries `aria-expanded={open}` and `aria-controls={<the reply form's id>}`;
   - `TaskReplyBox` takes an `id` for its `Form`;
   - the box gets `formHidden={!open}` in both modes, replacing `CollapsibleContent forceMount hidden=…`.

   TaskPage's Reopen and Not yet are left as they are (they use no shadcn module).
2. **The popovers get a controlled, anchored form of the package `Popover`,** not a new component.
   - The props are a union. The existing summary form is unchanged.
   - The new form is `{ trigger, open, onOpenChange, label, initialFocus?, returnFocus?, locked?, children }`, defined in Task 2.
   - Its `label` is our words and names the dialog. It never interpolates a task title, an agent name or any other user- or third-party text (`:295`). TaskForm's chips use `'Agent'`, `'Schedule'`, `'Hours'` and `'Updates'`. TaskFinishDate uses `'Finish date'`.
3. **The side sheet is a presentation of the aside, not a package `Sheet`.**
   - A general sheet would invite the button-only sheets rule 4 removed.
   - The agent view already passes the panel as `aside` on desktop. Below `lg` it will pass the same aside with `presentation: 'sheet'` and `onClose`, instead of rendering a second copy in a shadcn `Sheet`.
   - The caller keeps choosing by its own breakpoint (`compactRail`).
4. **Look-only changes accepted:**
   - The SettingChip pill loses its chevron and its red border when invalid. Its error stays in its description.
   - The finish-date chip becomes a package quiet `Button`.
   - Popover widths come from the preset, not `w-72`/`w-80`.
   - The sheet loses its slide animation.

   Each is function-neutral under the directive.
5. **The four shadcn files are deleted, not just banned,** as S5b-2b deleted `breadcrumb.tsx`. `use-opener-restore.ts` stays: `App.tsx` and two `lib/*-return-focus.ts` modules import it.
6. **Story baselines are generated once, in Task 4,** after every new story exists: `stories:update` in Docker, about 37 minutes. S6b-3c's first CI run failed because its plan left this out.

## Global Constraints

- No new dependencies.
- No `style` prop, no arbitrary Tailwind values, no `className` on raw elements in channel-web. Package internals use the `ax-` preset only.
- `pnpm lint:ui:prune` after removing violations. Stage `eslint-suppressions.json`, never hand-merge it. Totals only go down (`scripts/ui-suppressions-ratchet.mjs`).
- A Popover `label` / `aria-label` is our words only. No task title, agent name, connector or tool text in any attribute.
- Every existing behaviour test stays green. Adapt selectors, never delete an assertion about behaviour. A test that imported a deleted shadcn module moves to the package component that replaced it.
- `tsc -b` (channel-web includes its test files) and `pnpm lint` clean at each task's end.
- Commit trailer on every commit:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01EQRs7YDj3dHzHhA8jhhgFa`
- Never run kubectl. Never edit the root `.claude/memory/*.md` archives; write shards only. No `Memory-Rewrite` trailer.

## Review Focus

1. **A finish-date save in flight.** Escape and a click outside must not close the popover while saving. After Save or Remove date, focus lands on whichever button replaces the old one (chip ↔ "Add a finish date"). A stuck, disabled trigger sends focus to the refusal message (Task 2, pinned by `TaskFinishDate.test.tsx`; add a `locked` test in the package).
2. **A disabled-with-reason `IconButton` as a Popover trigger** is focusable and described, but must not open on click or key (Task 2: the moved `icon-button-triggers` case).
3. **Closing the agent side sheet** by Escape, by its Close button or by a click outside returns focus to the header toggle that opened it. The Memory panel's source link still closes the sheet first (Task 3).
4. **TodayTaskGroup collapsed.** The reply form is hidden, but a sent check-in's status stays outside it and announced. `aria-controls` points at an element that exists in both reply and not-yet modes (Task 1).
5. **A TaskForm chip whose popover holds one radio per agent (a long list)** scrolls inside the popover on a short screen and doesn't push past the viewport (Task 2: package content is capped by `ax-max-h-popover`; add a story).

---

### Task 1: `Button` gains `aria-expanded`/`aria-controls`; TodayTaskGroup off `Collapsible`

**Files:**
- Modify: `packages/ui/src/components/Button.tsx` (props), `packages/ui/src/__tests__/button.test.tsx`, `packages/ui/src/__tests__/props.test-d.ts`
- Modify: `packages/channel-web/src/components/workspace/TaskReplyBox.tsx` (an `id?: string` prop passed to both `Form`s)
- Modify: `packages/channel-web/src/components/workspace/TodayTaskGroup.tsx:59-64,273-375`
- Test: `packages/channel-web/src/components/workspace/__tests__/TodayTaskGroup.test.tsx`

**Interfaces:**
- Produces: `ButtonProps['aria-expanded']?: boolean | undefined`, `ButtonProps['aria-controls']?: string | undefined`, forwarded to the `<button>`.
- Produces: `TaskReplyBox` prop `id?: string | undefined`, set on its `Form` in both the full and compact layouts.

- [ ] **Step 1: Failing tests.**
  - Package: `it('forwards aria-expanded and aria-controls to the button')`. Render `<Button aria-expanded={false} aria-controls="x">Reply</Button>` and expect `aria-expanded="false"` and `aria-controls="x"`. Add a `src/__tests__/props.test-d.ts` line that `aria-expanded` accepts `boolean | undefined`.
  - TodayTaskGroup:
    - `it('Reply is a button that controls the reply form')`: the button `Reply` has `aria-expanded="false"`, and its `aria-controls` names an element in the document. After a click, `aria-expanded="true"`, and the form (`getByRole('form')` or the textbox) is visible.
    - `it('Not yet controls the same box in not-yet mode')`, for a claimed group.
- [ ] **Step 2:** Run `pnpm --filter @project-ax/ui test -- Button` and `pnpm --filter @ax/channel-web test -- TodayTaskGroup`. Expected: the new cases FAIL.
- [ ] **Step 3: Implement.**
  - Add the two props to `ButtonProps`. `ButtonBase` already spreads the rest.
  - In TodayTaskGroup, drop `Collapsible*`, and put the `open` state and the `onOpenChange` logic on the Reply/Not yet `Button`'s `onClick`. Use the package `Button` (`intent="secondary" size="sm"`), keeping `replyTriggerRef`.
  - `TaskReplyBox` gets `id={replyFormId}` (`useId`) and `formHidden={!open}` in both modes. This replaces the old `hidden={boxMode === 'reply' && !open}`. Keep the comment's intent: the single sent status stays outside the hidden form.
  - The wrapping `div` keeps today's layout with existing package parts (`Stack`/`Inline`) where the old classes allow. A `className` on a raw element is a lint error.
- [ ] **Step 4:** Run the same tests and the whole TodayTaskGroup and TaskReplyBox suites, then `pnpm --filter @ax/channel-web exec tsc -b` and `pnpm lint`. Expected: PASS. `rg "ui/collapsible" packages/channel-web/src` prints nothing.
- [ ] **Step 5:** Run `pnpm lint:ui:prune` and stage `eslint-suppressions.json` if it changed. Commit `(ds) S6b-4: Button takes aria-expanded/aria-controls; TodayTaskGroup's Reply toggle off Collapsible`.

### Task 2: the anchored `Popover`; TaskForm and TaskFinishDate on it

**Files:**
- Modify: `packages/ui/src/components/Popover.tsx`, `Popover.stories.tsx`, `packages/ui/src/__tests__/popover.test.tsx`, `packages/ui/src/__tests__/props.test-d.ts`, `packages/ui/stories-test/stories.spec.ts` (only if it lists per-story interaction tests for Popover)
- Modify: `packages/channel-web/src/components/workspace/TaskForm.tsx:53,98-130` (`SettingChip`)
- Modify: `packages/channel-web/src/components/workspace/TaskFinishDate.tsx:46-48,202-287`
- Move: the `IconButton under a PopoverTrigger` cases in `packages/channel-web/src/components/__tests__/icon-button-triggers.test.tsx`, onto the package Popover's anchored form (same assertions)
- Test: `TaskFinishDate.test.tsx`, the TaskForm/RoutineEditor suites that open the chips

**Interfaces:**
- Produces, in `@project-ax/ui`:

  ```ts
  export type PopoverProps = SummaryPopoverProps | AnchoredPopoverProps;
  export interface SummaryPopoverProps { summary: ReactNode; 'aria-label'?: string; children: ReactNode } // unchanged
  export interface AnchoredPopoverProps {
    /** The control that opens it: a package Button or IconButton element. Radix merges aria-haspopup,
     *  aria-expanded, aria-controls, onClick and ref onto it (Menu's trigger contract). */
    trigger: ReactElement;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Our words only; names the dialog. Never a task title, a name or third-party text. */
    label: string;
    /** Focus on open; default: Radix's (the first focusable inside). */
    initialFocus?: RefObject<HTMLElement | null> | undefined;
    /** false: the caller moves focus after closing. Default true (back to the trigger). */
    returnFocus?: boolean | undefined;
    /** While true, Escape and a click outside don't close it (a save in flight). */
    locked?: boolean | undefined;
    children: ReactNode;
  }
  ```
  - The anchored content takes the summary form's `CONTENT` classes, plus a fixed width: the `narrow` token, capped by `ax-max-w-popover` so it fits 320px.
  - It is non-modal, as now, aligned `start`, `sideOffset` 4.
  - A trigger with `aria-disabled` (IconButton's `disabledReason`) must not open it.

- [ ] **Step 1: Failing package tests** (`popover.test.tsx`):
  - `anchored: opens from its trigger and is named by label`: the role `dialog` has the label's name, and the trigger has `aria-expanded="true"`.
  - `anchored: initialFocus is focused on open`.
  - `anchored: returnFocus={false} leaves focus where the caller puts it`: the caller focuses another button in `onOpenChange(false)`, and that button keeps focus.
  - `anchored: locked ignores Escape and an outside pointerdown`: `onOpenChange` is not called.
  - `anchored: an IconButton with disabledReason is a focusable, described trigger that does not open`: moved from channel-web, same assertions.
  - A `src/__tests__/props.test-d.ts` line: `@ts-expect-error` mixing `summary` with `trigger`.
- [ ] **Step 2:** Run `pnpm --filter @project-ax/ui test -- Popover`. Expected: FAIL.
- [ ] **Step 3: Implement the anchored form** in `Popover.tsx`, sharing `CONTENT`. Add stories:
  - `Anchored` (a secondary Button trigger holding a short `Form`);
  - `AnchoredLongList` (a `RadioGroup` of 30 items, which scrolls inside the cap);
  - `AnchoredIconTrigger` (an `IconButton`).
- [ ] **Step 4:** Run `pnpm --filter @project-ax/ui test` and `pnpm --filter @project-ax/ui build`. Expected: PASS.
- [ ] **Step 5: Move the callers.**
  - **`SettingChip`** becomes the anchored `Popover`, with a package `Button` trigger (`intent="secondary" size="sm"`, `icon`, `aria-label={name}`, `aria-describedby`, `disabled`, `ref={buttonRef}`). Its `leading` node and label stay as the button's children. `label` is the chip kind's word (call 2). Drop `scroll`: the cap covers it.
  - **TaskFinishDate:**
    - `open={editing}`, `onOpenChange={(next) => (next ? open() : dismiss())}`;
    - `initialFocus={input}`, `returnFocus={false}`, `locked={saving}`.
    - The trigger is the existing `IconButton`, or the chip as a package `Button intent="quiet" size="sm" icon={CalendarDays}` inside `ChipTip`.
    - Escape is the form's today (`onEscapeKeyDown` prevented). With the package, Escape calls `onOpenChange(false)`, so make `dismiss()` do what the form's Escape does. Keep WHERE FOCUS GOES exactly, as `TaskFinishDate.test.tsx` pins.
    - The `Remove date` and `Cancel` shadcn ghost `Button`s become package `Button intent="quiet"`, since they sit in the same row.
  - **`icon-button-triggers.test.tsx`** keeps its Menu cases and loses the shadcn Popover import.
- [ ] **Step 6:** Run `pnpm --filter @ax/channel-web test -- TaskFinishDate TaskForm RoutineEditor icon-button-triggers TaskEditor`, the whole channel-web suite, `tsc -b` and `pnpm lint`. Expected: PASS. `rg "ui/popover" packages/channel-web/src` prints nothing.
- [ ] **Step 7:** Run `pnpm lint:ui:prune`. Commit in two commits:
  - `(ds) S6b-4: Popover's anchored form (trigger, open, label, initialFocus, returnFocus, locked)`;
  - `(ds) S6b-4: TaskForm's chips and TaskFinishDate on the package Popover`.

### Task 3: the aside's sheet presentation; AgentView off the shadcn `Sheet`

**Files:**
- Modify: `packages/ui/src/internal/page.tsx` (`WorkspaceAside`, the workspace frame), `packages/ui/src/components/WorkspacePage.tsx` (doc comment), `WorkspacePage.stories.tsx`, `src/__tests__/page.test.tsx`, `src/__tests__/props.test-d.ts`
- Modify: `packages/channel-web/src/components/workspace/AgentView.tsx:22,2245-2327`
- Test: `responsive-shell.test.tsx`, `ChatPanelToggles.test.tsx`, `AgentViewLearned.test.tsx`, `AgentRail.test.tsx`, `AgentArtifacts.test.tsx`, as they touch the compact panel

**Interfaces:**
- Produces:

  ```ts
  export type WorkspaceAside = ColumnAside | SheetAside;
  interface AsideBase { label: string; size?: 'default' | 'wide' | undefined; content: ReactNode }
  interface ColumnAside extends AsideBase { presentation?: 'column' | undefined }
  interface SheetAside extends AsideBase {
    presentation: 'sheet';
    /** Escape, a click outside or Close calls it; the caller drops the aside. */
    onClose: () => void;
    /** The content carries its own close control (the artifact viewer): no Close button. */
    ownClose?: boolean | undefined;
  }
  ```

  A sheet aside is:
  - a Radix modal dialog in a portal at the right edge, full height;
  - `default` is the `narrow` width and `wide` is the viewport less 24px. Both are capped by the viewport. Use preset tokens, adding one only if none fits;
  - named `"<label> panel"` (sr-only title), with no description;
  - a quiet `IconButton` "Close" at its top-right unless `ownClose`.

  Focus moves into it on open (Radix default). On close, focus returns to what had it when it opened: capture it in `onOpenAutoFocus`, as `DialogShell` does. No complementary landmark is rendered in sheet mode. The page column stays the first child, so it never remounts (the package's no-remount promise).

- [ ] **Step 1: Failing package tests.**
  - `sheet aside: a dialog named "Memory panel", with Close`.
  - `sheet aside: Escape calls onClose and focus returns to the opener`: open by rendering after focusing a button, then rerender without the aside after `onClose`.
  - `sheet aside: ownClose hides Close`.
  - `sheet aside: no complementary landmark`.
  - `column aside unchanged`.
  - A `src/__tests__/props.test-d.ts` line: `@ts-expect-error` for `presentation: 'sheet'` without `onClose`.
- [ ] **Step 2:** Run `pnpm --filter @project-ax/ui test -- page`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Reuse `AppShell`'s `OVERLAY` look (move the constant to `internal/` if both use it; do not copy it). Add the story `AsideSheet` (phone viewport, open).
- [ ] **Step 4:** Run the package tests and build. Expected: PASS.
- [ ] **Step 5: AgentView.**
  - One `aside` value:
    - `shownPanel === null` → `undefined`;
    - otherwise `{ label, size, content: <AgentRailContent …/> }`, plus `compactRail ? { presentation: 'sheet', onClose: () => setSheetPanel(null), ownClose: wide } : {}`.
  - Delete the `<Sheet>` block and the import.
  - Keep `sheetPanel`/`desktopPanel`, the Memory "seen" effect and the source link's `setSheetPanel(null)` unchanged.
  - Update the comments that say "Sheet" to "sheet aside".
- [ ] **Step 6:** Run the channel-web workspace suites listed above, the whole channel-web suite, `tsc -b` and `pnpm lint`. Expected: PASS. `rg "ui/sheet" packages/channel-web/src --glob '!**/ui/**'` prints nothing.
- [ ] **Step 7:** Run `pnpm lint:ui:prune`. Commit in two commits:
  - `(ds) S6b-4: WorkspacePage aside gains a sheet presentation`;
  - `(ds) S6b-4: the agent view's compact panel is a sheet aside`.

### Task 4: the ban, the deletions, baselines and docs

**Files:**
- Modify: `eslint.config.mjs:366-368`: add `'dialog', 'sheet', 'popover', 'collapsible'` to `uiModules`, and the comment's list gains S6b-4.
- Delete:
  - `packages/channel-web/src/components/ui/{dialog,sheet,popover,collapsible}.tsx`;
  - `components/ui/__tests__/dialog-focus-restore.test.tsx`. The behaviour it pinned now lives in the package's `DialogShell` and the sheet aside, which Tasks 2 and 3 test. Say so in the commit body.
- Modify: `use-opener-restore.ts`'s doc comment, which no longer names Dialog/Sheet as its callers.
- Modify: the eslint-rules test for `no-internal-imports` if it enumerates the modules.
- Add: the story baselines under `packages/ui/stories-test/__screenshots__/`.
- Modify docs:
  - `CLAUDE.md` invariant 6: drop "(all but `Collapsible` and `Popover`, which still have callers)", drop `Sheet` from the shadcn examples, and drop the shadcn `Dialog` remark;
  - the roadmap S6b row: S6b-4 built, with the census (all four at 0);
  - the spec's "How it ships" item 4: built;
  - follow-ups: a `## S6b-4 follow-ups` section, with `:285`, `:289`, `:290`, `:295` and `:304` marked closed by S6b-4;
  - `DESIGN.md` (repo root), where it names these modules;
  - a decisions shard: `target=$(scripts/memory-write-target.sh --shard decisions S6B4-1)` (do not name the variable `path`).

- [ ] **Step 1:** Make the eslint change. Run `pnpm lint`. Expected: PASS (zero importers left after Tasks 1–3).
- [ ] **Step 2:** Delete the files. Run `rg -n "components/ui/(dialog|sheet|popover|collapsible)" packages docs/superpowers/specs CLAUDE.md`. Expected: only historical mentions in docs.
- [ ] **Step 3:** Run `pnpm lint:ui:prune`, `pnpm lint`, `pnpm test:eslint-rules`, `node scripts/ui-suppressions-ratchet.mjs` and channel-web `tsc -b` + test. Expected: PASS.
- [ ] **Step 4: Baselines.**
  - Run `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock timeout 3600 pnpm --filter @project-ax/ui stories:update` (about 37 min).
  - Expected: all stories pass. `git status packages/ui/stories-test/__screenshots__` shows only new PNGs for Task 2's and 3's stories.
  - A changed existing baseline needs a stated reason in the report, or a fix.
- [ ] **Step 5:** Docs and shard. Run `scripts/memory-append-check.sh`. Expected: ok.
- [ ] **Step 6:** Commit in three commits:
  - `(ds) S6b-4: lint bans the shadcn dialog, sheet, popover and collapsible modules; the files are deleted`;
  - `test(ui): S6b-4 story baselines`;
  - `docs: S6b-4 — roadmap, spec, follow-ups, CLAUDE.md, shard`.

### Task 5: the gate (the controller runs it)

- [ ] Run `pnpm build`, `pnpm lint`, `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts` (with `DOCKER_HOST` set), `scripts/memory-append-check.sh` and the ratchet. Rerun any Docker-backed package that fails under parallel load on its own, and record both runs.
- [ ] Write the PR body to `~/ax-ui-eval/s6b-4/pr-body.md`: the directive, a before/after table of function, the calls above, the census and the security note (Popover label rule; no new attribute carries untrusted text). End it with the attribution lines.
