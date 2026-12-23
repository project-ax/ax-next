# Merge duplicate UI: plan

**Goal:** fix four shared gaps in `@project-ax/ui`, then merge the duplicate Slack dialogs.
**Spec:** `docs/superpowers/specs/2026-12-23-merge-duplicate-ui-design.md`

## Global constraints

- App pages carry no classes. Styling changes go in `packages/ui` or `packages/channel-web/src/composites`.
- After a package change: `pnpm --filter @project-ax/ui gen` and `build`.
- A pasted Slack token is never in React state, never shown, and cleared before the request goes.
- Every changed screenshot is looked at.

## Review focus

1. A long name another person wrote, in a column that doesn't grow: it wraps (`wrap: true`), so it can't push the table wide.
2. A table on a phone still reads as a table to a screen reader (roles are written out, because `display: block` drops them).
3. A dialog whose only control is a link still gets focus.
4. A row with nothing to show in `below` gains no gap.
5. A stale refusal in each merged Slack dialog closes it and reads the page again.

## PR 1: shared parts

- [ ] `DataTable`: `wrap?: boolean` on a column; other cells keep their words on one line. Browser test: beside a growing column, a two-word cell is one line tall.
- [ ] `DataTable` short of its own room (560px, or 800px with `stack="wide"`): rows are blocks, labelled from `data-label`. Browser test: nothing scrolls sideways at 390px and the table, row and cell roles are still there.
- [ ] `ListRow`: `below` gets the row's side padding; `GrantScope` drops its own. Browser test: the title and `below` start at the same x.
- [ ] `DialogShell`: `initialFocus="body"` skips links. Unit tests: a link before a field; only a link.
- [ ] `ConnectorDirectory`: results fill the column. Remove its known problem.
- [ ] `StorageTab`: "Everyone's storage" once.
- [ ] Screenshots, full checks, review.

## PR 2: Slack dialogs (`packages/channel-web/src/components/slack/`)

- [ ] `BotRenameDialog({ open, onOpenChange, current, description, rename, errorCopy, isStale, onRenamed, onStale })`, used by `SlackTab` and `AgentSlackBotChanges`.
- [ ] `TokenReplaceDialog`, from `BotTokenReplaceDialog` plus `title`, `description` and `steps`; `SlackTab`'s own form goes.
- [ ] `BotRemoveDialog`, used by `SlackBotsCard` and `AgentSlackBot`; "Remove from Slack" in both.
- [ ] Token steps in one file (TASK-1349).
- [ ] Screenshots, full checks, review.
