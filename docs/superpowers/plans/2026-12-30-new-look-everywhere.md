# The new look, everywhere (step 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every screen of the app gets the "Airy Split" look: new colours, type, spacing and shapes, with nothing moved.

**Architecture:** The look lives in `@project-ax/ui`. New token values flow through `theme.css` to every part; then the parts that
draw boxes, lines and rows change shape. Pages keep their code, apart from deleted props that no longer mean anything, the font
file and the agent-drawn charts.

**Tech Stack:** TypeScript, React, Tailwind through the restricted `ax-` preset, Radix, Storybook, Vitest, Playwright (Chromium and WebKit).

**Spec:** `docs/superpowers/specs/2026-12-30-new-look-and-layout-design.md`, "The look" and "Step 1". Approved 2026-12-30.

## Global Constraints

- **Nothing moves.** Same controls, same words, same order, same widths (`wide` stays 900px). The one exception is the message box.
- Writes under `packages/ui` need the untracked marker file `.ax-ds-task` in the worktree root. It exists. Never commit it.
- Parts take no `className`, `style` or `as`; every prop and component has a doc comment; every state has a story.
- Styling only through `ax-` token classes. Never write a class name in a comment: Tailwind reads comments.
- After any change in `packages/ui`: `pnpm --filter @project-ax/ui gen && pnpm --filter @project-ax/ui build`. channel-web reads `dist`.
- "Dark green means press this. Red-brown words mean something is wrong. Nothing else has a colour of its own."
- "Only menus and dialogs have a shadow. No lines between rows, under headings or in tables. An outline means you can type there."
- "Don't stretch an invisible button over a table row." Stretching one over a list row (a `div`) stays as it is today.
- Text reaches 4.5 to 1 on every background it can sit on; text field outlines reach 3 to 1. The message box keeps a faint outline.
- Tests find things by role and name. A test that only pinned the old shape is changed to pin the new one, never deleted.
- **Don't retake screenshots before Task 9.** Until then `stories:test` is expected to fail on pictures, and only on pictures.
- Never push, open a PR, or touch another worktree. Commit messages end with
  `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.
- Repo comments and user-facing words: plain, short, no jargon (CLAUDE.md, "Voice & Tone").

## Review Focus

1. **A row's highlight cut off at the edge.** Rows now reach 12px past their words on both sides. Inside something that scrolls
   (the approvals list in a chat, a dialog, a side panel) that part could be clipped or make the box scroll sideways. → Task 8.
2. **A long agent name on a narrow phone.** The start page's message box holds + and the agent picker in the same line as the
   text. At 320px with a long name the text must still have room, and nothing may scroll sideways. → Task 5.
3. **Names the font lacks.** `Łukasz`, `Nguyễn`, `Σοφία`, `→` and `⌘` must all be readable: the first two in the new font, the rest
   in the system's. → Task 2.
4. **Windows high contrast.** It throws background colours away, and secondary buttons and the open row are now only a background.
   They must still be visible there. → Tasks 3 and 4.
5. **Someone using a screen reader in a chat.** With no picture and no box, only left and right say who is talking. They need to
   hear it. → Task 5.

## Calls made in this plan

- **The text field outline in dark is `160 8% 44%`, not the spec's `40%`.** In a dialog 40% is 2.64 to 1; 44% is 3.09. The spec asks for 3.
- **Info has no colour of its own** (it was violet), so its tone becomes the neutral one. Success and warning keep today's values: they pass.
- **Buttons are 28px small and 30px normal** on wide windows (44px to touch below `md`), so a button and a field side by side line up.
- **The message box loses its small mark and its tall welcome form** (`leading`, `spacious`). Both contradict "one message box in one line".
- **`Message`'s `author` stays**, and now feeds hidden words ("Fern said") instead of a picture.
- **A save bar keeps its line**: it floats over content, and nothing else would mark its edge.
- **An agent's own Markdown keeps its quote mark and its rule.** Its tables lose their grid.
- **The chart colours change as a set.** Green first would sit next to today's teal second. The new set passes the colour-blind check.

---

### Task 1: Token values

**Files:**
- Modify: `packages/ui/src/foundation/tokens.ts`, `packages/ui/src/foundation/theme-css.ts`, `packages/ui/src/tailwind/preset.ts`
- Modify: `packages/ui/scripts/build-skill.ts` only if it lists token groups by hand
- Test: `packages/ui/src/foundation/__tests__/{tokens,theme-css,preset,contrast}.test.ts`
- Regenerate: `packages/ui/theme.css`, `ui.css`, `skill/ax-ui/references/*`

**Interfaces:**
- Produces: `bg.hover`, `bg.selected`, `line.message`, `fill = { light: { base, hover }, dark: { base, hover } }` (opacity numbers as
  strings), `textPhone: Partial<Record<TextRole, { size: string; line: string }>>`; utilities `ax-bg-hover`, `ax-bg-selected`,
  `ax-border-line-message`, `ax-bg-fill`, `ax-bg-fill-hover`, `ax-{h,min-h}-row`, `ax-{h,min-h}-row-touch`, `active:ax-scale-press`.

Exact values (light | dark):

| Token | Light | Dark |
|---|---|---|
| `bg.canvas` (rail, list, side panel) | `150 16% 97.6%` | `165 14% 6.3%` |
| `bg.surface`, `bg.surface-raised` | `0 0% 100%` | `165 12% 8%` |
| `bg.overlay` | `0 0% 100%` | `160 9% 16%` |
| `bg.muted` | `155 16% 96.5%` | `160 10% 11.5%` |
| `bg.hover` | `155 14% 94.5%` | `160 9% 12%` |
| `bg.selected` | `155 18% 91.5%` | `160 12% 15.5%` |
| `fg.default` | `165 22% 10%` | `150 10% 90%` |
| `fg.muted` | `165 7% 38%` | `155 6% 62%` |
| `fg.subtle` | `165 6% 50%` | `155 5% 50%` |
| `fg.inverse` | `0 0% 100%` | `165 40% 8%` |
| `fg.link`, `accent.base` | `164 62% 23%` | `158 46% 70%` |
| `accent.soft` | `155 18% 91.5%` | `160 12% 15.5%` |
| `accent.hover` | `164 66% 16%` | `158 48% 76%` |
| `accent.fg` | `0 0% 100%` | `165 40% 8%` |
| `action.base`, `brand.base` | `164 62% 21%` | `158 42% 68%` |
| `action.hover` | `164 66% 16%` | `158 48% 76%` |
| `line.border` | `160 10% 90%` | `160 8% 17%` |
| `line.soft` | `160 10% 93%` | `160 8% 14%` |
| `line.input` | `160 8% 54%` | `160 8% 44%` |
| `line.message` | `160 8% 78%` | `160 7% 29%` |
| `line.ring` | `164 55% 34%` | `158 45% 58%` |
| `status.danger` base / soft / hover / fg | `8 68% 42%` / `10 60% 96%` / `8 70% 36%` / `0 0% 100%` | `10 78% 70%` / `10 40% 15%` / `10 82% 76%` / `165 40% 8%` |
| `status.success`, `status.warning` | unchanged | base, soft unchanged; fg `165 40% 8%` |
| `status.info` | same as `status.neutral` | same as `status.neutral` |
| `fill` base / hover | `0.06` / `0.11` | `0.09` / `0.15` |
| `elevation.raised` | `none` | `none` |
| `elevation.overlay` | `0 4px 20px hsl(165 22% 6% / 0.18)` | `0 4px 20px hsl(0 0% 0% / 0.5)` |

Radius: `sm 4px`, `md 6px`, `lg 10px`. Font `sans`: `"Libre Franklin", ui-sans-serif, system-ui, -apple-system, sans-serif`.

| Text role | Wide: size/line weight | Phone (below `md`) size/line |
|---|---|---|
| `display` | 24/32 650 | same |
| `title` | 18/24 650 | same |
| `heading` | 15/20 600 | 16/22 |
| `subheading` | 13/18 500 | 14/20 |
| `body` | 13/20 400 | 14/20 |
| `body-strong` | 13/20 500 | 14/20 |
| `meta` | 12/18 400 | 13/18 |
| `caption` | 12/16 400 | same |
| `code` | 12/18 400 | 13/20 |

`display` and `title` carry `letterSpacing: '-0.012em'` in the preset. The `text` type allows weight `650`.
Sizes in the preset: `control-sm 28px`, `control-md 30px`, `row 34px`, `row-touch 48px`, `touch 44px` (unchanged). `scale: { press: '0.95' }`.

- [ ] **Step 1: Write the failing tests.** In `tokens.test.ts`, replace "starting values match channel-web" with "the values are the approved look", asserting every row of the first table and the radius, font and text tables. In `theme-css.test.ts`:

```ts
it('phone type sizes sit in one block below md, and only for the roles that differ', () => {
  const phone = css.slice(css.indexOf('@media (max-width: 767.98px)'));
  expect(phone).toContain('--ax-text-body-size: 14px;');
  expect(phone).toContain('--ax-text-heading-line: 22px;');
  expect(phone.slice(0, phone.indexOf('\n}\n'))).not.toContain('--ax-text-title-size');
});
it('fill opacities differ by theme and are not colours', () => {
  expect(css).toContain('--ax-fill: 0.06;');
  expect(css).toContain('--ax-fill-hover: 0.15;');
});
```

In `preset.test.ts`: `ax-bg-fill` compiles to `hsl(var(--ax-fg-default) / var(--ax-fill))`; `ax-bg-hover`, `ax-bg-selected`, `ax-min-h-row` exist.
In `contrast.test.ts`: add `hover` and `selected` to `surfaces`; add these, and make the existing highlight test understand `fill`:

```ts
const FIELD_BACKGROUNDS = ['canvas', 'surface', 'surface-raised', 'overlay', 'muted'] as const;
it('a text field outline is 3:1 wherever a field sits', () => {
  for (const s of FIELD_BACKGROUNDS) check(`line.input on bg.${s}`, line[t].input, bg[t][s], 3);
});
it('the focus ring is 3:1 on every background', () => {
  for (const s of surfaces) check(`line.ring on bg.${s}`, line[t].ring, bg[t][s], 3);
});
it('button words on a filled button, over every background', () => {
  for (const s of surfaces) {
    for (const k of ['base', 'hover'] as const) checkOver(`fg on fill.${k}`, fg[t].default, fill[t][k], bg[t][s], 4.5);
  }
  for (const s of ['surface', 'overlay', 'muted'] as const) checkOver('danger on fill', status.danger[t].base, fill[t].base, bg[t][s], 4.5);
});
```

`checkOver(name, text, opacity, background, min)` blends `fg.default` at that opacity over the background in sRGB, then measures.

- [ ] **Step 2: Run them.** `pnpm --filter @project-ax/ui exec vitest run src/foundation` → FAIL on the new values.
- [ ] **Step 3: Implement** the tables in `tokens.ts`; `renderThemeCss()` writes `fill` as `--ax-fill` and `--ax-fill-hover` per theme, and a `@media (max-width: 767.98px)` block from `textPhone`; the preset adds the colours, sizes, letter spacing and `scale`. `themeVariables()` lists the new tokens, so tokens.md shows them.
- [ ] **Step 4: Regenerate, build, run the package's tests.** `pnpm --filter @project-ax/ui gen && pnpm --filter @project-ax/ui build && pnpm --filter @project-ax/ui test` → PASS.
- [ ] **Step 5: Commit** `(ds) The new look's colours, type and sizes`.

### Task 2: The font, the app stylesheet and agent-drawn visuals

**Files:**
- Create: `packages/channel-web/public/fonts/libre-franklin-{latin,latin-ext,vietnamese,cyrillic}.woff2`, `libre-franklin-LICENSE.txt`
- Create: `packages/channel-web/src/components/workspace/visual/fonts/libre-franklin-latin.woff2`
- Delete: `public/fonts/inter-*`, `visual/fonts/inter-*`
- Modify: `packages/channel-web/src/index.css`, `visual/visual-assets.ts`, `visual/visual-doc.ts`, `visual/frame-runtime.js` (and its generated source), `THIRD-PARTY-NOTICES.md`
- Modify: `packages/channel-web/src/components/workspace/DecisionTaskBlock.tsx`
- Test: `src/__tests__/{theme-parity,theme-contrast,theme}.test.ts`, `theme-parity.fixture.json`, `visual/__tests__/{visual-assets,frame-runtime}.test.ts`, new `src/__tests__/fonts.test.ts`

**Interfaces:**
- Consumes: Task 1's tokens.
- Produces: `VISUAL_FONT_FACE_CSS` declares one variable face, `font-weight: 100 900`, family `Libre Franklin`.

The files are already downloaded from `@fontsource-variable/libre-franklin@6.0.2` (OFL-1.1) into
`/private/tmp/claude-501/s/141926203184/scratchpad/font/pkg/package/` (`files/*-wght-normal.woff2`, `LICENSE`, `index.css` for the
`unicode-range` of each). **Copy the files in; don't add a dependency.** Greek, arrows, `⌘` and `✓` aren't in the font and fall back.

Chart colours (validated: colour-blind separation, chroma, 3 to 1 on the page):

| | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|
| Light | `164 70% 31%` | `28 90% 42%` | `201 90% 37%` | `340 70% 47%` | `262 50% 58%` |
| Dark | `160 60% 42%` | `28 76% 49%` | `205 75% 53%` | `340 70% 62%` | `262 65% 70%` |

- [ ] **Step 1: Write the failing test** `fonts.test.ts`. It reads the `@font-face` blocks in `index.css`, and asserts: every `src` file exists in `public/fonts` and starts with the bytes `wOF2`; the letters in `Łukasz`, `Nguyễn`, `Иван` and `Zoë` fall inside some block's `unicode-range`; `Σ`, `→` and `⌘` fall inside none (so the browser uses the system's); no file under `packages/channel-web/src` or `public` names `Inter` as a font.
- [ ] **Step 2: Run it** with `pnpm --filter @ax/channel-web exec vitest run src/__tests__/fonts.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Four `@font-face` blocks, `font-weight: 100 900`, `font-display: swap`. `body` uses `var(--ax-font-sans)`, `var(--ax-text-body-size)`, `var(--ax-text-body-line)`; no `cv11`, no letter spacing. `::selection` is `155 48% 82%` light, `162 40% 27%` dark, as an `hsl()` in `index.css` next to today's rule. The visual frame uses the Latin file as a data URL and the same family in its CSS and chart defaults; its base text stays 14px.
- [ ] **Step 4: Recompute the brief's line counts.** Lines are now 20px in the same 320px box: `DECISION_TASK_VISIBLE_LINES = 16`. Measure the average width of prose in 13px Libre Franklin in Chromium on the longest brief in the fixtures; keep `DECISION_TASK_LINE_COLUMNS` at the number of average characters in 210px, rounded down. Update the comment with the measured number, and the tests that count lines.
- [ ] **Step 5: Update the theme tests.** The parity fixture takes the new values; `theme-contrast` keeps every pair and its floor.
- [ ] **Step 6: Notices.** Add a "Libre Franklin" section to `THIRD-PARTY-NOTICES.md` in the file's own form: source, OFL-1.1, copyright "2020 The Libre Franklin Project Authors", where the files and the licence sit.
- [ ] **Step 7: Run** `pnpm --filter @ax/channel-web test` and `pnpm --filter @ax/channel-web build` → PASS. **Commit** `Libre Franklin instead of Inter, in the app and in agents' charts`.

### Task 3: The frame: flat panels and quiet navigation

**Files:**
- Modify in `packages/ui/src`: `components/{AppShell,Sidebar,Nav,Tabs,SaveBar}.tsx`, `internal/{PageHeader,page}.tsx`
- Modify: `packages/channel-web/src/composites/SidebarMenu.tsx`
- Test: `packages/ui/src/__tests__/{app-shell,sidebar,nav,tabs,page,workspace-aside}.test.tsx`, `packages/channel-web/src/__tests__/{nav-convention,page-convention}.test.ts`

What each becomes:

| Part | New look |
|---|---|
| `AppShell` | Rail tint behind, page white, both edge to edge: no gap, no padding, no corners, no shadow |
| `Sidebar` | The rail tint, no corners, no shadow |
| Nav drawer (phone) | Page colour, keeps the menu shadow |
| `Nav` item | 34px (28px compact); pointed at = `hover`; current = `selected` with normal text colour and `body-strong`; no green |
| `SidebarMenu` | Same as a nav item: `hover`, and `selected` while its menu is open |
| `Tabs` | No line across; the current tab keeps its underline, in the text colour |
| Page header, compact form | No line under it |
| Side panel (column) | The rail tint instead of a line |
| Side panel (sheet over the page) | The shadow only, no line |
| `SaveBar` | Unchanged, line included |

- [ ] **Step 1: Write the failing tests**, one per row above, on the rendered part, e.g. in `app-shell.test.tsx`:

```tsx
it('the panels are flat and touch: no gap, corners or shadow', () => {
  const { container } = render(<AppShell sidebar={<Sidebar label="Main" />}>page</AppShell>);
  for (const el of [container.firstElementChild!, screen.getByRole('main'), screen.getByRole('complementary')]) {
    expect(el.className).not.toMatch(/ax-(gap|rounded|shadow)-/);
  }
});
```

and in `nav.test.tsx`: the current item has `aria-current="page"`, sits on `selected`, and has no accent colour. In high contrast (Review Focus 4) the current item also needs a mark that isn't a background: assert `forced-colors:ax-outline` on it.
- [ ] **Step 2: Run** the named files → FAIL. **Step 3: Implement.** **Step 4: Regenerate, build, run both packages' tests** → PASS.
- [ ] **Step 5: Commit** `(ds) Flat panels and quiet navigation`.

### Task 4: Rows, tables, cards and controls

**Files:**
- Modify in `packages/ui/src/components`: `Card, List, DataTable, KeyValueList, InsetBlock, Avatar, Markdown, FileTile, Toast, Menu, Combobox, Popover, ToggleGroup, RadioGroup, TextField, TextArea, Select, Timeline`
- Modify in `packages/ui/src/internal`: `ButtonBase.tsx, checkable.ts, tooltip.ts, DialogShell.tsx, status.ts`
- Modify in `packages/channel-web/src/composites`: `ReplyIcon, ReadingBox, ThreadGrants, TurnAnchor, LogoPreviewTile, MetaChip, SkillTags, TaskStepItem, FolderCrumb, ActivitySteps` where they mirror a part above
- Test: the matching files in `packages/ui/src/__tests__` and `composites/__tests__`; `rows-status-convention.test.ts`

What each becomes:

| Part | New look |
|---|---|
| `Card` | No box: no fill, corners, shadow or side padding. Padded keeps 8px above and below; `flush` has none and no longer cuts off what sticks out |
| `List` | No lines. The list reaches 12px past its column on both sides and each row pads 12px, so words line up with the heading above |
| `ListRow` | At least 34px (48px below `md`), `md` corners; a row that opens something shows `hover` when pointed at anywhere on it |
| `DataTable` | No lines in either form; stacked rows are 24px apart |
| `KeyValueList` | No lines |
| `Avatar` | One look: `fill` background, muted text, no border. The `tone` prop goes, with its two uses (`UserMenu`, `SidebarMenu`'s `avatarTone`) |
| `Markdown` | Tables have no grid; header cells `body-strong`; code blocks have no outline |
| `FileTile` | `muted` fill instead of an outline, except in the error state |
| Secondary button | `fill`, `fill-hover` when pointed at, and no visible outline |
| Quiet button | Muted text; `fill` when pointed at |
| Danger, secondary | `fill` with danger text; danger-soft when pointed at |
| Every button | `md` corners, and `active:ax-scale-press` unless the person asked for less motion |
| `ToggleGroup`, segmented `RadioGroup` | Off = `fill`, on = `selected` with normal text and `body-strong`; the pressed state stays announced as today |
| Text fields, `Select`, `Combobox` trigger | `md` corners, `line.input` outline |
| Menus, combobox list, popovers, tooltips, dialogs, toasts | `lg` corners, overlay background, the shadow, no outline; the highlighted item is `fill` and keeps its ring |

- [ ] **Step 1: Write the failing tests**, one per row of the table. The ones that carry a decision:

```tsx
it('a row that opens something is highlighted wherever it is pointed at; a plain row never is', () => {
  render(<List label="Skills"><ListRow title="Write a brief" onOpen={() => {}} /><ListRow title="Just words" /></List>);
  const [opens, plain] = screen.getAllByRole('listitem').map((li) => li.firstElementChild!);
  expect(opens!.className).toContain('hover:ax-bg-hover');
  expect(plain!.className).not.toContain('hover:ax-bg-hover');
});
it('a secondary button keeps a border that only high contrast shows', () => {
  render(<Button intent="secondary">Edit</Button>);
  expect(screen.getByRole('button').className).toContain('ax-border-transparent');
  expect(screen.getByRole('button').className).toContain('ax-border-solid');
});
it('a flush card cuts nothing off', () => {
  const { container } = render(<Card flush>rows</Card>);
  expect(container.firstElementChild!.className).not.toContain('ax-overflow-hidden');
});
```

A row with `href` counts as one that opens. `list.test.tsx`'s whole-title tests must pass unchanged.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** `ThreadGrants` scrolls, so it needs 12px of side room of its own, cancelled outside, or its rows' highlight is cut.
- [ ] **Step 4: Regenerate, build, run both packages' tests** → PASS.
- [ ] **Step 5: Commit** `(ds) Rows without lines, cards without boxes, quiet buttons`.

### Task 5: The chat: bubbles and one message box

**Files:**
- Modify: `packages/ui/src/components/{Message,Composer}.tsx` and their stories
- Modify: `packages/channel-web/src/components/workspace/{AgentConversation,HomeComposer}.tsx` (delete `leading` and `spacious`; nothing else). Delete `AxDesignMark` too if nothing uses it afterwards
- Modify: `packages/ui/src/tailwind/preset.ts` (drop `composer-roomy`)
- Test: `packages/ui/src/__tests__/{message,composer,thread}.test.tsx`; channel-web's conversation and home tests

**Interfaces:**
- `ComposerProps` loses `leading` and `spacious`. Everything else keeps its name, type and behaviour: `attach`, `tools`, `busy`, `disabled`,
  `onStop`, `stopping`, `sendDisabled`, `sendDisabledReason`, `fieldRef`, `actionRef`, and every rule about Enter, input methods and focus.
- `MessageProps` is unchanged. `author` now feeds hidden words.

- [ ] **Step 1: Write the failing message tests.** Person: the bubble is on `fill` with `lg` corners, at most 80% wide, at the end. Agent: no initials, no name on screen, content from the left edge. Who is speaking is there to hear:

```tsx
it('says who is speaking, for someone who cannot see left from right', () => {
  render(<><Message from="person" text="Any news?" /><Message from="agent" author="Fern">Two things.</Message></>);
  expect(screen.getByText('You said:')).toHaveClass('ax-sr-only');
  expect(screen.getByText('Fern').closest('.ax-sr-only')).toHaveTextContent('Fern said:');
});
```

The agent's name sits in a `<bdi>`; the bubble stays its own element, holding the person's words alone.
- [ ] **Step 2: Write the failing composer tests.**

```tsx
it('one line, in the order Tab follows: +, the tools, the text, Send', () => {
  render(<Composer {...base} attach={attach} tools={<button type="button">Fern</button>} />);
  const inOrder = within(screen.getByRole('group', { name: 'Message' })).getAllByRole(/button|textbox/ as never);
  expect(inOrder.map((el) => el.getAttribute('aria-label') ?? el.textContent)).toEqual(['Attach a file', 'Fern', '', 'Send']);
});
```

(Write the query so it type-checks; the order is the assertion.) Also: Attach's icon is a plus; buttons sit at the bottom as the text grows; the box has the `line.message` outline, `danger` when invalid; `lg` corners; the text keeps at least 144px (`row-words`) and takes the next line when tools leave it less.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** One wrapping row, items at the end. The box still rings only while the text has focus, which needs the textarea as a direct child of the box.
- [ ] **Step 5: Add a phone story** "Long agent name", tagged `phone`: `tools` holding a button named "Customer onboarding and renewals assistant ▾". In `packages/ui/stories-test/stories.spec.ts`, next to the other real-layout tests: at 320px the text field is at least 144px wide and the page doesn't scroll sideways (Review Focus 2).
- [ ] **Step 6: Regenerate, build, run both packages' tests** → PASS. **Commit** `(ds) Chat: you on the right, the agent on the left, one message box`.

### Task 6: The rules say the new look

**Files:**
- Modify: `DESIGN.md`, `packages/ui/skill/ax-ui/SKILL.md` (only where it describes the old look), `packages/ui` doc comments that describe old shapes
- Modify: `packages/ui/src/__tests__/skill.test.ts` only if it pins old words

- [ ] **Step 1: Rewrite `DESIGN.md`** to the new values and rules: front matter (colours, type, corners, spacing) from Task 1's tables, and the prose on colour, type, layout, elevation, shapes and components from the spec's "The look" and the tables in Tasks 3 to 5. Say what the look is for (quiet, few lines, room to breathe) and what it isn't (rounded floating cards, tinted boxes). Remove every statement about violet, Inter, card shadows and dividers.
- [ ] **Step 2: Check nothing old is left.** `grep -rniE "violet|\bInter\b|divider between|raised card|5953D8" DESIGN.md packages/ui/skill packages/ui/src --include='*.md' --include='*.ts' --include='*.tsx'` → each remaining hit is about something else, and is listed in the report.
- [ ] **Step 3: Run** `pnpm --filter @project-ax/ui gen && pnpm --filter @project-ax/ui test && pnpm lint` → PASS. **Commit** `DESIGN.md and the ax-ui skill describe the new look`.

### Task 7: Look at it

**Files:** fixes wherever they belong, each with a test if a test could have caught it.

- [ ] **Step 1:** Build channel-web's Storybook. Shoot, in light and dark, at 1440, 768 and 390: Tasks, Today, a chat (long, with an approval, with a chart), Agent settings, an Admin page (People, Usage, Slack), Skills, sign-in, one dialog, one open menu.
- [ ] **Step 2:** Compare each with the approved Storybook (`Split/Airy`, port 6016) and with the spec's "The look". Look for: a card whose parts now run together, a heading not lined up with its rows, a control with no visible edge, text too close to a highlight's edge, two greys that should be one, anything that moved.
- [ ] **Step 3:** Fix, once, together. Run the changed packages' tests. **Commit** `Fixes from looking at the new look`.

### Task 8: Chromium and Safari's engine agree

**Files:**
- Create: `packages/channel-web/stories-test/rows-and-menus.spec.ts`
- Modify: `packages/channel-web/playwright.config.ts` (a second project, `webkit`, that runs only this file; the existing project keeps `screens.spec.ts`), `packages/channel-web/package.json` if a script must name projects

- [ ] **Step 1: Write the spec**, run in both engines against existing stories at 1440 and 390:
  - *Rows:* point at the empty right end of a row that opens something → its background becomes the `hover` colour, and only that row's; click there → it opens.
  - *Highlight not cut off:* for each `listitem` in Tasks, Skills, a chat with approvals, a dialog with a list and a side panel, the row's box lies inside every ancestor that clips it, and that ancestor doesn't scroll sideways (Review Focus 1).
  - *Menus:* open with a click, move with the arrow keys → the highlighted item's background differs from the menu's; Escape closes it and focus is back on the button.
  - *Message box:* Tab reaches + before the text.
- [ ] **Step 2: Prove each test can fail**: break the part (add a clip to `Card`, drop the hover colour), see it red, undo.
- [ ] **Step 3: Run** `pnpm --filter @ax/channel-web build-storybook && pnpm --filter @ax/channel-web exec playwright test rows-and-menus` → PASS in both engines. One worker per engine: headless WebKit hangs with five pages at once. CI's `app-stories` job runs it with no change, since its image has WebKit.
- [ ] **Step 4: Commit** `Rows, menus and the message box are clicked in Safari's engine too`.

### Task 9: New pictures, and the whole gate

**Files:** `packages/ui/stories-test/__screenshots__`, `packages/channel-web/stories-test/__screenshots__`, `known-problems.json` (may only shrink), a memory shard

- [ ] **Step 1:** `DOCKER_HOST` set as CLAUDE.md says; `pnpm --filter @project-ax/ui stories:update`, then `pnpm --filter @ax/channel-web stories:update`.
- [ ] **Step 2: Look at all of them** in before/after sheets, a group at a time. "A picture that changed in some way other than colour, type, lines, corners or spacing is a bug until explained." List what was found and what was done about it.
- [ ] **Step 3: The gate.** `pnpm build && pnpm lint && pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`, and both `stories:test`. Rerun a failing Docker package on its own before calling it a failure.
- [ ] **Step 4:** Memory rows in a shard (`scripts/memory-write-target.sh --shard patterns new-look`). **Commit** `Pictures of the new look`.
- [ ] **Step 5: Stop.** The person looks at the four screens in Storybook before anything is pushed.
