# S5b-2b — the agent view and Agent settings on page types Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `SettingsPage nav`, `WorkspacePage aside` and `density="compact"` in `@project-ax/ui`. Move the agent view (conversation, side panel, load error) and Agent settings onto page types. Turn the section titles inside them into `Section`s, delete `components/ui/breadcrumb.tsx`, ban raw `header`, and close the S5b-2a follow-ups.

**USER DIRECTIVE (binding on every task, review and before/after comparison), verbatim:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

**Architecture:**
- **Package.**
  - `WorkspacePage` gains `aside`, a side column beside the whole frame (header through footer), and `density="compact"`, a one-line header.
  - `SettingsPage` gains `nav`, a section menu column beside the body. With `nav`, the column widens to `wide`.
  - Both keep the S5b-2a promise: optional slots are positional siblings, so turning one on or off never remounts the body.
- **channel-web.**
  - `AgentView` renders the conversation as a `WorkspacePage`:
    - `density="compact"`; the panel toggles go in `actions`;
    - the failure notices go in `top`;
    - `body="fill"` holds `AgentConversation`;
    - on desktop the rail panel goes in `aside`. Below `lg` the panel stays a channel-web `Sheet`.
  - The load error becomes a `WorkspacePage` titled with the failure.
  - `AgentSettings` renders one `SettingsPage` tree in every mode. From `lg` up it passes `nav`. Below `lg` it uses the list-then-section flow. Each section's title is a `Section`, so nested sections come out one level down ("Authored by your agents" is h3 again).

**Tech Stack:** React 19, TypeScript (`exactOptionalPropertyTypes` on), Tailwind 3.4.19 via the restricted `ax-` preset (breakpoints `md`/`lg` exist; `Grid` and `Combobox` use them), lucide-react, Vitest + jsdom + Testing Library. Storybook 10 with Playwright + axe runs in the digest-pinned Docker image (`pnpm --filter @project-ax/ui stories:update`). **No new dependencies.**

**Spec:** `docs/superpowers/specs/2026-12-07-project-ax-ui-s5b-pages-design.md` (§5.1 `density`, §5.2, §5.3 the `WorkspacePage` and `SettingsPage` rows and "Agent settings is a `SettingsPage` with `nav` and `back`", §5.5, §6 item 2b), under the agent-first UI spec `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (§5.4, §6.3 rules 1–3). Roadmap card **S5b Headers + archetypes** (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:47`). S5b-2a's plan (`2026-12-09-project-ax-ui-s5b-2a-today-tasks.md`) and its decisions shard (`.claude/memory/decisions/2026-12-09-S5B2A-1.md`) are the precedent for every pattern here.

## Global Constraints

- One `h1` per page, rendered only by a page type. Levels below it come from `Section` nesting, never from the call site. A raw `h2`–`h4` in a touched file becomes a `Section` (it titles a block) or a package `Heading` (it labels something that is not a block, or a layout needs its own wrapper).
- Widths come from the `width` tokens: `narrow` 360, `form` 480, `content` 680, `wide` 900. Any new fixed width is a named key in `packages/ui/src/tailwind/preset.ts`, never an arbitrary value.
- Package rules (spec §5.3):
  - restricted `ax-` preset and token scales only;
  - no `className`/`style` passthrough props;
  - `compact` comes from `ShellContext`, and `md:`/`lg:` variants only where a component already depends on the viewport;
  - the package emits no inline style.
- **The tree never changes with `compact`, `body`, `aside`, `nav` or `density`.** Only classes change, plus optional slots in fixed positions, so a draft, a stream or an unsaved edit survives.
- `PageHeader` never focuses itself. Focus moves only when a caller calls `.focus()` on `titleRef`, `backRef` or `Section`'s new `titleRef`.
- `back` is named `Back to {label}`, and its visible text is `{label}` (S5b-1).
- channel-web: new code adds no lint suppressions. Every task that removes violations runs `pnpm lint:ui:prune` and stages `eslint-suppressions.json`. Never hand-edit that file.
- `packages/ui` writes need the `.ax-ds-task` marker in the worktree root (`scripts/hooks/guard-ds-writes.mjs`).
- Tests:
  - Run `pnpm --filter @project-ax/ui build` before channel-web tests that exercise package changes.
  - Every channel-web test run also runs `pnpm --filter @ax/channel-web exec tsc -b`, whose tsc covers test files.
  - Docker-backed suites need `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock`.
- **Out of scope, untouched:**
  - the `h1` ban, `FocusPage`, `BasePage`, `SharedArtifactPage`, `AppsApprovePage`, `SetupShell` and `WorkspaceShell`'s load error. These are S5b-3, built in parallel in `ax-next-ui-s5b-3`. Whichever PR merges second resolves the shared lines: the `no-raw-elements` list, `page-convention.test.ts`, the import lists in `props.test-d.ts`/`ssr.test.tsx`, and `index.ts`;
  - the chat thread, composer and message layout inside `AgentConversation` (S7);
  - `Section collapsible` (no caller; ConnectorsTab's collapsible grant list waits for S7b's `Disclosure`);
  - S6b's editors and dialogs.

## Review Focus

1. **"Back to {agent}" from Agent settings lands on the very conversation that was open.** That includes a half-typed draft, pending uploads and a reply still streaming. The conversation's `WorkspacePage` stays mounted behind `hidden` while settings show, exactly as today's `div hidden` does.
   - Test: Task 5 (type a draft, open settings, go back; the textbox is the same element and keeps its value).
2. **Resizing across `md` and `lg` on Agent settings with an unsaved Instructions edit.** The edit survives, because every mode renders one `SettingsPage` tree, and `nav` appearing at `lg` only fills a slot. Today the three branches return different trees and the edit is lost.
   - Test: Task 2 (package: the body survives `nav` toggling) and Task 5 (an Instructions draft survives `compact` flipping).
3. **The side panel when `aside` comes and goes.** It opens beside the thread on desktop and as a sheet below `lg`, never both. The artifact viewer keeps its reading width (half the page, at least `form`). The conversation never remounts when the panel opens, closes or moves between column and sheet.
   - Test: Task 3 (package: the column's children keep their DOM when `aside` toggles) and Task 4.
4. **Deep links to a settings section on a phone or tablet** (`/workspace/agents/:id/settings/:section`, including the return from a connector sign-in) open drilled into that section. A generic Settings entry opens the list, and "Back to Settings" returns to it.
   - Test: Task 5 (`startOnList` false and true, with `compact` and with `stacked`).
5. **A long agent name in the compact header.** It stays on one line and truncates, keeps the full name as the h1's accessible name and `title`, and never pushes the panel toggles off a 390px screen.
   - Test: Task 3 (package compact density) and Task 4.

---

### Task 0: Worktree setup, decisions, spec amendment

**Files:**
- Create: `.ax-ds-task` (empty, gitignored marker)
- Create: `.claude/memory/decisions/<date>-S5B2B-1.md` (via the script)
- Modify: `docs/superpowers/specs/2026-12-07-project-ax-ui-s5b-pages-design.md` §5.1, §5.2, §5.3

- [ ] **Step 1:** In `/Users/vpulim/dev/ai/ax-next-ui-s5b-2b`, run `touch .ax-ds-task && git check-ignore .ax-ds-task`. Expected: the path is printed.
- [ ] **Step 2:** Run `target=$(scripts/memory-write-target.sh --shard decisions S5B2B-1); mkdir -p "$(dirname "$target")"; echo "$target"`. Write one row per item under *Decisions* at the end of this plan, in the S5B2A-1 shard's table format.
- [ ] **Step 3:** Amend the spec:
  - §5.1: `density` is a `WorkspacePage` prop, not a `PageHeader` prop every page type takes.
  - §5.2: `collapsible` is dropped (no caller). `Section` gains `titleRef`.
  - §5.3, under "Changes":
    - Agent settings keeps one `h1`, "{agent} settings", in every mode. Below `lg` it uses the list-then-section flow; from `lg` up it shows `nav`.
    - The rail's panel titles become package `Heading`s, not `Section`s, because the panel body is its own bounded scroller.
    - The agent view's avatar leaves the header.
- [ ] **Step 4: Commit** the plan, shard and spec: `(ds) S5b-2b plan and decisions`.

---

### Task 1: Package follow-ups — `Section`, `Text`, `Thread`, the workspace bands

**Files:**
- Modify: `packages/ui/src/components/Section.tsx`, `Heading.tsx`, `Text.tsx`, `Thread.tsx`, `packages/ui/src/internal/page.tsx`
- Test: `packages/ui/src/__tests__/section.test.tsx`, `text.test.tsx`, `thread.test.tsx`, `page.test.tsx`, `props.test-d.ts`
- Modify: `packages/ui/src/components/Section.stories.tsx`, `Text.stories.tsx` (one story each)

**Interfaces:**
- Produces:
  ```ts
  // Section: a caller that moves focus to the title (AgentApps' removal fallback). The heading gets tabIndex={-1}
  // only when titleRef is given. Section never focuses itself.
  titleRef?: Ref<HTMLHeadingElement> | undefined;
  // Text: agent- or person-written text. 'words' breaks a long token; 'lines' also keeps the author's line breaks
  // (white-space: pre-wrap).
  wrap?: 'words' | 'lines' | undefined;
  ```
  `Heading` takes a `ref` (React 19 ref-as-prop) and a `tabIndex?: -1`, both used only by `Section`. Neither is exported in a way that lets a caller style it.
- Behaviour:
  - **`Section titleHidden` with no `action`** renders the hidden heading with no title row. This fixes the empty row, about 12px of extra gap (S5b-2a follow-up).
  - **`Thread`'s column gutter** follows `ShellContext`: `ax-px-lg` compact, `ax-px-xl` otherwise. That is the page frames' `GUTTER`, so a compact `fill` header lines up with the thread (S5b-2a follow-up).
  - **`Thread`'s region is in the Tab order** (`tabIndex={0}`), so a transcript with nothing focusable can still be scrolled from the keyboard. This fixes axe `scrollable-region-focusable` (S5b-2a follow-up). Programmatic focus to it keeps working.
  - **`WorkspaceFrame`'s `present()`** treats `''` as absent, so an empty-string `top`/`footer` draws no band (S5b-2a follow-up).
  - **Long comment lines:** `page.tsx` comment lines are rewrapped at 120 characters (S5b-2a follow-up).

- [ ] **Step 1: Write the failing tests.**
  ```tsx
  // section.test.tsx
  it('draws no title row for a hidden title with no action', () => {
    render(<Section title="Runs" titleHidden><p>body</p></Section>);
    const section = screen.getByRole('heading', { name: 'Runs' }).closest('section')!;
    // No title row (the Inline that held only the hidden heading).
    expect(section.querySelector('.ax-justify-end')).toBeNull();
  });
  it('hands the caller a focusable title', () => {
    const ref = createRef<HTMLHeadingElement>();
    render(<Section title="Apps" titleRef={ref}>x</Section>);
    ref.current!.focus();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Apps' }));
    expect(screen.getByRole('heading', { name: 'Apps' }).getAttribute('tabindex')).toBe('-1');
  });
  it('keeps a title out of the Tab order when no titleRef is given', () => {
    render(<Section title="Apps">x</Section>);
    expect(screen.getByRole('heading', { name: 'Apps' }).hasAttribute('tabindex')).toBe(false);
  });
  // text.test.tsx
  it('keeps the author\'s line breaks with wrap="lines"', () => {
    render(<Text wrap="lines">{'a\nb'}</Text>);
    expect(screen.getByText(/a\s+b/).className).toMatch(/ax-whitespace-pre-wrap/);
    expect(screen.getByText(/a\s+b/).className).toMatch(/ax-break-words/);
  });
  // thread.test.tsx
  it('puts the transcript region in the Tab order', () => { /* region tabIndex === 0 */ });
  it('uses the compact gutter under a compact shell', () => { /* column class has ax-px-lg, not ax-px-xl */ });
  // page.test.tsx
  it('draws no band for an empty-string top or footer', () => {
    render(<WorkspacePage title="T" top="" footer="">x</WorkspacePage>);
    // only the header band and the body: no element with the band class and no children
  });
  ```
  In `props.test-d.ts`: `// @ts-expect-error` on `<Text wrap="pre">`.
- [ ] **Step 2:** Run `pnpm --filter @project-ax/ui test -- section text thread page`. Expected: FAIL.
- [ ] **Step 3: Implement.** Fix any existing `thread.test.tsx` assertion on `tabIndex === -1` and say so in the commit body.
- [ ] **Step 4:** Add the stories `Section` › "Hidden title" and `Text` › "Written text" (`wrap="lines"` with a long URL).
- [ ] **Step 5:** Run `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck && pnpm --filter @project-ax/ui build`, then the Docker `stories:update`.
  - Expected: PASS. New baselines for the two stories.
  - `Thread` and `WorkspacePage` baselines may move by the compact gutter. Every other baseline is unchanged; check with `git status packages/ui/stories-test/__screenshots__`.
  - Axe is clean on the `Thread` stories, including one with only plain text.
- [ ] **Step 6: Commit** `(ds) Section, Text, Thread: the S5b-2a follow-ups`.

---

### Task 2: `SettingsPage nav`

**Files:**
- Modify: `packages/ui/src/components/SettingsPage.tsx`, `packages/ui/src/internal/page.tsx`, possibly `packages/ui/src/tailwind/preset.ts` (a named width for the nav column)
- Modify: `packages/ui/src/components/SettingsPage.stories.tsx`
- Test: `packages/ui/src/__tests__/page.test.tsx`, `props.test-d.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface SettingsPageProps extends PageHeaderProps {
    /** A section menu (a NavSection) beside the body. The caller passes it only where there is room; below that it
     *  shows the menu as the page's body instead. With nav, the column is `wide`. */
    nav?: ReactNode | undefined;
    children: ReactNode;
  }
  ```
- **Layout.** `PageFrame` gains an optional `nav`:
  - The header spans the column.
  - Under it is a row: the nav column first, then the body.
    - The nav column has a fixed width from a named preset key: 200–260px, the existing `sidebar` width or a new `settings-nav` key. It is sticky under the sticky header on desktop.
    - The body is `ax-min-w-none ax-flex-1` and keeps the `section` gap.
  - Without `nav`, the nav slot is `null`, so the body's position never changes and S5b-1 pages render as they do now.
  - The column is `wide` with `nav` and `content` without it.
  - The nav's heading level is irrelevant (`NavSection` has none). The body opens at level 2.

- [ ] **Step 1: Write the failing tests** in `page.test.tsx`:
  ```tsx
  it('SettingsPage puts the nav beside the body, after the header', () => {
    render(<SettingsPage title="Quill settings" nav={<NavSection label="Settings sections" hideLabel><NavItem label="Model" onSelect={() => {}} /></NavSection>}><Section title="Model">x</Section></SettingsPage>);
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Model', level: 2 })).toBeTruthy();
  });
  // Review Focus 2
  it('SettingsPage keeps the body mounted when nav comes and goes', () => {
    const page = (nav: boolean) => (
      <SettingsPage title="Quill settings" nav={nav ? <NavSection label="S" hideLabel><NavItem label="A" onSelect={() => {}} /></NavSection> : undefined}>
        <textarea aria-label="Instructions" />
      </SettingsPage>
    );
    const { rerender } = render(page(true));
    const box = screen.getByRole('textbox', { name: 'Instructions' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'unsaved' } });
    rerender(page(false));
    expect(screen.getByRole('textbox', { name: 'Instructions' })).toBe(box);
    expect(box.value).toBe('unsaved');
  });
  it('SettingsPage is wide with nav and content without it', () => { /* column class ax-max-w-wide vs ax-max-w-content */ });
  ```
- [ ] **Step 2:** Run `pnpm --filter @project-ax/ui test -- page`. Expected: FAIL.
- [ ] **Step 3: Implement.** Check that `ListPage` and `DetailPage` still render unchanged (their existing tests pass untouched).
- [ ] **Step 4:** Add the story `SettingsPage` › "With section nav": nine `NavItem`s, one current, and a `Section` body.
- [ ] **Step 5:** Run the ui test, typecheck and build, then the Docker `stories:update`. Expected: PASS. Only the new story's baselines are added.
- [ ] **Step 6: Commit** `(ds) SettingsPage nav: a section menu beside the body`.

---

### Task 3: `WorkspacePage aside` and `density="compact"`

**Files:**
- Modify: `packages/ui/src/components/WorkspacePage.tsx`, `packages/ui/src/internal/page.tsx`, `packages/ui/src/internal/PageHeader.tsx`, possibly `packages/ui/src/tailwind/preset.ts`
- Modify: `packages/ui/src/components/WorkspacePage.stories.tsx`
- Test: `packages/ui/src/__tests__/page.test.tsx`, `props.test-d.ts`, `ssr.test.tsx` (no new component; the sweep already covers `WorkspacePage`)

**Interfaces:**
- Produces:
  ```ts
  export interface WorkspaceAside {
    /** Names the complementary landmark: "Memory", "Files". */
    label: string;
    /** `default`: the `narrow` token. `wide`: half the page, never narrower than `form` (something to read). */
    size?: 'default' | 'wide' | undefined;
    content: ReactNode;
  }
  export interface WorkspacePageProps extends PageHeaderProps {
    // …S5b-2a fields unchanged…
    /** A side column beside the whole frame (header to footer). The caller leaves it out where it shows the panel
     *  some other way (a sheet below `lg`). */
    aside?: WorkspaceAside | undefined;
    /** `compact`: a one-line header bar (the agent view). No description; the title truncates on one line with its
     *  full text in `title`. */
    density?: 'default' | 'compact' | undefined;
  }
  ```
  `PageHeader` gains an internal `density` prop (not in `PageHeaderProps`, so no other page type can take it).
- **Frame.** `WorkspaceFrame`'s root becomes a row that fills `main`:
  - first, the existing column (header, `top`, body, `footer`), `ax-min-w-none ax-flex-1`;
  - then, when `aside` is given, an `<aside aria-label={label}>`: a bounded flex column with a start border (`border-line`), no shrinking, and the width from `size`. It opens at heading level 2.

  The column is always the first child, so it never remounts when `aside` toggles.
- **Compact header:**
  - one row, with no `back` row and no description;
  - the title uses the `heading` role, `ax-truncate`, with `title={title}` on the h1;
  - the vertical padding shrinks to `sm`;
  - a bottom border marks the bar;
  - `NavTrigger` and `actions` sit on the same row, and the actions never shrink.

- [ ] **Step 1: Write the failing tests** in `page.test.tsx`:
  ```tsx
  it('WorkspacePage puts the aside beside the frame, named', () => {
    render(<WorkspacePage title="Quill" body="fill" aside={{ label: 'Files', content: <p>files</p> }}><div data-testid="thread" /></WorkspacePage>);
    const aside = screen.getByRole('complementary', { name: 'Files' });
    expect(aside.contains(screen.getByRole('heading', { level: 1 }))).toBe(false);
    expect(aside.contains(screen.getByTestId('thread'))).toBe(false);
  });
  // Review Focus 3
  it('WorkspacePage keeps its column mounted when aside comes and goes', () => {
    const page = (open: boolean) => (
      <WorkspacePage title="Quill" body="fill" aside={open ? { label: 'Files', content: <p>files</p> } : undefined}>
        <input aria-label="Message" />
      </WorkspacePage>
    );
    const { rerender } = render(page(false));
    const msg = screen.getByRole('textbox', { name: 'Message' }) as HTMLInputElement;
    fireEvent.change(msg, { target: { value: 'half a sentence' } });
    rerender(page(true));
    rerender(page(false));
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(msg);
    expect(msg.value).toBe('half a sentence');
  });
  // Review Focus 5
  it('a compact header keeps a long title on one line with its full text', () => {
    const long = 'Quarterly revenue reconciliation assistant for the finance and operations teams';
    render(<WorkspacePage title={long} density="compact" actions={<button type="button">Files</button>}>x</WorkspacePage>);
    const h1 = screen.getByRole('heading', { level: 1, name: long });
    expect(h1.getAttribute('title')).toBe(long);
    expect(h1.className).toMatch(/ax-truncate/);
  });
  it('a compact header shows no description', () => {
    render(<WorkspacePage title="Q" density="compact" description="hidden">x</WorkspacePage>);
    expect(screen.queryByText('hidden')).toBeNull();
  });
  ```
  In `props.test-d.ts`: `// @ts-expect-error` on `<ListPage title="x" density="compact">`, and on `aside={{ content: 'x' }}` (no label).
- [ ] **Step 2:** Run `pnpm --filter @project-ax/ui test -- page`. Expected: FAIL.
- [ ] **Step 3: Implement.** `description` with `density="compact"` is not a type error (one prop list), but it is not rendered; the doc comment says so.
- [ ] **Step 4:** Add the stories:
  - `WorkspacePage` › "Agent view": compact header with a long title, three toggle `IconButton`s in `actions`, a `top` `Notice`, a `fill` `Thread`, and a default `aside`;
  - `WorkspacePage` › "Wide aside".
- [ ] **Step 5:** Run the ui test, typecheck and build, then the Docker `stories:update`.
  - Expected: PASS, and axe is clean (a landmark with a name).
  - Existing `WorkspacePage` baselines change only if the row wrapper moves pixels, which it should not.
- [ ] **Step 6: Commit** `(ds) WorkspacePage aside and a compact header`.

---

### Task 4: The agent view onto `WorkspacePage`

**Files:**
- Modify: `packages/channel-web/src/components/workspace/AgentView.tsx` (the load error ~:1682-1710; the frame ~:2059-2279), `AgentRail.tsx`, `ArtifactViewer.tsx` (:166)
- Test: `__tests__/AgentViewHeadings.test.tsx`, `AgentView.test.tsx`, `AgentViewTabs.test.tsx`, `AgentRail.test.tsx`, and every other `AgentView*.test.tsx` (run; fix only what names the old header)

**Interfaces:**
- Consumes `WorkspacePage` (Task 3):
  - `title={agent.name}`, `density="compact"`, `actions={panelToggles}`, `body="fill"`;
  - `top`: `<SkippedConnectorsNotice …/>`, then the `turnError` `Notice`, then the `switchError` `Notice`, each without its `px-6 pt-4` wrapper div (the band pads them);
  - children: the visually hidden `<Heading visuallyHidden>Conversation</Heading>` and `<AgentConversation …/>`, unchanged;
  - `aside`: when `!compactRail && shownPanel !== null`, `{ label: RAIL_PANELS[shownPanel].label, size: wide ? 'wide' : 'default', content: <AgentRailContent panel={shownPanel} meta={panelMeta} bare={wide}>{panelBody}</AgentRailContent> }`. Otherwise it is `undefined`.

**Rules:**
- The raw `header` (with its `NavTrigger`, `Avatar` and `h1`) goes. `PageHeader` places `NavTrigger`. The `Avatar` is dropped (look only; the name stays the h1).
- The `div hidden={settingsPage !== null}` wrapper stays and wraps the `WorkspacePage`, together with `LearnedAnnouncer` and the below-`lg` `Sheet`, which follow it as siblings. That wrapper is what keeps the composer mounted under settings.
- `AgentRail` (the desktop `aside` component) is deleted. `AgentRailContent` and `useGrantRevoke` stay.
  - `AgentRailContent`'s raw `h2` becomes `<Heading>` (level 2 from context) with `meta` as `Text role="meta" inline`, in an `Inline`.
  - Its own scrolling body stays: a `Section` can't bound a scroller.
- `ArtifactViewer`'s raw `h3` becomes `<Heading>`. In a bare panel it is now h2 under the h1, not h3 (fixes a skipped level).
- The `turnError` sentence `span` (`whitespace-pre-line text-muted-foreground`) becomes `<Text role="meta" wrap="lines">` (Task 1).
- **Load error:**
  ```tsx
  <WorkspacePage title={LOAD_COPY[loadError]}>
    <Inline><Button intent="primary" onClick={…}>{loadError === 'failed' ? 'Try again' : 'Back to agents'}</Button></Inline>
  </WorkspacePage>
  ```
  The `Notice`, its tone and the `max-w-[520px]` wrapper go. The sentence is still the h1.
- The loading pane (`role="region" aria-label="Loading agent"`, no heading) is unchanged. It is not a page.

- [ ] **Step 1: Rewrite the tests first.**
  - `AgentViewHeadings.test.tsx`:
    - :158-176 (`['h1: Quill', 'h2: Conversation']`, then the panel `h2`): keep unchanged; it must pass.
    - :222-236 (no-load h1): keep; it must pass. Add that the exit is `getByRole('button', { name: 'Back to agents' })` for `gone`, and 'Try again' for `failed`.
    - :243-256 (the sheet name below `md`): keep.
  - `AgentView.test.tsx` / `AgentViewTabs.test.tsx`: wherever a test finds the header by `banner` role or `header` tag, find the `h1` by name instead. Add:
    - Review Focus 5: a 90-character agent name's h1 has `title` equal to the name, and the panel toggles are still in the document.
    - Review Focus 3: with the panel open on desktop, `getByRole('complementary', { name: 'Files' })` exists. Opening and closing it leaves the composer textbox the same element with its draft.
    - Below `lg` (mock `useIsCompact('lg')` true), there is no `complementary` landmark, and the sheet's dialog holds the panel.
  - `AgentRail.test.tsx`: tests of the deleted `AgentRail` move to `AgentRailContent` or the view. The `aside` name checks move to the view test above.
- [ ] **Step 2:** Run `pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/AgentView`. Expected: FAIL on the new tests.
- [ ] **Step 3: Implement** the rules above.
- [ ] **Step 4:** Run every `AgentView*.test.tsx`, `AgentRail.test.tsx`, `ArtifactViewer*.test.tsx`, `SkippedConnectorsNotice.test.tsx`, `WorkspaceShell*.test.tsx`, `responsive-shell.test.tsx` and `ChatWidth.test.tsx`, then `tsc -b`. Expected: PASS.
- [ ] **Step 5:** Run `pnpm lint:ui:prune && pnpm lint`. Expected: clean. Stage `eslint-suppressions.json`.
- [ ] **Step 6: Commit** `(ds) the agent view is a WorkspacePage: compact header, the panel in its aside`.

---

### Task 5: Agent settings onto `SettingsPage`

**Files:**
- Modify: `packages/channel-web/src/components/workspace/AgentSettings.tsx`, `AgentView.tsx` (the `<AgentSettings …>` call: pass `stacked`)
- Test: `__tests__/AgentSettings.test.tsx`, `AgentViewHeadings.test.tsx` (:179-193), `AgentViewTabs.test.tsx` and `WorkspaceShellRouting.test.tsx` wherever they name "Back to chat" or the breadcrumb; `settings/__tests__/SkillsAppStore.test.tsx` (the h3 pin)

**Interfaces:**
- `AgentSettingsProps.compact` becomes `stacked: boolean`: true below `lg`. `AgentView` passes `compact || tablet`, which is its `compactRail`.
- One tree, in every mode:
  ```tsx
  <SettingsPage
    title={`${agent.name} settings`}
    description={subtitle}
    back={stacked && drilled ? { label: 'Settings', onBack: () => setDrilled(false) } : { label: agent.name, onBack }}
    nav={stacked ? undefined : <NavSection label="Settings sections" hideLabel>…NavItems…</NavSection>}
  >
    {stacked && !drilled
      ? <Card flush><List label="Settings sections">…ListRows…</List></Card>
      : <Section title={copy.label} description={copy.description(agent.name) ?? undefined}><SectionBody {...props} /></Section>}
  </SettingsPage>
  ```
- The breadcrumb, `ArrowLeft`, the shadcn `Button` import, all three raw `h1`s, the raw `section`/`h2`, and every `max-w-`, `text-[…]` and `font-brand` class go.

**Rules:**
- The phone h1 is "{agent} settings" in both phone states. The section's name moves to its `Section` h2 (see Decisions).
- `SettingsPage`'s `nav` appears at `lg` and up, which ends the 768–1023px stacked layout. Tablets get the list-then-section flow.

- [ ] **Step 1: Rewrite the tests first** in `AgentSettings.test.tsx`:
  - :94 `['h1: Quill settings', 'h2: Model']`: keep.
  - :142-146 (breadcrumb names the section) becomes: the current `NavItem` (`aria-current`) is "Model", and `queryByRole('navigation', { name: 'breadcrumb' })` is null.
  - :148-151 ("Back to chat") becomes `getByRole('button', { name: 'Back to Quill' })` → `onBack`.
  - :223-262 (the phone flow, `compact` → `stacked`):
    - the list state's outline is `['h1: Quill settings']`;
    - the drilled state's outline is `['h1: Quill settings', 'h2: Model']`, not `['h1: Model']`;
    - `getByRole('button', { name: 'Back to Settings' })` returns to the list.
  - Add (Review Focus 4): `stacked` with `startOnList={false}` opens drilled into the section; with `startOnList` it opens the list.
  - Add (Review Focus 2): render `stacked={false}` with an `instructions` prop holding a textarea; type into it; rerender with `stacked={true}`. The textarea is the same element and keeps its value.
  - Add (the must-fix): with `section="skills"` (not stacked), `getByRole('heading', { name: 'Authored by your agents' }).tagName === 'H3'` once authored rows load. Reuse `SkillsAppStore.test.tsx`'s fixture.
  - `AgentViewHeadings.test.tsx` :183: the page's container is found from the h1 (`closest('.ax-overflow-y-auto')`), not `div.overflow-y-auto`.
  - Add (Review Focus 1), in `AgentViewTabs.test.tsx` or `AgentView.test.tsx`:
    - type a draft in the composer, open settings, then press `Back to Quill`;
    - the composer textbox is the same element and keeps the draft, and the conversation region's thread is unchanged.
- [ ] **Step 2:** Run the files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `AgentSettings`, every `AgentView*`, `SkillsAppStore`, `RoutinesTab`, `AgentSharing`, `AgentApps`, `ConnectorsTab`, `WorkspaceShellRouting` and `settings-return-focus` tests, then `tsc -b`. Expected: PASS.
- [ ] **Step 5:** `pnpm lint:ui:prune && pnpm lint`; stage `eslint-suppressions.json`.
- [ ] **Step 6: Commit** `(ds) Agent settings is a SettingsPage: the section menu beside it from lg, one h1 everywhere`.

---

### Task 6: Section titles inside Agent settings

**Files:**
- Modify: `packages/channel-web/src/components/workspace/ConnectorsTab.tsx` (:160-165, :199), `ConnectorDetails.tsx` (:176-189, :206-210, :488-493), `AgentApps.tsx` (:142, :166-170, :209-213), `AgentAdvancedLimits.tsx` (:194), `AgentSharing.tsx` (:107-111)
- Test: `ConnectorsTab.test.tsx`, `ConnectorDetails.test.tsx`, `AgentConnectors*.test.tsx`, `AgentApps.test.tsx`, `AgentSharing*.test.tsx`, `AgentAdvancedLimits*.test.tsx`, `AgentViewHeadings.test.tsx` (:179-193)

**Rules:** each title gets a `Section` or a `Heading`, as listed. Levels follow from Task 5: the section's `Section` is h2, these are h3, and anything inside them is h4.
- **ConnectorsTab, "What {name} can do":** a `Section` with the "Built-in abilities…" line as its `description`, holding the `Fieldset` (legend stays hidden) and `OtherAbilities`. The collapsible "Granted by you" `h3` becomes a package `Heading` around the same `CollapsibleTrigger`, if `Heading`'s `children: ReactNode` accepts it; otherwise it stays (S7b's `Disclosure`). Either way, say so in the commit body.
- **ConnectorDetails** (option A: stays in place):
  - the row name `h3` becomes `<Section title={row.name} action={menu}>`;
  - the "‹ Connectors" back above it becomes a package `Button intent="quiet" size="sm" icon={ChevronLeft}`;
  - "Access you approved" (`h4`) becomes a `Heading`, and its `section` keeps `tabIndex={-1}` and `data-return-focus="grant-lines"`, which focus-after-removal needs;
  - "What {agent} may do" (`h4`, with its tool count) becomes a `Heading` followed by the count as `Text role="meta"`.
- **AgentApps:** both `h3`s become `Section`s.
  - "Apps that use this agent" passes `titleRef`. The removal fallback at :142 changes from `'#apps-linked'` to a `FocusTarget` function returning that ref's element (`focus-when-ready.ts` already accepts functions).
  - The `aria-labelledby` `section` wrappers go.
- **AgentAdvancedLimits, "Workspace size":** a `Section`.
- **AgentSharing, `SHARING_COPY.heading(...)` (`body-strong`):** a `Section` with the audience summary as `description` and the existing control on its right as `action`.

- [ ] **Step 1:** Update the tests that query these titles to use `getByRole('heading', { name })` and the levels above. In `AgentViewHeadings.test.tsx` :189-193, the abilities label list keeps its names and is read at h3. Add: in AgentApps, removing the last linked app moves focus to the "Apps that use this agent" heading.
- [ ] **Step 2:** Run them. Expected: FAIL where the level or role changed.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the files above, `AgentSettings.test.tsx` and `settings-return-focus.test.tsx`, then `tsc -b`. Expected: PASS. `headingOutlineProblems()` is `[]` on every settings section.
- [ ] **Step 5:** `pnpm lint:ui:prune && pnpm lint`; stage `eslint-suppressions.json`.
- [ ] **Step 6: Commit** `(ds) Agent settings: connector, apps, limits and sharing titles are Sections`.

---

### Task 7: The deferred `body-strong` titles and the channel-web follow-ups

**Files:**
- Modify: `packages/channel-web/src/components/routines/AgentSelfImprovementSection.tsx` (:202-206, :271-275), `admin/UsageOverrideEditor.tsx` (:45)
- Modify: `packages/channel-web/src/components/workspace/TaskCheckinPage.tsx` (:243-267), `TaskPage.tsx` (`AboutList` :1684; the empty first `Stack` while loading)
- Test: `routines/__tests__/AgentSelfImprovementSection*.test.tsx`, `admin/__tests__/UsageTab*.test.tsx`, `workspace/__tests__/TaskCheckinPage.test.tsx`, `TaskPage.test.tsx`

**Rules:**
- **AgentSelfImprovementSection:** "Skill self-improvement" and "Default routines" become `Section`s, with their meta lines as `description`.
- **UsageOverrideEditor:** "Limits for {person}" becomes a `Section` around the `Form`'s fields.
- **These two stay `body-strong`** (Decisions 9):
  - `RoutineConsentSection`'s line is a state sentence ("Always allow for this agent"), not a title;
  - `WebhookAddressFields`' "Webhook URL" stands in for a missing field's label inside a form.
- **TaskCheckinPage summary lines** (:243-267): the raw `p`s with `text-[…]`, `whitespace-pre-wrap` and `break-words` become `Text` with `wrap="lines"` (agent-written) or `wrap="words"`, and `Inline` for the icon rows.
- **TaskPage:**
  - `AboutList` builds its links with `linkOf` (`lib/route-link.ts`);
  - the first `Stack` renders nothing until the detail has resolved, so there is no empty gap while loading (S5b-2a follow-up). The always-mounted `role="status"` line keeps its element (S5b-2a Review Focus).
- **MissLine pin:** add a `TaskPage.test.tsx` test that MissLine's hidden "Needs you" heading is h3 under the h2 "Latest update".

- [ ] **Step 1: Write and adjust the tests:**
  - the two Sections' headings by name and level;
  - "Limits for {person}" as a heading inside the Usage row;
  - the MissLine pin;
  - TaskCheckinPage's summary text is unchanged (`getByText`).
- [ ] **Step 2:** Run them. Expected: FAIL on the new headings and the pin.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the files above, `RoutinesTab.test.tsx`, `UsageTab*.test.tsx` and `AgentSettings.test.tsx`, then `tsc -b`. Expected: PASS.
- [ ] **Step 5:** `pnpm lint:ui:prune && pnpm lint`; stage `eslint-suppressions.json`.
- [ ] **Step 6: Commit** `(ds) self-improvement and usage titles are Sections; check-in text on Text; Task follow-ups`.

---

### Task 8: The files trail; delete `breadcrumb.tsx`; ban `header`

**Files:**
- Modify: `packages/channel-web/src/components/workspace/AgentFiles.tsx` (:46-50, :277-304)
- Delete: `packages/channel-web/src/components/ui/breadcrumb.tsx`
- Modify: `eslint.config.mjs` (:365 `no-raw-elements` += `'header'`; :368 `no-internal-imports` `uiModules` += `'breadcrumb'`; the comment above them)
- Modify: `scripts/__tests__/ui-lint-wiring.test.js` (pin both)
- Modify: `packages/channel-web/src/__tests__/page-convention.test.ts` (`MUST_SWEEP` += `AgentView`, `AgentSettings`)
- Test: `AgentFiles.test.tsx`, `AgentFilesCompact.test.tsx`

**Rules:**
- **The folder trail** becomes an `Inline gap="xs" wrap`:
  - each ancestor is a package `Button intent="quiet" size="sm"` named by its folder;
  - separators are `Text role="meta"` "/" marked `aria-hidden`;
  - the current folder is `Text role="meta" truncate`.

  It opens the same folders, and keeps its rule of hiding when the root read is missing (:271-276). The `breadcrumb` navigation landmark goes (see Decisions).
- **Raw `header`** is banned in channel-web. `SharedArtifactPage`'s `header` is S5b-3's: if it is still on main, `lint:ui:suppress` freezes it, and the ratchet allows that because the rule is new. Check with `node scripts/ui-suppressions-ratchet.mjs origin/main`. If S5b-3 has merged, nothing is frozen.

- [ ] **Step 1:** Update `AgentFiles*.test.tsx`: queries for `navigation 'breadcrumb'` become `getByRole('button', { name: <folder> })` for ancestors, plus `getByText(<current>)`. Every navigation assertion keeps its target folder.
- [ ] **Step 2:** Pin the lint wiring in `ui-lint-wiring.test.js` the way `pre` is pinned: a `<header>` in a channel-web file is a `no-raw-elements` error, and importing `@/components/ui/breadcrumb` is a `no-internal-imports` error.
- [ ] **Step 3:** Run them. Expected: FAIL.
- [ ] **Step 4: Implement.**
  1. Change the trail.
  2. Run `grep -rn "ui/breadcrumb" packages/channel-web/src`. Expected: nothing.
  3. Delete the module and widen the two lint lists.
  4. Add `AgentView` and `AgentSettings` to `MUST_SWEEP`.
  5. Run `pnpm lint:ui:suppress` only if the ratchet shows the new `header` rule needs a freeze, then `pnpm lint:ui:prune`.
- [ ] **Step 5:** Run the AgentFiles tests, `page-convention.test.ts`, `pnpm test:eslint-rules`, `pnpm test:scripts`, `tsc -b`, `pnpm lint` and the ratchet. Expected: PASS. Every rule's total is at or below main's, except a frozen `header` entry for `SharedArtifactPage` while S5b-3 is unmerged.
- [ ] **Step 6: Commit** `(ds) the files trail on package parts; delete breadcrumb; lint bans header`.

---

### Task 9: Docs, gate, walk

**Files:**
- Modify: `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md` (S5b row: S5b-2a merged #1311; S5b-2b built; follow-ups updated)
- Modify: `DESIGN.md` (Pages: `SettingsPage nav`, `WorkspacePage aside` and `density`; `Section titleRef`; `Text wrap`)

- [ ] **Step 1:** Update the roadmap row and `DESIGN.md`. Remove the S5b-2a follow-ups this PR closed, and list what is left. Expected to stay:
  - the Today/Tasks title x-shift (Decisions 7);
  - `SharedArtifactPage`'s `header` if S5b-3 is unmerged;
  - the S6b items.
- [ ] **Step 2: Full gate.** Expected: all green, with every suppression total ≤ main's apart from Task 8's noted freeze.
  - `pnpm build`
  - `pnpm -r --no-bail --workspace-concurrency=2 run test` with `DOCKER_HOST` set. Re-run alone any package that times out on a container start slot.
  - `pnpm test:eslint-rules`
  - `pnpm test:scripts`
  - `pnpm lint`
  - `pnpm lint:ui:prune`
  - `node scripts/ui-suppressions-ratchet.mjs origin/main`
  - `scripts/memory-append-check.sh origin/main`
  - the Docker story run
- [ ] **Step 3: Before/after walk** on kind: main vs branch, light/dark × 1440/390, plus 900 for the tablet range. Artifacts go only under `~/ax-ui-eval/s5b-2b/`. Judge function, not look. Use read-only browsers and fake any write; the only cluster write allowed is one throwaway session row, deleted at teardown. Cover:
  - **Agent view:**
    - send and stream a reply, then Stop;
    - an approval card;
    - a failed turn with Resend;
    - every panel toggle: desktop column, tablet/phone sheet, and the artifact viewer wide;
    - a long agent name at 390;
    - the load error for a missing agent id.
  - **Agent settings:**
    - every section at 1440 (nav), 900 (list flow) and 390;
    - deep links to a section, and back to the agent's chat with a draft kept;
    - Connectors › details › back;
    - "Authored by your agents" at h3;
    - Apps' removal focus fallback (fake the write).
  - **Every page:** one `h1`, identical outlines below it apart from the listed level changes, and no new axe or console errors.
- [ ] **Step 4: Commit** `(ds) S5b-2b docs: roadmap, DESIGN.md`.

---

## Decisions (my calls; written to the shard in Task 0)

1. **Agent settings renders one `SettingsPage` tree in every mode. The h1 is "{agent} settings" on the phone too, and the section name is its `Section` h2.**
   - Why:
     - one tree means an unsaved Instructions edit survives a resize across `md`/`lg` (today's three branches remount it);
     - the section's `Section` is what brings "Authored by your agents" back to h3.
   - Cost if wrong: a phone screen reader hears "Quill settings" before "Model". Both are still headings.
2. **The section menu shows beside the section from `lg`. Below `lg`, tablets get the phone's list-then-section flow.**
   - Why: this ends the 768–1023px stacked layout (spec §5.3) without media queries in the package. `AgentView` already knows `lg` (`compactRail`).
   - Cost if wrong: a tablet taps once more to switch sections.
3. **`back` from Agent settings reads "‹ {agent name}" and is named "Back to {agent name}"** (spec §5.3). It replaces both "Back to chat" and the phone's "Chat". The breadcrumb goes.
4. **`density` is a `WorkspacePage` prop, not a `PageHeader` prop.**
   - Why: only the agent view needs the one-line bar, and putting it on `PageHeaderProps` would offer it to every page type.
5. **The agent view's `Avatar` leaves the header.** It is look only: the name stays the h1, and `PageHeader` has no leading slot.
   - Cost if wrong: one `leading` prop later.
6. **The rail's panel titles become package `Heading`s, not `Section`s** (amends spec §5.2). The panel body is a bounded scroller, which a `Section`'s flow layout can't hold.
   - Below `lg` the panel stays a channel-web `Sheet`. The package has no sheet.
   - `aside` is left out there, so the landmark exists only where the column does.
7. **The Today-vs-Tasks title x-shift stays.** `WorkspacePage` pads inside its column so its header lines up with `Thread`, while `PageFrame` pads outside it.
   - Aligning them would either narrow every list page or misalign the thread. Look only.
   - The compact gutter mismatch *is* fixed (Task 1).
8. **`Thread`'s region joins the Tab order.**
   - Why: axe `scrollable-region-focusable`; a keyboard user can then scroll a transcript with no links.
   - Cost: one more Tab stop in the agent view and check-ins.
9. **`RoutineConsentSection`'s and `WebhookAddressFields`' `body-strong` lines stay.**
   - Why: one is a state sentence and the other a stand-in field label, not block titles. A heading there would add noise to the outline.
   - `AgentSelfImprovementSection` and `UsageOverrideEditor` do become `Section`s.
10. **The files trail loses its `breadcrumb` landmark.**
    - It is a folder path inside a side panel, rebuilt from `Inline`, `Button` and `Text`.
    - Every ancestor folder is still one click away, and the current folder is still shown.
11. **`Section collapsible` is dropped.** Its one candidate (ConnectorsTab's grant list) waits for S7b's `Disclosure`.
12. **`Section` gains `titleRef`** for AgentApps' removal fallback, which targets the section title today. It mirrors `PageHeader`'s `titleRef`.
13. **The `header` ban may freeze `SharedArtifactPage`'s `header` until S5b-3 merges.** The ratchet allows a new rule's frozen entries. S5b-3 removes the element, and its prune clears the entry.
