# S8-2: the tasks and routines area at zero UI-lint suppressions

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking. Each task heading carries one tier tag; map it to a model and effort without re-deciding.

**Goal:** every frozen UI-lint violation in the tasks and routines area of `packages/channel-web` is gone. That is 206 suppressions in 22 files, and nothing new is frozen in their place. Two S8-1 follow-ups also close: "Active days" is said once, and TasksPage's "Show N paused" button keeps its touch size.

**Census** (S8-1 head `83f3aa8af`; ESLint with an empty suppressions file over the 22 files, which matches `eslint-suppressions.json` exactly). Total 206: `ax-ui/no-raw-elements` 98, `ax-ui/no-classname` 76, `ax-ui/no-arbitrary-values` 32.

| File (`packages/channel-web/src/components/…`) | Total | Task |
|---|---|---|
| `workspace/TaskPage.tsx` | 66 | 6 (2), 8 (25), 9 (39) |
| `workspace/TodayTaskGroup.tsx` | 31 | 6 |
| `workspace/TaskSteps.tsx` | 20 | 7 |
| `workspace/TaskAppConnection.tsx` | 14 | 4 |
| `workspace/TasksPage.tsx` | 10 | 5 |
| `workspace/TaskNotes.tsx` | 9 | 4 |
| `workspace/TaskAppUpdates.tsx` | 8 | 4 |
| `workspace/task-bits.tsx` | 4 | 8 |
| `workspace/RepeatTaskBody.tsx` | 3 | 4 |
| `workspace/TaskReplyBox.tsx` | 3 | 4 |
| `workspace/TaskFinishDate.tsx` | 1 | 4 |
| `workspace/TaskMarkDone.tsx` | 1 | 6 |
| `workspace/TaskUpdates.tsx` | 1 | 4 |
| `routines/FireRowsTable.tsx` | 8 | 3 |
| `routines/RoutinesList.tsx` | 7 | 3 |
| `routines/RunWarning.tsx` | 6 | 3 |
| `routines/RoutineConsentSection.tsx` | 4 | 3 |
| `routines/RoutineEditor.tsx` | 3 | 3 |
| `routines/AgentSelfImprovementSection.tsx` | 2 | 3 |
| `routines/FireNowControl.tsx` | 2 | 3 |
| `routines/TriggerChip.tsx` | 2 | 3 |
| `routines/WebhookAddressFields.tsx` | 1 | 3 |

Line numbers in this plan are from `83f3aa8af`. S8-2 branches off `main` after S8-1 (#1327) merges, so Task 1 Step 0 re-runs the census on the real base and the builder re-reads each site before editing it.

**The census command** (used in Task 1 Step 0, at the end of every migration task, and in Task 10):

```bash
# Shell-agnostic on purpose: the Bash tool runs zsh, which does NOT word-split an unquoted "$FILES", so a
# `eslint … $FILES` form would lint one bogus path and print a false 0. The list goes through a file and xargs,
# and the node step refuses a result that doesn't hold exactly 22 files.
cd <worktree>
EMPTY=$(mktemp -t s8-2-empty); echo '{}' > "$EMPTY"
LIST=$(mktemp -t s8-2-files)
sed 's#^#packages/channel-web/src/components/#' > "$LIST" <<'EOF'
workspace/TaskPage.tsx
workspace/TodayTaskGroup.tsx
workspace/TaskSteps.tsx
workspace/TaskAppConnection.tsx
workspace/TasksPage.tsx
workspace/TaskNotes.tsx
workspace/TaskAppUpdates.tsx
workspace/task-bits.tsx
workspace/RepeatTaskBody.tsx
workspace/TaskReplyBox.tsx
workspace/TaskFinishDate.tsx
workspace/TaskMarkDone.tsx
workspace/TaskUpdates.tsx
routines/FireRowsTable.tsx
routines/RoutinesList.tsx
routines/RunWarning.tsx
routines/RoutineConsentSection.tsx
routines/RoutineEditor.tsx
routines/AgentSelfImprovementSection.tsx
routines/FireNowControl.tsx
routines/TriggerChip.tsx
routines/WebhookAddressFields.tsx
EOF
# 1. Live violations, ignoring the frozen file.
xargs pnpm exec eslint --suppressions-location "$EMPTY" -f json < "$LIST" > "$EMPTY.out" || true
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(r.length!==22){console.error("expected 22 files, got",r.length);process.exit(1)}let t=0;for(const f of r){const m=f.messages.filter(x=>x.ruleId&&x.ruleId.startsWith("ax-ui/"));t+=m.length;for(const x of m)console.log(f.filePath.replace(/.*components\//,"")+":"+x.line,x.ruleId)}console.log("live total",t)' "$EMPTY.out"
# 2. What the frozen file still holds for these files.
node -e 'const fs=require("fs");const s=JSON.parse(fs.readFileSync("eslint-suppressions.json","utf8"));const scope=fs.readFileSync(process.argv[1],"utf8").trim().split("\n");if(scope.length!==22){console.error("expected 22 paths");process.exit(1)}let n=0;for(const [k,v] of Object.entries(s))if(scope.includes(k)){const c=Object.values(v).reduce((a,r)=>a+r.count,0);n+=c;console.log(k,c)}console.log("frozen total",n)' "$LIST"
rm -f "$EMPTY" "$EMPTY.out" "$LIST"
```

Verified by the planner on `83f3aa8af`: live total 206, frozen total 206.

Step 1's per-line list is the to-do list for a file. A file is done when it has no lines there.

---

## Package changes owned by S8-2

This is the whole list. Every other package file is untouched. Cross-check it against S8-4's list.

| Package part | Change | Files |
|---|---|---|
| `Text` | Two new optional props: `spoken?: string` (the words a screen reader says instead of the shown ones) and `live?: 'polite' \| 'off'` (a visible status line). | `packages/ui/src/components/Text.tsx`; `packages/ui/src/components/Text.stories.tsx` (stories `Spoken`, `Live`); `packages/ui/src/__tests__/text.test.tsx`; `packages/ui/src/__tests__/props.test-d.ts`; `packages/ui/ui.css` (regenerated by `pnpm --filter @project-ax/ui run gen` for `empty:ax-sr-only`) |
| `ToggleGroup` | `inFieldset: true` as the alternative to `label`. Exactly one of the two is given (a props union). The group keeps `role="group"`, `aria-invalid` and `aria-describedby`, but gets no name of its own: the enclosing `Fieldset`'s legend names it. | `packages/ui/src/components/ToggleGroup.tsx`; `packages/ui/src/components/ToggleGroup.stories.tsx` (story `InFieldset`); `packages/ui/src/__tests__/toggle-group.test.tsx`; `packages/ui/src/__tests__/props.test-d.ts` |
| `IconButton` | One new optional prop, `description?: string`. It is read as the button's description only, from a `hidden` node, the way `disabledReason` already is. | `packages/ui/src/components/IconButton.tsx`; `packages/ui/src/__tests__/button.test.tsx` (inside the existing `describe('IconButton')` block only) |
| `TimelineFold` (new export) and `type TimelineFoldProps` | A run of entries folded into one item of a `Timeline`: a `li` holding a `Disclosure` whose content is a nested `Timeline`. | `packages/ui/src/components/Timeline.tsx`; `packages/ui/src/index.ts` (the Timeline export line); `packages/ui/src/components/Timeline.stories.tsx` (story `WithFold`); `packages/ui/src/__tests__/timeline.test.tsx`; `packages/ui/src/__tests__/props.test-d.ts` |
| (test only) touch floor | A new test file pins the 44px touch floor below `md` on a `size="sm"` `Button` and `IconButton`. No product change. | `packages/ui/src/__tests__/touch-floor.test.tsx` (new) |
| Story baselines | New PNGs for the four new stories only. | `packages/ui/stories-test/__screenshots__/…` |

**Not added or changed:** `Button` (no `tone="danger"`; that is S8-4's), `Stack`, `Inline`, `Grid`, `Section`, `Notice`, `List`/`ListRow`, `Fieldset`/`FieldsetFrame`, `Heading`, `StatusBadge`, `Tooltip`, `Announcer`.

**Collision notes for the cross-check:**
- **`Text.tsx` is the likeliest clash.** S8-4's scope has visible status lines that `Text live` fits exactly: `workspace/AgentSlackBot.tsx:206` (`p role="status"`) and `workspace/AddConnector.tsx:510` (`span role="status"` in a `ListRow` meta). If S8-4 plans its own live-text API, one of the two plans must adopt the other's before either merges. The same applies to any S8-4 prop on `Text`.
- `index.ts`: S8-2 changes only the line that exports `Timeline`/`TimelineEntry`.
- `button.test.tsx`: S8-2 edits only the `describe('IconButton')` block. S8-4's `Button tone="danger"` tests belong in the `Button` block, so the hunks shouldn't touch. The touch-floor pin is in a new file for the same reason.
- `props.test-d.ts`: S8-2 appends its own `describe` block at the end.
- Docs: the roadmap's S8 row (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:55`) is one line that both PRs append to. The spec's `IconButton` row (`docs/superpowers/specs/2026-11-24-agent-first-ui-design.md:195`) sits right after the `Button` row that a danger tone would touch. The second PR to merge rebases and re-applies its sentence; that is a trivial conflict.
- `eslint-suppressions.json`: both PRs prune it. On a rebase, take main's file and run `pnpm lint:ui:prune` again; never hand-merge it.

## Composites planned (channel-web, each wrapped where it is used in `<CustomSection reason="…">`)

| Composite (`packages/channel-web/src/composites/`) | Used by | Why no package part does it (the `reason`) |
|---|---|---|
| `TodayTaskBlock.tsx` | `TodayTaskGroup` | "No package part is a list item holding a named group with its own heading, and Text can't clamp a line to two with its whole text on hover." `ListRow` can't hold a heading or a named group, and `Section` would make each block a landmark. |
| `TaskStepItem.tsx` | `TaskSteps` (both `StepRow` and `DoneStep`) | "No package row holds a step's box, words that are a Tab stop for their tooltip, an editor and options, and dims while a change to it is out." |
| `MetaChip.tsx` (moved out of `workspace/task-bits.tsx`) | `TaskPage` `MetaRow` | "No package part is a short fact whose whole sentence shows in a tooltip on hover and keyboard focus." The package `Tooltip` needs a focusable child, and the package has no focusable text. |
| `AppConnectionStatus.tsx` | `TaskAppConnection` | "No package part is a live region over several lines, and the package has no bulleted list." `Text live` is one line; the refusal reasons are a `ul` of sentences. |

**Architecture.** First the package gains four small things (Tasks 1–2), each with tests and stories and each used by a caller in this PR. Then channel-web moves file by file (Tasks 3–9), following one mapping table. Four composites carry what the package can't say. Task 10 proves the census is at 0 and runs the light security walk. Task 11 makes the story baselines and runs the gate. Task 12 writes the docs and the decisions shard.

**Tech Stack:** React 19, TypeScript (`exactOptionalPropertyTypes` on), `@project-ax/ui` on Radix, the restricted `ax-` Tailwind preset, Vitest + Testing Library (jsdom), Storybook 10 + Playwright + axe in the digest-pinned Docker image.

**Spec:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`:
- §5.1: the text roles (`meta` is the muted secondary line).
- §5.4: the component rows, and "anything not on this list needs a design-system task". This PR is that task for `TimelineFold` and for the new `Text`, `ToggleGroup` and `IconButton` props.
- §6.3: rules 1–11. Rule 10 means no nested cards.

The roadmap's S8 row is `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:55`.

**User directive (binding on every task, review and before/after comparison):** "Functionality must stay the same, not the look and feel. The main goal is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements." In order of preference: an existing package part; then a package extension a real caller here needs; then, last, a composite, each with its reason.

## Calls this plan makes (rulings; the code and spec answered each one)

1. **`Text spoken` is the one "shown, not said" pattern.** Seven sites in scope do the same thing by hand: visible words in an `aria-hidden` span, with the sentence beside them in a hidden `Text` (`task-bits:68`, `TaskFinishDate:232`, `TaskSteps:492`, `TaskPage:1389`, `:1409`, `:1670`, `TasksPage:470`). S8-3 has two more (`MemoryCorrection:694`, `LearnedInChat:535`). That makes it a package pattern, not a composite.
   - `spoken=""` covers the one site that hides words without replacing them: `PollLine` while a reply's check-in runs ("the reply box already said it").
   - The spoken span's only class is `ax-sr-only`. TaskPage tests find hidden sentences with `selector: '.ax-sr-only'`.
2. **`Text live` is the one visible live line.** Eight `role="status"` lines in scope become `Text live="polite"`:
   - `FireNowControl:74`, `RoutineEditor:487`, `RoutinesList:268`, `WebhookAddressFields:62`, `TaskPage:724`, `TaskReplyBox:259`, `TaskSteps:591`;
   - `RepeatTaskBody:85`, whose `aria-live="off"` while the page's own line is talking becomes `live="off"`.
   An empty live line takes no room (`empty:ax-sr-only`). That is what `TaskPage:724`'s `empty:sr-only` and `TaskSteps:591`'s `empty:-mt-2` did by hand, and it stays in the accessibility tree, so its first words are still said. Each line stays mounted exactly where it was mounted before.
   The ninth site, `TaskAppConnection:40`, is several lines plus a list in one region, so it goes in the `AppConnectionStatus` composite.
3. **Active days: `ToggleGroup inFieldset`.** Before S8-1, channel-web's selector dropped its `aria-label` inside a Fieldset (`inFieldset`, removed in `fa2e7cadd`). The package ToggleGroup requires `label`, so both Fieldset callers now say "Active days" twice.
   - The package option brings back the old behaviour: an unnamed `role="group"` with `aria-invalid` and `aria-describedby` kept. The legend names it once.
   - `ActiveHoursDaySelector` always passes `inFieldset`, because both its callers wrap it in a `Fieldset`.
   - Rejected: the root with no role (a generic `div` can't carry `aria-invalid` or the TaskForm error description); a field form of `ToggleGroup` that renders its own fieldset (a bigger API that duplicates `Fieldset`).
4. **TasksPage's Reply describes itself with `IconButton description`.** Today a raw `<span id hidden>` holds the task name, so a list of "Reply" buttons says which task each is for. The new prop renders the same kind of `hidden` node inside `IconButton`, as `disabledReason` does.
   - Rejected: a visually hidden `Text` (browse mode would read the name again after the row); "Reply to {name}" as the label (it changes the name and the tooltip).
5. **`TimelineFold` for TaskUpdates' folded run.** A run of on-track check-ins folds into one item between entries (`TaskUpdates:161`, a raw `li`). Its place in the order is the function, so it can't move out of the list.
   - The extension is a few lines in `Timeline.tsx` that reuse `Disclosure` and `Timeline`. The order of preference puts a package extension ahead of a composite that would be nothing but a `li`.
6. **Focus landings use `Text landing` and ids.** Layout parts get no `ref` or `aria-*` props (S7b-2's ruling against widening `Stack` stands).
   - `TaskNotes` "Notes cleared." and TaskPage's `DoneBanner` line become `Text landing ref`.
   - TaskPage's action note becomes `Text role="meta" landing ref id` (see call 7).
   - `useMarkDone`'s `controlsRef` becomes `controlsId` (`useId`). The callers render `Stack id={markDone.controlsId}`, and the hook finds the element with `document.getElementById`, as TaskPage already does for `boxId` (`:625`).
   - `RoutinesList`'s removal fallback moves from the root `div tabIndex=-1` to its intro line, `Text role="meta" landing ref`. The intro is visible and always rendered.
   - `RoutineConsentSection` keeps its named `<section aria-label="Task permissions" tabIndex={-1} data-return-focus>` with the `className` removed and a `Stack` inside. A bare named `section` is lint-clean and stays the same landmark; the package `Section` would add a heading.
7. **TaskPage's paused note is shown.** Today `PAUSED_NOTE` is `sr-only focus:not-sr-only` (hidden until focus lands on it), and the package refuses hidden landings by design (`Text`: "Hidden words are never a landing").
   - Every note is now a visible `Text role="meta" landing`. Function is kept: it still describes the disabled buttons (`aria-describedby={noteId}`), it is still read once, and it is still the focus fallback.
   - The look changes: a paused task shows "Paused. It won't check in until you resume it." under the meta chips. The line explains the pill.
   - Rejected: `visuallyHidden="until-focused"` on `Text` (package API for one site); a hidden note that isn't a landing (a hidden fallback would drop focus on `<body>`).
8. **The latest update's quote marks come from `<q>`.** `TaskPage:1471` is the only CSS-content quote in channel-web (`before:content-['“']`).
   - `<q>` (not a linted tag, no class) adds the browser's own quote marks. Like the CSS marks, they are generated content, so they are never part of the text node: `getByText(update)` still matches, and copy-paste doesn't carry them.
   - The header comment at `:63-65` is rewritten to say `q`.
9. **A Repeat job's two columns become the get-done body's `Grid columns={{ base: 1, lg: 2 }}`.** `Columns` (`TaskPage:1077`) is a 290px side column with no token. Same order and same content; the side column is now half the width. Both task kinds now share one layout.
10. **Long tokens stay wrappable** (measured in S7b-3; see `src/test-utils/flex-shrink.ts`). A `Text` that is a direct item of an `Inline` row is held at its min-content width, so a 120-character token scrolls the page sideways.
    - Agent- or person-written text that sat in a row with `min-w-0` today goes straight into a stretching `Stack`: the words, then an `Inline` with the time and the link. That covers TaskPage's latest update (`:1471`), its ask line (`:1497`) and the ask banner (`:1247`).
    - Inside composites, `ax-min-w-none` does it.
    - Each such site gets a `rowItemsThatWontShrink` pin (as `AgentConversationMemoryNote.test.tsx` does).
    - Rows of our own copy (MissLine's summary, "No update yet", the meta row) stay on `Inline`.
11. **A paragraph inside a `Notice` is `Text role="meta"`.** The Notice body is meta-sized; this is the existing precedent (`GeneralConnectorForm`, `AgentConversation:643`). The colour goes muted, which is a look change. Two paragraphs sit in a `Stack gap="xs"`.
    Sites: `TasksPage:230/233`, `RoutineEditor:478`, `TaskMarkDone:217`, `DoneBanner`.
12. **Titles.** A hover-only `title` on non-focusable text goes when the words are on the page another way:
    - `TriggerChip`'s "When it runs" (the routine row says what it is);
    - TasksPage's fact `title={fact.full}` (the sentence is spoken, and the row opens the task, where it shows);
    - `RunWarning`'s `title` (it only mattered with `truncate`, which no caller passes).
    `TodayTaskBlock` keeps its existing `title`s on truncated and clamped lines. Its composite markup can carry them, and nothing new is put into an attribute.
13. **TasksPage's late fact** uses `StatusMark tone="danger"` before a `Text role="meta" inline spoken`, instead of a `StatusBadge` around it. A `Text` inside the badge would paint over the badge's danger colour with its own. The red mark keeps the cue.
14. **`RunWarning`** becomes a `Text role="meta" wrap="words"` that holds:
    - an inline `StatusMark tone="warning"` (no flex row, so no long-token hold);
    - the hidden "Warning: " `Text`;
    - the sentence in a `<bdi>`. `bdi` isolates direction as `dir="auto"` did, and the package itself wraps every rendered string in `bdi`.
    Its dead `truncate` and `className` props go: `rg` shows that the only caller, `FireRowsTable:77`, passes neither. The `data-testid` goes too; tests find the line by its text.
15. **`FireRowsTable`'s `PromptCell`** becomes `Stack gap="xs" align="start"`: the prompt in a `Text role="code"` (block code breaks anywhere, as `break-all` did), then "show more"/"show less" as a package `Button intent="quiet" size="sm"`. The copy is unchanged.
16. **`TaskAppUpdates`' named group** (`div role="group" aria-label="App update setup"`) becomes `Fieldset legend="App update setup" hideLegend`, still a group with the same name. The bare wrapper `div` around the AsyncState/Stack switch goes.
17. **MetaChip's dead `emphasis` and `className` props go** when it moves into the composite: `rg` shows that TaskPage's three uses pass neither.
18. **"Show N paused" touch size.** The button is already a package `Button intent="quiet" size="sm"`, which has a 44px floor below `md` (`ax-min-h-touch ax-min-w-touch md:ax-min-h-none md:ax-min-w-none` in `ButtonBase`). The meta line becomes `Inline gap="sm" wrap`, so nothing caps the button's height.
    - Task 2 pins the floor in the package (`touch-floor.test.tsx`).
    - The S8-walk row measures the button at 390px; jsdom can't measure layout.
19. **Security (light) runs once, PR-wide, in Task 10** (the S2b precedent). Every move here keeps untrusted words as React text children, byte for byte, and builds no new attribute from them. Each migration task carries that as a review item; Task 10 walks the three threat models over the whole diff.

## The mapping (S2b-1's rules, which every migration task uses)

| Today | Becomes |
|---|---|
| muted line (`text-muted-foreground`, any size) | `Text role="meta"` |
| 12px muted (`text-xs`, `text-[12px]`, `text-[11px]` muted) | `Text role="caption"` |
| `text-sm`, `text-[13px]`–`text-[15px]` not muted, or a bare `p` | `Text` (role `body`) |
| `font-medium` / `font-semibold` line | `Text role="body-strong"` |
| `whitespace-pre-wrap break-words` (author's line breaks) | `Text wrap="lines"` |
| `break-words` | `Text wrap="words"` |
| `font-mono` | `Text role="code"` (`inline` in a sentence) |
| flex row | `Inline` (default `align="center"`; `items-start` → `align="start"`; `justify-between` → `justify="between"`; `flex-wrap` → `wrap`) |
| flex column | `Stack` |
| gap | `gap-0.5`/`1`/`1.5` → `xs`; `2`/`2.5` → `sm`; `3` → `md`; `4`/`5` → `lg` (ties go down) |
| padding, margin, `leading-*`, `tabular-nums`, `shrink-0`, `self-start`, `pl-[18px]` | dropped (look only) |
| a `p` inside a `Notice` | `Text role="meta"` (call 11) |
| `role="status"` line | `Text live="polite"` (call 2) |
| `aria-hidden` short form + hidden sentence | `Text spoken` (call 1) |
| `tabIndex={-1}` landing `p` with `RESOLUTION_FOCUS_RING` | `Text landing ref` (call 6) |

## Global Constraints

- **Scope.** Edit only:
  - the 22 census files;
  - the extra files named per task (each listed under "Files outside the census list");
  - the package files in "Package changes owned by S8-2";
  - new composites and their tests;
  - tests of the files you touch;
  - `eslint-suppressions.json`;
  - the docs in Task 12.
  **Do not edit `workspace/bits.tsx`** (S8-3 owns it). **Do not add `Button tone="danger"`** (S8-4 owns it).
- No new dependencies.
- In channel-web: no `style` prop, no arbitrary Tailwind values, no `className` on raw elements, and no new raw banned tags outside `src/composites/`.
- Composites:
  - made with `defineComposite({ name, purpose, render })`, one per file;
  - `ax-` preset classes only, with no arbitrary values there either;
  - package parts used inside them wherever they fit;
  - wrapped at every use in `<CustomSection reason="…">`, with a plain-string reason naming what the package lacks (the table above);
  - a test in `src/composites/__tests__/`.
- Never add a suppression. After clearing violations, run `pnpm lint:ui:prune`, then stage `eslint-suppressions.json`. Totals only go down (`node scripts/ui-suppressions-ratchet.mjs origin/main`). On a rebase, take main's suppressions file and prune again; never hand-merge it.
- **Untrusted text stays text.** Task names, updates, asks, notes, steps, prompts and warning sentences (which carry connector names):
  - stay React text children, byte for byte;
  - are never moved into an attribute they weren't in;
  - are never passed to `dangerouslySetInnerHTML` or `Markdown`.
  `spoken`, `aria-label`s and `label`s are our words, or the same words the page already shows.
- **Tests.**
  - Every behaviour assertion stays. Adapt selectors, but never delete an assertion about behaviour.
  - Assertions on look-only classes (sizes, padding, `opacity-60`) are deleted.
  - `sr-only` becomes `ax-sr-only`.
  - A "muted" assertion is re-pinned to `ax-text-fg-muted`, and only where the test says muted (S2b-1).
  - A removed `data-testid` becomes a text or role query.
  - A function-bearing class (wrapping, the touch floor) may be pinned with its `ax-` name.
- Every task ends with channel-web `tsc -b` (it includes test files) and `pnpm lint` clean, and with the census command showing 0 live lines for that task's files.
- Package edits need the gitignored `.ax-ds-task` marker in the worktree root (create it if missing). channel-web tests consume the built `@project-ax/ui` dist, so after a package edit run `pnpm --filter @project-ax/ui run build`. A new `ax-` class in the package needs `pnpm --filter @project-ax/ui run gen` (it regenerates `ui.css`, which `classes.test.ts` checks).
- Imports that a move leaves unused are dropped (`cn`, `RESOLUTION_FOCUS_RING`, `useId`). `lib/consent-focus.ts` keeps exporting `RESOLUTION_FOCUS_RING`, because `MemoryCorrection` (S8-3) still uses it.
- Commit trailer on every commit:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01EQRs7YDj3dHzHhA8jhhgFa`
- Never run kubectl. Never edit the root `.claude/memory/*.md` archives; write shards only, with no `Memory-Rewrite` trailer. Never push.

## Review Focus

1. **Untrusted text stays text** (call 19). In each diff, the children of every agent- or person-written value are unchanged. No new attribute is built from them. `TodayTaskBlock` and `TaskStepItem` render hostile input (`<img src=x onerror=alert(1)>`, `**bold**`) literally, and a test says so.
2. **Said once.**
   - Each `spoken` site says exactly what its old hidden text said, and its shown words are `aria-hidden`.
   - `spoken=""` is used only at `PollLine`.
   - "Active days" is one group name (call 3).
   - Reply's description is still the task name, read only as the description (call 4).
3. **Live lines.**
   - Every old status line is still `role="status"` and still mounted where it was.
   - `RepeatTaskBody` is silent while the page's line talks.
   - `TaskAppConnection`'s one status region still holds every line, including the refusal list (`TaskAppConnection.test.tsx:69`).
4. **Focus still lands**, each with a test run in the person's order:
   - "Notes cleared.";
   - "You marked this done …";
   - the action note, including the paused one;
   - Mark done's confirm, cancel and failure on both pages (`controlsId`);
   - `RoutinesList` after deleting the last row when "New routine" is disabled (now its intro line);
   - `RoutineConsentSection` after Revoke (its section, unchanged).
5. **Long tokens** (call 10). A 120-character token in a latest update, an ask, a step and a Today block wraps. `rowItemsThatWontShrink` returns `[]` from the words to the card.
6. **Lists stay lists:**
   - steps (package `List label="Steps"` holding `TaskStepItem` `li`s);
   - Today blocks (a composite `li` in TodayView's `List`);
   - the refusal reasons (`ul`);
   - the fold (`li` in the outer `ol`).
7. **No suppression added anywhere, and the scope census is 0.** The ratchet falls by 206, or by 206 relative to the rebased base.

## Stale lines this plan corrects (what made the double name and two layouts look true)

- `routines/ActiveHoursDaySelector.tsx:7-11`: "inside a Fieldset whose legend says the same, that is a harmless repeat." This is the line that made the double announcement look acceptable. Rewritten in Task 3.
- `routines/RoutineEditor.tsx:294` and `workspace/TaskForm.tsx:393` ("their own group repeats its name"). Task 3.
- `workspace/TaskPage.tsx:1278-1287`: the get-done body comment describes three rows and spans ("the steps span the first two rows, so About starts under them"). The code under it is a plain `Grid columns={{ base: 1, lg: 2 }}`: four cards in order, filling row by row. Rewritten in Task 8.
- `workspace/TaskPage.tsx:63-65` ("The quote marks … are CSS"). Task 9. Also `:93-95` and `:263` ("hidden text …, shown only when focus lands on it"). Task 8.
- `routines/TriggerChip.tsx:2-4` ("monospace"; the chip isn't). Task 3.
- `workspace/TaskMarkDone.tsx:32-33` and `TaskPage.tsx:1834` (`controlsRef`). Task 6.

## Files outside the census list

| File | Why | Task |
|---|---|---|
| `routines/ActiveHoursDaySelector.tsx` (+ its test) | Active days follow-up | 3 |
| `workspace/TaskForm.tsx` (comment at `:393` only) + `TaskForm.test.tsx:180-184` | the second Active days caller | 3 |
| `src/__tests__/routines-list.test.tsx` | RoutinesList fallback pin | 3 |
| `workspace/__tests__/TaskMarkDone.test.tsx` (harness `:69-75`) | `controlsId` | 6 |
| `workspace/__tests__/task-bits.test.tsx` | MetaChip tests move to the composite's test | 8 |
| `src/composites/{TodayTaskBlock,TaskStepItem,MetaChip,AppConnectionStatus}.tsx` + `src/composites/__tests__/…` | composites | 4, 6, 7, 8 |
| `docs/…` roadmap row, spec §5.4 rows, plan copy, decisions shard | docs | 12 |

---

### Task 1: package `Text`: `spoken` and `live` `[tier: integration]`

**Files:**
- Modify: `packages/ui/src/components/Text.tsx`, `packages/ui/src/components/Text.stories.tsx`, `packages/ui/ui.css` (by `gen` only).
- Test: `packages/ui/src/__tests__/text.test.tsx`, `packages/ui/src/__tests__/props.test-d.ts`.

**Interfaces (Produces):**

```ts
export interface TextProps {
  // …role, inline, truncate, wrap, id, visuallyHidden, working, landing, ref, children: unchanged…
  /**
   * What a screen reader says instead of the words shown. The shown words sit in an `aria-hidden` span; these sit
   * beside them in a span whose only class is `ax-sr-only`. For a short form of a longer sentence ("1/2", said as
   * "Steps · 1 of 2 done"). `''` says nothing: shown, not said (news another live line is already saying).
   * Ignored with `visuallyHidden`.
   */
  spoken?: string | undefined;
  /**
   * A line whose changes are read out: `role="status"` (polite). `'off'` keeps the region but silences it for now
   * (`aria-live="off"`), for a line whose news another live line is saying. Keep it mounted and change its words: a
   * region created already holding words often isn't read. While empty it takes no room (`empty:ax-sr-only`): it stays
   * in the accessibility tree, out of the layout, so a Stack's gap holds no blank line. Ignored with `visuallyHidden`
   * (an unseen live line is `Announcer`).
   */
  live?: 'polite' | 'off' | undefined;
}
```

Render rules:
- `visuallyHidden` is unchanged: the only class is `ax-sr-only`, and `spoken`, `live`, `landing` and `working` are ignored.
- `live`: the element gets `role="status"`, plus `aria-live="off"` for `'off'`, and its class list gains `empty:ax-sr-only`. The pseudo-class variant outranks `ax-m-none`, so check the regenerated `ui.css` holds `.empty\:ax-sr-only:empty`.
- `spoken`: the words, after the `working` band wraps them, go inside `<span aria-hidden="true">`. When `spoken !== ''`, a sibling `<span className="ax-sr-only">{spoken}</span>` follows. This holds for every tag (`p`, `span` with `inline`, `code`). `landing`, `ref`, `id`, `truncate` and `wrap` stay on the outer element.

- [ ] **Step 0 (once, before Task 1):** run the census command on the branch base. Expected: 206, the same per-file totals as the table. If a total differs, re-read that file and adjust its task's site list before starting it.
- [ ] **Step 1: Failing tests** in `text.test.tsx`:
  - `spoken: <button><Text inline spoken="Change finish date">Nov 14</Text></button> is named "Change finish date"; "Nov 14" is in the DOM inside an aria-hidden span`.
  - `spoken="": the shown words are aria-hidden and no ax-sr-only span is added`.
  - `spoken with working: the band span is inside the aria-hidden span`.
  - `spoken with visuallyHidden: one element, class exactly ax-sr-only, holding the children; no aria-hidden span`.
  - `spoken with role="code": the code element keeps translate="no" and holds both spans`.
  - `spoken with landing and ref: the outer element has tabIndex=-1 and is the ref`.
  - `live="polite": role="status", no aria-live attribute, class list contains empty:ax-sr-only`.
  - `live="off": role="status" and aria-live="off"`.
  - `live with visuallyHidden: no role`.
  - `untrusted words stay text: spoken="<img src=x onerror=alert(1)>" and children "<b>x</b>" render as text; no img or b element`.

  In `props.test-d.ts` (a new `describe('S8-2 props')` block at the end):
  - `// @ts-expect-error` for `spoken: 1` and for a React element as `spoken` (`createElement('b')`; the file is `.ts`, so no JSX);
  - `// @ts-expect-error` for `live: 'assertive'` and for `live: true`.
- [ ] **Step 2:** `pnpm --filter @project-ax/ui exec vitest run src/__tests__/text.test.tsx`. Expected: FAIL on the new cases.
- [ ] **Step 3:** Implement. Then run `pnpm --filter @project-ax/ui run gen`, `pnpm --filter @project-ax/ui run build`, `pnpm --filter @project-ax/ui test` and `pnpm --filter @project-ax/ui run typecheck`. Expected: PASS, including `classes.test.ts`.
- [ ] **Step 4: Stories** in `Text.stories.tsx`:
  - `Spoken`: a `body-strong` "1/2" and a `caption` "2 hr ago", each with a spoken sentence;
  - `Live`: a `Stack` of three lines whose middle one is an empty `live` line, so it shows no blank gap, plus one live line with words.
  Baselines come in Task 11.
- [ ] **Step 5:** `pnpm lint`. Commit: `(ds) S8-2: Text spoken and live`.

### Task 2: package `ToggleGroup inFieldset`, `IconButton description`, `TimelineFold`, touch-floor pin `[tier: integration]`

**Files:**
- Modify: `packages/ui/src/components/ToggleGroup.tsx`, `IconButton.tsx`, `Timeline.tsx`, `packages/ui/src/index.ts`, `ToggleGroup.stories.tsx`, `Timeline.stories.tsx`.
- Test: `packages/ui/src/__tests__/toggle-group.test.tsx`, `button.test.tsx` (the `describe('IconButton')` block only), `timeline.test.tsx`, `props.test-d.ts` (the S8-2 block), and a new `touch-floor.test.tsx`.

**Interfaces (Produces):**

```ts
// ToggleGroup: `label` leaves ToggleGroupCommonProps; the name becomes a union, intersected with single | multiple.
type ToggleGroupName =
  | { /** Names the group. */ label: string; inFieldset?: never }
  | {
      /** Inside a `Fieldset` whose legend names it: the group keeps role="group", aria-invalid and aria-describedby,
       *  but no name of its own, so the legend's name is said once. */
      inFieldset: true;
      label?: never;
    };
export type ToggleGroupProps<V extends string> = (ToggleGroupSingleProps<V> | ToggleGroupMultipleProps<V>) & ToggleGroupName;
// Root: 'aria-label': props.inFieldset ? undefined : props.label. Nothing else changes.

// IconButton: one new prop on IconButtonCommonProps.
/** Read as the button's description and nowhere else: a `hidden` node, as `disabledReason`'s, so reading the page line by
 *  line doesn't say it again. Our words, or a name the page already shows. aria-describedby order: the caller's ids,
 *  then this, then the disabled reason. */
description?: string | undefined;

// Timeline.tsx: a new export, also exported from index.ts with its props type.
export interface TimelineFoldProps {
  /** The toggle's words: what is folded ("3 earlier check-ins, all on track"). */
  summary: string;
  /** Names the folded list, as Timeline's label does. */
  label: string;
  /** The folded entries: TimelineEntry items. */
  children: ReactNode;
}
/** A run of entries folded into one item of a Timeline: a Disclosure whose content is a nested Timeline. */
export function TimelineFold({ summary, label, children }: TimelineFoldProps): JSX.Element;
// <li className="ax-m-none"><Disclosure summary={summary}><Timeline label={label}>{children}</Timeline></Disclosure></li>
```

- [ ] **Step 1: Failing tests.**
  - `toggle-group.test.tsx`:
    - `inFieldset inside <Fieldset legend="Active days" description="…">: exactly one group is named "Active days" (the fieldset); the toggle root is role="group" with no accessible name and no aria-label attribute`;
    - `inFieldset keeps invalid and aria-describedby on the root, and arrow keys still reach every item`.
  - `button.test.tsx`, IconButton block:
    - `description: the button's accessible description is the text, held in a hidden node`;
    - `with the caller's aria-describedby and a disabledReason, the ids are caller, description, reason`;
    - `the tooltip still shows only the label`.
  - `timeline.test.tsx`:
    - `TimelineFold is one listitem of the outer list; closed, its summary button has aria-expanded=false and the inner list isn't shown`;
    - `opened, the inner list is named by label and holds the entries`.
  - `touch-floor.test.tsx`: `a size="sm" Button and a size="sm" IconButton carry ax-min-h-touch and md:ax-min-h-none`. This is the 44px floor below `md`, a function class, so it is pinned.
  - `props.test-d.ts`:
    - `// @ts-expect-error` for a ToggleGroup with both `label` and `inFieldset`, and for one with neither;
    - `TimelineFold` requires `summary`, `label` and `children`;
    - `description` takes a string only.
- [ ] **Step 2:** Run the four test files. Expected: FAIL on the new cases (touch-floor may already pass; then it is a pin, which is fine).
- [ ] **Step 3:** Implement. Export `TimelineFold, type TimelineFoldProps` on `index.ts`'s Timeline line. Run `gen` if a new class appears, then `build`, `test` and `typecheck`. Expected: PASS.
- [ ] **Step 4: Stories:**
  - `ToggleGroup` `InFieldset`: a `Fieldset legend="Active days"` with a description, holding a multiple `ToggleGroup inFieldset` of the seven days;
  - `Timeline` `WithFold`: two entries, a fold of three, then one entry.
- [ ] **Step 5:** `pnpm lint`. Commit: `(ds) S8-2: ToggleGroup inFieldset, IconButton description, TimelineFold`.

### Task 3: `routines/` to zero, and "Active days" said once `[tier: integration]`

**Files:**
- Modify the census files in `routines/`: `AgentSelfImprovementSection.tsx`, `FireNowControl.tsx`, `FireRowsTable.tsx`, `RoutineConsentSection.tsx`, `RoutineEditor.tsx`, `RoutinesList.tsx`, `RunWarning.tsx`, `TriggerChip.tsx`, `WebhookAddressFields.tsx`.
- Modify: `routines/ActiveHoursDaySelector.tsx`, and `workspace/TaskForm.tsx` (the comment at `:393` only).
- Test: `routines/__tests__/{ActiveHoursDaySelector,RoutineEditor,RoutineConsentSection,FireRowsTable,RunWarning,TriggerChip}.test.tsx`, `workspace/__tests__/TaskForm.test.tsx`, `src/__tests__/routines-list.test.tsx`.
- **Consumes:** `Text live` (Task 1) and `ToggleGroup inFieldset` (Task 2).

| Site | Becomes |
|---|---|
| `ActiveHoursDaySelector.tsx:20` | `<ToggleGroup … inFieldset …/>`, with no `label`. The doc comment says the caller's `Fieldset` legend names the days once (the stale "harmless repeat" line goes). |
| `RoutineEditor.tsx:294`, `TaskForm.tsx:393` comments | "The Fieldset names the days and carries their help (and here, their error); the days' own group is unnamed and says what's wrong." |
| `AgentSelfImprovementSection.tsx:194` | `<Text>Skills {agentName ?? 'this agent'} writes</Text>` |
| `FireNowControl.tsx:74` | `<Text role="caption" live="polite">{status}</Text>`, in the same conditional |
| `FireRowsTable.tsx:41-58` | `PromptCell` per call 15 |
| `RoutineConsentSection.tsx:69-75` | `<section aria-label="Task permissions" tabIndex={-1} data-return-focus="routine-consent">`, with no `className`, around `<Stack gap="sm">`. The state row becomes `<Inline justify="between" wrap gap="md">`, and its two Texts sit in a `<Stack gap="none">`. `revoke()` is unchanged. |
| `RoutineEditor.tsx:478` | `<Text role="meta">…</Text>` inside the Notice |
| `RoutineEditor.tsx:487` | `<Text id={`${id}-issue`} live="polite">{…message}</Text>`. The red colour goes; the line is still the fields' description and a status. |
| `RoutinesList.tsx:191-192` | Root becomes `<Stack gap="lg">` (no tabIndex, no data attribute). The intro row becomes `<Inline justify="between" wrap gap="sm">`, and the intro is `<Text role="meta" landing ref={introRef}>`. `:402` becomes `focusAfterRemoval(() => newButton.current, () => introRef.current)`. |
| `RoutinesList.tsx:268` | `<Text role="meta" inline live="polite">{n} app update(s) waiting.</Text>` |
| `RoutinesList.tsx:310` | `<Stack gap="md">` (the `pb-4` goes) |
| `RunWarning.tsx` | Call 14: `<Text role="meta" wrap="words"><StatusMark tone="warning" />{' '}<Text inline visuallyHidden>Warning: </Text><bdi>{text}</bdi></Text>`. The props become `{ text: string }`, and the doc comment is updated. |
| `TriggerChip.tsx:26` | `<Text role="caption" inline>{text}</Text>`. The doc comment drops "monospace". |
| `WebhookAddressFields.tsx:62` | `<Text role="caption" live="polite">{notice}</Text>` (a block line; empty, it takes no room) |

- [ ] **Step 1: Pins first (expected to pass on today's code, unless marked).**
  - `RoutineEditor.test.tsx:169` and `TaskForm.test.tsx:181`: `getAllByRole('group', { name: 'Active days' })[0]` becomes `getByRole('group', { name: 'Active days' })`. That throws while the name is said twice, so it FAILS today and is the regression test the bug-fix policy asks for. The comments say the Fieldset names the days once. `within(days).getByRole('group')` keeps `aria-invalid` and, in TaskForm, the error description.
  - `ActiveHoursDaySelector.test.tsx`: render inside `<Fieldset legend="Active days">`. `group()` is the fieldset. The invalid test checks the inner unnamed group. Add `the days are named once` (`getAllByRole('group', { name: 'Active days' })` has length 1; FAILS today).
  - `RoutineConsentSection.test.tsx`: `after Revoke is confirmed, focus lands on the Task permissions section`. It has no focus test today, so add one.
  - `routines-list.test.tsx`: `deleting the last routine while New routine is disabled lands focus on the intro line`. Read `lib/focus-when-ready.ts` `focusFirst`, which skips disabled targets, to set the case up. Today this lands on the root `div`, so write it to expect the intro text and see it FAIL.
- [ ] **Step 2: Move the files** per the table. Test changes:
  - `RunWarning.test.tsx` finds the line with `getByText(SENTENCE).closest('p')`. The `title` case becomes `the sentence is isolated in a bdi`; the `truncate` case is deleted (the dead prop goes, call 14), keeping `wraps long words` (`ax-break-words`); the hostile-input case stays.
  - `FireRowsTable.test.tsx:92-132`: test-id queries become text queries. `break-words` becomes `ax-break-words`; the muted check becomes `ax-text-fg-muted`; "not destructive" becomes "not inside the danger Notice and no `ax-text-status-danger`".
  - `TriggerChip.test.tsx`: `getByTitle('When it runs')` becomes `getByText(/^webhook \/hook$/)`.
- [ ] **Step 3:** `pnpm --filter @project-ax/ui run build`, then the touched test files, then channel-web `tsc -b`, `pnpm lint`, `pnpm lint:ui:prune` and the census command (routines lines: 0). Expected: PASS, and the frozen total falls by 35.
- [ ] **Step 4:** Commit: `refactor(channel-web): routines on package parts; Active days named once (S8-2)`.

### Task 4: task page parts: TaskAppConnection, TaskAppUpdates, TaskNotes, TaskReplyBox, RepeatTaskBody, TaskUpdates, TaskFinishDate `[tier: integration]`

**Files:**
- Modify: `workspace/TaskAppConnection.tsx`, `TaskAppUpdates.tsx`, `TaskNotes.tsx`, `TaskReplyBox.tsx`, `RepeatTaskBody.tsx`, `TaskUpdates.tsx`, `TaskFinishDate.tsx`.
- Create: `src/composites/AppConnectionStatus.tsx`, `src/composites/__tests__/AppConnectionStatus.test.tsx`.
- Test: `workspace/__tests__/{TaskAppConnection,TaskAppUpdates,TaskNotes,TaskReplyBox,TaskUpdates,TaskFinishDate}.test.tsx`, plus `TaskPage.test.tsx` where it pins Run history's line.
- **Consumes:** `Text spoken` and `Text live` (Task 1), `TimelineFold` (Task 2).
- Touches untrusted content (agent notes, update entries): text-only rule, security walk in Task 10.

**Interfaces (Produces):**

```ts
// src/composites/AppConnectionStatus.tsx
export interface AppConnectionStatusProps {
  /** The lines saying how the connection stands: package Text, with Timestamps inside. */
  children: ReactNode;
  /** Updates turned away: a lead-in line, then one sentence per reason as a bulleted list. */
  refusals?: { lead: ReactNode; items: readonly { key: string; text: string }[] } | undefined;
}
export const AppConnectionStatus = defineComposite({
  name: 'AppConnectionStatus',
  purpose: 'How a task’s app connection stands, as one live region: its lines, then the updates turned away and why, as a bulleted list.',
  render: (p: AppConnectionStatusProps) => /* <div role="status" className="ax-flex ax-min-w-none ax-flex-col ax-gap-sm">
    {children}{refusals && <div className="ax-flex ax-flex-col ax-gap-xs ax-text-meta ax-text-fg-muted">
    <p className="ax-m-none">{lead}</p><ul className="ax-m-none ax-ps-xl ax-list-outside ax-list-disc">
    {items.map(i => <li key={i.key}>{i.text}</li>)}</ul></div>}</div> — the list classes are Markdown's */,
});
```

| Site | Becomes |
|---|---|
| `TaskAppConnection.tsx:36-50` | The root becomes `<Stack gap="md">` and the intro `<Text>`. The status block becomes `<CustomSection reason="No package part is a live region over several lines, and the package has no bulleted list."><AppConnectionStatus refusals={…}>`, holding the main line as `<Text>` (Timestamps inline) and the two meta lines as `<Text role="meta">`. The lead is `<>Updates turned away since <Timestamp …/>:</>`, and each item's text is `` `${item.count} because ${reasons[item.reason]}.` `` |
| `TaskAppUpdates.tsx:36-41` | Call 16: `<Fieldset legend="App update setup" hideLegend>`. The first line becomes `<Text role="meta">`; the bare `<div>` goes, leaving its AsyncState/Stack switch as a direct child; `:41` becomes `<Text>`. |
| `TaskNotes.tsx:108-122` | The root becomes `<Stack gap="sm">`; "Notes cleared." becomes `<Text landing ref={outcome}>` (`useRef<HTMLElement>`); the muted line becomes `<Text role="meta">`; the notes inside `InsetBlock` become `<Text wrap="lines">{notes}</Text>` |
| `TaskReplyBox.tsx:259` | `<Text role="meta" live="polite">{…}</Text>` (the `compact` size split goes; `compact` stays, since it is used at `:273`) |
| `RepeatTaskBody.tsx:85` | `<Text role="meta" live={quiet ? 'off' : 'polite'}>{repeatStatusLine(…)}</Text>` |
| `TaskUpdates.tsx:157-175` | The fold branch becomes `<TimelineFold key={…} summary={`${n} earlier check-ins, all on track`} label="Earlier check-ins">{entries}</TimelineFold>`, and `Fold` is deleted |
| `TaskFinishDate.tsx:232-233` | `<Text inline spoken="Change finish date">{finishByShort(finishBy)}</Text>` |

- [ ] **Step 1: Pins first.**
  - `TaskAppConnection.test.tsx`: the existing `getByRole('status')` assertions must stay green unchanged. Add `the refusal reasons are a list inside the status region`.
  - `TaskNotes.test.tsx`: confirm a pin exists that focus lands on "Notes cleared." after the confirm closes; add one if missing.
  - `AppConnectionStatus.test.tsx`: `one role="status" region holds the lines and the list`; `no refusals, no list`; `a reason renders as text`.
  - `TaskUpdates.test.tsx`: the fold is a `listitem` of "Updates" and opens to "Earlier check-ins".
- [ ] **Step 2: Move the files.**
- [ ] **Step 3:** The touched tests, channel-web `tsc -b`, `pnpm lint`, `pnpm lint:ui:prune` and the census (these seven files: 0). Expected: PASS; frozen total falls by 39.
- [ ] **Step 4:** Commit: `refactor(channel-web): task page parts on package parts; AppConnectionStatus composite (S8-2)`.

### Task 5: TasksPage `[tier: mechanical]`

**Files:**
- Modify: `workspace/TasksPage.tsx`.
- Test: `workspace/__tests__/TasksPage.test.tsx`.
- **Consumes:** `Text spoken` (Task 1), `IconButton description` (Task 2).
- Touches untrusted content (task names, asks): text-only rule, Task 10 walk.

| Site | Becomes |
|---|---|
| `:229-236` | Inside the Notice, `<Stack gap="xs">` holding each conditional sentence as `<Text role="meta">` (call 11) |
| `:262-263` | `<Inline gap="sm" wrap><Text role="meta">Nothing is running right now.</Text>{button}</Inline>`. The button stays the package `Button intent="quiet" size="sm"` with no override (call 18). |
| `:349` | The `span` goes: `{mark}{title}{' '}<Text inline role="meta">{rows.length}</Text>` |
| `:466-472` | `factWords` becomes `<Text role="meta" inline spoken={fact.full}>{fact.short}</Text>`. When late, `<StatusMark tone="danger" />{' '}{factWords}` replaces the `StatusBadge` (call 13). |
| `:506-509` | The hidden `span` goes; `<IconButton … description={row.name} />` replaces `aria-describedby={nameId}`, and `nameId`/`useId` go if unused |

- [ ] **Step 1: Pins first.**
  - The Reply button's accessible description is the row's name; keep or add this, and it passes today.
  - The row's fact is said as its full sentence and shown short.
  - A late fact is marked danger: re-pin to the row's `[data-tone="danger"]`.
  - The paused-toggle focus test stays green.
- [ ] **Step 2: Move.** Then the test file, `tsc -b`, `pnpm lint`, `lint:ui:prune` and the census (TasksPage: 0). Frozen total falls by 10.
- [ ] **Step 3:** Commit: `refactor(channel-web): TasksPage on package parts; Reply's description on IconButton (S8-2)`.

### Task 6: TodayTaskGroup, the `TodayTaskBlock` composite, and Mark done's controls by id `[tier: sensitive]`

Sensitive because a new composite takes over agent-written text, including the existing `title` attributes, and because the Mark done focus path changes on two pages.

**Files:**
- Modify: `workspace/TodayTaskGroup.tsx`; `workspace/TaskMarkDone.tsx` (the hook, and the `p` at `:217`); `workspace/TaskPage.tsx` (only `:1889` and the comment at `:1834`).
- Create: `src/composites/TodayTaskBlock.tsx`, `src/composites/__tests__/TodayTaskBlock.test.tsx`.
- Test: `workspace/__tests__/{TodayTaskGroup,TodayView,TaskMarkDone,TaskPage}.test.tsx`.

**Interfaces (Produces):**

```ts
// useMarkDone (TaskMarkDone.tsx): controlsRef goes, controlsId comes.
//   const controlsId = useId();
//   const controls = () => document.getElementById(controlsId);
//   :128 → controls()?.querySelector('button')   :131 → controls()?.contains(at) === true
// Returned: { …, buttonRef, controlsId: string } (no controlsRef). Callers: <Stack id={markDone.controlsId} gap="sm">.

// src/composites/TodayTaskBlock.tsx
export interface TodayTaskBlockProps {
  /** The named group, the block's root: returnFocusToConsentRegion walks up from it. */
  groupRef: Ref<HTMLDivElement>;
  /** The heading's id; it names the group. */
  headingId: string;
  /** A StatusMark, or null. Kept on the heading's first line (a box as tall as one control-sm line, as TimelineEntry's mark). */
  mark: ReactNode;
  /** The task's name: one line, truncated, with the whole name in its title (as today). */
  name: string;
  /** Said after the name for screen readers only (the mark's word), e.g. ", needs you". */
  state?: string | undefined;
  /** "Task · {agent}": one muted line, truncated, with the whole line in its title. */
  meta: string;
  /** "{agent} thinks this is done.": a strong line under the heading. */
  claim?: string | undefined;
  /** The first line under the heading, clamped to two lines with its whole text in its title; quiet = muted, meta-sized. */
  body?: { text: string; quiet: boolean } | undefined;
  /** The ask held under a miss or a claim: muted, clamped to two lines, with its whole text in its title. */
  held?: string | undefined;
  /** The actions and the reply box (package parts). */
  children: ReactNode;
  /** The approvals' List, indented under the name. */
  approvals?: ReactNode;
}
// Renders: <li><div ref role="group" aria-labelledby={headingId} class="ax-min-w-none">
//   <div class="flex col gap-xs px-md py-md ax-min-w-none"><h2 id …>{mark box}{name span[title]}{state as Text visuallyHidden}{meta span[title]}</h2>
//   {claim p}{body p[title, ax-line-clamp-2]}{held p[title, ax-line-clamp-2]}{children}</div>
//   {approvals && <div class="ax-min-w-none ax-pl-xl">{approvals}</div>}</div></li>
// Indents (the old pl-5) become ax-pl-xl. The heading stays a raw h2, the level it has today. Every agent-written value is a text child, or the same title it has today.
```

- [ ] **Step 1: Pins first, all passing on today's code.**
  - Mark done's focus path on Today and on the task page: confirm, cancel and failure land where `TaskMarkDone.test.tsx` says. Change its harness (`:69-75`) to `<div id={m.controlsId}>` only in Step 2.
  - The Today block is a `listitem` in "Waiting on you" holding a group named by its level-2 heading. The heading says the name and the state.
  - After Mark done, focus returns to the consent region (`TodayTaskGroup.test.tsx`).
  - `TodayTaskBlock.test.tsx`:
    - hostile name, body and held text render literally;
    - `title`s equal the text;
    - clamped lines carry `ax-line-clamp-2`;
    - `rowItemsThatWontShrink` from a 120-character body to the `li` is `[]`.
- [ ] **Step 2: Move.**
  - TodayTaskGroup returns `<CustomSection reason="No package part is a list item holding a named group with its own heading, and Text can't clamp a line to two with its whole text on hover."><TodayTaskBlock …>{actions}</TodayTaskBlock></CustomSection>`.
  - `:270`, and TaskPage `:1889`, become `<Stack id={markDone.controlsId} gap="sm">`.
  - `TaskMarkDone.tsx:217` becomes `<Text role="meta">{untickedLine(unticked)}</Text>`.
  - The hook's doc (`:32-33`) and TaskPage's `:1834` say `controlsId`.
  - Re-pin the muted assertions (`TodayTaskGroup.test.tsx:455`) to `ax-text-fg-muted`.
- [ ] **Step 3:** The touched tests, `tsc -b`, `pnpm lint`, `lint:ui:prune` and the census (TodayTaskGroup and TaskMarkDone: 0; TaskPage's `:1889` gone). Frozen total falls by 34.
- [ ] **Step 4:** Commit: `refactor(channel-web): Today's task block as a composite; Mark done's controls by id (S8-2)`.

### Task 7: TaskSteps and the `TaskStepItem` composite `[tier: sensitive]`

Sensitive because a new composite takes over agent-written step text, its focusable tooltip and its busy state.

**Files:**
- Modify: `workspace/TaskSteps.tsx`.
- Create: `src/composites/TaskStepItem.tsx`, `src/composites/__tests__/TaskStepItem.test.tsx`.
- Test: `workspace/__tests__/TaskSteps.test.tsx`, plus `TaskPage.test.tsx` where it pins steps.
- **Consumes:** `Text spoken`, `Text live`.

**Interfaces (Produces):**

```ts
export interface TaskStepItemProps {
  /** The step's box: the package Checkbox, or on a Done task its state as a picture (aria-hidden; the words say it). */
  box: ReactNode;
  /** The step's words, agent- or person-written: one text child, wrapped. */
  text: string;
  /** The words are our stand-in for a step we can't show: muted. */
  missing?: boolean;
  /** Hidden words said before the text ("Done: "), on a Done task. */
  spokenBefore?: string | undefined;
  /** An id for the words (the options menu points at them). */
  textId?: string | undefined;
  /** Who added it. The words become a Tab stop whose package Tooltip says "added by {addedBy}" (side bottom, repeatsName).
   *  The caller says the same in hidden text among `children`, which is what a screen reader hears. */
  addedBy?: string | null | undefined;
  /** The words stay for screen readers only (ax-sr-only) while the step's editor shows in their place; no Tab stop then. */
  wordsHidden?: boolean;
  /** A change to this step is out: aria-busy on the li, and the row dims (ax-opacity-50, the preset's dim). */
  busy?: boolean;
  /** Under the words: the hidden "added by" line and the editor. */
  children?: ReactNode;
  /** At the end of the row: the step's options. */
  options?: ReactNode;
}
// Renders <li aria-busy class="ax-flex ax-min-w-none ax-items-start ax-gap-sm …">{box}<div class="ax-flex ax-min-w-none ax-flex-1 ax-flex-col ax-py-xs">
//   {words (span: id, tabIndex 0 when addedBy && !wordsHidden, ax-break-words, focus ring as LANDING-style ax- classes)}{children}</div>{options}</li>
```

| Site | Becomes |
|---|---|
| `:489-495` (Section title) | `<ListChecks …/>{' '}<Text inline role="body-strong" spoken={steps.length === 0 ? 'Steps' : `Steps · ${done} of ${steps.length} done`}>{steps.length === 0 ? 'Steps' : `${done}/${steps.length}`}</Text>` |
| `:520` `ul` | `<List label="Steps">`, each row wrapped in `<CustomSection reason="No package row holds a step's box, words that are a Tab stop for their tooltip, an editor and options, and dims while a change to it is out.">` |
| `:591` | `<Text role="caption" live="polite">{…}</Text>`, still mounted with the section |
| `DoneStep` (`:607-620`) | `<TaskStepItem box={<Box aria-hidden="true" …/>} text={step.text ?? STEP_CANT_SHOW} missing={step.text === null} spokenBefore={step.done ? 'Done: ' : 'Not done: '} addedBy={step.byAgent ? agentName : null}>{byAgent hidden Text}</TaskStepItem>` |
| `StepRow` (`:677-713`) | `<TaskStepItem box={<Checkbox …/>} text=… textId={textId} addedBy={step.byAgent && !editing ? agentName : null} wordsHidden={editing} busy={sent !== null} options={!editing && <StepOptions …/>}>{hidden "added by" Text with id={byId}}{children}</TaskStepItem>` |
| `AGENT_TEXT`, `AddedBy` | deleted (the composite owns them) |

- [ ] **Step 1: Pins first, passing today.**
  - A step's `li` is `aria-busy` while its change is out.
  - The words are a Tab stop with an "added by" tooltip only when the agent added them, and not while editing.
  - The words are `ax-sr-only` while editing (re-pin `sr-only`).
  - The options button points at the words (`textId`).
  - The heading is heard as the whole count.
  - The live line is mounted before it has words.
  - The `opacity-60` class assertion is deleted (look only); `aria-busy` carries the state.
  - `TaskStepItem.test.tsx`: hostile text literal; the `li` holds the box, the words and the options; `rowItemsThatWontShrink` from a 120-character step to the `li` is `[]`.
- [ ] **Step 2: Move.**
- [ ] **Step 3:** Tests, `tsc -b`, `pnpm lint`, `lint:ui:prune` and the census (TaskSteps: 0). Frozen total falls by 20.
- [ ] **Step 4:** Commit: `refactor(channel-web): task steps on List and the TaskStepItem composite (S8-2)`.

### Task 8: TaskPage part A, the page frame (and MetaChip as a composite) `[tier: integration]`

**Files:**
- Modify: `workspace/TaskPage.tsx` (the sites below), `workspace/task-bits.tsx` (MetaChip leaves; its file doc points at the composite).
- Create: `src/composites/MetaChip.tsx`, `src/composites/__tests__/MetaChip.test.tsx` (moved from `task-bits.test.tsx`).
- Test: `workspace/__tests__/TaskPage.test.tsx`, `task-bits.test.tsx`.

**Interfaces (Produces):**

```ts
export interface MetaChipProps {
  icon: LucideIcon;
  /** A couple of words beside the icon ("20 min", "Nov 3"); a screen reader hears `description` instead. */
  label?: string | undefined;
  /** The whole sentence: the tooltip on hover and keyboard focus, and what a screen reader hears. Our words. */
  description: string;
}
// <Tooltip label={description} repeatsName><span tabIndex={0} className="ax-inline-flex ax-shrink-0 ax-items-center ax-gap-xs
//   ax-rounded-sm ax-text-meta ax-text-fg-muted + LANDING-style focus-visible ring"><Icon aria-hidden="true" className="ax-h-lg ax-w-lg" />
//   {label !== undefined ? <Text role="meta" inline spoken={description}>{label}</Text> : <Text inline visuallyHidden>{description}</Text>}</span></Tooltip>
```

| Site | Becomes |
|---|---|
| `:89-95`, `:263` comments | Every note is shown; the plain paused line explains the pill (call 7) |
| `:708-719` note | `<Text role="meta" landing ref={noteRef} id={noteId}>{note}</Text>` |
| `:724` live line | `<Text live="polite">{…PollLine…}</Text>` (the comment above keeps its point; "sr-only" becomes "takes no room") |
| `:995-999` MetaRow | `<Inline gap="md" wrap>` + `<Inline gap="xs"><Avatar name={agentName} size="xs" /><Text inline>{agentName}</Text></Inline>` |
| `:1000`, `:1006`, `:1025` | `<CustomSection reason="No package part is a short fact whose whole sentence shows in a tooltip on hover and keyboard focus."><MetaChip …/></CustomSection>`, imported from `@/composites/MetaChip` |
| `:1076-1083` `Columns` | `<Grid columns={{ base: 1, lg: 2 }} gap="lg"><Stack gap="lg">{main}</Stack><Stack gap="lg">{side}</Stack></Grid>`; its doc says "two equal columns from lg" (call 9) |
| `:1264` | `<Stack id={boxId}>` |
| `:1278-1287` comment | "In the DOM in the order a phone shows them (latest, steps, check-ins, About), so reading and Tab order match what's seen (WCAG 1.3.2, 2.4.3). From `lg`, two equal columns filled row by row: the latest beside the steps, then the check-ins beside About." |
| `:1389` PollLine | `<Text inline spoken={poll.startedBy === 'reply' ? '' : undefined}>{repeat ? RUNNING : CHECKING_IN}</Text>` |
| `:1620-1626` DoneBanner | `<Text role="meta" landing ref={doneLineRef}>…</Text>` |
| `:1639-1641` ClaimBanner | `<Inline gap="sm"><Avatar name={agentName} size="sm" /><Heading …/></Inline>` |
| `:1670` aboutMeta | `<Text role="meta" inline spoken={metaWords}>{meta}</Text>` |

- [ ] **Step 1: Pins first.**
  - `:3338`: "its paused line is hidden text" becomes "its paused line shows under the meta row". It asserts `pageNote(PAUSED_NOTE)` is visible and not `ax-sr-only`, and it FAILS today.
  - The note still describes every disabled text button.
  - The landing tests `:2294`, `:2304` and `:2740` (`closest('[tabindex="-1"]')`) stay green.
  - The page live line stays mounted while loading.
  - The meta chips' tooltips and hidden sentences (move `task-bits.test.tsx`'s MetaChip cases into `MetaChip.test.tsx`; re-pin muted to `ax-text-fg-muted`).
- [ ] **Step 2: Move.**
- [ ] **Step 3:** Tests, `tsc -b`, `pnpm lint`, `lint:ui:prune` and the census. TaskPage lines listed above and task-bits: 0. Frozen total falls by 29 (TaskPage 25, task-bits 4).
- [ ] **Step 4:** Commit: `refactor(channel-web): task page frame on package parts; MetaChip composite (S8-2)`.

### Task 9: TaskPage part B, the latest update, the ask and the missed check-in `[tier: integration]`

**Files:**
- Modify: `workspace/TaskPage.tsx` (the sites below, plus any TaskPage line the census still lists).
- Test: `workspace/__tests__/TaskPage.test.tsx`.
- Touches untrusted content (the agent's update and ask): text-only rule, Task 10 walk.

| Site | Becomes |
|---|---|
| `:63-65` comment | "The quote marks around the latest update are the `q` element's own (generated, not text), so they're never part of its text, and our own "can't show" sentence gets none." |
| `:1244-1258` ask banner | `section aria-label` stays; inside the Notice `<Stack gap="sm"><Avatar name={agentName} size="sm" /><Text wrap="lines">{detail.task?.ask}</Text></Stack>` then `{replyBox}` (call 10) |
| `:1404-1415` WhenLine | `<Text role="caption" inline spoken={full ?? ''}><Timestamp value={at} now={now} /></Text>` |
| `:1464` | `{missLine}` (the muted wrapper goes) |
| `:1466-1469` | `<Inline gap="sm"><StatusMark tone="neutral" /><Text role="meta">{…}</Text></Inline>` |
| `:1471-1491` latest | `<Stack gap="xs">{cantShow ? <Text role="meta">{CANT_SHOW}</Text> : <Text wrap="lines"><q>{task.update}</q></Text>}<Inline gap="sm"><WhenLine …/>{link}</Inline></Stack>` (calls 8 and 10) |
| `:1496-1501` ask line | `<Stack gap="xs"><Text role="meta" wrap="lines">{`${agentName} asks: ${task.ask}`}</Text><Inline><IconButton … Reply /></Inline></Stack>` |
| `:1563-1590` MissLine | `<section aria-labelledby={headingId}>` (no class) around `<Stack gap="xs">`. The row becomes `<Inline gap="sm" align="start">` holding `StatusMark`, the hidden `Heading` (unchanged), `<Text>{missSummary(miss)}</Text>`, `WhenLine` and the link. The fix block becomes `<Stack gap="xs" align="start">` with no indent wrapper. |

- [ ] **Step 1: Pins first.**
  - `:1118/:1122`: the update sits in a `q` (`closest('q')`), and "It left an update we can't show." doesn't. Both FAIL today; replace the `before:content` class checks with these.
  - `rowItemsThatWontShrink` from a 120-character update, and from a 120-character ask (both the line and the banner), to the card returns `[]`. These pass today, because each `p` has `min-w-0`, and must still pass after Step 2. Putting the words straight into an `Inline` would make them fail.
  - `:1364`, `:2157` and `:2705` (hidden sentence, h3 "Needs you", "Last update …") stay green.
  - Re-pin the muted ask (`:1385`, `:1847`) to `ax-text-fg-muted`; the `:3557-3558` wrap classes go to their `ax-` names.
- [ ] **Step 2: Move.** Run the census on TaskPage and clear any line left from Task 8 or not listed here.
- [ ] **Step 3:** Tests, `tsc -b`, `pnpm lint`, `lint:ui:prune` and the census (TaskPage: 0). Frozen total falls by 39.
- [ ] **Step 4:** Commit: `refactor(channel-web): latest update, ask and missed check-in on package parts (S8-2)`.

### Task 10: census, whole-branch checks and the light security walk `[tier: sensitive]`

- [ ] **Step 1: Census.** Run the census command. Expected: live total 0 and frozen total 0. Also run `node scripts/ui-suppressions-ratchet.mjs origin/main`; the totals fall by exactly 206 against the base, so record both numbers.
- [ ] **Step 2: No new raw markup outside composites.** Run `git diff origin/main --stat` and `git diff origin/main -- packages/channel-web/src/components | rg '^\+.*<(div|span|p|ul|ol|li|h[1-6]|section)[ >]'`. Expected: only bare named `section`s and none of the banned tags. `rg -n 'dangerouslySetInnerHTML' $(git diff --name-only origin/main)` returns nothing new.
- [ ] **Step 3: Text stays text.**
  - For each untrusted value moved (task name, update, ask, notes, step text, prompt, warning sentence), show the old line and the new line side by side in the report; the child expression is the same.
  - `git diff origin/main | rg '^\+.*(title|aria-label|aria-description)=\{'` lists only lines that existed before in another form (TodayTaskBlock's titles), or our words.
- [ ] **Step 4: `security-checklist` (light, PR-wide).** Invoke the skill and answer its three threat models for this diff:
  - sandbox escape: N/A, with the reason;
  - prompt injection: agent text rendering, as in Steps 2–3;
  - supply chain: no dependency change, and `pnpm-lock.yaml` unchanged.
  Put the note in the PR body draft.
- [ ] **Step 5:** The full channel-web and ui suites: `pnpm --filter @project-ax/ui test` and `pnpm --filter @project-ax/channel-web test`. Expected: PASS. Report anything failing; don't hide it.

### Task 11: story baselines and the gate (the controller runs the gate) `[tier: mechanical]`

- [ ] **Step 1: Baselines.**
  - Run `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock timeout 3600 pnpm --filter @project-ax/ui stories:update` (about 37 min).
  - Expected: every story passes axe, and `git status packages/ui/stories-test/__screenshots__` shows new PNGs for `Text` `Spoken`/`Live`, `ToggleGroup` `InFieldset` and `Timeline` `WithFold` only. A changed existing baseline needs a stated reason, or a fix.
  - Commit: `test(ui): S8-2 story baselines`.
- [ ] **Step 2: Gate,** with `DOCKER_HOST` set:
  - `pnpm build`;
  - `pnpm lint`;
  - `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`;
  - `scripts/memory-append-check.sh origin/main`;
  - `node scripts/ui-suppressions-ratchet.mjs origin/main`.
  Rerun on its own any Docker-backed package that fails under parallel load, and record both runs.
- [ ] **Step 3:** There is no browser step in this plan (no kubectl). The S8-walk rows for the walk card:
  - the paused note now shows;
  - the latest update's time and link sit under the quote;
  - a Repeat job's equal columns;
  - Today blocks, step rows with dividers, and the refusal list;
  - "Show N paused" measured at 390px (≥ 44px tall);
  - a 120-character token in an update, an ask, a step and a Today block at 390px, with no sideways scroll;
  - the RunWarning line with its mark;
  - "Active days" heard once in VoiceOver.

### Task 12: docs, the decisions shard and the PR body `[tier: mechanical]`

**Files:**
- Modify: `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:55` (the S8 row);
- Modify: `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` §5.4 rows `IconButton` (`:195`), `Text, Heading` (`:196`) and `Timeline + TimelineEntry` (`:214`);
- Create: `docs/superpowers/plans/2026-12-15-project-ax-ui-s8-2-tasks-and-routines.md` (a copy of this plan, as S8-1's is in the repo);
- Create: the decisions shard;
- Write: `~/ax-ui-eval/s8-2/pr-body.md`.

- [ ] **Step 1: Roadmap.** In the S8 row, after S8-1's sentence, add:

  > **S8-2 built** (plan `2026-12-15-project-ax-ui-s8-2-tasks-and-routines.md`): the tasks and routines area is at 0 suppressions (206 cleared: no-raw-elements 98, no-classname 76, no-arbitrary-values 32, in 22 files). The package gains `Text spoken` (shown, not said) and `Text live` (a visible status line that takes no room while empty), `ToggleGroup inFieldset`, `IconButton description` and `TimelineFold`. There are four composites: `TodayTaskBlock`, `TaskStepItem`, `MetaChip` and `AppConnectionStatus`. "Active days" is said once. The paused note now shows; the latest update's quotes are a `q`; a Repeat job's columns are equal.

  In the S8-1 follow-ups:
  - mark the Fieldset follow-up done ("→ S8-2 `inFieldset`");
  - for "Show N paused", write "S8-2: package floor pinned; S8-walk measures". LearnedInChat stays for S8-3.

  If S8-4 merged first and edited this line, rebase onto main's line and add the sentence again.
- [ ] **Step 2: Spec rows.**
  - `IconButton`: "`description` is a hidden description (as `disabledReason`)."
  - `Text`: "`spoken` says a sentence in place of a shown short form; `live` makes a visible status line (`'off'` silences it), which takes no room while empty; `landing` is a focus target."
  - `Timeline`: "`TimelineFold` folds a run of entries into one item."
- [ ] **Step 3: Decisions shard.** Run `target=$(scripts/memory-write-target.sh --shard decisions S8-2); mkdir -p "$(dirname "$target")"`. Don't name the variable `path`. Write the draft below to `$target`, replacing the date with today's and adding any builder rulings as rows marked R. Then run `scripts/memory-append-check.sh origin/main`. Expected: ok.
- [ ] **Step 4: PR body** at `~/ax-ui-eval/s8-2/pr-body.md`. It covers:
  - the directive;
  - the census before and after;
  - the "Package changes owned by S8-2" table;
  - the composites with their reasons;
  - a before/after table of function per area (routines, task page, Today, Tasks, steps);
  - the look changes (call 7, the quotes, equal columns, dividers on steps, muted Notice paragraphs, StatusMark for late);
  - Task 10's security note;
  - the S8-walk rows.
  End it with the attribution lines.
- [ ] **Step 5:** `pnpm lint`, `pnpm test:scripts`. Commit: `docs: S8-2 — roadmap, spec rows, plan, shard`.

**Decisions shard draft** (write it as is, adjusting the date and anything the build changed):

```markdown
# S8-2 decisions (`@project-ax/ui` S8-2: the tasks and routines area at zero suppressions)

Design: `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (§5.1, §5.4, §6.3). Plan: `docs/superpowers/plans/2026-12-15-project-ax-ui-s8-2-tasks-and-routines.md`. Rulings made while building are marked R.

| Date | Decision | Rationale | Alternatives |
|---|---|---|---|
| 2026-12-15 | **Scope: 206 suppressions in 22 files (no-raw-elements 98, no-classname 76, no-arbitrary-values 32), measured by ESLint with an empty suppressions file, which matched `eslint-suppressions.json` exactly.** Plus two S8-1 follow-ups: "Active days" said twice, and the "Show N paused" touch size. | The census is the card's premise; it held. | — |
| 2026-12-15 | **The package gains four things, all used in this PR: `Text spoken`, `Text live`, `ToggleGroup inFieldset`, `IconButton description`, and a new `TimelineFold`. No `Stack`/`Inline` props, and no `Button tone` (S8-4's).** | Preference order: existing part, then a package extension a caller needs, then a composite. Each extension removes a hand-rolled pattern (seven "shown, not said" sites, eight live lines) or restores lost function (Active days). | A composite per site (re-implements Text); `ref`/`aria-*` on `Stack` (S7b-2 rejected it). |
| 2026-12-15 | **`Text spoken`: the shown words are aria-hidden, and the spoken sentence sits beside them in an `ax-sr-only` span. `''` says nothing (PollLine's reply case).** | Seven sites in S8-2 and two in S8-3 hand-rolled exactly this. | `aria-hidden` on Text plus a sibling hidden Text (two parts for one idea). |
| 2026-12-15 | **`Text live`: `role="status"`, `'off'` for a silenced region (RepeatTaskBody's quiet), and `empty:ax-sr-only` so an empty line takes no room but stays in the accessibility tree.** | Eight visible status lines; TaskPage's `empty:sr-only` and TaskSteps' `empty:-mt-2` were the same need, done by hand. | A new `LiveRegion` wrapper (an extra div, and it can't sit inline in a meta line); `Announcer` (it is invisible). |
| 2026-12-15 | **`ToggleGroup inFieldset` replaces `label` (a props union): an unnamed `role="group"` that keeps `aria-invalid` and `aria-describedby`. "Active days" is said once.** | Pre-S8-1 behaviour (channel-web's `inFieldset`, removed in `fa2e7cadd`). The stale doc called the repeat "harmless". | A root with no role (loses the error on the group); a ToggleGroup field form with its own fieldset (duplicates Fieldset). |
| 2026-12-15 | **`IconButton description` (a hidden node) for TasksPage's Reply, which names its task.** | The same pattern `disabledReason` already uses; a visually hidden Text would be read again in browse mode. | "Reply to {name}" as the label (changes the name and the tooltip). |
| 2026-12-15 | **`TimelineFold` for TaskUpdates' folded run.** | The fold's place among the entries is the function; a package extension beats a composite that is only an `li`. | A composite `li`; moving the fold out of the list. |
| 2026-12-15 | **Four composites: `TodayTaskBlock`, `TaskStepItem`, `MetaChip` (moved from task-bits) and `AppConnectionStatus`, each in CustomSection with the reason in the plan.** | Each needs something no package part says: a list item with a named group and heading, plus two-line clamps; a step row with a focusable tooltip, editor and busy dim; a focusable fact with a tooltip; a multi-line live region with a bulleted list. | Package `ListRow` heading/role props; a package bulleted list (S8-4 has numbered lists, so it may be a later package task). |
| 2026-12-15 | **TaskPage's paused note is shown, as every note is now a visible `Text role="meta" landing`.** | The package refuses hidden landings; function is kept (it describes the buttons, is read once, and is the focus fallback). The look adds one line explaining the pill. | `visuallyHidden="until-focused"` (package API for one site); hidden and not a landing (focus would fall to body). |
| 2026-12-15 | **The latest update's quote marks come from `<q>`.** | Like the CSS before/after it replaces, they are generated content outside the text node; no package part draws quotes. | Inline “” in the string (changes the text node and the tests' exact matches). |
| 2026-12-15 | **A Repeat job's 290px side column becomes the get-done body's equal `Grid columns={{ base: 1, lg: 2 }}`.** | There is no 290px token; one layout for both task kinds; same order. | A package main+side layout (API for one site). |
| 2026-12-15 | **Long-token rule: agent text that had `min-w-0` in a flex row goes straight into a stretching Stack (latest update, ask line, ask banner), pinned with `rowItemsThatWontShrink`.** | Measured in S7b-3: a Text inside an Inline is held at its token width. | An Inline with the time beside the text (sideways scroll on a phone). |
| 2026-12-15 | **Focus landings: `Text landing` (Notes cleared, the done line, the note, RoutinesList's intro) and `useMarkDone`'s `controlsId` with `document.getElementById`. RoutineConsentSection keeps its bare named `section tabIndex=-1`.** | No ref or ARIA props on layout parts; the bare named section is lint-clean and is the same landmark. | `Stack ref` (rejected in S7b-2); package `Section` (adds a heading). |
| 2026-12-15 | **Titles: hover-only titles go where the words exist another way (TriggerChip's "When it runs", TasksPage's fact, RunWarning). TodayTaskBlock keeps its existing titles on clamped and truncated lines.** | Text has no `title`; the full words are spoken or on the next page. | A `Text title` prop. |
| 2026-12-15 | **TasksPage's late fact: a danger StatusMark before the spoken Text, not a StatusBadge around it.** | A Text inside a badge paints over the badge colour with its own. | Badge with muted text inside. |
| 2026-12-15 | **Dead props removed: `RunWarning` `truncate`/`className` (and its test id), `MetaChip` `emphasis`/`className`.** | `rg`: no caller passes them (YAGNI). | Keep them. |
| 2026-12-15 | **"Show N paused" touch size: the package Button's 44px floor below md is pinned in `touch-floor.test.tsx`; the line becomes `Inline wrap`; S8-walk measures it at 390px.** | jsdom can't measure layout; the floor is the package's. | `size="md"` (no change below md). |
| 2026-12-15 | **Security: one light security-checklist walk, PR-wide, in the sensitive verification task (S2b precedent). Untrusted text stays text children, byte for byte; no new attribute is built from it.** | The moves re-wrap agent text without changing how it is rendered. | A full walk per task. |
| 2026-12-15 | **Parallel with S8-4: Text.tsx is the likeliest package clash (S8-4 has visible status lines); the roadmap S8 line, the spec's Button/IconButton rows and `eslint-suppressions.json` conflict trivially (rebase, re-add, re-prune).** | Both plans were written at once. | Serialize S8-2 and S8-4. |
```

---

## Open questions for a human

None. The look changes in call 7 (the paused note shows), 8 (quotes via `q`), 9 (equal columns), 11 (muted Notice paragraphs) and 13 (a mark, not a badge, for late) all follow from the directive. They are listed for the walk, not left open.
