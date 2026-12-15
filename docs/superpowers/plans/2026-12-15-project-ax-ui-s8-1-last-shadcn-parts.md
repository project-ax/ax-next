# S8-1: the last shadcn parts (Button, toggle groups, separator, spinner), then `src/components/ui/` is gone

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** channel-web stops importing every shadcn module. `packages/channel-web/src/components/ui/` is deleted, and lint bans the last six modules.

**Census** (main `212fafa88`, 2026-12-15):
- `button`: 43 files, 83 tags. The props they use:
  - `variant`: default ×?, outline 15, ghost 10, link 3, secondary 2;
  - `size`: sm 36, icon 1;
  - `className` ×33;
  - `asChild` ×7, always around an `<a>`;
  - `data-return-focus` ×4;
  - `aria-expanded`/`aria-controls`;
  - `onMouseEnter` ×1 (LearnedInChat), `title` ×1 (AgentOwners), `ref` ×1 (AgentFiles).
- `toggle-group`: 4 files:
  - `settings/ConnectorToolPermissions` (single choice, icon items);
  - `workspace/ConnectorDetails` (single choice, icon items, some items disabled with a tooltip reason, `aria-busy`);
  - `workspace/ChatPanelToggles` (single choice that can be cleared, icon items with tooltips, an unread dot);
  - `routines/ActiveHoursDaySelector` (multiple choice, text items, `aria-invalid`/`aria-describedby`, wraps).
- `separator`: 3 files (AgentConversation, ConnectorsTab, AgentSelfImprovementSection).
- `spinner`: only `ui/button.tsx`.
- `toggle`: only `ui/toggle-group.tsx`.
- `alert`: 0 importers.

**Architecture:**
- The package gains two things, and each lands in this PR with its callers.
  - `Button` and `IconButton` get a **link form** (`href`, optional `onNavigate`, optional `download`), the same link terms `ListRow` and `PageBack` take.
  - A new **`ToggleGroup`**, a row of pressable items with one or several chosen, built on `@radix-ui/react-toggle-group`.
- channel-web moves every caller, then the last task deletes the directory and bans the modules.

**Tech Stack:** React 19, TypeScript (`exactOptionalPropertyTypes` on), `@project-ax/ui` on Radix, the restricted `ax-` Tailwind preset, Vitest + Testing Library (jsdom), Storybook 10 + Playwright + axe in the digest-pinned Docker image.

**Spec:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`:
- §5.4: the `Button` and `IconButton` rows, and "anything not on this list needs a design-system task to add it". This PR is that task for `ToggleGroup`.
- §5.5: the `no-internal-imports` row.
- §6 step 8: "delete `src/components/ui/`".

The roadmap's S8 row is `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:55`.

**User directive (binding on every task, review and before/after comparison), verbatim:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

## Calls this plan makes (the spec leaves them to the plan)

1. **Variant mapping.** Only intents and sizes the spec already has; no new variants.

   | shadcn | package |
   |---|---|
   | `variant` default | `intent="primary"` |
   | `variant` outline | `intent="secondary"` |
   | `variant` secondary | `intent="secondary"` |
   | `variant` ghost | `intent="quiet"` |
   | `variant` link | `intent="quiet"` |
   | `size="sm"` | `size="sm"` |
   | default size | `size="md"` |
   | `size="icon"` | `IconButton`, with a `label` |

   A button whose only content is an icon plus visually hidden text becomes an `IconButton`.

2. **`className` on a Button is dropped.**
   - A layout job (`self-start`, `w-full`, a negative margin) moves to the parent `Stack`/`Inline`, or is dropped when only the look changes.
   - Text-size, colour and padding tweaks are dropped.

3. **`asChild` + `<a>` becomes the link form.**
   - `<Button href=… onNavigate=…>`. In-app routes pass `linkOf(routeLinkProps(route, onNavigate))`.
   - A download passes `download`.
   - `busy` on a link renders `aria-disabled="true"` and swallows the click, as `busy` does on a button. This keeps AgentArtifacts' "Download all" in flight.
   - The link form takes no `type`, `form` or `onClick`, and the props union enforces that.

4. **No other new `Button` props.**
   - **`data-return-focus` selectors** become refs. `Button` already takes `ref`. Refs go to the focus helpers (`focusAfterRemoval(…, () => ref.current)` or the helper's element form). Where a selector also covers a non-Button element, keep that part of the selector.
   - **`title`** becomes the package `Tooltip`, or is dropped when it repeats the label.
   - **`onMouseEnter`** (LearnedInChat): check what it does. If it prefetches or previews, move it onto a wrapper the package already offers, or drop it if it is look-only. Say which in the report.

5. **`AgentSwitcher`'s wide trigger.**
   - Use the package `Menu`/`Popover` trigger with a package `Button` first.
   - If its content (an avatar, two lines of text, a chevron) can't be expressed with `Button` children, move it to a composite in `src/composites/` (`defineComposite`), wrapped in `<CustomSection reason="…">`. The reason names what the package lacks.
   - Same rule for any other site the package can't express. Each such composite is listed in the report.

6. **`ToggleGroup` is a package component,** not a composite and not a reuse of `RadioGroup`/`Checkbox`. Four callers need a compact row of pressable icon or text items with roving focus. `RadioGroup` is a stacked field, and seven checkboxes for days is a heavier control. The single-choice tool verdicts keep their "one always chosen" rule through `required`.

7. **Radix dependency moves, it is not new.**
   - `packages/ui` adds `@radix-ui/react-toggle-group` pinned at `1.1.11`, the version the lockfile already resolves for channel-web. The package pins exact versions.
   - channel-web removes `@radix-ui/react-toggle`, `@radix-ui/react-toggle-group` and `@radix-ui/react-separator`, plus `@radix-ui/react-slot` and `class-variance-authority` if nothing else in channel-web imports them. Check with `rg` before removing.
   - The lockfile changes only by moving entries. The PR body carries a short security-checklist supply-chain note.

8. **Separator becomes `Divider`.** The package's `Divider` (`layout/Divider.tsx`) is a decorative rule like the shadcn one. A vertical separator becomes `Divider` with the orientation it supports, or is dropped where the gap already separates the content.

9. **Delete, don't just ban.** All six files go: `alert`, `button`, `separator`, `spinner`, `toggle`, `toggle-group`. So do `components/ui/__tests__/` (if anything is left) and the directory. Their names go into `uiModules`. `components.json` and the shadcn skill wait for S8-6, which re-targets them at `packages/ui`.

10. **Story baselines are generated once, in Task 6,** after every new story exists.

## Global Constraints

- No new dependencies beyond the moved `@radix-ui/react-toggle-group@1.1.11` (call 7).
- In channel-web: no `style` prop, no arbitrary Tailwind values, no `className` on raw elements. Package internals use the `ax-` preset only.
- `pnpm lint:ui:prune` after removing violations. Stage `eslint-suppressions.json`, never hand-merge it. Totals only go down (`scripts/ui-suppressions-ratchet.mjs`).
- `aria-label`s and `label`s are our words. A label may name a tool or day the caller already shows, as today (`Permission for ${title}`). Don't add new interpolation of untrusted text.
- Every existing behaviour test stays green. Adapt selectors, but never delete an assertion about behaviour. Tests that assert shadcn classes (`toHaveClass('bg-primary')`) move to role, name and state queries.
- `tsc -b` (channel-web includes its test files) and `pnpm lint` are clean at the end of each task.
- Package edits need the gitignored `.ax-ds-task` marker in the worktree root; it already exists.
- channel-web tests consume the built `@project-ax/ui` dist. After a package edit, run `pnpm --filter @project-ax/ui run build`.
- Commit trailer on every commit:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01EQRs7YDj3dHzHhA8jhhgFa`
- Never run kubectl. Never edit the root `.claude/memory/*.md` archives; write shards only. No `Memory-Rewrite` trailer. Never push.

## Review Focus

1. **In-app links keep being real links.**
   - A plain click routes in the SPA without a reload.
   - Cmd- or middle-click opens a new tab (no `preventDefault`).
   - The element is an `<a href>`.

   Covers DecisionRow's check-in link, task-bits' icon link, TodayTaskGroup, StepDone, RoutinesTab and AppsApprovePage. Task 1 pins this in the package; Tasks 3–5 keep each caller's test on `getByRole('link')`.
2. **A tool verdict can't be cleared** by pressing the chosen item. A verdict the ceiling forbids stays focusable, is described by its reason, and does nothing on press. While a write is in flight, presses are ignored and the group is `aria-busy`. Task 1 package tests; Task 2 ConnectorDetails tests.
3. **The side-panel toggles can be cleared:** pressing the open panel closes it. The unread dot is still conveyed: today it is `aria-hidden` and the label carries it (`labels?.[id]`), so the accessible name must still change. Task 2.
4. **Active days:** an empty choice shows the caller's error through `aria-invalid` and `aria-describedby`, and focus can reach every day by arrow keys. Task 2.
5. **Focus after removal still lands.** The 4 `data-return-focus` sites (DefaultRoutinesSection, RoutinesList, AgentConnectors and one more) still put focus on the replacing control after a delete or detach. Each site's existing focus test must stay green, run in the person's real order. Tasks 4–5.

---

### Task 1: the package, `Button`/`IconButton` link form and `ToggleGroup`

**Files:**
- Modify: `packages/ui/src/components/Button.tsx`, `packages/ui/src/components/IconButton.tsx`, `packages/ui/src/internal/ButtonBase.tsx` (render an `<a>` in link form with the same classes).
- Create: `packages/ui/src/components/ToggleGroup.tsx`, `packages/ui/src/components/ToggleGroup.stories.tsx`.
- Modify: `packages/ui/src/components/Button.stories.tsx` and `IconButton.stories.tsx` (a `Link` story each).
- Modify: `packages/ui/src/index.ts` (export `ToggleGroup`, `type ToggleGroupProps`, `type ToggleGroupItem`).
- Modify: `packages/ui/package.json` (`"@radix-ui/react-toggle-group": "1.1.11"`), `pnpm-lock.yaml` via `pnpm install --offline`.
- Test: `packages/ui/src/__tests__/button.test.tsx`, new `packages/ui/src/__tests__/toggle-group.test.tsx`, `packages/ui/src/__tests__/props.test-d.ts`.

**Interfaces (Produces):**

```ts
// Button: the existing props become the button form; the link form is new.
type ButtonLinkForm = {
  href: string;
  onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void; // plain left click only; the caller's handler decides preventDefault
  download?: string | true;
  type?: never; form?: never; onClick?: never;
};
// IconButton gets the same link form (href / onNavigate / download).

export interface ToggleGroupItem<V extends string> {
  value: V;
  label: string;              // accessible name; visible text unless `icon` is set
  icon?: LucideIcon;          // icon-only item: label shown as the built-in tooltip (as IconButton)
  disabledReason?: string;    // focusable, aria-disabled, described by the reason (tooltip), press ignored
  dot?: boolean;              // small unread mark, aria-hidden (the caller puts the news in `label`)
}
export type ToggleGroupProps<V extends string> = {
  label: string;              // the group's accessible name (our words)
  items: readonly ToggleGroupItem<V>[];
  size?: 'sm' | 'md';
  disabled?: boolean;
  busy?: boolean;             // aria-busy, every press ignored
  invalid?: boolean;          // aria-invalid
  'aria-describedby'?: string | undefined;
} & (
  | { type: 'single'; value: V | null; onChange: (value: V | null) => void; required?: boolean } // required: pressing the chosen item does nothing
  | { type: 'multiple'; value: readonly V[]; onChange: (value: V[]) => void }
);
export function ToggleGroup<V extends string>(props: ToggleGroupProps<V>): JSX.Element;
```

The items wrap on a narrow screen. The pressed look comes from tokens (`ax-bg-…` selected state, as `Tabs` uses).

- [ ] **Step 1: Failing tests** in `toggle-group.test.tsx`:
  - `single: pressing an item calls onChange with its value, and the pressed item has aria-pressed="true"`. Radix renders `role="radio"` + `aria-checked` for single. Assert whichever Radix emits, and use the same queries in channel-web tests.
  - `single required: pressing the chosen item does not call onChange`.
  - `single not required: pressing the chosen item calls onChange(null)`.
  - `multiple: pressing toggles membership, and onChange receives the values in items order`.
  - `disabledReason: the item stays focusable, is aria-disabled, is described by the reason, and a press does not call onChange`.
  - `busy: aria-busy on the group, and no press calls onChange`.
  - `icon item: the accessible name is label, and the tooltip shows label on focus`.
  - `arrow keys move focus between items` (Radix roving focus).
  - `invalid + aria-describedby land on the group`.
- [ ] **Step 2: Failing tests** in `button.test.tsx`:
  - `link form renders <a href> with the button look; a plain click calls onNavigate`;
  - `a click with metaKey still calls onNavigate, and the caller's routeLinkProps decides`: assert the event reaches the handler unprevented;
  - `download passes through`;
  - `busy link: aria-disabled="true", and a click is prevented and doesn't call onNavigate`;
  - `IconButton link form: <a> named by label, tooltip as today`.

  In `props.test-d.ts`:
  - `@ts-expect-error` `<Button href="/x" type="submit">`;
  - `@ts-expect-error` `<Button href="/x" onClick={…}>`;
  - `@ts-expect-error` `<ToggleGroup type="multiple" value="a" …>`;
  - OK: `<ToggleGroup type="single" required value={null} …>`.
- [ ] **Step 3:** Run `pnpm --filter @project-ax/ui exec vitest run src/__tests__/toggle-group.test.tsx src/__tests__/button.test.tsx`. Expected: FAIL (no module, no link form).
- [ ] **Step 4:** Implement both parts. Add the stories:
  - `ToggleGroup`: `Single`, `SingleRequiredIcons` (with a `disabledReason` item), `Multiple` (seven days, `invalid`), `WithDot`;
  - `Button` `Link`;
  - `IconButton` `Link`.

  Stories pass axe (`pnpm --filter @project-ax/ui test` runs the story a11y unit if present; baselines wait for Task 6).
- [ ] **Step 5:** Run `pnpm --filter @project-ax/ui test` and `pnpm --filter @project-ax/ui run build`. Expected: PASS, including type tests.
- [ ] **Step 6:** Commit: `(ds) S8-1: Button and IconButton link form; ToggleGroup`.

### Task 2: the toggle groups and separators in channel-web

**Files:**
- Modify (`ToggleGroup`):
  - `packages/channel-web/src/components/settings/ConnectorToolPermissions.tsx`;
  - `components/workspace/ConnectorDetails.tsx`;
  - `components/workspace/ChatPanelToggles.tsx`;
  - `components/routines/ActiveHoursDaySelector.tsx`.
- Modify (`Divider`): `components/workspace/AgentConversation.tsx`, `components/workspace/ConnectorsTab.tsx`, `components/routines/AgentSelfImprovementSection.tsx`.
- Tests: each file's existing `__tests__` (find with `rg -l "<Component name>" packages/channel-web/src --glob '*test*'`).

**Interfaces:** consumes Task 1's `ToggleGroup`.

The mappings:

| Caller | `ToggleGroup` props |
|---|---|
| ConnectorToolPermissions | `type="single" required` |
| ConnectorDetails | `type="single" required busy={busy}`; ceiling-forbidden items get `disabledReason={ceilingReason(…)}`. The `onChange` guard against an unchanged value stays. |
| ChatPanelToggles | `type="single"` (not required: pressing the open panel closes it); `dot={dots?.[id]}`; `label={labels?.[id] ?? label}` |
| ActiveHoursDaySelector | `type="multiple"`; `label="Active days"`, always (inside a `Fieldset` the legend says the same; a harmless repeat); `invalid` / `aria-describedby` passed through |

The per-verdict colour classes (`on`) are dropped. They are look-only: the icon and the label carry the meaning.

- [ ] **Step 1:** Update each caller's tests to role/state queries first: press the item, assert `onChange` or the request, and assert the pressed state. Add the Review Focus 2–4 cases where they are missing:
  - ConnectorDetails: a forbidden verdict is described by its reason and does nothing on press;
  - ChatPanelToggles: pressing the open panel clears it;
  - ActiveHoursDaySelector: an invalid group carries `aria-invalid` and is described by the error.

  Run them. Expected: the new assertions FAIL where today's markup differs (for example `aria-describedby` from the reason).
- [ ] **Step 2:** Move the 7 files. Remove the `Tooltip` wrappers the package now provides.
- [ ] **Step 3:** Run channel-web `tsc -b`, the touched test files, `pnpm lint` and `pnpm lint:ui:prune`. Expected: PASS, and the suppression totals don't rise.
- [ ] **Step 4:** Commit: `refactor(channel-web): toggle groups on the package ToggleGroup, separators on Divider (S8-1)`.

### Task 3: Button callers, workspace tasks, home and chat side (15 files)

**Files:**
- Under `packages/channel-web/src/components/workspace/`:
  - `TaskPage.tsx`, `TaskSteps.tsx`, `TaskNotes.tsx`, `TaskMarkDone.tsx`, `TaskAppConnection.tsx`, `TaskAppUpdates.tsx`;
  - `TasksPage.tsx`, `TodayTaskGroup.tsx`, `task-bits.tsx`, `DecisionRow.tsx`;
  - `HomeComposer.tsx`, `LearnedInChat.tsx`, `MemoryCorrection.tsx`, `ArtifactViewer.tsx`, `AgentArtifacts.tsx`.
- Tests: their `__tests__` files.

**Interfaces:** consumes Task 1's link form and the calls 1–4 mapping.

- [ ] **Step 1:** Grep each file's tests for shadcn-class assertions and `getByRole('button')` on what becomes a link. Turn those into role, name and state queries first, then run them. Expected: green before the move, except for the link role on `asChild` sites, which fails until Step 2.
- [ ] **Step 2:** Move every `@/components/ui/button` import and tag in these 15 files to the package `Button`/`IconButton`, per calls 1–4. The `asChild` `<a>` sites:
  - `task-bits` icon link → `IconButton href`;
  - `DecisionRow` check-in link → `Button href … onNavigate` via `linkOf(routeLinkProps(…))`;
  - `TodayTaskGroup`;
  - `AgentArtifacts` "Download all" → `Button href download busy`.
- [ ] **Step 3:** Run channel-web `tsc -b`, the touched tests, `pnpm lint` and `pnpm lint:ui:prune`. Expected: PASS.
- [ ] **Step 4:** Commit: `refactor(channel-web): workspace task, home and chat buttons on the package Button (S8-1)`.

### Task 4: Button callers, workspace agent and connector pages (12 files)

**Files:**
- Under `packages/channel-web/src/components/workspace/`:
  - `AddConnector.tsx`, `AgentAppsRows.tsx`, `AgentConnectors.tsx`, `AgentFiles.tsx`;
  - `AgentOwners.tsx`, `AgentSelfChanges.tsx`, `AgentSharing.tsx`, `AgentSlackBot.tsx`;
  - `AgentSwitcher.tsx`, `AgentView.tsx`, `ConnectorDetails.tsx` (its Buttons; the toggle group was Task 2).
- Tests: their `__tests__` files.

Same steps as Task 3:
- `AgentConnectors`' `data-return-focus` becomes a ref (call 4). Keep the `data-return-focus-empty` part of its selector, which is on a non-Button element.
- `AgentOwners`' `title` becomes a `Tooltip`, or is dropped.
- `AgentSwitcher` follows call 5.

- [ ] **Step 1:** Tests to role queries; run them.
- [ ] **Step 2:** Move the files.
- [ ] **Step 3:** Run `tsc -b`, the tests, `pnpm lint` and `pnpm lint:ui:prune`. Expected: PASS.
- [ ] **Step 4:** Commit: `refactor(channel-web): workspace agent and connector buttons on the package Button (S8-1)`.

### Task 5: Button callers, shell, admin, settings, routines and setup (17 files + tests)

**Files:**
- `packages/channel-web/src/components/AppsApprovePage.tsx`, `SignInAgainButton.tsx`.
- `admin/`: `DefaultRoutinesSection.tsx`, `ModelCatalogPane.tsx`, `SlackBotRequests.tsx`, `SlackBotsCard.tsx`, `SlackTab.tsx`, `UsagePricesCard.tsx`.
- `routines/`: `AgentSelfImprovementSection.tsx`, `RoutinesList.tsx`, `RoutinesTab.tsx`.
- `settings/`: `AllowedSitesPanel.tsx`, `AwaitingReviewSection.tsx`, `ConnectorOAuthConnect.tsx`, `ConnectorsTab.tsx`, `RememberedSitesPanel.tsx`.
- `setup/StepDone.tsx`.
- The two `__tests__` files that import `@/components/ui/button` directly (`rg -l "components/ui/button" packages/channel-web/src --glob '*test*'`). Move them to the package `Button`, or to a role query if they only rendered it as a fixture.

Same steps as Task 3:
- `DefaultRoutinesSection` and `RoutinesList`'s `data-return-focus` become refs.
- `AppsApprovePage`, `StepDone` and `RoutinesTab`'s `asChild <a>` become the link form. These are full-page `href`s, not routes, so they take no `onNavigate`.

- [ ] **Step 1:** Tests to role queries; run them.
- [ ] **Step 2:** Move the files.
- [ ] **Step 3:** Run `tsc -b`, the tests, `pnpm lint` and `pnpm lint:ui:prune`. Expected: PASS.
- [ ] **Step 4:** Run `rg -n "components/ui/" packages/channel-web/src --glob '!components/ui/**'`. Expected: no hits.
- [ ] **Step 5:** Commit: `refactor(channel-web): the remaining buttons on the package Button (S8-1)`.

### Task 6: the ban, the deletion, the dependency move, baselines and docs

**Files:**
- Modify: `eslint.config.mjs`, the `uiModules` list near `:368`. Add `'alert'`, `'button'`, `'separator'`, `'spinner'`, `'toggle'`, `'toggle-group'`, and add S8-1 to the comment.
- Delete: `packages/channel-web/src/components/ui/` (all six files and any `__tests__`).
- Modify: `packages/channel-web/package.json`, removing the Radix and cva packages that are now unused (call 7; prove each with `rg`). Then `pnpm install --offline` and the lockfile.
- Modify: the eslint-rules test for `no-internal-imports`, if it enumerates modules.
- Add: the story baselines under `packages/ui/stories-test/__screenshots__/`.
- Modify docs:
  - `CLAUDE.md` invariant 6: the shadcn sentence now says channel-web has no shadcn components left. "(`Button`, `Sheet`, …)" and "the shadcn `Dialog` is left only where…" go. The "add via the shadcn CLI" sentence is left for S8-6;
  - the roadmap's S8 row: S8-1 built, with the census (all at 0);
  - `DESIGN.md` (repo root), where it names these modules;
  - a decisions shard: `target=$(scripts/memory-write-target.sh --shard decisions S8-1)` (don't name the variable `path`). It records calls 3, 6 and 7.

- [ ] **Step 1:** Make the eslint change and delete the directory. Run `pnpm lint` and `pnpm test:eslint-rules`. Expected: PASS.
- [ ] **Step 2:** Make the dependency removal. Run `pnpm install --offline`, `pnpm build` and channel-web `tsc -b`. Expected: PASS. `git diff pnpm-lock.yaml` shows only the moves and removals.
- [ ] **Step 3:** Run `pnpm lint:ui:prune`, `pnpm lint` and `node scripts/ui-suppressions-ratchet.mjs origin/main`. Expected: ok, and the totals fall.
- [ ] **Step 4: Baselines.**
  - Run `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock timeout 3600 pnpm --filter @project-ax/ui stories:update` (about 37 min).
  - Expected: all stories pass.
  - `git status packages/ui/stories-test/__screenshots__` shows only new PNGs for Task 1's stories.
  - A changed existing baseline needs a stated reason, or a fix.
- [ ] **Step 5:** Docs and the shard. Run `scripts/memory-append-check.sh origin/main`. Expected: ok.
- [ ] **Step 6:** Commit in three commits:
  - `(ds) S8-1: lint bans the last shadcn modules; src/components/ui is deleted; toggle-group's Radix moves to the package`;
  - `test(ui): S8-1 story baselines`;
  - `docs: S8-1 — roadmap, CLAUDE.md, DESIGN.md, shard`.

### Task 7: the gate (the controller runs it)

- [ ] Run, with `DOCKER_HOST` set:
  - `pnpm build`;
  - `pnpm lint`;
  - `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`;
  - `scripts/memory-append-check.sh`;
  - the ratchet.

  Rerun on its own any Docker-backed package that fails under parallel load, and record both runs.
- [ ] Write the PR body to `~/ax-ui-eval/s8-1/pr-body.md`. It covers:
  - the directive;
  - a before/after table of function per area;
  - the calls above;
  - the census;
  - the dependency-move security note.

  End it with the attribution lines.
