# `@project-ax/ui` S5b — page headers, sections and page types: design

Roadmap card **S5b Headers + archetypes** (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`), under the
agent-first UI spec (`docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`, §5.4 and §6.3). Depends on S5a,
S4 and S2c, all merged. S6a is merged too, so its fields and `RadioGroup appearance="segmented"` are available.

## 1. Intent

Every channel-web page draws its own frame today. An inventory of `origin/main` (66f4aaebc) found about 35 screens
with four page-header styles, three back-link styles, six ways of making a section title, and widths of 720, 760,
900 and 1000px chosen page by page. `AppShell` gives page content no padding, width or scroll container, so each page
brings its own.

S5b gives the package the pieces that frame a page — `PageHeader`, `Section` and the page types (`ListPage`,
`DetailPage`, `SettingsPage`, `FocusPage`, `WorkspacePage`, `BasePage`) — and moves every page frame onto them.

**Why (Vinay, binding for the whole migration):** reuse as many package components as possible and delete the code
that re-implements common UI elements. When comparing before and after, **functionality must stay the same; the
look may change.**

## 2. Goals, non-goals, anti-goals

**Goals**
- Exactly one `h1` per page, rendered by `PageHeader` (§6.3 rule 1). Heading levels under it come from `Section`
  nesting, never chosen at the call site.
- One place for a page's primary action: `PageHeader` (rule 2).
- One back: `PageHeader back` (rule 3). Breadcrumbs and "Back to chat" buttons go.
- Admin-only scope marked one way: `scope="workspace"` (rule 9).
- Page width, padding, scrolling and the phone menu button (`NavTrigger`) owned by the page type, not the page.
- Delete the frame code: `WorkspaceHeader`, `AdminPane`, `AdminPaneHeader`, the `SettingsActions` portal and its
  context, the inline headers in Tasks, Task, AgentView, AgentSettings, TodayView and SharedArtifactPage, and the
  shadcn `Breadcrumb` uses.
- Lint bans raw `h1` and `header` in channel-web once they are gone (frozen like every other rule).

**Non-goals (owned elsewhere)**
- Rule 4 (one way to edit an object) and rule 6 (one Save model): **S6b**. Helper model's and Branding's body
  Save/Cancel stay where they are.
- Giving the three in-place screens their own URLs (Agents › Edit, Connector details, the connector directory):
  **S6b** (decided 2026-12-07, option A). In S5b they stay in place; their title becomes a `Section` and their
  existing back button stays, as a package `Button`.
- The chat thread, composer and message layout inside the agent view: **S7**.
- `NavItem` as a link, a package `Popover`, a package `Brand`.

**Anti-goals (a failure even if it technically works)**
- Any lost function: a deep link (`/?admin=slack`, `/workspace/tasks/…`, agent settings sections) that stops
  working, a keyboard path or focus move that stops working, a phone layout that loses a control.
- A page with two `h1`s, or none.
- A page type with so many props that pages still hand-build their frames.
- New channel-web code that re-implements a header, section title or page width.

## 3. Constraints

- **No half-wired components.** Each package component ships in the same PR as its first channel-web callers.
- **Never stacked PRs.** The three PRs (§6) go in order, each cut from main after the previous merges.
- **Suppressions only go down.** `eslint-suppressions.json` is regenerated, never hand-merged; the CI ratchet checks
  totals. Turning on the `h1`/`header` bans regenerates it in the PR that turns them on.
- Package rules (§5.3 of the spec): restricted `ax-` preset, token scales only, no `className` or `style` passthrough.
  Widths come from the `width` tokens: `narrow` 360, `form` 480, `content` 680, `wide` 900.
- Before/after on kind for each PR, light + dark × 1440 + 390, judged on function. Screenshots and walk reports
  contain dev data and stay out of the repo (`~/ax-ui-eval/`).

## 4. Approaches

Considered three ways to build the page types:

1. **Frame only (chosen).** A page type renders its `PageHeader` and owns width, padding, scrolling, heading
   context and `NavTrigger` placement; the page's body goes in as children (`Section`s, `List`, `DataTable`,
   `AsyncState`…). Each type adds only the props its shape needs (`DetailPage` requires `back`, `FocusPage` has
   `step` and a `brand` slot, `SettingsPage` a section-nav slot, `WorkspacePage` an `aside` slot). Fits every page
   in the inventory without escape hatches, including Sites (two lists), Routines (tabs) and Tasks (groups).
   Loading/empty/error consistency already comes from S3's `AsyncState` and `EmptyState`.
2. **Data-driven.** `ListPage` takes `items`, `renderRow`, `status`, `empty`, `error` and owns the list and its
   states. Stronger consistency, but Sites, Routines, Tasks and Skills don't fit the shape: either props sprout
   escape hatches or those pages fall to `BasePage`, which reuses less.
3. **One `Page` with a `variant` prop.** Smaller API, but loses per-type requirements (`back` required on detail
   pages, `step` only on focus pages), so the type checker can't enforce rules 1–3.

Vinay picked **1** (2026-12-07).

## 5. Design

### 5.1 `PageHeader`

Props: `title`, `description?`, `back?`, `status?`, `actions?`, `primaryAction?`, `scope?: 'workspace'`,
`density?: 'default' | 'compact'`.

- Renders the page's only `h1` (a package `Heading` at level 1, `title` role) and provides level 2 to everything
  after it through `HeadingLevelContext` (which nothing provides today, so every `Heading` is an `h2`).
- `back`: `{ label, onBack }` (or `href`), rendered as one quiet "‹ {label}" button above the title.
- `status`: a `StatusBadge` beside the title (Task's status pill).
- `actions`: secondary or quiet controls (filters, view switches, panel toggles, "Find in directory"), placed before
  `primaryAction`. `primaryAction`: the page's one primary `Button`.
- `scope="workspace"`: one line under the title, "Workspace setting — applies to everyone" (spec copy), the same
  look wherever it appears.
- `density="compact"`: a one-line bar for `WorkspacePage` (the agent view's header); same element and level, smaller
  title role. *(My call: the agent view needs its bar height; every other page uses `default`.)*
  *(S5b-2b plan, 2026-12-11: `density` is a `WorkspacePage` prop, not on `PageHeaderProps`, so no other page type can
  take it.)*
- The title can take focus programmatically (`tabIndex={-1}` and a ref the caller fires), **never on mount**. Today
  `AdminShell` moves focus to the title only when Settings opens; switching tabs leaves focus on the nav item the
  person picked (`settings-return-focus.test.tsx`, "does not pull focus back to the heading when the person switches
  tabs"). Both behaviours stay, so the focus call stays with the caller.
- `help?` from the spec is **dropped** for now. The admin tabs' help text (`TAB_HELP`) becomes `description`, shown
  under the title instead of behind an info popover. *(My call: a one-sentence help is cheaper visible than behind a
  button, and the package has no `Popover`; no other caller needs `help`.)*

**One per page, enforced.** Page types provide a context; a `PageHeader` or page type rendered inside another page
throws in development and tests. That is how rule 1 is held at runtime, not just by review.

### 5.2 `Section`

Props: `title`, `description?`, `action?`, `collapsible?`, `scope?: 'workspace'`, `titleHidden?` (visually hidden
title, for regions that need a name but no visible heading).

- Renders a `section` labelled by its heading. The heading's level is the context level; the section's children get
  level + 1. Nested sections give `h3`, `h4`…
- `action`: section-level actions, `secondary` or `quiet` (rule 2), at the right of the header.
- `scope="workspace"`: the same marker as `PageHeader`, for admin-only parts of a shared page.
- Replaces raw `h2`/`h3`/`h4` section titles, `Card label` + `Heading` pairs (the title moves to the `Section`; the
  `Card` keeps the body, so no card nests a card), `Text role="body-strong"` used as a block title on pages, and the
  agent rail's panel titles.
- `collapsible` only where a page collapses a section today. *(Builder: check whether any page does; if none, drop
  the prop rather than ship it unused.)*
- *(S5b-2b plan, 2026-12-11: `collapsible` is dropped, with no caller; ConnectorsTab's collapsible grant list waits for
  S7b's `Disclosure`. `Section` gains `titleRef`, like `PageHeader`'s, for a caller that moves focus to its title.)*

### 5.3 The page types

All take the `PageHeader` props they need and pass them through; all own padding and scrolling (the content scrolls,
the header doesn't on desktop) and put `NavTrigger` at the start of the header row when the shell is compact.

| Type | Width | Adds | Used by |
|---|---|---|---|
| `ListPage` | `wide` | `back?` | Skills, Sites, Agents (list), Routines, Connectors, AI model keys, Sign-in methods, Teams, Tasks |
| `SettingsPage` | `content` | `nav?` (section menu), `back?` | Storage, Models, Helper model, Slack, Branding, Usage, Agent settings |
| `DetailPage` | `wide` | `back` required | Task |
| `WorkspacePage` | `wide` | `aside?` (side panel), `footer?` (pinned below the scrolling body), compact header | Agent conversation + rail (chat and files tabs), agent load error, Today, Task check-in |
| `FocusPage` | `form` | `brand?` slot, `step?` ("Step n of 3") | Login, setup steps, onboarding, boot, workspace load error, Apps approve |
| `BasePage` | `wide` | — (no shell required) | Shared artifact page |

Changes from the spec's mapping, all my calls:
- **Today stays a `WorkspacePage`** (as the spec has it). Its `HomeComposer` is pinned below the scrolling queue,
  outside the scroll area, and must stay there: that is `WorkspacePage`'s `footer`. The body keeps a `wide` column.
  "Today" is its `h1` (default density, not compact); the headline sentence ("One thing is waiting on you") becomes
  the `description` (today it is a second `h1`), and the date stays visible on the same line. Its filter moves from
  shadcn `toggle-group` to `RadioGroup appearance="segmented"` in `actions`.
- **The agent load error** (`AgentView`, an `h1` inside a `Notice` with "Try again" / "Back to agents") becomes a
  `WorkspacePage` titled with the failure, its body an `AsyncState`-style error with the same two actions.
- **Agent settings is a `SettingsPage` with `nav` and `back`**, not a `DetailPage`. `back` returns to the chat
  ("‹ {agent name}"); the breadcrumb goes. `nav` lays the section menu beside the section at ≥1024px and keeps
  today's phone flow (list, then section with "‹ Settings"). This is where the 768–1023px stacking problem (S5a-2
  follow-up) gets fixed.
- **Agent settings keeps one `h1`, "{agent} settings", in every mode** (S5b-2b plan, 2026-12-11). From `lg` up it shows
  `nav`; below `lg`, tablets included, it uses the list-then-section flow, with the section's name as its `Section` h2.
- **The rail's panel titles become package `Heading`s, not `Section`s** (S5b-2b plan): the panel body is its own bounded
  scroller. Below `lg` the panel stays a channel-web sheet and `aside` is left out. The agent view's avatar leaves the
  header.
- **Connector details stays a `Section`**, inside Agent settings › Connectors (option A).
- **Task check-in** gets `back` to its task ("‹ {task title}") instead of the Tasks › task breadcrumb.
- **Task check-in is a `WorkspacePage`, not a `DetailPage`** (S5b-2a plan, 2026-12-09). Its body is a `Thread` that must
  be the scroller, so it needs `WorkspacePage`'s `fill` body (`body: 'scroll' | 'fill'`, with `top` and `footer` bands
  that never scroll).
- **The `ErrorBoundary` fallback is not a page**: it fills a panel, so it stays an in-panel `AsyncState`-style error,
  not a `FocusPage`.
- **`FocusPage`'s `brand` is a slot.** channel-web passes its `BrandMark` (operator branding lives there); a package
  `Brand` waits until something else needs it.
- **`FocusPage` renders its own centred title block (a level-1 `Heading`), not `PageHeader`;** its `title` takes inline
  markup for Apps approve's per-name `<bdi>`.
- **`BasePage` takes only `title`, `description` and `primaryAction`.**

Widths change for some pages (admin pages 760 → 900 or 680; agent settings sections 720 → 680; Task 1000 → 900).
That is look, not function, and accepted.

### 5.4 Admin shell

Each admin tab renders its own page type with its own title, description and actions. `AdminShell` stops rendering
a header; `AdminPane`, `AdminPaneHeader`, `SettingsActions`/`SettingsActionsContext` are deleted. `TAB_META` and
`TAB_HELP` become the pages' `title`/`description` (keep one source; the builder decides whether the map stays in
`AdminShell` or moves into each tab). Every tab in the sidebar's **Administration** group gets
`scope="workspace"`; admin-only parts of shared pages get a `Section scope="workspace"` (Storage's "Workspace"
section, Routines' "Workspace defaults" tab panel — the tab itself stays, so nothing moves). Focus still lands on the
page title when Settings opens, and stays on the nav item when the tab changes (§5.1).

On phones, `AdminShell` shows a "‹ chat" button beside `NavTrigger` above the title; it is the one way out of
Settings without opening the drawer, so it stays: admin pages pass `back` only when the shell is compact. On desktop
the sidebar's "‹ Workspace" is the way out, so no page-level back is shown there. This is the Settings exit, not a
"Back to chat" inside a page, so rule 3 doesn't remove it.

### 5.5 Enforcement

- `no-raw-elements` adds `h1` and `header` in channel-web (regenerate suppressions in the PR that turns each on; the
  last PR leaves none frozen if every page is migrated).
- The runtime one-page-header guard (§5.1).
- A channel-web convention test, like S5a's `nav-convention.test.ts`, scoped to **page files only**: any file that
  renders a page type may not also set a page width (`max-w-[…]px`, `max-w-*xl`) or title styling
  (`font-brand text-[…]`). Row, dialog, popover and chat widths (`DecisionRow`, `GrantRow`, sheets, `MemoryUsedChip`,
  `AgentConversation`, `ChatComposer` — about 44 places today) are not page frames and are out of scope; the chat
  column belongs to S7. The test lands in S5b-1 and covers more files as S5b-2 and S5b-3 migrate theirs.
- Heading levels are tested in the package (`Section` in `Section` gives `h3`).

## 6. How it ships

Three PRs, in order, never stacked; each ships its components with their first callers.

1. **S5b-1 — admin and settings pages.** `PageHeader`, `Section`, `ListPage`, `SettingsPage` (without `nav`), the
   scope marker. Every admin tab, and Tasks (a `ListPage`). Deletes `AdminPane`, `AdminPaneHeader`, `SettingsActions`.
2. **S5b-2 — workspace pages**, split into two PRs (S5b-2a plan, 2026-12-09), in order and never stacked:
   - **S5b-2a:** `DetailPage`, `WorkspacePage` (`body`, `top`, `footer`), and `PageHeader` `status`, link `back` and
     `backRef`. Today (its double `h1` goes), Task and Task check-in. Deletes `WorkspaceHeader`.
   - **S5b-2b:** `SettingsPage nav`, `WorkspacePage aside`, `density="compact"`. The agent view (chat, files, rail panel
     titles, load error) and Agent settings, with Connector details as a `Section`. Bans `header`, and `h1` if S5b-3 has not (it merges first and its sites are not all gone).
3. **S5b-3 — full-screen pages.** `FocusPage`, `BasePage`. Login (gains an `h1`), setup, onboarding, boot, the
   workspace load error, Apps approve, the shared artifact page. Bans `h1` (and `header`) if it merges after S5b-2b; otherwise S5b-2b does (Vinay 2026-12-09).

Each PR: package stories with axe, story screenshots, channel-web tests moved to role/label queries, a before/after
walk on kind judged on function, the roadmap and DESIGN.md updated, follow-ups recorded.

## 7. Left to the builder

- Exact visual treatment of the scope marker, `back`, `compact` density and the `nav` layout, within tokens.
- Which width each page type uses where the table above is a judgement (`ListPage` `wide` vs `content`).
- Whether `TAB_META`/`TAB_HELP` stay in `AdminShell` or move into each tab.
- Per-PR task breakdown and the test-query rewrites.
- Whether `Section collapsible` has a caller (drop it if not).
