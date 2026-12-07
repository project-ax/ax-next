# S2b: Text + layout migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop pages from re-deciding text style and spacing. Replace the most-repeated Tailwind class strings on raw elements in `packages/channel-web` with `@project-ax/ui`'s `Text`, `Heading`, `Stack` and `Inline`. The frozen lint suppressions then drop by exactly the number of elements moved.

**The user's directive, verbatim. It governs every before/after judgment in this plan:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

**Architecture:** One new prop, then a mechanical sweep.
- `Text` and `Heading` gain `visuallyHidden`. `sr-only` is one of the four most-repeated strings (43 raw elements), and no package prop could express it until now.
- Each listed element is then swapped for the component its class string maps to. Its children move byte for byte.
- A census script (Appendix A) chose the elements and proves none are left.
- No lint rule changes, so the suppression file only shrinks.

**Tech Stack:**
- React and TypeScript, with `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `verbatimModuleSyntax`.
- Vitest and Testing Library on jsdom.
- ESLint bulk suppressions with `@project-ax/eslint-plugin-ui`.
- Playwright and axe for the walk on kind.

**Spec:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`:
- §5.1, tokens and text roles: "`meta` = the muted secondary line, today in six sizes";
- §5.4, the `Text`, `Heading` row;
- §6.4, step 2.

The card is the S2b row of `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md` (`:41`). Decisions and the alternatives they beat are in `.claude/memory/decisions/2026-12-03-S2B-1.md`.

## PR split

| PR | Branch | Tasks | Scope | When |
|---|---|---|---|---|
| **S2b-1** | `design/project-ax-ui-s2b` (this worktree) | 1–8 | `visuallyHidden`, plus 100 elements in 41 files that import no shadcn field module | now |
| **S2b-2** | `design/project-ax-ui-s2b-2`, cut from `origin/main` | 9–13 | the rest of the list, re-measured | after S6a **and** S2b-1 have merged |

- **Not stacked.** Stacked PRs in this repo have twice merged into their base branch instead of main.
- **This session runs Tasks 1–8 and stops.** S2b-2 happens in a later session. The roadmap row (Task 8) tracks it, as it does S5a-2.
- **Why split.** S6a (fields, forms, tables, tabs, menus, tooltips) is being built in parallel and hasn't pushed yet. It rewrites whole field blocks in the 62 files that import a shadcn field module (`input`, `textarea`, `select`, `checkbox`, `switch`, `radio-group`, `label`, `field`, `input-group`, `command`).
  - S2b-1 stays out of those files.
  - In the other files, S2b-1 leaves alone anything inside S6a's components, so the two PRs touch different lines.
  - After S6a, `TextField` will have absorbed many hints and wrappers, so S2b-2 migrates only what is left.

## The census (2026-12-03, origin/main `8ba08380e`)

**Method (Appendix A).** The census counts every static `className` string on a raw lowercase element in `packages/channel-web/src/**/*.tsx`.
- It leaves out tests, `components/ui/` and `composites/`.
- Classes are sorted, so `flex gap-2 justify-end` and `flex justify-end gap-2` count as one string.
- One element with one class attribute is exactly what `no-classname` and `no-raw-elements` each count once, so the done-when can be checked exactly.
- The spec's 2026-11-24 counts (×87, ×52) predate S3, S4 and S2c.

**The list.** It is the 15 most-repeated strings that a prop can express, plus the three tied with the 15th at 7 uses. That makes 18 strings on 342 elements.

| Uses | String (classes sorted) | Becomes | S2b-1 | S2b-2 now (deferred) | Stays (reason: n) |
|---|---|---|---|---|---|
| 51 | `text-muted-foreground text-sm` | `Text role="meta"` | 19 | 20 | in an S6a component 8, attrs 2, S5a file 1, in a field 1 |
| 46 | `text-muted-foreground text-xs` | `Text role="meta"` | 7 | 17 | in a field 16, in an S6a component 7, attrs 3 |
| 43 | `flex flex-col gap-2` | `Stack gap="sm"` | 3 | 7 | field wrapper 26, attrs 6, tag 5 |
| 43 | `sr-only` | `visuallyHidden` | 18 | 8 | attrs 10, in an S6a component 7, tag 3, in a field 3, S5a file 1 |
| 24 | `flex flex-col gap-4` | `Stack gap="lg"` | 6 | 1 | attrs 17, tag 16 (forms) |
| 17 | `flex flex-col gap-1.5` | `Stack gap="xs"` | 1 | 1 | field wrapper 14, attrs 1, tag 1 |
| 17 | `text-[13px] text-muted-foreground` | `Text role="meta"` | 12 | 1 | S5a file 3, attrs 1 |
| 15 | `flex flex-col gap-3` | `Stack gap="md"` | 7 | 4 | attrs 3, tag 3, in an S6a component 1 |
| 13 | `text-[12.5px] text-muted-foreground` | `Text role="meta"` | 3 | 6 | in an S6a component 4, attrs 1 |
| 11 | `text-[12px] text-muted-foreground` | `Text role="meta"` | 9 | 2 | — |
| 10 | `flex gap-2 justify-end` | `Inline gap="sm" justify="end"` | 4 | 3 | in an S6a component 3 |
| 8 | `flex gap-2 items-center` | `Inline gap="sm"` | 1 | 2 | field wrapper 4, in an S6a component 1, in a field 1 |
| 8 | `flex items-center justify-between` | `Inline gap="none" justify="between"` | 0 | 4 | field wrapper 3, S5a file 1 |
| 8 | `font-medium text-sm` | `p` → `Text role="body-strong"`, `h2` → `Heading` | 2 | 1 | tag 4, attrs 2, in a field 2, in an S6a component 1 |
| 7 | `flex flex-col gap-1` | `Stack gap="xs"` | 1 | 0 | tag 5, attrs 3, field wrapper 1 |
| 7 | `flex flex-col` | `Stack gap="none"` | 1 | 2 | S5a file 2, attrs 1, tag 1, in an S6a component 1 |
| 7 | `flex flex-col gap-5` | `Stack gap="lg"` | 3 | 1 | tag 3, attrs 1 |
| 7 | `flex flex-col gap-0.5` | `Stack gap="xs"` | 3 | 0 | field wrapper 3, in a field 1, S5a file 1 |
| **342** | | | **100** | **80** | 162 (an element can have two reasons) |

**Strings left off the list.** These top-25 strings aren't on it:
- `text-muted-foreground` alone, ×16: a colour with no size is not a role;
- `font-mono` ×10 and `font-sans` ×7: these set only a font family;
- `min-w-0` ×7: `Inline` can't shrink;
- three strings with 6 uses each, below the cutoff: `flex gap-3 items-center`, `flex flex-wrap gap-2 items-center`, `flex flex-wrap gap-2`.

**Upper bound.** With no S6a deferral, today's tree has 275 listed elements in 84 files. That is the upper bound for S2b-1 and S2b-2 together, since S6a will absorb some of them.

## Mapping

**Text.** A "muted string" means `text-sm`, `text-xs`, `text-[13px]`, `text-[12.5px]` or `text-[12px]` together with `text-muted-foreground`. Every one of those sizes becomes `meta`, per §5.1.

| Element | Becomes |
|---|---|
| `<p>` with a muted string | `<Text role="meta">` |
| `<span>` with a muted string | `<Text role="meta" inline>` |
| `<p className="text-sm font-medium">` | `<Text role="body-strong">` |
| `<h2 className="text-sm font-medium">` | `<Heading>` |
| `<h2 className="sr-only">` | `<Heading visuallyHidden>` |
| `<p className="sr-only">` | `<Text visuallyHidden>` |
| `<span className="sr-only">` | `<Text inline visuallyHidden>` |
| `<div>` with a muted string and only inline children (S2b-2 only, 4 elements) | `<Text role="meta">`. It renders a `p`, so the aria snapshot gains a `paragraph`. That is expected. |

**Layout.**

| String | Becomes |
|---|---|
| `flex flex-col` | `<Stack gap="none">` |
| `flex flex-col gap-0.5` / `gap-1` / `gap-1.5` | `<Stack gap="xs">` |
| `flex flex-col gap-2` | `<Stack gap="sm">` |
| `flex flex-col gap-3` | `<Stack gap="md">` |
| `flex flex-col gap-4` / `gap-5` | `<Stack gap="lg">` |
| `flex gap-2 items-center` | `<Inline gap="sm">` |
| `flex gap-2 justify-end` | `<Inline gap="sm" justify="end">` |
| `flex items-center justify-between` | `<Inline gap="none" justify="between">` |

**Rules.**
- Keep `key` and `id`. Children move byte for byte.
- `Text` keeps the `p`/`span` tag and `Heading` renders `h2`. It is `h2` because channel-web has no `HeadingLevelContext` provider, and no package component provides one.
- `Stack` and `Inline` render a `div`.
- A row with no `items-*` class gets `Inline`'s default centring. `Inline` has no `stretch`, and these rows hold same-height buttons.
- Off-scale gaps round to the nearest token, with ties going down. A non-zero gap never becomes `none`.

**Look changes this accepts (the directive):**
- every muted line becomes 13/18;
- `Heading` at `settings/ConnectorsTab.tsx:356` becomes 17/600 (it was 14/500);
- `body-strong` is 15px;
- gaps of 2, 6 and 20px become 4, 4 and 16px;
- rows centre their items.

## What stays, and who owns it

An element on the list keeps its classes in any of these cases.

- **It has an attribute besides `key`/`id`:** `role`, `aria-*`, `ref`, `tabIndex`, `data-*` or a handler. No text or layout component takes them. This covers 51 elements; S5b's `Section` and S6a's `Form` should absorb most of them.
- **Its tag isn't in the mapping:**
  - `section` belongs to S5b;
  - `form` belongs to S6a's `Form`;
  - `ul` is a frozen list;
  - `h3` and `h4` wait on a public heading level;
  - `label` and `input` belong to S6a.
- **It is a field wrapper or a hint beside a field.** A field wrapper is an element with a direct `Label` or form-control child. S6a's `TextField` takes them. This rule applies in phase 1 only.
- **It sits inside `Table*`, `DropdownMenu*`, `Tooltip*`, `Select*`, `Field*`, `Command*` or `Label`.** S6a swaps those in place. This rule applies in phase 1 only.
- **Its file is in an open S5a PR.** S2b-2 picks these up after the PRs merge.
  - S5a-1, #1291: `App`, `UserMenu`, `AdminPane`, `AdminShell`, `AdminSidebar`, `AgentView`, `WorkspaceShell`, `WorkspaceSidebar`.
  - S5a-2: `SidebarChats`, `AdminNavItem`, `AgentSettings`, `SidebarRow`, `AgentFiles`, `BundleFileView`.

## Lint: nothing widens

Rulings R12/R15 say a rule switches on or widens only when its replacement ships.
- `Text`, `Heading`, `Stack` and `Inline` already back S2a's switch-on.
- `visuallyHidden` is a prop, not a replacement for a new tag or module.
- New code already can't add these strings, because `className` on a raw element is a lint error.
- Widening `no-classname` to components would freeze thousands of shadcn `className`s that have nothing to move to.

So every migration only lowers counts. Base totals at `8ba08380e`:

| Rule | Base | After S2b-1 |
|---|---|---|
| `no-classname` | 1100 | 1000 (−100) |
| `no-raw-elements` | 1107 | 1007 (−100) |
| `no-arbitrary-values` | 378 | 354 (−24) |
| `composites-only-preset` | 12 | 12 |
| `no-style-prop` | 7 | 7 |

- The −24 is the `text-[13px]` ×12, `text-[12.5px]` ×3 and `text-[12px]` ×9 elements.
- No S2b-1 file has an `ax-ui` disable comment, so the deltas equal the element counts.

## Global Constraints

- **Pages:** no `className` on an intrinsic element and no new raw `div`/`span`/`p`/`h2`–`h6` (lint).
- **Component props** (no component takes `className`):

  | Component | Props |
  |---|---|
  | `Text` | `role`, `inline`, `truncate`, `id`, `visuallyHidden` |
  | `Heading` | `role`, `id`, `visuallyHidden` |
  | `Stack` | `gap`, `align`, `id` |
  | `Inline` | `gap`, `align`, `justify`, `wrap`, `id` |
- **Space tokens:** none 0, xs 4, sm 8, md 12, lg 16, xl 24, section 32 (px). `meta` is 13/18 and muted.
- **Imports:** import from `'@project-ax/ui'`, merged into the file's existing import.
  - Seven files have no such import yet: `RoutinesTab`, `RunWarning`, `SigningSecretHelp`, `ConnectorRefsCell`, `AgentRail`, `WorkspaceHeader`, `task-bits`.
  - No listed file has a clashing `Text`, `Heading`, `Stack` or `Inline` name.
- **Suppressions:** never hand-edit or hand-merge `eslint-suppressions.json`.
  - Run `pnpm lint:ui:prune` after each migration task.
  - `pnpm lint:ui:suppress` never runs in S2b.
  - For a rebase, follow the recipe below.
- **Build order:** after changing `packages/ui`, run `pnpm --filter @project-ax/ui build` before any channel-web test or build. They resolve the package through `dist/`.
- **Filters:** `pnpm --filter <pkg>` goes before the script name or `exec`.
- **Channel-web tests:** prefix them with `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock`. Six server files need Docker; the rest don't mind.
- **Typecheck:** `tsc` covers channel-web's test files. Run `pnpm --filter @ax/channel-web exec tsc --build`.
- **Hands off S5a-1's files:** don't touch what S5a-1 (#1291) edits:
  - `packages/ui/src/index.ts`, `packages/ui/ui.css`, `packages/ui/src/__tests__/props.test-d.ts`, `packages/ui/stories-test/**`;
  - `packages/channel-web/src/index.css`.

  S2b needs none of them. The one exception is Task 1 Step 4, if `gen` unexpectedly changes `ui.css`.
- **Scratch:** `SCRATCH=/private/tmp/claude-501/s/938951078724/scratchpad/s2b`. Copy Appendices A and B there as `s2b-measure.cjs` and `s2b-tags-only.cjs`.
- **Totals one-liner.** It prints the per-rule totals of a suppressions file:

  ```bash
  node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")),t={};for(const f in s)for(const r in s[f])t[r]=(t[r]||0)+s[f][r].count;console.log(JSON.stringify(t))' eslint-suppressions.json
  ```
- **kubectl:** every call names `--context kind-ax-next-dev`. The default context is production.
- **Walk output** stays in `~/ax-ui-eval/s2b-before-after/` and is never committed (dev data, public repo).
- **The full gate** (Tasks 8 and 13). Every item must be green:
  - `pnpm --filter @project-ax/ui build && pnpm build && pnpm --filter @ax/channel-web build`
  - `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`
  - `pnpm lint`
  - `pnpm typecheck`
  - `git fetch origin && node scripts/ui-suppressions-ratchet.mjs origin/main`, which must print `ok`

## Review Focus

1. **Hidden words flip.** A hidden line could become visible, or a visible one hidden.
   - Hidden words often name or describe something: Today's ", needs you", the Task page's region headings, a visual's description. They must stay in the accessibility tree and be at most 1×1 px.
   - **Pinned by:** the re-pinned `ax-sr-only` assertions (Tasks 2–5); the negative twins (test rule 4); the new VisualFrame assertion (Task 3); the walk's hidden-words check (Task 7).
2. **A `<p>` inside a `<p>`.** A `span` element migrated without `inline` renders a `<p>`. Inside a `<p>` the browser re-parents it and the line moves.
   - **Pinned by:** Task 6's span count and its React nesting-warning grep.
3. **Markup that should stay text.** Agent-written or third-party text that looks like markup (`<img onerror>`, `**bold**`) must stay literal. Examples: task asks and updates, notes, learned facts, a visual's summary, skill-store and directory descriptions.
   - **Pinned by:**
     - the existing as-text tests: `TaskUpdates.test.tsx:177`, `:314`, `:358`; `TodayTaskGroup.test.tsx:364`; `TaskPage.test.tsx:897`, `:1584`;
     - Appendix B, which shows the children didn't change;
     - Task 6's grep for new sinks.
4. **A child dropped, duplicated or re-ordered.** This is most likely while editing a big file. `TaskPage.tsx` has 14 elements in 2,000 lines.
   - **Pinned by:** Appendix B's tags-only check (Task 6). It may print only import hunks.
5. **An `id` or a heading level that something depends on.** The targets are:
   - `aria-describedby`: Mark done's why-line (`whyId`) and VisualFrame's description;
   - `aria-labelledby`: TaskReadingBlock's heading.

   They keep their `id`, and every `h2` stays level 2.
   - **Pinned by:** `TaskPage.test.tsx:2493` and `:2524`; `VisualFrame.test.tsx:95`; `TaskReadingBlock.test.tsx:65` and `:114`; identical aria snapshots in the walk.

## Test rules (every migration task)

1. **Run first, edit second.** Run the task's test files before editing any test. The only failures should be class assertions on elements this task migrated. Any other failure is a regression: a role, name, description, text or order assertion failing. Fix the migration, not the test.
2. **Re-pin `sr-only`.** On a migrated element, `toHaveClass('sr-only')` (or a `className` containing `sr-only`) becomes `ax-sr-only`.
3. **Re-pin `.sr-only` selectors.** A selector that must now find a migrated element becomes `'.sr-only, .ax-sr-only'` if it also finds unmigrated ones. Otherwise it becomes `'.ax-sr-only'`. Precedent: `TaskUpdates.test.tsx:296`.
4. **Twin the negatives.** In every touched test file, put `.not.toHaveClass('ax-sr-only')` on the line after each `.not.toHaveClass('sr-only')`. Without it the negative passes no matter what.
5. **Look-only class assertions.** These pin `text-sm`, `text-xs`, `text-[…]`, `text-muted-foreground`, `font-*`, `gap-*` or `flex*` on a migrated element.
   - Normally, delete that one `expect` and keep the rest of the test.
   - If the test's title, or the comment right above the assertion, says "muted", the test treats the look as behaviour. Re-pin it to `toHaveClass('ax-text-fg-muted')` instead.
6. **Never weaken the rest.** Don't weaken a role, name, description, text or order assertion. Don't delete a whole test.
7. **Report the changes.** List every changed test line with its rule number in the task report.

## The per-site procedure (Tasks 2–5 and 10)

1. **Find each element** by its tag and exact class string, at or near the listed line. Lines are from `8ba08380e`. Within a file, edit from the bottom up so the lines above stay valid.
2. **Replace the opening and closing tags** per the Mapping.
   - Keep `key` and `id` as props.
   - Move the children byte for byte: no re-wrapping, no reformatting of text, no new expressions.
3. **Merge the names you used** into the file's `'@project-ax/ui'` import.
4. **Touch nothing else.** Don't change an unlisted element even if its string matches; it was skipped for a reason. No other edits.
5. **When the code has drifted:**
   - If a listed element no longer matches (its string, tag or attributes changed upstream), skip it and report it.
   - If a new matching element appears that isn't listed, leave it. The next census picks it up.

## Rebase recipe

Use this whenever `origin/main` has moved, and always before opening the PR:

```bash
git fetch origin
git rebase origin/main
# On a conflict in eslint-suppressions.json (expect one per migration commit):
git show origin/main:eslint-suppressions.json > eslint-suppressions.json
pnpm lint:ui:prune        # counts come from the code; prune can only lower them
git add eslint-suppressions.json && git rebase --continue
```

**Other conflicts:**
- **Docs.** `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md` will conflict with S5a-1, which edits the line above S2b's. Keep both sides.
- **Source.** S6a may rewrite a block next to a listed element, as in `task-bits.tsx`'s `Tip` or a `TaskPage` menu.
  1. Take main's side of S6a's hunk.
  2. Re-apply the mapping to any listed element that still exists.
  3. Re-run `node "$SCRATCH/s2b-measure.cjs" . --phase 1`.

**After the rebase**, all of these must hold:
- `node scripts/ui-suppressions-ratchet.mjs origin/main` prints `ok`;
- Task 6's Steps 1–2 hold;
- the touched tests pass.

---

## PR S2b-1

### Task 1: `visuallyHidden` on `Text` and `Heading` [tier: integration]

**Files:**
- Modify: `packages/ui/src/components/Text.tsx`
- Modify: `packages/ui/src/components/Heading.tsx`
- Test: `packages/ui/src/__tests__/text.test.tsx`
- Test: `packages/ui/src/__tests__/ssr.test.tsx`
- Modify: `packages/channel-web/src/composites/TaskReadingBlock.tsx:21`, `:72`, `:97`
- Test: `packages/channel-web/src/composites/__tests__/TaskReadingBlock.test.tsx`

**Interfaces:**
- Produces `TextProps.visuallyHidden?: boolean` and `HeadingProps.visuallyHidden?: boolean`. With the prop set:
  - the element keeps its tag (`p`/`span`/`code`; `h{level}`) and its `id`;
  - its class attribute is exactly `ax-sr-only`.

  Tasks 2–5 and 10 use both props.

- [ ] **Step 1: Write the failing tests.** In `text.test.tsx`, add `screen` to the Testing Library import, then add:

  ```tsx
  describe('visuallyHidden', () => {
    it('Text keeps its tag and id, and its only class is ax-sr-only', () => {
      // each case: render, check, unmount
      // <Text id="t" role="meta" truncate visuallyHidden>x</Text> → tagName 'P'
      // <Text id="t" inline visuallyHidden>x</Text>               → tagName 'SPAN'
      // <Text id="t" role="code" visuallyHidden>x</Text>          → tagName 'CODE'
      // for each: expect(el.id).toBe('t'); expect(el.className).toBe('ax-sr-only');
    });
    it('Heading keeps its level, name and id, and its only class is ax-sr-only', () => {
      render(<Heading id="h" visuallyHidden>Latest update</Heading>);
      const h = screen.getByRole('heading', { level: 2, name: 'Latest update' });
      expect(h.id).toBe('h');
      expect(h.className).toBe('ax-sr-only');
    });
    it('a hidden Heading still takes its level from context', () => {
      // <HeadingLevelContext.Provider value={3}><Heading visuallyHidden>x</Heading></…>
      // expect tagName 'H3' and className 'ax-sr-only'
    });
  });
  ```

  In `ssr.test.tsx`:

  ```tsx
  it('visuallyHidden renders the bare ax-sr-only class on the server', () => {
    expect(renderToString(<Text visuallyHidden>x</Text>)).toBe('<p class="ax-sr-only">x</p>');
    expect(renderToString(<Heading visuallyHidden>x</Heading>)).toBe('<h2 class="ax-sr-only">x</h2>');
  });
  ```

- [ ] **Step 2: Run them and watch them fail.**
  - Run: `pnpm --filter @project-ax/ui exec vitest run src/__tests__/text.test.tsx src/__tests__/ssr.test.tsx`
  - Expected: the four new tests FAIL. The class still carries the role classes.

- [ ] **Step 3: Implement the prop in `Text.tsx` and `Heading.tsx`.**
  - Add `visuallyHidden?: boolean` to each props interface. Its JSDoc: "Keep the words for screen readers only: a region's heading, or what an icon means. The element keeps its tag and `id`; its only class is `ax-sr-only`."
  - When the prop is set, `className = 'ax-sr-only'`. Otherwise use the existing `cx(...)`.
  - Why drop the other classes: `.ax-m-none` comes after `.ax-sr-only` in `ui.css` (`:43` vs `:2`) and would cancel its `margin:-1px`. `ax-truncate` doesn't belong on hidden text.

- [ ] **Step 4: Run the package suite, the generator and the typecheck.**
  - `pnpm --filter @project-ax/ui test`: PASS, including `classes.test.ts`.
  - `pnpm --filter @project-ax/ui gen && git diff --exit-code packages/ui/ui.css`: exit 0, because `.ax-sr-only` is already generated. If it isn't 0, commit the regenerated `ui.css`, and on a rebase regenerate it rather than merging it.
  - `pnpm --filter @project-ax/ui typecheck`: exit 0.
  - **No story.** A hidden line has nothing to screenshot, so no Docker baselines are needed.

- [ ] **Step 5: Make the reading composite the first caller.** In `TaskReadingBlock.tsx`:
  - `:72`: `<h2 id={headingId} className="ax-sr-only">` becomes `<Heading id={headingId} visuallyHidden>`;
  - `:97`: `<p id={noteId} className="ax-sr-only">` becomes `<Text id={noteId} visuallyHidden>`;
  - add `Heading` to the import at `:21`.

  In its test, next to `:65`, add `expect(within(region).getByRole('heading', { level: 2, name: 'Caveman’s reading' })).toHaveClass('ax-sr-only');`.

  This file lives in `src/composites/`, where `no-classname` and `no-raw-elements` are off, so no suppression count moves.

- [ ] **Step 6: Verify.**
  - `pnpm --filter @project-ax/ui build`
  - `pnpm --filter @ax/channel-web exec vitest run src/composites`: PASS. `:65`, `:85` and `:114` are unchanged and green.
  - `pnpm lint`: exit 0.
  - `pnpm --filter @ax/channel-web exec tsc --build`: exit 0.

- [ ] **Step 7: Commit:** `feat(ui): Text and Heading take visuallyHidden; the reading composite uses it`.

### Task 2: Workspace — tasks and Today (29 elements) [tier: integration]

**Files (modify):** the 9 files below.

| File | Line | Element | Becomes |
|---|---|---|---|
| `components/workspace/TaskPage.tsx` | 741 | `div` `flex flex-col gap-2` | `Stack gap="sm"` |
| | 1148 | `div` `flex flex-col gap-4` | `Stack gap="lg"` |
| | 1475 | `span` `sr-only` | `Text inline visuallyHidden` |
| | 1527 | `h2` `sr-only` | `Heading visuallyHidden` |
| | 1632 | `h2` `sr-only` | `Heading visuallyHidden` |
| | 1647 | `p` `text-[13px] text-muted-foreground` | `Text role="meta"` |
| | 1730 | `span` `sr-only` | `Text inline visuallyHidden` |
| | 1773 | `h2` `sr-only` | `Heading visuallyHidden` |
| | 1785 | `p` `text-[12px] text-muted-foreground` | `Text role="meta"` |
| | 1842, 1854, 1867 | `p` `text-[13px] text-muted-foreground` | `Text role="meta"` |
| | 1978, 1986 | `p id={whyId}` `text-[12px] text-muted-foreground` | `Text id={whyId} role="meta"` |
| `components/workspace/TaskUpdates.tsx` | 126 | `h2` `sr-only` | `Heading visuallyHidden` |
| | 130 | `p` `text-[13px] text-muted-foreground` | `Text role="meta"` |
| `components/workspace/RepeatTaskBody.tsx` | 89 | `h2` `sr-only` | `Heading visuallyHidden` |
| | 96 | `p` `text-[13px] text-muted-foreground` | `Text role="meta"` |
| `components/workspace/TaskCheckinPage.tsx` | 270 | `h2` `sr-only` | `Heading visuallyHidden` |
| `components/workspace/TaskNotes.tsx` | 118 | `p` `text-[12px] text-muted-foreground` | `Text role="meta"` |
| `components/workspace/TasksPage.tsx` | 329 | `div` `flex flex-col gap-1` | `Stack gap="xs"` |
| | 452, 523 | `span` `sr-only` | `Text inline visuallyHidden` |
| `components/workspace/TodayTaskGroup.tsx` | 237 | `span` `sr-only` | `Text inline visuallyHidden` |
| | 335 | `p` `text-[12px] text-muted-foreground` | `Text role="meta"` |
| `components/workspace/task-bits.tsx` | 96, 172 | `span` `sr-only` | `Text inline visuallyHidden` |
| `components/workspace/TaskAppConnection.tsx` | 45, 46 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |

All paths are under `packages/channel-web/src/`. The task's tests are in `components/workspace/__tests__/`: `TaskPage`, `TodayTaskGroup`, `TaskUpdates`, `TaskCheckinPage`, `TaskNotes`, `TasksPage`, `task-bits`, `TaskAppConnection` (each `.test.tsx`).

**Interfaces:**
- Consumes `Text` and `Heading` (with Task 1's `visuallyHidden`), `Stack` and `Inline` from `'@project-ax/ui'`.
- Produces suppression deltas of `no-classname` −29, `no-raw-elements` −29 and `no-arbitrary-values` −11.

**Known class assertions** (checked at `8ba08380e`; only those on migrated elements will fail):

| File | Lines | Rule |
|---|---|---|
| `TaskPage.test.tsx` | `:191` (`chip()` helper's `selector: '.sr-only'`) | 3, and it likely needs both |
| `TaskPage.test.tsx` | `:288`–`:289`, `:302`, `:350`, `:1326`, `:1662`, `:2580`, `:2603`, `:3213` | 2 |
| `TaskPage.test.tsx` | `:1345` (the comment says "muted") and `:1756` (the title says "muted ask") | 5, re-pin |
| `TaskPage.test.tsx` | `:1505`, `:1715` | 4 |
| `TodayTaskGroup.test.tsx` | `:124` | 2 |
| `TodayTaskGroup.test.tsx` | `:455` (the title says "the ask muted") | 5, re-pin |
| `TodayTaskGroup.test.tsx` | `:255`, `:480` | 5, drop; `:479`'s accessible-description line keeps the behaviour |
| `TaskUpdates.test.tsx` | `:171` | 5, drop |
| `TaskCheckinPage.test.tsx` | `:163` | 2 |
| `TaskCheckinPage.test.tsx` | `:551` | 5, drop, if it fails |
| `task-bits.test.tsx` | `:82` | 3 |

- [ ] **Step 1: Migrate the 29 elements** using the per-site procedure.
- [ ] **Step 2: Run the task's tests.**
  - Run: `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/{TaskPage,TodayTaskGroup,TaskUpdates,TaskCheckinPage,TaskNotes,TasksPage,task-bits,TaskAppConnection}.test.tsx`
  - Expected: only assertions from the table above fail.
- [ ] **Step 3: Apply the test rules.** Add the twins at `:1505` and `:1715`. Re-run: PASS.
- [ ] **Step 4: Run the whole channel-web suite.** `DOCKER_HOST=… pnpm --filter @ax/channel-web test` must PASS. Another test file may render these components.
- [ ] **Step 5: Lint and count.**
  - `pnpm lint:ui:prune && pnpm lint`: exit 0.
  - The totals one-liner, compared with the previous commit's file (`git show HEAD:eslint-suppressions.json`), must show −29 / −29 / −11.
  - `node scripts/ui-suppressions-ratchet.mjs origin/main` prints `ok`.
  - `pnpm --filter @ax/channel-web exec tsc --build`: exit 0.
- [ ] **Step 6: Commit:** `refactor(channel-web): tasks and Today use Text, Heading, Stack (S2b-1)`, with `eslint-suppressions.json`.

### Task 3: Workspace — agent surfaces and chat (24 elements) [tier: integration]

| File | Line | Element | Becomes |
|---|---|---|---|
| `components/workspace/AgentActivity.tsx` | 20, 157 (`key`) | `div` `flex flex-col gap-0.5` | `Stack gap="xs"` |
| `components/workspace/AgentApps.tsx` | 210 | `div` `flex flex-col gap-0.5` | `Stack gap="xs"` |
| | 214 | `p` `text-[12.5px] text-muted-foreground` | `Text role="meta"` |
| `components/workspace/AgentArtifacts.tsx` | 120 | `span` `text-[12px] text-muted-foreground` | `Text role="meta" inline` |
| `components/workspace/AgentRail.tsx` | 94 | `span` `text-[12px] text-muted-foreground` | `Text role="meta" inline` |
| `components/workspace/AgentSlack.tsx` | 100 | `div` `flex flex-col gap-3` | `Stack gap="md"` |
| | 122, 197 | `div` `flex flex-col gap-5` | `Stack gap="lg"` |
| | 123 | `p` `text-[13px] text-muted-foreground` | `Text role="meta"` |
| `components/workspace/AgentSlackBotChannels.tsx` | 27 | `div` `flex flex-col gap-3` | `Stack gap="md"` |
| | 28 | `p` `text-[13px] text-muted-foreground` | `Text role="meta"` |
| `components/workspace/AgentSlackDms.tsx` | 77 | `div` `flex flex-col gap-3` | `Stack gap="md"` |
| | 79, 86, 116 | `p` `text-[13px] text-muted-foreground` | `Text role="meta"` |
| `components/workspace/ArtifactPreview.tsx` | 138 | `p` `text-[12px] text-muted-foreground` | `Text role="meta"` |
| `components/workspace/ConnectorDetails.tsx` | 181 | `div` `flex flex-col` | `Stack gap="none"` |
| `components/workspace/LearnedInChat.tsx` | 241 | `p` `text-[12px] text-muted-foreground` | `Text role="meta"` |
| | 400 | `div` `flex items-center gap-2` | `Inline gap="sm"` |
| `components/workspace/WorkspaceHeader.tsx` | 60 | `span` `text-[13px] text-muted-foreground` | `Text role="meta" inline` |
| `components/workspace/visual/VisualFrame.tsx` | 278 | `p id={descriptionId}` `sr-only` | `Text id={descriptionId} visuallyHidden` |
| `components/workspace/bits.tsx` | 141 | `p` `sr-only` (in `PopoverContent`) | `Text visuallyHidden` |
| | 206 | `p` `text-[12.5px] text-muted-foreground` | `Text role="meta"` |

**Tests:**
- In `components/workspace/__tests__/`: `AgentActivity`, `AgentApps`, `AgentArtifacts`, `AgentRail`, `AgentViewTabs`, `ChatPanelToggles`, `AgentSlack`, `ArtifactPreview`, `LearnedInChat`, `Segmented`, `AgentViewVisuals`, `WaitingOnYouDiamond`, `AgentConnectors.setup` (each `.test.tsx`).
- Also `components/workspace/visual/__tests__/VisualFrame.test.tsx` and `src/__tests__/time-everywhere.test.tsx`.
- No class assertion in these files targets a listed element. The ones at `AgentConnectors.setup.test.tsx:187`, `:309`, `:438` sit on unmigrated elements and must keep passing untouched.

**Interfaces:**
- Consumes the same components as Task 2.
- Produces suppression deltas of −24 / −24 / −12.

- [ ] **Step 1: Write the failing test** (Review Focus 1). In `VisualFrame.test.tsx`, after `:95`, add `expect(document.getElementById(f.getAttribute('aria-describedby')!)).toHaveClass('ax-sr-only');`.
- [ ] **Step 2: Run it and watch it fail.**
  - Run: `pnpm --filter @ax/channel-web exec vitest run src/components/workspace/visual/__tests__/VisualFrame.test.tsx`
  - Expected: FAIL. The class is still `sr-only`.
- [ ] **Step 3: Migrate the 24 elements** using the per-site procedure.
- [ ] **Step 4: Run the task's tests, then the whole channel-web suite** (with `DOCKER_HOST`). Both PASS, after the test rules.
- [ ] **Step 5: Lint and count,** as in Task 2 Step 5. Expected deltas: −24 / −24 / −12.
- [ ] **Step 6: Commit:** `refactor(channel-web): agent surfaces and chat use Text, Stack, Inline (S2b-1)`.

### Task 4: Admin and onboarding (19 elements) [tier: integration]

| File | Line | Element | Becomes |
|---|---|---|---|
| `components/admin/BundleDiffView.tsx` | 65 | `div` `flex flex-col gap-3` | `Stack gap="md"` |
| `components/admin/BundleReviewDialog.tsx` | 123 | `div` `flex flex-col gap-3` | `Stack gap="md"` |
| | 154 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| | 160 | `div` `flex justify-end gap-2` | `Inline gap="sm" justify="end"` |
| `components/admin/SelectedModelsPane.tsx` | 39 | `h2` `sr-only` | `Heading visuallyHidden` |
| | 51 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/admin/SlackBotsCard.tsx` | 234 | `p` `text-[12.5px] text-muted-foreground` | `Text role="meta"` |
| `components/admin/StorageTab.tsx` | 161 | `div` `flex flex-col gap-4` | `Stack gap="lg"` |
| | 162 | `div` `flex flex-col gap-2` | `Stack gap="sm"` |
| | 265, 310 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/admin/UsageTab.tsx` | 295, 321, 358, 359 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| | 361 | `div` `flex justify-end gap-2` | `Inline gap="sm" justify="end"` |
| `components/onboard/FirstRunAutoCreate.tsx` | 257 | `div` `flex flex-col gap-4` | `Stack gap="lg"` |
| | 265 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| | 269 | `div` `flex justify-end gap-2` | `Inline gap="sm" justify="end"` |

**Tests:**
- In `components/admin/__tests__/`: `BundleDiffView`, `BundleReviewDialog`, `ModelPanes`, `SlackBotsCard`, `StorageTab`, `UsageTab`.
- `components/settings/__tests__/SkillsAppStore` and `SkillsTab`.
- `components/__tests__/FirstRunAutoCreate`.
- `src/__tests__/post-boot-401`.

**Known class assertions:** `StorageTab.test.tsx:511` and `:581`, `toHaveClass('text-sm', 'text-muted-foreground')`. Apply rule 5 and drop them. Keep `:512`'s `tagName` `P` check.

**Interfaces:**
- Consumes the same components as Task 2.
- Produces suppression deltas of −19 / −19 / −1.

- [ ] **Step 1: Migrate the 19 elements.**
- [ ] **Step 2: Run the task's tests, apply the test rules, then run the whole channel-web suite.** All PASS.
- [ ] **Step 3: Lint and count** as in Task 2 Step 5. Expected deltas: −19 / −19 / −1.
- [ ] **Step 4: Commit:** `refactor(channel-web): admin and first run use Text, Heading, Stack, Inline (S2b-1)`.

### Task 5: Settings, routines and skills (28 elements) [tier: integration]

| File | Line | Element | Becomes |
|---|---|---|---|
| `components/routines/FireNowControl.tsx` | 62 | `div` `flex flex-col gap-2` | `Stack gap="sm"` |
| `components/routines/RoutineConsentSection.tsx` | 76 | `p` `text-sm font-medium` | `Text role="body-strong"` |
| | 81 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/routines/RoutinesTab.tsx` | 49 | `div` `flex flex-col gap-5` | `Stack gap="lg"` |
| | 50 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/routines/RunWarning.tsx` | 47 | `span` `sr-only` | `Text inline visuallyHidden` |
| `components/routines/SigningSecretHelp.tsx` | 6 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/settings/AllowedSitesPanel.tsx` | 121 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
| `components/settings/ConnectorOAuthConnect.tsx` | 100, 107 | `span` `text-sm text-muted-foreground` | `Text role="meta" inline` |
| | 119 | `span` `text-xs text-muted-foreground` | `Text role="meta" inline` |
| | 138, 156 | `div` `flex flex-col gap-4` | `Stack gap="lg"` |
| `components/settings/ConnectorsTab.tsx` | 270 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| | 271, 372 | `div` `flex flex-col gap-3` | `Stack gap="md"` |
| | 356 | `h2` `text-sm font-medium` ("Awaiting approval (n)") | `Heading` |
| | 375 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
| `components/settings/DirectoryListingRow.tsx` | 73 | `span` `sr-only` | `Text inline visuallyHidden` |
| | 137 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/settings/RememberedSitesPanel.tsx` | 115 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
| `components/settings/SkillInstallConsentDialog.tsx` | 89 | `div` `flex flex-col gap-4` | `Stack gap="lg"` |
| | 90 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| | 94 | `div` `flex flex-col gap-1.5` | `Stack gap="xs"` |
| | 95, 106 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
| | 114 | `div` `flex justify-end gap-2` | `Inline gap="sm" justify="end"` |
| `components/skills/ConnectorRefsCell.tsx` | 32 | `span` `text-xs text-muted-foreground` | `Text role="meta" inline` |

**Tests:**
- `components/routines/__tests__/RoutineConsentSection`.
- In `components/settings/__tests__/`: `AllowedSitesPanel`, `ConnectorOAuthConnect`, `ConnectorsTab`, `ConnectorsTab.new-connector`, `DirectoryListingRow`, `RememberedSitesPanel`, `SkillInstallConsentDialog`.
- `components/skills/__tests__/ConnectorRefsCell`.
- In `src/__tests__/`: `fire-now-control`, `routines-default-parity`, `settings-return-focus`.
- `components/workspace/__tests__/AgentConnectors.setup`.
- No known class assertion targets a listed element.

**Interfaces:**
- Consumes the same components as Task 2.
- Produces suppression deltas of −28 / −28 / 0.

- [ ] **Step 1: Migrate the 28 elements.**
- [ ] **Step 2: Run the task's tests, apply the test rules, then run the whole channel-web suite.** All PASS.
- [ ] **Step 3: Lint and count.** Expected deltas: −28 / −28 / 0.
- [ ] **Step 4: Commit:** `refactor(channel-web): settings, routines and skills use Text, Heading, Stack, Inline (S2b-1)`.

### Task 6: Prove the count and the text paths [tier: sensitive] — **requires `security-checklist` (light)**

**Files:** none, unless a check fails. A fix then gets a test that would have caught it (Bug Fix Policy) and its own `fix(channel-web): …` commit.

Set `BASE=$(git merge-base HEAD origin/main)`, then run `git diff -U0 "$BASE" -- packages/channel-web/src ':(exclude)**/__tests__/**' > "$SCRATCH/s2b.diff"`.

- [ ] **Step 1: Census.**
  - Run: `node "$SCRATCH/s2b-measure.cjs" . --phase 1`
  - Expected: `migrate now: 0 sites in 0 files`. The deferred count is 80 on `8ba08380e`; it changes if main has moved.
- [ ] **Step 2: Deltas.**
  - Run `git show "$BASE":eslint-suppressions.json > "$SCRATCH/base-supp.json"`, then the totals one-liner on that file and on `eslint-suppressions.json`.
  - Expected: `no-classname` −100, `no-raw-elements` −100, `no-arbitrary-values` −24, and the other two unchanged.
  - If main moved and a rebase changed a listed file, the deltas must equal the number of listed elements actually migrated. Name any difference.
- [ ] **Step 3: Tags only** (Review Focus 3 and 4).
  - Run: `node "$SCRATCH/s2b-tags-only.cjs" < "$SCRATCH/s2b.diff"`
  - Expected: `ok`, or only hunks that change an import. Anything else is a finding.
- [ ] **Step 4: Spans stayed inline** (Review Focus 2). Both of these must print `16`:
  - `grep -cE '^-.*<span className="(sr-only|text-(sm|xs|\[1[23](\.5)?px\]) text-muted-foreground)"' "$SCRATCH/s2b.diff"`
  - `grep -cE '^\+.*<Text [^>]*inline[ >]' "$SCRATCH/s2b.diff"` (this avoids `\b`, because the shell's `grep` wrapper misreads it)
- [ ] **Step 5: No new sink, no new dependency.**
  - `git diff "$BASE" -- packages | grep -E '^\+.*(dangerouslySetInnerHTML|innerHTML|srcDoc|srcdoc)'` must print nothing.
  - `git diff --stat "$BASE" -- pnpm-lock.yaml '**/package.json'` must print nothing.
- [ ] **Step 6: The text paths.**
  - Run: `DOCKER_HOST=… pnpm --filter @ax/channel-web test 2>&1 | tee "$SCRATCH/s2b-tests.log"`. It must PASS; the as-text tests from Review Focus 3 are part of it.
  - Then run `grep -cE 'cannot be a descendant of <p>|cannot contain a nested <p>' "$SCRATCH/s2b-tests.log"`. Expected: `0`.
  - If it isn't 0, check whether the merge-base has the same warning. Create Task 7's BEFORE worktree now to check. A new warning means a span element lost `inline`.
- [ ] **Step 7: The security note.** Invoke the `security-checklist` skill and write the note to `"$SCRATCH/s2b-security-note.md"` for the PR body.
  - **Sandbox escape:** N/A, because no sandbox, IPC or plugin-loading code changes.
  - **Prompt injection:** the agent-written and third-party text listed in Review Focus 3 is still rendered as React text children. Step 3 shows the children didn't change, Step 5 shows no new sink, and `Text`/`Heading` render `{children}` only.
  - **Supply chain:** no dependency change.

### Task 7: Before/after on kind [tier: integration]

**The directive applies, verbatim (see the top of this plan). Judge function, not look.**

- [ ] **Step 1: The two builds.** Set `BASE=$(git merge-base HEAD origin/main)`.
  - **BEFORE:** run `git worktree add --detach "$SCRATCH/before" "$BASE"`, then `pnpm install --frozen-lockfile && pnpm --filter @project-ax/ui build && pnpm --filter @ax/channel-web build` inside it.
  - **AFTER:** this worktree, with the same two builds.
- [ ] **Step 2: Serve both.**
  - Run `kubectl --context kind-ax-next-dev -n ax-next port-forward svc/ax-next-host 19090:9090` in the background.
  - In each worktree's `packages/channel-web`, run `AX_BACKEND_URL=http://localhost:19090 pnpm exec vite preview --port 5173 --strictPort`. BEFORE uses 5173 and AFTER uses 5174.
- [ ] **Step 3: Auth.** Follow the user-memory note `reference_headless_authed_chat_kind.md`.
  - Insert a temporary `auth_better_v1_sessions` row for the admin user (random hex token, +3 h) and save its id to `~/ax-ui-eval/s2b-before-after/s2b-1/.sid`.
  - Copy `~/ax-ui-eval/s5a-before-after/frame/probe.mjs` and retarget it: `ax-next-ui-s5a` becomes `ax-next-ui-s2b`, and the paths change to `s2b-before-after/s2b-1`.
  - `node probe.mjs` must answer `/api/auth/me 200`.
- [ ] **Step 4: Capture.** Model `capture.mjs` on `~/ax-ui-eval/s5a-before-after/frame/capture.mjs`, with its `createRequire` paths pointed at this worktree.
  - **Read-only:** every non-GET to `/api`, `/auth` or `/admin` is aborted and logged.
  - **Matrix:** light and dark × 1440 and 390.
  - **Per surface, check:**
    - (a) the aria snapshot of `main`, or of the open dialog, is **byte-identical** before and after;
    - (b) the hidden words, i.e. the `textContent`s of `.sr-only, .ax-sr-only`, are the same multiset, and every AFTER hidden element's box is at most 1×1 px;
    - (c) the axe serious/critical count;
    - (d) at 390, `scrollWidth > innerWidth`;
    - (e) screenshots.
  - **Surfaces:**
    - Today: `TodayTaskGroup`.
    - Tasks: `TasksPage`.
    - A task page, the one-off and the repeat kind: `TaskPage`, `TaskUpdates`, `RepeatTaskBody`, `TaskNotes`, `TaskAppConnection`, task chips.
    - A check-in page.
    - The agent rail and header.
    - Agent Activity, Apps, Artifacts (with a preview), Slack (bot channels, DMs) and a connector's details.
    - Learned-in-chat.
    - A chat with a visual.
    - The waiting-on-you popover.
    - Settings: Routines (fire-now, consent, run warning, signing-secret help), Sites (allowed, remembered), Connectors (OAuth connect, directory row, awaiting approval), Skills (install consent, connector refs).
    - Admin: Models, Slack bots, Storage, Usage, a skill bundle review.
    - First run with zero agents.
  - **Missing data** (a pending bundle, zero agents, a visual) may be injected with Playwright routes **in the test browser only**. Nothing is written to the cluster except the session row.
- [ ] **Step 5: Report.** Write `~/ax-ui-eval/s2b-before-after/s2b-1/REPORT.md` and `results.json`, plus the `before/` and `after/` screenshots. **Never commit them.**
  - **Verdict table:** surface | aria | hidden words | axe | 390 scroll | verdict.
  - **Look notes**, each classed as one of:
    - §5.1 type collapse;
    - gap rounding to a token;
    - `Inline` centring;
    - other, which means investigate.
  - **Anything lost or broken:** fix it in this PR with a test that would have caught it, or file a card if it predates S2b.
  - **Surfaces kind can't show** are listed with the jsdom tests that cover them.
- [ ] **Step 6: Clean up.**
  - Delete the session row and re-count to confirm it's gone.
  - Stop the previews and the port-forward.
  - Run `git worktree remove "$SCRATCH/before"`.
  - **If kind is unreachable:** say so. The PR body then says the walk is pending, and the jsdom contracts stand.

### Task 8: Docs, the full gate, the PR [tier: mechanical]

**Files:**
- `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`:
  - **`:41`, the stale line.** The `×87`/`×52` counts made the scope look bigger and simpler than it is (yolo-ship rule 5). Replace the row's scope and done-when cells with:
    - **Scope:** "Replace the most-repeated class strings on raw elements with `Text`/`Heading`/`Stack`/`Inline`; `Text` and `Heading` gain `visuallyHidden`. Re-measured 2026-12-03, after S3, S4 and S2c had moved many: the 18 strings a prop can express sit on 342 elements, led by `text-sm text-muted-foreground` ×51, `text-xs text-muted-foreground` ×46, `flex flex-col gap-2` ×43 and `sr-only` ×43. Shipped as S2b-1 (files with no shadcn field import) and S2b-2 (the rest, after S6a)."
    - **Depends on:** "S2a; S2b-2 also S6a".
    - **Done when:** "Suppression count drops by the migrated occurrences; functionality unchanged, and the only look changes are the §5.1 collapse (text roles, space tokens) and rows centring their items (walk). **S2b-1 built**: 100 elements in 41 files; `no-classname` and `no-raw-elements` −100 each, `no-arbitrary-values` −24."
  - **The dependency graph (`:58`–`:62`):** add `S6a + S2b-1 → S2b-2`.
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md:196`, the §5.4 `Text`, `Heading` row. Append: "`visuallyHidden` keeps the words for screen readers only (a region's heading, what an icon means): same tag, level and `id`, and `ax-sr-only` as the only class."
- `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`:
  - **`:74`:** prefix it with "**CLOSED in S2b-1:**", add "Both take `visuallyHidden` now, and the reading composite uses it.", and keep the old text as "Original note: …". This is S4's style.
  - **A new `## S2b follow-ups` section,** inserted just above `## S2c follow-ups`. That keeps it clear of S5a-1's append at the end of the file. Bullets:
    - **S2b-2** migrates the rest after S6a merges (plan Tasks 9–13): the 80 deferred elements, the 9 in S5a's files, and whatever S6a's fields leave of their wrappers and hints.
    - **No text or layout component takes `role`, `aria-*`, `ref`, `tabIndex` or `data-*`.** 51 listed elements keep raw markup because of one: live regions, labelled groups, focus targets. Count what is left after S5b's `Section` and S6a's `Form`.
    - **`Inline` has no `stretch` and can't shrink.** Rows with no `items-*` now centre (look only), and `min-w-0` ×7 has nowhere to go.
    - **`h3`/`h4` with `text-sm font-medium` wait on a public heading level.** This is the same gap as the S4 item about `HeadingLevelContext`.
    - **Colour-only and font-only strings have no prop:** `text-muted-foreground` alone ×16, `font-mono` ×10, `font-sans` ×7. Decide between a muted tone that keeps the surrounding size and picking a role per site.
    - The walk's findings, if any.

- [ ] **Step 1: Make the doc edits.**
- [ ] **Step 2: Rebase** (recipe) if `origin/main` moved, then run **the full gate** (Global Constraints). Every item must be green. If a Docker-backed file times out waiting for a container slot, re-run it alone and report both runs.
- [ ] **Step 3: Commit:** `docs: S2b-1 — roadmap counts and split, visuallyHidden note, follow-ups`.
- [ ] **Step 4: The PR body:**
  - the directive paragraph, verbatim;
  - the census table (the 18 strings, with S2b-1, S2b-2 and stays counts) and the suppression deltas;
  - the PR split, saying S2b-2 follows from main after S6a and this PR merge;
  - `visuallyHidden` and why, plus the reading composite as its first caller;
  - what stays and who owns it, in short;
  - every test line changed, with its rule;
  - Task 7's report summary (no screenshots; they hold dev data);
  - Task 6's security note;
  - "Lint: nothing switched on or widened; the ratchet prints `ok`";
  - "Boundary review: none — no hook or IPC surface changes".

---

## PR S2b-2 (after S6a and S2b-1 merge)

### Task 9: Cut the branch and re-measure [tier: mechanical]

- [ ] **Step 1: Preconditions.** Run `git fetch origin`. S6a's PR and S2b-1's PR must both show as merged on `origin/main`. Note whether S5a-1 and S5a-2 have merged. If S6a hasn't merged, stop; this task waits.
- [ ] **Step 2: Cut the branch.** In a new worktree, run `git switch -c design/project-ax-ui-s2b-2 origin/main`.
- [ ] **Step 3: Re-measure.**
  - Copy Appendix A to `$SCRATCH` and remove `PARKED` entries whose S5a PR has merged.
  - Run: `node "$SCRATCH/s2b-measure.cjs" . --phase 2 --sites > "$SCRATCH/census-phase2.txt"`
  - Check that the top-25 printout still has the same 18 strings at the top. Record any newcomer as a follow-up; don't add it to S2b-2.
- [ ] **Step 4: Batch the work.**
  - Group the sites by surface into batches of at most 30 elements.
  - Under Task 10, add one table per batch, in the same columns as Tasks 2–5.
  - Give each batch its test files (`git grep -l <Component> -- '*__tests__*'`) and its expected deltas: `no-classname` = `no-raw-elements` = the element count, and `no-arbitrary-values` = its `text-[…]` elements.
- [ ] **Step 5: Commit:** `docs: S2b-2 census and batches`.

### Task 10: Migrate the S2b-2 batches [tier: integration]

Do one batch per commit, using the per-site procedure, the test rules, and Task 2's Steps 2–5. The S2b-2 differences:
- **Hints S6a moved into a `description` prop** are no longer sites.
- **A `Stack` around S6a's fields** is fine.
- **A `div` with a muted string** becomes `Text role="meta"`, which renders a `p`; see the Mapping.

Commit each batch as `refactor(channel-web): <surface> uses Text, Heading, Stack, Inline (S2b-2)`.

**Task 9 census (2026-12-07, origin/main `66f4aaebc`, after S6a-2 #1299; S5a-1 and S5a-2 have merged, so nothing is parked):** 88 elements in 30 files, at the lines below.
- The 18 strings still lead the top 25, except `flex gap-2 items-center`, which fell below 4 uses.
- Newcomers above the cutoff go to the follow-ups, not S2b-2: `leading-relaxed mt-2 text-[11.5px] text-muted-foreground` ×5, `flex flex-col gap-2 list-decimal pl-5 text-sm` ×5, `list-disc pl-5` ×5, `text-sm` ×5, `mb-4` ×5.
- The tables don't pre-list class assertions: test rule 1 (run first) finds them.

#### Batch A: admin, credentials and routines (20 elements)

| File | Line | Element | Becomes |
|---|---|---|---|
| `components/admin/BrandingTab.tsx` | 399 | `span` `text-[12.5px] text-muted-foreground` | `Text role="meta" inline` |
| `components/admin/ModelCatalogPane.tsx` | 109 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
|  | 112 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/admin/ModelConfigTab.tsx` | 202 | `span` `text-[12.5px] text-muted-foreground` | `Text role="meta" inline` |
| `components/admin/SkillAttachmentsSection.tsx` | 118 | `div` `flex items-center justify-between` | `Inline gap="none" justify="between"` |
|  | 138 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/admin/SlackBotRequests.tsx` | 177 | `p` `text-[12.5px] text-muted-foreground` | `Text role="meta"` |
|  | 311 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/admin/SlackTab.tsx` | 192 | `div` `flex flex-col gap-3` | `Stack gap="md"` |
|  | 194 | `div` `flex flex-col gap-2` | `Stack gap="sm"` |
|  | 351 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
|  | 703 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/credentials/CredentialSlotForm.tsx` | 68 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
| `components/routines/AgentSelfImprovementSection.tsx` | 190 | `div` `flex flex-col gap-5` | `Stack gap="lg"` |
|  | 195 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/routines/RoutineEditor.tsx` | 346 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
|  | 350 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/routines/RoutinesList.tsx` | 214 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
|  | 329 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
|  | 379 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |

- **Tests** (under `__tests__/`): BrandingTab, ModelPanes, AdminShell, SkillAttachmentsSection, AgentForm, SlackBotRequests, SlackTab, AdminShellHeadings, CredentialSlotForm, AgentSelfImprovementSection, RoutineEditor, RoutineEditor.methods, DefaultRoutinesSection, TaskForm, RoutinesTab.
- **Expected deltas:** `no-classname` −20, `no-raw-elements` −20, `no-arbitrary-values` −3. Spans that must stay inline: 2.
- **Commit:** `refactor(channel-web): admin and routines use Text, Heading, Stack, Inline (S2b-2)`.

#### Batch B: settings connectors and layout (15 elements)

| File | Line | Element | Becomes |
|---|---|---|---|
| `components/settings/ConnectorDirectory.tsx` | 111 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
|  | 381 | `div` `flex flex-col gap-3` | `Stack gap="md"` |
|  | 393 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
|  | 396 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
| `components/settings/ConnectorToolPermissions.tsx` | 171 | `span` `text-xs text-muted-foreground` | `Text role="meta" inline` |
|  | 216 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/settings/LegacyConnectorEditDialog.tsx` | 506 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
|  | 513 | `div` `flex items-center justify-between` | `Inline gap="none" justify="between"` |
|  | 1095 | `div` `flex flex-col gap-3` | `Stack gap="md"` |
|  | 1096 | `div` `flex items-center justify-between` | `Inline gap="none" justify="between"` |
|  | 1108 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
|  | 1135 | `div` `flex items-center justify-between` | `Inline gap="none" justify="between"` |
|  | 1218 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
| `components/settings/SettingsLayout.tsx` | 25 | `div` `flex flex-col gap-3` | `Stack gap="md"` |
|  | 26 | `p` `text-sm font-medium` | `Text role="body-strong"` |

- **Tests** (under `__tests__/`): ConnectorDirectory, RemoteMcpConnectorForm, ConnectorDetails, ConnectorEditDialog, LegacyConnectorEditDialog.* (endpoint-reset, key-mode, live-regions, retarget), SettingsLayout.
- **Expected deltas:** `no-classname` −15, `no-raw-elements` −15, `no-arbitrary-values` −0. Spans that must stay inline: 1.
- **Commit:** `refactor(channel-web): settings connectors use Text, Heading, Stack, Inline (S2b-2)`.

#### Batch C: settings skills (16 elements)

| File | Line | Element | Becomes |
|---|---|---|---|
| `components/settings/SkillForm.tsx` | 436 | `div` `flex flex-col gap-2` | `Stack gap="sm"` |
|  | 437 | `div` `flex items-center justify-between` | `Inline gap="none" justify="between"` |
|  | 438 | `div` `flex flex-col gap-0.5` | `Stack gap="xs"` |
|  | 440 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
|  | 462 | `div` `flex flex-col gap-3` | `Stack gap="md"` |
|  | 639 | `div` `flex flex-col gap-2` | `Stack gap="sm"` |
|  | 645 | `div` `text-xs text-muted-foreground` | `Text role="meta"` |
|  | 649 | `div` `text-xs text-muted-foreground` | `Text role="meta"` |
|  | 655 | `span` `text-xs text-muted-foreground` | `Text role="meta" inline` |
| `components/settings/SkillsAppStore.tsx` | 436 | `div` `flex flex-col gap-1.5` | `Stack gap="xs"` |
|  | 440 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
|  | 490 | `h2` `sr-only` | `Heading visuallyHidden` |
|  | 675 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
|  | 707 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
|  | 969 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
|  | 974 | `div` `flex justify-end gap-2` | `Inline gap="sm" justify="end"` |

- **Tests** (under `__tests__/`): SkillFormConnectorChips, SkillsAppStore, SkillsTab, AdminShell.
- **Expected deltas:** `no-classname` −16, `no-raw-elements` −16, `no-arbitrary-values` −0. Spans that must stay inline: 1.
- **Commit:** `refactor(channel-web): settings skills use Text, Heading, Stack, Inline (S2b-2)`.

#### Batch D: workspace agent settings (27 elements)

| File | Line | Element | Becomes |
|---|---|---|---|
| `components/workspace/AddConnector.tsx` | 529 | `div` `flex justify-end gap-2` | `Inline gap="sm" justify="end"` |
| `components/workspace/AgentAdvancedLimits.tsx` | 187 | `p` `text-[12.5px] text-muted-foreground` | `Text role="meta"` |
|  | 195 | `p` `text-[12.5px] text-muted-foreground` | `Text role="meta"` |
| `components/workspace/AgentFiles.tsx` | 86 | `p` `text-[13px] text-muted-foreground` | `Text role="meta"` |
|  | 105 | `p` `text-[13px] text-muted-foreground` | `Text role="meta"` |
|  | 272 | `div` `flex flex-col` | `Stack gap="none"` |
|  | 374 | `div` `flex flex-col gap-0.5` | `Stack gap="xs"` |
|  | 479 | `p` `text-[13px] text-muted-foreground` | `Text role="meta"` |
| `components/workspace/AgentInstructions.tsx` | 241 | `span` `text-[12px] text-muted-foreground` | `Text role="meta" inline` |
| `components/workspace/AgentSlackBot.tsx` | 413 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
|  | 417 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
|  | 427 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
|  | 443 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
|  | 444 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
|  | 445 | `p` `text-[12.5px] text-muted-foreground` | `Text role="meta"` |
|  | 731 | `p` `text-[12.5px] text-muted-foreground` | `Text role="meta"` |
|  | 732 | `p` `text-[12.5px] text-muted-foreground` | `Text role="meta"` |
| `components/workspace/AgentView.tsx` | 2069 | `h2` `sr-only` | `Heading visuallyHidden` |
| `components/workspace/AppGrantEditor.tsx` | 309 | `span` `text-sm text-muted-foreground` | `Text role="meta" inline` |
| `components/workspace/ConnectorsTab.tsx` | 399 | `div` `flex flex-col` | `Stack gap="none"` |
|  | 407 | `div` `flex flex-col` | `Stack gap="none"` |
| `components/workspace/FactsMemory.tsx` | 91 | `span` `sr-only` | `Text inline visuallyHidden` |
|  | 150 | `span` `text-sm text-muted-foreground` | `Text role="meta" inline` |
|  | 162 | `span` `text-sm text-muted-foreground` | `Text role="meta" inline` |
|  | 414 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
|  | 415 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/workspace/GrantRow.tsx` | 579 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |

- **Tests** (under `__tests__/`): AddConnector, AgentAdvancedLimits, AgentFiles, AgentFilesCompact, AgentInstructions, memory-copy, AgentSlack, AgentSlackBot, AgentSlackBotChanges, AgentSlackBotLifecycle, AgentView*, AgentApps, ConnectorsTab, ConnectorsTab.new-connector, RememberedSitesPanel, heading-outline, FactsMemory, GrantRow, WorkspaceGrantPresence, WorkspaceGrantResume, consent-focus.
- **Expected deltas:** `no-classname` −27, `no-raw-elements` −27, `no-arbitrary-values` −9. Spans that must stay inline: 5.
- **Commit:** `refactor(channel-web): agent settings use Text, Heading, Stack, Inline (S2b-2)`.

#### Batch E: tasks and approvals (10 elements)

| File | Line | Element | Becomes |
|---|---|---|---|
| `components/workspace/ApprovalCard.tsx` | 355 | `p` `text-xs text-muted-foreground` | `Text role="meta"` |
|  | 372 | `p` `sr-only` | `Text visuallyHidden` |
| `components/workspace/TaskAppUpdates.tsx` | 49 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
|  | 51 | `p` `text-sm text-muted-foreground` | `Text role="meta"` |
| `components/workspace/TaskFinishDate.tsx` | 290 | `span` `sr-only` | `Text inline visuallyHidden` |
| `components/workspace/TaskSteps.tsx` | 494 | `span` `sr-only` | `Text inline visuallyHidden` |
|  | 512 | `p` `text-[13px] text-muted-foreground` | `Text role="meta"` |
|  | 578 | `p` `text-[12px] text-muted-foreground` | `Text role="meta"` |
|  | 611 | `span` `sr-only` | `Text inline visuallyHidden` |
|  | 615 | `span` `sr-only` | `Text inline visuallyHidden` |

- **Tests** (under `__tests__/`): ApprovalCard, WaitingOnYouDiamond, consent-announce, consent-focus, decision-renderers, TaskAppConnection, TaskAppUpdates, TaskFinishDate, TaskSteps, TaskPage.
- **Expected deltas:** `no-classname` −10, `no-raw-elements` −10, `no-arbitrary-values` −2. Spans that must stay inline: 4.
- **Commit:** `refactor(channel-web): tasks and approvals use Text, Heading, Stack, Inline (S2b-2)`.

**Totals:** 88 elements. `no-classname` and `no-raw-elements` drop by 88 each, `no-arbitrary-values` by 14. 13 spans.


### Task 11: Prove the count and the text paths [tier: sensitive] — **requires `security-checklist` (light)**

Repeat Task 6 against S2b-2's merge-base, with these changes:
- the census runs `--phase 2` and must print `migrate now: 0`;
- the deltas equal the sum of Task 9's batches;
- the span count comes from Task 9's list.

### Task 12: Before/after on kind [tier: integration]

Repeat Task 7 for S2b-2's surfaces into `~/ax-ui-eval/s2b-before-after/s2b-2/`. The aria-snapshot rule allows one change: a `generic` that became a `paragraph` where a `div` became `Text`.

### Task 13: Docs, the full gate, the PR [tier: mechanical]

- In the roadmap row, add "**S2b-2 built**" with its counts and deltas.
- Tick the S2b-2 bullet in the follow-ups doc and add any new findings.
- Run the full gate.
- Write the PR body in Task 8's shape.

---

## Appendix A: the census script (`s2b-measure.cjs`, scratch, not committed)

```js
// S2b class-string census for packages/channel-web/src (scratch tool; not committed).
// Usage: node s2b-measure.cjs <worktree> [--phase 1|2] [--sites]
//   --phase 1 (default, S2b-1): S6a is in flight, so files that import a shadcn field module are
//     deferred to S2b-2, and field wrappers, their hints and content inside S6a's components are skipped.
//   --phase 2 (S2b-2, after S6a merges): none of that; only attrs/tag/S5a skips remain.
//   --sites : print the migratable sites per file.
const fs = require('fs'), path = require('path');
const root = path.resolve(process.argv[2]);
const phase = process.argv.includes('--phase') ? process.argv[process.argv.indexOf('--phase') + 1] : '1';
const ts = require(path.join(root, 'node_modules/typescript'));
const src = path.join(root, 'packages/channel-web/src');
// Files owned by in-flight S5a PRs (S5a-1 #1291 frame; S5a-2 nav rows). Drop an entry once its PR has merged.
const PARKED = new Set(['App.tsx', 'components/UserMenu.tsx', 'components/admin/AdminPane.tsx', 'components/admin/AdminShell.tsx',
  'components/admin/AdminSidebar.tsx', 'components/workspace/AgentView.tsx', 'components/workspace/WorkspaceShell.tsx',
  'components/workspace/WorkspaceSidebar.tsx', 'components/workspace/SidebarChats.tsx', 'components/admin/AdminNavItem.tsx',
  'components/workspace/AgentSettings.tsx', 'components/SidebarRow.tsx', 'components/workspace/AgentFiles.tsx',
  'components/admin/BundleFileView.tsx']);
const FIELD_MODS = ['input', 'textarea', 'select', 'checkbox', 'switch', 'radio-group', 'label', 'field', 'input-group', 'command'];
const MAP = { // classes sorted -> replacement
  'text-muted-foreground text-sm': 'Text role="meta"', 'text-muted-foreground text-xs': 'Text role="meta"',
  'text-[13px] text-muted-foreground': 'Text role="meta"', 'text-[12.5px] text-muted-foreground': 'Text role="meta"',
  'text-[12px] text-muted-foreground': 'Text role="meta"', 'font-medium text-sm': 'p: Text role="body-strong" | h2: Heading',
  'sr-only': 'visuallyHidden', 'flex flex-col': 'Stack gap="none"', 'flex flex-col gap-0.5': 'Stack gap="xs"',
  'flex flex-col gap-1': 'Stack gap="xs"', 'flex flex-col gap-1.5': 'Stack gap="xs"', 'flex flex-col gap-2': 'Stack gap="sm"',
  'flex flex-col gap-3': 'Stack gap="md"', 'flex flex-col gap-4': 'Stack gap="lg"', 'flex flex-col gap-5': 'Stack gap="lg"',
  'flex gap-2 items-center': 'Inline gap="sm"', 'flex gap-2 justify-end': 'Inline gap="sm" justify="end"',
  'flex items-center justify-between': 'Inline gap="none" justify="between"',
};
const FIELD_CHILD = /^(Label|label|Input|input|Textarea|textarea|Select|select|Switch|Checkbox|RadioGroup|InputGroup)$/;
const S6A_ANC = /^(Table\w*|DropdownMenu\w*|Tooltip\w*|Select\w*|Field\w*|Command\w*|Label)$/;
const BLOCK_KID = /^(div|p|ul|ol|li|section|header|footer|form|table|h[1-6]|pre|dl|blockquote|[A-Z]\w*)$/;
const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name);
  if (e.isDirectory()) { if (e.name !== '__tests__') walk(p); } else if (e.name.endsWith('.tsx') && !e.name.endsWith('.test.tsx')) files.push(p); } })(src);
const all = new Map(), rows = new Map(), sites = new Map();
for (const f of files) {
  const r = path.relative(src, f);
  if (r.startsWith('components/ui/') || r.startsWith('composites/')) continue;
  const text = fs.readFileSync(f, 'utf8');
  const fieldFile = FIELD_MODS.some((m) => new RegExp(`from ['"]@/components/ui/${m}['"]`).test(text));
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const tagOf = (n) => ts.isJsxElement(n) ? n.openingElement.tagName.getText(sf) : ts.isJsxSelfClosingElement(n) ? n.tagName.getText(sf) : '<>';
  const kidsOf = (n) => { const out = []; if (!ts.isJsxElement(n) && !ts.isJsxFragment(n)) return out;
    const scan = (e) => { if (!e) return; if (ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e)) out.push(tagOf(e));
      else if (ts.isBinaryExpression(e)) scan(e.right); else if (ts.isConditionalExpression(e)) { scan(e.whenTrue); scan(e.whenFalse); }
      else if (ts.isParenthesizedExpression(e)) scan(e.expression); };
    for (const c of n.children) { if (ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c)) out.push(tagOf(c)); else if (ts.isJsxExpression(c)) scan(c.expression); }
    return out; };
  const visit = (node) => {
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === 'className') {
      const open = node.parent.parent, tag = open.tagName.getText(sf), init = node.initializer;
      const lit = init && (ts.isStringLiteral(init) ? init : ts.isJsxExpression(init) && init.expression && (ts.isStringLiteral(init.expression) || ts.isNoSubstitutionTemplateLiteral(init.expression)) ? init.expression : null);
      if (lit && /^[a-z][a-z0-9]*$/.test(tag)) {
        const key = lit.text.split(/\s+/).filter(Boolean).sort().join(' ');
        all.set(key, (all.get(key) || 0) + 1);
        const map = MAP[key];
        if (map) {
          const el = ts.isJsxSelfClosingElement(open) ? open : open.parent;
          const anc = []; for (let p = el.parent; p; p = p.parent) if (ts.isJsxElement(p) || ts.isJsxFragment(p)) anc.push(p);
          const others = node.parent.properties.filter((p) => p !== node).map((p) => ts.isJsxSpreadAttribute(p) ? '{...}' : p.name.getText(sf)).filter((a) => a !== 'key' && a !== 'id');
          const kids = kidsOf(el), sibs = anc[0] ? kidsOf(anc[0]) : [];
          const why = [];
          if (others.length) why.push('attrs');
          if (map === 'visuallyHidden') { if (!['span', 'p', 'h2'].includes(tag)) why.push('tag'); }
          else if (map.startsWith('Text')) { if (!['p', 'span', 'div'].includes(tag)) why.push('tag'); if (tag === 'div' && kids.some((k) => BLOCK_KID.test(k))) why.push('div-with-block-kids'); }
          else if (map.startsWith('p:')) { if (!['p', 'h2'].includes(tag)) why.push('tag'); }
          else if (tag !== 'div') why.push('tag');
          if (phase === '1') {
            if (map.startsWith('Stack') || map.startsWith('Inline')) { if (kids.some((k) => FIELD_CHILD.test(k))) why.push('field-wrapper'); }
            if (sibs.some((k) => FIELD_CHILD.test(k))) why.push('in-field');
            if (anc.some((a) => S6A_ANC.test(tagOf(a)))) why.push('in-S6a-component');
          }
          if (PARKED.has(r)) why.push('S5a-file');
          const bucket = why.length ? 'skip' : phase === '1' && fieldFile ? 'S2b-2' : 'take';
          const row = rows.get(key) || { n: 0, take: 0, 'S2b-2': 0, skip: {} }; rows.set(key, row); row.n++;
          if (bucket === 'skip') for (const w of why) row.skip[w] = (row.skip[w] || 0) + 1; else row[bucket]++;
          if (bucket === 'take') { const line = sf.getLineAndCharacterOfPosition(open.getStart(sf)).line + 1; (sites.get(r) || sites.set(r, []).get(r)).push(`${line} <${tag} "${lit.text}"> → ${map}`); }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
console.log('Top 25 class strings on raw elements (classes sorted):');
for (const [k, n] of [...all].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(String(n).padStart(4), ' ', k, MAP[k] ? '' : '   (not on the S2b list)');
console.log(`\nS2b list (phase ${phase}): count | migrate now | ${phase === '1' ? 'S2b-2 | ' : ''}skipped (reason: n)`);
let t = 0, d = 0;
for (const [k, v] of [...rows].sort((a, b) => b[1].n - a[1].n)) { t += v.take; d += v['S2b-2'];
  console.log(String(v.n).padStart(4), String(v.take).padStart(4), phase === '1' ? String(v['S2b-2']).padStart(4) : '', ' ', k.padEnd(38), JSON.stringify(v.skip)); }
console.log(`migrate now: ${t} sites in ${sites.size} files${phase === '1' ? `; deferred to S2b-2: ${d}` : ''}`);
if (process.argv.includes('--sites')) for (const [f, l] of [...sites].sort()) console.log(`\n${f}\n  ${l.join('\n  ')}`);
```

## Appendix B: the tags-only diff check (`s2b-tags-only.cjs`, scratch, not committed)

```js
// S2b tags-only check (scratch tool; not committed).
// Usage: git diff -U0 <base> -- packages/channel-web/src ':(exclude)**/__tests__/**' | node s2b-tags-only.cjs
// Strips the opening and closing tags S2b swaps from each hunk's - and + sides and compares what is left.
// Prints every hunk where they differ: an import change is expected to print; anything else is a finding.
const TAG = /<\/?(p|span|div|h2|Text|Heading|Stack|Inline)\b[^>]*>/g;
const rest = (lines) => lines.join('\n').replace(TAG, '').replace(/\s+/g, '');
let file = '', minus = [], plus = [], bad = 0;
const flush = () => {
  if ((minus.length || plus.length) && rest(minus) !== rest(plus)) {
    bad++;
    console.log(`${file}\n${minus.map((l) => `- ${l}`).join('\n')}\n${plus.map((l) => `+ ${l}`).join('\n')}\n`);
  }
  minus = []; plus = [];
};
for (const l of require('fs').readFileSync(0, 'utf8').split('\n')) {
  if (l.startsWith('+++ ')) { flush(); file = l.slice(6); }
  else if (l.startsWith('--- ') || l.startsWith('diff ') || l.startsWith('index ')) continue;
  else if (l.startsWith('@@')) flush();
  else if (l.startsWith('-')) minus.push(l.slice(1));
  else if (l.startsWith('+')) plus.push(l.slice(1));
}
flush();
console.log(bad ? `${bad} hunk(s) to read: each must be an import change` : 'ok: every hunk swaps tags only');
```
