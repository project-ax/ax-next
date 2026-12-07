# S5b-1 — Page headers, sections and the admin pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `Section`, `ListPage` and `SettingsPage` (with the internal `PageHeader` and scope marker) in `@project-ax/ui`, and move every Settings/admin tab and the Tasks page onto them. `AdminPane`, `AdminPaneHeader`, `SettingsActions`, `SettingsActionsContext` and `SettingsHelp` are deleted.

**USER DIRECTIVE (binding on every task, review and before/after comparison), verbatim:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

**Architecture:**
- **Package.** A page type (`ListPage`, `SettingsPage`) is a frame. It renders the page's header and owns the width, padding, scrolling, heading context and `NavTrigger`. The body goes in as children. `Section` is the one way to title a block: it reads the heading level from context and gives its children the next one.
- **Admin.** Each admin tab renders its own page type. `AdminShell` keeps the focus-on-open and the phone exit and hands both to the tabs through a channel-web context. One map, `ADMIN_PAGES`, holds each tab's title and description.
- **Transition.** `AdminShell` keeps the old frame for the tabs that have not moved yet (a `LEGACY_FRAME` set), so each task lands green. Task 8 deletes the set and the old frame.

**Tech Stack:** React 19, TypeScript (`exactOptionalPropertyTypes` on), Tailwind 3.4.19 via the restricted `ax-` preset, lucide-react, Vitest + jsdom + Testing Library, Storybook 10 with Playwright + axe in the digest-pinned Docker image (`pnpm --filter @project-ax/ui stories:update`). **No new dependencies.**

**Spec:** `docs/superpowers/specs/2026-12-07-project-ax-ui-s5b-pages-design.md`. It is under the agent-first UI spec `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`, §5.4 and §6.3 rules 1, 2, 3 and 9. Roadmap card **S5b Headers + archetypes** (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:47`). This plan is PR 1 of 3 (spec §6). S5b-2 and S5b-3 get their own plans, cut from main after this merges.

## Global Constraints

- One `h1` per page, rendered only by a page type. Heading levels below it come from `Section` nesting, never from the call site.
- Scope marker copy, exact: `Workspace setting — applies to everyone`.
- Widths come from the `width` tokens only: `ListPage` = `wide` (900px), `SettingsPage` = `content` (680px).
- Package rules (spec §5.3): restricted `ax-` preset, token scales only, no `className`/`style` passthrough props, and no media queries in the package. Compact comes from `ShellContext`.
- `PageHeader` never focuses itself. Focus moves only when a caller calls `titleRef.current.focus()`.
- channel-web: new code adds no lint suppressions. Every task that removes violations runs `pnpm lint:ui:prune` and stages `eslint-suppressions.json`. Never hand-edit that file.
- `packages/ui` writes need the `.ax-ds-task` marker in the worktree root (`scripts/hooks/guard-ds-writes.mjs`).
- Out of scope for S5b-1. These belong to S5b-2 or S5b-3 and stay untouched:
  - `PageHeader` `status`, `density`, `back.href`;
  - `SettingsPage nav`, `DetailPage`, `WorkspacePage`, `FocusPage`, `BasePage`;
  - the `header`/`h1` lint bans;
  - `AgentSettings`, `TodayView`, `TaskPage`, `TaskCheckinPage`, `AgentView`, `WorkspaceHeader`.
- Shared bodies: `SkillsAppStore` (with `fixedAgentId`), `RoutinesTab` (with `agentId`), `AgentSelfImprovementSection`, `RoutineConsentSection` and `WebhookAddressFields` also render inside AgentSettings. In S5b-1, convert only the raw `h2`/`h3` there, which already are headings, so the outline doesn't change. Their `Text role="body-strong"` titles wait for S5b-2.
- Tests: `pnpm --filter @project-ax/ui build` before running channel-web tests against package changes. Every run of channel-web's tests also runs `pnpm --filter @ax/channel-web exec tsc -b`; its tsc covers test files.

## Review Focus

1. **Settings opened on any tab, while that tab is still loading.** Focus must land on that tab's `h1`, as it does today. This includes deep links: `initialTab` from `/?admin=slack` and the rail's "Fix this" → AI model keys. A tab that returns an early loading or error branch outside its page type would leave focus on `<body>`. Test: Task 4, all 14 tab ids, with `fetch` that never resolves.
2. **Resizing across `md` while typing.** Compact flips, and a draft in a field inside a page must survive (`AppShell` already promises "the page never remounts when `compact` flips"). Test: Task 2.
3. **Deleting the last row.** After a confirmed removal (sign-in provider, connector, skill), focus must land on the page's primary action, as the `data-return-focus` selectors did. The package `Button` takes no `data-*` props, so those selectors become `ref` finders. Test: Tasks 4 and 5.
4. **Settings on a phone.** The "Back to chat" exit (the caller's `backLabel`) must still be there and close Settings. On desktop no page-level back appears, because the sidebar's own back is the exit. Test: Task 4.
5. **A non-admin person on a shared page.** The scope marker shows on the Administration group's pages and on admin-only sections, and never on what a non-admin sees. Non-admin Storage has no "Workspace" section and no marker. Test: Tasks 4 and 6.

---

### Task 0: Worktree setup

**Files:**
- Create: `.ax-ds-task` (empty; gitignored marker)
- Create: `.claude/memory/decisions/<date>-S5B-1.md` (via the script)

- [ ] **Step 1:** In `/Users/vpulim/dev/ai/ax-next-ui-s5b-1`, run `touch .ax-ds-task && git check-ignore .ax-ds-task`. Expected: the path is printed, which means it is ignored.
- [ ] **Step 2:** Run `target=$(scripts/memory-write-target.sh --shard decisions S5B-1); mkdir -p "$(dirname "$target")"; echo "$target"`. Write the decisions shard there: one row per "my call" listed under *Decisions* at the end of this plan.
- [ ] **Step 3:** Commit the plan and the shard: `git add docs/superpowers/plans/2026-12-07-project-ax-ui-s5b-1-admin-pages.md "$target" && git commit -m "(ds) S5b-1 plan and decisions"`.

---

### Task 1: `Section` and the scope marker

**Files:**
- Create: `packages/ui/src/internal/ScopeMarker.tsx`
- Create: `packages/ui/src/components/Section.tsx`, `packages/ui/src/components/Section.stories.tsx`
- Create: `packages/ui/src/__tests__/section.test.tsx`
- Modify: `packages/ui/src/index.ts` (export `Section`, `SectionProps`)
- Modify: `packages/ui/src/__tests__/ssr.test.tsx` (add `Section` renders to the no-inline-style sweep)

**Interfaces:**
- Produces: `ScopeMarker(): JSX.Element`, internal and not exported. It renders one meta line with exactly the copy `Workspace setting — applies to everyone`; the icon is the builder's choice.
- Produces:
  ```ts
  export interface SectionProps {
    title: ReactNode;
    description?: ReactNode | undefined;
    action?: ReactNode | undefined;      // secondary/quiet controls, right of the title
    scope?: 'workspace' | undefined;
    titleHidden?: boolean | undefined;   // heading kept for screen readers only
    children: ReactNode;
  }
  export function Section(props: SectionProps): JSX.Element
  ```
  It renders a `section` with `aria-labelledby` set to its heading's `useId()` id. The heading level L comes from `HeadingLevelContext` (default 2). The section's `Heading` renders at L, and children see L + 1. `collapsible` is **not** shipped: no S5b-1 page collapses a titled section (spec §7).

- [ ] **Step 1: Write the failing tests** in `section.test.tsx`:
  ```tsx
  it('heads itself at the context level and gives its children the next one', () => {
    render(<Section title="Outer"><Section title="Inner"><Section title="Deep">x</Section></Section></Section>);
    expect(screen.getByRole('heading', { name: 'Outer' }).tagName).toBe('H2');
    expect(screen.getByRole('heading', { name: 'Inner' }).tagName).toBe('H3');
    expect(screen.getByRole('heading', { name: 'Deep' }).tagName).toBe('H4');
  });
  it('is a region named by its title', () => {
    render(<Section title="Your storage">x</Section>);
    expect(screen.getByRole('region', { name: 'Your storage' })).toBeTruthy();
  });
  it('keeps a hidden title as a heading for screen readers only', () => {
    render(<Section title="Installed (2)" titleHidden>x</Section>);
    expect(screen.getByRole('heading', { name: 'Installed (2)' }).className).toBe('ax-sr-only');
  });
  it('shows the workspace scope marker only when scoped', () => {
    const { rerender } = render(<Section title="Workspace" scope="workspace">x</Section>);
    expect(screen.getByText('Workspace setting — applies to everyone')).toBeTruthy();
    rerender(<Section title="Workspace">x</Section>);
    expect(screen.queryByText('Workspace setting — applies to everyone')).toBeNull();
  });
  it('renders description and action', () => {
    render(<Section title="Last 24 hours" description="3 people" action={<button>Refresh</button>}>x</Section>);
    expect(screen.getByText('3 people')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
  });
  ```
- [ ] **Step 2:** Run `pnpm --filter @project-ax/ui test -- section`. Expected: FAIL, because `Section` is not exported.
- [ ] **Step 3: Implement** `ScopeMarker` and `Section`, compose `Heading`, `Text`, `Stack` and `Inline` with no new primitives, and add the exports.
- [ ] **Step 4: Write the story** `Section.stories.tsx` with four variants: plain, with description + action, nested (three levels), and scoped. The story runner applies axe to every story.
- [ ] **Step 5:** Run `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck`. Expected: PASS, including `classes.test.ts`, which rejects any `ax-` class the preset doesn't generate.
- [ ] **Step 6: Commit** `(ds) Section and the workspace scope marker`.

---

### Task 2: `ListPage` and `SettingsPage`

**Files:**
- Create: `packages/ui/src/internal/PageHeader.tsx` (the header view; internal)
- Create: `packages/ui/src/internal/page.tsx` (the `PageContext` guard and `PageFrame`)
- Create: `packages/ui/src/components/ListPage.tsx`, `packages/ui/src/components/SettingsPage.tsx`, with a `.stories.tsx` each
- Create: `packages/ui/src/__tests__/page.test.tsx`
- Modify: `packages/ui/src/internal/shell.ts` (add `navLabel` to `ShellState` and add `navTriggerLabel`)
- Modify: `packages/ui/src/components/AppShell.tsx` (memoise the two `ShellState` values with `navLabel`)
- Modify: `packages/ui/src/index.ts`, `packages/ui/src/__tests__/ssr.test.tsx`, `packages/ui/src/__tests__/props.test-d.ts`

**Interfaces:**
- Consumes: `ScopeMarker` (Task 1), `HeadingLevelContext`, `ShellContext`, `NavTrigger`, `Button`, `Text`.
- Produces (exported):
  ```ts
  export interface PageBack { label: string; onBack: () => void }
  export interface PageHeaderProps {
    title: string;
    description?: ReactNode | undefined;
    back?: PageBack | undefined;
    actions?: ReactNode | undefined;        // secondary/quiet controls, before primaryAction
    primaryAction?: ReactNode | undefined;  // the page's one intent="primary" Button
    scope?: 'workspace' | undefined;
    titleRef?: Ref<HTMLHeadingElement> | undefined; // for a caller that moves focus to the title
  }
  export interface ListPageProps extends PageHeaderProps { children: ReactNode }
  export interface SettingsPageProps extends PageHeaderProps { children: ReactNode }
  export function ListPage(props: ListPageProps): JSX.Element      // width token `wide`
  export function SettingsPage(props: SettingsPageProps): JSX.Element // width token `content`
  ```
- Produces (internal):
  - `ShellState.navLabel: string`.
  - `navTriggerLabel(navLabel: string): string`. It returns `'Open ' + navLabel` with the first letter lower-cased: "Navigation" → "Open navigation", "Settings navigation" → "Open settings navigation". Both match today's labels.
- **Header.** The header renders, in order:
  1. `back`, if given: a quiet package `Button` with `icon={ChevronLeft}`, children `label` and `aria-label` `Back to {label}`;
  2. the title row: `NavTrigger` (only inside an `AppShell`, labelled `navTriggerLabel(shell.navLabel)`), then the `h1` (`tabIndex={-1}`, `ref={titleRef}`, `title` text role, no focus outline), then `actions`, then `primaryAction`;
  3. `description` as meta text;
  4. `ScopeMarker`, when `scope="workspace"`.

  The visual layout is the builder's call, within tokens (spec §7).
- **Frame.**
  - One scroll container holds the header and the body, both in the same centred column (`ax-max-w-wide` or `ax-max-w-content`).
  - On desktop (`!shell?.compact`) the header is sticky at the top of the scroller. On compact it scrolls away. **Only classes change between the two, never the tree.**
  - The body is wrapped in `HeadingLevelContext.Provider value={2}`.
- **Guard.**
  - Each page type calls `usePageGuard(name)` and then provides `PageContext = true`.
  - When it is already inside a page and `process.env.NODE_ENV !== 'production'`, it throws ``new Error(`${name}: a page cannot render inside another page — one PageHeader and one h1 per page (§6.3 rule 1).`)``.
  - In production it renders anyway.
  - `PageHeader` is **not exported**, so a page type is the only way to get a page title.

- [ ] **Step 1: Write the failing tests** in `page.test.tsx` (jsdom):
  ```tsx
  it('renders the one h1 and opens the body at h2', () => {
    render(<ListPage title="Skills"><Section title="Installed">x</Section></ListPage>);
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Skills']);
    expect(screen.getByRole('heading', { name: 'Installed' }).tagName).toBe('H2');
  });
  it('never takes focus on its own', () => {
    render(<SettingsPage title="Storage">x</SettingsPage>);
    expect(document.activeElement).toBe(document.body);
  });
  it('hands the caller a focusable title', () => {
    const ref = createRef<HTMLHeadingElement>();
    render(<ListPage title="Skills" titleRef={ref}>x</ListPage>);
    ref.current!.focus();
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Skills' }));
  });
  it('throws when a page renders inside a page', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<ListPage title="A"><SettingsPage title="B">x</SettingsPage></ListPage>))
      .toThrow('SettingsPage: a page cannot render inside another page');
  });
  it('shows back with a "Back to …" name and calls onBack', () => {
    const onBack = vi.fn();
    render(<SettingsPage title="Skills" back={{ label: 'chat', onBack }}>x</SettingsPage>);
    fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }));
    expect(onBack).toHaveBeenCalledOnce();
  });
  it('shows the scope marker and description', () => {
    render(<SettingsPage title="Slack" description="Connect your Slack workspace." scope="workspace">x</SettingsPage>);
    expect(screen.getByText('Connect your Slack workspace.')).toBeTruthy();
    expect(screen.getByText('Workspace setting — applies to everyone')).toBeTruthy();
  });
  it('places the nav trigger only in a compact shell, named from navLabel', () => {
    const page = <ListPage title="Tasks">x</ListPage>;
    const { rerender } = render(<AppShell sidebar={<div />} navLabel="Settings navigation">{page}</AppShell>);
    expect(screen.queryByRole('button', { name: 'Open settings navigation' })).toBeNull();
    rerender(<AppShell compact sidebar={<div />} navLabel="Settings navigation">{page}</AppShell>);
    expect(screen.getByRole('button', { name: 'Open settings navigation' })).toBeTruthy();
  });
  // Review Focus 2
  it('keeps the body mounted when compact flips', () => {
    const body = <ListPage title="Agents"><input aria-label="Draft" /></ListPage>;
    const { rerender } = render(<AppShell sidebar={<div />} navLabel="Navigation">{body}</AppShell>);
    const input = screen.getByRole('textbox', { name: 'Draft' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'half a sentence' } });
    rerender(<AppShell compact sidebar={<div />} navLabel="Navigation">{body}</AppShell>);
    expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(input);
    expect(input.value).toBe('half a sentence');
  });
  ```
  In `props.test-d.ts`, add `// @ts-expect-error` cases for `<ListPage title="x" className="y">` and `<SettingsPage title="x" style={{}}>`.
- [ ] **Step 2:** Run `pnpm --filter @project-ax/ui test -- page`. Expected: FAIL, because `ListPage` is not exported.
- [ ] **Step 3: Implement.**
  - Add `navLabel` to `ShellState`. `AppShell` builds its frame and drawer states with `useMemo` keyed on `navLabel`, and the existing app-shell tests stay green.
  - Implement `internal/PageHeader.tsx` and `internal/page.tsx`, then `ListPage` and `SettingsPage` as thin calls into `PageFrame` with their width.
  - Export the two components and the types `PageBack`, `PageHeaderProps`, `ListPageProps` and `SettingsPageProps`.
- [ ] **Step 4: Write the stories.**
  - `ListPage`: title only; with actions + primary; with back + description + scope; a long body that scrolls.
  - `SettingsPage`: two `Section`s with `Card` bodies; one scoped `Section`.
- [ ] **Step 5:** Run `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck && pnpm --filter @project-ax/ui build`. Expected: PASS.
- [ ] **Step 6: Refresh the story screenshots.** Run `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm --filter @project-ax/ui stories:update`. Expected: new baselines for the Section, ListPage and SettingsPage stories only, and axe clean. Check `git status packages/ui/stories-test/__screenshots__`: no other story's baseline may change.
- [ ] **Step 7: Commit** `(ds) ListPage and SettingsPage: one header, one h1, the page frame`.

---

### Task 3: Tasks onto `ListPage`

**Files:**
- Modify: `packages/channel-web/src/components/workspace/TasksPage.tsx`
- Modify: `packages/channel-web/src/components/workspace/WorkspaceShell.tsx` (stop passing `leading` to `TasksPage`, ~line 1039)
- Modify: `packages/channel-web/src/components/workspace/__tests__/TasksPage.test.tsx` (drop `leading`)

**Interfaces:**
- Consumes: `ListPage`, `Section`, `Button` from `@project-ax/ui`.
- `TasksPage` loses its `leading` prop, because `ListPage` places `NavTrigger` itself.

- [ ] **Step 1: Update the tests first.**
  - Remove `leading` from the test harness.
  - Add a test asserting the outline: `h1: Tasks`, then one `h2` per group, with the same text the group heading has today (label plus count).
  - Add a test that "New task" is a button named `New task` and that closing the dialog returns focus to it (if no existing test covers that).
- [ ] **Step 2:** Run `pnpm --filter @ax/channel-web test -- TasksPage`. Expected: the new outline test fails only if the outline changed. Otherwise record that it passes before and after: it guards the move.
- [ ] **Step 3: Migrate.**
  - The hand-built `header` and the scroll div become `<ListPage title="Tasks" actions={agents.length > 1 ? <AgentFilter …/> : undefined} primaryAction={<Button intent="primary" icon={Plus} ref={createRef} onClick={…}>New task</Button>}>`.
  - `RowSection`'s raw `section` and `h2` become `<Section title={<>{mark} {title} {count}</>}>`. `TaskDialog` stays a sibling inside the page.
  - Delete the comment about `WorkspaceHeader`'s 15px title, because it describes code that is gone.
- [ ] **Step 4:** Run `pnpm --filter @ax/channel-web test -- TasksPage WorkspaceShell && pnpm --filter @ax/channel-web exec tsc -b`. Expected: PASS.
- [ ] **Step 5:** Run `pnpm lint:ui:prune && pnpm lint`. Expected: lint clean, and `eslint-suppressions.json` shrinks. Stage it.
- [ ] **Step 6: Commit** `(ds) Tasks is a ListPage`.

---

### Task 4: Admin page plumbing, plus Teams, AI model keys and Sign-in methods

**Files:**
- Create: `packages/channel-web/src/components/admin/admin-page.ts`
- Modify: `packages/channel-web/src/components/admin/AdminShell.tsx`
- Modify: `packages/channel-web/src/components/admin/TeamList.tsx`, `ProvidersPanel.tsx`, `AuthProvidersTab.tsx`
- Test: `packages/channel-web/src/components/admin/__tests__/AdminShell.test.tsx`, `AdminShellHeadings.test.tsx`, `AuthProvidersTab.test.tsx`

**Interfaces:**
- Consumes: `PageBack`, `ListPage` (Task 2); `ADMIN_NAV` and `AdminTabId` from `AdminSidebar.tsx`.
- Produces:
  ```ts
  // admin-page.ts
  export const ADMIN_PAGES: Record<AdminTabId, { title: string; description: string }>; // TAB_META titles + TAB_HELP text, verbatim
  export interface AdminFrame { titleRef: RefObject<HTMLHeadingElement | null>; back: PageBack | undefined }
  export const AdminFrameContext: React.Context<AdminFrame | null>;
  export interface AdminPageProps {
    title: string; description: string; scope: 'workspace' | undefined;
    back: PageBack | undefined; titleRef: Ref<HTMLHeadingElement> | undefined;
  }
  /** Spread onto ListPage/SettingsPage. Outside AdminShell (AgentSettings reuse) it returns no titleRef and no back. */
  export function useAdminPage(tab: AdminTabId): AdminPageProps;
  ```
  - `scope` is `'workspace'` exactly when `ADMIN_NAV` contains the tab.
  - `TAB_META`'s unused `eyebrow` field is dropped.
- **`AdminShell`:**
  - It provides `AdminFrameContext` with its `titleRef` and `back = compact ? { label: backLabel, onBack: onClose } : undefined`.
  - It keeps its mount-only `useLayoutEffect` focus on `titleRef`.
  - It validates `initialTab` with `Object.hasOwn(ADMIN_PAGES, …)`.
  - It renders a tab bare when the tab is migrated. It keeps `AdminPane` + `AdminPaneHeader` (fed from `ADMIN_PAGES`, same `titleRef`) for the tabs still in `const LEGACY_FRAME: ReadonlySet<AdminTabId>`.
  - The old compact Back + `NavTrigger` row stays inside the legacy branch only.

- [ ] **Step 1: Write the failing tests.**
  - In `AdminShellHeadings.test.tsx`: `it.each` over all 14 `[id, title]` pairs (Review Focus 1). Render `<AdminShell isAdmin initialTab={id} onClose={vi.fn()} />` with `fetch` mocked as `() => new Promise(() => {})` (never resolves, so every tab is in its loading state at mount). Assert `document.activeElement` is the single `h1` and its text is `title`. This passes for legacy and migrated tabs alike, and guards every later task.
  - In `AdminShell.test.tsx` (Review Focus 4): with `useIsCompact` mocked true and `backLabel="chat"`, a button named `Back to chat` calls `onClose`. With compact false, no button named `Back to chat` is in the page; the sidebar's back has its own name, so assert by name.
  - In `AdminShell.test.tsx` (Review Focus 5): the Teams page shows `Workspace setting — applies to everyone`, and Skills does not.
  - In `AuthProvidersTab.test.tsx` (Review Focus 3): after confirming a provider's delete, `document.activeElement` is the `Add provider` button. Add this only if no existing test asserts it.
- [ ] **Step 2:** Run `pnpm --filter @ax/channel-web test -- AdminShell AuthProvidersTab`. Expected: the scope test and the compact back test fail; the focus test passes, because the legacy frame still serves every tab.
- [ ] **Step 3: Implement** `admin-page.ts` and the `AdminShell` changes. Put the 11 tabs not migrated by this task in `LEGACY_FRAME`.
- [ ] **Step 4: Migrate three tabs.** Each wraps its whole return, every early branch included, in `<ListPage {...useAdminPage(id)} …>` and drops its `font-sans` wrapper.
  - **Teams.** The "view-only" `p` goes, because `ADMIN_PAGES.teams.description` says the same.
  - **AI model keys.** No page actions.
  - **Sign-in methods.**
    - `primaryAction` = `<Button intent="primary" ref={addRef} onClick={…}>Add provider</Button>`.
    - `focusAfterRemoval(() => addRef.current)` replaces the `[data-return-focus="auth-providers"]` selector.
    - The `SettingsActions` import goes.
- [ ] **Step 5:** Run `pnpm --filter @ax/channel-web test -- admin && pnpm --filter @ax/channel-web exec tsc -b`. Expected: PASS. That includes `admin-teams`, `admin-auth-providers`, `ProvidersPanel` and the unchanged outline tests.
- [ ] **Step 6:** Run `pnpm lint:ui:prune && pnpm lint`, then stage the suppressions.
- [ ] **Step 7: Commit** `(ds) admin pages render their own ListPage: Teams, AI model keys, Sign-in methods`.

---

### Task 5: Skills, Sites, Agents and Connectors

**Files:**
- Modify: `packages/channel-web/src/components/settings/SkillsTab.tsx`, `SkillsAppStore.tsx`, `SitesTab.tsx`, `AllowedSitesPanel.tsx`, `RememberedSitesPanel.tsx`, `ConnectorsTab.tsx`, `ConnectorDirectory.tsx`
- Modify: `packages/channel-web/src/components/admin/AgentForm.tsx`, `AdminShell.tsx` (remove the four from `LEGACY_FRAME`)
- Test: `SkillsAppStore.test.tsx`, `SkillsTab.test.tsx`, `SitesTab.test.tsx`, `ConnectorsTab.test.tsx`, `ConnectorsTab.new-connector.test.tsx`, `AgentForm.test.tsx`, `admin-agents.test.tsx`

**Interfaces:**
- Consumes: `useAdminPage` (Task 4); `ListPage`, `Section`, `Button`.

**Rules, applied per file:**
- **In-place screens keep the page.** These are Agents › New/Edit and the Connectors directory and editor (option A). The page keeps its title, and its `primaryAction`/`actions` render only in the list view, as `SettingsActions` did. The in-place screen's own title becomes a `Section`, and its existing back becomes a package `Button intent="quiet"` in the `Section`'s `action`:
  - AgentForm: `← Back` and `h2 "Edit {name}"`;
  - ConnectorDirectory: the "Find a connector" `Heading`.

  Wording and behaviour stay the same.
- **Skills.**
  - `SkillsAppStore` renders `<ListPage {...useAdminPage('skills')} primaryAction={createButton}>` only when `!fixedAgentId`. With `fixedAgentId` it returns the body as today.
  - `createButton` becomes a package `Button intent="primary"` with a ref. Both `focusAfterRemoval('[data-return-focus="skills-create"]')` calls take `() => createRef.current`.
  - The `sr-only` "Installed (n)" `h2` becomes `<Section title=… titleHidden>`.
  - The "Not installed…" `h2` becomes a `Section` with the admin control as `action`.
  - The "Authored by your agents" `h3` plus its `p` become a nested `Section` with a `description`.
  - `SkillsTab` stays as the one-line admin entry `<SkillsAppStore isAdmin={isAdmin} />`.
- **Sites.**
  - `SitesTab` → `ListPage`.
  - Each panel's `section` + `h2` becomes a `Section`.
  - AllowedSitesPanel's add button goes into the `Section`'s `action` as a package `Button` with a ref, which replaces `[data-return-focus="allowed-sites"]`.
- **Agents.**
  - List view: `primaryAction` = New agent. Its `data-return-focus="admin-agents"` has no consumer, so drop it.
- **Connectors.**
  - List view: `actions` = Find in directory (`intent="secondary"`, only when `directoryOffered`) and `primaryAction` = New connector (ref; it replaces the three `[data-return-focus="admin-connectors"]` selectors).
  - "Awaiting approval (n)" becomes a `Section`.

- [ ] **Step 1: Write the failing tests.**
  - **Review Focus 3, Skills.** In `SkillsAppStore.test.tsx`: after removing the last authored/installed skill (the path that calls `focusAfterRemoval`), focus lands on the `Create` button.
  - **Review Focus 3, Connectors.** In `ConnectorsTab.test.tsx`: after deleting a connector, focus lands on `New connector`.

  Keep any existing tests that already assert this, and don't duplicate them.
  - **Outlines.** In `AgentForm.test.tsx`: the edit view's outline is `h1: Agents`, `h2: Edit {name}`, and `Back` returns to the list. In `ConnectorsTab.test.tsx`: the directory view's outline is `h1: Connectors`, `h2: Find a connector`.
- [ ] **Step 2:** Run `pnpm --filter @ax/channel-web test -- Skills Sites Connectors AgentForm admin-agents`. Expected: the new tests fail on the selectors that no longer match, or pass. If one passes before the change, keep it as a guard.
- [ ] **Step 3: Migrate** the four tabs per the rules, and remove `skills`, `sites`, `agents` and `connectors` from `LEGACY_FRAME`.
- [ ] **Step 4:** Run `pnpm --filter @ax/channel-web test -- settings admin AgentSettings && pnpm --filter @ax/channel-web exec tsc -b`. Expected: PASS. The AgentSettings tests pin that the shared `SkillsAppStore`/`RoutinesTab` bodies render unchanged there. `AdminShellHeadings`' Skills outline (`h1: Skills`, `h2: Installed`, `h2: Not installed · available in your workspace`) must pass unchanged.
- [ ] **Step 5:** Run `pnpm lint:ui:prune && pnpm lint`, then stage the suppressions.
- [ ] **Step 6: Commit** `(ds) Skills, Sites, Agents, Connectors render their own ListPage`.

---

### Task 6: Storage, Models, Helper model, Usage

**Files:**
- Modify: `packages/channel-web/src/components/admin/StorageTab.tsx`, `ModelsTab.tsx`, `ModelConfigTab.tsx`, `UsageTab.tsx`, `AdminShell.tsx` (`LEGACY_FRAME`)
- Test: `StorageTab.test.tsx`, `ModelsTab.test.tsx`, `ModelPanes.test.tsx`, `UsageTab.test.tsx`, `admin-model-config.test.tsx`, `AdminShellHeadings.test.tsx`

**Interfaces:**
- Consumes: `useAdminPage`; `SettingsPage`, `Section`, `Card`, `Button`, `Combobox`.

**Rule.** A `Card` that pairs a `Heading` (with optional meta and actions) with a body becomes `<Section title description action><Card>{body}</Card></Section>`. The `Card` loses its `label` and the `Heading`. The `Section` is now the region, so `getByRole('region', { name })` queries keep working.

- **Storage.**
  - `SettingsPage`. "Your storage" becomes a `Section` (its meta becomes the `description`).
  - Admin only: "Workspace" becomes `<Section title="Workspace" scope="workspace">`, and its rows stay `ListRow expandable`.
  - Inside the expansions, "Storage limits" and "Everyone's storage" become `Section`s. They nest under Workspace, so they render as `h3`s.
- **Models.**
  - `SettingsPage`, with `primaryAction` = Add models (it switches to the Catalog tab, as today).
  - The early loading/error return moves inside the page.
  - Both `max-w-[960px]` wrappers go.
- **Helper model.**
  - `SettingsPage`; the early return moves inside the page.
  - The "Model" `body-strong` + `SettingsHelp` pair goes. `ROLE.description` becomes the `Combobox`'s `description`, and the accessible name stays `Helper model`.
- **Usage.**
  - `SettingsPage`; the early error return moves inside the page.
  - "Last 24 hours" becomes a `Section` with the summary line as `description` and Refresh as `action`. "Limits" becomes a `Section`.
  - The `max-w-[960px]` wrapper goes.

- [ ] **Step 1: Write the failing tests.**
  - **Storage outlines, Review Focus 5.** In `AdminShellHeadings.test.tsx`, the admin outline stays `h1: Storage`, `h2: Your storage`, `h2: Workspace`. Storage is not in the Administration group, so its page header carries no marker. Add these assertions:
    - the admin page shows the scope marker exactly once, on the Workspace section;
    - the non-admin page shows **no** marker and keeps the outline `['h1: Storage', 'h2: Your storage']`.
  - **Storage expansion.** In `StorageTab.test.tsx`: expanding "Everyone's storage" shows `h3: Everyone's storage` under `h2: Workspace`.
  - **Helper model.** In `admin-model-config.test.tsx`: the combobox named `Helper model` is described by the `ROLE.description` text (`toHaveAccessibleDescription`), and no button named `About Model` exists.
- [ ] **Step 2:** Run `pnpm --filter @ax/channel-web test -- Storage Models ModelPanes Usage admin-model-config AdminShellHeadings`. Expected: the new assertions fail.
- [ ] **Step 3: Migrate** the four tabs, and remove `storage`, `models`, `model-config` and `usage` from `LEGACY_FRAME`.
- [ ] **Step 4:** Run the Step 2 command again, plus `pnpm --filter @ax/channel-web exec tsc -b`. Expected: PASS. The Usage outline (`h1: Usage and limits`, `h2: Last 24 hours`, `h2: Limits`) stays unchanged.
- [ ] **Step 5:** Run `pnpm lint:ui:prune && pnpm lint`, then stage the suppressions.
- [ ] **Step 6: Commit** `(ds) Storage, Models, Helper model, Usage render their own SettingsPage`.

---

### Task 7: Slack, Branding, Routines

**Files:**
- Modify: `packages/channel-web/src/components/admin/SlackTab.tsx`, `BrandingTab.tsx`, `DefaultRoutinesSection.tsx`, `AdminShell.tsx` (`LEGACY_FRAME`)
- Modify: `packages/channel-web/src/components/routines/RoutinesTab.tsx`
- Test: `SlackTab.test.tsx`, `slack-install-return-app.test.tsx`, `BrandingTab.test.tsx`, `routines-default-parity.test.tsx`, `AdminShellHeadings.test.tsx`

**Interfaces:**
- Consumes: `useAdminPage`; `SettingsPage`, `ListPage`, `Section`, `Card`.

- **Slack.**
  - `SettingsPage`.
  - The three state cards follow Task 6's rule: "Connect a Slack workspace", "Finish in Slack" and "Connected to {workspace}" become `Section`s around `Card`s. The `Form` keeps wrapping the connect card's `Section`.
- **Branding.**
  - `SettingsPage`. The `h2 "Logo"` becomes `<Section title="Logo">` around the two `LogoField`s.
  - The body Save/Cancel stay where they are (S6b owns the Save model).
- **Routines.**
  - Only when `!agentId`, `RoutinesTab` renders `<ListPage {...useAdminPage('routines')}>` around its `Tabs`. The agent branch is untouched.
  - `DefaultRoutinesSection`'s `body-strong` "Default Routines" title becomes `<Section title="Default routines" scope="workspace">`. It is admin-only, and only the admin Tabs panel renders it.

- [ ] **Step 1: Write the failing tests.**
  - **Routines outline.** Add Routines to `AdminShellHeadings` with the `lib/*` modules its body reads mocked as `routines-default-parity.test.tsx` does. Assert: `h1: Routines`. After the admin opens the "Workspace defaults" tab, `h2: Default routines` and the scope marker appear. A non-admin has no such tab.
  - **Slack outline.** Unconnected: `h1: Slack`, `h2: Connect a Slack workspace`.
- [ ] **Step 2:** Run `pnpm --filter @ax/channel-web test -- Slack slack-install Branding routines AdminShellHeadings`. Expected: the new assertions fail.
- [ ] **Step 3: Migrate** the three tabs. `LEGACY_FRAME` is now empty.
- [ ] **Step 4:** Run the Step 2 command again, plus `pnpm --filter @ax/channel-web test -- AgentSettings && pnpm --filter @ax/channel-web exec tsc -b`. Expected: PASS. The agent-side `RoutinesTab` stays unchanged.
- [ ] **Step 5:** Run `pnpm lint:ui:prune && pnpm lint`, then stage the suppressions.
- [ ] **Step 6: Commit** `(ds) Slack, Branding, Routines render their own page`.

---

### Task 8: Delete the old frame; the page convention test

**Files:**
- Delete: `packages/channel-web/src/components/admin/AdminPane.tsx`, `AdminPaneHeader.tsx`
- Modify: `packages/channel-web/src/components/settings/SettingsLayout.tsx` (delete `SettingsActionsContext`, `SettingsActions`, `SettingsHelp` and their now-unused imports; `SheetRow` stays)
- Modify: `packages/channel-web/src/components/settings/__tests__/SettingsLayout.test.tsx` (drop the `SettingsHelp` test)
- Modify: `packages/channel-web/src/components/admin/AdminShell.tsx` (drop `LEGACY_FRAME`, the legacy branch, its compact row, the `SettingsActionsContext` provider, and the `Inline`/`Stack`/`ArrowLeft`/shadcn `Button` imports)
- Create: `packages/channel-web/src/__tests__/page-convention.test.ts`

**Interfaces:**
- `page-convention.test.ts` copies the file walk from `nav-convention.test.ts`: comments stripped, `components/ui/` and tests skipped.
  - A **page file** is a source file that renders `<ListPage`, `<SettingsPage`, `<DetailPage`, `<WorkspacePage`, `<FocusPage` or `<BasePage`.
  - In a page file, these fail: a page-width token (`max-w-[…]` or `max-w-{sm…7xl,screen-*,prose}`, with any variant prefix); `font-brand`; a raw `<h1`; a raw `<header`. The exception is an exact `{ file: [token, reason] }` allow-list entry. Seed the allow-list with the dialog and sheet widths still in page files:
    - `SkillsAppStore.tsx` `max-w-[640px]`, the skill editor dialog (S6b);
    - `AuthProvidersTab.tsx` `sm:max-w-[424px]`, the provider sheet (S6b);
    - anything else the sweep finds that is not a page frame, each with its reason.
  - The sweep must find a real tree: assert that `pageFiles` contains at least these 15 files: `TasksPage`, `SkillsAppStore`, `SitesTab`, `ConnectorsTab`, `AgentForm`, `RoutinesTab`, `TeamList`, `ProvidersPanel`, `AuthProvidersTab`, `ModelsTab`, `ModelConfigTab`, `SlackTab`, `BrandingTab`, `UsageTab`, `StorageTab`.

- [ ] **Step 1: Write** `page-convention.test.ts` with the three tests: the real-tree check, no page widths and no hand-made titles. Mutate once to see it fail: temporarily add `max-w-[760px]` to `TeamList.tsx`, check the test fails, then revert the mutation.
- [ ] **Step 2: Delete** the files and exports listed above. Run `grep -rn "AdminPane\|SettingsActions\|SettingsHelp\|TAB_META\|TAB_HELP\|LEGACY_FRAME" packages/channel-web/src`. Expected: no output.
- [ ] **Step 3:** Run `pnpm --filter @ax/channel-web test && pnpm --filter @ax/channel-web exec tsc -b`. Expected: PASS, the whole channel-web suite.
- [ ] **Step 4:** Run `pnpm lint:ui:prune && pnpm lint && node scripts/ui-suppressions-ratchet.mjs origin/main`. Expected: lint clean, and the ratchet reports every total down or equal. Stage the suppressions.
- [ ] **Step 5: Commit** `(ds) delete AdminPane, AdminPaneHeader, SettingsActions and SettingsHelp; page convention test`.

---

### Task 9: Docs, gate and walk

**Files:**
- Modify: `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md` (the S5b row: S5b-1 shipped; what S5b-2 and S5b-3 still owe)
- Modify: `DESIGN.md` (Components: `ListPage`, `SettingsPage` and `Section`, the scope marker, and the one-`h1` rule; Do's and Don'ts: "a page's title and width come from its page type")
- Modify: the decisions shard from Task 0 (append any call made during the build)

- [ ] **Step 1: Write the docs.** Record the follow-ups found while building in the roadmap's S5b row. Don't add board cards without asking.
- [ ] **Step 2: Full gate.** Run `pnpm build && DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts && pnpm lint && node scripts/ui-suppressions-ratchet.mjs origin/main`. Expected: all green. Report any failure with its output; don't summarise it.
- [ ] **Step 3: Walk on kind.** Use `--context kind-ax-next-dev` on every kubectl call. The default context is production.
  - Walk before (main) and after (this branch), light and dark, at 1440 and 390, judged on **function**.
  - Cover: open Settings from the user menu (focus on the title), switch tabs (focus stays on the nav), every tab's primary action, the deep link `/?admin=slack`, the phone "Back to chat" and drawer, delete-then-focus on Sign-in methods, Agents › Edit and Back, the Connectors directory and Back, Storage's Workspace rows as admin and non-admin, and Tasks (filter, New task, Reply, the paused and done toggles).
  - Screenshots and the report go to `~/ax-ui-eval/s5b-1/`, **never** into the repo.
- [ ] **Step 4: Commit** `(ds) S5b-1 docs: roadmap, DESIGN.md, decisions`. Then stop. Pushing and opening the PR wait for the user.

---

## Decisions (my calls; written to the shard in Task 0)

- **`PageHeader` is internal.** Page types are the only way to render a page title, so rule 1 has one entry point. The exported types are `PageHeaderProps` and `PageBack`.
- **No remount on compact.** The header and body share one scroller, and on desktop the header is sticky by class. The tree never changes with `compact`; this matches `AppShell`'s no-remount promise.
- **The nav trigger's name comes from `AppShell navLabel`.** `ShellState.navLabel` feeds `navTriggerLabel()`, so pages pass no trigger label.
- **`back` is named `Back to {label}`.** The visible text is the label; the accessible name contains it (WCAG 2.5.3).
- **Admin titles have one source.** `ADMIN_PAGES` + `useAdminPage(tab)`, and `AdminShell` keeps the focus and the phone exit through `AdminFrameContext`.
- **Shared bodies render their page only in admin mode.** These are `SkillsAppStore` without `fixedAgentId` and `RoutinesTab` without `agentId`.
- **`data-return-focus` selectors become ref finders**, because the package `Button` has no `data-*` props. The unused `admin-agents` marker is dropped.
- **Helper model's field help becomes the `Combobox` description.** `SettingsHelp` is deleted.
- **Deferred to S5b-2 or S5b-3:** `Section collapsible` (no S5b-1 caller), and `PageHeader` `status`/`density`/`back.href`, so nothing ships without a caller.
