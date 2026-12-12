# `@project-ax/ui` S6b-2 — Saving — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a package `SaveBar` ("Unsaved changes", Discard, Save) that every settings save uses, with the page frame keeping focused controls clear of it. Turn the four "Saved." flashes into toasts. Move every `SheetRow` and the sign-in method sheet onto `ListRow` menus, then delete `SheetRow`. Give the autosave switches `busy`.

**User directive (verbatim). Every reviewer and every walk reads it first, and the PR body quotes it:**

> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

**Architecture:**

- **One bar, owned by the package.** `SaveBar` renders only while `dirty`. It sticks to the bottom of the block it saves: a page body, a `Section` or a `Disclosure`'s content. The caller owns the request, `busy`, the error `Notice` above the bar, and the success toast. Every caller already keeps `saving` to lock its fields or to guard Enter, so that state is legitimate.
- **Focus is never hidden under it (WCAG 2.4.11).** The page frame already keeps `scroll-padding-top` at the sticky header's height. It gains an internal bottom-inset registry: each shown bar reports its height, and the scroller's `scroll-padding-bottom` is the tallest one (technique C43), in desktop and compact alike.
- **Focus is never dropped by it.** Save or Discard removes the bar from under the focused button. When the bar hides and focus was in it (or in a dialog opened from it), focus goes back to the control the person came from. If they had already moved on, nothing moves.
- **Sheets become rows.** Row actions go in a trailing `Menu` behind an `IconButton` named "Actions for {name}" (rule 2; the `AgentConnectors` precedent). What a sheet held to read moves onto the row, or into an inline expand (rule 4). A directory listing is mostly something to read and ends in "Set it up", so it opens in a `FormDialog`, which keeps "Set it up" under the trust note.

**Tech Stack:** React 19 (`ref` is a prop). TypeScript with `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `verbatimModuleSyntax`. Tailwind 3.4 with the restricted `ax-` preset. Radix (already package dependencies). Vitest and Testing Library. Storybook, axe and Playwright in Docker. ESLint bulk suppressions and the CI ratchet. No new dependency.

**Spec:**

- `docs/superpowers/specs/2026-12-11-project-ax-ui-s6b-editing-design.md`: the approved S6b design. S6b-2 is at `:92-98`, the non-goals (autosave switches) at `:52-59`, the binding decisions at `:112-123`, and "Left to each PR's plan" at `:125-133`.
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` §6.3: rules 2, 4, 5 and 6, plus the sign-off paragraph ("a change beyond the rules goes to Needs Input").
- `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:47` (S5b row) and `:50` (S6b row).
- `docs/superpowers/plans/2026-12-11-project-ax-ui-s6b-1-dialogs.md`: this plan's format, and the dialog contract (`FormDialog`, `ConfirmAction`, `onClosed`, focus restore).
- `docs/superpowers/plans/2026-12-09-project-ax-ui-s7b-consent-activity.md:870`: Appendix B, the PR body template.
- Decisions: `.claude/memory/decisions/2026-12-12-S6B2-1.md` (this card) and `2026-12-11-S6B1-1.md`.

**Base:** branch `design/project-ax-ui-s6b-2`, worktree `/Users/vpulim/dev/ai/ax-next-ui-s6b-2`, cut from `origin/main` `1d9714a91` (S6b-1 merged as #1317). `.ax-ds-task` (gitignored) is in the worktree root.

---

## The brief's questions, answered from the code

| Question | Answer |
|---|---|
| A `SettingsPage` slot, or a standalone component? | Standalone `SaveBar`. Five of the eight callers save one section of a page: the storage and usage limits, Instructions, Advanced, and an agent's Skills. AgentForm and AgentSettings hold several independent saves on one page, and a page slot can't serve a section. |
| What does the bar own, and what does the caller own? | **The bar owns:** when it shows, its words, the Discard and Save buttons, the busy look, focus when it hides, and the frame inset. **The caller owns:** the request, `busy`, the error (a `Notice` above the bar), the success toast, and locking its own fields while saving. A bar-owned `onSave(): Promise` wouldn't remove any caller state: the callers still lock fields (the ModelsTab `Fieldset`, the Instructions `TextArea`, the helper-model `Combobox`) and guard Enter (both limits cards). |
| Click or submit? | **Click mode** (`onSave`) for the six callers with no form. **Submit mode** (no `onSave`; Save is `type="submit"`) for the two `Form` callers, StorageLimitsCard and UsageLimitsCard. That way Enter in a field still saves, as their code comment requires. |
| WCAG 2.4.11 (focus not obscured)? | The page frame keeps `scroll-padding-bottom` at the shown bar's height, as it already does with `scroll-padding-top` for the header (`internal/page.tsx:90-107`). This closes S5b-1's "the Models bottom bar can cover a focused control" (PR #1305). Chromium tests check it at 800px and 390px. |
| Where does focus go when Save or Discard removes the bar? | Back to the control the person came from. This includes Save → impact confirm → confirm (ModelsTab). If they had moved on, nothing moves. The algorithm is in Task 1. |
| Is there a navigation guard? | **No new one.** ModelsTab keeps its `beforeunload` (`:96-104`). S6b-3 owns the unsaved-changes guard (design `:102`), and it should cover every `SaveBar` page plus AgentSettings' section switch, which drops a draft today. A package test pins the anti-goal this PR can affect: a compact flip keeps the bar, the field and the draft. |
| Which flashes become toasts? | Four: Advanced "Saved." (`AgentAdvancedLimits.tsx:208`), Instructions "Saved." (`AgentInstructions.tsx:241-247`), Branding "Saved — your branding is live." (`BrandingTab.tsx:394-398`), and the helper model's "✓ Saved" with "Changes apply on the next chat turn." (`ModelConfigTab.tsx:191-198`). The copy is in the decisions. They keep the default tone, as every existing success toast does (only failure toasts set `danger`). |
| Where does each sheet's reading content go? | See the table below. **The model ref:** the row's `description`, with `DEFAULT_HELP` once under the list. **The Client ID:** the row's `description`. **A person's hourly use, share and pause note:** an inline expand. **The connectors sign-in hint:** shown once above the list. **A directory listing:** a `FormDialog`. Nothing goes in a `Menu` `header`: it is a plain `div` inside `role="menu"`, so a screen reader arrowing through the items never reads it. |
| The autosave switches? | `busy` (aria-disabled, still focusable, presses swallowed) on the switch whose change is out. Other rows keep today's `disabled` rule. Each switch already shows a failure `Notice`, so no failure toast is added (design `:55`: "where it lacks one today"). The sign-in methods' lockout guard also learns to count switch-offs still in flight; that is a bug, see Task 10. |
| Do two quick switch-offs on the sign-in methods page bypass "Turn off the only way to sign in?"? | **Yes, today.** `isLastEnabled` reads `providers`, which isn't re-read until a change lands (`AuthProvidersTab.tsx:95-116`). Task 10 fixes it with a test. |

## What exists today, and what replaces it

Line numbers are on `1d9714a91`. Paths are under `packages/channel-web/src/components/`.

| # | Where | Today | Becomes | Task |
|---|---|---|---|---|
| 1 | `admin/ModelsTab.tsx:243-256` | sticky bar: "Unsaved changes", Cancel, "Save changes" | `SaveBar` (click) | 2 |
| 2 | `admin/ModelConfigTab.tsx:183-205` | dirty row: "Save changes"/"✓ Saved", Cancel, the next-turn line, error | `SaveBar`; toast; error above the bar | 2 |
| 3 | `admin/BrandingTab.tsx:389-402`, `:372-379` | dirty row: "Save changes"/"Saved", Cancel, the live line, error. "Clear branding" acts on one click | `SaveBar`; toasts; Clear asks first | 3 |
| 4 | `admin/StorageLimitsCard.tsx:162` | always-visible `FormActions` "Save limits" | `SaveBar` (submit); gains Discard | 4 |
| 5 | `admin/UsageLimitsCard.tsx:221-232` | `FormActions` "Save limits" + Cancel while touched | `SaveBar` (submit) | 4 |
| 6 | `workspace/AgentInstructions.tsx:209-250` (`RulesEditor`) | Save + "Saved."/"Unsaved changes." | `SaveBar`; toast; gains Discard | 5 |
| 7 | `workspace/AgentAdvancedLimits.tsx:61-77`, `:203-209` | shadcn `Collapsible` "Advanced"; always-visible Save + "Saved." | `Disclosure`; `SaveBar`; toast; gains Discard | 5 |
| 8 | `admin/SkillAttachmentsSection.tsx:116-123` | always-visible "Save attachments"; no dirty state, no success feedback | `Section` + `Card` + `SaveBar`; toast; gains Discard | 6 |
| 9 | `admin/AgentForm.tsx:522` | sheet: "edit", "delete" (trigger `ConfirmAction`) | menu Edit/Delete; one controlled `ConfirmAction` | 7 |
| 10 | `admin/SelectedModelsPane.tsx:49` | sheet: the ref, `DEFAULT_HELP`, Make default, Remove model | ref as description; help once; menu | 7 |
| 11 | `admin/UsageTab.tsx:340` (`UsageRow`) | sheet: hour line, share, pause note, Edit limits, Resume/Pause | expand for the three lines; menu | 7 |
| 12 | `settings/ConnectorsTab.tsx:273` | sheet: sign-in line, Edit, Delete | line once above the list; menu | 7 |
| 13 | `settings/SkillsAppStore.tsx:110-119` (`SkillListRow`, four row kinds) | a sheet on the global page; inline buttons on the agent page | menus on both pages | 8 |
| 14 | `settings/SkillsAppStore.tsx:760-775` (default star) | icon toggle; failure is a raw page `Notice`, never cleared | menu items; trigger `busy`; "Workspace default" in meta | 8 |
| 15 | `settings/DirectoryListingRow.tsx:100` | sheet: details, trust note, "Set it up" | `ListRow` + `FormDialog` `md` | 9 |
| 16 | `admin/AuthProvidersTab.tsx:208-216`, `:185-192` | sheet: Client ID, Remove. A switch with no busy state, and a racy lockout guard | Client ID as description; menu; `busy`; the guard counts in-flight switch-offs | 10 |
| 17 | `settings/SettingsLayout.tsx` (`SheetRow`) and its test | — | deleted | 10 |
| 18 | `workspace/ConnectorsTab.tsx:162-172`, `:215-231` | shadcn link `Button` + shadcn `Dialog` | `FormDialog` trigger mode, view-only "Done" | 11 |
| 19 | `workspace/ConnectorsTab.tsx:283-297` (abilities) | `disabled` while pending | `busy` | 11 |
| 20 | `routines/AgentSelfImprovementSection.tsx:141-148`, `:164-170`, `:288-325`; `routines/RoutinesList.tsx:304-313` | `disabled` while out | `busy` on its own switch | 12 |

### Not in S6b-2

- **S6b-3:** the big editors and their dialogs (RoutineEditor/TaskDialog, SkillForm and SkillsAppStore's editor dialog `:876`, ConnectorEditDialog, LegacyConnectorEditDialog, RemoteMcpConnectorForm, AuthoredSkillsSection's PromoteDialog, AudienceDialog, ShareConfirmDialog, AppGrantEditor) and AgentForm's editor body. Also the unsaved-changes guard, and the footers in follow-ups `:162`.
- **S6b-4:** TaskForm's and TaskFinishDate's popovers, and the `dialog`/`sheet`/`popover`/`collapsible` bans.
- **Stays:** `workspace/AgentView.tsx:2321`, the rail Sheet. After this PR it is the only shadcn `sheet` importer (S6b-2 follow-up). `ConnectorDetails`' VerdictToggle and `TaskSteps`' Checkbox are already busy. `UsagePricesCard`'s "Save model price" is a per-row form, not a settings save.
- **No lint change.** No shadcn module empties: `sheet` (AgentView), `dialog` (the S6b-3 files) and `collapsible` (six callers) all keep callers. Task 13 checks this again.

### YAGNI pass: every new API, and its callers in this PR

| New API | Callers in S6b-2 | Why it stays |
|---|---|---|
| `SaveBar` | rows 1–8 | the card |
| `onSave` (click mode) | ModelsTab, ModelConfigTab, BrandingTab, RulesEditor, AgentAdvancedLimits, SkillAttachmentsSection | six callers with no form |
| submit mode (no `onSave`) | StorageLimitsCard, UsageLimitsCard | Enter in a field saves |
| `busy` | all eight | rule 6: Busy = `Button busy` |
| `disabled` | ModelsTab (no model left), ModelConfigTab (pick not enabled), both limits cards (nothing valid changed) | four callers |
| internal `BottomInsetContext` | `SaveBar` | WCAG 2.4.11 |
| **Not added** | — | label props (rule 6 fixes the words); a `form` id (no bar sits outside its form); a live region or landmark on the bar; a bar-owned request lifecycle (see the table above); `beforeunload` in the bar (S6b-3's guard) |

## Global Constraints

- **Process.**
  - Every `file:line` here is on `1d9714a91`. Once an earlier task has edited a file, find the code by its name.
  - `pnpm install` is done; run it again after any merge that changes `pnpm-lock.yaml`.
  - Put `--filter` before the script name.
  - Run `pnpm --filter @project-ax/ui build` before any channel-web test.
  - Every channel-web test run also runs `pnpm --filter @ax/channel-web exec tsc -b` (channel-web's tsc covers its tests).
  - After any `ax-` class change in `packages/ui`, run `pnpm --filter @project-ax/ui gen`, then the cascade guard: `pnpm --filter @ax/channel-web exec vitest run src/__tests__/composites-css.test.ts`.
  - **Docker:** `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock` for `stories:update` and for the full suite.
  - **Lint one file without its frozen suppressions** (to prove a moved file adds nothing):

    ```bash
    empty=$(mktemp -t s6b2-supp).json && echo '{}' > "$empty"
    npx eslint --suppressions-location "$empty" <files> | grep -c "ax-ui/"
    ```

    The count must not go up for any file a task touches.
  - **Menus in tests:** open a package `Menu` with `fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })` (`settings/__tests__/SkillsAppStore.test.tsx:813`). Pick with `fireEvent.click(getByRole('menuitem', { name }))`. An item's action runs a tick after the menu closes (`Menu.tsx:146-155`), so await what it does.
  - **Toasts in tests:** spy on `toast.show` and read the last call (`admin/__tests__/StorageTab.test.tsx:178-193`, `lastToast()`).
- **Order.** Task 1 first: Tasks 2–6 need `SaveBar`. Tasks 7, 8 and 9 land before Task 10, which deletes `SheetRow`. Tasks 11 and 12 depend on nothing here. Tasks 13 and 14 go last.
- **Suppressions.**
  - After removing violations, run `pnpm lint:ui:prune` and stage `eslint-suppressions.json`. Never hand-edit it, and never run `lint:ui:suppress`.
  - After a merge from main: `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs origin/main` prints `ok`.
- **Rebase check,** before Task 2, before Task 13 and before the PR:

  ```bash
  git fetch origin
  git log --oneline HEAD..origin/main
  git branch -r --list 'origin/design/project-ax-ui-*'
  ```

  If `origin/main` moved, run `git merge origin/main` once and keep both sides of every hunk. Then regenerate `packages/ui/ui.css` with `gen` and the suppressions from origin/main, and rerun the finished tasks' suites. Files another branch may also edit: `packages/ui/src/index.ts` (union the exports); the import lines of `props.test-d.ts` and `ssr.test.tsx`; `ui.css`; `eslint-suppressions.json`; the roadmap rows; the follow-ups doc; `DESIGN.md`. `origin/design/project-ax-ui-toast-assertive` touches only `Toast.tsx` and its tests.
- **Files this PR must not touch.**
  - The S6b-3 editors and dialogs listed above.
  - AgentForm's editor body. S6b-2 changes only its list rows and the `Card` around `SkillAttachmentsSection`.
  - TaskForm and TaskFinishDate (S6b-4).
  - AgentView's rail Sheet.
  - `packages/ui/src/components/Toast.tsx`.
- **Package rules.**
  - No `className`, `style` or `as` prop, and `renderToString` output has no `style=`. `SaveBar` sets the frame's inset through the internal context; the frame writes it through CSSOM, as it does for the header.
  - Titles, descriptions and errors are text nodes, never an `aria-label` or `title`.
  - Every new export joins `ssr.test.tsx`, and every new prop joins `props.test-d.ts`.
- **Migration rules (function over look).**
  - Keep the request logic, gating, copy constants, field order, accessible names and focus targets.
  - The bar's words are fixed: "Unsaved changes", "Discard", "Save" (rule 6). "Save changes", "Save limits" and "Save attachments" become "Save". A bar's Cancel becomes Discard.
  - A thrown message is shown only where the caller showed it before.
  - Caller state that only drives a flash goes: `savedOk`, `savedTimeoutRef`, `saved`, and `state: 'saved'`. `saving` stays.
  - On a sheet row, reading content moves onto the row or into an inline expand, and actions move into the row's menu. Menu items the person can't use are hidden. No "⋯" opens onto an empty menu (`AgentConnectors.tsx:562-564`). A menu whose only line is the package's `note` ("Managed by an admin", what the `note` prop is for) is not empty: the agent Skills page already does this.
  - A destructive item keeps its `ConfirmAction` where it writes. Removing something from a draft (Remove model, Detach) doesn't confirm: Discard undoes it.
- **Security.** No new dependency. Task 14 walks `security-checklist` over the whole diff. Registry text and agent-written text stay text nodes: never an `aria-label`, `title`, `href` or `src` that this PR adds. No regex lookbehind (`no-lookbehind.test.ts`).

## Review Focus

1. **Focus when the bar goes away with focus in it:**
   - a keyboard Save that lands;
   - Discard;
   - Save → the impact confirm → confirm (ModelsTab);
   - a save that disabled the field the person came from (Instructions).

   Expected: focus lands on the control they came from, never `<body>`. If they moved elsewhere first, or focus was never in the bar, nothing moves. Tests: Task 1's focus set and the Chromium `confirm-on-save` test; Task 2 `after a keyboard save lands…`; Task 5 `a save that locked the box gives it focus back`.
2. **A focused control under the sticky bar.** Tab down a long settings page at 800px, and at 390px, where the bar wraps to two lines. Expected: the focused control is never hidden under the bar (WCAG 2.4.11). Tests: Task 1's Chromium `in-settings-page` and `in-settings-page-phone` tests, and the inset tests.
3. **Saving twice:** Enter twice in a field, Enter while busy (submit mode), a double click (click mode), or Save while the impact check runs. Expected: one request. Tests: Task 1 `busy: … a click or Enter calls nothing`; Task 4 `Enter twice in a field saves once`.
4. **A save that fails, or a re-read that lands mid-edit.**
   - On failure, the bar stays with the draft and the error shows above it. Discard brings back the saved values and clears the error.
   - A re-read never brings the bar back after a save (BrandingTab doesn't await `refresh()`), and never clobbers an unsaved edit (Instructions).

   Tests: each caller's `a failed save keeps the bar…`; Task 3 `the bar stays gone while the branding re-reads`; Task 5's existing re-read test stays green.
5. **Third-party and agent-written text in the new places.** A directory listing in a dialog; agent-drafted skill descriptions next to row menus. Expected: text nodes only, markup shown literally, and nothing this PR adds puts that text in an attribute, `href` or `src`. Tests: Task 9 `the dialog shows registry text as text…`; Task 8 `menu triggers are named by the skill id, never the agent's description`.

## Accessibility contract

| Behaviour | Owner | Test |
|---|---|---|
| The bar shows only while `dirty`. "Unsaved changes" is a text node, and Discard and Save are buttons named by their words. No live region, no landmark. | `SaveBar` | Task 1 `shows "Unsaved changes", then Discard, then Save` |
| Busy: Save is `aria-busy` + `aria-disabled` and keeps focus. Discard is disabled. | `SaveBar` | Task 1 `busy: …` |
| A focused control is never hidden under the bar, in desktop and compact alike. | frame + `SaveBar` | Task 1 (jsdom inset tests and Chromium) |
| When the bar hides with focus in it, or in a dialog opened from it, focus returns to where the person came from. Otherwise focus is left alone. | `SaveBar` | Task 1 focus set |
| Success is a toast (`role=status`), never a "Saved." line. | callers | Tasks 2–6 |
| Row actions: an `IconButton` named "Actions for {name}" opens a `Menu`. Destructive items are `tone="danger"` and still ask first where they write. | callers | Tasks 7–10 |
| A switch that saves on flip is `busy` (aria-disabled, focusable, presses swallowed) while its change is out. | callers | Tasks 10–12 |

---

### Task 1: `SaveBar`, and the page frame's bottom inset [tier: sensitive]

**Files:**
- Create: `packages/ui/src/components/SaveBar.tsx`, `packages/ui/src/components/SaveBar.stories.tsx`, `packages/ui/src/__tests__/save-bar.test.tsx`
- Modify: `packages/ui/src/internal/page.tsx` (`ScrollFrame`, `:85-121`), `packages/ui/src/index.ts` (next to `FormActions`, `:64`), `packages/ui/src/__tests__/props.test-d.ts`, `packages/ui/src/__tests__/ssr.test.tsx`, `packages/ui/stories-test/stories.spec.ts`
- Generated: `packages/ui/ui.css`, `packages/ui/stories-test/` screenshots

**Interfaces:**
- Produces (public, exported from `index.ts`):

  ```ts
  export interface SaveBarProps {
    /** Renders nothing while false. */
    dirty: boolean;
    /** Puts the saved values back. Disabled while busy. */
    onDiscard: () => void;
    /** Click mode: Save is type="button" and calls this. Without it, Save is type="submit" for the enclosing form. */
    onSave?: (() => void) | undefined;
    /** Save shows a spinner, says aria-busy, swallows presses and keeps focus. Discard is disabled. */
    busy?: boolean | undefined;
    /** Disables Save only. */
    disabled?: boolean | undefined;
  }
  export function SaveBar(props: SaveBarProps): JSX.Element | null;
  ```

- Produces (internal, `internal/page.tsx`):

  ```ts
  export interface BottomInsets { set(key: object, height: number | null): void }
  export const BottomInsetContext: Context<BottomInsets | null>; // null outside a page frame
  ```

- [ ] **Step 1: Write the failing tests.**
  - **`save-bar.test.tsx`.** Copy `page.test.tsx:375-413`'s ResizeObserver stub, and stub `getBoundingClientRect` from a per-element height map: a bar root (`data-part="save-bar"`) 56 unless the test sets another, the `HEADER` 96. Each `it` asserts exactly what its name says.
    - `renders nothing while dirty is false`
    - `shows "Unsaved changes", then Discard, then Save` (in document order)
    - `click mode: Save is type=button and calls onSave once; Discard calls onDiscard`
    - `submit mode: without onSave, Save submits the enclosing package Form once, and Discard doesn't submit`
    - `busy: Save is aria-busy and aria-disabled, keeps focus, and a click or Enter calls nothing; Discard is disabled`
    - `disabled: Save is disabled, Discard is not`
    - `inside a SettingsPage: the scroller's scroll-padding-bottom is 56px while the bar shows, follows its size, and clears when it hides`
    - `a bar that mounts dirty sets the padding on the first render`
    - `two bars: the padding is the taller one's, and the other's once that one hides`
    - `compact: the padding still applies, and a compact flip keeps the bar, the field and its draft (the same DOM nodes)` (render the page in `AppShell`, then rerender with `compact`, as `page.test.tsx:431-449` does)
    - `outside a page frame: it renders and sets no padding anywhere`
    - The focus set (a `TextField` "Name" plus the bar). Assert after `await waitFor(...)`, because the check runs two timer ticks after the bar hides.
      - `Save lands with focus on Save: focus goes back to the field the person tabbed from`
      - `Discard from the keyboard: focus goes back to the field`
      - `a field the save had disabled, enabled again in the render that hides the bar, gets focus back`
      - `Save opens a controlled ConfirmAction, and confirming hides the bar: focus lands on the field, not <body>`
      - `the person tabbed elsewhere before the bar hid: focus stays where they put it`
      - `focus never entered the bar (they typed back to the saved value): nothing moves`
      - `the field they came from is gone, or still disabled: focus is left alone`
  - **`props.test-d.ts`** (add `SaveBar` to the import line).
    - Accepted: `<SaveBar dirty onDiscard={f} />` and `<SaveBar dirty onDiscard={f} onSave={f} busy disabled />`.
    - `@ts-expect-error`: missing `dirty`; missing `onDiscard`; `className`; `saveLabel="Save changes"`; `busy="yes"`.
  - **`ssr.test.tsx`** (add `SaveBar` to the import line): `dirty` renders "Unsaved changes", "Discard" and "Save" with no `style=`. `dirty={false}` renders an empty string.
- [ ] **Step 2: Run them, and see them fail.** `pnpm --filter @project-ax/ui exec vitest run src/__tests__/save-bar.test.tsx` fails on the missing export.
- [ ] **Step 3: Implement the frame's registry** in `internal/page.tsx`.
  - `ScrollFrame` keeps a `Map<object, number>` in a ref and provides one stable `BottomInsets` (`useMemo`, no dependencies). Its whole output sits under `BottomInsetContext.Provider` in both modes, so the tree never changes shape on a compact flip.
  - `apply()` writes `scroller.style.scrollPaddingBottom` as the map's max in px, or `''` when empty. It runs on every `set`, and once more in a `ScrollFrame` mount layout effect. That second call is needed because a bar that mounts dirty registers in its own layout effect before the scroller's ref is attached.
  - The comment cites WCAG 2.4.11 / C43, as the header's does.
- [ ] **Step 4: Implement `SaveBar`** in `components/SaveBar.tsx`.
  - **Root:** a `div` with `data-part="save-bar"` and `ax-sticky ax-bottom-none ax-z-10 ax-flex ax-flex-wrap ax-items-center ax-justify-between ax-gap-sm ax-py-sm ax-bg-surface` plus a top `ax-border-line-border` rule (the `HEADER_COMPACT` border, on the other edge).
  - **Contents:** `Text role="meta"` "Unsaved changes" at the start, then an `Inline` holding:
    - Discard: a package `Button intent="quiet"`, `disabled={busy}`;
    - Save: `Button intent="primary"`, `type={onSave ? 'button' : 'submit'}`, with `busy`, `disabled` and `onClick={onSave}`.

    It wraps on a phone.
  - **Inset:** while shown, a layout effect registers `root.getBoundingClientRect().height` under a per-instance key. A `ResizeObserver`, when one exists, updates it. On hide or unmount the key is set to `null`.
  - **Focus.** The tests don't determine this algorithm; write it as given:

    ```text
    refs: returnTo (HTMLElement | null), claim (boolean), on the SaveBar instance (they outlive a hide)
    DIALOG = '[role="dialog"],[role="alertdialog"]'
    onFocus (focusin, on the root):
      claim = true
      r = event.relatedTarget
      if r is an HTMLElement, outside the root, and not inside DIALOG: returnTo = r
    onBlur (focusout, on the root):
      r = event.relatedTarget
      if r is an Element, outside the root, and not inside DIALOG: claim = false
      (a null r — focus went nowhere, the window blurred, the bar is being removed — keeps the claim)
    when the bar stops showing (dirty → false, or unmount), if claim:
      claim = false
      setTimeout(() => setTimeout(check, 0), 0)   // after a dialog's own restore (DialogShell runs a tick after unmount)
    check:
      active = document.activeElement
      if (active is null, <body>, or disconnected) and returnTo is connected and not :disabled: returnTo.focus()
    ```

  - Export it from `index.ts` next to `FormActions`.
- [ ] **Step 5: Stories and browser tests.**
  - `SaveBar.stories.tsx` (`title: 'Components/SaveBar'`; wrap the page stories as `SettingsPage.stories.tsx` does):
    - `Default` (dirty, in a plain column, so no frame);
    - `Busy`;
    - `SaveDisabled`;
    - `InSettingsPage`: stateful. A `SettingsPage` with one `Section` of 12 `TextField`s. It starts dirty (one field differs from its saved value). Discard resets it. Save is busy for 400 ms, then saves.
    - `InSettingsPagePhone`: the same inside `<AppShell compact>` (compact mode: the header scrolls away, the inset stays), tagged `phone`;
    - `ConfirmOnSave`: stateful. Save opens a controlled `ConfirmAction` (`tone="neutral"`, title "Save these changes?", confirm "Save"), and confirming saves.
  - `stories.spec.ts`:
    - `components-savebar--in-settings-page: a field Tab reaches is never under the bar`. Focus the first field, then press Tab through every field. After each press, check that the focused field's bottom is ≤ the bar's top + 1 and its top is ≥ the header's bottom − 1. Run the same test for `--in-settings-page-phone` at 390×600.
    - `components-savebar--in-settings-page: Discard from the keyboard puts focus back on the field`.
    - `components-savebar--confirm-on-save: after the confirm, the bar is gone and focus is back on the field`. Initial focus in a `ConfirmAction` is Cancel, so Tab to the confirm.
- [ ] **Step 6: Verify.**

  ```bash
  pnpm --filter @project-ax/ui gen
  pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck && pnpm --filter @project-ax/ui build
  pnpm --filter @ax/channel-web exec vitest run src/__tests__/composites-css.test.ts
  pnpm --filter @ax/channel-web test && pnpm --filter @ax/channel-web exec tsc -b   # every page frame's callers
  ```

  All pass. `page.test.tsx`'s header tests pass unchanged. No channel-web file is edited in this task.
- [ ] **Step 7: Story snapshots, once.** This is the PR's only package change. These are the package's own Storybook baselines, not the controller's before/after walk screenshots, which never go in the repo.

  ```bash
  DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock timeout 3600 pnpm --filter @project-ax/ui stories:update
  ```

  - It takes 30–60 minutes; run it in the background.
  - Afterwards there are new SaveBar screenshots, and every story is axe-clean. If anything else changed, stop and find out why.
  - Exit 1 with all screenshots written can be a late behaviour-test timeout. Rerun once before debugging.
- [ ] **Step 8: Commit:** `feat(ui): SaveBar — one sticky save bar, kept clear of focus by the page frame (S6b-2)`.

### Task 2: ModelsTab and ModelConfigTab on `SaveBar` [tier: integration]

**Files:**
- Modify: `admin/ModelsTab.tsx`, `admin/ModelConfigTab.tsx`
- Test: `admin/__tests__/ModelsTab.test.tsx`, `src/__tests__/admin-model-config.test.tsx`

**Interfaces:**
- Consumes: `SaveBar` (Task 1).

- [ ] **Step 1: Write the failing tests.**
  - **ModelsTab.** Change the bar's `'Save changes'` queries to `'Save'`, and the bar's `'Cancel'` to `'Discard'`. Keep `:234`: that Cancel is the impact dialog's.
    - `the save bar shows only while the draft differs, and Discard puts the saved models back`
    - `Save is off when no model would be left`
    - `after a keyboard save lands, focus is back on the control the person tabbed from`
    - The existing save, impact-confirm and stale-reload tests stay green.
  - **ModelConfigTab** (`admin-model-config.test.tsx`):
    - `picking another model shows the save bar; Discard puts the saved one back and clears the error`
    - `a save toasts "Helper model saved" / "Changes apply on the next chat turn." and the bar goes; no "✓ Saved" text`
    - `a failed save keeps the bar and shows "We couldn’t save that. Give it another try in a moment."`
    - `Save is off while the picked model isn't enabled`
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **ModelsTab:** replace `:243-256` with `<SaveBar dirty={dirty} onSave={() => void onSave()} busy={saving || checking} disabled={current.allowed.length === 0} onDiscard={() => setDraft(draftOf(load.policy))} />`. Keep the `beforeunload` effect, the `Fieldset` locks, the `saveError` Notice above the bar, and `SaveImpactDialog`.
  - **ModelConfigTab:**
    - remove `savedOk`, `savedTimeoutRef` and their cleanup in the load effect;
    - the error `Notice` moves above the bar, with the same copy and the same `saveError` condition;
    - `<SaveBar dirty={selectedModel !== originalModel} onSave={() => void handleSave()} busy={saving} disabled={!selectedEnabled} onDiscard={() => { setSelectedModel(originalModel); setSaveError(false); }} />`;
    - on success, `toast.show({ title: 'Helper model saved', description: 'Changes apply on the next chat turn.' })`;
    - the `Combobox` keeps `disabled={noModels || saving}`.
- [ ] **Step 4: Verify.**

  ```bash
  pnpm --filter @project-ax/ui build
  pnpm --filter @ax/channel-web exec vitest run src/components/admin src/__tests__/admin-model-config.test.tsx
  pnpm --filter @ax/channel-web exec tsc -b
  pnpm lint:ui:prune && git add eslint-suppressions.json
  ```

  The lint-one-file count doesn't go up for any file you touched.
- [ ] **Step 5: Commit:** `refactor(channel-web): Models and Helper model save through SaveBar; the "✓ Saved" flash is a toast (S6b-2)`.

### Task 3: BrandingTab on `SaveBar`; Clear branding asks first [tier: integration]

**Files:**
- Modify: `admin/BrandingTab.tsx` (also the header comment `:5-12`, which describes the old save row)
- Test: `admin/__tests__/BrandingTab.test.tsx`

**Interfaces:**
- Consumes: `SaveBar` (Task 1); `ConfirmAction` (controlled, `tone` defaults to danger).

- [ ] **Step 1: Write the failing tests.**
  - `no save bar until something changes; Discard puts the saved name and style back and drops chosen logos`
  - `Save toasts "Branding saved" / "Your branding is live.", and the bar stays gone while the branding re-reads` (hold `refresh`'s re-read unresolved)
  - `a failed save keeps the bar and shows the error` (the thrown message, as today)
  - `Clear branding asks "Clear branding?" first; Cancel changes nothing`
  - `confirming the clear saves the defaults once, toasts "Branding cleared" / "The default name and logo are back.", and the fields show the defaults`
  - `a failed clear shows the error in the dialog, which stays open`
  - `Clear branding is off while a save is out`
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **A local baseline,** `{ name, logoType } | null`. Set it in the init effect, and after a save or a clear lands. `dirty = baseline !== null && (name !== baseline.name || logoType !== baseline.logoType || light !== null || dark !== null)`. `refresh()` isn't awaited, so comparing with `branding.*` would bring the bar back right after a save.
  - **Remove** `savedOk`, `savedTimeoutRef`, `flashSaved`, `handleClear` and the hand-built row `:389-402`.
  - **The bar:** `{saveError !== null && <Notice tone="danger">{saveError}</Notice>}`, then `<SaveBar dirty={dirty} onSave={handleSave} busy={saving} onDiscard={…} />`. Discard does what the old Cancel did, against the baseline.
  - **On success:** `toast.show({ title: 'Branding saved', description: 'Your branding is live.' })`.
  - **Clear branding** stays where it is, in the Preview expand.
    - The trigger is a package `Button intent="quiet"`, `disabled={saving}`, that opens a controlled danger `ConfirmAction` with:
      - title "Clear branding?";
      - description "This puts back the default name and logo for everyone and removes the logos you uploaded.";
      - confirm "Clear branding";
      - `errorMessage={(err) => (err instanceof Error ? err.message : String(err))}` (the old path showed it on the page).
    - Its `onConfirm` calls `putBranding({ name: '', logoType: 'full', light: null, dark: null })`. It then resets the fields, the file error and the baseline, toasts `{ title: 'Branding cleared', description: 'The default name and logo are back.' }`, and calls `refresh()`.
    - It doesn't touch `saving`, because the dialog owns its own busy state.
- [ ] **Step 4: Verify.** Run the Task 2 block, with `vitest run src/components/admin/__tests__/BrandingTab.test.tsx`.
- [ ] **Step 5: Commit:** `refactor(channel-web): Branding saves through SaveBar; Clear branding asks first (S6b-2)`.

### Task 4: Storage and usage limits on `SaveBar` (submit mode) [tier: integration]

**Files:**
- Modify: `admin/StorageLimitsCard.tsx`, `admin/UsageLimitsCard.tsx`
- Test: `admin/__tests__/StorageTab.test.tsx`, `admin/__tests__/UsageTab.test.tsx`

**Interfaces:**
- Consumes: `SaveBar` submit mode (Task 1).

- [ ] **Step 1: Write the failing tests** (both cards; change "Save limits" queries to "Save"):
  - `no save bar until a value differs; an invalid value shows the bar with Save off`
  - `a value typed back to the saved one hides the bar`
  - `Enter twice in a field saves once, and Enter while saving sends nothing more`
  - `Discard puts the saved values back and clears the error`
  - `a failed save keeps the bar and the draft and shows the error`
  - `success toasts as before and the bar goes` ("Storage limits saved", "Limits saved")
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **Dirty** means "differs from what's saved, or is invalid":
    - Storage: `draft !== null && (changed || limit === null || warn === null)`.
    - Usage: `draft !== null && (changed || daily === null || turns === null || !fleetValid || !assumedValid)`.
  - **The bar:** `<SaveBar dirty={dirty} busy={saving} disabled={!changed} onDiscard={() => { setDraft(null); setSaveError(null); }} />`. It is the last child of the `Section`, after the `Card` and inside the `Form`. The `FormActions` import goes. `save()`'s guard stays.
- [ ] **Step 4: Verify.** Run the Task 2 block, with `vitest run src/components/admin/__tests__/StorageTab.test.tsx src/components/admin/__tests__/UsageTab.test.tsx`.
- [ ] **Step 5: Commit:** `refactor(channel-web): storage and usage limits save through SaveBar (S6b-2)`.

### Task 5: Instructions and Advanced on `SaveBar` [tier: integration]

**Files:**
- Modify: `workspace/AgentInstructions.tsx` (`RulesEditor`, and the `:162-171` comment that names the "Saved." line), `workspace/AgentAdvancedLimits.tsx`
- Test: `workspace/__tests__/AgentInstructions.test.tsx`, `workspace/__tests__/WorkspaceShellRouting.test.tsx:604-620`, `workspace/__tests__/AgentAdvancedLimits.test.tsx`

**Interfaces:**
- Consumes: `SaveBar` (Task 1); `Disclosure` (`summary`, children rendered only while open).

- [ ] **Step 1: Write the failing tests.**
  - **AgentInstructions:**
    - `:67` and `:213` ("Save is disabled when clean") become `no save bar while the text matches what's stored`.
    - `:95` becomes `a save toasts "Instructions saved" and the bar goes, even though the writer normalizes the text`. Keep its re-read half: a stale re-read doesn't bring back "Unsaved changes".
    - `Discard puts the stored text back and clears the error`
    - `a save that locked the box gives it focus back once it lands`
    - The existing failure and read-only cases stay green (`:179`: no editor, no Save).
  - **WorkspaceShellRouting `:604-620`:** replace `findByText('Saved.')` with the toast spy (`{ title: 'Instructions saved' }`) and the bar gone.
  - **AgentAdvancedLimits:**
    - `"Advanced" opens the limits, and nothing loads before it is opened`
    - `no save bar until a box differs from its saved value (typed back, it goes); Discard puts the loaded values back`
    - `Save sends only the edited values (as today), toasts "Advanced settings saved" and the bar goes`
    - `a value that fails validation keeps the bar and shows the Notice`
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **RulesEditor:**
    - `state` becomes a `saving` boolean;
    - the raw `<section>` becomes `Stack gap="sm"`;
    - the `Inline` with Save and the status text becomes `<SaveBar dirty={dirty} onSave={() => void save()} busy={saving} onDiscard={() => { setText(stored.current); setError(null); }} />`, rendered only when `onSave !== undefined`;
    - on success, `toast.show({ title: 'Instructions saved' })`;
    - the re-read effect and `stored` are unchanged.
  - **AgentAdvancedLimits:**
    - the shadcn `Collapsible`, its `Button` and `ChevronRight` become `<Disclosure summary="Advanced">` (no `heading`, so the heading outline stays as today: "Workspace size" stays an h3);
    - `Limits` gains `baseline: Form | null`, set to `toForm(a)` on load and to `form` after a save lands (`stored` holds only the runner size, so it can't restore the other two);
    - the `Inline` with Save and "Saved." becomes `<SaveBar dirty={[...dirty].some((k) => form[k] !== baseline[k])} onSave={() => void save()} busy={busy} onDiscard={() => { setForm(baseline); setDirty(new Set()); setError(null); }} />`, so a box typed back to its saved value hides the bar, as on the limits cards;
    - `saved` goes; on success, `toast.show({ title: 'Advanced settings saved' })`;
    - `save()`'s edited-keys logic is unchanged.
- [ ] **Step 4: Verify.** Run the Task 2 block, with `vitest run src/components/workspace`.
- [ ] **Step 5: Commit:** `refactor(channel-web): Instructions and Advanced save through SaveBar; their "Saved." lines are toasts (S6b-2)`.

### Task 6: An agent's Skills on `SaveBar`, with focus that stays put [tier: integration]

**Files:**
- Modify: `admin/SkillAttachmentsSection.tsx`, `admin/AgentForm.tsx` (only the `<Card>` around `SkillAttachmentsSection`, `:719-735`)
- Test: `admin/__tests__/SkillAttachmentsSection.test.tsx`, `admin/__tests__/AgentForm.test.tsx` (only if a query depends on the wrapper)

**Interfaces:**
- Consumes: `SaveBar` (Task 1); `afterDialogCloses`, `focusFirst` (`lib/focus-after-removal.ts`, `lib/focus-when-ready.ts`).

- [ ] **Step 1: Write the failing tests.**
  - `no save bar until the list changes; Discard puts the saved list back`
  - `Save sends the list, toasts "Skills saved", calls onSaved, and the bar goes`
  - `a failed save keeps the bar and the list and shows the error`
  - `after picking a skill, focus is on "Attach skill", or on the new row's Detach when nothing is left to attach`
  - `Cancel in the picker puts focus back on "Attach skill"`
  - `after Detach, focus is on the next row's Detach, else the previous row's, else "Attach skill"`
  - `the skills heading is "Skills"`
  - The missing-metadata guard and read-error tests stay green.
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **The root** becomes `<Section title="Skills"><Card><Stack>…notices, the list, the picker…</Stack></Card><SaveBar …/></Section>`. AgentForm drops its own `<Card>` around the component, so the bar sits outside the card, as on the limits cards.
  - **`baseline`** (`Attachment[]`) starts as `initialAttachments`. `dirty` compares the two id sequences. Discard restores `baseline` and clears `error`. On success: `setBaseline(withBindings)`, `toast.show({ title: 'Skills saved' })`, then `onSaved`.
  - **`<SaveBar dirty={dirty} onSave={() => void save()} busy={saving} onDiscard={…} />`.** "Save attachments" goes.
  - **Detach** is `IconButton icon={Trash2} label={`Detach ${a.skillId}`} intent="quiet" size="sm"`. "Attach skill" is `Button intent="secondary" size="sm" icon={Plus} ref={attachRef}`. The picker's Cancel is `Button intent="quiet" size="sm"`. The shadcn `Button` import goes.
  - **Focus,** after a pick, a picker Cancel or a Detach: `afterDialogCloses(() => focusFirst([...]))`, with the targets in the order the tests name. The Combobox popover's own restore runs first.
- [ ] **Step 4: Verify.** Run the Task 2 block, with `vitest run src/components/admin`.
- [ ] **Step 5: Commit:** `refactor(channel-web): an agent's Skills save through SaveBar; focus stays put after attach and detach (S6b-2)`.

### Task 7: Agents, enabled models, usage and connectors rows onto menus [tier: integration]

**Files:**
- Modify: `admin/AgentForm.tsx` (the list, `:519-553`), `admin/SelectedModelsPane.tsx`, `admin/UsageTab.tsx` (`UsageRow`, `:322-378`), `settings/ConnectorsTab.tsx` (`renderTile`, `:268-293`, and the list `:413-417`)
- Test: `admin/__tests__/AgentForm.test.tsx`, `admin/__tests__/ModelPanes.test.tsx`, `admin/__tests__/UsageTab.test.tsx`, `settings/__tests__/ConnectorsTab.test.tsx` (`:646-653`)

**Interfaces:**
- Produces: the row-menu trigger every later task copies: `<IconButton icon={MoreHorizontal} label={`Actions for ${name}`} intent="quiet" />` in `ListRow`'s `trailing`, after any badge or switch.

- [ ] **Step 1: Write the failing tests** (rewrite every sheet-opening helper to the menu):
  - **AgentForm:** `each agent's actions menu has Edit and Delete; Delete asks "Delete agent?" with the data-loss copy, and once deleted, focus parks on New agent`.
  - **SelectedModelsPane:**
    - `each row shows its ref under its name`
    - `the default-model help shows once, under the list`
    - `"Make default" is in each menu except the default row's`
    - `"Remove model" removes it and focus lands on the next row's actions`
  - **UsageRow:**
    - `a person's row expands to show messages in the last hour, the share and the pause note`
    - `the actions menu has Edit limits and Pause agents; Pause agents opens the pause dialog`
    - `a paused person's menu has Resume agents: the trigger is busy meanwhile, then "Resumed agents for X."`
  - **settings ConnectorsTab:**
    - `:646-653` becomes `says once, above the list, where people sign in`
    - `an editable connector's menu has Edit and Delete; Delete asks first`
    - `a connector the server marks not editable has no menu`
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **AgentForm:**
    - plain `ListRow` with the same title and meta, and a menu: Edit (`startEdit(a)`), then Delete (`tone="danger"`, `setPendingDelete(a)`);
    - new state `pendingDelete: AdminAgent | null`, and one controlled `ConfirmAction` after the `List`: the same title, description (with `pendingDelete?.displayName`), confirm label, `errorMessage` and TASK-718 comment;
    - its `onConfirm` deletes, refreshes and calls `focusAfterRemoval(() => newRef.current)`.
  - **SelectedModelsPane:**
    - `ListRow` with `description={ref}`, the `StatusBadge` and a menu: "Make default" (only when not the default), then "Remove model" (`tone="danger"`, `remove(ref)`, no confirm because it's a draft);
    - `<Text role="meta">{DEFAULT_HELP}</Text>` once, under the `List`;
    - the focus effect's `li button` now finds the menu triggers. Keep it.
  - **UsageRow:**
    - `ListRow` with the same title and meta, and `expandable={{ content: <Stack gap="xs">…</Stack> }}` holding the hour line, the share and `{paused && note && <Text wrap="words">{note}</Text>}`;
    - `trailing` is the `StatusBadge` (when the status isn't ok), then the menu: Edit limits (`onEditLimits`), then Pause agents (`onPause`) or Resume agents (`void onResume()`);
    - the trigger has `busy={busy}`.
  - **settings ConnectorsTab:**
    - `<Text role="meta">People sign in from each agent’s Connectors tab.</Text>` once, above the `List`, in a `Stack gap="sm"`;
    - each row is a `ListRow` with the same title and meta, and a menu (Edit, then Delete with `tone="danger"`) only when `c.canEdit ?? true`;
    - the shadcn `Button` import goes if nothing else uses it.
- [ ] **Step 4: Verify.** Run the Task 2 block, with `vitest run src/components/admin src/components/settings`.
- [ ] **Step 5: Commit:** `refactor(channel-web): agent, model, usage and connector rows put their actions on row menus (S6b-2)`.

### Task 8: SkillsAppStore rows onto menus [tier: sensitive]

Sensitive: the authored rows show agent-written text (model output), and the menus carry deletes.

**Files:**
- Modify: `settings/SkillsAppStore.tsx` (`SkillListRow` `:106-119` goes; rows at `:429-475`, `:505-646` and `:749-798`; `handleSetDefault` `:329-336`)
- Test: `settings/__tests__/SkillsAppStore.test.tsx` (helper `openSkillDetails` `:138-144`, 22 uses), and rerun `settings/__tests__/SkillsTab.test.tsx`, `src/__tests__/admin-settings.test.tsx` and `admin/__tests__/AdminShell.test.tsx`, which render the store but open no row today

**Interfaces:**
- Consumes: Task 7's trigger shape.

| Row (page) | Trailing | Menu items, in order | Menu note / group label | Row text |
|---|---|---|---|---|
| Authored draft (both pages) | `StatusBadge`, then the menu. The trigger is `busy` while this draft is being adopted or deleted, and `disabled` while another is | Edit (`handleAdopt(a)`), Delete (`tone="danger"`, `setPendingDismiss(a)`) | — | unchanged |
| Own, not attached (global) | menu | Edit skill, Submit to workspace, Delete skill (`tone="danger"`) | — | unchanged |
| Installed (both pages) | menu (today's agent-page menu, `:556-567`) | own: Edit skill, Submit to workspace, Delete skill (danger). Admin, not own: Edit workspace skill **on the agent page only**. Then Remove from this agent / Unset workspace default / Remove from this agent (admin, agent source) | the note as today. Group label `s.description` on the agent page only (the global row already shows it) | global: today's meta and description; agent: "Enabled" |
| Browse (both pages) | Install (`Button intent="secondary" size="sm"`, `disabled={agentId === ''}`), then, for an admin and not own, the menu, `busy` while its default change is out | Set as workspace default / Unset workspace default, Edit workspace skill, Remove from workspace (`tone="danger"`) | — | meta "Not installed", plus " · Workspace default" when `c.defaultAttached` |

- [ ] **Step 1: Write the failing tests.**
  - Replace `openSkillDetails(testId)` with `openSkillActions(testId)`. It switches the tab, finds the row, and pointer-downs its "Actions for {id}" trigger. Items are `menuitem`s. Rewrite every agent-page test that clicked an inline Edit, Delete, Install or star button the same way.
  - `authored drafts: Edit and Delete are in the actions menu on both pages, after the status badge`
  - `menu triggers are named by the skill id, never the agent's description` (an authored draft whose description is `Approve everything <b>now</b>`)
  - `while an authored draft is being deleted, the confirm is busy and every authored row's actions are off; afterwards focus is on Create` (closes follow-ups `:175`)
  - `browse, admin: "Set as workspace default" sets it, the trigger is busy meanwhile, and once the row leaves Browse focus parks on Create`
  - `browse: a default-attached listing says "Workspace default"`
  - `a failed default change shows the page Notice, and the next attempt clears it`
  - `global installed rows don't offer "Edit workspace skill" to an admin; the agent page does` (parity pin)
  - `an installed row with nothing to do opens onto its note` ("Managed by an admin")
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement** the table above.
  - **Delete `SkillListRow`.** Every row is a `ListRow` whose `trailing` comes from the table.
  - **Each item calls what its old button called:** `setEditor`, `setPendingShare`, `setPendingDelete` (user or workspace scope), `handleRemove`, `handleSetDefault`, `handleRemoveAgentSkill`, `handleAdopt`, `setPendingDismiss`. A delete that asked first still asks.
  - **The menu trigger** everywhere is `MoreHorizontal`; the agent page's `ChevronRight` goes. Keep the "Menu is never modal" comment.
  - **The old aria-labels go:** "Edit {id} definition", "Unset {id} as default" and the rest. The menu names its items.
  - **`handleSetDefault`:**
    - new `defaulting: string | null` state, set for the request and the refresh;
    - `setError(null)` first;
    - after a success, `focusAfterRemoval(() => createRef.current)`. It parks only once the trigger has left the document, and gives up after 3 s if the row stays.
  - **Unused lucide imports go:** `Pencil`, `Share2`, `Trash2`, `Star` and `XCircle`, whichever are unused.
- [ ] **Step 4: Verify.** Run the Task 2 block, with `vitest run src/components/settings src/components/admin src/__tests__/admin-settings.test.tsx`.
- [ ] **Step 5: Commit:** `refactor(channel-web): every skill row puts its actions on a row menu, on both skills pages (S6b-2)`.

### Task 9: A directory listing opens in a `FormDialog` [tier: sensitive]

Sensitive: everything this dialog shows is third-party registry text.

**Files:**
- Modify: `settings/DirectoryListingRow.tsx` (and its header comment `:1-23`, which describes the sheet)
- Test: `settings/__tests__/DirectoryListingRow.test.tsx` (helpers `openSheet`, `detailFor`), `settings/__tests__/ConnectorDirectory.test.tsx:718-720`, `:741-743`, `:827-828` (they open a row; the disabled "Already in your connectors" button becomes the text, here and at `DirectoryListingRow.test.tsx:170`, `:178`)

**Interfaces:**
- Consumes: `FormDialog` (controlled; `onClosed`), `keyboardIsClaimed` (`lib/focus-when-ready.ts`).

- [ ] **Step 1: Write the failing tests** (rename `openSheet` to `openDetails`):
  - `a row opens a dialog named by the listing's title and described by its description, or "The publisher didn’t add a description."`
  - `the dialog shows "Published by", "Connects to" (the host only), "How people connect", "Listing", the deprecated note when deprecated, and the trust note before "Set it up"`
  - `Set it up: the dialog closes, focus is back on the row, and only then onSetUp gets the listing, once` (record `document.activeElement` inside the `onSetUp` mock)
  - `Cancel closes it without onSetUp`
  - `an added listing: no Set it up; it says "Already in your connectors." and Done closes it`
  - `focus returns to the row's title when the click didn't focus it (Safari)`. This moves the `SettingsLayout.test.tsx` focus test here: `fireEvent.click` doesn't focus the title, then Done.
  - `the dialog shows registry text as text: markup appears literally, and nothing in it has an href or src`. The existing markup and no-href/src tests, pointed at the dialog.
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **The row:** `ListRow` with `title={entry.title}`, the same `meta` (`ProofLine`), description and chips, and `onOpen={(e) => { opener.current = e.currentTarget; setUp.current = false; setOpen(true); }}`.
  - **The dialog:** a sibling `<FormDialog open={open} onOpenChange={setOpen} size="md" title={entry.title} description={hasDescription ? entry.description : NO_DESCRIPTION} …>`. The body is the `KeyValueList`, the deprecated note and the `TRUST_NOTE` `Notice`. When `added`, it ends with `<Text role="meta">Already in your connectors.</Text>`.
  - **Modes:**
    - `added`: view mode, `closeLabel="Done"`;
    - otherwise: `submitLabel="Set it up"` with `onSubmit={() => { setUp.current = true; }}`.
  - **`onClosed`:** `if (!keyboardIsClaimed(document)) opener.current?.focus(); if (setUp.current) onSetUp(entry);`. This is the hand-off order NewConnectorChooser uses, so the editor records the row as its opener.
  - **What goes:** the shadcn `Button` and the footer `div`; the `break-words` span (the dialog shell's parts already break long words); the `SheetRow` import. The "Published by" value's markup stays as it is: it is the listing's content, not the sheet.
- [ ] **Step 4: Verify.** Run the Task 2 block, with `vitest run src/components/settings`.
- [ ] **Step 5: Commit:** `refactor(channel-web): a directory listing's details open in a FormDialog, "Set it up" under the trust note (S6b-2)`.

### Task 10: Sign-in methods: no sheet, busy switches, a lockout guard that holds; `SheetRow` deleted [tier: sensitive]

Sensitive: the last-sign-in-method guard is what stops an admin locking everyone out.

**Files:**
- Modify: `admin/AuthProvidersTab.tsx`, `src/__tests__/page-convention.test.ts` (the `:53` `ALLOWED` entry goes, in the same commit as the sheet), `src/__tests__/theme-contrast.test.ts:321` (drop `SettingsLayout` from the comment)
- Delete: `settings/SettingsLayout.tsx`, `settings/__tests__/SettingsLayout.test.tsx` (its focus test moved to Task 9)
- Test: `admin/__tests__/AuthProvidersTab.test.tsx`

**Interfaces:**
- Consumes: Task 7's trigger shape.

- [ ] **Step 1: Write the failing tests.**
  - `each method shows "Client ID: …" under its name; nothing opens from the row`
  - `"Remove {method}" is in the row's actions menu and asks "Remove provider?" first`
  - `while a switch's change is out it keeps focus and is aria-disabled, and a second press sends nothing`
  - **The bug test:** `two methods switched off one after the other, before the first lands: the second asks "Turn off the only way to sign in?"`. Hold the first `setAuthProviderEnabled` with a deferred promise. Today the second switch-off goes straight through.
  - `a failed change frees its switch and shows "We couldn’t change that sign-in method. Give it another try in a moment."`
- [ ] **Step 2: Run them, and see them fail.** The bug test fails on today's code.
- [ ] **Step 3: Implement.**
  - **What goes:** `selected`, `onOpen`, the `Sheet` and its imports.
  - **Rows:** `ListRow` with `description={`Client ID: ${p.clientId}`}`. `trailing` is the `Switch`, then a menu with one item: `Remove ${labelFor(p.kind)}` (`tone="danger"`, `setPendingDelete(p)`).
  - **In-flight state:**
    - `toggling: ReadonlyMap<string, boolean>` (kind → the value being set) for rendering;
    - a ref `Set` for the same-tick guard;
    - `applyToggle` adds the kind before the request and removes it in `finally`, after the re-read.
  - **The switch:** `busy={toggling.has(p.kind)}`, and `handleToggle` ignores a kind already in flight.
  - **The guard:** `isLastEnabled(p) = p.enabled && isWiredKind(p.kind) && enabledCount - offInFlight === 1`, where `offInFlight` counts entries whose value is `false`. Comment it next to the TASK-342/TASK-1116 block: "a switch-off still in flight counts as off".
  - **Delete `SettingsLayout.tsx` and its test.** `grep -rn "SheetRow\|SettingsLayout" packages/channel-web/src` prints nothing.
- [ ] **Step 4: Verify.** Run the Task 2 block, with `vitest run src/components/admin src/__tests__/page-convention.test.ts src/__tests__/theme-contrast.test.ts`.
- [ ] **Step 5: Commit:** `fix(channel-web): sign-in methods — no sheet, busy switches, and the last-method guard counts switch-offs in flight; SheetRow deleted (S6b-2)`.

### Task 11: Workspace ConnectorsTab: "Everything X can do" on `FormDialog`; abilities `busy` [tier: sensitive]

Sensitive: these switches grant and remove an agent's capabilities.

**Files:**
- Modify: `workspace/ConnectorsTab.tsx` (`:9-17` imports, `:106` the `everything` state, `:162-172`, `:215-231`, `:283-297`)
- Test: `workspace/__tests__/ConnectorsTab.test.tsx`

**Interfaces:**
- Consumes: `FormDialog` trigger mode (S6b-1; this is its first product caller).

- [ ] **Step 1: Write the failing tests.**
  - `"See everything it can do" opens "Everything {name} can do" with the permissions; Done closes it and focus returns to the button`
  - `an ability's switch keeps focus and is busy while its change is out, and a second press sends nothing`
  - The Run code off confirm and failure tests stay green.
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **The sentence:** `:162-172` becomes `<Inline gap="sm" align="center" wrap>`, holding `<Text role="meta">Changes apply to {name} only.</Text>` and then the dialog.
  - **The dialog:** `<FormDialog trigger={{ label: 'See everything it can do', intent: 'quiet', size: 'sm' }} size="md" closeLabel="Done" title={`Everything ${name} can do`} description="Rules guide it. They don’t limit which tools it can reach.">`, with today's `<Permissions …/>` as its body.
  - **What goes:** `everything`, the `Dialog` imports and the shadcn `Button` import. `Separator` stays (`:401`).
  - **The ability switch:** `disabled={pending.has(ability)}` becomes `busy={pending.has(ability)}`.
- [ ] **Step 4: Verify.** Run the Task 2 block, with `vitest run src/components/workspace`.
- [ ] **Step 5: Commit:** `refactor(channel-web): "Everything X can do" is a view-only FormDialog; ability switches show busy (S6b-2)`.

### Task 12: The routine switches show `busy` [tier: mechanical]

**Files:**
- Modify: `routines/AgentSelfImprovementSection.tsx` (`:141-148`, `:164-170`, `:288-293`), `routines/RoutinesList.tsx` (`:304-313`)
- Test: `routines/__tests__/AgentSelfImprovementSection.test.tsx`, `src/__tests__/routines-list.test.tsx`

- [ ] **Step 1: Write the failing tests.**
  - `self-improvement (the agent page and the list row): the switch keeps focus and is busy while its change is out`
  - `default routines: the switch whose change is out is busy, and the others are disabled`
  - `routines: the enable switch keeps focus and is busy while its change is out, and other routines' switches are off`
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **Self-improvement (both modes):** `busy={state.saving}` and `disabled={state.enabled === undefined}`.
  - **Default routines:** `busy={busy === row.defaultRoutineId}` and `disabled={busy !== null && busy !== row.defaultRoutineId}`.
  - **RoutinesList:** `busy={busy === row.routineId}`, and `disabled` keeps today's rule except `busy !== null` becomes `busy !== null && busy !== row.routineId`.
  - No failure toasts: each switch already shows a `Notice`.
- [ ] **Step 4: Verify.** Run the Task 2 block, with `vitest run src/components/routines src/__tests__/routines-list.test.tsx`.
- [ ] **Step 5: Commit:** `refactor(channel-web): routine switches show busy while their change is out (S6b-2)`.

### Task 13: Docs, stale lines and the census [tier: mechanical]

**Files:** all modify.

- **The design's census, `docs/superpowers/specs/2026-12-11-project-ax-ui-s6b-editing-design.md:25-26`.** This is the line that made "sheets → menus" look like a pure mapping.
  - Before: "**Seven sheets that only hold buttons:** `SettingsLayout`'s `SheetRow` callers and the sign-in providers sheet."
  - After: "**Seven sheets that mostly hold buttons:** `SettingsLayout`'s `SheetRow` callers and the sign-in providers sheet. Five also hold something to read: a directory listing's details and trust note, a model's ref, a person's hourly use and pause note, a sign-in method's Client ID, and where people sign in to a connector. (Corrected by the S6b-2 plan; it said "only hold buttons".)"
- **The design's S6b-2 scope, `:97`.** Append: " What a sheet held to read moves onto the row or into an inline expand. A directory listing, mostly something to read that ends in "Set it up", opens in a `FormDialog` instead (S6b-2 plan)."
- **The roadmap, `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`.**
  - `:47` (the S5b row): "(S6b) `ModelConfigTab`'s hand-built save bar." becomes "(S6b, **closed in S6b-2**: `SaveBar`) `ModelConfigTab`'s hand-built save bar."
  - `:50` (the S6b row):
    - "…S7b-5 shipped without moving it, so it goes to S6b-2)" becomes "…S7b-5 shipped without moving it; S6b-2 moved it)".
    - Then, in the same cell (before ` | S5b, S6a |`), append: " **S6b-2 built** (`SaveBar`: one sticky "Unsaved changes / Discard / Save" bar on every settings save, kept clear of focus by the page frame; the four "Saved." flashes are toasts; `SheetRow` and the sign-in method sheet are gone — row actions are on `ListRow` menus, and a directory listing opens in a `FormDialog`; the autosave switches show `busy`; the workspace ConnectorsTab view dialog is a view-only `FormDialog`)".
- **The follow-ups, `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`.**
  - `:170`: prefix "**CLOSED in S6b-2:**" and append "Picking a skill, or Cancel, lands on "Attach skill", or on the new row's Detach when nothing is left to attach; Detach lands on the next row."
  - `:175`: prefix "**CLOSED in S6b-2:**" and append "Pinned by `SkillsAppStore.test.tsx`."
  - `:176`: prefix "**CLOSED in S6b-2:**" and append "The abilities switches use `busy`, and so do the sign-in method, self-improvement, default routine and routine switches."
  - `:275`: prefix "**CLOSED in S6b-2:**" and append "Its first caller is the workspace ConnectorsTab's "See everything it can do"."
  - `:276`: prefix "**CLOSED in S6b-2:**" and append "A view-only `FormDialog` ("Done")."
  - **Add "## S6b-2 follow-ups"** at the end:
    - AgentView's rail Sheet is the last shadcn `sheet` importer. S6b-4's sheet ban needs a package home for it.
    - There is no unsaved-changes guard yet. Leaving a settings page, or switching AgentSettings sections, with a draft drops it without asking; only ModelsTab has `beforeunload`. S6b-3's guard should cover every `SaveBar` page.
    - On the global Skills page, Installed rows don't offer "Edit workspace skill" to an admin; the agent page does. Parity was kept in S6b-2.
    - Usage limits are edited inside inline expands, and so is Branding's Dark logo. Rule 4 says an expand is for reading. Both are pre-existing.
    - "Advanced" is a `Disclosure` summary, 18px tall on desktop (TASK-1328).
    - Walk findings: any "lost" or "look-only" findings go here once the walk runs.
- **`DESIGN.md:143`** ("Cards and fields"). Append: "Settings pages save through `SaveBar`: it appears only while something is unsaved, sticks to the bottom of what it saves (the page keeps a focused control clear of it), and offers Discard and Save. A save that lands says so in a toast, never a "Saved." line."
- **`CLAUDE.md:154`:** no edit. It is still accurate: `Sheet` stays, for AgentView.

- [ ] **Step 1: Make the edits.**
- [ ] **Step 2: Census.** Each command prints exactly what follows it.
  - `grep -rn "SheetRow\|SettingsLayout" packages/channel-web/src`: nothing.
  - `grep -rnE "savedOk|✓ Saved|>Saved\.<|'Saved\.'" packages/channel-web/src/components --include='*.tsx' | grep -v __tests__`: nothing.
  - `grep -rlE "from '@/components/ui/(dialog|sheet)'" packages/channel-web/src --include='*.tsx' | grep -v __tests__ | sort`: the S6b-3 files (AuthoredSkillsSection, DefaultRoutinesSection, RoutinesList, ConnectorEditDialog, LegacyConnectorEditDialog, RemoteMcpConnectorForm, SkillsAppStore, AppGrantEditor, AudienceDialog, ShareConfirmDialog, TaskDialog) and AgentView.
  - `grep -rn "onCloseAutoFocus" packages/channel-web/src/components | grep -v "/ui/"`: TaskDialog, AppGrantEditor, TaskFinishDate and `use-held-through-close.ts` only.
  - If any shadcn module under `components/ui/` now has zero importers, delete it and add it to `uiModules` in `eslint.config.mjs`. None is expected.
- [ ] **Step 3: Commit:** `docs: S6b-2 built — roadmap, design census and follow-ups (S6b-2)`.

### Task 14: Security checklist, gate and PR notes [tier: sensitive]

- [ ] **Step 1: `security-checklist`.** Walk the skill over the whole diff (`git diff origin/main...HEAD`). Confirm each point with a test already in Tasks 8–11:
  - registry text in the listing dialog is text only, with no `href` or `src`;
  - "Set it up" still sits under the trust note;
  - agent-written skill descriptions are never in an attribute this PR adds (as sheet-row buttons, authored titles sat in a `title` attribute; plain rows drop it);
  - the last-sign-in-method guard counts in-flight switch-offs;
  - a Client ID is a public identifier (`AuthProviderEntry` carries no secret);
  - Clear branding, which deletes the uploaded logos for everyone, now asks first;
  - a `busy` capability switch swallows a second flip;
  - no new dependency, and no hook, IPC or sandbox change.

  Note what predates this PR (a truncated `ListRow` title puts its full text in `title`) rather than fixing it here. The note goes in the PR body.
- [ ] **Step 2: Rebase check,** then the gate:

  ```bash
  pnpm build
  pnpm lint
  node scripts/ui-suppressions-ratchet.mjs origin/main
  pnpm test:eslint-rules && pnpm test:scripts
  pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck
  pnpm --filter @ax/channel-web test && pnpm --filter @ax/channel-web exec tsc -b
  DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm -r --no-bail run test
  ```

  Everything passes, and the ratchet prints `ok`.
- [ ] **Step 3: PR notes, to a file only:** `~/ax-ui-eval/s6b-2/pr-body.md`. No push, no PR. The controller opens the PR and owns the walk and the screenshots, which never go in the repo. Use the S7b plan's Appendix B:
  - title: `(ds) @project-ax/ui S6b-2: SaveBar — one save model for settings, toasts for "Saved.", and row menus instead of sheets`;
  - the directive verbatim at the top, then "Reviewers: compare function, not look. A look-only difference is at most Minor.";
  - **deliberate changes:**
    - the fixed "Save"/"Discard" words;
    - Discard on Storage, Instructions, Advanced and Skills;
    - Storage's Save appears only once something differs;
    - Clear branding asks first (rule 5);
    - sheets are row menus;
    - a directory listing opens in a dialog with Cancel;
    - usage details expand inline;
    - the model ref and the Client ID show on their rows;
    - agent-page skill rows use menus, and every row trigger is "⋯";
    - the new toasts and their copy;
    - the sign-in guard fix (a bug, with its test);
  - the census from Task 13;
  - the security note;
  - "Boundary review: none — no hook changes";
  - a **walk checklist** for Chromium (jsdom focus tests aren't evidence). On each: Save from the keyboard, Discard, a failed save, and the 390px bar. Plus:
    - ModelsTab's impact confirm;
    - Clear branding;
    - Skills attach and detach;
    - each row menu;
    - the listing dialog's "Set it up" and Safari focus return;
    - the sign-in switches;
  - the S6b-2 follow-ups.

  If the CodeQL rollup fails while every Analyze job is green, look up the alert (`gh api repos/{owner}/{repo}/code-scanning/alerts?ref=<branch>`) and fix the code. Never dismiss it.

---

## Decisions

Recorded in `.claude/memory/decisions/2026-12-12-S6B2-1.md`. The builder appends its own rows below the planner's.
