# Mistakes: the app-stories CI job (2026-12-23)

| Date | Mistake | What to do instead |
|---|---|---|
| 2026-12-23 | Built the app's packages with a parallel `pnpm --filter … build`. Each is a `tsc --build` that can also write its dependencies, so one read a half-written `@ax/core` (#1356). | `--workspace-concurrency=1` when package builds are run by a filter. |
| 2026-12-23 | A browser test resized the window and measured at once. Below 768px the app removes its sidebar in a later render, so on a busy runner a 177px row measured 287px. | After a resize, poll the measurement (`expect.poll`). |
