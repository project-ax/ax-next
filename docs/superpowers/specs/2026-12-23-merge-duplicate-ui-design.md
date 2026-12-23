# One version of each thing: shared fixes and merged Slack dialogs

Step 3 of 3, after one page width (#1352) and app screens in Storybook. Status: proposed.

## Why

Now that every screen can be seen side by side, two kinds of inconsistency show:

1. **The same dialog written twice.** An edit to one copy leaves the other behind.
2. **The same layout fault on several pages.** Each looks like a page bug. Most come from a gap in a shared part.

## What we found

Measured in Storybook on 2026-12-23.

| What you see | Cause | Where it's fixed |
|---|---|---|
| Storage: the "Storage used" column is 64px wide and rows are 173px tall. Memory: dates wrap (53px column). | `DataTable`'s growing column takes all the spare width, so the others shrink to their longest word. | `DataTable` |
| Slack bots on a phone: the bot's name gets 36px. | `DataTable` keeps every column at 390px. | `DataTable` |
| Sites, agent Apps and sign-in methods: the second line starts left of the title (16px against 24px). | `ListRow` draws `below` without the row's side padding. | `ListRow` |
| "Replace token" opens with the cursor on a link, not the token field. | `FormDialog` focuses the first thing that can take focus, and the steps above the field contain a link. | `FormDialog` |
| Connector directory: scrolls sideways on phone and tablet, stops short on desktop. | The page aligns its results to the start, so the list takes the width of its text. | `ConnectorDirectory.tsx` |
| "Everyone's storage" twice. | The open row holds a `Section` with the row's own title. | `StorageTab.tsx` |

Duplicate Slack UI:

| Thing | Copies |
|---|---|
| "Rename the bot" | `SlackTab.tsx`, `AgentSlackBotChanges.tsx` |
| "Replace token" | `SlackTab.tsx`, `slack/BotTokenReplaceDialog.tsx` |
| Remove one agent's bot | `SlackBotsCard.tsx` ("Disconnect"), `AgentSlackBot.tsx` ("Remove from Slack") |
| Token steps | Two identical and two similar texts in `SlackTab.tsx`, `SlackBotRequests.tsx`, `AgentSlackBot.tsx` and the dialog (TASK-1349) |

## Approaches

1. **Fix the shared parts, then merge the Slack dialogs (recommended).** Every page using a part gets the fix. More screenshots change at once, and Storybook shows exactly which.
2. **Merge the Slack dialogs only.** Smaller and safer, but the layout faults stay, or get patched page by page, which is how they drifted.
3. **Also replace the 40 `CustomSection` uses.** Most hold something only one screen has, or a handle tests rely on. The real duplicate, the two avatar menus, already shares a composite and has a card (TASK-1339). Not worth holding this up.

## The design

Two PRs, in this order.

**PR 1, shared parts (`(ds)`)**

- `DataTable`: columns other than the growing one keep their words on one line, unless a column opts into wrapping.
- `DataTable` on a phone: each row becomes a small block. The growing column is its heading, the others are labelled lines, and actions come last. It stays a table for screen readers.
- `ListRow`: `below` lines up with the title. Callers that pad it themselves stop doing so.
- `FormDialog`: focus starts on the first field, or on the first control when there is no field.
- The two page fixes: connector directory and Storage. The directory's known-problem entry goes.

**PR 2, Slack dialogs**

- `slack/BotRenameDialog` and one `slack/TokenReplaceDialog`, used by both surfaces. Each surface passes its request, its error words and its description, because the facts differ: one bot, or the whole workspace's.
- `slack/BotRemoveDialog` for one agent's bot, with one set of words. Disconnecting the whole workspace keeps its own dialog, since more goes with it.
- One place for the token steps, which closes TASK-1349.
- The rules stay as they are: a pasted token is never kept in React state or shown, it is cleared before the request goes, and a stale page closes the dialog and reads again.

**Testing.** Existing behaviour tests keep passing. Each shared fix gets a test that fails on today's code, measured in a browser where jsdom can't see it. Every changed screenshot is looked at.

## Not in this step

`CustomSection` cleanup, agent switcher label (TASK-1360), wording changes elsewhere, and the smaller faults (duplicate "Files" title, raw agent ids, back link capital letter). Those become board cards.

## For Vinay to decide

- **"Disconnect" or "Remove from Slack"** for one agent's bot? Admin says the first, agent settings the second. Proposed: "Remove from Slack", because it says what happens.
- **Phone tables as blocks**, rather than tables that scroll sideways? Proposed: blocks.
