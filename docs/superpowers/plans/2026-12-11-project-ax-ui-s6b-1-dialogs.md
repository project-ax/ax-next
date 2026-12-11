# `@project-ax/ui` S6b-1 — Dialogs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the package `FormDialog` on an internal dialog shell that `ConfirmAction` also moves onto. Then move every small create, edit, picker and view dialog onto `FormDialog`, and every plain confirm onto `ConfirmAction`. No caller keeps busy, error or close-blocking state just to drive a dialog.

**User directive (verbatim). Every reviewer and every walk reads it first, and the PR body quotes it:**

> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

**Architecture:**

- **One shell, two components.** `packages/ui/src/internal/DialogShell.tsx` holds what both dialogs do: the Radix root, the trigger, the overlay, the width, the title and description, the scrolling body, the failure `Notice`, the request lifecycle and focus. `ConfirmAction` keeps its API, gains a body (`children`) and a quiet failure, and keeps every existing test green. `FormDialog` is the shell plus a `<form>` and a `FormActions` footer, or one close button when it's view-only.
- **The dialog owns the request.** `onSubmit` resolves to close and throws to show `errorMessage(err)`. It returns `'keep-open'` to stay open with no `Notice`, because a field already shows the error. While a request is in flight the body is locked (a native `fieldset disabled`), Escape and the overlay do nothing, and Cancel is disabled.
- **Focus.** On close, focus goes back to the opener, unless something else already took it. Then `onClosed` runs. After a failure, focus goes to the first invalid field. If none is invalid, it goes to `failureFocus`, or else back to where the person submitted from.
- **Field state is per opening.** Callers mount the dialog component only while it's open, or reset in the handler that opens it. The package dialog has no exit animation, so mounting per opening costs nothing. That is also why the exit-animation workarounds in NewConnectorChooser, AppLinkCodeDialog and ArtifactOwnerMenu go.

**Tech Stack:** React 19 (`ref` is a prop). TypeScript with `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `verbatimModuleSyntax`. Tailwind 3.4 with the restricted `ax-` preset. `@radix-ui/react-dialog` 1.1.15 (already a package dependency; channel-web resolves the same single copy, so package and shadcn dialogs nest). Vitest and Testing Library. Storybook, axe and Playwright screenshots in Docker. ESLint bulk suppressions and the CI ratchet.

**Spec:**

- `docs/superpowers/specs/2026-12-11-project-ax-ui-s6b-editing-design.md` — the approved S6b design (four PRs; S6b-1 at `:74-91`; binding decisions; "Left to each PR's plan" at `:124-133`).
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` — §5.4 (`ConfirmAction`, `FormDialog`, `Form + FormActions` rows), §6.2 #7, §6.3 rules 4, 5 and 6.
- `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:50` — the S6b row.
- `docs/superpowers/plans/2026-12-09-project-ax-ui-s7b-consent-activity.md` — S7b-4/S7b-5 file ownership, and Appendix B (the PR body template).
- Decisions: `.claude/memory/decisions/2026-12-11-S6B1-1.md` (this card), `2026-12-05-S6A-2.md` (FormActions' exact shape; footers left for S6b), `2026-12-11-S7b-3.md`.
- Census: 33 dialogs on `67dc085bb`. The table below has every one of them.

**Base:** branch `design/project-ax-ui-s6b`, worktree `/Users/vpulim/dev/ai/ax-next-ui-s6b`, cut from `origin/main` `67dc085bb` (S7b-3 merged as #1315). `.ax-ds-task` (contents `S6b`) is in the worktree root.

---

## The brief's questions, answered from the code

| Question | Answer |
|---|---|
| How does a caller show a field-level error? | It keeps the field's error (legit field state), sets it in its own `catch`, and returns `'keep-open'`. The dialog stays open with no `Notice` and focuses the first `aria-invalid` control. Six callers: SlackTab Rename and Replace token, SlackBotRequests Approve, BotTokenReplaceDialog, AgentSlackBotChanges Rename, ArtifactOwnerMenu rename. |
| "Keep open without an error"? | The same `'keep-open'`. |
| A failure that closes the dialog (the page shows it)? | `onSubmit`/`onConfirm` catches, sets the page's own state, and resolves. SaveImpactDialog's page Notice and WebhookAddressFields' "never retry blindly" reload Notice both keep working this way. |
| "Stay busy while we navigate away" (SlackBotRequests → Slack)? | After `goToSlack(url)`, `onSubmit` returns `new Promise<never>(() => {})`. The dialog stays busy until the page unloads, as it does today. |
| A dialog that hands off after it closes (NewConnectorChooser opens the editor; MemoryFixDialog lands on the outcome; Reconnect lands on the saved notice)? | `onClosed`. It runs after close, once focus has gone back. The chooser needs that order: the editor records the restored opener as its own. A timer count can't promise it. |
| TaskDeleteDialog's three buttons? | `ConfirmAction` (danger): Cancel, then "Delete task". "Pause instead" moves into the body (`children`) with its hint. The choice stays, so follow-up `:12`'s product sign-off isn't needed. The 401 sentence stays in the quiet register (`{ tone: 'info' }`, role `status`). The request id and the 409 re-read are unchanged. |
| AddOwnerDialog's two steps? | One controlled `FormDialog` whose props change with the step. Step 1 is view-only: the picker, plus `closeLabel` "Cancel". Step 2 is submit mode: title `confirmTitle`, description `consequences` (so it is still what the dialog announces), and submit "Add owner". Nothing is written before "Add owner". |
| BundleReviewDialog's three buttons? | `FormDialog` `lg`. Approve is the submit, disabled until the diff has loaded with no load error (the review gate). Reject is a `ConfirmAction` (trigger, danger) in the body: it's destructive, so it asks first (rule 5). Cancel is FormActions' Cancel. |
| View dialogs? | View-only `FormDialog` (`closeLabel`): ShareLinkDialog "Done", AppLinkCodeDialog "Done", AgentConnectors' sign-in "Cancel" (it had only the X). |
| ShareConfirmDialog? | **Not in S6b-1.** It isn't exactly confirm + cancel: a fail-closed read gates Share, and it has a third button. Its busy and error belong to AudienceDialog (S6b-3), which also drives its own footer with them. It moves with AudienceDialog in S6b-3. |
| CredentialSlotRow's sheet? | A `FormDialog` `md`. `CredentialSlotForm.tsx` becomes `CredentialSlotDialog.tsx` (the dialog, mounted per opening). Its busy and error go. The nested "Remove key" `ConfirmAction` stays in the body. |
| Which `ConfirmAction` props are new? | `children` (SaveImpactDialog, SkillInstallConsentDialog, TaskDeleteDialog), and an `errorMessage` that may return `{ message, tone: 'info' }` (TaskDeleteDialog's 401, and TaskNotes' ended session). Nothing else: no secondary action, no disabled confirm, no `onClosed`. |
| Trigger mode? | `FormDialog` has it, as the brief asks. No S6b-1 caller uses it: every form here needs per-opening field reset, which controlled mode gives. It is the shell's trigger path, which ConfirmAction's trigger callers already run. |
| Widths? | `sm` = `narrow` 360: one short field. `md` = `form` 480: the default, for several fields, instructions, a picker, a token. `lg` = `content` 680: reading-heavy content. Per-dialog sizes are in the table below. |

## What exists today, and what replaces it

Line numbers are on `67dc085bb`. Paths are under `packages/channel-web/src/components/`.

| # | Dialog | Today | Becomes | Size | Task |
|---|---|---|---|---|---|
| 1 | `admin/SaveImpactDialog.tsx:31` (ModelsTab) | confirm + impact list; Go back / Save and move them | `ConfirmAction` controlled, `tone="neutral"`, list in `children`; failure still on the page | narrow | 2 |
| 2 | `routines/WebhookAddressFields.tsx:68` | confirm; Keep address / Replace address | `ConfirmAction` controlled, danger (old addresses stop working); failure closes it and shows the reload Notice, as today | narrow | 2 |
| 3 | `settings/SkillInstallConsentDialog.tsx:80` (SkillsAppStore) | consent + details; own installing/error | `ConfirmAction` controlled, neutral, details in `children` | narrow | 2 |
| 4 | `settings/SkillsAppStore.tsx:951` "Submit to workspace?" | confirm; failure on the page | `ConfirmAction` controlled, neutral; failure inside the dialog (§6.2 #7) | narrow | 2 |
| 5 | `workspace/TaskOptions.tsx:157` TaskDeleteDialog (TaskPage) | Cancel / Pause instead / Delete task | `ConfirmAction`, "Pause instead" in `children` | narrow | 3 |
| 6 | `workspace/TaskNotes.tsx` (already `ConfirmAction`) | ended session drawn as a danger alert | `{ message: HTTP_SESSION_ENDED, tone: 'info' }` | — | 3 |
| 7 | `admin/SlackTab.tsx:516` RenameDialog | form, field error | `FormDialog`, `'keep-open'` | sm | 4 |
| 8 | `admin/SlackTab.tsx:646` ReplaceTokenDialog | form, write-only token | `FormDialog`, `failureFocus` | md | 4 |
| 9 | `admin/SlackBotRequests.tsx:207` ApproveDialog | form, reveal, busy while navigating | `FormDialog` | md | 4 |
| 10 | `slack/BotTokenReplaceDialog.tsx:80` (SlackBotsCard, AgentSlackBotChanges' Reconnect) | form, write-only token, `onCloseAutoFocus` prop | `FormDialog`, `failureFocus`, `onClosed` prop | md | 4 |
| 11 | `workspace/AgentSlackBotChanges.tsx:132` Rename | form, `useBusyDialog` | `FormDialog` | sm | 4 |
| 12 | `workspace/AgentSlackBotChanges.tsx:246` Picture | form, FilePicker | `FormDialog` | md | 4 |
| 13 | `admin/PauseAgentsDialog.tsx:89` (UsageTab) | form; busy and error in UsageTab | `FormDialog` `intent="danger"` | sm | 5 |
| 14 | `admin/BundleReviewDialog.tsx:101` (AwaitingReviewSection) | view + Cancel / Reject / Approve | `FormDialog`; Reject is a `ConfirmAction` in the body | lg | 5 |
| 15 | `settings/SiteAgentsDialog.tsx:95` (AllowedSitesPanel) | form, hand-built footer | `FormDialog` | md | 5 |
| 16 | `settings/NewConnectorChooser.tsx:72` (settings ConnectorsTab) | picker; exit-animation hand-off | `FormDialog`, `onClosed` hand-off | md | 5 |
| 17 | `credentials/CredentialSlotRow.tsx:73` Sheet + `CredentialSlotForm` | sheet form | `FormDialog` via `CredentialSlotDialog` | md | 6 |
| 18 | `workspace/AddKeyDialog.tsx:123` (AddConnector, AgentKeyDialog) | form + loading states | `FormDialog` | md | 6 |
| 19 | `workspace/ApprovalCard.tsx:328` Edit first | form | `FormDialog` | md | 7 |
| 20 | `workspace/MemoryCorrection.tsx:246` MemoryFixDialog (FactsMemory, MemoryUsedChip, LearnedInChat) | form; lands on the outcome | `FormDialog`, `onClosed={land.landNow}`; **props unchanged** | md | 7 |
| 21 | `workspace/AgentConnectors.tsx:354` sign-in | view, X only | view-only `FormDialog`, "Cancel" | md | 7 |
| 22 | `workspace/ShareLinkDialog.tsx:30` (ArtifactOwnerMenu, ArtifactViewer) | view, Done | view-only `FormDialog` | md | 8 |
| 23 | `workspace/AppLinkCodeDialog.tsx:56` (AgentApps) | view, Done, held through the exit animation | view-only `FormDialog`; no `useHeldThroughClose` | md | 8 |
| 24 | `workspace/ArtifactOwnerMenu.tsx:157` rename | form, field error | `FormDialog`, `'keep-open'` | sm | 8 |
| 25 | `workspace/SidebarChats.tsx:220` rename | form | `FormDialog` | sm | 8 |
| 26 | `workspace/AddOwnerDialog.tsx:93` (AgentOwners) | picker, then confirm | one `FormDialog`, two steps | md | 8 |

### Not in S6b-1

- **S6b-3** (big editors and host dialogs, still on the shadcn `Dialog`): `admin/AuthoredSkillsSection.tsx:115` PromoteDialog, `admin/DefaultRoutinesSection.tsx:146` and `:193`, `routines/RoutinesList.tsx:407`, `settings/ConnectorEditDialog.tsx:145`, `settings/LegacyConnectorEditDialog.tsx:948`, `settings/RemoteMcpConnectorForm.tsx:726`, `settings/SkillsAppStore.tsx:885` (the editor), `workspace/AppGrantEditor.tsx:93`, `workspace/AudienceDialog.tsx:235`, `workspace/ShareConfirmDialog.tsx:149` (see above), `workspace/TaskDialog.tsx:38`.
- **S6b-2:** `admin/AuthProvidersTab.tsx:208` (Sheet), `settings/SettingsLayout.tsx:30` (`SheetRow`), and ModelsTab's save bar. S6b-1 touches ModelsTab only to wire SaveImpactDialog.
- **S6b-4:** popovers and collapsibles.
- **Left for its owner (S7b-5):** `workspace/ConnectorsTab.tsx:231`, the view-only "Everything X can do" dialog. It becomes a view-only `FormDialog` when S7b-5 is done with that file. `LearnedInChat` (S7b-5) opens MemoryFixDialog, so MemoryFixDialog's props must not change.
- **Stays:** `workspace/AgentView.tsx:2321`, the navigation rail Sheet (S5b-2b kept it below `lg`). `admin/SlackTab.tsx:379` DisconnectDialog, which is already a `ConfirmAction`.
- **No lint change.** No `dialog`/`sheet` ban yet. No shadcn module empties: `dialog`, `sheet`, `spinner` (AudienceDialog, ShareConfirmDialog), `use-opener-restore` and `workspace/use-held-through-close.ts` (AppGrantEditor) all keep callers. Task 9 checks this again.

### YAGNI pass: every new API, and its callers in this PR

| New API | Callers in S6b-1 | Why it stays |
|---|---|---|
| `FormDialog` submit mode | rows 7–20, 24–26 | the card |
| view-only mode (`closeLabel`) | ShareLinkDialog, AppLinkCodeDialog, the sign-in, AddOwner step 1 | four callers |
| trigger mode | none | The brief asks for it. It is the shell's existing trigger path (ConfirmAction's trigger callers run it), and FormDialog only forwards the prop. Unit test + story. |
| `'keep-open'` | six callers (above) | field errors |
| `failureFocus` | SlackTab Replace token, BotTokenReplaceDialog | Both clear the token before the request, so after any failure the next step is pasting it again |
| `onClosed` | NewConnectorChooser, MemoryFixDialog, BotTokenReplaceDialog (Reconnect) | a hand-off that must run after focus returns |
| `submitDisabled` | most forms | gating |
| `intent: 'danger'` | PauseAgentsDialog | forwards FormActions' existing prop; Pause is a danger action |
| ConfirmAction `children` | SaveImpactDialog, SkillInstallConsentDialog, TaskDeleteDialog | three callers |
| `DialogFailure` `{ tone: 'info' }` | TaskDeleteDialog (401), TaskNotes (expired) | two callers; `lib/read-register.ts`: "`expired` → `default`, ALWAYS" |
| preset `maxHeight.dialog` | the shell | "the body scrolls inside the viewport" |
| **Not added** | — | ConfirmAction secondary action, disabled confirm and `onClosed`; an X close button; the `iconOnly`-without-`icon` type fix (follow-up `:34` stays open) |

## Global Constraints

- **Process.**
  - Every `file:line` here is on `67dc085bb`. Once an earlier task has edited a file, find the code by its name.
  - `pnpm install` is done; run it again after any merge that changes `pnpm-lock.yaml`.
  - Put `--filter` before the script name.
  - Run `pnpm --filter @project-ax/ui build` before any channel-web test.
  - Every channel-web test run also runs `pnpm --filter @ax/channel-web exec tsc -b`, because channel-web's tsc covers its tests.
  - After any `ax-` class change in `packages/ui`, run `pnpm --filter @project-ax/ui gen`, then the cascade guard: `pnpm --filter @ax/channel-web exec vitest run src/__tests__/composites-css.test.ts`.
  - **Docker:** `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock` for `stories:update` and for the full suite.
  - **Lint one file without its frozen suppressions** (to prove a moved file adds nothing):

    ```bash
    empty=$(mktemp -t s6b1-supp).json && echo '{}' > "$empty"
    npx eslint --suppressions-location "$empty" <files> | grep -c "ax-ui/"
    ```

    The count must not go up for any file a task touches.
- **Suppressions.**
  - After removing violations, run `pnpm lint:ui:prune` and stage `eslint-suppressions.json`. Never hand-edit it, and never run `lint:ui:suppress`.
  - After a merge from main: `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs origin/main` prints `ok`.
- **Rebase check,** before Task 2, before Task 9 and before the PR:

  ```bash
  git fetch origin
  git log --oneline HEAD..origin/main
  git branch -r --list 'origin/design/project-ax-ui-*'
  ```

  If `origin/main` moved, run `git merge origin/main` once and keep both sides of every hunk. Then regenerate `packages/ui/ui.css` with `gen` and the suppressions from origin/main, and rerun the finished tasks' suites.

  Files that S7b-4, S7b-5 or S6b-2 may also edit:
  - `packages/ui/src/index.ts` (union the exports);
  - the import lines of `props.test-d.ts` and `ssr.test.tsx` (union them);
  - `ui.css` and `eslint-suppressions.json`;
  - roadmap rows;
  - `CLAUDE.md:154`;
  - the follow-ups doc;
  - (S6b-2) `admin/ModelsTab.tsx`.
- **Files this PR must not touch.**
  - **S7b-4/S7b-5's:** `bits.tsx`, `ConnectorToolPermissions`, `TodayTaskGroup`, `TaskUpdates`, `TasksPage`, `workspace/ConnectorsTab.tsx`, `ModelCatalogPane`, `LearnedInChat`, `GrantRow`, the thread grants region, the composer notes and announcer, `NoteBox`, the read-only Slack note, and `TodayView`.
  - **S6b-3's** editors and `AudienceDialog`/`ShareConfirmDialog`.
  - In **`ModelsTab`**, only the SaveImpactDialog wiring.
- **Package rules.**
  - No `className`, `style` or `as` prop, and `renderToString` output has no `style=`.
  - Titles, descriptions and errors are text nodes, never an `aria-label` or `title`.
  - Every new export joins `ssr.test.tsx`, and every new prop joins `props.test-d.ts`.
  - The only arbitrary sizes are named preset keys.
- **Migration rules (function over look).**
  - Keep the request logic, gating, copy constants, field order, accessible names and focus targets.
  - Cancel is "Cancel" (rule 5; FormActions and ConfirmAction both fix it).
  - The X close button goes. Escape, the overlay, Cancel and Done remain.
  - Widths are `sm|md|lg` only.
  - A thrown message is shown only where the caller showed it before.
  - **Busy and error state in a caller that only feeds the dialog is a review finding.** Field errors, load state, the open state of a controlled dialog, and page state shown outside the dialog are legit.
  - Per-opening field state: either mount the dialog component only while it's open (`if (!open) return null`, or `{open && …}` in the parent), or reset it in the opener.
- **Security.**
  - No new dependency.
  - Task 9 walks the `security-checklist` over the whole diff (untrusted bundle bytes and descriptions; write-only Slack tokens; API keys; the one-time app link code; the owner grant; a relayed untrusted host).
  - No regex lookbehind (`no-lookbehind.test.ts`).

## Review Focus

1. **A request that settles after its dialog was closed by the parent, or unmounted** (SlackBotRequests' stale path, every dialog mounted per opening, TaskDelete navigating away). Expected: nothing reopens, a newer opening isn't closed, no stale error shows on reopen, and nothing warns. Tests: Task 1 `a settle from an earlier opening is ignored` and `unmounted while pending, a late settle calls nothing`; Task 4 `stale: closes once, onStale once, a reopen shows no error`.
2. **Two submits in one breath:** Enter twice, Enter then a click, or a double click. Expected: one request. Tests: Task 1 `Enter twice in a field submits once`; Task 3 `a second press while the delete is in flight sends nothing`.
3. **Where focus lands after a failure.** Expected:
   - a field error lands on that field;
   - a `Notice` failure returns the person to where they submitted from;
   - the token dialogs land on the emptied token field.

   Tests: Task 1 (`'keep-open' focuses the first aria-invalid field`, `a failure puts focus back in the field the person submitted from`, `failureFocus takes focus…`); Task 4 `after any failure the emptied token field has focus` (both token dialogs).
4. **Closing a dialog that was opened from a menu, or when something else moved focus first.** Expected: Cancel, Escape and success return focus to the menu trigger, and a focus move that happened before the restore stands (TaskPage's Pause instead → Resume, the memory landing, the Reconnect saved notice). Tests: Task 1 `focus that moved elsewhere before the restore stays there`; Task 3's TaskPage tests stay green; Task 8 `Rename from More actions: Cancel returns focus to More actions`.
5. **Long content on a 390px phone** (the bundle diff, a long impact list, the Slack instructions). Expected: the title and the buttons stay on screen, the body scrolls, and the body is a Tab stop only while it overflows. Tests: Task 1's `LongBody` story (`phone`, axe) and `the body is a Tab stop only while it overflows`.

## Accessibility contract

| Behaviour | Owner | Test (Task 1 unless noted) |
|---|---|---|
| The dialog is named by its title and described by its description. With no description there is no `aria-describedby`. | shell | `opens with the title as its name…`, `without a description…` |
| Initial focus: ConfirmAction → Cancel, even with a control in its body. FormDialog → the first focusable in the body. | shell | `initial focus is the first field`, `initial focus stays on Cancel…` |
| While pending: Escape and the overlay do nothing, Cancel is disabled, the submit is busy but focusable, the body is disabled, and focus moves to the submit if it was in the body. | shell | `while pending: …`, `pending parks focus on submit…` |
| A failure is a danger `Notice` (`role=alert`). A quiet failure is an info `Notice` (`role=status`). The default copy is "That didn't work. Try again.", never the thrown message. | shell | `reject shows errorMessage(err)…`, `{ tone: "info" } draws role=status` |
| On close, focus returns to the opener unless something else already holds it. Then `onClosed` runs. | shell | `onClosed runs after close…`, `focus that moved elsewhere…` |
| The scrolling body is a Tab stop only while it overflows (`useTabStopWhileScrolling('y')`). | shell | `the body is a Tab stop only while it overflows` |
| No X button. Close with Cancel, Done, Escape or the overlay. | shell | `the only buttons are Cancel and the submit` |

---

### Task 1: The dialog shell, `FormDialog`, and `ConfirmAction` on the shell [tier: sensitive]

**Files:**
- Create: `packages/ui/src/internal/DialogShell.tsx`, `packages/ui/src/components/FormDialog.tsx`, `packages/ui/src/components/FormDialog.stories.tsx`, `packages/ui/src/__tests__/form-dialog.test.tsx`
- Modify: `packages/ui/src/components/ConfirmAction.tsx`, `ConfirmAction.stories.tsx`, `packages/ui/src/__tests__/confirm-action.test.tsx`, `props.test-d.ts`, `ssr.test.tsx`, `packages/ui/src/tailwind/preset.ts` (the `maxHeight` extend and its comment block above `extend`), `packages/ui/src/index.ts`, `packages/ui/src/internal/FieldsetFrame.tsx` (export its `FIELDSET` reset rather than copying it)
- Generated: `packages/ui/ui.css`, `packages/ui/stories-test/` screenshots

**Interfaces:**
- Produces (public, exported from `index.ts` next to `ConfirmAction`):

  ```ts
  export type DialogFailure = string | { message: string; tone: 'info' };
  export type FormDialogSize = 'sm' | 'md' | 'lg';          // narrow 360 / form 480 / content 680
  export type FormDialogTrigger = ConfirmActionTrigger;      // one internal type, two names

  interface FormDialogBase {
    title: string;
    description?: string;
    size: FormDialogSize;
    children: ReactNode;
    /** After close, once focus has gone back to the opener (or stayed where something else put it). */
    onClosed?: () => void;
  }
  interface FormDialogSubmitMode {
    submitLabel: string;
    /** Resolve: close. Throw: show errorMessage(err), stay open. 'keep-open': stay open, no Notice. */
    onSubmit: () => Promise<void | 'keep-open'> | void | 'keep-open';
    intent?: 'primary' | 'danger';
    submitDisabled?: boolean;
    errorMessage?: (err: unknown) => DialogFailure;
    /** After a failure with no invalid field. Default: back where the person submitted from. */
    failureFocus?: RefObject<HTMLElement | null>;
    closeLabel?: never;
  }
  interface FormDialogViewMode {
    closeLabel: string;
    submitLabel?: never; onSubmit?: never; intent?: never;
    submitDisabled?: never; errorMessage?: never; failureFocus?: never;
  }
  type FormDialogOpening =
    | { trigger: FormDialogTrigger; open?: never; onOpenChange?: never }
    | { open: boolean; onOpenChange: (open: boolean) => void; trigger?: never };
  export type FormDialogProps = FormDialogBase & (FormDialogSubmitMode | FormDialogViewMode) & FormDialogOpening;
  export function FormDialog(props: FormDialogProps): JSX.Element;
  ```

  `ConfirmAction` keeps every existing prop. It adds `children?: ReactNode` (the body, between the description and the buttons), and its `errorMessage` becomes `(err: unknown) => DialogFailure`.
- Produces (internal): `DialogShell` and its request hook in `internal/DialogShell.tsx`. They own:
  - the Radix root, trigger, portal and overlay (`OVERLAY` unchanged);
  - the content: `ax-max-w-narrow|form|content`, `ax-max-h-dialog`, a flex column;
  - the title (pinned), and a scrolling region holding the description, then the body inside the `FIELDSET` reset with `disabled={pending}`;
  - the failure `Notice`, pinned above the footer, and the footer slot;
  - in FormDialog's submit mode, one `<form>` around the scrolling region, the failure and the footer (the title stays outside it), so Enter in a single-line field submits through the footer's submit button;
  - the lifecycle: open state in both modes; a synchronous pending guard; an opening id, so a settle from an earlier opening is ignored; the error cleared on close and on the next submit; an `errorMessage` that throws falls back to the default copy;
  - focus: capture the opener (trigger mode: the trigger; controlled: `document.activeElement` at open); on close, refocus it only if `document.activeElement` is `body`, `null`, disconnected or inside the closed content, then call `onClosed`; `initialFocus` (ConfirmAction passes its Cancel); park focus on the primary button while pending if it was inside the body; after a failure, the first `[aria-invalid="true"]` in the body, then `failureFocus`, then the element focused at submit if it is still connected and enabled.
  - The title and description break long words: a person's name, a host or a skill id can be one long token.
- Preset: `maxHeight: { dialog: \`calc(100dvh - 2 * ${v('space-md')})\` }` (the overlay's `ax-p-md` on both sides).

- [ ] **Step 1: Write the failing tests.**
  - **`form-dialog.test.tsx`.** Mirror `confirm-action.test.tsx`'s setup (ResizeObserver stub, an opener button named "Row actions"). Each `it` asserts exactly what its name says:
    - `opens with the title as its name and the description as its description`
    - `without a description, the dialog has no aria-describedby`
    - `size maps to the width tokens` — sm → `ax-max-w-narrow`, md → `ax-max-w-form`, lg → `ax-max-w-content` on the `dialog` element
    - `initial focus is the first field`
    - `Enter in a single-line field submits once`
    - `Enter twice in a field submits once`, and `a same-tick second submit is a no-op`
    - `while pending: Escape and an overlay click do nothing, Cancel is disabled, submit is busy, and the fields are disabled`
    - `pending parks focus on submit, and a failure puts focus back in the field the person submitted from`
    - `resolve closes, calls onOpenChange(false) once, and returns focus to the opener`
    - `reject shows errorMessage(err) as role=alert and stays open` and `the default copy is "That didn't work. Try again." and never the thrown message`
    - `errorMessage returning { message, tone: "info" } draws role=status, not alert`
    - `an errorMessage that throws shows the default copy`
    - `'keep-open' stays open with no Notice and focuses the first aria-invalid field`
    - `failureFocus takes focus after a thrown failure when no field is invalid`
    - `submitDisabled disables submit, and Enter does not submit`
    - `the error clears on close and on the next submit`
    - `a settle from an earlier opening is ignored` — the parent closes mid-request, reopens, and the old request rejects: still open, not busy, no Notice
    - `unmounted while pending, a late settle calls nothing` — no `onOpenChange`, no `onClosed`
    - `view-only: one button named closeLabel closes it; there is no form, and Enter in a field submits nothing`
    - `trigger mode: the trigger opens it, and Cancel returns focus to the trigger`
    - `onClosed runs after close, with focus already on the opener`
    - `focus that moved elsewhere before the restore stays there`
    - `the body is a Tab stop only while it overflows` — stub `scrollHeight`/`clientHeight` as the `CodeBlock` tests do
    - `the only buttons are Cancel and the submit`
  - **`confirm-action.test.tsx`** (every existing test stays as it is):
    - `children render between the description and the buttons, and are disabled while pending`
    - `initial focus stays on Cancel when the body has a control`
    - `errorMessage { tone: "info" } draws role=status`
    - `a parent close mid-request, then a reject, leaves no stale error on reopen`
    - `a throwing errorMessage shows the default copy`
    - `focus that moved elsewhere before the restore stays there`
  - **`props.test-d.ts`** (add `FormDialog` to the import line).
    - Accepted: submit + controlled; view-only + trigger; `onSubmit: async () => 'keep-open'`; `errorMessage: () => ({ message: 'x', tone: 'info' })`; ConfirmAction with `children` and the same `errorMessage`.
    - `@ts-expect-error`: `trigger` with `open`; `submitLabel` without `onSubmit`; `closeLabel` with `submitLabel`; missing `size`; `size="xl"`; `intent="secondary"`; `className`; `{ message, tone: 'danger' }`; `failureFocus` in view-only.
  - **`ssr.test.tsx`** (add `FormDialog` to the import line): a trigger-mode FormDialog and a controlled `open={false}` FormDialog render with no `style=`, and the first contains the trigger's label.
- [ ] **Step 2: Run them, and see them fail.** `pnpm --filter @project-ax/ui exec vitest run src/__tests__/form-dialog.test.tsx src/__tests__/confirm-action.test.tsx` fails on the missing export and the new cases. The old ConfirmAction cases pass.
- [ ] **Step 3: Implement** the shell, ConfirmAction on it, FormDialog, the preset key and the exports.
  - `FormDialogView` stays an internal export from `FormDialog.tsx` for stories, like `ConfirmActionView`.
  - The view-only close button is a package `Button intent="secondary"`, right-aligned like FormActions.
  - Submit mode's footer is `FormActions` (`submitLabel`, `intent`, `busy`, `disabled={submitDisabled}`, `onCancel`).
- [ ] **Step 4: Stories.**
  - `FormDialog.stories.tsx`:
    - `Form` (md, controlled open, a TextField and a TextArea);
    - `BusyAndError` (via `FormDialogView`);
    - `ViewOnly` (sm, "Done", a read-only TextField);
    - `LongBody` (lg, a body taller than the viewport and a title with one long unbroken name; tagged `phone`);
    - `Trigger` (closed).
  - `ConfirmAction.stories.tsx` gains `WithBody`: a hint `Text` and a secondary `Button`, like TaskDelete's.
  - Every open story gets the `opens` tag, like ConfirmAction's.
- [ ] **Step 5: Verify.**

  ```bash
  pnpm --filter @project-ax/ui gen
  pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck && pnpm --filter @project-ax/ui build
  pnpm --filter @ax/channel-web exec vitest run src/__tests__/composites-css.test.ts
  pnpm --filter @ax/channel-web test && pnpm --filter @ax/channel-web exec tsc -b   # ConfirmAction's 29 callers
  ```

  All pass. No channel-web test is edited in this task.
- [ ] **Step 6: Story snapshots, once.** This is the PR's only package change. These are the package's own Storybook baselines under `packages/ui/stories-test/`, which CI compares. They are not the controller's before/after walk screenshots, which never go in the repo.

  ```bash
  DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock timeout 3600 pnpm --filter @project-ax/ui stories:update
  ```

  - It takes about 30–40 minutes; run it in the background.
  - Afterwards: new FormDialog screenshots, the new `WithBody`, and ConfirmAction screenshots changed only by the shell's layout (the description now sits in the scrolling region). Every story is axe-clean.
  - Anything else changed: stop and find out why.
  - Exit 1 with all screenshots written can be a late behaviour-test timeout. Rerun once before debugging.
- [ ] **Step 7: Commit:** `feat(ui): FormDialog and ConfirmAction on one dialog shell; ConfirmAction takes a body and quiet failures (S6b-1)`.

### Task 2: Plain confirms onto `ConfirmAction` [tier: integration]

**Files:**
- Modify: `admin/SaveImpactDialog.tsx`, `admin/ModelsTab.tsx` (the SaveImpactDialog wiring only), `routines/WebhookAddressFields.tsx`, `settings/SkillInstallConsentDialog.tsx`, `settings/SkillsAppStore.tsx` (the Submit confirm and the SkillInstallConsentDialog wiring)
- Test: `admin/__tests__/ModelsTab.test.tsx`, `settings/__tests__/SkillInstallConsentDialog.test.tsx`, `settings/__tests__/SkillsAppStore.test.tsx`, and the webhook test (`grep -rln "Replace this task" packages/channel-web/src --include=*.test.tsx`)

**Interfaces:**
- Consumes: `ConfirmAction` `children` and `DialogFailure` (Task 1).
- Produces: `SaveImpactDialog` props become `{ open: boolean; lines: ImpactLine[] | null; defaultLabel: string; onConfirm: () => Promise<void>; onCancel: () => void }` (`saving` goes). ModelsTab's `commit()` resolves on failure: it still shows its page Notice with "Reload and discard my changes". SkillInstallConsentDialog keeps its props and loses its `installing`/`error` state.

- [ ] **Step 1: Write the failing tests.**
  - ModelsTab:
    - `the impact confirm's Cancel closes it without saving` (was "Go back");
    - `Save and move them saves once`;
    - `a failed save closes the confirm and shows the page Notice with "Reload and discard my changes"`.
  - Webhook:
    - `Replace address: Cancel keeps the address`;
    - `confirming replaces once and says "Address replaced. Update the address in the other app."`;
    - `a failure closes the confirm and shows the reload Notice`;
    - `Escape while replacing does nothing`;
    - `onPendingChange gets true, then false`.
  - SkillInstallConsentDialog: `a failure shows err.message in the dialog, and Install retries`, and `Escape while installing does nothing`.
  - SkillsAppStore:
    - `Submit to workspace?: a failure shows inside the dialog, and Submit retries` (new behaviour);
    - `success shows the submitted result`.
  - Change any `{ name: 'Close' }` or "Go back"/"Keep address" query in these files to "Cancel" or Escape.
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **SaveImpactDialog** is a thin `ConfirmAction` wrapper: controlled, `tone="neutral"`, title `impactTitle(…)`, description `impactExplain(…)`, confirm "Save and move them". The impact lines go in `children` as package `Text` items in a `Stack` (no raw `<ul className>`).
  - **WebhookAddressFields:**
    - controlled `ConfirmAction` (danger, confirm "Replace address", the same title and description);
    - `onConfirm` calls `onPendingChange(true)`, and in `finally` `onPendingChange(false)`;
    - on success it sets the receiver and the notice; on failure it sets the reload state (`setReceiver(null); setFailed(true)`) and **resolves**;
    - the flight ref and `busy` go: ConfirmAction guards a second press;
    - the "Replace address" button keeps `disabled={disabled}`.
  - **SkillInstallConsentDialog:** controlled `ConfirmAction`, `tone="neutral"`, confirm "Install for {agent}"/"Install". The details (description, "Uses these services" badges, note) go in `children`. `errorMessage={(err) => (err instanceof Error ? err.message : String(err))}`. The `settings-dialog` class goes; the SkillsAppStore editor still uses the CSS.
  - **SkillsAppStore "Submit to workspace?":**
    - controlled `ConfirmAction`, `tone="neutral"`, `open={pendingShare !== null}`, confirm "Submit";
    - the description is a string that names the skill;
    - the same `errorMessage` as the file's other ConfirmActions;
    - `sharing` goes;
    - on success `shareResult` is set as today.
- [ ] **Step 4: Verify.**

  ```bash
  pnpm --filter @project-ax/ui build
  pnpm --filter @ax/channel-web exec vitest run src/components/admin src/components/settings src/components/routines
  pnpm --filter @ax/channel-web exec tsc -b
  pnpm lint:ui:prune && git add eslint-suppressions.json
  ```

  The lint-one-file count doesn't go up for any file you touched.
- [ ] **Step 5: Commit:** `refactor(channel-web): plain confirms on ConfirmAction — save impact, webhook replace, skill install, submit to workspace (S6b-1)`.

### Task 3: Task delete on `ConfirmAction`; ended sessions in the quiet register [tier: sensitive]

**Files:**
- Modify: `workspace/TaskOptions.tsx`, `workspace/TaskPage.tsx`, `workspace/TaskNotes.tsx`
- Test: `workspace/__tests__/TaskOptions.test.tsx`, `TaskPage.test.tsx`, `TaskNotes.test.tsx`

**Interfaces:**
- Consumes: `ConfirmAction` `children` and `DialogFailure`.
- Produces: `TaskDeleteDialog` loses its `onCloseAutoFocus` prop. Every other prop stays.

- [ ] **Step 1: Write the failing tests.**
  - TaskOptions:
    - `Pause instead sits in the body with its hint, and is disabled while the delete is in flight and while an unconfirmed request is open`;
    - `a second press while the delete is in flight sends nothing`.
  - The existing tests stay green:
    - 401 → `role="status"`, not `alert`;
    - the same request id after Cancel and reopening;
    - 409 → `onRefresh`;
    - reopen clears the failure;
    - dismiss blocked while busy.
  - TaskPage: "Cancel… hands focus back to the ⋯" and "Pause instead… leaves focus on Resume" stay green **unchanged**. That is the proof that the shell's restore rule replaces TaskPage's handler.
  - TaskNotes: `an ended session is said in the quiet register (role=status)`.
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **TaskDeleteDialog** becomes a controlled `ConfirmAction` (danger, confirm "Delete task"; the Trash2 icon goes). `children` (when `canPauseInstead`) hold:
    - the hint as package `Text`: "Just need it to stop for a while? Pause it instead.";
    - a package `Button` "Pause instead" (intent secondary, icon `Pause`), disabled while an unconfirmed request is open (the `operation` ref).
  - Its `onConfirm` keeps the request-id logic. On failure it throws a value `errorMessage` maps through `FAILURE_COPY`: `expired` → `{ message: HTTP_SESSION_ENDED, tone: 'info' }`, every other failure → its string. A 409 still calls `onRefresh()` first.
  - `onWriteSucceeded` always runs; `onDeleted` only if `alive`. The own busy and failure state go.
  - **TaskPage:** delete the `pausingInstead` ref and the `onCloseAutoFocus` handler. The ⋯ is the captured opener, and `useFocusAfterPress` moves focus to Resume after the pause whichever order the two run in.
  - **TaskNotes:** `CLEAR_FAILED.expired` becomes `{ message: HTTP_SESSION_ENDED, tone: 'info' }`. Type the record as `Record<ReadOutcome, DialogFailure>`.
  - Update TaskOptions' header comment where it describes the buttons.
- [ ] **Step 4: Verify.** Run the standard block from Task 2, with `vitest run src/components/workspace/__tests__/TaskOptions.test.tsx src/components/workspace/__tests__/TaskPage.test.tsx src/components/workspace/__tests__/TaskNotes.test.tsx`.
- [ ] **Step 5: Commit:** `refactor(channel-web): task delete on ConfirmAction with Pause instead in its body; ended sessions in the quiet register (S6b-1)`.

### Task 4: Slack dialogs onto `FormDialog` [tier: sensitive]

**Files:**
- Modify: `admin/SlackTab.tsx` (RenameDialog/Form, ReplaceTokenDialog/Form, and the card that opens them), `admin/SlackBotRequests.tsx` (ApproveDialog/Form), `slack/BotTokenReplaceDialog.tsx`, `workspace/AgentSlackBotChanges.tsx` (delete `useBusyDialog`; Rename, Picture, Reconnect), `workspace/AgentSlackBot.tsx` (`focusSavedNotice`), `admin/SlackBotsCard.tsx` (only if its wiring changes)
- Test: `admin/__tests__/SlackTab.test.tsx`, `SlackBotRequests.test.tsx`, `SlackBotsCard.test.tsx`, `slack/__tests__/BotTokenReplaceDialog.test.tsx`, `workspace/__tests__/AgentSlackBotChanges.test.tsx`, `AgentSlackBot.test.tsx`, `AgentSlackBotLifecycle.test.tsx`

**Interfaces:**
- Consumes: `FormDialog`, `'keep-open'`, `failureFocus`, `onClosed`.
- Produces: `BotTokenReplaceDialogProps.onCloseAutoFocus?: (event: Event) => void` becomes `onClosed?: () => void`. AgentSlackBot's `focusSavedNotice` becomes `() => savedNotice.current?.focus()`.

- [ ] **Step 1: Write the failing tests.**
  - `after any failure the emptied token field has focus` — SlackTab Replace token and BotTokenReplaceDialog, one field error and one `Notice` failure each.
  - `the token field is empty as soon as the request starts` — the write-only rule, both token dialogs.
  - Approve:
    - `after success the submit stays busy and Escape does nothing` (navigating to Slack);
    - `a refusal that says "paste a token" reveals the field, marks it invalid and focuses it`.
  - `stale: closes once, onStale once, a reopen shows no error` (SlackBotRequests and BotTokenReplaceDialog).
  - SlackTab:
    - `public-origin-not-https shows in the dialog and doesn't re-read`;
    - `state changed: the dialog closes and the tab re-reads`.
  - Reconnect: `a successful reconnect puts focus on the saved notice`.
  - Change `{ name: 'Close' }` queries to Cancel or Escape.
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.** Every dialog here is a controlled `FormDialog`, and its component mounts per opening (`if (!open) return null`).
  - **Sizes:** SlackTab Rename and AgentSlackBotChanges Rename `sm`. Replace token, Approve, BotTokenReplaceDialog and Picture `md`.
  - **Pattern** for each `onSubmit`:
    - read the token and clear the field first, as today;
    - `await` the request, then call the success callback;
    - in `catch`, keep today's order:
      - `public-origin-not-https` → rethrow (a `Notice`);
      - every outcome that closes the dialog today (state changed, stale, AgentSlackBotChanges' `onTokenDead`) → call its callback and **return**, so the dialog closes;
      - a field error → set it and return `'keep-open'`;
      - anything else → rethrow;
    - `errorMessage` maps through the copy function each form uses today: `slackErrorCopy(err).message`, or the `errorCopy` prop's `.message` in BotTokenReplaceDialog.
  - **Token dialogs** pass `failureFocus={inputRef}`. Delete their own focus effects: the shell does it now.
  - **Approve:** after `goToSlack(installUrl)`, return `new Promise<never>(() => {})`. `revealed` and the field error stay caller state.
  - **Picture:** `submitDisabled={typeof png !== 'string'}`. The bad-picture `Notice` stays caller state (it validates the chosen file, not the request).
  - **Comments:** "every opening mounts it fresh" and the `busy belongs to the dialog` lines are rewritten. `useBusyDialog` is deleted.
  - Keep the instructions' words and links. Reuse package parts where one fits, and add no new suppression.
- [ ] **Step 4: Verify.** Run the standard block, with `vitest run src/components/admin src/components/slack src/components/workspace/__tests__/AgentSlackBot*.test.tsx`.
- [ ] **Step 5: Commit:** `refactor(channel-web): Slack rename, token and approve dialogs on FormDialog (S6b-1)`.

### Task 5: Pause agents, bundle review, site agents and the connector chooser onto `FormDialog` [tier: sensitive]

**Files:**
- Modify: `admin/PauseAgentsDialog.tsx`, `admin/UsageTab.tsx`, `admin/BundleReviewDialog.tsx`, `settings/SiteAgentsDialog.tsx`, `settings/NewConnectorChooser.tsx`
- Test: `admin/__tests__/UsageTab.test.tsx`, `BundleReviewDialog.test.tsx`, `settings/__tests__/AllowedSitesPanel.test.tsx`, `ConnectorsTab.new-connector.test.tsx`

**Interfaces:**
- Consumes: `FormDialog` (`intent`, `submitDisabled`, `onClosed`), and `ConfirmAction` in trigger mode.
- Produces:
  - `PauseAgentsDialogProps` become `{ open: boolean; personLabel: string; onConfirm: (note: string) => Promise<void>; onCancel: () => void }` (`busy` and `error` go). The dialog builds its own failure copy, with today's words: `errorMessage={(err) => failureMessage(\`We couldn't pause ${personLabel}'s agents.\`, err, { settled: 'Nothing was changed.' })}`.
  - `BundleReviewDialog`, `SiteAgentsDialog` and `NewConnectorChooser` keep their props. `settings/ConnectorsTab.tsx`, `AllowedSitesPanel.tsx` and `AwaitingReviewSection.tsx` don't change.

- [ ] **Step 1: Write the failing tests.**
  - UsageTab:
    - `Pause: Cancel and Escape do nothing while pausing; a failure shows "We couldn't pause …" in the dialog`;
    - `the reason field is empty on every opening`.
  - BundleReviewDialog:
    - `Approve is disabled while the diff loads and after a load error, and enabled once it has loaded` (the gate);
    - `Reject asks first ("Reject <skill>?"), and confirming rejects once and calls onDecided`;
    - `a failed approve shows the error in the dialog`;
    - `Escape while approving does nothing`;
    - `Escape in the Reject confirm closes only the confirm`.
  - AllowedSitesPanel:
    - `Add stays disabled until a host and an agent are chosen`;
    - `a server rejection shows in the dialog`;
    - `Edit opens with that host's agents`.
  - ConnectorsTab new-connector:
    - `Continue opens the editor, and closing the editor returns focus to the button that opened the chooser`;
    - `Escape cancels and opens nothing`.
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **PauseAgentsDialog:** `FormDialog` `sm`, `intent="danger"`, submit "Pause agents", the reason `TextField`. It mounts per opening.
    - UsageTab drops `pauseBusy`, `pauseError` and their `mounted` check (the ref stays if anything else reads it).
    - `confirmPause(note)` is `onConfirm`, and the dialog's `onSubmit` is `() => onConfirm(note)`. It throws on failure, and on success makes the same `supersedeReads`, row update and toast.
    - Rewrite the header comment: no more "It is a `Dialog`, not an `AlertDialog`", and the "owns the busy and error state" lines go. Also the `personLabel` "animates closed" note.
  - **BundleReviewDialog:** controlled `FormDialog` `lg`, `open`, `onOpenChange={(o) => { if (!o) onClose(); }}`.
    - The title and the description (`request.description`, untrusted, a text node) are as today.
    - Submit "Approve" (the posted value stays `'admit'`), `submitDisabled={!canAdmit}`. `canAdmit` drops `!deciding`; the shell's lock covers it.
    - `decide(decision)` awaits `decideCatalogRequest` (it throws on failure), then calls `onDecided()`. Approve's `onSubmit` is `() => decide('admit')`. `errorMessage` is `err.message`, as today.
    - In the body, after the org-wide note: `<ConfirmAction trigger={{ label: 'Reject', intent: 'secondary' }} title={\`Reject ${humanizeId(request.skillId)}?\`} description="It leaves the review queue, and nothing is added to your organisation's catalog." confirmLabel="Reject" onConfirm={() => decide('reject')} errorMessage={(err) => (err instanceof Error ? err.message : String(err))} />`.
    - `deciding` and `decideError` go. The load error `Notice` with "Try again" stays.
  - **SiteAgentsDialog:** controlled `FormDialog` `md`, submit `mode === 'add' ? 'Add' : 'Save'`, `submitDisabled={!ready}`, `errorMessage` is `err.message` (the server's rejection, as today).
    - `busy`, `error` and the reset effect go. AllowedSitesPanel already mounts it per opening.
    - Keep the security comment: the host is untrusted, and the server validates it.
  - **NewConnectorChooser:** controlled `FormDialog` `md` on its own `open` state (`true` at mount).
    - Submit "Continue": `onSubmit={() => { chosen.current = choice; }}`.
    - `onClosed={() => { const kind = chosen.current; if (kind !== null) onChosen(kind); else onCancel(); }}`.
    - Delete the `onEscapeKeyDown`/`onPointerDownOutside`/`onCloseAutoFocus` exit-animation handling. Rewrite the FOCUS comment: `onClosed` runs after focus is back on the opener, so the editor records that button.
- [ ] **Step 4: Verify.** Run the standard block, with `vitest run src/components/admin src/components/settings`.
- [ ] **Step 5: Commit:** `refactor(channel-web): pause agents, bundle review, site agents and the connector chooser on FormDialog (S6b-1)`.

### Task 6: Key dialogs onto `FormDialog`; the credential sheet becomes a dialog [tier: sensitive]

**Files:**
- Rename: `credentials/CredentialSlotForm.tsx` → `credentials/CredentialSlotDialog.tsx`, and its test with it (`git mv`)
- Modify: `credentials/CredentialSlotRow.tsx`, `workspace/AddKeyDialog.tsx`, `workspace/AddConnector.tsx` and `workspace/AgentKeyDialog.tsx` (wiring only, if needed)
- Test: `credentials/__tests__/CredentialSlotRow.test.tsx`, `CredentialSlotDialog.test.tsx` (renamed), `RoutineSecretRow.test.tsx`, `admin/__tests__/ProvidersPanel.test.tsx`, `workspace/__tests__/TaskAppUpdates.test.tsx`, `AddConnector.test.tsx`, `AgentConnectors.addKey.test.tsx`, `src/__tests__/connector-access-coverage.test.ts`

**Interfaces:**
- Produces:
  - `CredentialSlotDialog({ open, onOpenChange, …the old CredentialSlotForm props…, onSaved })` — a controlled `FormDialog` `md`. Title "Replace your {label}"/"Add your {label}". Description "Used by …" when there is one. Submit "Replace"/"Save".
  - `CredentialSlotRow` opens it from the row (`onOpen`) and from the trailing button, which stays disabled for non-managers. It mounts it per opening.
  - `AddKeyDialog` keeps its props.

- [ ] **Step 1: Write the failing tests.**
  - CredentialSlotRow:
    - `the key dialog opens from the row and from "Add key"/"Replace key"`;
    - `Cancel and Escape close it, and focus returns to the opener`;
    - `a save failure shows in the dialog and keeps the typed key out of the DOM text`.
  - CredentialSlotDialog:
    - `Remove key still asks first, and a removal closes the dialog and refreshes`;
    - `the key field is disabled while saving`.
  - AddKeyDialog:
    - `Add stays disabled while the connector loads, after it fails to load (with Try again), and until every field is filled`;
    - `a failure shows the caller's sentence`;
    - `the access notice is in the dialog`.
  - Change `Sheet`-specific and `{ name: 'Close' }` queries.
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **CredentialSlotDialog:**
    - `payload` stays (field state);
    - `busy`, `error` and the hand-built footer go;
    - `errorMessage` keeps what CredentialSlotForm showed;
    - the "Remove key" `ConfirmAction` stays in the body, and its success calls `onSaved` and closes, as today;
    - the saved-state cue keeps its words and uses package `Text` (no raw `<p>`).
  - **AddKeyDialog:** `FormDialog` `md`, submit "Add"/"Save".
    - `submitDisabled` until the connector has loaded and every field is filled.
    - The loading and failed `AsyncState` stay in the body, with `onRetry`.
    - `busy`, `error` and the reset effect go (both callers mount it per opening; check `AgentKeyDialog`, else reset in its opener).
    - `ConnectorAccessNotice kind="key"` stays in this file.
  - SECURITY: keys reach only `onSave`/the request. They are never rendered back and never logged.
- [ ] **Step 4: Verify.** Run the standard block, with `vitest run src/components/credentials src/components/admin/__tests__/ProvidersPanel.test.tsx src/components/workspace src/__tests__/connector-access-coverage.test.ts`.
- [ ] **Step 5: Commit:** `refactor(channel-web): key dialogs on FormDialog; the credential sheet becomes a dialog (S6b-1)`.

### Task 7: Edit first, memory fix and connector sign-in onto `FormDialog` [tier: integration]

**Files:**
- Modify: `workspace/ApprovalCard.tsx` (the Edit first dialog only), `workspace/MemoryCorrection.tsx` (MemoryFixDialog and `useLandOnOutcome`), `workspace/AgentConnectors.tsx` (the sign-in dialog only)
- Test: `workspace/__tests__/ApprovalCard.test.tsx`, `consent-focus.test.tsx`, `FactsMemory.test.tsx` (and any MemoryUsedChip test that opens the fix dialog: `grep -rln "MemoryFixDialog\|MEMORY_FIX" packages/channel-web/src --include=*.test.tsx`), `AgentConnectors.test.tsx`, `src/__tests__/connector-access-coverage.test.ts`

**Interfaces:**
- Consumes: `FormDialog` (submit and view-only), `onClosed`.
- Produces: `MemoryFixDialog`'s props are **unchanged** (LearnedInChat is S7b-5's). `useLandOnOutcome` returns `{ arm, disarm, landNow }`; its `onCloseAutoFocus` goes.

- [ ] **Step 1: Write the failing tests.**
  - ApprovalCard:
    - `Edit first: the draft is prefilled, "Ask for this version" is disabled while it's blank, a failure says "We couldn't ask for that edit just now. Please try again." in the dialog, and success closes it`;
    - `Escape while asking does nothing`.
  - Memory: `after a saved fix, focus lands on the outcome; after Cancel, focus returns to the opener`.
  - AgentConnectors:
    - `the sign-in dialog has a Cancel button and the access notice`;
    - `connecting closes it and re-reads`.
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **ApprovalCard:**
    - controlled `FormDialog` `md`, `open={editing}`, `onOpenChange={setEditing}`, title "Edit the draft" and today's description;
    - submit "Ask for this version", `submitDisabled={!draft.trim()}`, `onSubmit={() => onEdit?.(draft.trim())}` (the button only renders with `onEdit`), and the fixed `errorMessage`;
    - `editBusy` and `editError` go; the opener still sets the draft.
  - **MemoryFixDialog:** controlled by `target !== null`, `FormDialog` `md`, submit as today, `submitDisabled` when blank, `errorMessage={() => MEMORY_FIX_SAVE_FAILED}`, `onClosed={land.landNow}`.
    - `arm` runs on success, before the close.
    - `pending`, `error` and the Escape/outside guards go.
    - The reset on `target` stays (it is per opening).
  - **MemoryForgetDialog** is unchanged (`afterDialogCloses(landNow)`). Fix `landNow`'s comment, which named the deleted `onCloseAutoFocus`.
  - **AgentConnectors sign-in:** view-only `FormDialog` `md`, `closeLabel="Cancel"`, controlled by `signingIn`, the same title and description strings. `ConnectorAccessNotice kind="sign-in"` and `ConnectorOAuthConnect` stay in the body, in this file (TASK-700's coverage scan).
- [ ] **Step 4: Verify.** Run the standard block, with `vitest run src/components/workspace src/__tests__/connector-access-coverage.test.ts`.
- [ ] **Step 5: Commit:** `refactor(channel-web): Edit first, memory fix and connector sign-in on FormDialog (S6b-1)`.

### Task 8: Share link, app link code, renames and add owner onto `FormDialog` [tier: sensitive]

**Files:**
- Modify: `workspace/ShareLinkDialog.tsx`, `workspace/AppLinkCodeDialog.tsx`, `workspace/use-held-through-close.ts` (its doc comment, only if it names AppLinkCodeDialog), `workspace/ArtifactOwnerMenu.tsx`, `workspace/SidebarChats.tsx`, `workspace/AddOwnerDialog.tsx`
- Test: `workspace/__tests__/ArtifactViewer.test.tsx`, `AgentApps.test.tsx`, `SidebarChats.test.tsx`, `WorkspaceShellSidebarChats.test.tsx`, `AgentOwners.test.tsx`

**Interfaces:**
- Consumes: `FormDialog` (view-only, `'keep-open'`, mode switch while open).
- Produces: every component keeps its props.

- [ ] **Step 1: Write the failing tests.**
  - ShareLinkDialog: `opens with the link selected in a focused read-only field; Done closes`.
  - AppLinkCodeDialog: `the code is gone from the DOM as soon as Done is pressed`, and `Copy still says copied or failed`.
  - ArtifactOwnerMenu:
    - `Rename from More actions: Cancel returns focus to More actions`;
    - `a 400 marks the name field invalid and focuses it, with no Notice`;
    - `another failure shows "<FAILED>" in the dialog`.
  - SidebarChats:
    - `Rename: Save is disabled while blank, a failure shows in the dialog, success closes and re-reads`;
    - `Export's failure still shows under the list`.
  - AgentOwners/AddOwner:
    - `step 1 has only Cancel; picking a person shows the confirmation with the consequences as its description`;
    - `nothing is written before "Add owner"`;
    - `a refusal shows in the dialog`;
    - `a reopen starts at the search`.
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement.**
  - **ShareLinkDialog:** view-only `md`, `closeLabel="Done"`, the read-only `TextField` with `onFocus` select. Delete the `setTimeout` focus effect: the shell's initial focus lands on the field.
  - **AppLinkCodeDialog:**
    - view-only `md`, `closeLabel="Done"`;
    - drop `useHeldThroughClose` (no exit animation), so the code leaves the DOM when `minted` becomes `null`;
    - reset `copied`/`copyFailed` per opening (AgentApps mounts it per opening, or reset on close);
    - rewrite the header's "until its close animation ends";
    - keep "never logged".
  - **ArtifactOwnerMenu rename:**
    - controlled `FormDialog` `sm`, title "Rename artifact", submit "Save", `submitDisabled={title.trim() === ''}`;
    - a 400 → `setNameError(BAD_NAME)` and return `'keep-open'`; else rethrow; `errorMessage={() => FAILED}`;
    - `busy` and `error` go;
    - `shown` may go too (neither dialog animates now). If it stays, its "animates shut" comment must not.
  - **SidebarChats rename:**
    - controlled `FormDialog` `sm`, `open={editing?.kind === 'rename'}`, submit "Save", `submitDisabled={!title.trim()}`;
    - `onSubmit` renames, then `onChanged()`; `errorMessage={() => 'We couldn’t finish that just now. Please try again.'}`;
    - `actionBusy`/`actionError` stay for Export only (`{actionError && !editing && …}` stays).
  - **AddOwnerDialog:** one controlled `FormDialog` `md` (it returns `null` when closed, as today).
    - Step 1 (`person === null`): `closeLabel={SHARING_COPY.owners.cancel}`, title `addTitle(agentName)`, the `PeoplePicker`.
    - Step 2: title `confirmTitle(...)`, `description={consequences(...)}`, `submitLabel={SHARING_COPY.owners.confirm}`.
    - `onSubmit`: `onSaved(await setOwners(...))`, with `logRequestFailure` and a rethrow in its `catch`; `errorMessage={(e) => sharingErrorMessage(e, agentName)}`.
    - `saving`, `error`, `live`, `Spinner` and `className="break-words"` go: the shell breaks long words.
- [ ] **Step 4: Verify.** Run the standard block, with `vitest run src/components/workspace`.
- [ ] **Step 5: Commit:** `refactor(channel-web): share link, app link code, renames and add owner on FormDialog (S6b-1)`.

### Task 9: Docs, stale lines, security checklist and gate [tier: mechanical]

**Files:** all modify.

- **`CLAUDE.md:154`:**
  - Before: "…the shadcn primitives in `packages/channel-web` (`Button`, `Dialog`, `Popover`, …), with…"
  - After: "…the shadcn primitives in `packages/channel-web` (`Button`, `Popover`, `Sheet`, …; a confirm is the package's `ConfirmAction` and every other dialog its `FormDialog` — the shadcn `Dialog` is left only where S6b-3 and S7b-5 haven't moved it yet), with…"
  - Don't add `FormDialog` to the list before "and lint rejects the shadcn ones": the shadcn `Dialog` isn't banned.
- **The roadmap's S6b row** (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:50`): at the end of the scope cell, append " **S6b-1 built** (`FormDialog` `sm|md|lg` and `ConfirmAction` on one internal dialog shell; every small create, edit, picker and view dialog on `FormDialog` — Edit first, `MemoryFixDialog` and `BundleReviewDialog` included — and the plain confirms on `ConfirmAction`; CredentialSlotRow's sheet is a dialog; ShareConfirmDialog moves with AudienceDialog in S6b-3)".
- **The follow-ups** (`docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`):
  - **`:12`:** prefix "**CLOSED in S6b-1:**" and append "TaskDeleteDialog is a `ConfirmAction` with "Pause instead" in its body, so the choice stayed; Pause agents is a `FormDialog`."
  - **`:31-33`:** mark the first two ConfirmAction edge cases "CLOSED in S6b-1" (a settle from an earlier opening is ignored; a throwing `errorMessage` shows the default copy). `:34` (`iconOnly`) stays open.
  - **`:162`:** append "S6b-1 moved `SiteAgentsDialog` and `CredentialSlotForm` (now `CredentialSlotDialog`) onto `FormDialog`; the rest wait for S6b-3."
  - **`:173`:** prefix "**CLOSED in S6b-1:**" — its footer is `FormActions` inside `FormDialog`.
  - **Add "S6b-1 follow-ups"** at the end:
    - FormDialog trigger mode has no product caller yet;
    - the workspace ConnectorsTab view dialog waits for S7b-5;
    - ShareConfirmDialog waits for S6b-3;
    - the bundle diff is 680px wide (was 896px): if the walk finds it cramped, a fourth size on `width.wide` is the token;
    - "Go back" and "Keep address" are now "Cancel";
    - any "lost" or "look-only" walk findings.

- [ ] **Step 1: Make the edits.** Then `grep -rn "onCloseAutoFocus" packages/channel-web/src/components` lists only S6b-2/S6b-3/S6b-4 files (TaskDialog, AppGrantEditor, TaskFinishDate, SettingsLayout) and `ui/`.
- [ ] **Step 2: Census.** `grep -rlE "from '@/components/ui/(dialog|sheet)'" packages/channel-web/src --include=*.tsx | grep -v __tests__ | sort` lists exactly:
  - the S6b-3 files (AuthoredSkillsSection, DefaultRoutinesSection, RoutinesList, ConnectorEditDialog, LegacyConnectorEditDialog, RemoteMcpConnectorForm, SkillsAppStore, AppGrantEditor, AudienceDialog, ShareConfirmDialog, TaskDialog);
  - `workspace/ConnectorsTab.tsx`;
  - the Sheet users AgentView, AuthProvidersTab and SettingsLayout.

  If any shadcn module under `components/ui/` now has zero importers, delete it and add it to `uiModules` in `eslint.config.mjs`, as earlier steps did. None is expected.
- [ ] **Step 3: `security-checklist`.** Walk the skill over the whole diff. Confirm with tests already in Tasks 4–8:
  - Approve stays gated on a loaded diff;
  - tokens are cleared before the request and never rendered;
  - keys are never rendered or logged;
  - the app link code leaves the DOM on close and is never logged;
  - no owner is written before "Add owner";
  - untrusted strings are text nodes only;
  - no new dependency.

  Its note goes in the PR body.
- [ ] **Step 4: Rebase check,** then the gate:

  ```bash
  pnpm build
  pnpm lint
  node scripts/ui-suppressions-ratchet.mjs origin/main
  pnpm test:eslint-rules && pnpm test:scripts
  pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck
  pnpm --filter @ax/channel-web test && pnpm --filter @ax/channel-web exec tsc -b
  DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm -r --no-bail run test
  ```

  Everything passes, and the ratchet prints `ok`.
- [ ] **Step 5: Commit:** `docs: S6b-1 built — roadmap, CLAUDE.md and follow-ups (S6b-1)`.
- [ ] **Step 6: PR notes** (the controller opens the PR and owns the walk and the screenshots, which never go in the repo). Use the S7b plan's Appendix B:
  - title `(ds) @project-ax/ui S6b-1: FormDialog — every small dialog on FormDialog, the plain confirms on ConfirmAction, one dialog shell`;
  - the directive verbatim at the top, and "Reviewers: compare function, not look. A look-only difference is at most Minor.";
  - the deliberate changes:
    - Cancel labels;
    - Submit-to-workspace's error now in the dialog;
    - Bundle Reject asks first;
    - no X button;
    - Escape is blocked while Bundle Review decides;
    - TaskNotes' quiet register;
  - the census, the security note, and "Boundary review: none — no hook changes".

  If the CodeQL rollup fails while every Analyze job is green, look up the alert (`gh api repos/{owner}/{repo}/code-scanning/alerts?ref=<branch>`) and fix the code. Never dismiss it.

---

## Decisions

Recorded in `.claude/memory/decisions/2026-12-11-S6B1-1.md`. The builder appends its own rows below the planner's.
