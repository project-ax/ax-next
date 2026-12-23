# App Screens in Storybook Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Browse every main app screen in Storybook with sample data, and check each one in CI.

**Architecture:** A Storybook in `packages/channel-web` mounts the real `App` at an address, with `window.fetch` answered from a typed table. A Playwright suite visits every story.

**Tech Stack:** Storybook 10.6.7, Playwright 1.59.1, axe 4.14.0: the versions `packages/ui` pins.

**Spec:** `docs/superpowers/specs/2026-12-23-app-screens-storybook-design.md`

## Global Constraints

- No change under `packages/channel-web/src` or to any screen's look.
- Sample data is invented; never copy dev-cluster data or use a real person's name or address. Emails use `example.com`.
- Nothing in a story reaches a network. An unanswered request fails the story.
- Sample answers use the app's own wire types (`satisfies`), not hand-written copies.
- Screenshots come only from the digest-pinned Playwright image.

## Review Focus

- Moving between stories in the browser: the second one must not show the first one's data.
- A dev-server reload while a story has changed the address: must come back to the story, not a 404.
- A request made after the page settles (a poll) with no answer: must still fail the test.
- A story whose page shows its error state by accident: the expected heading must not be enough to pass.
- An accessibility failure fixed later: its entry in the known list must fail until removed.

## Tasks

### Task 1: Foundation, with Sign-in and Today

**Files:** create `.storybook/{main.ts,preview.tsx}`, `stories/lib/{screen.tsx,answers.ts,clock.ts}`, `stories/data/{base,workspace}.ts`, `stories/{SignIn,Today}.stories.tsx`, `stories-test/{screens.spec.ts,known-problems.json}`, `playwright.config.ts`, `tsconfig.stories.json`, all in `packages/channel-web`; modify its `package.json`, and `packages/ui/stories-test/serve.mjs` to take its root from `STORIES_ROOT`.

**Produces:**
- `type Answers = Record<string, unknown | ((req: { url: URL; body: unknown }) => unknown)>`, keyed `'GET /api/workspace/state'`; `:name` matches one path segment. `status(code, body)` answers with an error.
- `screen({ path, heading, user?: 'admin' | 'member' | null, answers?: Answers }): StoryObj`
- `window.__axScreen: { heading: string; unanswered: string[] }`, read by the spec.

- [ ] Unit test `answers`: exact beats pattern, a later table beats an earlier one, an unknown request is recorded and gets 501.
- [ ] Build the harness, both stories and the spec. Check each Review Focus line in a browser.
- [ ] Commit.

### Tasks 2 to 4: the other screens (independent; each owns its files)

- [ ] **2 Workspace:** chat, empty chat, Files, Tasks, a task, Today empty, workspace load error, shared artifact error, and the nine agent settings sections. `stories/{Chat,Files,Tasks,AgentSettings}.stories.tsx`, `stories/data/{chat,tasks,agent-settings}.ts`.
- [ ] **3 Settings:** Skills, Sites, Agents, Routines, Storage, one empty state each where the page has one, and the agent and skill editors. `stories/Settings.stories.tsx`, `stories/data/settings.ts`.
- [ ] **4 Admin:** Connectors, AI model keys, Models, Helper model, Sign-in methods, Teams, Slack, Branding, Usage; the connector editor; and the rename, replace-token and disconnect Slack dialogs from both the admin and agent sides. `stories/{Admin,SlackDialogs}.stories.tsx`, `stories/data/{admin,slack}.ts`.

Each: read the page's `lib/` module for its requests and types, write typed answers, look at every screen at 390 and 1440px, commit.

### Task 5: Screenshots, CI and docs

- [ ] Add `stories:test` and `stories:update` to `package.json`, and the `app-stories` CI job. Generate and look at every screenshot.
- [ ] Run the suite twice in the image; the second run must pass with no changes.
- [ ] Update the `ax-ui` skill's "Look at it" section and the channel-web README. Add the decisions shard.
- [ ] `pnpm build`, `pnpm lint`, both packages' tests; independent review; commit.
