# One Page Width Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every page in the app frame has the same 900px content column, with the same edges.

**Architecture:** Side padding always sits outside the `wide` column, as `PageFrame` already does it. `WorkspaceFrame` and `Thread` adopt that, and `PageFrame` loses its `width` choice.

**Tech Stack:** React 19, the `ax-` Tailwind preset, Storybook 10, Playwright, vitest.

**Spec:** `docs/superpowers/specs/2026-12-23-one-page-width-design.md`

## Global Constraints

- Only `packages/ui` product code changes (needs `.ax-ds-task` in the worktree root; never commit it).
- `wide` stays 900px. `content` stays in the tokens for large dialogs. `FocusPage`, `BasePage` and dialogs don't change.
- Side padding: `xl` (24px) on desktop, `lg` (16px) compact, from `ShellContext`.
- The DOM keeps its shape when `body`, `aside`, `density` or `compact` flips, so drafts and streams survive.

## Review Focus

1. Below 948px of room the column must shrink with equal padding, not touch the panel edge (Task 1, 1024/768/390px).
2. A welcome (`Thread centered`) must stay centred, and scroll from its top when taller than the pane (existing thread tests).
3. A long unbroken line in a chat must not widen the column at 390px (Task 1, last test).
4. An unsaved settings field keeps its value when `nav` appears or goes (existing page test).
5. Agent settings with its menu keeps the same outer edges as pages without one (Task 1, `settings-with-nav`).

### Task 1: One column for every page type

**Files:**
- Create: `packages/ui/src/components/PageEdges.stories.tsx`
- Modify: `packages/ui/src/internal/page.tsx`, `packages/ui/src/components/{ListPage,DetailPage,SettingsPage,Thread}.tsx`
- Test: `packages/ui/stories-test/stories.spec.ts`, `packages/ui/src/__tests__/{page,thread}.test.tsx`, `packages/channel-web/src/components/workspace/__tests__/ChatWidth.test.tsx`

**Interfaces:**
- Produces: `PageFrameProps` without `width`; the `PageWidth` type is deleted. Stories `components-pageedges--{list,detail,settings,settings-with-nav,workspace,chat}`, each in an `AppShell`, with full-width probes `data-edge="body"` and, on `workspace` and `chat`, `data-edge="footer"`.

- [ ] **Step 1:** Write the stories, and this browser test: at 1440, 1024, 768 and 390px wide, for each story, the left and right of `main header`, `[data-edge=body]` and `[data-edge=footer]` equal those of `list`'s header within 0.5px (for `settings-with-nav` the body's left is exempt: the menu is there). At 1440px the header is 900px wide. In `chat` at 390px, a 200-character unbroken word leaves `main` with no sideways scroll.
- [ ] **Step 2:** Build Storybook and run it: `playwright test -g "page edges"`. Expected: FAIL for `settings`, `workspace` and `chat` at 1440px.
- [ ] **Step 3:** Update the unit tests: `SettingsPage` is `ax-max-w-wide` with and without `nav`; in `Thread` and `WorkspacePage`, the `ax-max-w-wide` box carries no `ax-px-*` and its parent carries `ax-px-xl`. Run them. Expected: FAIL.
- [ ] **Step 4:** Implement in `page.tsx`, the page types and `Thread.tsx`. A band and a thread footer are a gutter box around a column box; a scrolling body and a thread region carry the gutter on the scroller.
- [ ] **Step 5:** Run the ui unit tests, the channel-web tests, and the browser test. Expected: PASS. Commit.

### Task 2: Docs, screenshots and the real app

**Files:**
- Modify: doc comments in the files above, `packages/ui/DESIGN.md`, generated `packages/ui/skill/ax-ui/references/*`, `packages/ui/stories-test/__screenshots__/*`
- Create: `.claude/memory/decisions/2026-12-23-UI-WIDTH.md`

- [ ] **Step 1:** State the rule in the doc comments and `DESIGN.md`: "Every page in the app frame has one 900px column; side padding sits outside it." Remove the 680px settings width. Run `pnpm --filter @project-ax/ui gen`.
- [ ] **Step 2:** Run `stories:update` with `DOCKER_HOST` set. Look at every changed image; only page and thread stories may change.
- [ ] **Step 3:** Compare the real app before and after on Connectors, Branding, Usage, Slack, Today, a chat and Agent settings, at 1440 and 390px, light and dark.
- [ ] **Step 4:** Run `pnpm build`, `pnpm lint`, and the ui, channel-web, eslint-rules and scripts tests. Expected: all pass. Write the memory shard. Commit.
