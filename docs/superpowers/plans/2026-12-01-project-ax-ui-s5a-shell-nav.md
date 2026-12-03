# S5a — Shell + nav Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `AppShell`, `Sidebar`, `NavTrigger`, `NavSection` and `NavItem` in `@project-ax/ui`. Move the workspace frame and Settings (`AdminShell`) onto one frame, and every navigation row in channel-web onto one row component, so channel-web has **one active-row style** (the roadmap's done-when). Drop the shadcn Button `navigation` and `settings-nav` variants.

**USER DIRECTIVE (binding on every task, review and before/after comparison), verbatim:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

**Architecture:**
- **Frame (PR S5a-1):** `AppShell` renders the canvas, the sidebar column and the one `<main>`. Below `md` the sidebar leaves the page for a modal drawer (Radix Dialog, already a package dependency) that a `NavTrigger` in the page's header opens. `Sidebar` is the side column: an `aside` with a `header` slot, one `nav` landmark and a `footer` slot, plus the collapse toggle.
- **Rows (PR S5a-2):** `NavItem` is the one active-row style: `aria-current="page"` plus one fill and colour. It works in the expanded column, the collapsed icon rail and the drawer. `NavSection` groups items. Inside a `Sidebar` it is a named list. On its own (a settings page's section list, the Files list) it is a `nav` landmark.
- **Spec names:** the spec's `Header` and `Footer` are `Sidebar`'s `header` and `footer` slots, not separate exports. channel-web has no app-level header bar or footer to give a standalone export a caller (decisions shard: "Header and Footer are slots").
- **Lint:** each PR's last code task widens `ax-ui/no-raw-elements`: `aside`, `main` and `footer` in S5a-1, and `nav` in S5a-2.

**Tech Stack:** React 19, TypeScript, Tailwind 3.4.19 (restricted `ax-` preset), `@radix-ui/react-dialog` 1.1.15, `@radix-ui/react-collapsible` 1.1.12 and `@radix-ui/react-tooltip` 1.2.8 (all already pinned in `packages/ui/package.json`), lucide-react 0.474.0, Vitest + jsdom, and Storybook 10.6.7 with Playwright and axe in the digest-pinned Docker image. **No new dependencies.**

**Spec:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`:
- §5.3 (API rules);
- §5.4, the `AppShell` row: "Workspace frame and AdminShell; four 'active row' styles (SidebarRow, Button `navigation`/`settings-nav`, SidebarChats `ROW`, RailRow) → one";
- §6.4 step 5;
- §6.5.

Roadmap card **S5a Shell + nav** (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:45`). Decisions: `.claude/memory/decisions/2026-12-01-S5A-1.md`. Earlier gaps this closes: the "S4 follow-ups" in `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md` (`ListRow` has no current-item state; `BundleFileView`'s selectable list).

## PR split

Two **sequential** PRs, each one squash, each landing its components with their callers. **No stacking.** A stacked PR has merged into its base branch instead of main twice already; the latest was S4b's #1269.

| PR | Branch | Tasks | What lands | Done when |
|---|---|---|---|---|
| **S5a-1 Frame** | `design/project-ax-ui-s5a` (this worktree) | 1–7 | `Sidebar`, `AppShell`, `NavTrigger`. The workspace and Settings share one frame and one drawer. Both Sheets, `.ax-app-frame`/`.ax-app-panels`/`.ax-panel`/`.ax-settings-frame` and AgentView's `onOpenNav` go. Lint bans raw `aside`/`main`/`footer`. | One frame; one hamburger component |
| **S5a-2 Nav rows** | `design/project-ax-ui-s5a-2`, cut from `origin/main` **after S5a-1 is merged** | 8–13 | `NavSection`, `NavItem`. Every nav row moves onto them. `SidebarRow`, `AdminNavItem` and the dead `BundleFileView` are deleted, along with the Button `navigation` and `settings-nav` variants. Lint bans raw `nav`. A convention test pins one active style. | **One active-row style** (the card's done-when) |

- **Before cutting S5a-2:**
  - `gh pr view <S5a-1 #> --json state,baseRefName,mergeCommit` must show `MERGED` into `main`.
  - Run `git fetch origin` (if the shell's fetch is refused, run it through a script).
  - Create `.ax-ds-task` in the new worktree.
- **This plan and its decisions shard** are committed with S5a-1's first commit. S5a-2 finds them on main. S5a-2 logs its own decisions in a new shard (`scripts/memory-write-target.sh --shard decisions S5A-2`).
- The frame goes first because its interim state is clean: today's nav rows work inside any container. Rows first would have put the new `Sidebar` inside the old shadcn Sheet for a release.

## What exists today, and where each piece goes

All paths are under `packages/channel-web/src/` unless given. "S5b" and "S6a" mean the roadmap cards that own those pieces. S5a leaves them as they are, apart from the noted prop changes.

| # | Today | File:line | Fate |
|---|---|---|---|
| 1 | Workspace frame: `ax-app-frame`/`ax-app-panels` divs, compact nav `Sheet`, `main.ax-panel` | `components/workspace/WorkspaceShell.tsx:976-1009` | `AppShell` (Task 3) |
| 2 | Workspace hamburger (`navTrigger`, `data-nav-trigger`), passed as `leading` to the Today header, TasksPage, TaskPage, TaskCheckinPage | `WorkspaceShell.tsx:958-972`, `:1012`, `:1069`, `:1084`, `:1115` | `NavTrigger` (Task 3) |
| 3 | AgentView's own hamburger, its `onOpenNav` prop, and the shell's compact spread | `AgentView.tsx:185`, `:393`, `:2078`; `WorkspaceShell.tsx:1181-1192` | `NavTrigger`; the prop is deleted (Task 3) |
| 4 | Workspace sidebar: `aside` + `ax-panel` + width + rail preference; header (BrandMark + Hide sidebar); two `nav`s; UserMenu | `components/workspace/WorkspaceSidebar.tsx:119-146`, `:147-242`, `:243-246`, `:251-268` | `Sidebar` (Task 3) |
| 5 | Today/Tasks `variant="navigation"` + `data-active`; collapsed `iconRow` + `IconTooltip` | `WorkspaceSidebar.tsx:81-116`, `:152-177`, `:185-210` | `NavItem` (Task 9) |
| 6 | SidebarChats "New chat"/"Search" (`variant="navigation"`); "Chats" `h2` + scroll div; chat rows (`ROW`, `bg-primary-soft`, ⋮) | `components/workspace/SidebarChats.tsx:58-59`, `:173-229`, `:232-283` | `NavSection` + `NavItem` (Task 9) |
| 7 | Settings: compact `Sheet`; compact row (Back + "Open settings navigation") | `components/admin/AdminShell.tsx:139-148`, `:152-155` | `AppShell` drawer + `NavTrigger` (Task 4). The pane's Back stays: S5b `PageHeader back` |
| 8 | `App.tsx` wrapper div around AdminShell | `App.tsx:613` | deleted (Task 4) |
| 9 | AdminSidebar: `aside`, back button, `nav aria-label="Settings"` | `components/admin/AdminSidebar.tsx:108-113` | `Sidebar` + `header` slot (Task 4) |
| 10 | AdminSidebar: "Settings" `p` label, a local `NavSection`, the "Administration" `Collapsible` | `AdminSidebar.tsx:87-95`, `:114-126` | `NavSection` (+ `collapsible`) and `NavItem` (Task 10) |
| 11 | `AdminNavItem` (`variant="settings-nav"`, `data-active`, dead `icon` prop) | `components/admin/AdminNavItem.tsx` | deleted (Task 10) |
| 12 | `AdminPane` `main.ax-panel`, padding, 760px column | `components/admin/AdminPane.tsx:10-15` | `main` → AppShell's (Task 4); padding and column → S5b `SettingsPage` |
| 13 | AgentSettings desktop "Settings sections" `nav` + `SidebarRow` | `components/workspace/AgentSettings.tsx:254-279` | standalone `NavSection` + `NavItem` (Task 10). Back, breadcrumb, `h1` and the compact list → S5b |
| 14 | `SidebarRow` (+ `sidebarRow*` class exports) | `components/SidebarRow.tsx` | deleted (Task 10) |
| 15 | AgentFiles `RailRow` (selected = `bg-primary-soft`, no ARIA state) | `components/workspace/AgentFiles.tsx:119-163`, `:420-430` | `NavItem` in a standalone `NavSection` (Task 10) |
| 16 | `BundleFileView`: a selectable file list, **no caller** (only its test) | `components/admin/BundleFileView.tsx` | deleted with its test (Task 10) |
| 17 | shadcn Button `navigation`, `settings-nav` | `components/ui/button.tsx:21-22` | removed (Task 11). `settings-row` was already removed by S4b (#1271) |
| 18 | CSS `.conversation-title-fade`; `.ax-app-frame`/`.ax-app-panels`/`.ax-panel`/`.ax-settings-frame` (the last has no user) | `index.css:209-212`, `:214-218`, `:230-232` | removed (Tasks 9 and 4) |
| 19 | Page headers: WorkspaceHeader, AgentView chat header, TasksPage/TaskPage/TaskCheckinPage headers, AdminPaneHeader | various | S5b `PageHeader`. Only their `leading` content changes |
| 20 | AgentRail `aside`; SharedArtifactPage `header`/`main` | `AgentRail.tsx:75`; `SharedArtifactPage.tsx:95`, `:108` | S5b (WorkspacePage; FocusPage/BasePage); frozen by Task 5 |
| 21 | AgentSwitcher, UserMenu (menus), the chat search `InputGroup`, `IconTooltip`, `Segmented`, ChatPanelToggles (pressed toggles, not nav rows) | — | S6a; they sit inside the new slots as they are |
| 22 | BrandMark (sidebar header content; inline `style`, `ax-brand`) | `components/BrandMark.tsx` | stays; follow-up (Task 13) |

**Composites:** none are needed. Every S5a surface has a pattern, and S5a must not import S2c's `CustomSection`/`defineComposite` (PR #1289, not on main). The pieces with no pattern yet (BrandMark, the menus, the search box) stay channel-web components inside the new slots.

## Lint: what widens

- **`ax-ui/no-raw-elements`**:
  - Task 5 adds `aside`, `main`, `footer`. Expected frozen: `aside` ×1 (`AgentRail.tsx`) and `main` ×1 (`SharedArtifactPage.tsx`), both S5b's.
  - Task 11 adds `nav`. Expected frozen: none.
  - The rule's messages point at the new components: `aside` → `Sidebar`; `main` → `AppShell`; `footer` → `Sidebar (its footer slot)`; `nav` → `Sidebar / NavSection`.
  - `header`, `section`, `article` and `h1` wait for S5b, which ships `PageHeader`/`Section`. All six remaining `<header>`s are page headers.
- **`ax-ui/no-internal-imports` (`uiModules`): unchanged.** S5a fully replaces no shadcn module. After S5a, `sheet`, `collapsible`, `breadcrumb`, `tooltip` and `toggle-group` all keep importers outside its scope, for example `sheet` in `SettingsLayout`, `AgentView`, `AuthProvidersTab` and `CredentialSlotRow`.
- **`ax-ui/no-classname`: unchanged (`intrinsicOnly: true`).**
  - The rule has no `components` option, although the ratchet already reads one.
  - S5a replaces no shadcn component wholesale. `Button` keeps its other variants; `Sheet` and `Collapsible` keep callers.
  - Follow-up: the first card that does replace one wholesale implements `components`.

## Global Constraints

- **USER DIRECTIVE, verbatim:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements". A finding needs lost behaviour: a missing action, state, announcement, focus move or piece of data. Look differences that come from adopting a shared component are at most Minor. Don't add wrappers or one-off styling to keep an old look.
- **Component API (§5.3):**
  - no `className`, `style` or `as` props;
  - enums with ≤ 4 members;
  - required a11y props;
  - status as enums, never colours.
- **Optional props a caller computes** are typed `?: T | undefined` (Button's precedent), because `exactOptionalPropertyTypes` is on.
- **Restricted preset:**
  - `ax-` token classes only, and no arbitrary values;
  - class strings are literal maps through `cx`, never built from strings and never passed through props;
  - story files add no new `ax-` classes (they aren't compiled into `ui.css`);
  - run `pnpm --filter @project-ax/ui gen` after a component's classes change, because `classes.test.ts` and `preset.test.ts` fail on a stale `ui.css`.
- **SSR- and CSP-safe:**
  - no `window` or `document` at module scope or during render;
  - no `style=` in `renderToString` output;
  - the package reads no media query: `AppShell` takes `compact` from the app.
- **The page never remounts when the viewport crosses `md`.** `AppShell` keeps `<main>` at the same tree position in both modes (today's WorkspaceShell has the same property: `{!compact && …}{compact && …}<main>`). A streaming reply or a composer draft must survive a resize.
- **Names tests import stay exported:**
  - `WorkspaceSidebar` and `WorkspaceSidebarNav`, with their props;
  - `AdminSidebar`, `AdminTabId` and `ADMIN_NAV` from `AdminSidebar.tsx`;
  - `AdminShell`;
  - `AgentSettings` and `SETTINGS_SECTIONS`.
- **`today()` stays in `WorkspaceShell.tsx`.** `rows-status-convention.test.ts` allow-lists that exact file, and its stale-entry check fails if the helper moves.
- **Lint and suppressions:**
  - Migration tasks only lower per-file counts. Run `pnpm lint:ui:prune` afterwards.
  - `pnpm lint:ui:suppress` runs only in Tasks 5 and 11, and on a rebase.
  - Run suppress and prune as separate commands.
  - Never hand-merge `eslint-suppressions.json`: take either side and regenerate.
  - ESLint never prunes entries for a **deleted** file, so delete those keys by hand first (Task 10). Otherwise the ratchet fails on them.
  - Run `git fetch origin && node scripts/ui-suppressions-ratchet.mjs origin/main`; it must print `ok`.
- **Tests:**
  - Tests on a migrated surface use role, label or text queries.
  - `data-active` → `aria-current`, `region` → `list` and class checks → ARIA state are equivalents, not loosening.
  - Never delete a behaviour assertion without an equivalent.
  - An assertion that pins only a look may be dropped only when the task report names it under the directive.
  - Bug Fix Policy: a fixed bug gets a test that would have caught it.
- **S3/S4 carry-overs, still binding:**
  - only danger is `role=alert`;
  - every failed read offers a working "Try again" (the chats read error keeps its `AsyncState`);
  - two different actions never share a label;
  - untrusted text (chat titles, agent-written file names) renders as React text, never markup.
- **Design-system writes:** `.ax-ds-task` must exist in the worktree root. It is gitignored; don't commit it.
- **Local runs:**
  - The channel-web suite needs `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock`.
  - Run `pnpm --filter @project-ax/ui build` before channel-web tests and builds; they resolve the package through `dist/`.
  - Story screenshots come only from `DOCKER_HOST=… pnpm --filter @project-ax/ui stories:update` (≈13 min). Follow it with the verify run: the same Docker command with `pnpm exec playwright test` and no `--update-snapshots`.
  - `--filter` goes before the script name.
- **kind:** every `kubectl` call takes `--context kind-ax-next-dev`. The default context is GKE **production**.
- **Parallel cards:**
  - S2c (#1289) may merge first. If it does, prune drops its frozen `ax-ui/composites-only-preset` entries for `ax-app-frame`/`ax-app-panels`/`ax-panel` once Task 4 deletes those classes, and Task 7 ticks its "leave with S5a" follow-up.
  - Don't edit `CLAUDE.md:160`: S2c rewrites it.
  - S2b may touch the same files. Rebase, keep its behaviour, and regenerate the suppressions.
- **Compiler:** `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax` (type-only imports use `import type`).
- **Pre-PR gate (Tasks 7 and 13), every item must pass:**
  - `pnpm build`
  - `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`
  - `pnpm lint`
  - `git fetch origin && node scripts/ui-suppressions-ratchet.mjs origin/main` → `ok`
  - `pnpm --filter @project-ax/ui typecheck`
  - `pnpm --filter @ax/channel-web exec tsc --noEmit -p .`

## Review Focus

1. **The viewport crosses 768px mid-task:** a phone rotated, a window resized, or a reply streaming.
   - The page must not remount: a composer draft and a streaming reply survive.
   - Pinned by Task 2's `flipping compact keeps the page mounted`, and by the resize check in Task 6.
2. **Keyboard and screen-reader use of the compact drawer.**
   - The trigger opens it, and the page behind leaves the accessibility tree (modal).
   - Escape, Close and the scrim close it, and focus returns to the trigger.
   - Choosing a destination closes it; Search doesn't.
   - Coming back from Settings on a phone lands focus on the trigger, through `data-nav-trigger`.
   - Pinned by Task 2's drawer tests and the existing `settings-return-focus` 219-237 and `new-agent-return-focus` 420-433, which must pass unchanged.
3. **What a screen-reader user hears and navigates by.**
   - Exactly one `aria-current="page"` per nav list. Today and Tasks now say which one is current (new; today they only set `data-active`). No hand-rolled active style survives.
   - Each `Sidebar` has exactly one `nav`, with header and footer outside it, and the page has one `main`. The drawer holds no `aside`, and a standalone `NavSection` is its own `nav`.
   - S5a adds no heading. The sidebar's "Chats" label stops being an `h2` (decisions shard: "Section labels are never headings").
   - Pinned by Task 8's `current` tests, the converted `data-active` assertions (Tasks 9–10), Task 11's convention test, Tasks 1 and 2, plus `AdminShellHeadings`, `AgentSettings.test:94/209` and `responsive-shell:199/221` (`getByRole('navigation')`, which assumes exactly one).
4. **A row with its own control:** the chat row's ⋮ menu.
   - Clicking or keyboard-activating the trailing control never selects the row.
   - Tab order is row, then its control.
   - The control is reachable on touch, where it is always shown.
   - Pinned by Task 8's trailing tests and its story-spec case.
5. **Untrusted labels:** a model-written chat title or an agent-written file name that holds markup, or 80 unbroken characters at 390px.
   - It renders as text and truncates with `title`, and the row's trailing control stays inside the 258px column.
   - Pinned by Task 8's `labels are text` and the `long-label` story-spec case.

## Accessibility contract: behaviour → the tests that pin it

| Behaviour that must survive | Existing tests (must pass, or be converted as noted) | New tests |
|---|---|---|
| Workspace sidebar: one `navigation 'Workspace'`; header and UserMenu outside it | WorkspaceSidebarState 137-151, 161-173; responsive-shell 199, 208, 221 (assume exactly one nav) | sidebar.test (Task 1) |
| Settings nav named "Settings"; back button names its destination | AdminSidebar.test 24-36 | AdminSidebar.test `renders the shared Sidebar` (Task 4) |
| `navigation 'Settings sections'` on the agent settings page | AgentSettings.test 104-121; AgentViewSharing 92/109/119; WorkspaceShellRouting 471-510 | nav.test standalone (Task 8) |
| One `main` | — | app-shell.test (Task 2) |
| Compact: no nav until opened; trigger has `data-nav-trigger`; picking closes | responsive-shell 189-212, 295-302; AdminShell.test 385-400; WorkspaceShellRouting 665-690 | app-shell.test (Task 2) |
| Compact drawer is modal | settings-return-focus 226 | app-shell.test (Task 2) |
| Focus returns to the trigger (Escape/Close); Settings-close and new-agent restores land on it | settings-return-focus 219-237; new-agent-return-focus 420-433; lib/settings-return-focus 231-288 | app-shell.test (Task 2) |
| AgentView's trigger only below md | responsive-shell 305-340, rewritten to render inside `AppShell` (Task 3) | — |
| Settings: focus to `h1` on open; Escape keeps Settings open | settings-return-focus 266-289, 323-340 | — |
| Current item = `aria-current="page"` | WorkspaceSidebarState 191/196; WorkspaceShellSidebarChats 154-203; SidebarChats 87-92; AgentSettings 117-121; AdminSidebar 235/238; WorkspaceShellRouting 482/483/509. **Converted from `data-active`/class:** WorkspaceSidebarState 156-157, WorkspaceShellRouting 186-213 (Task 9); AdminShell.test 169/190/215/244/247-248/271, AdminSidebar.test 105/121/159, admin-settings 130-143 (Task 10); AgentFilesCompact 182 (Task 10) | nav.test (Task 8); `Today and Tasks say which one is current` (Task 9) |
| "Today 2 waiting on you" + the warning diamond, both rail states | WaitingOnYouDiamond 67-100 (unchanged); WorkspaceShell.test badge helper (528-530) | nav.test attention (Task 8) |
| Collapsed rail: exactly five named buttons; Search chats expands into the search box | WorkspaceSidebarState 161-173, 199-227; use-rail-preference test 14 | nav.test collapsed (Task 8) |
| Search: focus into the box; Escape returns to Search | SidebarChats 119-155 | — |
| Deleting a chat parks focus on New chat | — | SidebarChats.test (Task 9) |
| Administration disclosure: `aria-expanded`; closed items out of the tree; same node across tab switch | AdminSidebar.test 226-239; AdminShell.test render wrapper; admin-settings 141-143; settings-return-focus 292-304 | nav.test collapsible (Task 8) |
| Files: focus returns to the selected row from the phone viewer | AgentFilesCompact 338-350, 407-423 | — |
| No headings added | AdminShellHeadings 150-271; AgentSettings 94, 209; AgentViewHeadings 168-187 | sidebar.test, nav.test |
| 390px: no horizontal overflow; long labels truncate | — (jsdom can't measure) | stories.spec `long-label` (Task 8); kind walk (Tasks 6, 12) |

`scripts/check-*-layout.mjs`:
- **None asserts shell, sidebar or nav markup.** Each `goto`s a settings URL, or asserts rows, dialogs or the composer.
- **Two pass through agent settings** (`check-workspace-composer-layout.mjs:65-69`, `check-agent-memory-layout.mjs:58-63`). They use the compact `list 'Settings sections'`, the section heading and "Back to chat", and S5a keeps all three.
- **So none changes.** Task 12 runs `check-agent-connector-layout.mjs` and `check-routines-layout.mjs`, which measure the settings content column, as smoke.
- **The other two look stale already:** they click a `button 'Settings'` and expect rail tabs that `AgentView` no longer has. Task 12 confirms that against `main`. If true, record a follow-up; don't fix it here.

---

## PR S5a-1 — the frame

### Task 1: `Sidebar` [tier: integration]

**Model:** opus, effort high (API and landmark design).

**Files:**
- Create: `packages/ui/src/components/Sidebar.tsx`, `packages/ui/src/components/Sidebar.stories.tsx`
- Modify:
  - `packages/ui/src/index.ts`
  - `packages/ui/src/__tests__/props.test-d.ts`
  - `packages/ui/src/tailwind/preset.ts`: `extend.width` gains `sidebar: '258px'` and `'sidebar-collapsed': '56px'`
  - `packages/ui/src/foundation/__tests__/preset.test.ts`
  - `packages/ui/ui.css` (via `gen`)
- Test: `packages/ui/src/__tests__/sidebar.test.tsx`

**Interfaces (produces):**
```ts
export interface SidebarProps {
  label: string;                 // names the nav landmark: "Workspace", "Settings"
  header?: ReactNode;            // above the nav, outside it: a brand mark, a back button
  footer?: ReactNode;            // below the nav, outside it: the account menu
  collapsed?: boolean;           // the icon rail
  onCollapsedChange?: ((collapsed: boolean) => void) | undefined;  // renders the Hide/Show sidebar toggle
  children: ReactNode;           // nav content
}
export function Sidebar(props: SidebarProps): ReactElement;
```

**Behaviour:**
- **DOM, in order:**
  - `<aside aria-label="Sidebar">`;
  - a header row holding `header` and the toggle;
  - `<nav aria-label={label}>` around `children` (a flex column taking the remaining height, `min-h-none`, scrolling on overflow);
  - `footer`.

  Header and footer sit outside the nav. Nothing else is a landmark, and nothing is a heading.
- **Look:**
  - a panel: `surface` fill, `lg` radius, `raised` elevation;
  - `ax-w-sidebar` (258px), or `ax-w-sidebar-collapsed` (56px) when collapsed;
  - full height of its parent, and it doesn't shrink.

  One width serves both shells; Settings' sidebar widens from 220px.
- **Collapsed:**
  - `header` is not rendered; only the toggle, centred;
  - nav content is centred;
  - the footer is still rendered (the caller passes its compact form).
- **Toggle:** rendered only when `onCollapsedChange` is given.
  - It is an `IconButton` (`icon={PanelLeft}`, `size="sm"`, `intent="quiet"`).
  - Its label is "Hide sidebar" when expanded and "Show sidebar" when collapsed.
  - A click calls `onCollapsedChange(!collapsed)`.

- [ ] **Step 1: Write the failing tests** (`// @vitest-environment jsdom`):
  - `renders an aside named Sidebar, a nav named by label, the header before and the footer after the nav, both outside it`:
    - `getByRole('complementary', { name: 'Sidebar' })`;
    - `getByRole('navigation', { name: 'Workspace' })`;
    - `nav.contains(header)` and `nav.contains(footer)` are both false;
    - `compareDocumentPosition` checks the order.
  - `the toggle says Hide sidebar, then Show sidebar, and reports the next state`: a click calls with `true`; re-rendered with `collapsed`, the name is "Show sidebar" and a click calls with `false`.
  - `has no toggle without onCollapsedChange`.
  - `collapsed hides the header content and keeps the footer`.
  - `collapsed switches to the rail width`: the aside carries `ax-w-sidebar-collapsed` and not `ax-w-sidebar`. jsdom can't measure, so this follows S4's class precedent.
  - `adds no headings`: `queryAllByRole('heading')` is empty.
  - SSR: `renderToString` contains `<aside` and `<nav`, and no `style=`.
  - Type tests: `className` and `style` are rejected; `label` is required.
- [ ] **Step 2:** Run `pnpm --filter @project-ax/ui test`. Expected: the new tests fail.
- [ ] **Step 3:** Implement and export `Sidebar` and `SidebarProps`. Add the two widths to the preset. Add a `preset.test.ts` assertion that `ax-w-sidebar` compiles to `width:258px`. Run `gen`.
- [ ] **Step 4: Stories** (`Components/Sidebar`):
  - `Default`: header `<Text role="body-strong">Acme</Text>`; children a `Stack gap="xs"` of three `Button intent="quiet"`; footer `<Text role="meta">Uma · Admin</Text>`.
  - `Collapsed`.
  - `NoToggle`.

  Screenshots are taken in Task 2.
- [ ] **Step 5:** `pnpm --filter @project-ax/ui test`, `typecheck` and `build` pass.
- [ ] **Step 6:** Commit `feat(ui): Sidebar — the side column with header and footer slots and a collapse toggle`. The first commit also carries this plan and `.claude/memory/decisions/2026-12-01-S5A-1.md`.

### Task 2: `AppShell` and `NavTrigger` [tier: integration]

**Model:** opus, effort high (focus, modality and tree stability).

**Files:**
- Create:
  - `packages/ui/src/internal/shell.ts`
  - `packages/ui/src/components/AppShell.tsx` (`AppShell` and `NavTrigger`)
  - `packages/ui/src/components/AppShell.stories.tsx`
- Modify: `Sidebar.tsx` (drawer mode), `index.ts`, `props.test-d.ts`, `ui.css`
- Test: `packages/ui/src/__tests__/app-shell.test.tsx`
- Generated: the Sidebar and AppShell PNGs under `packages/ui/stories-test/__screenshots__/`

**Interfaces:**
- **Consumes:** `Sidebar` (Task 1), `IconButton`, internal `ButtonBase`.
- **Produces:**
```ts
// internal/shell.ts — not exported from index.ts
export interface ShellState { compact: boolean; inDrawer: boolean }
export const ShellContext: React.Context<ShellState | null>;   // null outside an AppShell

export interface AppShellProps {
  sidebar: ReactNode;                                   // a <Sidebar>
  compact?: boolean;                                    // the app decides (channel-web: useIsCompact())
  navOpen?: boolean | undefined;                        // the drawer; Radix's own state when undefined
  onNavOpenChange?: ((open: boolean) => void) | undefined;
  navLabel: string;                                     // the drawer's name: "Navigation", "Settings navigation"
  children: ReactNode;                                  // the page, inside <main>
}
export function AppShell(props: AppShellProps): ReactElement;
export interface NavTriggerProps { label: string }      // "Open navigation"
export function NavTrigger(props: NavTriggerProps): ReactElement | null;
```

**Behaviour:**
- **Always** render `Dialog.Root` (`open={navOpen}`, `onOpenChange={onNavOpenChange}`) around the frame, and keep `<main>` at one tree position: `{!compact && sidebar}`, then `{compact && <Dialog.Portal>…}`, then `<main>`.
- **Desktop frame:**
  - full viewport height (`ax-h-dvh`), `canvas` fill, `lg` padding and gap, sans font, `fg` text;
  - `main` is a panel (`surface`, `lg` radius, `raised`), `flex-1 min-w-none flex-col overflow-hidden`. Pages own their scrolling, as today.
- **Compact frame:** no padding or gap; `main` is full-bleed (no radius or shadow); the sidebar is not in the page.
- **The drawer** (compact only):
  - `Dialog.Overlay` uses the same scrim as `ConfirmAction` (`ax-bg-canvas/80`; there's still no scrim token);
  - `Dialog.Content` sits fixed at the left edge, full height, `ax-w-sidebar ax-max-w-full`, `surface` fill, `overlay` elevation, with `aria-describedby={undefined}`;
  - a visually hidden `Dialog.Title` holds `navLabel`;
  - its children are the `sidebar` inside `ShellContext {compact: true, inDrawer: true}`.

  The frame itself provides `{compact, inDrawer: false}`.
- **`Sidebar` in the drawer** (`inDrawer`):
  - no `aside`: the dialog holds it, and axe's `landmark-complementary-is-top-level` forbids an aside inside one;
  - no panel radius or shadow; it fills the drawer;
  - always expanded: it ignores `collapsed`;
  - its header row's control is `Dialog.Close` around `IconButton label="Close" icon={X}` (today's Sheet close name) instead of the collapse toggle.
- **`NavTrigger`:**
  - It renders `null` unless `ShellContext?.compact` is true, so it renders nothing on desktop and outside an AppShell.
  - Otherwise it renders `<span className="ax-inline-flex md:ax-hidden"><Dialog.Trigger asChild><ButtonBase intent="quiet" size="md" iconOnly icon={Menu} aria-label={label} data-nav-trigger="" /></Dialog.Trigger></span>`.
  - `md:ax-hidden` covers the one paint between crossing `md` and React's re-render.
  - `data-nav-trigger` is a **public, documented attribute**: channel-web's focus restores find the trigger by it after a remount (`lib/focus-when-ready.ts` `NAV_TRIGGER_ATTR`). Say so in a comment, as S4 did for `data-shape`.
  - Being the `Dialog.Trigger`, it gets `aria-haspopup`/`aria-expanded`, and Radix returns focus to it on close.

- [ ] **Step 1: Write the failing tests:**
  - `desktop: the sidebar, then one main holding the page, and no trigger`: `getAllByRole('main')` has length 1; a `<NavTrigger label="Open navigation" />` inside the page renders no button.
  - `NavTrigger renders nothing outside an AppShell`.
  - `compact: no sidebar on the page; the trigger opens the drawer`:
    - no `navigation` on the page;
    - the button has `data-nav-trigger` and `aria-haspopup="dialog"`;
    - a click calls `onNavOpenChange(true)`;
    - re-rendered with `navOpen`, `getByRole('dialog', { name: 'Navigation' })` contains the `navigation`.
  - `Close and Escape close the drawer, and focus returns to the trigger`:
    - controlled: Close calls `onNavOpenChange(false)`;
    - uncontrolled (`navOpen` omitted): trigger, then Escape, then no dialog, and `document.activeElement` is the trigger.
  - `the drawer is modal`: while it is open, a button in `main` isn't found by `getByRole` without `hidden: true`.
  - `in the drawer a Sidebar has no aside, no collapse toggle, and never collapses`: rendered with `collapsed` and `onCollapsedChange`, there is no `complementary`, no "Hide sidebar"/"Show sidebar", the header content is present, and a `button 'Close'` is present.
  - `flipping compact keeps the page mounted`: a child with a `useState` counter (incremented by a click) keeps its count and its DOM node (`isSameNode`) across `compact` false → true → false.
  - SSR, desktop and compact-closed: one `<main`, no `style=`; the compact output has the trigger and no `<nav`.
  - Type tests: `className`/`style` rejected on `AppShell` and `NavTrigger`; `navLabel` and `label` required.
- [ ] **Step 2:** Run them. Expected: they fail.
- [ ] **Step 3:** Implement `internal/shell.ts`, `AppShell`, `NavTrigger` and the `Sidebar` drawer mode. Export `AppShell`, `AppShellProps`, `NavTrigger` and `NavTriggerProps`. Run `gen`.
- [ ] **Step 4: Stories** (`Components/AppShell`):
  - `Desktop`: a Sidebar as in Task 1, and a page `Stack` with `Heading` and `Text`.
  - `DesktopCollapsed`.
  - `CompactClosed`: the page shows `<NavTrigger label="Open navigation" />` beside its heading.
  - `CompactOpen`: `navOpen`, with **no focusable control in the page behind**. Radix marks the page `aria-hidden` while open, and axe's `aria-hidden-focus` can't see the focus trap; `ConfirmAction`'s stories do the same. Record the `inert` follow-up in Task 7.
- [ ] **Step 5: Screenshots for Tasks 1–2.**
  - Run `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm --filter @project-ax/ui stories:update`, then the verify run.
  - Axe must report 0 serious or critical issues.
  - Commit the new PNGs only. No existing screenshot should change; if one does, explain it.
- [ ] **Step 6:** `pnpm --filter @project-ax/ui test`, `typecheck` and `build` pass.
- [ ] **Step 7:** Commit `feat(ui): AppShell and NavTrigger — one frame, and a modal nav drawer below md`.

### Task 3: The workspace frame [tier: integration]

**Model:** opus, effort high.

**Files:**
- Modify:
  - `packages/channel-web/src/components/workspace/WorkspaceShell.tsx`:
    - `:976-1009` → `<AppShell compact={compact} navOpen={navOpen} onNavOpenChange={setNavOpen} navLabel="Navigation" sidebar={<WorkspaceSidebar {...navProps} onNavigate={() => setNavOpen(false)} />}>`;
    - `navTrigger` (`:958-972`) → `<NavTrigger label="Open navigation" />`, always passed (it self-hides on desktop);
    - delete the compact spread at `:1181-1192` and the comments that described the old two-render-site wiring;
    - drop the `Sheet` and `NAV_TRIGGER_ATTR` imports.
  - `WorkspaceSidebar.tsx`:
    - `WorkspaceSidebarNav` returns `<Sidebar label="Workspace" header={<BrandMark size="md" workspace />} footer={<UserMenu onOpenAdminSettings={onOpenAdminSettings} collapsed={collapsed} />} collapsed={collapsed} onCollapsedChange={onCollapse ? () => onCollapse() : undefined}>`, with today's collapsed or expanded content as children (the inner group `div`s stay until Task 9);
    - `WorkspaceSidebar` reads `useIsCompact()`: `collapsed = !compact && stored`, and `onCollapse` is undefined below `md`, where the drawer always shows the full nav;
    - `Props` gains `onNavigate?: (() => void) | undefined`;
    - the `aside` and `ax-panel` go.
  - `AgentView.tsx`: the header trigger at `:2078` → `<NavTrigger label="Open navigation" />`. Delete the `onOpenNav` prop (`:185`, `:393`) and the `NAV_TRIGGER_ATTR` import.
  - `lib/focus-when-ready.ts`: the `NAV_TRIGGER_ATTR` doc says `@project-ax/ui`'s `NavTrigger` renders this attribute, so the two strings must match.
  - `eslint-suppressions.json` (prune).
- Test:
  - `components/workspace/__tests__/responsive-shell.test.tsx`;
  - any of `WorkspaceSidebarState`, `WaitingOnYouDiamond`, `WorkspaceShellRouting`, `settings-return-focus` and `new-agent-return-focus` that breaks. All are expected to pass unchanged.

**What must not change:**
1. **Desktop:**
   - one `navigation 'Workspace'`, with BrandMark and "Hide sidebar" above it and UserMenu below it, all outside it;
   - collapse persists under `ax-workspace-sidebar-collapsed`;
   - the collapsed rail still holds exactly five named buttons.
2. **Compact:**
   - no nav on the page;
   - "Open navigation", carrying `data-nav-trigger`, is on the Today, Tasks, task, check-in and agent routes;
   - it opens a modal drawer; picking a destination closes it, and Search doesn't.
3. **Focus restores:** the compact Settings-close and new-agent restores land on the trigger.
4. **Resize:** a draft in the agent composer survives a resize across 768px (Task 6 checks it in a browser).

- [ ] **Step 1: Update the tests first.**
  - In `responsive-shell.test.tsx`, `renderAgentView(compact: boolean, onNavOpenChange = vi.fn())` renders `AgentView` inside `<AppShell compact={compact} navOpen={false} onNavOpenChange={onNavOpenChange} navLabel="Navigation" sidebar={<span />}>`.
  - `offers the roster from inside a thread` asserts the trigger has `NAV_TRIGGER_ATTR` and that a click calls `onNavOpenChange(true)`.
  - `above md the rail is still the inline column` renders with `compact={false}` and asserts there's no trigger.
  - Fix the header comment's reference to the deleted `src/__tests__/mobile-sidebar.test.tsx`.
  - Run the file. Expected: `offers the roster from inside a thread` fails, because today's AgentView draws its trigger only when handed `onOpenNav`.
- [ ] **Step 2:** Migrate as listed.
- [ ] **Step 3: Gate:**
  - `pnpm --filter @project-ax/ui build`
  - `pnpm --filter @ax/channel-web exec tsc --noEmit -p .`
  - `DOCKER_HOST=… pnpm --filter @ax/channel-web test`
  - `pnpm lint`
  - `pnpm lint:ui:prune` (counts only fall)
  - the ratchet → `ok`
- [ ] **Step 4:** Commit `refactor(channel-web): the workspace frame is AppShell + Sidebar; NavTrigger is the one hamburger`.

### Task 4: The Settings frame [tier: integration]

**Model:** sonnet, effort high (Task 3 sets the pattern).

**Files:**
- Modify:
  - `components/admin/AdminShell.tsx`:
    - the `Sheet` (`:139-148`) and the desktop/compact branch → `<AppShell compact={compact} navOpen={navOpen} onNavOpenChange={setNavOpen} navLabel="Settings navigation" sidebar={<AdminSidebar … onTabChange={(tab) => { setActiveTab(tab); setNavOpen(false); }} />}>`;
    - the compact row (`:152-155`) → `Inline justify="between"` holding today's Back button (S5b owns it) and `<NavTrigger label="Open settings navigation" />`;
    - the `flex-col gap-10` wrapper → `Stack gap="section"`.
  - `components/admin/AdminSidebar.tsx`:
    - `:108-113` → `<Sidebar label="Settings" header={<Button intent="quiet" icon={ArrowLeft} aria-label={`Back to ${backLabel}`} onClick={onBack}>{capitalized backLabel}</Button>}>`;
    - capitalise in JS, because the ui `Button` has no `capitalize`;
    - the "Settings" `p`, the local `NavSection` and the `Collapsible` stay as children until Task 10.
  - `components/admin/AdminPane.tsx`: its `main` becomes the scroll container `div`. The page column stays (S5b `SettingsPage`).
    - The frozen `no-raw-elements` count may not rise.
    - Drop the inner `<div className="min-w-0">` wrapper: in a column flexbox, `min-width` is the cross axis and has no automatic minimum, so it was a no-op.
    - Drop `ax-panel`, `font-sans` and `antialiased`: AppShell supplies the panel and the font.
  - `App.tsx:613`: delete the wrapper `div`.
  - `index.css`: delete `.ax-app-frame`, `.ax-app-panels`, `.ax-panel`, `.ax-settings-frame` (`:214-218`) and their `@media` lines (`:230-232`). After this task no file uses them; check with `grep -rn "ax-app-frame\|ax-app-panels\|ax-panel\b\|ax-settings-frame" packages/channel-web/src`.
  - `eslint-suppressions.json`
- Test:
  - `components/admin/__tests__/AdminSidebar.test.tsx`: add `renders the shared Sidebar`. `getByRole('complementary', { name: 'Sidebar' })` contains `getByRole('navigation', { name: 'Settings' })`, and the back button sits inside the aside but outside the nav. Today's aside has no name, so this fails first.
  - `AdminShell.test.tsx` and `src/__tests__/settings-return-focus.test.tsx` change only if they break; they are expected to pass unchanged.

**What must not change:**
1. **Desktop Settings:**
   - the back button is first in the sidebar and names its destination;
   - opening Settings focuses the page `h1` (TASK-510);
   - Escape doesn't close Settings (TASK-475);
   - an admin tab's node stays the same node across a tab switch.
2. **Compact Settings:**
   - no `complementary` on the page (AdminShell.test 392);
   - "Open settings navigation" opens a modal `dialog 'Settings navigation'`;
   - choosing a tab closes it;
   - the open drawer hides the pane's own "Back to workspace" (settings-return-focus 226).
3. **Look change, allowed by the directive:** Settings now has the workspace's floating-panel frame, and its sidebar is 258px.

- [ ] **Step 1:** Add the new AdminSidebar test and run it. Expected: it fails, because today's `aside` has no name. Run the admin and settings-return-focus suites to confirm today's baseline.
- [ ] **Step 2:** Migrate as listed.
- [ ] **Step 3:** Gate as in Task 3. If S2c has merged, prune also drops its `composites-only-preset` entries for the deleted classes.
- [ ] **Step 4:** Commit `refactor(channel-web): Settings uses the same AppShell frame and drawer as the workspace`.

### Task 5: Lock the frame [tier: sensitive]

**Model:** opus, effort max. It writes one-way state: whatever `eslint-suppressions.json` freezes here may only go down afterwards.

**Files:**
- Modify:
  - `packages/eslint-plugin-ui/rules/no-raw-elements.js`: split the message map so `aside` → `Sidebar`, `main` → `AppShell`, `footer` → `Sidebar (its footer slot)`. `div|section|article|header` keep theirs.
  - `packages/eslint-plugin-ui/__tests__/rules.test.js`
  - `eslint.config.mjs`: the channel-web block's `no-raw-elements` `elements` gains `'aside', 'main', 'footer'`. Refresh the block comment, which still lists only S3's modules: `badge` and `card` came with S4, and this card adds the tags.
  - `scripts/__tests__/ui-lint-wiring.test.js`
  - `eslint-suppressions.json`

- [ ] **Step 1:** Run `pnpm lint`. It must pass on the current file, which proves Tasks 3–4 added no violation that the regeneration could hide.
- [ ] **Step 2: Failing tests:**
  - in `rules.test.js`, invalid `const a = <aside />;` → `/Sidebar/`, `<main />` → `/AppShell/`, `<footer />` → `/Sidebar/`;
  - in `ui-lint-wiring.test.js`, `a new channel-web file with a raw <main> or <aside> errors` (lintText on `packages/channel-web/src/components/NewThing.tsx`, severity 2).

  Run `pnpm --filter @project-ax/eslint-plugin-ui test` and `pnpm test:scripts ui-lint-wiring`. Expected: fail.
- [ ] **Step 3:** Change the message map and the config.
- [ ] **Step 4: The widening**, each command on its own:
  1. Print the per-rule totals.
  2. `pnpm lint:ui:suppress`.
  3. `pnpm lint:ui:prune`.
  4. `git diff -U0 eslint-suppressions.json`. Expected: `ax-ui/no-raw-elements` +1 in `packages/channel-web/src/components/workspace/AgentRail.tsx` (its `aside`) and +1 in `packages/channel-web/src/components/SharedArtifactPage.tsx` (its `main`), and no other count changes.

  Any other delta is a violation that Tasks 3–4 introduced. Stop and fix it; don't freeze it. Report the totals before and after.
- [ ] **Step 5: Verify:**
  - `pnpm lint` exits 0;
  - `git fetch origin && node scripts/ui-suppressions-ratchet.mjs origin/main` prints the `no-raw-elements` "elements widened" line and `ok`;
  - `pnpm test:scripts` passes, including the untouched `ui-suppressions-ratchet.test.js`.
- [ ] **Step 6:** Commit `feat(lint): the frame is locked — raw aside, main and footer point at Sidebar and AppShell`.

### Task 6: Before/after on kind — the frame [tier: integration]

**Model:** opus, effort high (judgment).

**The user's directive, verbatim, for this comparison:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements". Judge function, not look.

**Setup:** the S4/S2c harness.
- **BEFORE** is a detached worktree at `git merge-base HEAD origin/main`; **AFTER** is this branch.
- In each, run `pnpm --filter @project-ax/ui build && pnpm --filter @ax/channel-web build`.
- Run `kubectl --context kind-ax-next-dev -n ax-next port-forward svc/ax-next-host 19090:9090`.
- In each worktree's `packages/channel-web`, run `AX_BACKEND_URL=http://localhost:19090 pnpm exec vite preview`, on :5173 (before) and :5174 (after).
- **Auth:** a temporary session row and a signed `ax_auth_session` cookie, per the user-memory note `reference_headless_authed_chat_kind.md`. Delete the row afterwards and re-count.
- **Capture script:** model it on `~/ax-ui-eval/s2c-before-after/capture.mjs`.
- **Missing data** (a waiting agent, a long chat title) may be injected with Playwright routes in the test browser only. **Nothing is written to the cluster** except that session row.

**Matrix:** light and dark × 1440 and 390.

**Checks, each with a same/changed verdict:**
- Desktop workspace:
  - every sidebar destination opens its route: Today, Tasks, switch agent, a chat, New chat, the user menu → Settings;
  - collapse and expand, and the state survives a reload;
  - the landmarks (aria snapshot of the sidebar).
- 390 workspace:
  - "Open navigation" on Today, Tasks and an agent chat;
  - the drawer is modal;
  - picking Tasks closes it; Search keeps it open;
  - Escape and Close return focus to the trigger;
  - user menu → Settings → "Back to workspace" lands focus on the trigger.
- Settings at 1440:
  - the back button;
  - switching tabs keeps focus on the clicked item;
  - Administration expands and collapses;
  - a long tab (Usage) scrolls inside the pane.
- Settings at 390: the drawer, picking a tab closes it, Back.
- **Resize:** type a composer draft at 1440, resize to 390 and back. The draft is kept.
- axe serious/critical, before vs after, on each screen.

**Output:** `~/ax-ui-eval/s5a-before-after/frame/` holds `REPORT.md`, `before/`, `after/` and `results.json`. **Never commit it** (dev data, public repo).

**`REPORT.md`:**
- the verdict table;
- look-only differences, listed as notes;
- anything lost or broken. Fix it in this PR with a test that would have caught it, or file a card if it was there before S5a.

If kind is unreachable, say so. Then the jsdom contracts and the Task 2 stories stand, and the PR body says the walk is pending.

### Task 7: Docs, the full gate, the PR [tier: mechanical]

**Model:** sonnet, effort medium.

**Files:**
- `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`:
  - **The S5a row (`:45`), the stale line:** "drop Button `navigation`/`settings-nav`/`settings-row`". `settings-row` was already removed by S4b (#1271, `a941e8e2a`). Rewrite the scope as:
    - `AppShell`, `Sidebar` (with `header`/`footer` slots, which are the spec's Header and Footer), `NavTrigger`, `NavSection`, `NavItem`;
    - migrate the workspace frame, AdminShell and every nav row;
    - drop Button `navigation`/`settings-nav`;
    - shipped as S5a-1 frame and S5a-2 rows.

    Add "**S5a-1 built**" to the done-when.
  - **The switch-on bullet (`:17-25`):** add S5a-1's part, `no-raw-elements` also covers `aside`/`main`/`footer`. Keep the S2c wording if S2c merged.
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`, the §5.4 `AppShell` row: add one sentence. `Header` and `Footer` are `Sidebar`'s `header`/`footer` slots, and `NavTrigger` opens the compact drawer. That way the next reader doesn't look for exports that don't exist.
- `DESIGN.md:123`, `:127`:
  - "18px outer padding" → 16px (the `lg` token);
  - "Workspace and Settings share this frame" is now true, so keep it;
  - below 768px the navigation moves into the AppShell drawer, not "their existing sheets".
- `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`: an "S5a follow-ups" section in the doc's voice:
  - **`inert` behind a modal:** the drawer and `ConfirmAction` leave focusable controls under `aria-hidden` (Radix's `hideOthers`); `inert` on the page behind would satisfy axe's `aria-hidden-focus`, so stories could show a real page behind them;
  - **the admin pane's padding and 760px column, AgentRail's `aside`, SharedArtifactPage's `main`/`header`:** S5b;
  - **the `header` raw-element ban:** S5b, with `PageHeader`;
  - if S2c merged, tick its "hand-written `ax-*` classes … leave with S5a" item for the shell classes.

- [ ] **Step 1:** Make the doc edits.
- [ ] **Step 2: The full pre-PR gate** (Global Constraints), every item green. If a Docker-backed file times out waiting for a container slot, re-run it alone and report both runs.
- [ ] **Step 3:** Commit `docs: S5a-1 frame — roadmap, spec note, DESIGN.md frame, follow-ups`.
- [ ] **Step 4: The PR body:**
  - the directive paragraph;
  - the PR split, saying S5a-2 follows from main after this merges;
  - the ratchet's widening line;
  - the a11y contract rows this PR touches;
  - Task 6's report summary (no screenshots attached; they hold dev data);
  - "Boundary review: none — no hook or IPC surface changes";
  - "security-checklist: not required — no dependency, sandbox, IPC or untrusted-content change".

---

## PR S5a-2 — nav rows

Start only after S5a-1 is **merged into main**; see the PR split. All S5a-1 interfaces are on main by then.

### Task 8: `NavSection` and `NavItem` [tier: sensitive]

**Model:** opus, effort max.

**`security-checklist`: required (light).** `NavItem` renders labels that are untrusted model or agent output: chat titles and agent-written file names. Record the note in the task report:
- labels are React text nodes only;
- no `dangerouslySetInnerHTML`;
- no new dependency or reach.

**Files:**
- Create:
  - `packages/ui/src/internal/sidebar.ts`
  - `packages/ui/src/components/Nav.tsx` (`NavSection`, `NavItem`)
  - `packages/ui/src/components/Nav.stories.tsx`
- Modify:
  - `Sidebar.tsx`: provides `SidebarContext`
  - `index.ts`, `props.test-d.ts`, `ui.css`
  - `Sidebar.stories.tsx` and `AppShell.stories.tsx`: placeholder Buttons → `NavSection`/`NavItem`
  - `packages/ui/stories-test/stories.spec.ts`
  - `packages/ui/src/foundation/__tests__/contrast.test.ts`
- Test: `packages/ui/src/__tests__/nav.test.tsx`

**Interfaces (produces):**
```ts
// internal/sidebar.ts — not exported
export interface SidebarState { collapsed: boolean }
export const SidebarContext: React.Context<SidebarState | null>;   // null outside a Sidebar (drawer: collapsed false)

export type NavSectionProps = {
  label: string;                       // names the list (inside a Sidebar) or the nav landmark (on its own)
  density?: ListDensity;               // 'compact' for a long history list
  fill?: boolean;                      // inside a Sidebar: takes the remaining height and scrolls on its own
  children: ReactNode;                 // NavItems
} & (
  | { hideLabel?: boolean; collapsible?: never }
  | { collapsible: { open: boolean; onOpenChange: (open: boolean) => void }; hideLabel?: never }
);
export interface NavItemAttention { count: number; label: string }   // { count: 2, label: 'waiting on you' }
export interface NavItemProps {
  label: string;
  icon?: LucideIcon | undefined;
  current?: boolean;
  attention?: NavItemAttention | undefined;
  trailing?: ReactNode;                // a row control, e.g. the chat row's ⋮ menu
  disabled?: boolean;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
  ref?: Ref<HTMLButtonElement>;
}
export function NavSection(props: NavSectionProps): ReactElement;
export function NavItem(props: NavItemProps): ReactElement;
```

**`NavSection` behaviour:**
- **Inside a `Sidebar`:**
  - no landmark;
  - the label shows as a quiet caption line (never a heading), unless `hideLabel` is set or the Sidebar is collapsed;
  - then `<ul role="list" aria-label={label}>` (`role` because Safari drops list semantics from a `list-style: none` `ul`, as List does).
- **On its own:** `<nav aria-label={label}>` holding the optional visible label and an unnamed `<ul role="list">`.
- **`collapsible`:**
  - the label is a `Collapsible.Trigger` button named by the label, with an `aria-hidden` chevron and `aria-expanded`;
  - the list is `Collapsible.Content`, absent while closed;
  - it is controlled; the caller owns `open`.
- **`fill`**, inside a Sidebar only: `flex-1 min-h-none` on the section, and its list scrolls.
- **Rows have no dividers.** This isn't a `List`.
- **`density`:**
  - `comfortable` (default): 40px rows (`control-md`) at md+;
  - `compact`: 36px (`control-sm`);
  - either way, 44px (`touch`) below md.

  It reaches NavItem through an internal context, like List's.

**`NavItem` behaviour:**
- **Structure:** one `<li>` holding a `<button type="button">`, then `trailing` in the same `li`, outside the button.
- **The one active style:**
  - `current` → `aria-current="page"`, `accent-soft` fill and `accent` text (the icon inherits the colour);
  - not current → `fg` text and a `muted` fill on hover;
  - label text is `body`, and `body-strong` when current (DESIGN.md: "selected rows use medium weight");
  - the focus ring is drawn inside the row (`focus-visible:ax-outline-offset-inset`), so a scrolling section can't clip it.

  One class map serves the expanded row and the collapsed rail.
- **Label:** one line, truncated, with `title={label}`.
- **`attention` with `count > 0`:**
  - after the label: `StatusBadge tone="warning" size="sm" dot` holding the count;
  - the button's `aria-label` is `` `${label} ${count} ${attention.label}` ``, so its visible "Today 2" starts the name (WCAG 2.5.3);
  - `count <= 0` → no badge, and the name is the label.
- **`trailing`:**
  - never calls `onSelect`;
  - at md+ it is transparent until the row is hovered, focus is within it, or it holds an open menu (`[data-state=open]` inside it);
  - below md it is always shown;
  - it isn't rendered in a collapsed Sidebar.
- **In a collapsed `Sidebar`:**
  - a square, icon-only button (`control-md`) with a Radix tooltip on the right showing `label` (`TOOLTIP_CLASS` from `IconButton`);
  - `aria-label` is the name above, always set;
  - `attention` draws `StatusMark tone="warning"` at the corner instead of the badge;
  - the active classes are the same.

  Without `icon` there, in development only: `console.error('NavItem: a collapsed Sidebar shows icons only — give "<label>" an icon.')` once per mount, copying `useNestingGuard`. It still renders.
- **`disabled`** → the `disabled` attribute. **`ref`** → the button.
- **The drawer** provides `SidebarContext {collapsed: false}`.

- [ ] **Step 1: Write the failing tests:**
  - `inside a Sidebar a NavSection is a named list, not a landmark`: exactly one `navigation` (the Sidebar's), `getByRole('list', { name: 'Chats' })`, one `listitem` per NavItem.
  - `on its own a NavSection is a nav landmark named by its label`: `getByRole('navigation', { name: 'Settings sections' })`.
  - `the label shows unless hideLabel, and is never a heading`.
  - `collapsible: a button named by the label toggles the list, and closed items are out of the tree`.
  - `only the current item carries aria-current="page"`: the others carry no attribute at all.
  - `current is one style in both rail states`: the button has `ax-bg-accent-soft` and `ax-text-accent`, expanded and collapsed; non-current items have neither.
  - `onSelect receives the click event; disabled blocks it; ref reaches the button`.
  - `attention`:
    - name `Today 2 waiting on you`;
    - `within(button).getByText('2')`;
    - `button.querySelector('svg[data-shape="diamond"][data-tone="warning"]')` is not null in both rail states;
    - count 0 → name `Today`, no svg.
  - `trailing`: a click on it doesn't call `onSelect`; Tab order is the row button, then the trailing control, then the next row.
  - `collapsed Sidebar`:
    - icon-only buttons whose `aria-label` is set;
    - no trailing;
    - no section labels;
    - a missing icon logs once in development and stays silent in production.
  - `a long label truncates with its full text in title`.
  - `labels are text`: the label `<img src=x onerror=alert(1)>` leaves no `img` in the container and shows the text.
  - `adds no headings`.
  - SSR (a collapsible open, a collapsed Sidebar): no `style=`.
  - Type tests:
    - `className`/`style` rejected;
    - `NavItem` without `onSelect` is an error;
    - `NavSection` with both `collapsible` and `hideLabel` is an error;
    - `attention` without `label` is an error.
- [ ] **Step 2:** Run them. Expected: they fail.
- [ ] **Step 3:** Implement, export (`NavSection`, `NavSectionProps`, `NavItem`, `NavItemProps`, `NavItemAttention`) and run `gen`. Add `check('accent.base on accent.soft (NavItem current)', accent[t].base, accent[t].soft, 4.5)` to `contrast.test.ts`, so the pair doesn't rest on `info` aliasing `accent`.
- [ ] **Step 4: Stories** (`Components/Nav`):
  - `InSidebar`:
    - a hidden-label "All agents" section: Today (current, attention 2) and Tasks;
    - a visible "Chats" section, `compact`, `fill`, with three items, each with an `IconButton label="Options for …"` trailing;
    - a status line shows the last chosen item, so the story-spec can tell a selection from a trailing click.
  - `CollapsibleOpen` and `CollapsibleClosed`.
  - `Standalone`: section nav, icons, one current.
  - `CollapsedRail`: Today attention diamond.
  - `LongLabel`: an 80-character current label with a trailing control in a 258px Sidebar.

  Switch the Sidebar and AppShell stories to NavItems.
- [ ] **Step 5: `stories.spec.ts`:**
  - `components-nav--long-label stays inside the sidebar`:
    - the label is truncated (`scrollWidth > clientWidth`);
    - every `li`, button and `[title]` ends inside the 258px column;
    - the trailing button is ≥ 36px;
    - nothing scrolls sideways.
  - `components-nav--in-sidebar: a trailing click never selects`: click the ⋮ of a non-current row; the status text is unchanged.
- [ ] **Step 6:** Run `stories:update` (Docker) and the verify run: axe clean, and the PNGs committed. The Sidebar and AppShell PNGs change, because they now show NavItems. No other existing PNG may change.
- [ ] **Step 7:** `pnpm --filter @project-ax/ui test`, `typecheck` and `build` pass.
- [ ] **Step 8:** Commit `feat(ui): NavSection and NavItem — one active-row style`.

### Nav row migration guide (Tasks 9–10)

| Today | Becomes |
|---|---|
| a nav destination row (Button `navigation`/`settings-nav`, `SidebarRow`, `RailRow`, a hand-rolled `bg-primary-soft text-primary` row) | `NavItem current={…}` |
| `data-active` / a "selected" class | `current`; tests assert `aria-current="page"` |
| an action row in the nav (New chat, Search, Search chats) | `NavItem` without `current` |
| a group of rows (`div` or `ul`) | `NavSection` (`hideLabel` when there's no visible label) |
| a row's menu | `trailing`, keeping its trigger name ("Options for …") until S6a's `Menu` |
| icons typed `ComponentType<SVGProps<…>>` | `LucideIcon` |
| `data-return-focus` on a row | a `ref`, with `focusAfterRemoval(() => ref.current)` |

### Task 9: Workspace rows [tier: integration]

**Model:** opus, effort high.

**Files:**
- Modify:
  - `components/workspace/WorkspaceSidebar.tsx`:
    - Today and Tasks → `NavItem icon={Inbox|ListChecks} current={route === …}` in `NavSection label="All agents" hideLabel`;
    - Today gets `attention={pendingCount > 0 ? { count: pendingCount, label: stateWord('waiting').toLowerCase() } : undefined}`;
    - the switcher's `border-t` div → `Divider`;
    - the collapsed rail: the same two NavItems, the switcher, then `NavSection label="Chat actions" hideLabel` with `NavItem icon={Plus} label="New chat"` and `NavItem icon={Search} label="Search chats"` (it still expands the rail and opens search);
    - the `iconRow` helper, `IconTooltip` and the `navigation` Buttons go.
  - `components/workspace/SidebarChats.tsx`:
    - New chat and Search → NavItems in `NavSection label="Chat actions" hideLabel`;
    - New chat keeps `disabled={actionBusy}` and gains a `ref`;
    - the search box (`InputGroup`, S6a's) takes the Search item's place while searching;
    - the action `Notice` and the read-error `AsyncState` sit before the chats;
    - the chats → `NavSection label="Chats" density="compact" fill`, each `NavItem label={c.title} current={openId === c.id} trailing={menu(c.id, c.title)}`;
    - with no matching title, the existing `role="status"` line renders in that section's place (an empty `fill` section would push it to the bottom);
    - the ⋮ trigger drops its absolute and opacity classes and keeps `aria-label`, `disabled` and the non-modal menu;
    - `ROW` and the `data-return-focus` go;
    - delete → `focusAfterRemoval(() => newChatRef.current)`.
  - `lib/focus-after-removal.ts`: `focusAfterRemoval(...targets: readonly FocusTarget[])`. `FocusTarget` comes from `focus-when-ready.ts`; strings still work for its 17 call sites in 14 files.
  - `index.css`: delete `.conversation-title-fade` (`:209-212`).
  - `eslint-suppressions.json`
- Test:
  - `components/workspace/__tests__/{WorkspaceSidebarState,WorkspaceShellRouting,WorkspaceShellSidebarChats,SidebarChats}.test.tsx`
  - `lib/__tests__/focus-after-removal.test.ts`
  - `WaitingOnYouDiamond.test.tsx` and `WorkspaceShell.test.tsx` pass **unchanged**.

- [ ] **Step 1: Convert and add tests.** Confirm the changed ones fail.
  - `data-active` → `aria-current`:
    - WorkspaceSidebarState 156-157: Tasks `page`, Today none;
    - WorkspaceShellRouting 186-213.
  - WorkspaceShellSidebarChats 126-128: `region 'Chats'` → `list 'Chats'`.
  - SidebarChats 66: `within(getByRole('list', { name: 'Chats' })).getAllByRole('listitem')`, because New chat and Search are list items now.
  - New in SidebarChats: `deleting a chat parks focus on New chat`. Confirm the delete, then `await waitFor(() => expect(document.activeElement).toBe(getByRole('button', { name: 'New chat' })))`.
  - New in WorkspaceSidebarState: `Today and Tasks say which one is current`.
  - New in the lib test: `a finder target is focused after the opener leaves`.
- [ ] **Step 2:** Migrate. Then `grep -rnE 'variant="navigation"|data-active|conversation-title-fade|return-focus="sidebar-chats"' packages/channel-web/src/components/workspace packages/channel-web/src/index.css` must return nothing. `AdminNavItem`'s `data-active` goes in Task 10.
- [ ] **Step 3:** Gate as in Task 3.
- [ ] **Step 4:** Commit `refactor(channel-web): workspace nav rows are NavItems — Today, Tasks, chats, the icon rail`.

### Task 10: Settings, agent settings and Files rows [tier: integration]

**Model:** sonnet, effort high (Task 9 sets the pattern).

**Files:**
- Modify:
  - `components/admin/AdminSidebar.tsx`:
    - the "Settings" `p` and the local `NavSection` → `NavSection label="Settings"` with `NavItem current={activeTab === item.id}`;
    - the Administration `Collapsible` → `NavSection label="Administration" collapsible={{ open: expanded, onOpenChange: setExpanded }}`, keeping the derived open/close logic;
    - delete the dead `icon` fields and their lucide imports from `USER_NAV`/`ADMIN_NAV`; the admin nav shows no icons, as today;
    - `ADMIN_NAV` stays exported.
  - `components/workspace/AgentSettings.tsx`:
    - the desktop nav (`:254-279`) → `NavSection label="Settings sections" hideLabel`, standalone, with `NavItem icon={Icon} label={label} current={id === section} onSelect={() => onSection(id)}`;
    - `SectionCopy.Icon` is typed `LucideIcon`;
    - the `SidebarRow` and (if unused) `cn` imports go;
    - a width wrapper around the nav may stay. S5b's page frame owns that column, and a counted raw element may only replace one.
  - `components/workspace/AgentFiles.tsx`:
    - `RailRow` (`:119-163`) → `NavItem icon={kind === 'dir' ? Folder : FileText} label={e.name} current={e.path === durableSelected}`, with `ref` on the selected row only (as today);
    - the list → `NavSection label="Files and folders" hideLabel`, standalone;
    - the folder chevron is dropped (the folder icon says it); a look change.
  - `eslint-suppressions.json`: hand-delete the keys for `packages/channel-web/src/components/SidebarRow.tsx` and `…/admin/BundleFileView.tsx`, then prune.
- Delete:
  - `components/admin/AdminNavItem.tsx`
  - `components/SidebarRow.tsx`
  - `components/admin/BundleFileView.tsx` and `components/admin/__tests__/BundleFileView.test.tsx`. No caller exists (`grep -rn BundleFileView packages/channel-web/src` lists only these two). Its security pin, "no `img` from a path", now lives in Task 8's `labels are text`.
- Test:
  - `components/admin/__tests__/{AdminShell,AdminSidebar}.test.tsx`
  - `src/__tests__/admin-settings.test.tsx`
  - `components/workspace/__tests__/AgentFilesCompact.test.tsx`
  - `AgentSettings.test.tsx`, `AgentViewSharing.test.tsx`, `AdminShellHeadings.test.tsx` and `settings-return-focus.test.tsx` pass **unchanged**.

**What must not change:**
- Admin item order and exact button text.
- Administration is open when an admin tab is active, closes on returning to a personal tab, and can still be expanded by hand.
- The clicked item keeps focus, and stays the same node, across a tab switch.
- Agent settings: exactly one current item, the outline `['h1: Quill settings', 'h2: …']`, and the unchanged compact list.
- Files: focus returns to the selected row from the phone viewer, folders re-list in place, and file names are plain strings.

**Layout note (a look change under the directive):** between 768 and 1023px the agent settings section nav stacks above the section; today it wraps into a row. S5b's `DetailPage` owns the section-nav layout.

- [ ] **Step 1: Convert the tests.** Confirm the changed ones fail.
  - `data-active` → `aria-current`:
    - AdminShell.test 169/190/215/244/247-248, and the `active()` helper at 271 becomes `getAttribute('aria-current') === 'page'`;
    - AdminSidebar.test 105/121/159;
    - admin-settings 130-143, where the same-node check stays.
  - AgentFilesCompact 182: `toHaveClass(…bg-primary-soft…)` → `toHaveAttribute('aria-current', 'page')`.
- [ ] **Step 2:** Migrate and delete. Then `grep -rnE "SidebarRow|sidebarRow|AdminNavItem|BundleFileView|RailRow|settings-nav" packages/channel-web/src` must return nothing outside `components/ui/button.tsx` (Task 11 removes it).
- [ ] **Step 3:** Gate as in Task 3.
- [ ] **Step 4:** Commit `refactor(channel-web): Settings, agent settings and Files use NavItem; SidebarRow, AdminNavItem and BundleFileView deleted`.

### Task 11: One active-row style, locked [tier: sensitive]

**Model:** opus, effort max (one-way suppressions state and the done-when wall).

**Files:**
- Modify:
  - `packages/channel-web/src/components/ui/button.tsx`: remove the `navigation` and `settings-nav` variants. `theme-contrast.test.ts` reads this file's single `variant: {…}` block, which stays one block.
  - `no-raw-elements.js`: `nav` → `Sidebar / NavSection`
  - `rules.test.js`
  - `eslint.config.mjs`: `elements` gains `'nav'`
  - `ui-lint-wiring.test.js`
  - `eslint-suppressions.json`
- Create: `packages/channel-web/src/__tests__/nav-convention.test.ts`, modelled on `rows-status-convention.test.ts` (comments stripped; `components/ui/` and tests skipped; exact-file allow-lists, each with a reason).

**The convention test fails on:**
- an `aria-current` attribute: the current state comes from `NavItem`. Allow-list: none.
- `data-active`.
- a quoted class string that holds both exact tokens `bg-primary-soft` and `text-primary`. A variant-prefixed token such as `data-[state=on]:bg-primary-soft` is a pressed toggle (ChatPanelToggles, ConnectorToolPermissions), not a row, so it doesn't match. Allow-list: `components/admin/BundleDiffView.tsx`, "an added diff line's tint, not a row state".

- [ ] **Step 1:** Run `pnpm lint`; it passes on the current file.
- [ ] **Step 2: Failing tests:**
  - `<nav />` → `/NavSection/` in `rules.test.js`;
  - the wiring test: a new file's raw `<nav>` errors;
  - the convention test.

  Prove the convention test bites by adding scratch files with each banned form, watching them fail, then deleting them.
- [ ] **Step 3:** Remove the variants (`pnpm --filter @ax/channel-web exec tsc --noEmit -p .` proves no caller is left), change the message, and widen the config.
- [ ] **Step 4: The widening:** run suppress, then prune, then diff. Expected: **no** count changes, because no raw `nav` remains. Any delta → stop and explain.
- [ ] **Step 5: Verify:** `pnpm lint`; the ratchet's "elements widened" line and `ok`; `pnpm test:scripts`; `pnpm --filter @ax/channel-web test src/__tests__/nav-convention.test.ts src/__tests__/theme-contrast.test.ts`.
- [ ] **Step 6:** Commit `feat(lint): one active-row style — Button nav variants gone, raw nav banned, convention test`.

### Task 12: Before/after on kind — the rows [tier: integration]

**Model:** opus, effort high (judgment).

**The user's directive, verbatim, for this comparison:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements". Judge function, not look.

**Setup:** as in Task 6. BEFORE is main with S5a-1; AFTER is this branch. Output goes to `~/ax-ui-eval/s5a-before-after/rows/` and is never committed.

**Checks (light and dark × 1440 and 390, plus 900 for agent settings):**
- **Today and Tasks:** current state (the aria snapshot shows `aria-current`), and Today's count with a waiting item ("Today N waiting on you" + the diamond), in both rail states. Inject a waiting decision if kind has none.
- **Chats:**
  - the open chat is current;
  - ⋮ reveals on hover and focus and is always shown at 390;
  - Rename, Export and Delete work, and after Delete, focus is on New chat;
  - Search filters, the no-match status shows, and Escape returns focus;
  - New chat works;
  - an injected 80-character title truncates inside the 390 drawer.
- **Collapsed rail:** icons, tooltips, and "Search chats" expands into the search box.
- **Settings:**
  - the current tab;
  - Administration opens and closes, and opens itself when you land on an admin tab;
  - the 390 drawer.
- **Agent settings:** the current section at 1440 and 900, and the compact list at 390.
- **Files rail:** a folder re-lists in place; the selected file is current; at 390, Back from the viewer focuses the row.
- **axe** serious/critical, before vs after.
- **Smoke:** run `scripts/check-agent-connector-layout.mjs` and `scripts/check-routines-layout.mjs` per their headers. Run `check-agent-memory-layout.mjs` and `check-workspace-composer-layout.mjs` against `main` too. If they fail there as well, record them as stale for the Task 13 follow-ups rather than fixing them.

**`REPORT.md`:** the verdict table, look-only notes, and anything lost (fix it here with a test, or card it).

### Task 13: Docs, the full gate, the PR [tier: mechanical]

**Model:** sonnet, effort medium.

**Files:**
- **Roadmap:**
  - the S5a row → "**Built (S5a-1 frame, S5a-2 rows)**";
  - the switch-on bullet adds `nav` (S5a-2).
- **`DESIGN.md`:**
  - `:116`, the Navigation line: nav labels use the `body` text role, `body-strong` when selected;
  - `:145`, Buttons: drop the `navigation` variant sentence;
  - `:149`, Navigation: "Every navigation row is `NavItem` from `@project-ax/ui`: one selected style (`aria-current`, accent-soft fill), in the column, the icon rail and the drawer. Section labels come from `NavSection`."
- **Follow-ups doc:**
  - Tick the S4 items S5a closed:
    - "`ListRow` has no current-item state", for SidebarChats (`NavItem current`);
    - "`BundleFileView`'s selectable file list" (deleted).
  - Add the S5a-2 follow-ups:
    - **`NavItem` as a link (`href`):** workspace destinations have URLs, and real links would open in a new tab. That is a behaviour change, so it needs its own card.
    - **`SidebarSectionLabel`** now only labels UserMenu's version footer; it goes with S6a's `Menu`.
    - **BrandMark** (inline `style`, `ax-brand`) sits in the sidebar header: a composite, or a package `Brand` alongside S5b's `FocusPage`.
    - **AgentSwitcher, UserMenu and the chat search box** → S6a.
    - **The agent settings section nav at 768–1023px** → S5b `DetailPage`.
    - **`no-classname`'s missing `components` option** (the ratchet already reads it).
    - **The two stale check scripts**, if Task 12 confirmed them.
- [ ] **Step 1:** Make the doc edits.
- [ ] **Step 2:** The full pre-PR gate, as in Task 7.
- [ ] **Step 3:** Commit `docs: S5a built — roadmap, DESIGN.md navigation, follow-ups`.
- [ ] **Step 4: The PR body:**
  - the directive paragraph;
  - "one active-row style": the convention test and the deleted components;
  - the ratchet line;
  - the a11y contract;
  - Task 8's security note (light);
  - Task 12's report summary;
  - "Boundary review: none — no hook or IPC surface changes".
