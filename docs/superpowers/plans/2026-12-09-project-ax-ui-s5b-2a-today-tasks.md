# S5b-2a — Today, Task and Task check-in on page types Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `DetailPage` and `WorkspacePage` in `@project-ax/ui`, plus three `PageHeader` additions: `status`, a link-shaped `back` and `backRef`. Move Today, Task and Task check-in onto them, and delete `WorkspaceHeader`, `Segmented` and `lib/chat-layout.ts`.

**USER DIRECTIVE (binding on every task, review and before/after comparison), verbatim:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

**Architecture:**
- **Package.** `DetailPage` is `PageFrame` at `wide` with `back` required. It uses the same scroller as `ListPage`: sticky header on desktop, scrolls away when compact.
- `WorkspacePage` is a second frame. Its header, an optional `top` band and an optional `footer` stay put. Only the body between them changes with `body`:
  - `scroll`: the body scrolls in the `wide` column.
  - `fill`: the body is a bounded flex column whose child does its own scrolling (a `Thread`).

  Only classes change with `body` or `compact`, never the tree.
- **channel-web.**
  - `TodayView` renders Today's `WorkspacePage`. The shell hands it the date, the filter control and the composer.
  - `TaskPage` renders a `DetailPage`.
  - `TaskCheckinPage` renders a `WorkspacePage` with `back` to its task, in `fill` mode while it shows the transcript.

**Tech Stack:** React 19, TypeScript (`exactOptionalPropertyTypes` on), Tailwind 3.4.19 via the restricted `ax-` preset, lucide-react, Vitest + jsdom + Testing Library. Storybook 10 with Playwright + axe runs in the digest-pinned Docker image (`pnpm --filter @project-ax/ui stories:update`). **No new dependencies.**

**Spec:** `docs/superpowers/specs/2026-12-07-project-ax-ui-s5b-pages-design.md` (§5.1, §5.3, §6 item 2), under the agent-first UI spec `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (§5.4, §6.3 rules 1–3). Roadmap card **S5b Headers + archetypes** (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:47`).
- This plan splits the spec's PR 2 into **S5b-2a** (this plan) and **S5b-2b**: the agent view, Agent settings with `SettingsPage nav`, `WorkspacePage aside`, `PageHeader density="compact"` and the `header` ban.
- S5b-2b gets its own plan, cut from main after this merges. Task 0 records the split in the spec.

Inventories behind this plan are kept outside the repo and are not needed to execute it. Every fact the tasks rely on is restated in them.

## Global Constraints

- One `h1` per page, rendered only by a page type. Levels below it come from `Section` nesting, never from the call site.
- Widths come from the `width` tokens only. `DetailPage` and `WorkspacePage` use `wide` (900px).
- Package rules (spec §5.3):
  - restricted `ax-` preset and token scales only;
  - no `className`/`style` passthrough props;
  - no media queries; compact comes from `ShellContext`;
  - the package emits no inline style.
- **The tree never changes with `compact` or with `WorkspacePage body`.** Only classes do, so drafts and streams survive.
- `PageHeader` never focuses itself. Focus moves only when a caller calls `.focus()` on `titleRef` or `backRef`.
- `back` is named `Back to {label}`, and its visible text is `{label}` (S5b-1 decision).
- channel-web: new code adds no lint suppressions. Every task that removes violations runs `pnpm lint:ui:prune` and stages `eslint-suppressions.json`. Never hand-edit that file.
- `packages/ui` writes need the `.ax-ds-task` marker in the worktree root (`scripts/hooks/guard-ds-writes.mjs`).
- Tests:
  - Run `pnpm --filter @project-ax/ui build` before channel-web tests that exercise package changes.
  - Every channel-web test run also runs `pnpm --filter @ax/channel-web exec tsc -b`, whose tsc covers test files.
  - Docker-backed suites need `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock`.
- **Out of scope, untouched** (S5b-2b or S5b-3):
  - `AgentView`, `AgentSettings`, `AgentRail`, `AgentFiles`, `ConnectorsTab`, `ConnectorDetails`;
  - the `header`/`h1` lint bans;
  - `components/ui/breadcrumb.tsx` (still used by `AgentSettings` and `AgentFiles`);
  - WorkspaceShell's workspace load error (`WorkspaceShell.tsx:840-857`, S5b-3), so `WorkspaceShell` must not render a page type itself.

## Review Focus

1. **The Task back link.** A plain click routes in-app. Ctrl/cmd/middle click is left to the browser, so the link opens in a new tab. It is a real `<a href="/workspace/tasks">`.
   - After a successful *Not yet* / *Reopen* send closes the reply box, focus lands on that link, as `tasksLinkRef` does today.
   - Test: Task 1 (package link form and `backRef`) and Task 3 (`TaskPage.test.tsx` around :986-1000 and :2394).
2. **The check-in transcript.** The `Thread` stays the scroller and still sticks to the newest line. The header and the summary band never scroll away. A page-level scroller around a `Thread` would silently break stick-to-bottom.
   - Test: Task 2 (`fill` puts no `overflow-y-auto` on any ancestor of the body) and Task 4.
3. **Resizing across `md` on Today while a message is half-typed in the home composer.** The draft must survive, so the footer and body never remount when `compact` flips.
   - Test: Task 2, the same shape as S5b-1's "keeps the body mounted when compact flips", with the input in `footer`.
4. **Today's filter counts.**
   - "Needs you 2" while 2 are waiting, and plain "Needs you" (never "0") when none are. The same holds for "Working".
   - Arrow keys move the selection between the two options. Native radios do this in the browser, which jsdom can't model, so it is pinned in a Playwright story test.
   - Test: Task 5 (jsdom names) and the story test in Task 5.
5. **A long, agent-written task name as the check-in back label.** It must not push the title or the actions off a 390px screen. It truncates on one line, keeps the full name in `title`, and its accessible name is `Back to {full name}`.
   - The name is rendered as React text and an attribute only, never as HTML.
   - Test: Task 1 (package) and Task 4.

---

### Task 0: Worktree setup, decisions, spec amendment

**Files:**
- Create: `.ax-ds-task` (empty, gitignored marker)
- Create: `.claude/memory/decisions/<date>-S5B-2A.md` (via the script)
- Modify: `docs/superpowers/specs/2026-12-07-project-ax-ui-s5b-pages-design.md` §5.3 (Task check-in row) and §6 item 2

- [ ] **Step 1:** In `/Users/vpulim/dev/ai/ax-next-ui-s5b-2`, run `touch .ax-ds-task && git check-ignore .ax-ds-task`. Expected: the path is printed.
- [ ] **Step 2:** Run `target=$(scripts/memory-write-target.sh --shard decisions S5B-2A); mkdir -p "$(dirname "$target")"; echo "$target"`. Write one row per item under *Decisions* at the end of this plan, in the S5B-1 shard's table format.
- [ ] **Step 3:** Amend the spec in two places:
  - §6 item 2 becomes two items: "2a — Today, Task, Task check-in (`DetailPage`, `WorkspacePage` with `body`/`top`/`footer`, `PageHeader status`/link `back`/`backRef`); deletes `WorkspaceHeader`" and "2b — agent view and Agent settings (`SettingsPage nav`, `WorkspacePage aside`, `density="compact"`); bans `header`".
  - In §5.3's table, move "Task check-in" from `DetailPage` to `WorkspacePage` (with `back`), and add one line under the table's "Changes" list: its body is a thread, so it needs the `fill` body.
- [ ] **Step 4: Commit** the plan, shard and spec: `(ds) S5b-2a plan and decisions`.

---

### Task 1: `PageHeader` — `status`, link-shaped `back`, `backRef`

**Files:**
- Modify: `packages/ui/src/internal/PageHeader.tsx`
- Modify: `packages/ui/src/index.ts` (no new exports beyond the widened types)
- Test: `packages/ui/src/__tests__/page.test.tsx`, `packages/ui/src/__tests__/props.test-d.ts`
- Modify: `packages/ui/src/components/ListPage.stories.tsx` (one story with a link back + status)

**Interfaces:**
- Produces (exported types, widened):
  ```ts
  export type PageBack =
    | { label: string; onBack: () => void; href?: never; onNavigate?: never }
    | { label: string; href: string; onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void; onBack?: never };
  export interface PageHeaderProps {
    // …S5b-1 fields unchanged…
    status?: ReactNode | undefined;              // a StatusBadge, beside the title
    backRef?: Ref<HTMLElement> | undefined;      // for a caller that moves focus to back
  }
  ```
- Behaviour:
  - **Link `back`** renders an `<a href>` with the same quiet, small, chevron look as the button form. The look comes from `ButtonBase`'s class map, exported internally from `ButtonBase.tsx`. `onNavigate` goes on the anchor unchanged. Modified-click handling belongs to the caller (`routeLinkProps`), which is `ListRow`'s `href`/`onNavigate` contract.
  - **Both forms:** `aria-label` = `Back to {label}`, `title` = `{label}`, and the visible label truncates on one line (`ax-truncate` inside a `min-w-none` box).
  - **`status`** renders right after the `h1`, inside the title's own `Inline`. Tests read the pill from `h1.parentElement`.

- [ ] **Step 1: Write the failing tests** in `page.test.tsx`:
  ```tsx
  it('renders a link back that keeps its href and hands plain clicks to the caller', () => {
    const onNavigate = vi.fn((e: React.MouseEvent) => e.preventDefault());
    render(<ListPage title="Ship it" back={{ label: 'Tasks', href: '/workspace/tasks', onNavigate }}>x</ListPage>);
    const link = screen.getByRole('link', { name: 'Back to Tasks' });
    expect(link.getAttribute('href')).toBe('/workspace/tasks');
    fireEvent.click(link);
    expect(onNavigate).toHaveBeenCalledOnce();
  });
  it('hands the caller a focusable back', () => {
    const ref = createRef<HTMLElement>();
    render(<ListPage title="x" back={{ label: 'Tasks', onBack: () => {} }} backRef={ref}>x</ListPage>);
    ref.current!.focus();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back to Tasks' }));
  });
  it('keeps a long back label whole in its name and title', () => {
    const long = 'Summarise every customer call from last quarter into one page for the board';
    render(<ListPage title="Check-in" back={{ label: long, onBack: () => {} }}>x</ListPage>);
    const back = screen.getByRole('button', { name: `Back to ${long}` });
    expect(back.getAttribute('title')).toBe(long);
  });
  it('puts the status beside the title', () => {
    render(<ListPage title="Ship it" status={<StatusBadge tone="warning">Needs you</StatusBadge>}>x</ListPage>);
    expect(screen.getByRole('heading', { level: 1 }).parentElement).toHaveTextContent('Needs you');
  });
  ```
  In `props.test-d.ts`, add `// @ts-expect-error` for `back={{ label: 'x', onBack: () => {}, href: '/x' }}` (the two forms are exclusive).
- [ ] **Step 2:** Run `pnpm --filter @project-ax/ui test -- page`. Expected: FAIL (`status` is not rendered; no link form).
- [ ] **Step 3: Implement** the four behaviours above in `PageHeader.tsx`. Neither form may emit a `style` attribute.
- [ ] **Step 4:** Add the story `ListPage` › "Link back and status" (axe runs on it).
- [ ] **Step 5:** Run `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck`. Expected: PASS, including `classes.test.ts`.
- [ ] **Step 6: Commit** `(ds) PageHeader: status, a link back, backRef`.

---

### Task 2: `DetailPage` and `WorkspacePage`

**Files:**
- Create: `packages/ui/src/components/DetailPage.tsx`, `packages/ui/src/components/WorkspacePage.tsx`, with a `.stories.tsx` each
- Modify: `packages/ui/src/internal/page.tsx` (export the guard and the header pieces `WorkspacePage` reuses; add `WorkspaceFrame` here or in its own internal file)
- Modify: `packages/ui/src/index.ts`, `packages/ui/src/__tests__/ssr.test.tsx`, `packages/ui/src/__tests__/props.test-d.ts`
- Test: `packages/ui/src/__tests__/page.test.tsx`

**Interfaces:**
- Consumes: `PageFrame`, `usePageGuard`, `PageContext`, `PageHeader` (with Task 1's props), `HeadingLevelContext`, `ShellContext`.
- Produces:
  ```ts
  export interface DetailPageProps extends Omit<PageHeaderProps, 'back'> { back: PageBack; children: ReactNode }
  export function DetailPage(props: DetailPageProps): JSX.Element   // PageFrame, width `wide`, name 'DetailPage'

  export interface WorkspacePageProps extends PageHeaderProps {
    /** `scroll` (default): the body scrolls in the `wide` column. `fill`: the body is a bounded flex column and its child scrolls itself (a Thread). */
    body?: 'scroll' | 'fill' | undefined;
    /** Above the body, in the `wide` column; never scrolls. Read failures and notes about the body. */
    top?: ReactNode | undefined;
    /** Below the body, in the `wide` column; never scrolls. Today's composer. */
    footer?: ReactNode | undefined;
    children: ReactNode;
  }
  export function WorkspacePage(props: WorkspacePageProps): JSX.Element
  ```
- **`WorkspacePage` frame.** The root is a flex column that fills `main` (`ax-flex ax-flex-1 ax-flex-col ax-min-h-none`). Its children, in order:
  1. the header, in the padded `wide` column, not sticky (nothing scrolls under it);
  2. `top`, in the padded `wide` column;
  3. the body:
     - `scroll`: `ax-flex-1 ax-min-h-none ax-overflow-y-auto`, holding the padded `wide` column, which is a flex column at the `section` gap;
     - `fill`: `ax-flex ax-flex-1 ax-min-h-none ax-flex-col`, with no padding, width or overflow. The child owns those, and `Thread` already centres its own `wide` column.
  4. `footer`, in the padded `wide` column.

  The body is at `HeadingLevelContext` 2. It calls `usePageGuard('WorkspacePage')` and provides `PageContext`. The same element sits at each position whatever `body` and `compact` are.

- [ ] **Step 1: Write the failing tests** in `page.test.tsx`:
  ```tsx
  it('DetailPage renders the one h1 and the back', () => {
    render(<DetailPage title="Ship it" back={{ label: 'Tasks', onBack: () => {} }}><Section title="Steps">x</Section></DetailPage>);
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Ship it']);
    expect(screen.getByRole('heading', { name: 'Steps' }).tagName).toBe('H2');
    expect(screen.getByRole('button', { name: 'Back to Tasks' })).toBeTruthy();
  });
  it('WorkspacePage fill puts no scroller around its body', () => {
    render(<WorkspacePage title="Check-in" body="fill"><div data-testid="thread" /></WorkspacePage>);
    for (let el = screen.getByTestId('thread').parentElement; el; el = el.parentElement) {
      expect(el.className).not.toMatch(/overflow-y-auto/);
    }
  });
  it('WorkspacePage scroll scrolls the body and never the header, top or footer', () => {
    render(<WorkspacePage title="Today" top={<p>top</p>} footer={<p>composer</p>}><p>queue</p></WorkspacePage>);
    const scroller = screen.getByText('queue').closest('.ax-overflow-y-auto');
    expect(scroller).not.toBeNull();
    for (const t of ['top', 'composer']) expect(scroller!.contains(screen.getByText(t))).toBe(false);
    expect(scroller!.contains(screen.getByRole('heading', { level: 1 }))).toBe(false);
  });
  // Review Focus 3
  it('WorkspacePage keeps footer and body mounted when compact or body flips', () => {
    const page = (fill: boolean) => (
      <WorkspacePage title="Today" body={fill ? 'fill' : 'scroll'} footer={<input aria-label="Message" />}>
        <input aria-label="Draft" />
      </WorkspacePage>
    );
    const { rerender } = render(<AppShell sidebar={<div />} navLabel="Navigation">{page(false)}</AppShell>);
    const msg = screen.getByRole('textbox', { name: 'Message' }) as HTMLInputElement;
    const draft = screen.getByRole('textbox', { name: 'Draft' });
    fireEvent.change(msg, { target: { value: 'half a sentence' } });
    rerender(<AppShell compact sidebar={<div />} navLabel="Navigation">{page(true)}</AppShell>);
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(msg);
    expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(draft);
    expect(msg.value).toBe('half a sentence');
  });
  it('a WorkspacePage inside a page throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<ListPage title="A"><WorkspacePage title="B">x</WorkspacePage></ListPage>))
      .toThrow('WorkspacePage: a page cannot render inside another page');
  });
  ```
  In `props.test-d.ts`:
  - `// @ts-expect-error` on `<DetailPage title="x">` (no back);
  - `// @ts-expect-error` on `<WorkspacePage title="x" className="y">`.
- [ ] **Step 2:** Run `pnpm --filter @project-ax/ui test -- page`. Expected: FAIL (not exported).
- [ ] **Step 3: Implement** the two frames and export `DetailPage`, `DetailPageProps`, `WorkspacePage` and `WorkspacePageProps`. Add both to the `ssr.test.tsx` no-inline-style sweep.
- [ ] **Step 4: Write the stories.**
  - `DetailPage`: a link back + status + actions, then a long body.
  - `WorkspacePage`:
    - scroll with a footer composer (`Composer`);
    - fill with a `Thread`;
    - `top` with a `Notice`.
- [ ] **Step 5:** Run `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck && pnpm --filter @project-ax/ui build`. Expected: PASS.
- [ ] **Step 6:** Run `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm --filter @project-ax/ui stories:update`. Expected: new baselines only for the new stories and Task 1's ListPage story, and axe clean. `git status packages/ui/stories-test/__screenshots__` shows no other baseline changed.
- [ ] **Step 7: Commit** `(ds) DetailPage and WorkspacePage`.

---

### Task 3: Task onto `DetailPage`

**Files:**
- Modify: `packages/channel-web/src/components/workspace/TaskPage.tsx`, `TaskSteps.tsx`, `TaskUpdates.tsx`, `RepeatTaskBody.tsx`
- Modify: `packages/channel-web/src/components/workspace/WorkspaceShell.tsx` (stop passing `leading` to `TaskPage`, ~:1053)
- Test: `packages/channel-web/src/components/workspace/__tests__/TaskPage.test.tsx`, plus `WorkspaceShellRouting.test.tsx` wherever it names the back link

**Interfaces:**
- Consumes: `DetailPage` with `back` = `{ label: 'Tasks', ...linkOf(routeLinkProps({ kind: 'tasks' }, onNavigate)) }`. Map `onClick` → `onNavigate`.
- `backRef={tasksLinkRef}`, retyped to `HTMLElement`. `status={detail !== null ? <StatusPill {...pillOf(detail)} /> : undefined}`. `actions={<TaskActions …/>}`: one node, slot order unchanged. **Resume stays inside `actions`, not `primaryAction`**, so `useFocusAfterPress` keeps its slots.
- `TaskPage` drops its `leading` prop. `DetailPage`'s header places `NavTrigger`.

**Rules:**
- The frame at :686-768 goes: the scroller div, the `max-w-[1000px]` grid, the phone sticky row and the raw `header`/`h1`.
- `MetaRow`, the action note (`noteRef`, `tabIndex={-1}`, the `aria-describedby` target) and the `role="status"` PollLine move to the **top of the body**, in that order, before the `AsyncState`. They stay always-mounted with the task, as today.
- Card + visually hidden `Heading` pairs become `<Section title titleHidden><Card>…</Card></Section>`: "Latest update" (:1499), "About this task" (:1744), "Updates" (`TaskUpdates.tsx:125`) and "Run history" (`RepeatTaskBody.tsx:87`). Their `region` names stay.
- `TaskSteps.tsx:487-497` becomes `<Section title={<>visible 1/2 + Text visuallyHidden "Steps · 1 of 2 done"</>} action={add-step IconButton}><Card>…`. Its accessible name stays "Steps · 1 of 2 done", and its `ref` focus target moves to the `Section` content or stays on an inner element (implementer's choice; the Steps tests pin it).
- ClaimBanner's raw `h2` (:1670-1675) becomes a package `Heading`. The MissLine `Heading visuallyHidden` (:1604) stays as it is.
- The outline is unchanged: h1 task, then h2s.

- [ ] **Step 1: Rewrite the frame tests first** in `TaskPage.test.tsx`:
  - `renderPage` drops `leading` and wraps in `<AppShell compact={opts.compact ?? false} sidebar={<div />} navLabel="Navigation">`. Tests that used the injected "Open navigation" button (:408, :3156) use the real `NavTrigger` under `compact`.
  - Around :986-1000 (back link): `getByRole('link', { name: 'Back to Tasks' })` has `href` `/workspace/tasks`; a plain click calls `onNavigate({ kind: 'tasks' })`; ctrl+click does not.
  - Around :2394 (focus after the box closes): `document.activeElement` is `getByRole('link', { name: 'Back to Tasks' })`.
  - Around :3308-3320 (the phone sticky row): **replaced** by a test that, under `compact`, the back link, the "Open navigation" trigger, the title and "Check now" all render, in DOM order back < trigger < title < check. That pins the controls, not the stickiness; see Decisions.
  - :3283-3306 (DOM order equals visual order, no `order-*`/`contents`): keep.
  - :292, :3212, :3249, :3271 (`h1.parentElement` has the pill text): keep unchanged; they must pass.
  - Add: the `role="status"` line exists before the task detail resolves, and is the same element afterwards (Review Focus).
- [ ] **Step 2:** Run `pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/TaskPage.test.tsx`. Expected: FAIL on the back-link, focus and order tests.
- [ ] **Step 3: Implement** the rules above. In `WorkspaceShell.tsx`, drop `leading={navTrigger}` from `TaskPage`.
- [ ] **Step 4:** Run the TaskPage, TaskSteps, TaskUpdates, RepeatTaskBody, `WorkspaceShell` and `WorkspaceShellRouting` tests, then `pnpm --filter @ax/channel-web exec tsc -b`. Expected: PASS. Every `heading {level: 1, name}` and Steps `heading level 2` assertion passes unchanged.
- [ ] **Step 5:** Run `pnpm lint:ui:prune && pnpm lint`. Expected: clean. Stage `eslint-suppressions.json`.
- [ ] **Step 6: Commit** `(ds) Task is a DetailPage`.

---

### Task 4: Task check-in onto `WorkspacePage`

**Files:**
- Modify: `packages/channel-web/src/components/workspace/TaskCheckinPage.tsx`
- Modify: `packages/channel-web/src/components/workspace/WorkspaceShell.tsx` (stop passing `leading` to `TaskCheckinPage`, ~:1084)
- Test: `packages/channel-web/src/components/workspace/__tests__/TaskCheckinPage.test.tsx`

**Interfaces:**
- Consumes: `WorkspacePage` with:
  - `title`: unchanged ("Shared run thread" | "Run transcript" | "Check-in {when}" | "Check-in");
  - `back`: `{ label: page?.taskName ?? 'Task', href, onNavigate }` from `routeLinkProps({ kind: 'task', agentId, routineId }, onNavigate)`;
  - `body`: `'fill'` exactly when `<AgentConversation readOnly>` renders, otherwise `'scroll'`;
  - `top`: the refresh-failed `Notice`, then either `CheckinSummary` or the repeat note.
- `CheckinSummary` (:261-303) becomes `<Section title="How this check-in went" titleHidden>`. The `border-b bg-muted` band look goes (look only).
- The loading/error `AsyncState` and the `NOTHING_ELSE` line are the `scroll` body's children. All four `max-w-` tokens in the file go (:150, :166, :199, :203).
- The breadcrumb import and JSX go. The separate "Tasks" crumb is dropped: the sidebar's Tasks item and the task page's own back reach it. This is spec §5.3.

- [ ] **Step 1: Rewrite the tests** in `TaskCheckinPage.test.tsx`:
  - `leading` (:111) goes, and the render wraps in `AppShell` as in Task 3.
  - :426-445 becomes "back leads to the task": `getByRole('link', { name: \`Back to ${TASK_NAME}\` })` has `href` `/workspace/tasks/a1/t1` and `title` TASK_NAME, and a plain click calls `onNavigate` with the task route.
  - :447-456 (while loading): `link 'Back to Task'` with the same href.
  - Add: with the transcript shown, the `region 'Conversation with …'` has no ancestor whose class matches `overflow-y-auto` other than its own (Review Focus 2).
  - Add (Review Focus 5): with a 120-character task name, the back's name and `title` hold the whole name.
- [ ] **Step 2:** Run the file. Expected: FAIL on the back and region tests.
- [ ] **Step 3: Implement.** Drop `leading={navTrigger}` for check-in in `WorkspaceShell.tsx`. If no page passes `navTrigger` any more, delete it and its comment (`WorkspaceShell.tsx:950-962`); the `NavTrigger` import goes if unused.
- [ ] **Step 4:** Run `TaskCheckinPage.test.tsx`, `WorkspaceShellRouting.test.tsx` and `WorkspaceShell.test.tsx`, then `tsc -b`. Expected: PASS. The `heading {level: 1, name: /^Check-in/}` and "How this check-in went" assertions pass unchanged.
- [ ] **Step 5:** `pnpm lint:ui:prune && pnpm lint`; stage `eslint-suppressions.json`.
- [ ] **Step 6: Commit** `(ds) Task check-in is a WorkspacePage with back to its task`.

---

### Task 5: Today onto `WorkspacePage`

**Files:**
- Modify: `packages/channel-web/src/components/workspace/TodayView.tsx`, `AgentSelfChanges.tsx`, `HomeComposer.tsx`, `WorkspaceShell.tsx` (the Today block, ~:980-1033)
- Delete: `packages/channel-web/src/lib/chat-layout.ts`, if `CHAT_CONTENT_CLASS` has no users left
- Test: `__tests__/TodayView.test.tsx`, `WorkspaceShell.test.tsx`, `ChatWidth.test.tsx`, `responsive-shell.test.tsx` (run only; expected to pass unchanged)
- Modify: `packages/ui/stories-test/stories.spec.ts` (segmented keyboard test)

**Interfaces:**
- `TodayView` gains these props and renders `<WorkspacePage title="Today" description={…} actions={filter} footer={composer}>`:
  ```ts
  date: string;          // the shell's today(), "Friday, August 21"
  filter: ReactNode;     // the shell's RadioGroup
  composer: ReactNode;   // the shell's <HomeComposer …/>
  ```
- **Description:** `{date} · <Text inline>{headline}</Text>`. The headline stays its own text node, so `getByText('Nothing is waiting on you.')` still matches exactly. The headline's own `h1` (:373) goes, which ends the double `h1`. The summary line (tick + "2 agents working · 3 waiting on you") stays at the top of the body.
- **The shell's filter:** `<RadioGroup label="Filter today" hideLabel appearance="segmented" value={filter} onChange={setFilter} options={[{ value: 'needs', label: countLabel('Needs you', pending) }, { value: 'working', label: countLabel('Working', workingCount) }]} />`, where `countLabel(l, n) = n > 0 ? \`${l} ${n}\` : l`.
- `HomeComposer` drops its `CHAT_CONTENT_CLASS` wrapper, since the footer column pads it. `TodayView` drops `CHAT_CONTENT_CLASS py-6` and the shell's `flex-1 overflow-y-auto` div.
- `AgentSelfChanges` (:39-43) becomes `<Section title={SELF_CHANGES_HEADING} description={SELF_CHANGES_NOTE}><Card flush><List …>`.
- `TodayTaskGroup`'s row `h2` stays (a row heading in a list).

- [ ] **Step 1: Rewrite the tests.**
  - `TodayView.test.tsx`: the 7 `getByRole('heading', { level: 1 }).textContent === headline` assertions (:298, :879, :888, :895, :900, :949, :956) become:
    - `getByRole('heading', { level: 1, name: 'Today' })`;
    - `getByText(<headline>)`;
    - one test that `queryAllByRole('heading', { level: 1 })` has length 1.

    `renderToday` passes `date`, `filter` and `composer` stubs.
  - `WorkspaceShell.test.tsx`: the four `radio … .textContent` checks (:300-310, :543-553, :951, :1040) become accessible names:
    - `{ name: 'Needs you 2' }` and `{ name: 'Needs you 1' }`;
    - and for the zero case, `{ name: 'Needs you' }` exact, plus `queryByRole('radio', { name: /Needs you \d/ })` is null.
  - `ChatWidth.test.tsx` :86-98 becomes "Today's composer sits in the page's footer column": the HomeComposer group's nearest ancestor with class `ax-max-w-wide` exists, the same token the `Thread` column uses. The `CHAT_CONTENT_CLASS` pin goes, along with the module.
- [ ] **Step 2:** Run those three files. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Pin the keyboard path in a story test.** In `stories.spec.ts`, beside the existing segmented test (~:528), add: focus the first radio of the segmented `RadioGroup` story, press `ArrowRight`, and expect the second radio to be checked and focused.
- [ ] **Step 5:** Run the channel-web tests above, `responsive-shell.test.tsx`, `WorkspaceShellRouting.test.tsx`, `WorkspaceGrantResume.test.tsx`, `WorkspaceCreateAgentRoute.test.tsx` and `WorkspaceShellSidebarChats.test.tsx` (their `heading {name: 'Today'}` finds), then `tsc -b`. Run `pnpm --filter @project-ax/ui stories:update` (Docker) for the new story test. Expected: PASS, and no other baseline changes.
- [ ] **Step 6:** `pnpm lint:ui:prune && pnpm lint`; stage `eslint-suppressions.json`.
- [ ] **Step 7: Commit** `(ds) Today is a WorkspacePage: one h1, the composer pinned in its footer`.

---

### Task 6: Delete `WorkspaceHeader`; widen the page convention test

**Files:**
- Delete: `packages/channel-web/src/components/workspace/WorkspaceHeader.tsx`, `__tests__/Segmented.test.tsx`
- Modify: `packages/channel-web/src/__tests__/page-convention.test.ts` (`MUST_SWEEP` += `TodayView`, `TaskPage`, `TaskCheckinPage`)
- Modify: `packages/channel-web/src/components/workspace/__tests__/AgentViewHeadings.test.tsx:154` (a comment that names `WorkspaceHeader`)

- [ ] **Step 1:** Run `grep -rn "WorkspaceHeader\|Segmented\b\|chat-layout\|CHAT_CONTENT_CLASS" packages/channel-web/src`. Expected: only the files above.
- [ ] **Step 2:** Delete the files and add the three names to `MUST_SWEEP`. `Segmented.test.tsx`'s keyboard cases are covered by Task 5's story test and native radio behaviour; Home/End is dropped (see Decisions). Say so in the commit body.
- [ ] **Step 3:** Run `pnpm --filter @ax/channel-web exec vitest run src/__tests__/page-convention.test.ts` and `tsc -b`. Expected: PASS, with no allow-list entries added.
- [ ] **Step 4:** `pnpm lint:ui:prune && pnpm lint`; stage `eslint-suppressions.json`.
- [ ] **Step 5: Commit** `(ds) delete WorkspaceHeader and Segmented; the convention test sweeps Today, Task and check-in`.

---

### Task 7: Docs, gate, walk

**Files:**
- Modify: `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md` (S5b row: S5b-1 merged #1305; S5b-2a built; S5b-2b owes …)
- Modify: `DESIGN.md` (Pages: `DetailPage`, `WorkspacePage` and its `body`/`top`/`footer`; `status` and link `back`)

- [ ] **Step 1:** Update the roadmap row and `DESIGN.md`. In the roadmap's S5b follow-ups, record the S5b-2b scope:
  - agent view;
  - Agent settings with `nav`;
  - "Authored by your agents" back to h3;
  - the deferred `body-strong` titles;
  - the `header` ban.
- [ ] **Step 2: Full gate.**
  - `pnpm build`
  - `pnpm -r --no-bail run test` with `DOCKER_HOST` set
  - `pnpm test:eslint-rules`
  - `pnpm test:scripts`
  - `pnpm lint`
  - `pnpm lint:ui:prune`
  - `node scripts/ui-suppressions-ratchet.mjs origin/main`
  - `scripts/memory-append-check.sh origin/main`
  - the Docker story run

  Expected: all green, and every suppression total ≤ main's.
- [ ] **Step 3: Before/after walk** on kind: main vs branch, light/dark × 1440/390, artifacts only under `~/ax-ui-eval/s5b-2a/`. Judge function, not look. Cover:
  - Today: the filter counts and arrows; the composer draft surviving a resize across `md`; the queue scrolling under a fixed header and composer.
  - Task: in each state (needs you, paused, done, repeat); back by click and by modified click; Not yet → focus on back; the actions on a phone.
  - Check-in: the transcript sticks to the bottom, the summary stays put, back to the task.
  - Every page: one `h1`, identical outlines below it, no new axe or console errors.
- [ ] **Step 4: Commit** `(ds) S5b-2a docs: roadmap, DESIGN.md`.

---

## Decisions (my calls; written to the shard in Task 0)

1. **S5b-2 ships as two PRs, 2a then 2b, never stacked.**
   - Why: the spec's PR 2 covers about 15 surfaces and their tests, more than S5b-1's 94 files. Each half carries the package pieces its own pages need.
   - Cost if wrong: one extra PR cycle.
2. **Task check-in is a `WorkspacePage` with `back`, not a `DetailPage`.**
   - Why: its body is a `Thread`, which must be the scroller. `DetailPage`'s single page scroller would break stick-to-bottom.
   - Cost if wrong: the frame can be swapped later; nothing else depends on it.
3. **`WorkspacePage` has `body: 'scroll' | 'fill'`, plus `top` and `footer` slots. `aside` and `density` wait for S5b-2b's agent view.**
   - Why: Today needs scroll plus footer, and check-in needs fill plus top. No prop ships without a caller.
4. **On a phone, Task's back and actions no longer stay pinned while the title scrolls away.** Every control is still there, at the top of the page.
   - Why: page types keep one header model (sticky on desktop, scrolls away on phone). A Task-only pinned toolbar is the hand-built frame this card removes.
   - Cost if wrong: on a long Task page on a phone, Pause/⋯ need a scroll back to the top. This is the call most worth your review.
5. **Task's meta chips, action note and live status line move to the top of the body.**
   - Why: `description` is a paragraph, so they can't nest there. They keep their roles, ids and always-mounted status.
6. **`back` gains a link form (`href` + `onNavigate`, `ListRow`'s contract) and `backRef`.**
   - Why: Task's and check-in's backs are real links today (open in a new tab works), and Task moves focus to its back after the reply box closes.
7. **Today: `TodayView` renders the page. The description is "{date} · {headline}", the summary line stays in the body, and the filter is `RadioGroup appearance="segmented"` with counts in the option labels.**
   - Why: the headline is computed in `TodayView`, and `WorkspaceShell` must not become a page file before its S5b-3 load error moves.
8. **Today's filter loses Home/End.**
   - Why: native radios have none, and with two options the arrows reach both. This keeps `Segmented`'s Radix workaround (about 100 lines) out of the codebase.
   - Cost if wrong: a keyboard user presses → instead of End.
9. **Task keeps Resume inside `actions`.**
   - Why: `useFocusAfterPress` returns focus by slot, so moving Resume to `primaryAction` would reorder the slots. Rule 2 is held: the page's actions all live in the header.
10. **The check-in "Tasks" crumb is dropped** (spec §5.3). The sidebar's Tasks item and the task page's back reach Tasks.
