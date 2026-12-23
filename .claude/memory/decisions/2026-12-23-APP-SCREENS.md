# Decisions: app screens in Storybook (2026-12-23)

| Date | Decision | Why | Alternative rejected |
|---|---|---|---|
| 2026-12-23 | **`channel-web` has its own Storybook that mounts the real `App` at an address, with `fetch` answered from typed sample tables.** Chosen by Vinay. | Differences between screens (page width, table columns) only showed by walking a cluster. The first run found several real layout bugs. | Page components alone (no app frame); the Node mock plus dev-server screenshots (nothing to browse). |
| 2026-12-23 | **A request with no sample answer fails the story, and so does an error notice on a page not marked `showsFailure`.** | Most pages swallow a load error without logging. In review, 7 of 25 broken pages showed an error and passed every other check. | Console and heading checks only. |
| 2026-12-23 | **Moving to another story reloads the preview and clears the app's `ax-` storage keys.** | The app keeps state in modules and in localStorage, so the Files panel stayed open in the next story. Tests can't see this: each has a fresh browser. | Render in place. |
| 2026-12-23 | **Grow the window to fit the page before running axe.** | axe can't judge contrast below the fold; planted unreadable text passed until the window grew first. | Check at the starting size. |
| 2026-12-23 | **Screenshots: the browser runs in the pinned amd64 image, but Storybook is built on the host.** | The build output is the same everywhere, and an install in the container is slow and touches the host's `node_modules`. | Copy `@project-ax/ui`'s install-in-container script. |
