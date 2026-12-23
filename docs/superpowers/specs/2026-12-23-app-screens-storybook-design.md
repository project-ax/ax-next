# App screens in Storybook: design

Step 2 of 3. Step 1 (one page width) is PR #1352; step 3 merges duplicate UI, using these screens side by side.

## Why

Storybook shows only the `@project-ax/ui` parts. Nothing shows a whole app screen, so differences between screens (like
the page width) are found by walking a live cluster. The existing mock backend (`packages/channel-web/mock`) has no
Today, Tasks, Files or agent settings data.

## Goal

Every main app screen can be browsed in Storybook with sample data, and CI fails when one changes by accident.

## Non-goals

- Changing how any screen looks. That is step 3.
- Replacing the Node mock backend, the kind walks or the capture script.
- Working writes. A story shows a screen; it isn't a simulator.

## Approaches

1. **The whole app in Storybook, with sample data. Picked by Vinay (2026-12-23).** A story is an address plus answers.
   Shows the real sidebar, header and page together. Needs the most sample data.
2. Each page component alone. Quicker, but leaves out the app frame, where the width problem was.
3. Extend the Node mock and screenshot the dev app. Realistic, but nothing to browse side by side.

## Design

- **Where.** `packages/channel-web/.storybook` and `packages/channel-web/stories/`, outside `src/` so nothing ships in
  the SPA. `@project-ax/ui` never depends on the app.
- **A story** names an address, who is signed in, and any answers that differ from the defaults. It mounts the same
  tree as `main.tsx`. A dialog story opens the dialog in its play function.
- **Answers.** `window.fetch` is replaced with a table of sample answers keyed by method and path. A request with no
  answer gets a 501, is logged, and fails the story's test. Nothing reaches a network.
- **Sample data** is invented, never copied from a cluster, and uses the app's own wire types where they exist.
- **Fresh state.** The app keeps state in modules, so moving to another story reloads the preview.
- **Clock.** Fixed in the preview, so browsing and screenshots show the same words.
- **Screens.** Sign-in, Today, a chat, Files, Tasks, a task, each agent settings section, each settings and admin tab,
  key empty and error states, and the Slack dialogs step 3 will merge.
- **Tests.** Light at 390, 768 and 1440px; dark at 1440px. Each checks: expected heading, no unanswered request, no
  sideways scroll, axe (serious and critical), and the screenshot. Same digest-pinned image as `ui-stories`.
- **Known failures.** An existing accessibility problem is listed by story and rule in one file and reported to Vinay.
  A listed problem that no longer occurs fails too, so the list only shrinks.
- **CI.** Its own job, `app-stories`, beside `ui-stories`.
