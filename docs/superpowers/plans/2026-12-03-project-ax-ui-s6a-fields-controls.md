# `@project-ax/ui` S6a — Fields + controls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the roadmap's S6a components in `@project-ax/ui` and swap every channel-web caller in place:

- **S6a-1:** `Menu`, `Tooltip`, `Tabs`, `DataTable`.
- **S6a-2:** `TextField`, `TextArea`, `Select`, `Combobox`, `Checkbox`, `Switch`, `RadioGroup`, `Fieldset`, `Form`, `FormActions`.

Then switch on the lint that keeps the replaced shadcn modules and raw form and table elements out.

**User directive (verbatim). Every reviewer and both walks read it first:**

> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

**Architecture:**

- **Form controls are native HTML elements behind one internal field frame.** The frame owns the label, the description, the error and `aria-describedby`. The reason: Radix Checkbox, Switch, RadioGroup and Select all write inline `style` into server-rendered HTML. Spec §4 says "the fix belongs in the package".
- **`Menu`, `Tooltip` and `Tabs` wrap Radix.** `Tabs` draws its own panels, because Radix's `TabsContent` always carries a `style`.
- **`Combobox` wraps Radix Popover and `cmdk`.**
- **None of these four puts an inline style in server-rendered HTML.** The first three render only their closed trigger until opened. `Tabs` renders its own panels.
- **channel-web callers swap in place.** Editing flow and dialog layout stay as they are; S6b owns them.

**Tech Stack:**

- React 19.
- TypeScript, with `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `verbatimModuleSyntax` on.
- Radix: `react-dropdown-menu` 2.1.16, `react-tabs` 1.1.21, `react-popover` 1.1.15, and `react-tooltip` 1.2.8 (already a package dependency).
- `cmdk` 1.1.1.
- Tailwind 3.4, with the restricted `ax-` preset.
- Vitest and Testing Library.
- Storybook, axe, and Playwright screenshots run in Docker.
- ESLint bulk suppressions and the CI ratchet.

**Spec:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (§4, §5.3, §5.4, §6.3).

- Roadmap: `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`, its rules and the S6a row.
- Decisions: `.claude/memory/decisions/2026-12-03-S6A-1.md`.

## Two PRs, not stacked

| PR | Branch | Tasks | Ships | channel-web | Rough size (non-PNG) |
|---|---|---|---|---|---|
| **S6a-1 Controls** | `design/project-ax-ui-s6a` (this worktree) | 1–11 | `Tooltip`; `IconButton` disabled reasons; `Menu`; `Tabs`; `DataTable` | ~33 source files, ~45 test files, 1 layout script | ~100 files |
| **S6a-2 Fields** | `design/project-ax-ui-s6a-2`, cut from `origin/main` **only after S6a-1 has merged** | 12–24 | `TextField`, `TextArea`, `Select`, `Combobox`, `Checkbox`, `Switch`, `RadioGroup`, `Fieldset`, `Form`, `FormActions` | ~61 source files, ~45 test files, 2 layout scripts | ~140 files |

The precedents are S4a (#1268, 175 files) and S4b (#1271, 142 files).

**Why controls go first:**

- The PR is smaller.
- S7's composites need package `Tooltip` and `Menu`. The composites block bans every shadcn module (the S2c follow-up).
- It closes the S3 follow-up on IconAction disabled reasons.
- It settles the menus that S5a-2's nav rows sit around (`SidebarChats`, `AgentSwitcher`, `UserMenu`).
- It doesn't wait on the native-controls decision (signed off by Vinay 12-03).

**Never stack these PRs.** Stacked PRs merged into their base branch instead of main twice (#1158, #1269).

**Shard keys.** The builder commits this plan and its decisions shard in S6a-1's first commit. S6a-2 logs its own rows under `S6A-2`.

## What exists today, and what replaces it

| Today in channel-web | Files | Becomes |
|---|---|---|
| shadcn `dropdown-menu`: 16 menus. 4 of them hand-roll "run the action after the menu closes". | 14 | `Menu`, `MenuItem`, `MenuGroup`, `MenuRadioGroup`, `MenuSub` |
| shadcn `tooltip`: 7 direct sites. `IconTooltip`: 7 uses. task-bits `Tip`: 21 uses (`IconAction` ×16, `MetaChip` ×3, `IconLink` ×2). | ~20 | `Tooltip`; `IconButton` gains `disabledReason` |
| shadcn `tabs`: SkillsAppStore, ModelsTab, RoutinesTab | 3 | `Tabs` |
| shadcn `table`: FactsMemory, UsagePricesCard, SlackBotsCard, StorageTab, DefaultRoutinesSection | 5 | `DataTable` |
| shadcn `input` (35 files), `textarea` (9), `label` (10), `field` (45 files: Field 93, FieldLabel 83, FieldDescription 71, FieldError 25), `input-group` (8) | 60 | `TextField`, `TextArea`, `Fieldset` |
| shadcn `select` (8 files), plus native `<select>` in AgentForm ×2 and AddProviderForm | 10 | `Select` (native) |
| `command` + `popover` pickers: ModelCombobox, SkillForm's connector picker, PeoplePicker | 3 | `Combobox` |
| shadcn `checkbox` (7), `switch` (8) and `radio-group` (6); AgentForm's native radios; 7 single-select `ToggleGroup`s used as form fields | ~20 | `Checkbox`, `Switch`, `RadioGroup` (`list` / `segmented`) |
| raw `<form>` ×31 in 27 files; ~35 "Saving…" label swaps | 27 | `Form`, `FormActions`, `Button busy` |

**Out of S6a on purpose:**

- **`popover` outside pickers:** help popovers, TaskFinishDate's date form and TaskForm's chips.
- **The composers:** `ChatComposer` and TaskReplyBox's compact reply wait for S7's `Composer`.
- **`Segmented` in WorkspaceHeader:** S5b's `PageHeader` replaces the header.
- **Toggle groups that stay on shadcn `toggle-group`, each with a follow-up:**
  - `ChatPanelToggles`: pressing the open panel closes it, so these are toggle buttons, not radios.
  - The per-tool verdict toggles in ConnectorToolPermissions and ConnectorDetails: icon-only segments with per-option reasons.
  - `ActiveHoursDaySelector`: multi-select.
- **Save models (S6b):** sticky dirty Save bars, header Saves, "✓ Saved" flashes and dialog widths.

## Lint: what widens

| PR | `no-internal-imports` `uiModules` adds | `no-raw-elements` `elements` adds | Expected new frozen entries |
|---|---|---|---|
| S6a-1 | `dropdown-menu`, `tooltip`, `tabs`, `table` | `table`, `thead`, `tbody`, `tr`, `td`, `th` | none |
| S6a-2 | `input`, `textarea`, `label`, `select`, `checkbox`, `switch`, `radio-group`, `field`, `input-group`, `command` | `input`, `textarea`, `select`, `label`, `form`, `fieldset`, `legend` | `no-internal-imports`: ChatComposer (`input-group`), TaskReplyBox (`input-group`, `field`). `no-raw-elements`: the three file inputs (ChatComposer, BrandingTab, AgentSlackBotChanges). |

**`no-classname` keeps `{ intrinsicOnly: true }`, and S6a gives it no `components` option.**

- A banned module's components can't be imported, so no `className` on them can exist.
- `components` matters only for a partly replaced module, such as shadcn `Button`. That is S8's.
- The ratchet lets each listed rise through because the PR widens that rule's option.
- Every other total must fall. Run `pnpm lint:ui:prune`.

## Global Constraints

### Process (every task)

- **Worktree.** Every Bash call starts with `cd /Users/vpulim/dev/ai/ax-next-ui-s6a`. S6a-2 uses its own worktree. `.ax-ds-task` must exist in the worktree root.
- **Before channel-web tests:**
  - Build the package: `pnpm --filter @project-ax/ui build`.
  - Run with `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock`.
  - Put `--filter` before the script name.
- **After any `ax-` class change in `packages/ui`,** run `pnpm --filter @project-ax/ui gen`. `classes.test.ts` fails otherwise.
- **Suppressions:**
  - `pnpm lint:ui:suppress` and `pnpm lint:ui:prune` are separate commands.
  - Never hand-merge `eslint-suppressions.json`.
  - After a rebase, take either side, regenerate it, then re-run the ratchet: `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs`.
- **`kubectl` always takes `--context kind-ax-next-dev`.** The default context is production.
- **Parallel cards:**
  - S5a-1 (#1291) touches `UserMenu`, `WorkspaceSidebar`, `eslint.config.mjs`, `no-raw-elements.js`, `rules.test.js`, `ui-lint-wiring.test.js`, `props.test-d.ts`, `index.ts`, the preset, `ui.css`, DESIGN.md, the roadmap and the follow-ups doc.
  - S2b rewrites class strings across the form files S6a-2 edits.
  - S5a-2 wraps `SidebarChats`.
- **Rebase check.** Do this before Task 5, before each lint-lock task (9 and 22), and before cutting S6a-2:
  1. Run `git fetch origin main && git log --oneline HEAD..origin/main`.
  2. If one of those cards has merged, rebase onto it then.
  3. Keep both sides' edits.
  4. Union the export lists.
  5. Regenerate `ui.css` and the suppressions.
- **Pre-PR gate:**
  - `pnpm build`
  - `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`
  - `pnpm lint`
  - `pnpm --filter @project-ax/ui typecheck`
  - `pnpm --filter @ax/channel-web exec tsc --build`

### Package rules (every new or changed export)

- **Props:** no `className`, `style` or `as`; type tests prove it. Enums have at most 4 members. Prefer data and compound props over styling knobs.
- **SSR and CSP safety:** nothing reads `window` or `document` at module scope or during render. `renderToString` of every export contains no `style=`, in every state the tests render (checked, selected, disabled, error). Add each one to `src/__tests__/ssr.test.tsx`.
- **Strings the package renders** (labels, options, items, cells):
  - Each is text inside `<bdi>`.
  - It wraps (`ax-min-w-0 ax-break-words`).
  - It is never turned into markup, a URL, or any attribute except an accessible name.
- **Dev-only guards** copy `useNestingGuard` (`internal/nesting.ts`): one `console.error` per mount, from an effect, never a throw.
- **Each export ships with:**
  - a story per state, axe-clean at serious and critical;
  - screenshots from `pnpm --filter @project-ax/ui stories:update` (Docker, ~13 min; run once per PR, at the end of that PR's last package task);
  - type tests in `props.test-d.ts`;
  - an export in `src/index.ts`.
- **New dependencies:**
  - Exact pins (no `^`) in `packages/ui/package.json`, at versions the lockfile already resolves.
  - `git diff pnpm-lock.yaml` may only add importer entries. No new tarball may appear under `packages:`.
  - Walk the `security-checklist` supply-chain items and put the note in the PR body.

### Migration rules (every channel-web task)

- **Swap in place.** Keep the same fields in the same order, inside the same dialog or card, with the same validation and the same submit behaviour. Look may change (the directive).
- **Labels:**
  - Every field gets a `label`.
  - Use `hideLabel` where the old field had only an `aria-label` or a placeholder.
- **Kept attributes:**
  - A field keeps its `id` when a test, a layout script or an `aria-describedby` uses it.
  - A caller's `aria-describedby` keeps working; the frame merges it.
- **Busy buttons:**
  - "Saving…"-style label swaps become `busy` on the package `Button` or on `FormActions`. The label stays the same.
  - Tests find the button by its unchanged name and assert `aria-busy="true"`.
- **When `FormActions` replaces a footer:**
  - Only when the footer is exactly one submit button plus an optional Cancel.
  - Any other footer keeps package `Button`s in an `Inline`, and the PR body lists it for S6b. This covers extra actions, sticky dirty bars, header Saves and "✓ Saved".
- **What replaces a label or a fieldset:**
  - A label that names no control becomes `Text`.
  - A label that names a group of controls becomes a `Fieldset` legend. So does a label for a control the package doesn't replace: `ActiveHoursDaySelector` goes inside a `Fieldset`.
  - A shadcn `FieldSet disabled` region becomes `Fieldset disabled`, with `hideLegend` if it had no visible legend.
- **Layout pieces:** shadcn `FieldGroup` and `FieldContent` become `Stack`. `FieldSeparator` becomes `Divider`.
- **File inputs** stay raw, frozen and hidden:
  - `tabIndex={-1}`, plus an `aria-label` that names the file.
  - Opened by a package `Button` that calls `input.click()`.
- **Tests move to role and label queries.** On migrated controls, they read none of:
  - `data-slot`, `data-state` or `data-action`;
  - shadcn classes;
  - the `aria-checked` attribute.

  Use `toBeChecked()`, `toHaveDisplayValue`, `toHaveAccessibleDescription` and `getByRole('alert')` instead.
- **Native-control test idioms:**
  - Change a select with `fireEvent.change(select, { target: { value } })` and read it with `toHaveDisplayValue`. The model is `src/__tests__/admin-agents.test.tsx:196-261`.
  - Scope option checks with `within(select)`.
  - jsdom doesn't move native radios with arrow keys, so tests click. The walk checks the keys.
- **Menus:**
  - A menu item's action runs on the next tick after the menu closes. A test that selects an item awaits the effect with `await waitFor` or `findBy*`.
  - Menus still open on `pointerDown`. Keep `ws/sidebar-helpers.ts` as it is.
- **`scripts/check-*-layout.mjs`:**
  - Update the selectors this card changes, in the same task.
  - Some steps already fail on main: the agent-memory tab part, and the routines halves of `check-agent-skills-routines.mjs` and `check-routines-layout.mjs`. They belong to S5a's follow-up. Note them in the PR; don't fix them.

## Review Focus

1. **A value that matches no option.** Examples: an agent on a model that's no longer allowed, or a saved interval that isn't a preset. `Select` and `Combobox` show the stored value, never a different option (bug #401). Tested in Tasks 13 and 16.
2. **Enter on a checkbox, switch or radio inside a form.** The form does not submit. A switch toggles, as Radix's did. Enter in a text field still submits. Tested in Task 14.
3. **A menu item that opens a dialog** (Delete task…, Rename…). When the dialog closes, focus is back on the menu's trigger. Tested in Task 2, with `ConfirmAction`.
4. **Long or hostile labels** in menu items, combobox options, radio options and table cells. Examples: a 200-character agent name with no spaces, a chat title with a right-to-left override, `<img src=x>` as a person's name. Each shows as text, isolated, and wraps at 390px, with no sideways page scroll. Tested in Tasks 2, 4, 14 and 16.
5. **An action that becomes disabled while focused** (a busy TaskPage action that is then blocked). It keeps focus, and says its label once and its reason once. Tested in Task 1.

## Accessibility contract

| Export | DOM / role | Name | Keyboard | State |
|---|---|---|---|---|
| `Tooltip` | Radix tooltip on its child | (none of its own) | Opens on focus or hover; Escape closes | Describes its trigger, unless `repeatsName` |
| `IconButton` | `button` | `label` | Native | `disabledReason`: `aria-disabled`, still focusable, reason as the description. `busy`: `aria-busy` |
| `Menu` | trigger `button[aria-haspopup=menu]`; `menu` | The trigger's name | Radix: arrows, typeahead, Escape back to the trigger, ArrowRight/Left for submenus | `menuitem`, `menuitemradio[aria-checked]`, `aria-disabled`, `aria-current` |
| `Tabs` | `tablist`, `tab`, `tabpanel` | `label`; each panel named by its tab | Arrows (automatic activation) | `aria-selected`; inactive panels `hidden` |
| `DataTable` | `table` with `caption`; `th[scope=col]` | Caption | — | `aria-busy` while refreshing |
| `TextField`, `TextArea`, `Select` | Native `input`, `textarea`, `select`, with `label` | `label` | Native | `aria-invalid`; `aria-describedby` lists description, error, then the caller's ids |
| `Checkbox`, `Switch` | `input[type=checkbox]`; the switch adds `role=switch` | `label` | Space toggles. Enter does nothing on a checkbox and toggles a switch. | Native `checked`; `busy`: `aria-disabled` |
| `RadioGroup` | `fieldset[role=radiogroup]` with `legend`; native radios | `label` | Native (arrows move and select) | Native `checked` |
| `Fieldset` | `fieldset` with `legend` | `legend` | — | `disabled` disables every control inside |
| `Combobox` | `button[role=combobox]`; a `listbox` in a popover | `label`; the search box is named by `searchLabel` | Type to filter, arrows, Enter picks, Escape back to the trigger | The chosen option is checked |
| `Form`, `FormActions` | `form`; submit button, Cancel button | — | Enter in a text field submits | Submit gets `aria-busy` |

---

# S6a-1 — Controls (Tasks 1–11)

### Task 1: `Tooltip`, and disabled reasons on `IconButton` [tier: integration]

**Files:**
- Create: `packages/ui/src/components/Tooltip.tsx`, `packages/ui/src/components/Tooltip.stories.tsx`, `packages/ui/src/__tests__/tooltip.test.tsx`, `packages/ui/src/internal/tooltip.ts` (`TOOLTIP_CLASS` moves here from IconButton)
- Modify: `packages/ui/src/components/IconButton.tsx`, `IconButton.stories.tsx`, `packages/ui/src/internal/ButtonBase.tsx`, `packages/ui/src/__tests__/button.test.tsx`, `ssr.test.tsx`, `props.test-d.ts`, `packages/ui/src/index.ts`

**Interfaces:**
- Produces:
```ts
export interface TooltipProps {
  label: string;
  side?: 'top' | 'right' | 'bottom' | 'left';      // default 'top'
  /** The trigger's accessible name already says `label`, so don't add it as a description (SAID ONCE). */
  repeatsName?: boolean;
  children: ReactElement;                          // one focusable element
}
export function Tooltip(props: TooltipProps): JSX.Element;

export interface IconButtonProps {
  label: string;
  icon: LucideIcon;
  intent?: 'primary' | 'secondary' | 'quiet';      // 'primary' is new (TaskReplyBox's Send)
  size?: ButtonSize;
  busy?: boolean;
  disabled?: boolean;
  /** Why it's disabled. Read only while `disabled`. */
  disabledReason?: string | undefined;
  type?: 'button' | 'submit';                      // default 'button'
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left';
  'aria-describedby'?: string | undefined;
  'aria-expanded'?: boolean | undefined;
  'aria-controls'?: string | undefined;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  ref?: Ref<HTMLButtonElement>;
}
```

**`Tooltip` behaviour:**
- It has its own `Tooltip.Provider` (`delayDuration` 300), Root and `Trigger asChild`. Content goes in a Portal with `TOOLTIP_CLASS` and `sideOffset` 4.
- It forwards every other runtime prop, and `ref`, to the Trigger. That lets a Radix trigger (`asChild`) wrap a `Tooltip`; `Menu`'s trigger can be one.
- With `repeatsName`, it passes `aria-describedby={undefined}` to the Trigger (Tip's way).
- Dev guard: the trigger must be focusable. That means a `button`, an `a[href]`, a form control, or anything with `tabIndex >= 0`.

**`IconButton` behaviour with `disabled` plus a `disabledReason`:**
- No native `disabled`. It gets `aria-disabled="true"` and stays focusable.
- Clicks and submits are swallowed, on ButtonBase's existing busy path.
- The tooltip shows `label`, then the reason on a second, muted line.
- A visually hidden element holds the reason. It goes into `aria-describedby`, after the caller's ids.

**`IconButton` behaviour otherwise:**
- `disabled` without a reason stays native `disabled`, with no tooltip, as today.
- The trigger never points `aria-describedby` at the tooltip, so the label is said once.
- The same `<button>` node survives enabled ↔ disabled ↔ busy.

- [ ] **Step 1: Write the failing tests** in `tooltip.test.tsx` and `button.test.tsx`:
  - `Tooltip shows its label on focus and on hover`:
    - Focus the trigger: `findByRole('tooltip')` has the label's text.
    - `fireEvent.pointerMove(trigger, { pointerType: 'mouse' })` has the same result.
  - `Tooltip describes its trigger; repeatsName doesn't`:
    - While open, `expect(trigger).toHaveAccessibleDescription('Needs an owner')`.
    - With `repeatsName`, `toHaveAccessibleDescription('')`.
  - `Tooltip passes a wrapping trigger's props and ref through`:
    - Render `cloneElement(<Tooltip label="x"><button>Go</button></Tooltip>, { 'aria-haspopup': 'menu', onPointerDown: spy, ref })`.
    - The button has `aria-haspopup="menu"`, the spy fires on pointerdown, and `ref.current` is the button.
  - `Tooltip warns once when its child can't take focus`: with a bare `<span>` child, `console.error` is called once, across a rerender.
  - *(Review Focus 5)* `an IconButton that becomes disabled with a reason keeps focus and says each thing once`. Render it enabled and focus it. Rerender with `disabled disabledReason="Only the task's owner can change it."`. Then:
    - the same node is still `document.activeElement`;
    - it has `aria-disabled="true"` and `not.toBeDisabled()`;
    - a click doesn't call `onClick`;
    - `toHaveAccessibleName('More actions')`;
    - `toHaveAccessibleDescription("Only the task's owner can change it.")`;
    - the open tooltip's text contains both the label and the reason.
  - `a caller's aria-describedby comes first`: the description reads `"<caller's text> <reason>"`.
  - `disabled without a reason is natively disabled`: `toBeDisabled()`.
  - `type="submit" submits its form, and busy doesn't`: the form's `onSubmit` spy is called once, then not again once `busy`.
  - `aria-expanded and aria-controls reach the button`.
- [ ] **Step 2: Run them and watch them fail.** `pnpm --filter @project-ax/ui test -- tooltip button` FAILs.
- [ ] **Step 3: Implement** `Tooltip`, and the `IconButton` and `ButtonBase` changes, as specified.
  - Put the second tooltip line's classes in the shared class map.
  - Move `TOOLTIP_CLASS` to `internal/tooltip.ts`, and update the IconButton stories' import.
  - Run `pnpm --filter @project-ax/ui gen`.
- [ ] **Step 4: SSR and types:**
  - `ssr.test.tsx`: `Tooltip`, an `IconButton` with a `disabledReason`, and a primary `IconButton` render with no `style=`.
  - `props.test-d.ts`: `@ts-expect-error` on `<Tooltip>` with no `label`, on `<Tooltip className="x">`, and on `<IconButton intent="danger">`.
- [ ] **Step 5: Stories:**
  - `Tooltip`: default, and `repeatsName`.
  - `IconButton`: primary, and disabled with a reason (tooltip open).
- [ ] **Step 6: Verify.** `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck` PASSes.
- [ ] **Step 7: Commit:** `feat(ui): Tooltip, and IconButton disabled reasons that keep focus`.

### Task 2: `Menu` [tier: sensitive]

**`security-checklist`:** supply chain (a new dependency), and untrusted labels (chat titles, agent names).

**Files:**
- Create: `packages/ui/src/components/Menu.tsx`, `Menu.stories.tsx`, `packages/ui/src/__tests__/menu.test.tsx`
- Modify: `packages/ui/package.json` (`"@radix-ui/react-dropdown-menu": "2.1.16"`), `pnpm-lock.yaml`, `packages/ui/src/tailwind/preset.ts` (and `ui.css` via `gen`), `ssr.test.tsx`, `props.test-d.ts`, `index.ts`

**Interfaces:**
- Consumes: `Tooltip`, `IconButton` (Task 1), `ConfirmAction` (tests).
- Produces:
```ts
export interface MenuProps {
  /** A package Button or IconButton, or a component that forwards its props and ref to one <button>.
      Its accessible name names the menu. */
  trigger: ReactElement;
  align?: 'start' | 'end';             // default 'end'
  width?: 'content' | 'trigger';       // 'trigger': at least as wide as the trigger
  /** Non-interactive content above the items (UserMenu: name, email, usage line, version). */
  header?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;                 // MenuGroup | MenuItem | MenuRadioGroup | MenuSub
}
type MenuItemLead = { icon?: LucideIcon; leading?: never } | { leading?: ReactNode; icon?: never };
export type MenuItemProps = MenuItemLead & {
  children: string;
  /** Runs once the menu has closed and focus is back on the trigger. */
  onSelect: () => void;
  description?: string;                // a second line
  tone?: 'danger';
  current?: boolean;                   // a check mark, plus aria-current="true"
  disabled?: boolean;
};
export interface MenuGroupProps { label?: string; children: ReactNode }
export interface MenuRadioGroupProps<V extends string> {
  label?: string;
  value: V;
  onValueChange: (value: V) => void;
  options: readonly { value: V; label: string }[];
  /** Keep the menu open after a pick, so the next arrow press can try another (the theme picker). */
  keepOpen?: boolean;
}
export interface MenuSubProps { label: string; icon?: LucideIcon; children: ReactNode }
```

**Behaviour:**
- **Radix setup.** It is a Radix `DropdownMenu`, always `modal={false}`. The `trigger` sits in `Trigger asChild`. Content goes in a Portal with `sideOffset` 4. Opening stays Radix's: pointerdown, or Enter, Space or ArrowDown. Add no click handler.
- **When an item's action runs** (TaskPage's way):
  1. `onSelect` records the action.
  2. The content's `onCloseAutoFocus` prevents Radix's focus move and focuses the trigger itself.
  3. It then runs the action with `setTimeout(…, 0)`.

  So a dialog the action opens returns focus to the trigger when it closes.
- **Radio groups** pass only a rendered option's value to `onValueChange`. With `keepOpen`, each radio item's `onSelect` calls `event.preventDefault()`.
- **Groups and dividers.** Each group is a Radix `Group`. The package draws one divider between groups; callers never place separators. A group `label` names its group via `aria-labelledby`.
- **Size.** Content caps its height and scrolls. Add these preset tokens:
  - `extend.maxHeight.menu`: `min(50vh, var(--radix-dropdown-menu-content-available-height))`.
  - `extend.minWidth.trigger`: `var(--radix-dropdown-menu-trigger-width)`, used by `width="trigger"`.
- **`tone="danger"`** uses the danger text token.
- **Dev guard:** the trigger's DOM node is a `<button>`.

- [ ] **Step 1: Add the dependency.**
  - Edit `package.json`, then run `pnpm install`.
  - Confirm `git diff pnpm-lock.yaml` adds only `packages/ui` importer lines.
  - Walk the `security-checklist` supply-chain items, and keep the note for the PR body.
- [ ] **Step 2: Write the failing tests** in `menu.test.tsx`:
  - `opens on pointerdown and from the keyboard; Escape returns focus to the trigger`.
  - `an item's action runs after the menu closes, with focus on the trigger`:
    - Inside the action, `expect(document.activeElement).toBe(trigger)`.
    - `await waitFor(() => expect(action).toHaveBeenCalledTimes(1))`.
    - `queryByRole('menu')` is null.
  - *(Review Focus 3)* `a dialog opened from an item returns focus to the trigger`: the item opens a controlled `ConfirmAction`. Click Cancel, then `await waitFor(() => expect(trigger).toHaveFocus())`.
  - `items render icons, leading marks, descriptions and the danger tone; current sets aria-current="true"`.
  - *(Review Focus 4)* `labels are inert, isolated text`:
    - `children="<img src=x onerror=alert(1)>"`: `queryByRole('img')` is null, and the item's name is that literal string.
    - `"‮evil.exe"` is inside a `bdi`.
    - The label element of a 200-character word has `ax-break-words`.
  - `radio group: menuitemradio items with aria-checked; a pick closes the menu; with keepOpen it stays open and aria-checked moves`.
  - `a submenu opens with ArrowRight and closes with ArrowLeft`.
  - `two groups get exactly one divider between them, and a label names its group`.
  - `disabled items are aria-disabled and run nothing`.
  - `a controlled parent can refuse to open`: with `open={false}` and an `onOpenChange` spy, pointerdown calls the spy with `true`, and no `menu` appears.
  - `warns once when the trigger isn't a button`.
- [ ] **Step 3: Run them and watch them fail.** `pnpm --filter @project-ax/ui test -- menu` FAILs.
- [ ] **Step 4: Implement** `Menu.tsx` and the preset tokens, then run `pnpm --filter @project-ax/ui gen`.
- [ ] **Step 5: SSR, types and stories:**
  - SSR: a closed `Menu` renders only its trigger, with no `style=`.
  - Types: `@ts-expect-error` on a `MenuItem` with both `icon` and `leading`, on a `Menu` with `className`, and on a `MenuItem` whose children aren't a string.
  - Stories: closed; open with groups, a radio group, a submenu, a danger item, a current item and a long label.
- [ ] **Step 6: Verify.** `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck` PASSes.
- [ ] **Step 7: Commit:** `feat(ui): Menu (items run after close, one divider method)`.

### Task 3: `Tabs` [tier: sensitive]

**`security-checklist`:** supply chain (a new dependency).

**Files:**
- Create: `packages/ui/src/components/Tabs.tsx`, `Tabs.stories.tsx`, `packages/ui/src/__tests__/tabs.test.tsx`
- Modify: `packages/ui/package.json` (`"@radix-ui/react-tabs": "1.1.21"`), `pnpm-lock.yaml`, `ssr.test.tsx`, `props.test-d.ts`, `index.ts`

**Interfaces:**
- Produces:
```ts
export interface TabsProps<V extends string> {
  label: string;                       // names the tab list
  value: V;
  onChange: (value: V) => void;
  tabs: readonly { value: V; label: string; panel: ReactNode }[];
  /** One control beside the tab list (SkillsAppStore's agent picker). */
  action?: ReactNode;
}
```

**Behaviour:**
- **Radix parts.** Radix `Root`, `List` and `Trigger`, with automatic activation: mouseDown and arrow keys select.
- **Panels are the package's own** `div role="tabpanel"`. Radix `TabsContent` is not used, because it always writes `style`.
  - Every panel is always mounted; inactive panels are `hidden`.
  - Ids come from `useId`. Pass them to each Trigger as `id` and `aria-controls`; Radix spreads them over its own.
  - A panel has `aria-labelledby` set to its tab, and `tabIndex={0}`.
- **One selected style.**
- **`onChange`** gets only a rendered value.

- [ ] **Step 1: Add the dependency**, exactly as in Task 2 Step 1.
- [ ] **Step 2: Write the failing tests** in `tabs.test.tsx`:
  - `selects by mouseDown and by arrow keys`. After `fireEvent.mouseDown(tab)`, and after `keyDown ArrowRight`:
    - the tab has `aria-selected="true"`;
    - `onChange` was called with its value.
  - `panels stay mounted; inactive ones are hidden`:
    - `getAllByRole('tabpanel', { hidden: true })` has one entry per tab.
    - Only the active panel is visible.
    - An input typed into in panel A keeps its value after visiting B and coming back.
  - `tabs and panels point at each other`:
    - a tab's `aria-controls` equals its panel's `id`;
    - the panel's `aria-labelledby` equals the tab's `id`.
  - `the action sits outside the tab list`: `within(tablist).queryByRole('button', { name: 'Pick' })` is null, and the action renders.
- [ ] **Step 3: Run them and watch them fail.**
- [ ] **Step 4: Implement.**
- [ ] **Step 5: SSR, types and stories:**
  - SSR: a `Tabs` with a selected tab renders no `style=` and exactly one visible panel.
  - Types: `@ts-expect-error` on `<Tabs className>`.
  - Stories: three tabs; with an `action`.
- [ ] **Step 6: Verify.** Run package test and typecheck; both PASS.
- [ ] **Step 7: Commit:** `feat(ui): Tabs with always-mounted panels and no inline style`.

### Task 4: `DataTable` [tier: integration]

**Files:**
- Create: `packages/ui/src/components/DataTable.tsx`, `DataTable.stories.tsx`, `packages/ui/src/__tests__/data-table.test.tsx`
- Modify: `ssr.test.tsx`, `props.test-d.ts`, `index.ts`; screenshots under `packages/ui/stories-test/__screenshots__/`

**Interfaces:**
- Consumes: `AsyncState`, `EmptyState` (`EmptyStateProps`).
- Produces:
```ts
export interface DataTableColumn<R> {
  key: string;
  header: string;
  cell: (row: R) => ReactNode;
  align?: 'start' | 'end';
  hideHeader?: boolean;                // read by screen readers, not shown (an actions column)
  grow?: boolean;                      // takes the spare width and wraps; other columns size to content
}
export interface DataTableProps<R> {
  caption: string;
  hideCaption?: boolean;
  columns: readonly DataTableColumn<R>[];
  rows: readonly R[];
  rowKey: (row: R) => string;
  loading: boolean;
  loadingLabel: string;
  error: { message: string; onRetry?: () => void } | null;
  empty: EmptyStateProps;
}
```

**Behaviour (first match wins):**
1. `error` set: `AsyncState` error, a danger notice, with "Try again" when `onRetry` is given.
2. `loading` with no rows: `AsyncState` loading, with `skeleton="rows"` and the `loadingLabel`.
3. No rows: `EmptyState` with `empty`.
4. Otherwise, a `table` with a `caption` (visually hidden with `hideCaption`), one header row of `th scope="col"`, and body rows of `td`.

**More behaviour:**
- `loading` with rows keeps the rows and sets `aria-busy="true"` on the table, so there is no flash to the skeleton on refresh.
- The table sits in a container that scrolls sideways on its own (`ax-overflow-x-auto`), so the page never does.
- Cells align top. A `grow` column gets `ax-w-full ax-break-words`.

- [ ] **Step 1: Write the failing tests** in `data-table.test.tsx`:
  - `a captioned table`:
    - `getByRole('table', { name: caption })`;
    - the `columnheader` texts are in column order;
    - `getAllByRole('row')[0]` holds the columnheaders.
  - `hideCaption keeps the name; hideHeader keeps the header for screen readers`.
  - `loading without rows shows a status with the loading label; loading with rows keeps the rows with aria-busy`.
  - `error shows a danger notice whose Try again calls onRetry; empty shows the EmptyState`.
  - *(Review Focus 4)* `cell text stays text and a long word wraps in a grow column`:
    - a 200-character word has `ax-break-words` on its cell;
    - the wrapper has `ax-overflow-x-auto`.
- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: SSR, types and stories:**
  - SSR: no `style=`.
  - Types: `@ts-expect-error` on missing `empty` and on missing `error`.
  - Stories: ready, loading, refreshing, error, empty, and long text.
- [ ] **Step 5: Verify.** Run package test and typecheck; both PASS.
- [ ] **Step 6: Screenshots for Tasks 1–4.**
  - Run `pnpm --filter @project-ax/ui stories:update` (Docker).
  - Review the new and changed PNGs.
  - Confirm `pnpm --filter @project-ax/ui exec playwright test` passes against them.
- [ ] **Step 7: Commit:** `feat(ui): DataTable with the state contract, and S6a-1 story screenshots`.

### Task 5: Tooltips and icon actions in channel-web [tier: integration]

All paths are under `packages/channel-web/src/`.

**Files:**
- Delete:
  - `components/workspace/IconTooltip.tsx`.
  - `components/skills/ConnectorRefsCell.tsx` and `components/skills/__tests__/ConnectorRefsCell.test.tsx`. They have no caller; only the test imports the component.
- Modify, one group per reason:
  - `components/workspace/task-bits.tsx`: delete `Tip` and `IconAction`. `MetaChip` and `IconLink` wrap their triggers in `Tooltip repeatsName`.
  - `IconAction` → `IconButton`: `components/workspace/TaskPage.tsx`, `TaskReplyBox.tsx`, `TaskSteps.tsx`, `ArtifactViewer.tsx`, `TaskForm.tsx`, `TaskFinishDate.tsx`, `TasksPage.tsx`.
  - `IconTooltip` → package: `components/UserMenu.tsx`, `components/workspace/AgentSwitcher.tsx`, `ChatPanelToggles.tsx`, `WorkspaceSidebar.tsx`.
  - shadcn tooltip → package: `components/settings/SettingsLayout.tsx`, `SkillsAppStore.tsx`, `components/workspace/AgentConnectors.tsx`, `ConnectorDetails.tsx`.
- Tests:
  - `components/workspace/__tests__/task-bits.test.tsx`, `TaskPage.test.tsx`, `TaskReplyBox.test.tsx`, `AgentConnectors.test.tsx`, `AgentConnectors.setup.test.tsx`, `ConnectorDetails.test.tsx`;
  - `components/settings/__tests__/SkillsAppStore.test.tsx`;
  - any other test this breaks.

**Interfaces:**
- Consumes: `Tooltip`, `IconButton` (Task 1).

**Mapping:**

| Today | Becomes |
|---|---|
| `IconAction variant` `outline` (the default) | `intent="secondary"` |
| `IconAction variant` `ghost` | `intent="quiet"` |
| `IconAction variant` `send` | `intent="primary"` |
| `IconAction reason` | `disabledReason` |
| `IconAction busy={<Spinner/>}` | `busy` |
| `IconAction className` (sizing, margins) | dropped |
| TaskPage's four actions: `aria-describedby={describedBy(blocked)}` + `reason={why(blocked)}` | `disabledReason={why(blocked)}`; drop the `aria-describedby`. `IconButton` describes the reason itself, and the page note stays visible. |
| `IconTooltip` around a shadcn icon `Button` | `IconButton`; its `side` becomes `tooltipSide` |
| `IconTooltip` around a menu trigger or a `ToggleGroupItem` | `Tooltip`; `repeatsName` when the trigger's name already holds the words |
| SettingsLayout's "About {title}" popover trigger | `IconButton` inside `PopoverTrigger asChild` |
| AgentConnectors `HealthIcon` | `Tooltip repeatsName` around its button (the button has `aria-label={reason}`) |
| ConnectorDetails' ruled-out segments | `Tooltip`, describing; the reason isn't in the segment's name |
| TaskSteps' "added by" tooltip and TaskFinishDate's tooltip | `Tooltip`; whether to use `repeatsName` follows from whether the trigger's name holds the words (the existing tests say) |
| SkillsAppStore's disabled Install when there's no agent yet | Drop the span and the tooltip. While there's no agent, one info `Notice` above the Browse list says the same sentence ("Create an assistant on the Agents tab first, then install skills onto it."), and each Install is plain `disabled`. |

- [ ] **Step 1: Rebase check** (Global Constraints).
- [ ] **Step 2: Update the tests first:**
  - **task-bits:** the SAID ONCE tests cover `MetaChip`, `IconLink` and an `IconButton`.
  - **TaskPage:** a blocked "More actions" has `aria-disabled="true"`. Its description is the note, once. Its tooltip shows the label and the note.
  - **TaskReplyBox:** with nothing typed, Send has `aria-disabled="true"` and the description "Write a reply first.". While sending, it has `aria-busy="true"`.
  - **SkillsAppStore:** with no agent, the notice text shows and Install is disabled.
- [ ] **Step 3: Run the updated tests and watch them fail.** Use `pnpm --filter @ax/channel-web test -- task-bits TaskPage TaskReplyBox SkillsAppStore`, with `DOCKER_HOST` set.
- [ ] **Step 4: Migrate per the mapping.** Then `grep -rnE "IconAction|IconTooltip|components/ui/tooltip|<Tip\b" packages/channel-web/src --include='*.tsx'` should print only `components/ui/` hits.
- [ ] **Step 5: Verify.** Build the package, then run the full channel-web suite; it PASSes.
- [ ] **Step 6: Commit:** `refactor(channel-web): IconAction, IconTooltip and Tip become IconButton and Tooltip`.

### Task 6: Menus in the shell, chat and artifacts [tier: integration]

All paths are under `packages/channel-web/src/`.

**Files:**
- Modify: `components/UserMenu.tsx`, `components/workspace/AgentSwitcher.tsx`, `SidebarChats.tsx`, `HomeComposer.tsx`, `ArtifactOwnerMenu.tsx`, `visual/VisualFrame.tsx`, `AudienceDialog.tsx`
- Tests:
  - `__tests__/user-menu.test.tsx`, `theme-toggle.test.tsx`, `settings-return-focus.test.tsx`;
  - `components/__tests__/UserMenu.test.tsx`, `UserMenu.theme-keyboard.test.tsx`;
  - under `components/workspace/__tests__/`: `AgentSwitcher`, `SidebarChats`, `WaitingOnYouDiamond`, `WorkspaceSidebarState`, `ArtifactViewer`, `HomeComposer`, `AgentSharing`, `WorkspaceSettingsRoute`, and `visual/VisualFrame` (each `.test.tsx`);
  - and, where they fail, the users of `sidebar-helpers.ts`: golden-path, new-agent-return-focus, `WorkspaceShell*`, WorkspaceGrantPresence, WorkspaceCreateAgentRoute, responsive-shell.

**Interfaces:**
- Consumes: the Menu family (Task 2); `Tooltip` and `IconButton` (Task 1); `StatusMark` and `Avatar` (S4).

**Mapping:**
- **UserMenu:**
  - `Menu width="trigger" header={…}`. The header holds the identity block, `PersonalUsageLine` and the version line.
  - Settings and Sign out are `MenuItem`s.
  - Appearance is a `MenuSub` holding `MenuRadioGroup label="Theme" keepOpen`.
  - `SidebarSectionLabel` and the separator go.
  - The trigger stays UserMenu's own button; S5a owns that row.
- **AgentSwitcher:**
  - Each agent is a `MenuItem` with `leading={<StatusMark tone={…} label={stateWord(a.state)} />}`, a `description` holding the shared-by line, and `current={a.id === selected.id}`.
  - Its name becomes "<state> <agent name>". Update the tests to the new names.
  - "Agent settings" and "Delete agent…" (`tone="danger"`) go in their own group.
  - The collapsed-rail trigger is wrapped in `Tooltip label="Switch agent"`, and that `Tooltip` is `Menu`'s `trigger`.
- **SidebarChats:** the row menu becomes `Menu` with an `IconButton` trigger. The rename and delete actions keep their dialogs, which now return focus to the trigger.
- **HomeComposer:** both menus become `Menu`. Their `onClick` items become `onSelect`.
- **ArtifactOwnerMenu:**
  - The versions become `MenuRadioGroup label="Versions"`.
  - Rename…, Turn off link…, and Get a new link… are items; their dialogs keep their forms.
  - The delete item is `tone="danger"`.
- **VisualFrame:** keep Enter-to-open and the `aria-disabled` item (`VisualFrame.test` :398).
- **AudienceDialog:** its one-item menu.
- **Every hand-rolled `onCloseAutoFocus` + `setTimeout` deferral in these files goes;** `Menu` does it.

- [ ] **Step 1: Update the tests:**
  - Keep the `pointerDown` openers.
  - Replace `data-action`/`data-value` selectors with role queries (`menuitem`, `menuitemradio`).
  - After selecting an item, await its effect.
  - `UserMenu.theme-keyboard`'s "Enter selects, moves aria-checked, and keeps the menu open" must still pass unchanged in meaning.
  - Run them and watch them FAIL.
- [ ] **Step 2: Migrate.** `grep -n "components/ui/dropdown-menu" <these files>` should print nothing.
- [ ] **Step 3: Verify.** Run the full channel-web suite; it PASSes.
- [ ] **Step 4: Commit:** `refactor(channel-web): shell, chat and artifact menus use Menu`.

### Task 7: Menus on tasks, connectors, Slack, memory and skills [tier: integration]

All paths are under `packages/channel-web/src/`.

**Files:**
- Modify: `components/workspace/TaskPage.tsx` (2 menus), `TaskSteps.tsx`, `TasksPage.tsx`, `AgentConnectors.tsx`, `AgentSlackMenu.tsx`, `FactsMemory.tsx` (its row menu only), `components/settings/SkillsAppStore.tsx` (its row menu only)
- Tests:
  - under `components/workspace/__tests__/`: `TaskPage`, `TaskSteps`, `TasksPage`, `AgentConnectors`, `AgentConnectors.setup`, `AgentConnectors.addKey`, `ConnectorDetails` (its `openDetails` helper), `AgentSlack`, `AgentSlackBot`, `AgentSlackMenu`, `FactsMemory`, `memory-copy` and `WorkspaceShellRouting` (each `.test.tsx`);
  - `components/settings/__tests__/SkillsAppStore.test.tsx`.

**Interfaces:**
- Consumes: the Menu family; `IconButton` with `disabledReason`.

**Mapping:**
- **TaskPage "More actions":** `Menu trigger={<IconButton … disabledReason={why(…)} />}`. Edit task, Duplicate, and "Delete task…" (`tone="danger"`). The `chosen` ref and the `onCloseAutoFocus` code go.
- **TaskSteps:** a controlled `open`/`onOpenChange` that refuses to open while the trigger has a disabled reason. The delete item becomes `tone="danger"`; today it isn't red.
  - Rewrite `TaskSteps.test` :695-698 so it asserts two things: the trigger is `aria-disabled`, and `queryByRole('menu')` stays null after the four presses.
- **TasksPage filter:** `Menu trigger={<IconButton icon={Bot} label="Filter by agent" />}` with `MenuRadioGroup` ("All agents", then each agent).
- **AgentConnectors row menu:** Sign in, Add key, Edit and Remove. Each item is present only when its handler is (unchanged).
- **AgentSlackMenu and FactsMemory:** their hand-rolled deferral goes.
- **SkillsAppStore "Actions for {name}":** a `MenuGroup label`, "Edit skill", and delete with `tone="danger"`; today the delete isn't red.

- [ ] **Step 1: Update the tests** as in Task 6 Step 1, then run them and watch them FAIL.
- [ ] **Step 2: Migrate.**
- [ ] **Step 3: Confirm no imports remain.** `grep -rn "components/ui/dropdown-menu" packages/channel-web/src --include='*.tsx'` should print only `components/ui/` hits.
- [ ] **Step 4: Verify.** Run the full channel-web suite; it PASSes.
- [ ] **Step 5: Commit:** `refactor(channel-web): task, connector, Slack, memory and skill menus use Menu`.

### Task 8: Tabs and tables in channel-web [tier: integration]

All channel-web paths are under `packages/channel-web/src/`.

**Files:**
- Tabs: `components/settings/SkillsAppStore.tsx`, `components/admin/ModelsTab.tsx`, `components/routines/RoutinesTab.tsx`.
- Tables: `components/workspace/FactsMemory.tsx`, `components/admin/UsagePricesCard.tsx`, `SlackBotsCard.tsx`, `StorageTab.tsx`, `DefaultRoutinesSection.tsx`.
- Script: `scripts/check-agent-memory-layout.mjs`.
- Tests: the matching tests in `components/settings/__tests__/` (`SkillsAppStore`, `SkillsTab`) and `components/admin/__tests__/` (`ModelsTab`, `SlackBotsCard`, `StorageTab`, `UsageTab`, `DefaultRoutinesSection`); `components/workspace/__tests__/FactsMemory.test.tsx` and `AgentSettings.test.tsx`.

**Interfaces:**
- Consumes: `Tabs` (Task 3), `DataTable` (Task 4).

**Mapping:**
- **SkillsAppStore tabs:**
  - One `Tabs` per mode, labelled "Skills views" in agent settings and "Skill categories" in workspace settings.
  - Its `action` is the agent picker. That stays a shadcn `Select` until Task 18.
  - In agent mode, each panel renders its content only while it's the active tab, which keeps today's lazy mount. Workspace mode renders every panel, as today's `forceMount` does.
  - The `quiet` variant goes (one selected style).
- **ModelsTab and RoutinesTab:**
  - `Tabs` with today's labels and values.
  - The admin-only "Workspace defaults" tab stays as it is. Rule 9 is S5b's.
- **FactsMemory:** the desktop table becomes `DataTable`. The compact layout keeps its `List` of cards. The search box changes in Task 21.
- **SlackBotsCard and StorageTab:** `caption` is today's caption text; tests name these tables by it.
- **UsagePricesCard:** all six columns stay. Remove keeps working without a confirm; a rule-5 follow-up covers that.
- **DefaultRoutinesSection:** its `AsyncState` wrapper becomes `DataTable`'s `loading`, `error` and `empty`.
- **`check-agent-memory-layout.mjs` :46:** `.locator('div')` inside the statement cell becomes the cell's first child, `.locator(':scope > *').first()`. Leave the tab part, which already fails on main; note it in the PR.

- [ ] **Step 1: Update the tests:**
  - Tabs still switch with `fireEvent.mouseDown`.
  - Name tables by their caption.
  - Replace `closest('tr, li')` and similar with role queries where the table markup changed.
  - Run them and watch them FAIL.
- [ ] **Step 2: Migrate the tabs and tables, and edit the script.**
- [ ] **Step 3: Confirm no imports remain.** `grep -rnE "components/ui/(tabs|table)'" packages/channel-web/src --include='*.tsx'` should print only `components/ui/` hits.
- [ ] **Step 4: Verify.** Run the full channel-web suite; it PASSes.
- [ ] **Step 5: Run the memory layout script** against the walk environment (Task 10's harness).
  - It should pass up to the step that already fails on main.
  - Record where it stops.
- [ ] **Step 6: Commit:** `refactor(channel-web): tabs and tables use Tabs and DataTable`.

### Task 9: S6a-1 lint lock and cleanup [tier: sensitive]

This task writes one-way ratchet state, so a wrong freeze can't be undone.

**Files:**
- Modify: `eslint.config.mjs` (the channel-web block's lists and its comment), `scripts/__tests__/ui-lint-wiring.test.js`, `eslint-suppressions.json` (regenerated), `packages/channel-web/package.json`, `pnpm-lock.yaml`
- Delete: `packages/channel-web/src/components/ui/dropdown-menu.tsx`, `tabs.tsx`, `table.tsx`, `tooltip.tsx`

- [ ] **Step 1: Rebase check** (Global Constraints).
- [ ] **Step 2: Write the failing wiring tests** in `ui-lint-wiring.test.js`. A new channel-web file:
  - that imports `@/components/ui/dropdown-menu`, `tooltip`, `tabs` or `table` errors with `ax-ui/no-internal-imports`;
  - that renders `<table>`, `<tr>` or `<td>` errors with `ax-ui/no-raw-elements`.

  Run `pnpm test:scripts` and watch them FAIL.
- [ ] **Step 3: Widen the lists in `eslint.config.mjs`'s channel-web block.**
  - `uiModules`: `['alert','skeleton','empty','badge','card','dropdown-menu','tooltip','tabs','table']`.
  - `elements`: append `'table','thead','tbody','tr','td','th'`.
  - Refresh the block comment to name S6a-1.
- [ ] **Step 4: Delete the four modules.** First, `grep -rnE "components/ui/(dropdown-menu|tabs|table|tooltip)['/]" packages/channel-web/src` must print nothing outside those four files.
- [ ] **Step 5: Drop the channel-web dependencies** `@radix-ui/react-dropdown-menu`, `@radix-ui/react-tabs` and `@radix-ui/react-tooltip`.
  - First, `grep -rn "<name>" packages/channel-web --include='*.ts' --include='*.tsx' --exclude-dir=node_modules` must print nothing for each name. That includes the vite config and `test-setup.ts`.
  - Run `pnpm install`.
  - `git diff pnpm-lock.yaml` should only remove channel-web importer lines. `packages/ui` still uses all three.
- [ ] **Step 6: Regenerate the suppressions.**
  - Run `pnpm lint:ui:suppress`, then, separately, `pnpm lint:ui:prune`.
  - `git diff eslint-suppressions.json` must add no `ax-ui/no-internal-imports` or `ax-ui/no-raw-elements` entry. Totals only fall.
- [ ] **Step 7: Check the ratchet.** `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs` exits 0.
- [ ] **Step 8: Verify.** `pnpm lint && pnpm test:scripts`, then the channel-web suite, all PASS.
- [ ] **Step 9: Commit:** `chore(lint): ban shadcn menus, tooltips, tabs and tables and raw table parts in channel-web`.

### Task 10: S6a-1 before/after walk [tier: integration]

**Files:**
- Output: `~/ax-ui-eval/s6a-before-after/controls/REPORT.md` and its screenshots. These are local only and **never committed**: the repo is public and the screenshots hold dev data.

**Harness:**
1. Port-forward the backend: `kubectl --context kind-ax-next-dev port-forward svc/ax-next-host 19090:9090`.
2. Set up a "before" worktree at this branch's merge base: `git worktree add --detach ~/dev/ai/ax-next-ui-s6a-before $(git merge-base HEAD origin/main)`.
3. In each worktree, run `pnpm --filter @ax/channel-web build` and then `AX_BACKEND_URL=http://localhost:19090 pnpm --filter @ax/channel-web exec vite preview`. Use different ports for the two worktrees.
4. Capture light and dark, at 1440 and at 390.

**Read the user directive first.** Each check gets one verdict:
- **same;**
- **look-only:** at most Minor, never a blocker;
- **lost:** a finding. Fix it before the PR.

**Checklist:**
- **Every menu:**
  - It opens by click and by keyboard.
  - Arrow keys and typeahead work.
  - Escape returns focus to the trigger.
  - An item that opens a dialog returns focus to the trigger once the dialog closes. Try Delete task…, Rename…, and a chat's delete.
  - Theme previews with the arrow keys while the menu stays open.
  - A long agent list scrolls inside the menu.
  - Danger items are red.
- **Tooltips:**
  - Icon buttons show their label on hover and on focus.
  - A TaskPage action you lack permission for stays focusable, and its tooltip shows the note.
  - Sidebar rail tooltips sit to the right.
- **Tabs:**
  - Mouse and arrow keys both work.
  - Typed state in a hidden panel survives switching away and back.
  - Agent-mode Skills still loads Browse lazily (watch the network).
- **The 5 tables at 1440 and 390:**
  - No sideways page scroll.
  - Captions read correctly.
  - The loading, error and empty states show.
  - Refreshing keeps the rows.
- **Axe:** the accessibility snapshot of a blocked TaskPage action shows its description exactly once.

- [ ] **Step 1: Run the walk; write the report** with a table per surface: behaviour, verdict, notes.
- [ ] **Step 2: Fix any "lost" finding** in a separate commit that adds a test, and re-walk that surface.
- [ ] **Step 3: Remove the "before" worktree:** `git worktree remove ~/dev/ai/ax-next-ui-s6a-before`.

### Task 11: S6a-1 docs, gate and PR [tier: mechanical]

**Files:** all modify.
- `DESIGN.md:119`: tables use the package `DataTable`.
- `CLAUDE.md:154`: rewrite the example list. Card, Alert, menus, tooltips, tabs and tables already come from the package and lint rejects the shadcn ones.
  - New text: "New components compose `@project-ax/ui` components (exports in `packages/ui/src/index.ts`) and, only where the package has no replacement yet, the shadcn primitives in `packages/channel-web` (`Button`, `Dialog`, `Popover`, …), with the project's semantic color tokens".
  - Keep the rest of the paragraph.
- `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`:
  - **:17-25, the rules bullet:**
    - "extends `no-classname` to the components it replaces" becomes "bans the shadcn modules it replaces through `uiModules` (a banned module's components can't carry a `className`, so `no-classname` needs no `components` list until S8's partly replaced `Button`)".
    - The status sentence gains S6a-1's lists.
  - **:48, the S6a row:**
    - Mark "S6a-1 built".
    - Amend the done-when. It now reads: "…outside `components/ui/`, except the two composers S7 replaces (`ChatComposer`, TaskReplyBox's compact reply) and three file inputs, frozen in `eslint-suppressions.json`; every field has a label (required by type, raw fields banned by lint, tested)".
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md:213` (the `DataTable` row): replace "FireRowsTable" with the real callers. FireRowsTable is a `List` since S4. The callers are FactsMemory, UsagePrices, SlackBots, Storage and DefaultRoutines.
- `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`:
  - Tick the IconAction disabled-reason item.
  - Tick the S2c note that composites need package Tooltip and Menu first.
  - If #1291 merged, mark its "`no-classname`'s missing `components` option" line as not needed, with the reason above.
  - Add an "S6a follow-ups" section listing:
    - the per-tool verdict toggles;
    - `Segmented` (S5b);
    - `ChatPanelToggles`;
    - `ActiveHoursDaySelector`;
    - UsagePrices Remove with no confirm (rule 5);
    - RoutinesTab's bare admin tab (rule 9, S5b);
    - the stale steps in the layout scripts (S5a's follow-up).

- [ ] **Step 1: Make the edits above.**
- [ ] **Step 2: Run the pre-PR gate** (Global Constraints). Everything PASSes.
- [ ] **Step 3: Open the PR.**
  - Title: `[TASK-n] (ds) S6a-1: Menu, Tooltip, Tabs, DataTable`, using the card's id.
  - The body has:
    - the user directive;
    - the component list;
    - the lint table;
    - the `security-checklist` note for the two dependencies, plus Menu's untrusted-label handling;
    - "Boundary review: none — no hook changes";
    - the walk summary, with the report's local path and counts of same / look-only / lost;
    - the follow-ups.

---

# S6a-2 — Fields (Tasks 12–24)

**Before starting:**
1. S6a-1 is merged.
2. Run `git fetch origin main`.
3. Create the worktree: `git worktree add -b design/project-ax-ui-s6a-2 ~/dev/ai/ax-next-ui-s6a-2 origin/main`.
4. Copy `.ax-ds-task` into it.
5. Run `pnpm install`.
6. If S2b is in flight, check its PR. Whichever of the two lands second rebases: keep S6a-2's field code, and re-apply S2b's `Text`/`Stack` where its lines survive.

### Task 12: Field frame, `TextField`, `TextArea` [tier: integration]

**Files:**
- Create: `packages/ui/src/internal/FieldFrame.tsx`, `packages/ui/src/components/TextField.tsx`, `TextArea.tsx`, their stories, and `packages/ui/src/__tests__/fields.test.tsx`
- Modify: `ssr.test.tsx`, `props.test-d.ts`, `index.ts`

**Interfaces:**
- Consumes: `IconButton` (for `action`), `Text`.
- Produces:
```ts
// shared by every field
export interface FieldBaseProps {
  label: string;
  hideLabel?: boolean;
  description?: string;
  error?: string | undefined;
  id?: string;                          // default useId()
  'aria-describedby'?: string | undefined;
}
export interface TextFieldProps extends FieldBaseProps {
  value?: string;
  defaultValue?: string;
  onChange?: (value: string, event: ChangeEvent<HTMLInputElement>) => void;
  type?: 'text' | 'email' | 'url' | 'password' | 'search' | 'number' | 'tel' | 'date';
  code?: boolean;                       // monospace; spellcheck, autocapitalize and autocorrect off
  icon?: LucideIcon;                    // a decorative glyph before the text
  action?: { label: string; icon: LucideIcon; onClick?: () => void; type?: 'button' | 'submit' };
  name?: string; placeholder?: string; autoComplete?: string;
  inputMode?: 'text' | 'numeric' | 'decimal' | 'email' | 'url' | 'search' | 'tel';
  min?: number | string; max?: number | string; step?: number | string;
  minLength?: number; maxLength?: number; pattern?: string;
  required?: boolean; disabled?: boolean; readOnly?: boolean; autoFocus?: boolean; spellCheck?: boolean;
  onBlur?: FocusEventHandler<HTMLInputElement>; onFocus?: FocusEventHandler<HTMLInputElement>;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  ref?: Ref<HTMLInputElement>;
}
export interface TextAreaProps extends FieldBaseProps {
  value?: string; defaultValue?: string;
  onChange?: (value: string, event: ChangeEvent<HTMLTextAreaElement>) => void;
  rows?: number;                        // default 3
  code?: boolean;
  name?: string; placeholder?: string; maxLength?: number;
  required?: boolean; disabled?: boolean; readOnly?: boolean; autoFocus?: boolean; spellCheck?: boolean;
  onBlur?: FocusEventHandler<HTMLTextAreaElement>; onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>;
  ref?: Ref<HTMLTextAreaElement>;
}
// internal, also used by Tasks 13, 14 and 16. `id` (or useId()) becomes the control's id.
export function FieldFrame(props: FieldBaseProps & { children: (a11y: {
  id: string; 'aria-invalid': true | undefined; 'aria-describedby': string | undefined }) => ReactNode }): JSX.Element;
```

**`FieldFrame` behaviour:**
- **Layout.** `<label htmlFor>` (`ax-sr-only` with `hideLabel`), then the control, then the description (`Text role="caption"`, with an id), then the error (`role="alert"`, with an id).
- **`aria-describedby`** lists the description, then the error, then the caller's ids.
- **`aria-invalid`** is set while there's an `error`.
- **Dev guard:** a blank `label` (empty after `trim()`) warns once.

**`TextField` behaviour:**
- **Secrets.** With `type="password"` and `autoComplete="off"`, add `data-1p-ignore`, `data-lpignore="true"`, `data-bwignore` and `spellCheck={false}`. A secret (an API key or token) should be ignored by password managers; SlackConfigToken's comment says `autoComplete="off"` alone doesn't stop them.
- **`action`** renders a small `IconButton` inside the field's end, after the input in tab order.
- **`icon`** renders `aria-hidden`.

- [ ] **Step 1: Write the failing tests** in `fields.test.tsx`:
  - `every field is found by its label, with or without hideLabel`: `getByLabelText(label)` is the `input`, or the `textarea`.
  - `an error sets aria-invalid, lists description then error then the caller's ids in aria-describedby, and is role=alert`.
  - `a blank label warns once`.
  - `onChange gets the value; an uncontrolled field keeps defaultValue, and its ref reads it`.
  - `a password field with autocomplete off is left alone by password managers`. It has these attributes:
    - `data-1p-ignore`;
    - `data-lpignore="true"`;
    - `data-bwignore`;
    - `spellcheck="false"`.
  - `code fields skip spellcheck, autocapitalize and autocorrect`.
  - `icon is decorative; action is a named button after the input`.
  - `Enter in a TextField submits its form`.
  - TextArea: `rows` defaults to 3, with the same label and error contract.
- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Implement.** Run `gen` after adding classes.
- [ ] **Step 4: SSR, types and stories:**
  - SSR: every state renders with no `style=`.
  - Types: `@ts-expect-error` on a missing `label`, on `className`, and on `type="color"`.
  - Stories: default, hidden label, description, error, disabled, code, with icon and action, and long label.
- [ ] **Step 5: Verify.** Run package test and typecheck; both PASS.
- [ ] **Step 6: Commit:** `feat(ui): TextField and TextArea with a built-in label, description and error`.

### Task 13: `Select` [tier: integration]

**Files:**
- Create: `packages/ui/src/components/Select.tsx`, `Select.stories.tsx`, `packages/ui/src/__tests__/select.test.tsx`
- Modify: `ssr.test.tsx`, `props.test-d.ts`, `index.ts`

**Interfaces:**
- Consumes: `FieldFrame`.
- Produces:
```ts
export interface SelectOption { value: string; label: string; disabled?: boolean }
export interface SelectProps extends FieldBaseProps {
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  placeholder?: string;                 // the text of the empty choice while value is ''
  name?: string; required?: boolean; disabled?: boolean; autoFocus?: boolean;
  ref?: Ref<HTMLSelectElement>;
}
```

**Behaviour:**
- It is a native `<select>`, so it works with forms and on phones.
- **The #401 guard.** Whenever `value` matches no option, Select renders one disabled option first, carrying that value. Its text is `placeholder` when `value` is `''`, and otherwise the value itself. React therefore never shows an option the state doesn't hold.

- [ ] **Step 1: Write the failing tests:**
  - *(Review Focus 1)* `a value that matches no option shows itself, never the first option`:
    - `value="anthropic/old-model"` gives `toHaveDisplayValue('anthropic/old-model')`.
    - `value=""` with a `placeholder` shows the placeholder.
    - The real options are unchanged: check `within(select)`.
  - `onChange gets the picked value`, via `fireEvent.change`.
  - `the label, description and error contract holds` (reuse the helper from `fields.test.tsx`).
  - `disabled options can't be picked`.
- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: SSR, types and stories:**
  - SSR: no `style=`.
  - Types: `@ts-expect-error` on a missing `label`.
  - Stories: default, placeholder, value not in the options, error, and disabled.
- [ ] **Step 5: Verify, then commit:** `feat(ui): native Select that never shows a choice the state doesn't hold`.

### Task 14: `Checkbox`, `Switch`, `RadioGroup`, `Fieldset` [tier: sensitive]

**`security-checklist`:** untrusted labels. AppsApprovePage's consent radios show agent display names.

**Files:**
- Create: `packages/ui/src/components/Checkbox.tsx`, `Switch.tsx`, `RadioGroup.tsx`, `Fieldset.tsx`, `packages/ui/src/internal/checkable.ts`, their stories, and `packages/ui/src/__tests__/checkables.test.tsx`
- Modify: `ssr.test.tsx`, `props.test-d.ts`, `index.ts`, and `packages/ui/src/tailwind/preset.ts` if the switch needs sizes (component sizes go in `extend`, as the control and sidebar sizes do)

**Interfaces:**
- Consumes: `FieldFrame`.
- Produces:
```ts
export interface CheckboxProps extends FieldBaseProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** A change is on its way: stays focusable, aria-disabled, ignores input. */
  busy?: boolean;
  name?: string;
  ref?: Ref<HTMLInputElement>;
}
export type SwitchProps = CheckboxProps;
export interface RadioOption<V extends string> {
  value: V; label: string; description?: string; icon?: LucideIcon; disabled?: boolean;
}
export interface RadioGroupProps<V extends string> extends Omit<FieldBaseProps, 'id'> {
  value: V | null;
  onChange: (value: V) => void;
  options: readonly RadioOption<V>[];
  appearance?: 'list' | 'segmented';    // default 'list'
  disabled?: boolean; required?: boolean; name?: string;
  /** Lands on the checked radio, or the first one when nothing is checked (focus-the-first-invalid). */
  ref?: Ref<HTMLInputElement>;
}
export interface FieldsetProps {
  legend: string; hideLegend?: boolean; description?: string; error?: string | undefined;
  disabled?: boolean;
  children: ReactNode;
}
```

**`Checkbox` and `Switch` behaviour:**
- Each is a native `input type="checkbox"`; `Switch` adds `role="switch"` and is drawn with `appearance-none` and the preset's `before:` content.
- **Enter (parity with Radix):** on a `Checkbox`, `preventDefault`. On a `Switch`, `preventDefault`, then toggle.
- **`busy`:** `aria-disabled="true"`, and the change is ignored; React restores the controlled `checked`.
- **Colours:** the checkbox's `accent-color` comes from the action token. `theme.css`'s `color-scheme` handles dark mode.

**`RadioGroup` behaviour:**
- It is a `fieldset role="radiogroup"` with `aria-labelledby` pointing at its `legend`, holding native radios that share a `name` (default `useId`).
- On a radio, Enter calls `preventDefault` (parity with Radix).
- **`list`** stacks each radio with its label and description.
- **`segmented`** is one wrapping row of options. Each is a visually hidden radio plus a visible label and an optional icon. The checked one gets the `accent-soft` fill.
- Option labels and descriptions are text in `<bdi>`.

**`Fieldset` behaviour:** a `fieldset` with a `legend`, a description and an error. `disabled` disables everything inside it.

- [ ] **Step 1: Write the failing tests** in `checkables.test.tsx`:
  - *(Review Focus 2)* `Enter inside a form: a checkbox or radio does nothing, a switch toggles, and nothing submits`. Press `keyDown Enter` on each:
    - the form's `onSubmit` spy is not called;
    - the switch's `onChange` is called with `true`;
    - the checkbox's and the radio's `onChange` are not called.
  - `checkbox and switch are found by label; role=switch; toBeChecked`.
  - `busy keeps focus, sets aria-disabled and ignores a click`.
  - `a radio group is a named radiogroup with native radios`:
    - `getByRole('radiogroup', { name: label })`;
    - a click calls `onChange` with that option's `value`;
    - the `ref` lands on the checked radio, or on the first when none is checked.
  - `segmented renders the same radios; icons are decorative`.
  - *(Review Focus 4)* `option labels are inert, isolated text, and descriptions describe their radio`:
    - an `<img src=x>` label renders no `img`;
    - a right-to-left override sits in a `bdi`;
    - a radio's accessible description is its option's description.
  - `Fieldset names its group by its legend, disabled disables every control inside, and its error describes the group`.
- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Implement.** Run `gen`.
- [ ] **Step 4: SSR, types and stories:**
  - SSR: a checked checkbox, a checked switch and a radio group with a value render no `style=`. The `<input` count equals the number of controls, so there are no hidden bubble inputs.
  - Types: `@ts-expect-error` on a `RadioGroup` with no `label`, and on `appearance="pills"`.
  - Stories for every state, in both appearances.
- [ ] **Step 5: Verify, then commit:** `feat(ui): native Checkbox, Switch, RadioGroup and Fieldset`.

### Task 15: `Form`, `FormActions` [tier: integration]

**Files:**
- Create: `packages/ui/src/components/Form.tsx`, `FormActions.tsx`, their stories, and `packages/ui/src/__tests__/form.test.tsx`
- Modify: `ssr.test.tsx`, `props.test-d.ts`, `index.ts`

**Interfaces:**
- Consumes: `Button`, `Stack`, `Inline`.
- Produces:
```ts
export interface FormProps {
  /** Called after the browser's default (navigation) has been prevented. */
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  id?: string;                          // for a submit button outside the form (`form=`)
  noValidate?: boolean;                 // default false: native required/type checks run
  hidden?: boolean;
  ref?: Ref<HTMLFormElement>;
  children: ReactNode;
}
export interface FormActionsProps {
  submitLabel: string;
  busy?: boolean;
  disabled?: boolean;
  onCancel?: () => void;                // adds a quiet "Cancel" before the submit button
  form?: string;                        // the form's id, when the actions sit outside it (a dialog footer)
}
```

**Behaviour:**
- `Form` renders a `form`, with its children in a `Stack`.
- `FormActions` renders an `Inline` aligned to the end: Cancel (`quiet`, `type="button"`), then submit (`primary`, `type="submit"`, `busy`). That is rule 6's dialog half.

- [ ] **Step 1: Write the failing tests:**
  - `Form prevents navigation and calls onSubmit once per submit`: after `fireEvent.submit`, the event is `defaultPrevented`, and the spy is called once.
  - `Form keeps native validation unless noValidate`:
    - `form.noValidate === false` by default.
    - With an empty `required` TextField, `form.checkValidity() === false`.
  - `FormActions orders Cancel then submit; busy keeps the label and blocks a second submit; form= submits a form it sits outside`.
  - `hidden hides the form`.
- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: SSR, types and stories:**
  - SSR: no `style=`.
  - Types: `@ts-expect-error` on `FormActions` with no `submitLabel`.
  - Stories: Form with fields and actions; busy.
- [ ] **Step 5: Verify, then commit:** `feat(ui): Form and FormActions (Cancel, then Save, right-aligned)`.

### Task 16: `Combobox` [tier: sensitive]

**`security-checklist`:** supply chain (two dependencies), and untrusted labels (people's names, connector and model names). Also async races in remote search.

**Files:**
- Create: `packages/ui/src/components/Combobox.tsx`, `Combobox.stories.tsx`, `packages/ui/src/__tests__/combobox.test.tsx`
- Modify: `packages/ui/package.json` (`"@radix-ui/react-popover": "1.1.15"`, `"cmdk": "1.1.1"`), `pnpm-lock.yaml`, `ssr.test.tsx`, `props.test-d.ts`, `index.ts`, and screenshots

**Interfaces:**
- Consumes: `FieldFrame`.
- Produces:
```ts
export interface ComboboxOption { value: string; label: string; description?: string }
export interface ComboboxGroup { label: string; options: readonly ComboboxOption[] }
export interface ComboboxProps extends FieldBaseProps {
  value: string | null;                 // null: nothing chosen; an action picker keeps it null
  onChange: (value: string) => void;    // the popover closes and focus returns to the trigger
  placeholder: string;                  // trigger text while value is null ("— Select a model —", "Add connector")
  searchLabel: string;                  // the search box's placeholder and accessible name
  emptyText: string;                    // "No model matches."
  options: readonly ComboboxOption[] | readonly ComboboxGroup[];
  /** Offer the typed text as a choice when nothing matches it exactly; returns that choice's label. */
  custom?: (query: string) => string;   // SkillForm: q => `Add “${q}”`
  /** Remote search: the caller filters (cmdk filtering off) and owns debounce and stale responses. */
  onQueryChange?: (query: string) => void;
  notice?: string | undefined;          // a status line above the options ("Searching…", a rate-limit message)
  disabled?: boolean;
}
```

**Behaviour:**
- **Trigger.** A `button role="combobox"` (today's shadcn pattern; tests find it that way), named by its `label`. It shows:
  - the chosen option's label;
  - otherwise the raw `value` (the #401 guard);
  - otherwise `placeholder`.
- **Content.** Radix Popover content holds `cmdk`'s `Command`:
  - the input is named by `searchLabel`;
  - groups render with headings;
  - the chosen option shows a check;
  - `notice` is announced as `role="status"`.
- **Labels** are text in `<bdi>`.

- [ ] **Step 1: Add both dependencies,** as in Task 2 Step 1, then walk the checklist.
- [ ] **Step 2: Write the failing tests:**
  - *(Review Focus 1)* `the trigger shows the chosen label, else the raw value, else the placeholder`.
  - `typing filters static options; a pick calls onChange, closes the popover and returns focus to the trigger`.
  - `groups render with headings`.
  - `custom offers the typed text when nothing matches exactly`. Picking it calls `onChange('my-thing')`.
  - `remote search: onQueryChange gets each query; options aren't filtered locally; notice is a status; emptyText shows when there are no options`.
  - `the search box is named by searchLabel`.
  - *(Review Focus 4)* `labels are inert, isolated text and wrap`.
- [ ] **Step 3: Run them and watch them fail.**
- [ ] **Step 4: Implement.**
- [ ] **Step 5: SSR, types and stories:**
  - SSR: a closed Combobox renders only the trigger, with no `style=`.
  - Types: `@ts-expect-error` on a missing `searchLabel` and on a missing `emptyText`.
  - Stories: closed; open with groups; custom; remote search with a notice.
- [ ] **Step 6: Screenshots for Tasks 12–16.** Run `pnpm --filter @project-ax/ui stories:update`, review the PNGs, and run the verify step.
- [ ] **Step 7: Commit:** `feat(ui): Combobox for value and action pickers, and S6a-2 story screenshots`.

### Task 17: Admin fields [tier: integration]

All paths are under `packages/channel-web/src/`.

**Files:**
- Modify, in `components/admin/`: `AddProviderForm.tsx`, `AgentForm.tsx`, `AgentToolPicker.tsx`, `AuthProvidersTab.tsx`, `AuthoredSkillsSection.tsx`, `BrandingTab.tsx`, `ModelCatalogPane.tsx`, `ModelCombobox.tsx`, `ModelConfigTab.tsx`, `ModelsTab.tsx`, `PauseAgentsDialog.tsx`, `SkillAttachmentsSection.tsx`, `SlackBotRequests.tsx`, `SlackTab.tsx`, `StorageLimitsCard.tsx`, `UsageLimitsCard.tsx`, `UsageOverrideEditor.tsx`, `UsagePricesCard.tsx`
- Tests:
  - `__tests__/admin-agents.test.tsx`, `admin-auth-providers.test.tsx`, `admin-model-config.test.tsx`, `admin-settings.test.tsx`;
  - in `components/admin/__tests__/`: `AuthoredSkillsSection`, `AgentToolPicker`, `ModelCombobox`, `SkillEditor`, `StorageTab`, `UsageTab`;
  - any other test this breaks.

**Interfaces:**
- Consumes: Tasks 12–16.

**Mapping:**
- **AgentForm:**
  - The native visibility radios become `RadioGroup`.
  - The team and model `<select>`s become `Select`. Keep the "(not available)" fallback option in `options`; the package guard is the second net.
  - Its `<form>` becomes `Form`. It keeps native `required`, so no `noValidate`.
- **AddProviderForm:** the provider-kind `<select>` becomes `Select`.
- **BrandingTab:**
  - The logo-style Select becomes `Select`.
  - The logo rows' `FieldLabel`s become `Text`.
  - The look-alike Upload and Replace buttons get `aria-label="Upload <row label>"`.
  - The file input gets `tabIndex={-1}` and `aria-label`.
  - Leave "✓ Saved" (S6b).
- **ModelsTab:**
  - `FieldSet disabled` becomes `Fieldset legend="Models" hideLegend disabled`.
  - ModelCatalogPane's wrapped checkboxes become `Checkbox` (model names in `bdi`).
- **AgentToolPicker:** the "Allowed tools" `FieldSet` becomes `Fieldset`, and its checkboxes become `Checkbox`. Tests change `data-state` to `toBeChecked()`.
- **ModelCombobox:** becomes a thin wrapper around `Combobox`. It keeps its props for its callers; its value/label fallback goes. Tests: `admin-model-config` :83 picks by role and name instead of by index.
- **AuthoredSkillsSection and SkillAttachmentsSection:** their Selects get labels. Both are unnamed today; use `hideLabel` where no visible label existed.
- **Storage, Usage, UsageOverride and UsagePrices forms:** `Form noValidate` (as today). Busy swaps become `FormActions busy`, or `Button busy` where the footer isn't exactly submit plus Cancel.
- **SlackTab's three forms, SlackBotRequests and PauseAgentsDialog:** `Form`, plus `FormActions` where the footer is exactly submit plus Cancel.
- **Tests:**
  - `[data-slot=field]` and `data-invalid` reads (StorageTab :747, UsageTab :480/:494) become `toHaveAttribute('aria-invalid', 'true')` on the control.
  - `aria-checked`/`data-state` reads (admin-auth-providers :294-295) become `toBeChecked()`.

- [ ] **Step 1: Update the tests** per the mapping, then run them and watch them FAIL.
- [ ] **Step 2: Migrate.** `grep -nE "components/ui/(input|textarea|label|select|checkbox|switch|radio-group|field|input-group|command)'|<(form|input|select|label|textarea)\b" <these files>` should print only BrandingTab's file input.
- [ ] **Step 3: Verify.** Run the full channel-web suite; it PASSes.
- [ ] **Step 4: Commit:** `refactor(channel-web): admin fields use the package's field components`.

### Task 18: Settings and routines fields [tier: integration]

All channel-web paths are under `packages/channel-web/src/`.

**Files:**
- Modify:
  - in `components/settings/`: `ConnectorDirectory.tsx`, `ConnectorToolPermissions.tsx` (its legend only), `LegacyConnectorEditDialog.tsx`, `NewConnectorChooser.tsx`, `RemoteMcpConnectorForm.tsx`, `SiteAgentsDialog.tsx`, `SkillForm.tsx`, `SkillsAppStore.tsx` (the agent Select);
  - in `components/routines/`: `AgentSelfImprovementSection.tsx`, `RoutineEditor.tsx`, `RoutinesList.tsx`, `WebhookAddressFields.tsx`;
  - `scripts/check-routines-layout.mjs`, `scripts/check-agent-skills-routines.mjs`.
- Tests:
  - in `components/settings/__tests__/`: `ConnectorEditDialog`, `ConnectorsTab.new-connector`, `RemoteMcpConnectorForm`, `SkillsAppStore`, `SkillForm`;
  - in `components/routines/__tests__/`: `AgentSelfImprovementSection`, `RoutineEditor*`;
  - any other test this breaks.

**Mapping:**
- **LegacyConnectorEditDialog:**
  - Its two single-select `ToggleGroup`s, "How it connects" and the slot "Type", become `RadioGroup appearance="segmented"` with those labels; their orphan `Label`s go.
  - Its four Selects become `Select`.
  - Tests that find the trigger with `getElementById` keep working, because the `id`s are kept.
- **RemoteMcpConnectorForm:**
  - `FieldSet disabled={saving}` becomes `Fieldset hideLegend legend="Connector details" disabled={saving}`.
  - The two RadioGroups keep their legends: the sign-in method one with `hideLabel`, and "Whose key".
  - `formRef` becomes `Form ref`.
  - The secret fields keep `type="password"` and `autoComplete`.
- **NewConnectorChooser:** `RadioGroup` with `hideLabel`, using `label="Kind of connector"`.
- **ConnectorToolPermissions:** its `FieldSet` and legend become `Fieldset`. Its per-tool toggles stay (follow-up).
- **SiteAgentsDialog:** the agent checkboxes become `Checkbox`.
- **SkillForm:**
  - The connector picker becomes `Combobox` with `value={null}`, `placeholder` set to today's trigger text, and `custom={q => \`Add “${q}”\`}`.
  - Its raw `<label>`s at :432/:449 become `Checkbox` labels.
  - The ones at :757/:766, which name no control, become `Text`.
- **SkillsAppStore:** the agent picker inside `Tabs.action` becomes `Select label="Agent" hideLabel`. It is unnamed today.
- **RoutineEditor:**
  - "When to run" becomes a `Fieldset` with `Checkbox`es. The fields each checkbox reveals stay where they are.
  - The "Schedule" and "Conversation" `ToggleGroup`s become `RadioGroup appearance="segmented"`.
  - "Active hours" becomes a `Switch`.
  - `ActiveHoursDaySelector` goes inside a `Fieldset` with its label.
  - Its `<form>` becomes `Form`.
- **AgentSelfImprovementSection:** the raw `<label htmlFor>` and its switch become `Switch`. Tests change ×10 `aria-checked` reads to `toBeChecked()`.
- **WebhookAddressFields:**
  - The read-only URL becomes `TextField readOnly code id="routine-webhook-url" action={{ label: 'Copy webhook URL', icon: Copy, onClick }}`.
  - Keep the `id`; the scripts use it.
- **`check-routines-layout.mjs`:** the radio `data-state` reads (:212-224) and the switch `aria-checked` reads (:313-318) become `el.checked`.
- **`check-agent-skills-routines.mjs`:** the `aria-checked` read at :121 becomes `el.checked`. Leave the steps that already fail on main.

- [ ] **Step 1: Update the tests:**
  - Routine-editor Select tests use `fireEvent.change` and `toHaveDisplayValue`, and scope option-order checks with `within(select)`.
  - Then run them and watch them FAIL.
- [ ] **Step 2: Migrate and edit the scripts.** Run the same `grep` as in Task 17; it should print nothing.
- [ ] **Step 3: Verify.** Run the full channel-web suite; it PASSes.
- [ ] **Step 4: Commit:** `refactor(channel-web): settings and routines fields use the package's field components`.

### Task 19: Setup, onboarding, credentials, Slack tokens, app approval [tier: integration]

All paths are under `packages/channel-web/src/`.

**Files:**
- Modify: `components/setup/StepAdmin.tsx`, `StepGate.tsx`, `StepModel.tsx`, `components/onboard/NewAgentCard.tsx`, `components/credentials/ApiKeyField.tsx`, `CredentialSlotForm.tsx`, `components/slack/BotTokenReplaceDialog.tsx`, `SlackConfigToken.tsx`, `components/AppsApprovePage.tsx`
- Tests: `components/__tests__/AppsApprovePage.test.tsx`, `components/slack/__tests__/BotTokenReplaceDialog.test.tsx`, the setup and credentials tests, and any other test this breaks.

**Mapping:**
- **Setup steps:**
  - Use `Form` without `noValidate`; native `required` and `type="email"` keep blocking submit.
  - Keep `autoFocus`.
  - StepModel's two Selects become `Select`.
- **SlackConfigToken `TokenField`:** becomes an uncontrolled `TextField type="password" autoComplete="off"` with a `ref`. The package now adds the three ignore attributes. Delete its hand-written ones and its comment; the package holds the reason.
- **ApiKeyField and CredentialSlotForm:** `TextField type="password"` with `autoComplete="off"`.
- **BotTokenReplaceDialog:** tests change `[data-slot="field-error"]` (:184) to `getByRole('alert')`.
- **AppsApprovePage:**
  - `FieldSet disabled` plus the legend plus `RadioGroup` becomes `RadioGroup label=<legend text> disabled={sending || refreshing}`. Agent names render in `bdi`, as today's `<bdi>` did.
  - Tests change `aria-checked` ×6 to `toBeChecked()`. `getByRole('radiogroup')` and `closest('fieldset')` still hold.

- [ ] **Step 1: Update the tests,** then run them and watch them FAIL.
- [ ] **Step 2: Migrate.** Run the `grep` from Task 17 over these files; it should print nothing.
- [ ] **Step 3: Verify.** Run the full channel-web suite; it PASSes.
- [ ] **Step 4: Commit:** `refactor(channel-web): setup, credentials, Slack tokens and app approval use the package's fields`.

### Task 20: Workspace fields — tasks, approvals and memory [tier: integration]

All paths are under `packages/channel-web/src/`.

**Files:**
- Modify, in `components/workspace/`: `TaskForm.tsx`, `TaskFinishDate.tsx`, `TaskSteps.tsx`, `TaskReplyBox.tsx`, `TaskAppUpdates.tsx`, `ApprovalCard.tsx`, `MemoryCorrection.tsx`, `FactsMemory.tsx` (its search), `GrantRow.tsx`, `ShareLinkDialog.tsx`
- Tests, in `components/workspace/__tests__/`: `TaskForm`, `TaskDialog`, `TaskSteps`, `TaskReplyBox`, `TaskPage`, `ApprovalCard`, `MemoryCorrection`, `FactsMemory`, and any other test this breaks.

**Mapping:**
- **TaskForm:**
  - "Kind of task", "Schedule" and "Memory between runs" become `RadioGroup appearance="segmented"`.
    - Kind uses `icon` and the short words.
    - Its help sentence moves into `description`.
    - The `register(key)` refs move to each field's `ref`; for a `RadioGroup`, that's the checked radio. Focusing the first invalid field must still work; test it.
  - The `textInput()` helper becomes `TextField`.
  - The two Selects become `Select`.
  - "Going well when" becomes a `TextArea`; its Target icon goes.
  - Its `<form noValidate>` becomes `Form noValidate`.
  - Tests change `[data-slot=field]`, `data-invalid` and the class (:54-55) to `aria-invalid`.
  - Tests change Select `toHaveTextContent` (:263/277/297) to `toHaveDisplayValue`.
- **TaskDialog test :63:** ArrowDown between radios becomes a click.
- **TaskFinishDate:** the popover's form becomes `Form noValidate ref` holding a `TextField type="date"`. The popover itself stays shadcn.
- **TaskSteps:**
  - The step checkbox becomes `Checkbox` with the step's text as `label` plus `hideLabel`. The row still shows the text, and the name stays the same.
  - `aria-disabled` while toggling becomes `busy`.
  - The inline step editor's `<form>` becomes `Form`.
- **TaskReplyBox:**
  - The full reply form becomes `Form` plus `TextArea`.
  - The compact composer keeps `InputGroup` and its `Field` parts, frozen until S7. Only its `<form>` becomes `Form`.
- **TaskAppUpdates, ApprovalCard's draft, ShareLinkDialog and GrantRow:** `TextField`/`TextArea`. GrantRow's secret keeps `type="password"` and `autoComplete="off"`.
- **MemoryCorrection:** `RadioGroup` with option descriptions.
- **FactsMemory's search:** `Form` plus `TextField type="search" id="memory-search" label="Search memories" hideLabel action={{ label: 'Search', icon: Search, type: 'submit' }}`.
  - The submit button moves from the start of the field to the end; that's look only.
  - `check-agent-memory-layout.mjs` finds it by label, unchanged.

- [ ] **Step 1: Update the tests,** then run them and watch them FAIL.
- [ ] **Step 2: Migrate.** The `grep` from Task 17 should print only TaskReplyBox's frozen imports.
- [ ] **Step 3: Verify.** Run the full channel-web suite; it PASSes. Watch `TaskPage.test` :3266, which skips anything with `data-slot` in its `order-*` check.
- [ ] **Step 4: Commit:** `refactor(channel-web): task, approval and memory fields use the package's field components`.

### Task 21: Workspace fields — agent settings, connectors and sharing [tier: integration]

All paths are under `packages/channel-web/src/`.

**Files:**
- Modify, in `components/workspace/`: `AddConnector.tsx`, `AddKeyDialog.tsx`, `AgentAdvancedLimits.tsx`, `AgentInstructions.tsx`, `AgentSlackBot.tsx`, `AgentSlackBotChanges.tsx`, `AppGrantEditor.tsx`, `AppLinkCodeDialog.tsx`, `ArtifactOwnerMenu.tsx` (the rename form), `ConnectorsTab.tsx`, `SidebarChats.tsx` (the search), `PeoplePicker.tsx`
- Tests, in `components/workspace/__tests__/`: `AgentApps`, `AgentSlackBotChanges`, `ConnectorsTab`, `PeoplePicker`, `AgentOwners`, `AudienceDialog`, `AgentSharing`, `SidebarChats`, and any other test this breaks.

**Mapping:**
- **PeoplePicker:**
  - It becomes `Combobox` with `value={null}`, `onQueryChange`, and `notice`. `notice` carries "Searching…", and the rate-limited and invalid-query messages.
  - It keeps its own debounce and its handling of stale responses.
  - Its search box is named by `searchLabel`; today it has only a placeholder.
- **AddConnector and SidebarChats search:** `TextField type="search" icon={Search} hideLabel`. SidebarChats' clear button becomes its `action`.
- **AppLinkCodeDialog:** a read-only code `TextField` with a Copy `action`.
- **AppGrantEditor:**
  - "Whose sign-in it uses" becomes `RadioGroup`.
  - The "Tools" `FieldSet` becomes `Fieldset` with `Checkbox`es.
  - The connector Select becomes `Select`. AgentApps tests use `fireEvent.change`.
- **ConnectorsTab:**
  - `FieldSet aria-labelledby="agent-abilities-heading"` becomes `Fieldset legend=<the heading's text> hideLegend`. The heading stays.
  - Its switches become `Switch`. Tests change ×11 `aria-checked` reads to `toBeChecked()`.
- **AgentSlackBotChanges:**
  - The rename and picture forms become `Form`.
  - The file input stays raw and frozen; it already has `tabIndex={-1}` and an `aria-label`.
  - Tests change `[data-slot="field-error"]` (:183/:381) to `getByRole('alert')`.
- **ArtifactOwnerMenu rename:** `Form id="artifact-rename"`; the dialog's submit keeps `form="artifact-rename"`.

- [ ] **Step 1: Update the tests,** then run them and watch them FAIL. PeoplePicker's tests keep their fake timers.
- [ ] **Step 2: Migrate.** The `grep` from Task 17 over all of `components/` should print only ChatComposer, TaskReplyBox and the three file inputs.
- [ ] **Step 3: Verify.** Run the full channel-web suite; it PASSes.
- [ ] **Step 4: Commit:** `refactor(channel-web): agent, connector and sharing fields use the package's field components`.

### Task 22: S6a-2 lint lock and cleanup [tier: sensitive]

This task writes one-way ratchet state, so a wrong freeze can't be undone.

**Files:**
- Modify: `packages/eslint-plugin-ui/rules/no-raw-elements.js`, `packages/eslint-plugin-ui/__tests__/rules.test.js`, `eslint.config.mjs`, `scripts/__tests__/ui-lint-wiring.test.js`, `eslint-suppressions.json` (regenerated), `packages/channel-web/package.json`, `pnpm-lock.yaml`, `packages/channel-web/src/__tests__/theme-contrast.test.ts` (:657-659)
- Delete, in `packages/channel-web/src/components/ui/`: `checkbox.tsx`, `switch.tsx`, `radio-group.tsx`, `select.tsx`, `label.tsx`, `field.tsx`, `command.tsx`

- [ ] **Step 1: Rebase check** (Global Constraints).
- [ ] **Step 2: Write the failing tests.**
  - `rules.test.js`:
    - `<form>` reports "Use Form"; `<fieldset>` and `<legend>` report "Use Fieldset / RadioGroup";
    - `<input>` names TextField / Checkbox / Switch / RadioGroup; `<textarea>` names TextArea; `<select>` names Select;
    - `<label>` names "a field component's `label`".
  - `ui-lint-wiring.test.js`: a new channel-web file that imports `@/components/ui/input`, `field` or `command` errors with `no-internal-imports`, and one with a raw `<form>` errors with `no-raw-elements`.
  - Run them and watch them FAIL.
- [ ] **Step 3: Edit REPLACEMENTS in `no-raw-elements.js`.**
  - Split `input|textarea|select|label` into per-tag messages.
  - Add `form` (`Form`) and `fieldset|legend` (`Fieldset / RadioGroup`).
  - S5a-1 edits the same map. Keep both.
- [ ] **Step 4: Widen the lists in `eslint.config.mjs`.**
  - `uiModules`: add `'input','textarea','label','select','checkbox','switch','radio-group','field','input-group','command'`.
  - `elements`: add `'input','textarea','select','label','form','fieldset','legend'`.
  - Refresh the block comment.
- [ ] **Step 5: Delete the seven modules.** First, `grep -rnE "components/ui/(checkbox|switch|radio-group|select|label|field|command)['/]" packages/channel-web/src` must print nothing outside them. `input.tsx`, `textarea.tsx` and `input-group.tsx` stay for the composers; `separator.tsx` and `popover.tsx` stay.
- [ ] **Step 6: Update `theme-contrast.test.ts` :657-659.** Drop the `components/ui/switch.tsx` row; the package's contrast test covers its Switch.
- [ ] **Step 7: Drop the channel-web dependencies** `@radix-ui/react-checkbox`, `react-switch`, `react-radio-group`, `react-select`, `react-label` and `cmdk`.
  - Use the same `grep` check as Task 9 Step 5.
  - Run `pnpm install`.
  - The lockfile should only remove channel-web importer lines, plus the tarballs that only channel-web used: checkbox, switch, radio-group, select and label. Removals are fine. Additions are not.
- [ ] **Step 8: Regenerate the suppressions.**
  - Run `pnpm lint:ui:suppress`, then, separately, `pnpm lint:ui:prune`.
  - The new entries must be exactly these:
    - `no-internal-imports`: `ChatComposer.tsx` ×1 and `TaskReplyBox.tsx` ×2.
    - `no-raw-elements`: `ChatComposer.tsx`, `BrandingTab.tsx` and `AgentSlackBotChanges.tsx`, one `input` each.
  - Anything else is a missed migration. Fix it; don't freeze it.
- [ ] **Step 9: Check the ratchet.** `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs` exits 0.
- [ ] **Step 10: Verify.** `pnpm lint && pnpm test:scripts && pnpm --filter @project-ax/eslint-plugin-ui test`, then the channel-web suite, all PASS.
- [ ] **Step 11: Commit:** `chore(lint): ban shadcn field modules and raw form elements in channel-web`.

### Task 23: S6a-2 before/after walk [tier: integration]

**Files:**
- Output: `~/ax-ui-eval/s6a-before-after/fields/REPORT.md` and its screenshots. These are local only and never committed.

**Harness:** as in Task 10, with the "before" worktree at S6a-2's merge base. Read the user directive first, and use the same verdicts: same, look-only, lost.

**Checklist** (walk every form surface: admin, settings, routines, setup on a fresh kind namespace if possible, Slack, credentials, workspace tasks, agent settings and sharing):
- **Typing and validation:**
  - Fields take input, and their errors are announced.
  - Native `required` and `type="email"` still block the setup steps with the browser's message.
  - Enter in a text field submits.
  - Enter on a checkbox or radio does nothing; Enter on a switch toggles.
- **Selects and pickers:**
  - Selects show the saved value. An agent on a model that's no longer allowed shows "(not available)".
  - ModelCombobox searches and picks.
  - SkillForm's picker adds a custom connector.
  - PeoplePicker searches, and shows its rate-limit message.
- **Secret fields:** they show the three ignore attributes. Check in DevTools that 1Password and LastPass don't offer to fill them.
- **Busy and Save:**
  - Busy buttons keep their label, show a spinner, and block a second submit.
  - The footer order is Cancel, then Save.
- **Segmented radios** move their selection with the arrow keys, and the routine and task fields they reveal still switch.
- **Dark mode:** native controls are legible.
- **390 px:** long labels wrap, and nothing scrolls sideways.
- **Focus:** TaskForm's "focus the first invalid field" still works.

- [ ] **Step 1: Run the walk and write the report.**
- [ ] **Step 2: Fix any "lost" finding,** with a test, in its own commit.
- [ ] **Step 3: Remove the "before" worktree.**

### Task 24: S6a-2 docs, gate and PR [tier: mechanical]

**Files:**
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md:66` and `:162` (Vinay, 12-03): form controls are native HTML elements, not Radix, because Radix Checkbox, Switch, RadioGroup and Select write `style=` into server-rendered HTML. Line 66 becomes "Replacing shadcn or Radix for menus, tooltips, tabs and popovers (we wrap them); form controls are native elements". Line 162 adds "— Radix for menus, tooltips, tabs and popovers only; form controls are native".
- `DESIGN.md:147`: the fields sentence. It becomes: "Fields come from `@project-ax/ui` (`TextField`, `TextArea`, `Select`, `Combobox`, `Checkbox`, `Switch`, `RadioGroup`, `Fieldset`, `Form`, `FormActions`); each takes a required `label`."
- The roadmap's S6a row: mark "S6a-2 built".
- `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`:
  - Tick the busy label swaps and "PeoplePicker moves to `Combobox`".
  - Add to "S6a follow-ups":
    - the three frozen file inputs (a package `FilePicker`);
    - ChatComposer's input, which is named only by its placeholder (S7);
    - the frozen TaskReplyBox compact composer (S7).

- [ ] **Step 1: Make the edits above.**
- [ ] **Step 2: Run the pre-PR gate.** Everything PASSes.
- [ ] **Step 3: Open the PR.**
  - Title: `[TASK-n] (ds) S6a-2: field components, Form and FormActions`.
  - The body has:
    - the directive;
    - the component list;
    - the lint table, with the exact frozen entries;
    - the `security-checklist` notes (supply chain for popover and cmdk; untrusted labels; the secret-field rule);
    - "Boundary review: none";
    - the walk summary;
    - the footers left for S6b;
    - the follow-ups.
