# Mistakes: one sidebar for both Storybooks (2026-12-23)

| Date | Mistake | What to do instead |
|---|---|---|
| 2026-12-23 | A Storybook manager add-on sent a message to a linked Storybook's frame (`options.target`) before that frame existed. Storybook falls back to the current preview, so app screens reloaded forever. | Send only when `#storybook-ref-<id>[data-is-loaded]` exists, and count page loads when testing a manager add-on. |
| 2026-12-23 | Linked a Storybook (`refs`) that starts at the same time. It is checked once, at startup, and one that isn't up yet never loads. | Wait for its `iframe.html` in an async `refs` function. |
