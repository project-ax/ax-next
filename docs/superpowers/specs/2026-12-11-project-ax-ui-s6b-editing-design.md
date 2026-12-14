# S6b — the editing model (design)

**Status:** approved 2026-12-11 (Vinay picked option A for the big editors).
**Parent spec:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` §5.4 (`FormDialog`, `Form`,
`FormActions`) and §6.3 rules 4, 5 and 6. Approving that spec approved the rules; this doc only decides how S6b
applies them. **Roadmap row:** S6b Editing model (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`).

**User directive (binding on every task, review and before/after comparison), verbatim:** "whenever we compare
before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more
important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI
components (basic and composed) as possible and reduce code that re-implements common UI elements"

## Why

channel-web edits things eight different ways. A census on main `67dc085bb` (2026-12-11) found:

- **33 dialogs.** About 19 create or edit something, at 7 ad hoc widths: default `max-w-lg`,
  `sm:max-w-[688px]` ×3, `max-w-[640px]`, `max-w-[560px]`, `max-w-4xl`, a bare `settings-dialog`, and
  height-only overrides.
- **Eight hand-built save behaviours.**
  - One sticky "Unsaved changes" bar (ModelsTab).
  - Three Save rows that appear only when the form is dirty.
  - Three per-section Saves.
  - Four "Saved." or "✓ Saved" text flashes where a toast belongs.
- **Seven sheets that mostly hold buttons:** `SettingsLayout`'s `SheetRow` callers and the sign-in providers
  sheet. Five also hold something to read: a directory listing's details and trust note, a model's ref, a person's hourly use and pause note, a sign-in method's Client ID, and where people sign in to a connector. (Corrected by the S6b-2 plan; it said "only hold buttons".)
- **Six big editors** with 10–21 fields and sub-lists, all in dialogs:
  - the routine and task editor;
  - the skill editor;
  - the two connector editors;
  - Promote skill.
  - AgentForm too, but it swaps out the whole page without a route.

## Goals

- Rule 4:
  - an object with up to about six fields and no sub-lists is edited in a `FormDialog`;
  - anything larger is edited on a `DetailPage` with its own route, so it links and survives a reload;
  - no sheets that only hold buttons;
  - no whole-page swaps without a route.
- Rule 5: everything destructive goes through `ConfirmAction`.
- Rule 6:
  - dialog forms use `FormActions` in the footer;
  - settings pages show a sticky dirty bar ("Unsaved changes", Discard, Save);
  - busy is `Button busy`;
  - success is a `Toast`.
- Exit: rules 4 and 6 hold; dialog widths are `sm | md | lg` only; the shadcn `dialog`, `sheet`, `popover` and
  `collapsible` modules are banned in channel-web.

## Non-goals and anti-goals

- **Not a visual redesign.** Each editor keeps its fields, validation, server calls and copy, unless a rule says
  otherwise.
- **Single switches that save on flip stay autosave.** The flip is the save. This covers the AuthProviders
  switch, the self-improvement switches, the routine enable switch, the connector abilities and verdicts, and
  the skill default-attach. Each gets `busy`/`disabled` while in flight and a toast on failure, where it lacks
  one today.
- **Anti-goal:** an editor that loses unsaved work on resize, on a re-render, or on a route change without
  asking.

## Approaches considered for the big editors

- **A. Follow rule 4 (chosen).** Each big editor becomes a routed `DetailPage` with a back link and an
  unsaved-changes guard. AgentForm stops swapping out the page.
  - Costs: the largest PR, and create/edit opens a page instead of a dialog.
- **B. One `lg` FormDialog for all of them, with only AgentForm routed.**
  - Cheaper and keeps today's flows.
  - But it contradicts the approved rule 4 (it would need a spec amendment), and sub-list editors stay cramped
    on a phone.
  - Rejected.

## How it ships: four PRs, none stacked, each off main after the previous one merges

1. **S6b-1, dialogs.**
   - **The package `FormDialog`**, sharing `ConfirmAction`'s Radix dialog shell (extract an internal shell; do
     not fork it):
     - `size: 'sm' | 'md' | 'lg'` maps to the width tokens `narrow` 360, `form` 480 and `content` 680;
     - the body scrolls inside the viewport;
     - the footer is `FormActions`;
     - like `ConfirmAction`, it owns the busy state, an in-dialog error `Notice`, close-on-success, Escape and
       overlay-click while pending, and focus return in controlled mode.
     - A view-only dialog (no submit) is the same component with a single close button.
   - **Moves onto it:**
     - every small create, edit, picker and view dialog;
     - the three S7b left for S6b: ApprovalCard's "Edit first", `MemoryFixDialog` and `BundleReviewDialog`;
     - `CredentialSlotRow`'s edit-key sheet.
   - **Hand-built confirm dialogs move onto `ConfirmAction`** where they are exactly confirm plus cancel.
   - **Not in S6b-1:**
     - the big editors' dialogs (S6b-3);
     - files owned by S7b-4/S7b-5 (another session);
     - the dialog lint ban, which waits until S6b-3 empties the big editors' dialogs.
2. **S6b-2, saving.**
   - A package sticky dirty save bar ("Unsaved changes", Discard, Save; `Button busy`) for settings pages:
     ModelsTab, ModelConfigTab, BrandingTab, StorageLimitsCard, UsageLimitsCard, AgentInstructions,
     AgentAdvancedLimits and SkillAttachmentsSection.
   - Every "Saved." or "✓ Saved" flash becomes a toast.
   - `SheetRow` and the AuthProviders sheet become `ListRow` menus, and `SheetRow` is deleted. What a sheet held to read moves onto the row or into an inline expand. A directory listing, mostly something to read that ends in "Set it up", opens in a `FormDialog` instead (S6b-2 plan).
   - Autosave switches as in Non-goals.
3. **S6b-3, the big editors on routed `DetailPage`s, in three PRs (3a, 3b, 3c).**
   - Amended 2026-12-12: none stacked, each off main after the one before merges.
   - **S6b-3a, routines and tasks, plus the routing every editor needs.**
     - RoutineEditor (routines and default routines) and the task editor (TaskDialog is deleted) become pages.
     - The leave guard, `EditorPage`, and Settings URLs ship here.
   - **S6b-3b:** SkillForm, Promote, AgentForm. AudienceDialog, AppGrantEditor and ShareConfirmDialog go onto
     `FormDialog`: a people picker or a tool checklist counts as one field, so the first two are within rule 4's
     line. ShareConfirmDialog is a confirm with a second action, so it takes `FormDialog` `sm`.
     - **Merged #1323.** The skill editor, the agent editor and Promote skill are pages under
       `/workspace/settings`: `skills/new`, `skills/agents/<agentId>/new`, `skills/<skillId>/edit`,
       `skills/workspace/new` and `…/<skillId>/edit` (admin), `agents/new`, `agents/<agentId>/edit`, and
       `agents/<agentId>/authored/<skillId>/promote` (admin).
     - **Calls the plan made:** every 3b editor lives under Settings, even the skill editor opened from agent
       settings; edit pages save through `SaveBar` and create pages end with `FormActions`; the agent editor
       keeps its Skills and Authored Skills sections on its page, and attachment edits turn the leave guard on;
       Promote is its own page; ShareConfirmDialog's "Remove connections first" moves into the body as a
       secondary `Button`; `SkillsAppStore` remembers its picked agent and tab for the session; Adopt still ends
       in the editor; a skill edit page says "your agent" when it wasn't opened from one.
   - **S6b-3c:** `LegacyConnectorEditDialog`, `RemoteMcpConnectorForm` and the `ConnectorEditDialog` router.
     - **Built (not merged).** The general connector editor, the remote MCP server form and the router between
       them are pages under `/workspace/settings` (all admin-only): `connectors/new` (remote form),
       `connectors/new/general`, `connectors/<connectorId>/edit`, `connectors/requests/<connectorId>/set-up`,
       `connectors/directory` (the directory, not an editor) and `connectors/directory/set-up`.
     - **Calls the plan made:** `…/<id>/edit` matches first; the directory is an address and remembers its search
       for the session; a request's "Set it up" re-reads the request on load; a listing's "Set it up" is handed
       over in memory, never through the URL or `history.state`, so a reload on that path says there is no
       listing; edit pages save through `SaveBar`, create pages end with `FormActions`; a partial save stays on
       the page and Save retries the rest; the remote form's step two stays on its create page with the guard on
       (`FormActions` gains `cancelLabel`); tool permissions on the remote edit page show the bar for pending
       suggestions, but the guard counts only the admin's edits; each editor renders its own `EditorPage`; the
       files lose "dialog" in their names (`GeneralConnectorForm`, `ConnectorEditorPage`, `ConnectorFormProps`).
     - **Behaviour notes:**
       - An edit page can't be saved with nothing changed, except when the server names new hosts. That shows Save.
       - After a partial save, the bar stays (even after Discard) until the cleared key or secret is entered again.
       - Focus after an editor closes lands on the destination page's title.
   - Each editor gets a route, a `back` to where it was opened, and an unsaved-changes guard (it asks before
     leaving with edits).
   - **Settings gets URLs** (`/workspace/settings/<tab>` and `/workspace/settings/routines/<category>`), because four
     of the six editors live there and Settings held its place in state. They sit under `/workspace` because
     `/admin/…` and `/settings/…` are API handler paths.
   - **"Back" rides in `history.state`.** The opener pushes the editor with `{ returnTo: <its own path> }`. A reload
     keeps it. A pasted link has none, so the back link uses the route's natural parent. `returnTo` is read only if
     it parses as a known app route.
   - **Edit pages save through `SaveBar`; create pages end with Cancel and their own submit label** ("Start task",
     "Create"). An edit page has saved values for Discard to return to. A create page has none, and a bar that
     appears only once you type would hide the way forward on a blank form. On an edit page "Try again" becomes
     "Save" (the bar's words are fixed), and `SaveBar` gains a `warning` text that Save is described by.
   - Their shadcn `Collapsible`s move onto `Disclosure`.
4. **S6b-4, after S7b-5 ships the package `Popover`. Built.**
   - TaskForm's and TaskFinishDate's popovers move onto it.
   - Lint bans the shadcn `dialog`, `sheet`, `popover` and `collapsible` modules in channel-web. If S7b-5 has
     not merged by then, S6b-4 waits for it.

## Decisions binding every S6b PR

- **Reuse first.** A dialog's busy, error, close and focus handling lives in the package, never in the caller.
  A caller that keeps its own `busy`/`error` state only to drive a dialog footer is a review finding.
- **Function over look.** Before/after comparisons check that each editor still loads, validates, saves, shows
  its errors, cancels and returns focus. Pixel differences are not findings.
- **Sign-off.** Rule 4's routed editors (S6b-3) and the sheet-to-menu change (S6b-2) are user-visible changes
  under the approved rules. Each such PR attaches before/after screenshots, kept under `~/ax-ui-eval/` and never
  committed, and its surfaces join S6-walk. A change beyond the rules goes to Needs Input.
- **Lint.** Every PR runs `pnpm lint:ui:prune` and stages `eslint-suppressions.json` (never hand-merged). The
  suppression totals only go down (`scripts/ui-suppressions-ratchet.mjs`).

## Left to each PR's plan

- `FormDialog`'s exact prop names. The constraint is that every S6b-1 caller fits without keeping its own
  busy/error/close state.
- Which size each dialog takes.
- How TaskDeleteDialog's three choices and AddOwnerDialog's two steps map onto `ConfirmAction`/`FormDialog`,
  keeping what they do.
- The save bar's API (a `SettingsPage` slot or a standalone component).
- Route paths and the unsaved-changes guard's mechanics.
