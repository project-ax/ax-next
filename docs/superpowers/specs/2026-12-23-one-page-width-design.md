# One page width: design

Step 1 of 3. Step 2 puts the real app screens in Storybook; step 3 merges duplicate UI. Each gets its own design and PR.

## Why

Vinay (2026-12-23): "the width of the main content varies between screens." Inside the app frame the content column is
one of three widths, so titles jump sideways as you move between pages (110px from Connectors to Branding at 1440px).

| Frame | Content width today | Cause |
|---|---|---|
| `ListPage`, `DetailPage`, `SettingsPage` with `nav` | 900px | `wide`, side padding outside the column |
| `SettingsPage` without `nav` | 680px | `content`, a deliberate reading width |
| `WorkspacePage`, `Thread` | 852px | `wide`, side padding inside the column |

## Goal

Every page in the app frame has a 900px content column, with the same left and right edges at the same window size.
When there is less room than that, the column fills what there is, less the same side padding on every page.

## Non-goals

- Sign-in, setup and the other `FocusPage` screens stay at 480px, centred. Dialog widths don't change.
- `BasePage` (shared artifacts, outside the app frame) is already 900px and doesn't change.
- An open side panel still takes its room from the page beside it.
- Vertical position, row insets and spacing don't change.
- Scrollbars that take up space (some Windows and Linux setups) can still shift a page by a few pixels. Not fixed here.

## Approaches

1. **One 900px width everywhere in the app frame. Picked by Vinay.** Nothing moves, and a layout variant goes away.
   Settings fields get wider; the editor pages already show forms at 900px.
2. One 900px frame with settings fields capped at 680px. Titles line up, but right edges still vary.
3. One width of about 760px. Better for reading, but it squeezes lists, chat and Agent settings.

## Design

All in `packages/ui`; no page in channel-web changes.

- `PageFrame` loses its `width` prop and always uses `wide`. `SettingsPage` is the same width with or without `nav`.
- `WorkspacePage` (header, `top`, body, footer) and `Thread` (messages, footer) move their side padding outside the
  column, as `PageFrame` does. Their content grows from 852px to 900px and lines up with every other page.
- The `content` token stays: large dialogs use it.
- `DESIGN.md`, the component doc comments and the generated `ax-ui` references state the one-width rule.

## Tests

- A browser test, run in CI by `ui-stories`, renders each page type inside `AppShell` at 1440, 1024, 768 and 390px. It
  fails if any type's title, body or footer has a different left or right edge from the others. It must fail on today's code.
- Unit tests that assert the old widths change to the new rule. Changed screenshots are regenerated and reviewed.
- A before/after look at the real app: Connectors, Branding, Usage, Slack, Today, a chat and Agent settings, at 1440
  and 390px, light and dark. Check wide settings fields and long chat lines in particular.

## Left to the builder

How the padding wrapper is shared between the frames, and how the test's stories are arranged.
