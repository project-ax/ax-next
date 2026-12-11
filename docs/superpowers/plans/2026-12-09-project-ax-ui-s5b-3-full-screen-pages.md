# S5b-3 — Full-screen pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Each task heading carries its tier; the table under *Tiers* maps it to a model and effort.

**Goal:** Ship `FocusPage` and `BasePage` in `@project-ax/ui`, and move every full-screen surface onto them:
- Login (it gains an `h1`), the setup wizard and its steps, onboarding (new agent, first-run create), the boot screens and the workspace's load error and loading screen go onto `FocusPage`. So does Apps approve.
- The shared artifact page goes onto `BasePage`.
- Then, **only if no raw `h1` (or `header`) is left anywhere in channel-web**, ban the tag in lint.

**USER DIRECTIVE (binding on every task, review and before/after comparison), verbatim from the S5b-1 plan:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

**Restated by Vinay for this PR (2026-12-09):** functionality must stay the same; the look may change. Maximise reuse of package components and delete the channel-web code that re-implements them.

**Decided by Vinay (2026-12-09), baked in:**
1. **S5b-3 is built in parallel with S5b-2, not stacked.** It is cut from main `8ea0592ed` while S5b-2a is in flight. When S5b-2a merges, S5b-3 rebases onto main and regenerates suppressions (Task 8). Until then this branch:
   - edits as little as possible in files S5b-2a changes;
   - depends on nothing only S5b-2a adds (`PageHeader` `status`, link `back`, `backRef`, `DetailPage`, `WorkspacePage`).
2. **The `h1` ban goes to whichever of S5b-2b and S5b-3 merges last.** Task 9 is separate and conditional. If any raw `h1` is left in channel-web, it skips the ban, and the roadmap records that S5b-2b inherits it. "Don't freeze S5b-2's h1s as suppressions to force it in."

## Open questions for Vinay

The build goes ahead on the defaults. Each one is a small, local change if you pick the other option.

| # | Question | Default (what the plan builds) | Why |
|---|---|---|---|
| a | Do full-screen focus pages (Login, setup, onboarding, boot, load error, approve) sit in a **card**, or straight on the page? | **No card.** Brand, step, title and description are centred in a 480px column on `surface`, like Claude.ai's sign-in. | A card frame would forbid every card inside it (rule 10): Apps approve's consent card would have to go anyway. Cardless reads calmer. The card is the only thing that changes if you want it back. |
| b | Apps approve and the shared page need a page title (`h1`) **before their data arrives** (loading, done, not found, failed). What should it say? | **"Approve an app"** for Apps approve. **"Shared with you"** for the shared page. Once loaded, the titles are what they are today: the consent sentence, and the artifact's name. | Every page has one `h1` (rule 1). Today these states have none. The bodies (skeleton, outcome, error with "Try again") don't change. |
| c | The workspace's own "Loading your workspace…" screen becomes the boot screen: the brand mark plus that line as the title. It also flashes briefly whenever Settings or New agent closes, because the board is re-read. Should it also show the 10-second "This is taking longer than usual — try reloading." hint, as the other boot screens do? | **Boot screen, no hint** (`slowHintAfterMs={null}`). The hint would be new behaviour, and the workspace read already has its own error page with "Try again". | Adding the hint is a one-prop change. Dropping the brand from this one screen is a two-line change (`FocusPage` without `brand`). |
| d | Login's new `h1`: promote today's line "Sign in to start chatting", or new copy? | **Promote "Sign in to start chatting"**, with no copy change. | No new words on the first screen anyone sees unless you want them. |
| e | The spec gives the `header` ban to S5b-2b. The shared page's raw `header` is S5b-3's, and AgentView's is S5b-2b's. Should `header` follow your `h1` rule (whichever of S5b-2b and S5b-3 merges last bans it, and nothing is frozen)? | **Yes, the same rule.** Task 9 checks each tag on its own. | Otherwise whichever merges first could only ban by freezing the other's sites. |

**Architecture:**
- **Package.** Both are shell-less page types: they are the whole screen, with their own `main` landmark. Both use a new internal `FullScreenFrame`:
  - It runs the existing page guard (`usePageGuard`, no page inside a page) and provides `PageContext`.
  - It adds a guard of its own: no full-screen page inside an `AppShell`, which has its own `main`.
  - The document scrolls, as it does on these screens today. There is no inner scroller and no sticky header.
- **`FocusPage`** renders its own title block, not the internal `PageHeader`:
  - the order is `brand` slot, "Step n of N", then the `h1` (the package `Heading` at level 1) and `description`;
  - the block is centred and wraps anywhere, so long untrusted names can't push the sentence off the screen;
  - the body follows at heading level 2.
  - Why its own title block: its shape is different (centred, no back, actions or nav trigger), its `title` takes inline markup (the consent sentence's `<strong><bdi>`), and `PageHeader.tsx` is S5b-2a's biggest hotspot.
- **`BasePage`** is the internal `PageHeader` (unchanged, `sticky={false}`) in the `wide` column, plus a body that fills the rest of the screen. The shared artifact's preview frame grows into that space, as it does today.
- **channel-web.**
  - `SetupShell` becomes a three-line adapter: `BrandMark` plus the step count from `SETUP_TOTAL_STEPS`. The step files and `NewAgentCard` don't change.
  - `LoginPage`, `BootScreen`, `AppsApprovePage` and `SharedArtifactPage` render a page type.
  - The workspace load error moves into a new `WorkspaceLoadError`, so `WorkspaceShell` never becomes a page file (the S5b-2a decision). `WorkspaceShell`'s loading branch renders `BootScreen`.
  - No state machine, handler, guard or fetch changes anywhere.

**Tech Stack:** React 19, TypeScript (`exactOptionalPropertyTypes` on), Tailwind 3.4.19 via the restricted `ax-` preset, lucide-react, Vitest + jsdom + Testing Library, Storybook 10 with Playwright + axe in the digest-pinned Docker image. **No new dependencies.**

**Spec:** `docs/superpowers/specs/2026-12-07-project-ax-ui-s5b-pages-design.md` (§5.3 table rows `FocusPage` and `BasePage`, §5.5, §6 item 3), under `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` §5.4 and §6.3 rules 1, 2, 3, 7 and 10. Roadmap card **S5b Headers + archetypes** (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:47`). This is PR 3 of the S5b series; S5b-2 ships as 2a and 2b.

## Merge order and the S5b-2a rebase

S5b-3 merges **after** S5b-2a; Vinay's call that S5b-3 is the one that rebases implies it.
- Tasks 0–7 run on current main.
- Task 8 rebases once S5b-2a is on `origin/main`. If it is not there yet when Task 7 is done, **stop and tell the lead**: "S5b-3 Tasks 0–7 done; waiting for S5b-2a to merge before the rebase."
- Tasks 9–11 run on the rebased branch.

**Rebase hotspots.** These are the files both branches touch. Every pre-rebase edit below is placed at least one unchanged line away from S5b-2a's hunks, so most merge cleanly.

| File | S5b-2a changes | S5b-3 changes (before the rebase) | At rebase |
|---|---|---|---|
| `packages/ui/src/internal/PageHeader.tsx`, `internal/page.tsx` | Rewrites (status, link back, `backRef`, `WorkspaceFrame`) | **Nothing.** `BasePage` calls `PageHeader` with only `title`, `description`, `primaryAction` and `sticky={false}`, which keep their signature in both versions. `FocusPage` imports only `usePageGuard` and `PageContext`, which both versions export. | No conflict. Run `pnpm build`: a clean rebase can still break the build (the S6a precedent). Don't refactor onto 2a's `PageScope`/`PageBody`. |
| `packages/ui/src/index.ts` | Inserts `DetailPage`, `WorkspacePage` after the `SettingsPage` line | Inserts `FocusPage`, `BasePage` after the `export type { PageBack, PageHeaderProps }` line | Clean (one line apart); if not, keep all four. |
| `packages/ui/src/__tests__/page.test.tsx` | +222 lines | **Not touched.** New tests go in a new `full-screen-pages.test.tsx`. | — |
| `packages/ui/src/__tests__/ssr.test.tsx` | Line 4 (the import) and inside the first `it` | A **separate** import line after `import type { SpaceToken } …`; a new `it` at the end of the `describe` | Clean; if the import lines conflict, keep both lines. |
| `packages/ui/src/__tests__/props.test-d.ts` | Line 4 (the import), around line 285–327 | A **separate** import line after line 5 (the blank after the imports); a new `describe` at the end of the file | Same. |
| `packages/ui/stories-test/stories.spec.ts` | Inserts after the `forced colors` describe (~line 540) | Inserts **before** `test.describe('forced colors'` (line 506) | Clean. |
| `packages/channel-web/src/__tests__/page-convention.test.ts` | `MUST_SWEEP`'s last line (`'StorageTab', …`) | A **new first line** right after `const MUST_SWEEP = [` | Clean. |
| `packages/channel-web/src/components/workspace/WorkspaceShell.tsx` | Line 26 (import), the `WorkspaceHeader` import (~70), ~80, the AppShell body (~948–1081) | Deletes line 27 (shadcn `Button` import). Adds two imports **after** `import type { AdminTabId } from '../admin/AdminSidebar';`. Replaces only the three branches at lines 839–885. | Lines 26–27 conflict (adjacent): keep 2a's line 26, drop line 27. Everything else is clean. |
| `packages/channel-web/src/components/workspace/__tests__/WorkspaceShell.test.tsx` | Hunks at ~304, 549, 948, 1037 | Only the load-error test at ~448–457 | Clean. |
| `eslint-suppressions.json` | Many entries | Prune per task | Each time it conflicts: `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && git add eslint-suppressions.json`, then continue. After the rebase, run `pnpm lint:ui:prune` **once**. **Never `pnpm lint:ui:suppress`.** |
| `packages/ui/ui.css` (generated) | Unchanged today | Regenerated by `pnpm --filter @project-ax/ui gen` | If it conflicts: take either side, run `gen`, then `git add`. |
| Roadmap, `DESIGN.md`, the S5b spec | Rewrites the S5b row, the Pages paragraph and §6 item 2 | **Nothing before the rebase.** Task 10 edits them on the rebased branch. | — |

## Global Constraints

- **Function stays; look may change.** Every control, outcome, live announcement (`role="status"` vs `alert`), focus behaviour and copy string stays, except where an open question above says otherwise. A behaviour change beyond the §6.3 rules goes to Vinay, not into the PR.
- **Where to write.** Write only in `/Users/vpulim/dev/ai/ax-next-ui-s5b-3`. Never write in the main checkout `/Users/vpulim/dev/ai/ax-next` or the S5b-2 worktree `/Users/vpulim/dev/ai/ax-next-ui-s5b-2`.
- **Memory.**
  - New decision rows are appended to `.claude/memory/decisions/2026-12-09-S5B-3.md` only. Never touch a root `.claude/memory/*.md` archive.
  - Cite a path in memory only once it is tracked: the memory guard checks that every cited path exists.
- **Package rules (S5b spec §5.3).**
  - The restricted `ax-` preset; token scales only.
  - No `className`, `style` or `as` passthrough.
  - **No media queries in page types.** Compact comes from `ShellContext`, and full-screen pages have no shell, so they use one gutter, `ax-px-lg`.
  - A page type renders the page's one `h1`; nothing else does.
- **Writes under `packages/ui` and `packages/eslint-plugin-ui`** need the `.ax-ds-task` marker in the worktree root (`scripts/hooks/guard-ds-writes.mjs`). Task 0 creates it.
- **Tests per task.**
  - Run `pnpm --filter @project-ax/ui build` before channel-web tests that depend on package changes.
  - Every channel-web test run is followed by `pnpm --filter @ax/channel-web exec tsc -b`, since channel-web's tsc covers its tests.
  - Package tasks also run `pnpm --filter @project-ax/ui typecheck`.
  - Gate a heading assertion on `findBy…` or `waitFor` when the page loads data.
- **Suppressions.**
  - New code adds none.
  - Every task that removes violations runs `pnpm lint:ui:prune` and stages `eslint-suppressions.json`. Never hand-edit it.
  - `pnpm lint:ui:suppress` is never run in S5b-3.
- **Story runs.** A package task checks its stories in the pinned image with `-g` (the *story run* below), then deletes the PNGs it wrote. Only Task 11 commits baselines, with one `stories:update`.
  ```bash
  cd /Users/vpulim/dev/ai/ax-next-ui-s5b-3/packages/ui && DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock docker run --rm --platform linux/amd64 -e CI=1 -e COREPACK_ENABLE_DOWNLOAD_PROMPT=0 -e npm_config_store_dir=/tmp/pnpm-store -v "$PWD/../..":/w -v /w/node_modules -v /w/packages/ui/node_modules -w /w/packages/ui mcr.microsoft.com/playwright:v1.59.1-noble@sha256:b0ab6f3cb99aa7803adbc14d9027ec1785fc6e433b97e134e0f8fe61683b6b53 sh -c 'corepack enable && pnpm install --frozen-lockfile --filter @project-ax/ui... && pnpm build-storybook && pnpm exec playwright test --update-snapshots -g "<PATTERN>"'
  ```
  After the run:
  1. `git status --porcelain packages/ui/stories-test/__screenshots__` must list only new `??` files for the task's stories.
  2. `git diff --exit-code packages/ui/stories-test/__screenshots__` must pass (no tracked baseline changed).
  3. Delete exactly the listed new PNGs.
- **Shell.** The shell is zsh: never name a variable `path`, and quote globs. An unmatched glob aborts the whole command.
- **kubectl.** Every `kubectl` call takes `--context kind-ax-next-dev`. The default context is GKE production.
- **Out of scope; leave untouched.**
  - S5b-2's surfaces: `TodayView`, `TaskPage`, `TaskCheckinPage`, `AgentView`, `AgentSettings`, `WorkspaceHeader`, and `WorkspaceShell` beyond the lines named above.
  - The `ErrorBoundary` fallback, which is not a page (spec §5.3).
  - The `section`/`article` ban.
  - A package `Brand` and a link-form `Button`; both are follow-ups.

## Review Focus

1. **Apps approve is a consent screen.**
   - Each untrusted name must stay in its own `<bdi>` inside the `h1`, and the app's name inside `<strong>`.
   - The Allow gating must be byte-for-byte unchanged: the choice, in-flight, refreshing, the 500 ms arm delay, framed detection, and the re-read keyed by `state.load`.
   - The diff of `AppsApprovePage.tsx` should touch only frame JSX.
   - Tests: Task 5's existing suite, plus the new structure assertions.
2. **The shared page's preview still fills the window.** `BasePage`'s body must be a flex column that grows, or the frame collapses to its 480px minimum. Test: Task 1's real-layout spec test. Walk: Task 11.
3. **Closing Settings still returns focus to the opener.** `settings-return-focus` waits through `WorkspaceShell`'s loading screen and gives way to anything that takes focus. The new loading screen and error page must take none: no autofocus, and no `tabIndex` on the `h1`. Test: Task 1 ("never moves focus on mount"), Task 4.
4. **A phone-height page taller than the screen.** It starts at the top and scrolls to its last control. Centring uses auto margins, never `justify-center`, which clips the top. Test: Task 1's spec test on `step-phone`.
5. **No S5b-2 `h1` or `header` is frozen to force a ban in.** Task 9 bans only a tag with zero sites. `eslint-suppressions.json` is unchanged by that task.
6. **The rebase.** Suppressions come from main's copy plus prune, never from `lint:ui:suppress`.

## Tiers

| Tier | Model / effort | Tasks |
|---|---|---|
| `mechanical` | sonnet / medium | 0, 2, 3, 7, 10 |
| `integration` | sonnet / high | 1, 4, 8, 9, 11 |
| `sensitive` | opus / max (with `security-checklist`) | 5, 6 |

---

### Task 0: Worktree setup [tier: mechanical]

**Files:**
- Create: `.ax-ds-task` (an empty, gitignored marker)
- Commit: this plan and `.claude/memory/decisions/2026-12-09-S5B-3.md` (the planner wrote both)

- [ ] **Step 1:** `cd /Users/vpulim/dev/ai/ax-next-ui-s5b-3 && touch .ax-ds-task && git check-ignore .ax-ds-task`. Expected: the path is printed, which means it is ignored.
- [ ] **Step 2:** `pnpm install --frozen-lockfile && pnpm build`. This worktree has no `node_modules` yet. The build also produces `presets/memory/dist`, which `pnpm test:scripts` needs.
- [ ] **Step 3: Baseline.** Run `pnpm --filter @project-ax/ui test && pnpm --filter @ax/channel-web test`. Expected: green. Write down any failure that already exists on main, so later tasks don't chase it.
- [ ] **Step 4: Commit** `git add docs/superpowers/plans/2026-12-09-project-ax-ui-s5b-3-full-screen-pages.md .claude/memory/decisions/2026-12-09-S5B-3.md && git commit -m "(ds) S5b-3 plan and decisions"`.

---

### Task 1: `FocusPage` and `BasePage` [tier: integration]

**Files:**
- Create: `packages/ui/src/internal/full-screen.tsx`
- Create: `packages/ui/src/components/FocusPage.tsx`, `packages/ui/src/components/FocusPage.stories.tsx`
- Create: `packages/ui/src/components/BasePage.tsx`, `packages/ui/src/components/BasePage.stories.tsx`
- Create: `packages/ui/src/__tests__/full-screen-pages.test.tsx` (jsdom)
- Modify: `packages/ui/src/index.ts`
  - two lines after `export type { PageBack, PageHeaderProps } from './internal/PageHeader.js';`:
    - `export { FocusPage, type FocusPageProps } from './components/FocusPage.js';`
    - `export { BasePage, type BasePageProps } from './components/BasePage.js';`
- Modify: `packages/ui/src/__tests__/ssr.test.tsx`, `packages/ui/src/__tests__/props.test-d.ts`, `packages/ui/stories-test/stories.spec.ts` (placements per the hotspot table)
- Modify: `packages/ui/ui.css` (regenerate with `pnpm --filter @project-ax/ui gen`; never edit it by hand)

**Interfaces:**
- Consumes: `usePageGuard` and `PageContext` from `internal/page.tsx`, `PageHeader` and `PageHeaderProps` from `internal/PageHeader.tsx`, and `ShellContext` from `internal/shell.ts`. Import these only; don't edit any of them.
- Consumes: `HeadingLevelContext` from `internal/heading-level.ts`, and `Heading` and `Text`.
- Produces (internal, not exported from `index.ts`):
  ```ts
  // internal/full-screen.tsx
  // A full-screen page is the whole screen: no AppShell around it (AppShell has its own <main>), no page around it.
  // Both throw outside production, like usePageGuard; in production they render anyway.
  export function FullScreenFrame(props: { name: 'FocusPage' | 'BasePage'; children: ReactNode }): JSX.Element
  //   - usePageGuard(name)
  //   - if useContext(ShellContext) !== null and NODE_ENV !== 'production':
  //       throw new Error(`${name}: renders outside AppShell — a full-screen page is the whole screen, with its own main landmark.`)
  //   - <main className={FRAME}><PageContext.Provider value={true}>{children}</PageContext.Provider></main>
  //   - FRAME = 'ax-box-border ax-flex ax-min-h-dvh ax-flex-col ax-bg-surface ax-px-lg'
  //     (the document scrolls, as on these screens today; no media queries)
  ```
- Produces:
  ```ts
  export interface FocusPageProps {
    /** The page's one h1. Text, or inline markup: a sentence naming untrusted things puts each name in its own <bdi>. */
    title: string | ReactElement;
    /** Under the title, in meta text. */
    description?: ReactNode | undefined;
    /** Above everything, centred. A slot: operator branding lives in the app (spec §5.3). */
    brand?: ReactNode | undefined;
    /** A numbered flow: "Step {current} of {total}", above the title and outside the h1. */
    step?: { current: number; total: number } | undefined;
    children?: ReactNode;
  }
  export function FocusPage(props: FocusPageProps): JSX.Element

  export interface BasePageProps extends Pick<PageHeaderProps, 'title' | 'description' | 'primaryAction'> {
    children: ReactNode;
  }
  export function BasePage(props: BasePageProps): JSX.Element
  ```
- **`FocusPage` frame**, inside `FullScreenFrame name="FocusPage"`:
  1. A column, `ax-mx-auto ax-my-auto ax-flex ax-w-full ax-max-w-form ax-flex-col ax-gap-xl ax-py-section`. The auto margins centre it vertically while it fits; on a taller page they collapse to 0, so the top is never clipped.
  2. The title block, `ax-flex ax-flex-col ax-items-center ax-gap-sm ax-text-center ax-break-anywhere`, holding in order:
     - `brand`;
     - `step` as `<Text role="caption">Step {current} of {total}</Text>`;
     - `<HeadingLevelContext.Provider value={1}><Heading>{title}</Heading></HeadingLevelContext.Provider>` (an `h1` in the `title` role, with no `tabIndex` and no focus on mount);
     - `description` as `<Text role="meta">`.
  3. The body, only when `children` is given: `<HeadingLevelContext.Provider value={2}>` around `<div className="ax-flex ax-flex-col ax-gap-lg">`.

  The tokens are suggestions; the look is the builder's call. The structure above is what the tests pin.
- **`BasePage` frame**, inside `FullScreenFrame name="BasePage"`:
  1. A column, `ax-mx-auto ax-flex ax-w-full ax-max-w-wide ax-flex-1 ax-flex-col`.
  2. `<PageHeader title description primaryAction sticky={false} />`. Outside the shell there is no `NavTrigger`; `PageHeader` already omits it.
  3. The body: `<HeadingLevelContext.Provider value={2}>` around `<div className="ax-flex ax-flex-1 ax-flex-col ax-gap-lg ax-pb-section">`.

- [ ] **Step 1: Write the failing tests** in `full-screen-pages.test.tsx` (`// @vitest-environment jsdom`; silence `console.error` in the throw tests):
  ```tsx
  it('FocusPage is the whole screen: one main, one h1, the body at h2', () => {
    render(<FocusPage title="Sign in" brand={<span>Acme</span>} description="d"><Section title="More">x</Section></FocusPage>);
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Sign in']);
    expect(screen.getByRole('heading', { name: 'More' }).tagName).toBe('H2');
  });
  it('says the step above the title and outside the h1', () => {
    render(<FocusPage title="Create your admin account" step={{ current: 2, total: 3 }}>x</FocusPage>);
    expect(screen.getByText('Step 2 of 3')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Create your admin account');
  });
  it('shows no step when there is none', () => {
    render(<FocusPage title="You're all set">x</FocusPage>);
    expect(screen.queryByText(/^Step \d+ of \d+$/)).toBeNull();
  });
  it('keeps a rich title: each untrusted name in its own bdi, the app name bold', () => {
    render(<FocusPage title={<><strong><bdi>Deal Board</bdi></strong> wants to use <bdi>Linear</bdi> as you</>}>x</FocusPage>);
    const h1 = screen.getByRole('heading', { level: 1, name: 'Deal Board wants to use Linear as you' });
    expect(h1.querySelectorAll('bdi')).toHaveLength(2);
    expect(within(h1).getByText('Deal Board').closest('strong')).not.toBeNull();
  });
  it('never moves focus on mount', () => {
    render(<FocusPage title="Loading your workspace…" />);
    expect(document.activeElement).toBe(document.body);
  });
  it('throws inside a page, and a page inside it throws', () => {
    expect(() => render(<ListPage title="A"><FocusPage title="B" /></ListPage>)).toThrow('FocusPage: a page cannot render inside another page');
    expect(() => render(<FocusPage title="A"><ListPage title="B">x</ListPage></FocusPage>)).toThrow('ListPage: a page cannot render inside another page');
  });
  it('a full-screen page inside an AppShell throws', () => {
    expect(() => render(<AppShell sidebar={<div />} navLabel="Navigation"><FocusPage title="x" /></AppShell>)).toThrow('FocusPage: renders outside AppShell');
    expect(() => render(<AppShell sidebar={<div />} navLabel="Navigation"><BasePage title="x">b</BasePage></AppShell>)).toThrow('BasePage: renders outside AppShell');
  });
  it('BasePage renders the title, description and primary action, no nav trigger, and the body at h2', () => {
    render(
      <BasePage title="Q3 pipeline" description="Made by Deal Desk" primaryAction={<Button intent="primary">Download</Button>}>
        <Section title="Plan">x</Section>
      </BasePage>,
    );
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Q3 pipeline']);
    expect(screen.getByText('Made by Deal Desk')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Open / })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Plan' }).tagName).toBe('H2');
  });
  ```
- [ ] **Step 2:** `pnpm --filter @project-ax/ui test -- full-screen-pages`. Expected: FAIL (not exported).
- [ ] **Step 3: Implement** `internal/full-screen.tsx`, `FocusPage.tsx` and `BasePage.tsx`; add the two `index.ts` lines. Run `pnpm --filter @project-ax/ui gen` to compile the new classes into `ui.css`; `classes.test.ts` fails until you do.
- [ ] **Step 4: SSR and types.**
  - `ssr.test.tsx`:
    - a separate `import { BasePage, FocusPage } from '../index.js';` after the `SpaceToken` type import;
    - a new last `it('FocusPage and BasePage render no inline style, one main and one h1, on the server', …)`. It renders `FocusPage` (with brand, step, description and a `Section` body), `FocusPage` with a `<strong><bdi>` title and no body, and `BasePage` with all three header props.
    - Per output, assert no `style=`, exactly one `<main` and exactly one `<h1`.
  - `props.test-d.ts`:
    - a separate import line after line 5;
    - a new last `describe('full-screen page props', …)` with `// @ts-expect-error` on these:
      - `FocusPage` without `title`;
      - `title: undefined`;
      - `step: 2`;
      - `back: {…}`;
      - `className`;
      - `BasePage` with `back`;
      - `BasePage` with `actions`;
      - `BasePage` with `scope`;
      - `BasePage` with an element `title`;
    - plus the valid shapes each caller uses.
- [ ] **Step 5: Stories.**
  - `FocusPage.stories.tsx` (`title: 'Components/FocusPage'`, `layout: 'fullscreen'`; the brand slot gets `<Text role="body-strong">Acme</Text>`). Stories:
    - `SignIn`: a primary `Button` and an info `Notice`;
    - `Step`: step 2 of 3, a `Form` with a `TextField` and `FormActions`;
    - `StepPhone` (tag `phone`): the same plus a danger `Notice`, so it is taller than 600px;
    - `LongUnbrokenNamePhone` (tag `phone`): a `<strong><bdi>` title whose app name is 120 characters with no spaces;
    - `Boot`: brand, title and description, no body.
  - `BasePage.stories.tsx` (`title: 'Components/BasePage'`). Stories:
    - `SharedPage`: a description with a `Timestamp`, a primary `Button` with the `Download` icon, and a body of an `EmptyState` plus a caption;
    - `SharedPagePhone` (tag `phone`).
  - No long-unbroken-title `BasePage` story yet: it needs S5b-2a's `PageHeader` (Task 8).
- [ ] **Step 6: Real-layout tests** in `stories.spec.ts`, inserted before `test.describe('forced colors'`, under a `// S5b-3:` comment:
  - `components-focuspage--step-phone` at 390×600:
    - the document is taller than 600;
    - the `h1`'s top is ≥ 0 at scroll 0;
    - after `scrollIntoViewIfNeeded()` on the last button, its bottom is ≤ 600;
    - `document.documentElement.scrollWidth` ≤ 390.
  - `components-focuspage--long-unbroken-name-phone` at 390×600: `scrollWidth` ≤ 390, and the `h1`'s right edge ≤ 390.
  - `components-basepage--shared-page` at 800×1000: the body (the element after `main header`) ends within 33px of the bottom edge. It filled the screen.
- [ ] **Step 7:** `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck && pnpm --filter @project-ax/ui build`. Expected: PASS.
- [ ] **Step 8:** Do the story run with `-g "components-focuspage|components-basepage"`. Expected: axe-clean in both themes and the three layout tests pass. Delete the PNGs.
- [ ] **Step 9: Commit** `(ds) FocusPage and BasePage: the full-screen page types`.

---

### Task 2: Setup wizard and onboarding on `FocusPage` [tier: mechanical]

**Files:**
- Modify: `packages/channel-web/src/components/setup/SetupShell.tsx`, `packages/channel-web/src/components/onboard/FirstRunAutoCreate.tsx`
- Test: `packages/channel-web/src/__tests__/first-run-wizard.test.tsx`; run `components/__tests__/NewAgentCard.test.tsx` and `components/__tests__/FirstRunAutoCreate.test.tsx` unchanged

**Interfaces:**
- `SetupShell` keeps its props and exports (`SETUP_TOTAL_STEPS`, `SETUP_UNEXPECTED`, `step?: number`). Its body becomes:
  ```tsx
  <FocusPage brand={<BrandMark size="xl" />} title={title} description={description}
    step={step === undefined ? undefined : { current: step, total: SETUP_TOTAL_STEPS }}>{children}</FocusPage>
  ```
  `SETUP_TOTAL_STEPS` stays the one source of "of 3". Keep the TASK-340 and TASK-689 comments, moved onto the props. The `Card`, the raw `div` and the raw `h1` go.
- `FirstRunAutoCreate`:
  - The "Bringing your agent online…" `div` becomes `<Stack align="center"><Text role="meta">Bringing your agent online…</Text></Stack>`.
  - The shadcn `Button` "Try again" becomes the package `Button intent="primary" disabled={discarding}`. Import the package `Button` once and drop the shadcn import.
  - **Logic untouched:** `ran`, `hasCreatedAgent`/created-agent id, `needsRename`, `cancel`, the Escape `useLayoutEffect`, `onDone` not gated on `cancelled`, the `attempt` effect.

- [ ] **Step 1: Write the failing test** in `first-run-wizard.test.tsx`: each of `StepGate`, `StepAdmin`, `StepModel` and `StepDone` renders exactly one `main` and one `h1`. Expected: FAIL (no `main` today).
- [ ] **Step 2: Implement** both files.
- [ ] **Step 3:** `pnpm --filter @project-ax/ui build && pnpm --filter @ax/channel-web test -- first-run-wizard NewAgentCard FirstRunAutoCreate && pnpm --filter @ax/channel-web exec tsc -b`. Expected: PASS, including the existing "Step 2 of 3", "no step on unnumbered screens", the heading level 1 names and the `toHaveProperty('disabled', true)` on "Try again".
- [ ] **Step 4:** `pnpm lint:ui:prune && pnpm lint`. Expected entries gone: `SetupShell` (no-classname 1, no-raw-elements 1) and `FirstRunAutoCreate` (no-arbitrary-values 1, no-classname 1, no-raw-elements 1).
- [ ] **Step 5: Commit** `(ds) setup wizard and onboarding on FocusPage`.

---

### Task 3: Login and boot on `FocusPage` [tier: mechanical]

**Files:**
- Modify: `packages/channel-web/src/components/LoginPage.tsx`, `packages/channel-web/src/components/BootScreen.tsx`
- Test: `packages/channel-web/src/__tests__/entry-surfaces.test.tsx`; run `src/__tests__/auth-gate.test.tsx` and `post-boot-401.test.tsx` unchanged

**Interfaces:**
- `LoginPage`:
  ```tsx
  <FocusPage brand={<BrandMark size="xl" />} title="Sign in to start chatting">
    <Stack gap="md">{session Notice}{Button}{failure Notice}</Stack>
  </FocusPage>
  ```
  - The order and the `Notice` tones stay as today.
  - The shadcn `Button` becomes the package `Button intent="primary"`, with the same `onClick` body (comments included).
  - `Card` and the root `div` go.
  - `SIGN_IN_FAILED` and its comment stay.
- `BootScreen`: `<FocusPage brand={<BrandMark size="xl" />} title={message} description={slow ? BOOT_SLOW_HINT : undefined} />`.
  - Same props, the same `slowHintAfterMs` default and `null` opt-out, and the same timer.
  - `data-testid="boot-screen"` goes.
  - Keep the B6 header comment.

- [ ] **Step 1: Rewrite the tests first** in `entry-surfaces.test.tsx`:
  - Delete the four look-only `className` asserts in "uses the shared Button". Keep `getByRole('button', { name: /sign in with google/i })` and assert `type="button"`.
  - Add: Login renders one `main` and the `h1` "Sign in to start chatting".
  - BootScreen: `screen.getByTestId('boot-screen')` becomes `screen.getByRole('main')`. Add `getByRole('heading', { level: 1, name: 'Getting things ready…' })`. The brand text `ax` stays asserted inside `main`.
  - Expected: FAIL (no `main`, no `h1`).
- [ ] **Step 2: Implement.** Then run `grep -rn "boot-screen" packages`. Expected: no output.
- [ ] **Step 3:** `pnpm --filter @ax/channel-web test -- entry-surfaces auth-gate post-boot-401 && pnpm --filter @ax/channel-web exec tsc -b`. Expected: PASS. All the slow-hint timing tests are unchanged.
- [ ] **Step 4:** `pnpm lint:ui:prune && pnpm lint`. Expected entries gone: `LoginPage` (1/1) and `BootScreen` (no-arbitrary-values 2, no-classname 3, no-raw-elements 3).
- [ ] **Step 5: Commit** `(ds) Login and the boot screens on FocusPage; Login gains its h1`.

---

### Task 4: The workspace load error and loading screen [tier: integration]

**Files:**
- Create: `packages/channel-web/src/components/workspace/WorkspaceLoadError.tsx`, `packages/channel-web/src/components/workspace/__tests__/WorkspaceLoadError.test.tsx`
- Modify: `packages/channel-web/src/components/workspace/WorkspaceShell.tsx`, only these:
  - delete line 27, `import { Button } from '@/components/ui/button';`;
  - add `import { BootScreen } from '../BootScreen';` and `import { WorkspaceLoadError } from './WorkspaceLoadError';` after `import type { AdminTabId } from '../admin/AdminSidebar';`;
  - replace the three branches at lines 839–885.
- Modify: `packages/channel-web/src/components/workspace/__tests__/WorkspaceShell.test.tsx`, only the test at ~448–457 and one new test after it.

**Interfaces:**
- Produces:
  ```ts
  /** The workspace could not be read: say what we know, and offer the one action that always helps. */
  export function WorkspaceLoadError(props: { reason: 'failed' | 'empty'; onRetry: () => void }): JSX.Element
  ```
  - It renders `<FocusPage title=… description=…><Button intent="primary" onClick={onRetry}>Try again</Button></FocusPage>`. There is no brand, as today.
  - The copy is today's, word for word:
    - `failed`: title "We could not load your workspace."; description "The server did not answer when we asked what your agents are up to. It is usually a blip. Nothing is lost — your agents keep whatever they were doing, and this page only reads."
    - `empty`: title "We couldn’t find anything to load."; description "Refreshing usually sorts it."
  - Move the TASK-288 "raw detail" comment here.
- `WorkspaceShell`:
  ```tsx
  if (error) return <WorkspaceLoadError reason="failed" onRetry={() => void refresh()} />;
  if (loading && !board) return <BootScreen message="Loading your workspace…" slowHintAfterMs={null} />;
  if (!board) return <WorkspaceLoadError reason="empty" onRetry={() => void refresh()} />;   // keep the "Near-unreachable" comment
  ```
  - `WorkspaceShell` itself renders no page type, so it is not a page file.
  - `grep -n "<Button" WorkspaceShell.tsx` must be empty afterwards; both shadcn uses were in these branches.

- [ ] **Step 1: Write the failing tests.**
  - `WorkspaceLoadError.test.tsx`:
    - each reason renders one `main`, its `h1` and description;
    - "Try again" calls `onRetry` once;
    - nothing has focus after render.
  - `WorkspaceShell.test.tsx`:
    - change the load-error test to `await screen.findByRole('heading', { level: 1, name: 'We could not load your workspace.' })`;
    - add "Try again reads the board again and the workspace appears": `boardMock` rejects once, then resolves. Click "Try again", expect `boardMock` to have been called twice, and the load-error `h1` to be gone (`waitFor`).
- [ ] **Step 2: Implement.**
- [ ] **Step 3:** `pnpm --filter @ax/channel-web test -- WorkspaceLoadError WorkspaceShell settings-return-focus golden-path && pnpm --filter @ax/channel-web exec tsc -b`. Expected: PASS. `settings-return-focus` is the guard for Review Focus 3.
- [ ] **Step 4:** `pnpm lint:ui:prune && pnpm lint`. Expected for `WorkspaceShell`: no-arbitrary-values 5 → 0, no-classname 7 → 1, no-raw-elements 7 → 1. The remaining `div` is in the AppShell body, which is S5b-2a's.
- [ ] **Step 5: Commit** `(ds) the workspace load error and loading screen are full-screen pages`.

---

### Task 5: Apps approve on `FocusPage` [tier: sensitive]

**Invoke `security-checklist`:** this page renders untrusted names on a consent surface. Record the note in the PR description.

**Files:**
- Modify: `packages/channel-web/src/components/AppsApprovePage.tsx`
- Test: `packages/channel-web/src/components/__tests__/AppsApprovePage.test.tsx`; run `src/__tests__/auth-gate.test.tsx`

**Interfaces:**
- `AppsApprovePage` renders **one** `FocusPage` around every state, so the frame never remounts as the state changes:
  - `title`: in the ready state, `consentTitle(state.prompt)`; otherwise `APPROVE_PAGE_TITLE` (export `'Approve an app'`, open question b).
  - `description`: `APP_NAMED_ITSELF` in the ready state only.
- `consentTitle(prompt)` is today's `h1` content without the `Text` wrapper, otherwise verbatim:
  `<><strong><bdi>{prompt.appName}</bdi></strong>{' '}wants to use <bdi>{prompt.connectorName}</bdi> as you</>`.
- `Approve` returns its body only. The `Card`, the `h1` and its `Stack gap="xs"` go. Everything else stays byte for byte:
  - the "None of your agents…" text;
  - the tools `ul`/`li` with `<bdi>`, `aria-labelledby` and `break-all` (they stay raw: `ListRow`'s title is a string with no `<bdi>`, a follow-up);
  - the `RadioGroup` with `replaceSurfaceRewriters`;
  - the `Notice`;
  - the actions `Inline` with the shadcn `asChild` links "Not now" / "Go to your agents" (the package `Button` has no link form, a follow-up) and Allow.
- The root `div` and the three `max-w-md` wrappers go. `Outcome` (`section role="status"` + `EmptyState`) stays.
- **Must not change:**
  - `framed()`;
  - `ARM_DELAY_MS` and `useArmedAt`;
  - `initialChoice`;
  - `allow`'s guards (`choice`, `inFlight`, `refreshing`, `armedAt`);
  - the `request`/`loads` refs and the error mapping;
  - `retry`, `refresh`, `showMessage`, `done`;
  - `key={state.load}`;
  - every `console.warn`.

- [ ] **Step 1: Write the failing tests:**
  - In each state (loading with a pending fetch, ready, done, framed, not found, failed) the page has exactly one `main` and one `h1`.
  - In the non-ready states the `h1` reads `APPROVE_PAGE_TITLE`.
  - In the ready state, `h1.querySelectorAll('bdi')` has length 2, and the app name's `bdi` is inside `strong`.
  - An app name holding U+202E keeps its exact text inside its `bdi`.
  - Expected: FAIL.
- [ ] **Step 2: Implement.**
- [ ] **Step 3:** `pnpm --filter @ax/channel-web test -- AppsApprovePage auth-gate && pnpm --filter @ax/channel-web exec tsc -b`. Expected: PASS, the whole existing suite unchanged. That includes:
  - the heading name and `strong`;
  - markup rendered as text;
  - the tools list name;
  - the radiogroup and its `bdi` labels;
  - the done text inside `[role="status"]`;
  - the links' `href` `/workspace`;
  - the arm delay, framed, 404, bad id, retry;
  - "uses no raw colours".
- [ ] **Step 4: Verify the boundary did not move.**
  - `git diff origin/main -- packages/channel-web/src/components/AppsApprovePage.tsx` touches only frame JSX and the new title constant and function.
  - `grep -n "dangerouslySetInnerHTML\|innerHTML" packages/channel-web/src/components/AppsApprovePage.tsx` is empty.
  - Fill in the `security-checklist` note:
    - **Sandbox:** N/A, no sandbox code.
    - **Prompt injection:** names stay React text with per-name `<bdi>`, and the legend is still rewritten.
    - **Supply chain:** no new dependency.
- [ ] **Step 5:** `pnpm lint:ui:prune && pnpm lint`. Expected for `AppsApprovePage`: no-classname 6 → 2 and no-raw-elements 6 → 2 (the tools `ul`/`li`).
- [ ] **Step 6: Commit** `(ds) Apps approve on FocusPage: the consent sentence is the page title`.

---

### Task 6: The shared artifact page on `BasePage` [tier: sensitive]

**Invoke `security-checklist`:** this page shows model-made content (title, agent name, preview) to a link holder. Record the note in the PR description.

**Files:**
- Modify: `packages/channel-web/src/components/SharedArtifactPage.tsx`
- Test: `packages/channel-web/src/__tests__/shared-artifact-page.test.tsx`; run `src/__tests__/auth-gate.test.tsx`

**Interfaces:**
- **Ready state.** `Shared` renders the whole page, because the header's Download needs its `downloading` state and `download` callback:
  ```tsx
  <BasePage title={artifact.title}
    description={<>Made by {artifact.agentName ?? 'an agent'} · updated{' '}{formatTimestamp(artifact.updatedAt) === null ? 'a while ago' : <Timestamp value={artifact.updatedAt} />}</>}
    primaryAction={<Button intent="primary" icon={Download} busy={downloading} disabled={downloading} onClick={download}>Download</Button>}>
    <ArtifactPreview …unchanged props… />
    <Stack align="center"><Text role="caption">Made with AI by a teammate</Text></Stack>
  </BasePage>
  ```
- **Other states.** The page renders `<BasePage title={SHARED_PAGE_TITLE}>` (export `'Shared with you'`, open question b), around the same bodies as today:
  - loading: `AsyncState` loading;
  - rate-limited and failed: `AsyncState` error with retry, as today;
  - **dead:** `AsyncState status="error" skeleton="block" loadingLabel="Loading this shared page" error={{ message: LINK_DEAD, tone: 'info' }}`, with no retry. An info `Notice` keeps `role="status"`, so the dead link is still announced. Only the look changes (`EmptyState` → `Notice`).
- These go: the raw `header`, `h1`, title-column `div`, `main`, `p`, `Divider`, and the two wrapper `div`s (`max-w-5xl` → `wide`, accepted).
- **Must not change:**
  - `useSharedArtifact`;
  - `loadToken` with the theme;
  - `download` (the `inFlight` guard, the toast);
  - `ArtifactPreview`'s props;
  - the `logRequestFailure` contexts (the share code is never logged).

- [ ] **Step 1: Write the failing tests:**
  - In every state (loading, ready, dead, rate-limited, failed) there is exactly one `main` and one `h1`.
  - In the non-ready states the `h1` reads `SHARED_PAGE_TITLE`.
  - Dead: `getByRole('status')` contains `LINK_DEAD`, and there is no Download and no "Try again".
  - Ready: the Download button sits in the same `header` as the `h1`.
  - Expected: FAIL.
- [ ] **Step 2: Implement.**
- [ ] **Step 3:** `pnpm --filter @ax/channel-web test -- shared-artifact-page auth-gate && pnpm --filter @ax/channel-web exec tsc -b`. Expected: PASS, the existing suite unchanged. That includes:
  - the heading 'Q3 pipeline';
  - the byline `P` text with its `time`;
  - the caption text;
  - the iframe attributes;
  - no `list`;
  - the markdown heading 'Plan';
  - Download;
  - the dead and 429 copy;
  - no share code in logs;
  - "Try again".
- [ ] **Step 4: Verify the boundary did not move.**
  - `grep -n "dangerouslySetInnerHTML\|innerHTML" packages/channel-web/src/components/SharedArtifactPage.tsx` is empty.
  - The diff touches no fetch, token or log line.
  - Fill in the `security-checklist` note:
    - **Untrusted title and agent name:** React text only.
    - **The preview's sandbox:** unchanged, in `Frame`.
    - **The share code:** never logged.
    - **New dependencies:** none.
- [ ] **Step 5:** `pnpm lint:ui:prune && pnpm lint`. Expected for `SharedArtifactPage`: no-classname 8 → 0 and no-raw-elements 6 → 0.
- [ ] **Step 6: Commit** `(ds) the shared artifact page on BasePage`.

---

### Task 7: The page convention test and the suppression totals [tier: mechanical]

**Files:**
- Modify: `packages/channel-web/src/__tests__/page-convention.test.ts`

- [ ] **Step 1:** Insert a new first line in `MUST_SWEEP`, right after `const MUST_SWEEP = [`:
  `'LoginPage', 'BootScreen', 'SetupShell', 'WorkspaceLoadError', 'AppsApprovePage', 'SharedArtifactPage',`
- [ ] **Step 2: Mutate once.** Temporarily put a raw `<h1>x</h1>` inside `WorkspaceLoadError.tsx`'s body. Check that the test fails naming it, then revert.
- [ ] **Step 3:** `pnpm --filter @ax/channel-web test && pnpm --filter @ax/channel-web exec tsc -b`. Expected: the whole channel-web suite passes.
- [ ] **Step 4:** `pnpm lint:ui:prune && pnpm lint && node scripts/ui-suppressions-ratchet.mjs origin/main`.

  Expected totals against main `8ea0592ed`, before the rebase:

  | Rule | Before | After |
  |---|---|---|
  | no-classname | 571 | 547 (−24) |
  | no-raw-elements | 633 | 611 (−22) |
  | no-arbitrary-values | 261 | 253 (−8) |
  | composites-only-preset | 1 | 1 |

  If a number differs, account for each file before committing.
- [ ] **Step 5: Commit** `(ds) the page convention test sweeps the full-screen pages`.

---

### Task 8: Rebase onto S5b-2a [tier: integration]

**Precondition:** `git fetch origin && git cat-file -e origin/main:packages/ui/src/components/WorkspacePage.tsx`. That succeeds only once S5b-2a has merged. If it fails, stop and tell the lead (see *Merge order*).

- [ ] **Step 1:** `git rebase origin/main`. Resolve each conflict as the hotspot table says. Expected conflicts:
  - `eslint-suppressions.json`: take main's copy;
  - `WorkspaceShell.tsx` lines 26–27: keep 2a's import, drop the shadcn one;
  - possibly the separate import lines in the two package test files: keep both.

  Anything else is unexpected: read both sides before resolving, and record what you did in the shard.
- [ ] **Step 2:** `pnpm install --frozen-lockfile && pnpm --filter @project-ax/ui gen && pnpm build`. If `git diff --stat packages/ui/ui.css` shows a change, commit it.
- [ ] **Step 3:** `pnpm lint:ui:prune && pnpm lint && node scripts/ui-suppressions-ratchet.mjs origin/main`. Then run the package and channel-web tests and `pnpm --filter @ax/channel-web exec tsc -b`. Expected: green, and every suppression total ≤ main's.
- [ ] **Step 4: `BasePage` long-title story.** S5b-2a's `PageHeader` breaks a long unbroken title anywhere; main's only broke it at word boundaries.
  - Add `LongUnbrokenTitlePhone` (tag `phone`, a 120-character title with no spaces) to `BasePage.stories.tsx`.
  - Add its real-layout test (`scrollWidth` ≤ 390) next to Task 1's.
  - Do the story run with `-g components-basepage`, then delete the PNGs.
- [ ] **Step 5: Commit** `(ds) after rebasing onto S5b-2a: suppressions regenerated; BasePage long-title story`.

---

### Task 9: The `h1` and `header` bans — only a tag with nothing left to freeze [tier: integration]

**Files:**
- Always: `packages/eslint-plugin-ui/rules/no-raw-elements.js`
- Per tag, only if it is banned:
  - `eslint.config.mjs`
  - `packages/eslint-plugin-ui/__tests__/rules.test.js`
  - `scripts/__tests__/ui-lint-wiring.test.js`

- [ ] **Step 1: Always, the stale message.** Today `REPLACEMENTS` gives `h1|h2|h3|h4|h5|h6` the text "PageHeader / Section / Heading", but `PageHeader` is internal and was never exported. Split the line:
  - `add('h2|h3|h4|h5|h6', 'Section / Heading')`;
  - `add('h1', "a page type's title (ListPage, SettingsPage, DetailPage, WorkspacePage, FocusPage or BasePage)")`.

  Check that each named type is exported from `packages/ui/src/index.ts` on the rebased branch. Run `pnpm --filter @project-ax/eslint-plugin-ui test` (the plugin's own suite; `pnpm test:eslint-rules` is the root `eslint-rules/` directory, a different suite). Expected: PASS. The existing `h1` case in the `elements` option test stays valid.
- [ ] **Step 2: The precondition, per tag.**
  ```bash
  cd /Users/vpulim/dev/ai/ax-next-ui-s5b-3/packages/channel-web/src && for tag in h1 header; do echo "== $tag"; grep -rn "<$tag[ >]" --include='*.tsx' . | grep -v "__tests__\|\.test\.tsx\|components/ui/"; done
  ```
  Then confirm with the Node-API probe (`.claude/memory/patterns/2026-12-07-S7-2.md`):
  - only `elements: ['h1', 'header']` on;
  - hits under tests and `components/ui/` dropped;
  - prove it bites with a planted file first.

  Record the hit list for each tag in the shard.
- [ ] **Step 3: For each tag with zero hits, ban it.**
  - Add the tag to the `no-raw-elements` `elements` list in `eslint.config.mjs`, and update the comment above it: "h1 (S5b-3)" and/or "header (S5b-2b or S5b-3, whichever merged last)".
  - For `header`, also split it out of the `div|section|article|header` line, with the same page-type message.
  - Add an invalid case to `rules.test.js`: `{ code: 'const a = <h1>t</h1>;', errors: [{ message: /Raw <h1> .*Use a page type's title/ }] }`.
  - Add a wiring test: "a new channel-web file with a raw `<h1>` errors".
  - Run `pnpm --filter @project-ax/eslint-plugin-ui test && pnpm test:scripts && pnpm lint && git diff --exit-code eslint-suppressions.json`. Expected: the rule and wiring tests pass, lint is clean, and the suppressions file is unchanged. Nothing was frozen.
- [ ] **Step 4: For each tag with hits left,** don't ban it. Record in the shard and in Task 10's roadmap row: "S5b-2b inherits the `<tag>` ban (sites left: …)". **Never** freeze those sites to force the ban.
- [ ] **Step 5: Commit** `(ds) h1/header lint messages name the page types` and, when one landed, `(ds) ban raw <h1>` (and/or `<header>`).

---

### Task 10: Docs [tier: mechanical]

**Files:**
- Modify: `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`, the S5b row (line 47)
- Modify: `DESIGN.md`, the **Pages.** paragraph
- Modify: `docs/superpowers/specs/2026-12-07-project-ax-ui-s5b-pages-design.md`, the §5.3 "Changes from the spec's mapping" list and §6 item 3
- Modify: `.claude/memory/decisions/2026-12-09-S5B-3.md` (append the builder's calls)

- [ ] **Step 1: Roadmap**, on top of S5b-2a's text:
  - "**S5b-3 built, awaiting PR**", with `FocusPage` and `BasePage`, the surfaces moved and the files gone.
  - Whether the `h1`/`header` bans landed or S5b-2b inherits them (Task 9's result, with the sites).
  - Follow-ups:
    - a link-form package `Button` (Apps approve's "Not now" / "Go to your agents", StepDone's "Open your workspace");
    - `ListRow` titles that can isolate untrusted text in `<bdi>` (then Apps approve's tool list moves onto `List`);
    - a package `Brand`, if a second caller appears;
    - Vinay's answers to open questions a–e, if any differ from the defaults.
- [ ] **Step 2: `DESIGN.md`.** Add `FocusPage` and `BasePage` to the Pages paragraph:
  - `FocusPage` (480px, centred): a brand slot, "Step n of N", and a title that may carry inline markup;
  - `BasePage` (900px): no shell, and the body fills the screen;
  - full-screen pages scroll the document and have their own `main`;
  - its closing sentence says every page is now on a page type, or names what S5b-2b still owes.
- [ ] **Step 3: The spec.**
  - In §5.3's change list, add:
    - "`FocusPage` renders its own centred title block (a level-1 `Heading`), not `PageHeader`; its `title` takes inline markup for Apps approve's per-name `<bdi>`";
    - "`BasePage` takes only `title`, `description` and `primaryAction`".
  - In §6 item 3, replace "Bans `h1`." with "Bans `h1` (and `header`) if it merges after S5b-2b; otherwise S5b-2b does (Vinay 2026-12-09)."
  - Grep the prose spellings too: `grep -n "Bans \`h1\`\|h1 ban\|header ban" docs/superpowers/specs/2026-12-07-project-ax-ui-s5b-pages-design.md docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md DESIGN.md`. Fix any line that is now wrong.
- [ ] **Step 4: Commit** `(ds) S5b-3 docs: roadmap, DESIGN.md, spec`.

---

### Task 11: Story baselines, the gate and the walk [tier: integration]

- [ ] **Step 1: Baselines, once.** `cd /Users/vpulim/dev/ai/ax-next-ui-s5b-3 && DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm --filter @project-ax/ui stories:update`.
  - Expected: `git status --porcelain packages/ui/stories-test/__screenshots__` shows only new `components-focuspage--*` and `components-basepage--*` files, two themes each.
  - If an existing baseline changed, stop and explain it before committing.
  - Commit `(ds) FocusPage and BasePage story baselines`.
- [ ] **Step 2: Full gate.** Report any failure with its output; don't summarise it. Expected: all green, and every suppression total ≤ main's.
  ```bash
  cd /Users/vpulim/dev/ai/ax-next-ui-s5b-3 && pnpm build && pnpm lint && pnpm lint:ui:prune && git diff --exit-code eslint-suppressions.json \
    && DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts \
    && pnpm --filter @project-ax/ui typecheck && pnpm --filter @ax/channel-web exec tsc -b \
    && node scripts/ui-suppressions-ratchet.mjs origin/main && scripts/memory-append-check.sh origin/main
  ```
- [ ] **Step 3: Before/after walk on kind**, judged on **function**.
  - **Surfaces.** Two builds behind the same backend:
    - **before:** a throwaway detached worktree of `origin/main` in the scratchpad (`git worktree add --detach <scratch>/s5b3-before origin/main`, `pnpm install --frozen-lockfile`, `pnpm --filter "@ax/channel-web..." build`; remove it afterwards). Serve it on port **5195**.
    - **after:** this branch, on port **5196**.
    - Port-forward with `kubectl --context kind-ax-next-dev -n ax-next port-forward svc/ax-next-host 19095:9090`.
    - Serve each build with `cd packages/channel-web && AX_BACKEND_URL=http://localhost:19095 pnpm exec vite preview --port <5195|5196> --strictPort`. `vite preview` uses `server.proxy`.
  - **Sign-in.** Mint `ax_auth_session` from an existing session token: the recipe is in user memory `reference_headless_authed_chat_kind.md`. If no live session exists, insert one throwaway session row (+3 h) and delete it afterwards. **That is the only write to the cluster.** Every other state comes from Playwright `page.route` mocks:
    - `GET /admin/bootstrap-status`;
    - `POST /auth/sign-in/social`;
    - `GET /api/chat/agents`;
    - `POST /api/agents/bootstrap`;
    - `GET /api/workspace/state`;
    - `GET|POST /settings/app-approval/:platformId/:appId/:connectorId`;
    - `/api/shared/:code` (with `/text` and `/token`);
    - `POST /setup/claim`, `/setup/admin` and `/setup/model`.

    Never send a real setup, approve or create.
  - **Cover each of these** before and after, light and dark, at 1440×900 and 390×844:
    - **Login:** the plain page; sign-in failure (social POST aborted → the alert); session expired (an `/api/*` read → 401 → the status notice).
    - **Setup:** steps 1–3, each "Step n of 3", one failure and one success per step, then Done and its "Open your workspace" link.
    - **Onboarding:** first run (agents `[]`: no Cancel, Escape does nothing); create hanging ("Setting up your agent…"); create failing (Change name / Try again; Cancel removes the agent in add mode); add mode from "+ New agent…" (Cancel and Escape return focus).
    - **Boot:** "Getting things ready…" and its 10-second hint; "Loading your agents…"; "Loading your workspace…" (no hint).
    - **Workspace load error:** a 503 on the board read, then "Try again" brings the workspace in. Also check that closing Settings still lands focus on the user menu (1440) or the nav trigger (390).
    - **Apps approve:**
      - Allow is disabled until a choice is made and 500 ms have passed;
      - Allow succeeds (the "Done…" status) and fails (the message);
      - "Not now" goes to `/workspace`, and with no eligible agents "Go to your agents" does too;
      - framed (inside an iframe), 404 and 503 (with "Try again");
      - a 120-character unbroken app name, and an app name with U+202E: the whole sentence stays readable and in order.
    - **Shared artifact:**
      - found: title, byline, Download, and the preview fills the window;
      - missing (404): the dead-link status;
      - 429: rate-limited, with "Try again".
  - **Every page:** one `h1`, the same controls and outcomes, the same live announcements, and no new console errors.
  - **Output:** `~/ax-ui-eval/s5b-3/` (report plus screenshots), **never the repo**. Playwright MCP writes into the gitignored `.playwright-mcp/`; move those files out. `git status` must show no walk files.
  - **Never write a share code, session token or cookie value** into the report, a file name or a log.
- [ ] **Step 4: Commit** any walk-found fix as its own commit, with a test that would have caught it. Then stop. Pushing and opening the PR are for the lead.

---

## YAGNI pass

Every prop and file here has a caller in this PR.
- **Not built:**
  - `FocusPage` `back`, `actions`, `primaryAction`, `scope`, `titleRef`, `density`;
  - `BasePage` `back`, `actions`, `scope`, `titleRef`, `status`;
  - a package `Brand`;
  - a link-form `Button`;
  - a `bdi` option on `ListRow`;
  - the workspace loading hint (open question c).
- **Kept, with the reason:**
  - The full-screen guard against rendering inside `AppShell` (two lines and one test). Each full-screen page type renders its own `main`, so inside a shell it would nest landmarks and lose the phone nav. It matches the existing page-in-page guard.
  - `WorkspaceLoadError`'s `reason` prop. It has two callers, and keeps today's near-unreachable "nothing to load" copy.

## Security note (seed for the PR description; Tasks 5 and 6 complete it)

No trust boundary moves. No new IPC, hook, network path, capability or dependency.
- **Apps approve.**
  - The untrusted app, connector, tool and agent names are still React text.
  - Each name is still in its own `<bdi>`, and the legend is still rewritten by `replaceSurfaceRewriters`.
  - Clickjacking detection and the arm delay are unchanged.
  - The title gains `ax-break-anywhere`, so a very long name can't push "wants to use … as you" off the screen. That is a small hardening.
- **The shared page.**
  - The model-made title and agent name are React text.
  - The preview's sandbox, referrer policy and content-origin check are untouched, in `Frame` and `ArtifactPreview`.
  - The share code is still never logged, and the walk report must not contain it either.
- **Invariants.**
  - **#6** is the point of the PR.
  - **#5:** no capability is added.
  - **#1–4:** N/A, no hook or plugin change.
  - No boundary review is needed, since no hook surface changes.

## Decisions (my calls; in the shard)

1. **`FocusPage` renders its own title block, not `PageHeader`.**
   - Why: its shape differs (centred, brand, step; no back, actions or nav trigger), its title needs inline markup, and `PageHeader.tsx` is S5b-2a's largest rewrite.
   - Cost if wrong: one internal refactor later; the public API doesn't change.
2. **`FocusPage.title` is `string | ReactElement`.** Apps approve's consent sentence must keep one `<bdi>` per untrusted name inside the `h1`, and the bold app name. `BasePage.title` stays a string.
3. **`step` is `{ current, total }`, and channel-web keeps `SETUP_TOTAL_STEPS` as its source.** The package owns the words "Step n of N"; `SetupShell` maps its `step` number to it, so no step file changes.
4. **Full-screen pages are shell-less, with their own `main`, and they throw inside `AppShell` or inside a page.** The document scrolls (`min-h-dvh`), as these screens do today. There is no inner scroller, no sticky header, and one gutter (no media queries in page types).
5. **`FocusPage` centres with auto margins.** `justify-center` on a page taller than the screen would clip its top.
6. **`FocusPage` is cardless** (open question a).
7. **`BasePage` is `PageHeader` (`sticky={false}`) plus a body that fills.** It takes `title`, `description` and `primaryAction` only. The shared preview keeps filling the window, which `PageFrame`'s body can't do.
8. **`SetupShell` stays, as an adapter** (`BrandMark` plus the step count). It no longer re-implements a frame, and seven callers don't repeat the brand and the total.
9. **The workspace load error becomes `WorkspaceLoadError` (`failed` | `empty`). The loading branch becomes `BootScreen` with `slowHintAfterMs={null}`.** `WorkspaceShell` stays a non-page file (the S5b-2a decision), and the change stays inside lines 839–885.
10. **Apps approve renders one `FocusPage` for every state.**
    - The ready title is the consent sentence; other states use "Approve an app" (open question b).
    - The `Card` goes (the page is the frame).
    - The tools `ul`/`li` stay raw and frozen: `ListRow` has no `<bdi>`.
    - The shadcn `asChild` links stay: the package has no link `Button`.
11. **The shared page is a `BasePage`.**
    - The ready state renders it from `Shared`, which owns Download's state; other states use "Shared with you" (open question b).
    - Download is the primary action.
    - The dead link becomes an info `AsyncState` error, which keeps its `role="status"`.
    - `Divider` goes, and the width goes from 1024 to 900 (accepted look).
12. **Bans are per tag.** A tag is banned only when it has zero sites (Vinay's `h1` rule, applied to `header` too: open question e). The stale `REPLACEMENTS` text naming the internal `PageHeader` is fixed either way.
13. **Package tests go in a new `full-screen-pages.test.tsx`**, and every edit to a shared file sits at least one unchanged line from S5b-2a's hunks, so the rebase is mostly clean. `page.test.tsx` is not touched.
14. **S5b-3 merges after S5b-2a.** The docs edits and the ban wait for the rebased branch. The `BasePage` long-title story waits for S5b-2a's `PageHeader` wrapping.
15. **Login's `h1` is today's line, promoted** (open question d). There is no new copy.
