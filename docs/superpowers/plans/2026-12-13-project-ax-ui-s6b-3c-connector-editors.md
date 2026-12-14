# S6b-3c — the connector editors on pages

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Settings > Connectors stops editing connectors in dialogs.

- The general connector editor, the remote MCP server form and the router between them become Settings pages. Each page has its own URL, a back link to where it was opened, and the leave guard.
- The directory becomes a Settings address too, so "Set it up" from a listing can return to it.
- After this, `components/ui/dialog` has no importers left in channel-web.

**Architecture:**
- Everything S6b-3a and 3b built is reused as is:
  - `lib/app-history.ts`, `lib/leave-guard.tsx`, `EditorPage`/`useEditorExit`;
  - the Settings grammar in `lib/settings-route.ts`, with `settingsRouteTab`;
  - `SaveBar` (with `warning`), `FormActions`, `Disclosure`;
  - 3b's `RoutedAdminShell` test helper.
- `settings-route.ts` gains six connector routes (Task 1). `AdminShell` renders each one; Connectors stays the current nav item.
- Openers push the editor path with `{ returnTo: currentPath() }`, the 3a/3b pattern.

**Tech Stack:** React 19, TypeScript, `@project-ax/ui`, Vitest + Testing Library (jsdom).

**Spec:** `docs/superpowers/specs/2026-12-11-project-ax-ui-s6b-editing-design.md` ("How it ships" item 3, S6b-3c), under `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` §6.3 rules 4–6. Precedent:
- the 3a and 3b plans (`docs/superpowers/plans/2026-12-12-…-s6b-3a-routed-editors.md`, `2026-12-13-…-s6b-3b-skill-agent-editors.md`);
- their decision shards, `.claude/memory/decisions/2026-12-12-S6B3A-1.md` and `2026-12-13-S6B3B-1.md`.

**User directive (binding on every task, review and before/after comparison), verbatim:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

## Calls this plan makes (the spec leaves them to the plan, or didn't foresee them)

1. **The routes** (all under `/workspace/settings`, all admin-only like the Connectors tab):

   | Route | Path | Opens |
   |---|---|---|
   | `connector-new` `{ form: 'remote' }` | `…/connectors/new` | the remote MCP server form, blank |
   | `connector-new` `{ form: 'general' }` | `…/connectors/new/general` | the general editor, blank |
   | `connector-edit` | `…/connectors/<connectorId>/edit` | whichever editor the loaded connector needs (it has an MCP server → remote) |
   | `connector-request` | `…/connectors/requests/<connectorId>/set-up` | "Set it up" from a request: the create editor, prefilled from the newest request with that id |
   | `connector-directory` | `…/connectors/directory` | the directory, in place of the list (not an editor) |
   | `connector-listing` | `…/connectors/directory/set-up` | "Set it up" from a directory listing: the create editor, prefilled from the listing |

   - `…/<id>/edit` is matched first, so an id that is literally `new`, `requests` or `directory` still has an edit link (3a's rule).
   - A non-admin on any of these paths lands on the default tab, as on the Connectors tab today.
2. **The directory is an address,** `…/connectors/directory`.
   - "Find in directory" pushes it; the directory's Back pushes the Connectors list path.
   - It remembers its search text for the session (module-level, like 3b's call 7). Coming back from a "Set it up" page shows the same search again.
   - Cost: the results are fetched again, and "Show more" pages are not kept.
3. **A request's "Set it up" has its own path and reads the request again on load.**
   - It uses the same grouping the list uses (newest request per connector id; `groupRequests` moves to `lib/connector-requests.ts`), then `prefillFromProposal`.
   - A reload or a pasted link works.
   - A request that is no longer waiting says so instead of opening a form.
4. **A directory listing's "Set it up" hands the listing to the page in memory,** never through the URL or `history.state`.
   - `lib/connector-setup-handoff.ts` holds one listing.
   - Listing text is written by strangers. Keeping it out of session history means a reload never re-reads it from storage the browser keeps.
   - Cost: a reload or a pasted link on `…/directory/set-up` has no listing. It says so, with a button back to the directory.
5. **Save model, as 3a/3b.**
   - **Edit pages save through `SaveBar`.** Discard puts back what was loaded and clears any typed secret. The bar's "Save" replaces the general editor's "Save" and the remote form's "Save changes".
   - **Create pages end with `FormActions`.** Labels are kept: "Save" for the general editor and "Add connector" for the remote form.
   - **After a write that landed, `done()`.**
     - A connector created from the directory goes to the Connectors list, as today (`setView('list')`): `done(<connectors list path>)`.
     - Today the dialog's `onSaved` refreshed the list. The list now reads afresh when it mounts.
   - **A partial save stays on the page with its error,** as the dialog stayed open. This is a connector saved but its client secret, key or tool permissions not. Save then retries the rest.
   - **The edit page's baseline becomes what the server now holds.** So Discard returns there, and the unsaved remainder keeps the bar up.
6. **The remote form's step two stays on its create page** ("<name> is added. Now choose what agents may do with its tools.", TASK-809).
   - Its footer is `FormActions` with submit "Save" and Cancel labelled "Skip for now".
   - `FormActions` gains one prop, `cancelLabel?: string`, defaulting to "Cancel". This is the plan's only package change.
   - In step two the guard is on: the tool defaults are not written yet. Its own two buttons release it and leave.
   - Cost: a reload on step two shows a fresh create form. The connector already exists, so this is the same as "Skip for now".
7. **Tool permissions on the remote edit page.**
   - `SaveBar` shows when the admin has edited anything, or when the list has pending suggestions. Today's "Save changes" wrote suggestions too (TASK-764), and the section says "check them before saving".
   - The leave guard counts only the admin's own edits. Leaving with only suggestions pending is today's Cancel, which never asked.
   - `useToolPermissions` gains `edited: boolean` and `resetEdits(): void`.
   - Cost: Discard with only suggestions pending leaves the bar up, because the suggestions are still unsaved.
8. **Each editor renders its own `EditorPage`,** so its title and description follow its state, as the dialog headers did.
   - The general editor's title is `Edit <name>`; the remote form's description changes in step two.
   - The router page renders one titled "Edit connector" while the connector loads or after it fails to load.
   - Titles and descriptions are the old dialogs'.
9. **Names stop saying "dialog".**
   - `LegacyConnectorEditDialog.tsx` → `GeneralConnectorForm.tsx` (`GeneralConnectorForm`).
   - `ConnectorEditDialog.tsx` → `ConnectorEditorPage.tsx` (`ConnectorEditorPage`).
   - `RemoteMcpConnectorForm` keeps its name.
   - `ConnectorEditDialogProps` → `ConnectorFormProps`.
   - Their tests move with `git mv` (history kept), and so does `connector-access-coverage.test.ts`'s path list.
10. **"New connector" still asks what kind first,** in `NewConnectorChooser`, which is already a package `FormDialog`. Its `onChosen` now pushes the create path; focus lands on the page title (`EditorPage`).

## Global Constraints

- **Process.**
  - Every `file:line` here is on `9266451e7`. Once an earlier task has edited a file, find the code by its name.
  - Run `pnpm install` once in the new worktree, and again after any merge that changes `pnpm-lock.yaml`.
  - Put `--filter` before the script name.
  - Run `pnpm --filter @project-ax/ui build` before any channel-web test.
  - Every channel-web test run also runs `pnpm --filter @ax/channel-web exec tsc -b`.
  - **Docker:** `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock` for the full suite.
  - **Lint one file without its frozen suppressions:**

    ```bash
    empty=$(mktemp -t s6b3c-supp).json && echo '{}' > "$empty"
    npx eslint --suppressions-location "$empty" <files> | grep -c "ax-ui/"
    ```

    Baselines on `9266451e7`:

    | File | Violations |
    |---|---|
    | `LegacyConnectorEditDialog` | 38 |
    | `RemoteMcpConnectorForm` | 23 |
    | `ConnectorEditDialog` | 0 |
    | `ConnectorsTab` | 5 |
    | `ConnectorDirectory` | 3 |

    No file a task touches may go up. The two editors must go down: their dialog shells, shadcn `Collapsible`s and `Separator` go.
  - **History in tests:**
    - `window.history.replaceState(null, '', '/workspace')` in `beforeEach`.
    - `back()` dispatches `popstate` asynchronously, so await it with `waitFor`.
    - Page suites render through `components/admin/__tests__/routed-admin-shell.tsx` (`RoutedAdminShell`, `initialRoute`).
  - Prove "one request for two presses" with a click followed by a form submit (Enter), not two clicks.
- **Order.** Task 1, then 2, then 3. Task 4 and then Task 5 go last.
- **Suppressions.**
  - After removing violations, run `pnpm lint:ui:prune` and stage `eslint-suppressions.json`. Never hand-edit it, and never run `lint:ui:suppress`.
  - After a merge from main: `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs origin/main` prints `ok`.
- **Rebase check,** before Task 2, before Task 4 and before the PR:

  ```bash
  git fetch origin && git log --oneline HEAD..origin/main && git branch -r --list 'origin/design/project-ax-ui-*'
  ```

  If `origin/main` moved, run `git merge origin/main` once and keep both sides. Then regenerate the suppressions as above and rerun the finished tasks' suites.
- **Files this PR must not touch.**
  - S6b-4 (may be in flight in another session): `TaskForm`'s `SettingChip` and popover, `TaskFinishDate.tsx`, `TodayTaskGroup`'s `Collapsible`.
  - `AgentView`'s rail `Sheet`, and `packages/ui/src/components/Toast.tsx`.
  - The 3a/3b editors, `lib/app-history.ts` and `lib/leave-guard.tsx`. A gap there is a ruling, not an edit.
  - `ConnectorDirectory`'s internals, except for remembering its search text (call 2) and its "Set it up" hand-off.
- **Package rules.**
  - No `className`, `style` or `as` prop.
  - Text is a text node, never an `aria-label` or `title`.
  - The one new prop, `FormActions` `cancelLabel` (call 6), joins `props.test-d.ts`, its story and its tests.
- **Migration rules (function over look).** Keep the request logic, validation, copy, field order, error copy and load-failure paths. Named examples:
  - the general editor:
    - host discovery: debounced, and Save is blocked while it runs;
    - the OAuth client secret: vault-only, written before a create and after a patch;
    - the services compose and pins;
    - the error ladder: sign-out, tool-permissions reset, owner-only, id taken (request copy), reserved name;
    - the retarget and endpoint warnings;
  - the remote form:
    - discovery and `blocked`;
    - re-entering saved keys and the secret (TASK-887);
    - `newId`; the workspace-key/OAuth refusal;
    - `secretWriteReason` and `toolPermissionsSaveError` copy;
    - step two's focus on its tools;
  - the router's TASK-1239 blank drafts and its rule that a failed full fetch never falls back to saving a summary.

  Two shell-level rules:
  - "Blocked while saving" in a dialog becomes the guard being on while busy.
  - The dialog's inner scroll container goes; `EditorPage` is the page.
- **Leave-guard copy** is 3a's, unchanged.
- **Security.**
  - No new dependency. Task 5 walks `security-checklist` over the whole diff.
  - The connector id in a path goes through `parseIdSegment`, so a malformed escape, `.` or `..` is refused.
  - `returnTo` is used only through `knownAppPath`, re-serialized.
  - A typed key, header value or client secret never reaches the URL, `history.state`, the hand-off module or the dirty snapshot's persisted form. Discard and leaving drop it.
  - Request and listing text (agent- or stranger-written) stays a text node.
  - The routes are admin-only in the client; the server enforces every write.
  - No regex lookbehind.

## Review Focus

1. **A reload or a pasted link on every new path:**
   - malformed ids (`%E0%A4%A`, `..`);
   - a connector that doesn't exist;
   - a request that is no longer waiting;
   - `…/directory/set-up` with nothing handed over;
   - a non-admin.

   Expected: the page reopens, or it shows its own error or notice with a way on, or the person lands on the nearest page they may open. The shell never goes blank.
   Tests: Task 1's grammar table; Task 2's `a failed connector load shows its error with Try again`, `a request that isn't waiting says so`, `a listing page with nothing handed over says so`.
2. **Leaving with edits:**
   - the back link, a Settings nav item, browser Back;
   - including a typed client secret, a tool verdict change, and step two.

   Expected:
   - it asks once; Cancel keeps the draft;
   - Discard puts back what was loaded and clears typed secrets;
   - a write that landed never asks;
   - a prefilled "Set it up" page that hasn't been touched doesn't ask.

   Tests: Task 2's `leaving with edits asks`, `an untouched request set-up leaves without asking`, `Discard puts back the loaded connector and clears a typed secret`; Task 3's `a tool verdict change asks before leaving`, `step two asks before leaving except through its own buttons`.
3. **A partial save:** the connector is saved but its client secret, key or tool permissions are not.
   Expected:
   - it stays on the page with today's copy, and Save retries the rest;
   - the list is fresh when the admin leaves.

   Tests: Task 2's `a client secret that fails after the save stays with its copy`; Task 3's `tool permissions that fail after the save stay with their copy`.
4. **The directory round trip.**
   Expected:
   - Find in directory → search → Set it up → back returns to the directory with the same search;
   - Add lands on the Connectors list.

   Tests: Task 1's `the directory remembers its search`; Task 2's `adding from the directory lands on the list`.
5. **Double submit, and Save while blocked.**
   Expected:
   - Enter plus a click sends one create or patch;
   - Save while host discovery or OAuth discovery is in flight sends nothing;
   - a write that lands after Discard-and-leave moves nobody.

   Tests: Task 2's and Task 3's `one request for two presses` and `Save waits for discovery`.

---

### Task 1: the connector routes and the directory address [tier: sensitive]

**Files:**
- Modify:
  - `packages/channel-web/src/lib/settings-route.ts`: the six kinds (call 1), their grammar and spelling, `settingsRouteTab` (all → `connectors`), and `allowedSettingsRoute` (non-admin → the default route).
  - `components/editor/EditorPage.tsx`: `backLabelFor` (the directory path → "Directory").
  - `components/admin/AdminShell.tsx`: `ConnectorsTab` draws for `tab === 'connectors'` (the list) and for `connector-directory` (`view="directory"`). The editor kinds draw nothing yet.
  - `components/settings/ConnectorsTab.tsx`: takes `view: 'list' | 'directory'` from the route instead of state. "Find in directory" calls `pushPath(<directory path>, { returnTo: currentPath() })`, and the directory's `onBack` pushes the Connectors list path.
  - `components/settings/ConnectorDirectory.tsx`: its search text starts from, and writes to, a module-level `rememberedDirectoryQuery` (call 2). It exports `forgetDirectoryQuery()` for tests.
- Test:
  - `lib/__tests__/settings-route.test.ts`;
  - `components/editor/__tests__/EditorPage.test.tsx`;
  - `components/admin/__tests__/AdminShell.test.tsx`;
  - the existing ConnectorsTab and ConnectorDirectory suites.

**Interfaces:**
- Produces, in `settings-route.ts`:

  ```ts
  | { kind: 'connector-new'; form: 'remote' | 'general' }
  | { kind: 'connector-edit'; connectorId: string }
  | { kind: 'connector-request'; connectorId: string }
  | { kind: 'connector-directory' }
  | { kind: 'connector-listing' }
  ```

- `ConnectorsTab({ view }: { view: 'list' | 'directory' })`.

- [ ] **Step 1: Failing tests.**

  A parse→path table, where each row is a path, the expected route and its canonical path:

  | Path | Route |
  |---|---|
  | `/workspace/settings/connectors/new` | `connector-new remote` |
  | `…/connectors/new/general` | `connector-new general` |
  | `…/connectors/c1/edit` | `connector-edit c1` |
  | `…/connectors/new/edit` | `connector-edit 'new'` |
  | `…/connectors/directory/edit` | `connector-edit 'directory'` |
  | `…/connectors/requests/edit` | `connector-edit 'requests'` |
  | `…/connectors/requests/c1/set-up` | `connector-request c1` |
  | `…/connectors/directory` | `connector-directory` |
  | `…/connectors/directory/set-up` | `connector-listing` |
  | `…/connectors/%E0%A4%A/edit`, `…/connectors/../edit`, `…/connectors/requests/../set-up`, `…/connectors/c1`, `…/connectors/requests/c1` | the `connectors` tab |
  | an id with a slash (`a%2Fb`) | round-trips encoded |

  Also assert:
  - `allowedSettingsRoute` sends a non-admin on each connector path to the default route;
  - `settingsRouteTab` is `connectors` for every kind;
  - `knownAppPath` accepts each canonical path;
  - `backLabelFor('…/connectors/directory') === 'Directory'` and `backLabelFor('…/connectors/c1/edit') === 'Connectors'`.

  In `AdminShell.test.tsx`:
  - `the directory address draws the directory under Connectors`;
  - `on a connector editor path Connectors is current and the list is not drawn`.

  In the ConnectorsTab and ConnectorDirectory suites:
  - `Find in directory pushes the directory address`;
  - `the directory's Back returns to the list address`;
  - `the directory remembers its search` (search, unmount, mount again: the field holds the text and the results are for it).
- [ ] **Step 2:** Run them; expect FAIL.
- [ ] **Step 3:** Implement. Keep parsing lenient the 3a way: a tail that can't be read is its tab.
- [ ] **Step 4:** Run `src/lib`, `src/components/editor`, `src/components/admin` and `src/components/settings` with `tsc -b`; expect PASS. Lint counts as in Global Constraints, then `pnpm lint:ui:prune` and `pnpm lint`.
- [ ] **Step 5:** Commit: `feat(web): Settings paths for the connector editors; the directory gets an address`.

### Task 2: the connector editor page and the general editor on it [tier: sensitive]

**Files:**
- Rename and modify (`git mv`):
  - `components/settings/ConnectorEditDialog.tsx` → `ConnectorEditorPage.tsx`;
  - `LegacyConnectorEditDialog.tsx` → `GeneralConnectorForm.tsx`;
  - their tests: `ConnectorEditDialog.test.tsx`, `ConnectorEditDialog.kind.test.tsx`, and the four `LegacyConnectorEditDialog.*.test.tsx`, renamed to match.
- Create:
  - `lib/connector-requests.ts`: `groupRequests` and its `RequestGroup` type, moved from `ConnectorsTab`.
  - `lib/connector-setup-handoff.ts`.
- Modify:
  - `AdminShell.tsx`: render `ConnectorEditorPage` for `connector-new`, `connector-edit`, `connector-request` and `connector-listing`, keyed by `settingsRoutePath(shown)`.
  - `ConnectorsTab.tsx`: the openers. Edit pushes `connector-edit`; a request's "Set it up" pushes `connector-request`; the chooser's `onChosen(kind)` pushes `connector-new { form: kind }`. The directory's `onSetUp(entry)` calls `holdListing(entry)`, then pushes `connector-listing`. Every push carries `{ returnTo: currentPath() }`. The dialog mount and its `editing` / `prefill` / `newKind` state go.
  - `__tests__/connector-access-coverage.test.ts`: the renamed path.
- Test: the renamed suites, plus `components/settings/__tests__/ConnectorEditorPage.test.tsx` for the page-level tests below.

**Interfaces:**
- `lib/connector-setup-handoff.ts`:
  - `holdListing(entry: DirectoryEntry): void`;
  - `heldListing(): DirectoryEntry | null` (not cleared by reading, so a re-render keeps it);
  - `forgetListing(): void`.
- `ConnectorEditorPage({ route }: { route: Extract<SettingsRoute, { kind: 'connector-new' | 'connector-edit' | 'connector-request' | 'connector-listing' }> })`.
  - It decides the editor the way the router does today: a prefill with an MCP server → remote; any other prefill → general (`prefillForGeneralForm`, `draftFromPrefill`); blank → `form`; an edit → by the loaded connector.
  - While loading, or after a failed load, it renders `EditorPage` titled "Edit connector" with the existing `AsyncState` copy and Try again.
  - Fallback path: the Connectors list. For `connector-listing` it is the directory.
- `ConnectorFormProps`: `{ isNew: boolean; connector?: Connector; prefill?: ConnectorPrefill; fallback: string; doneTo?: string }`.
  - `isNew` is explicit, because a general create from a request carries a draft `connector`.
  - `doneTo` is the Connectors list path for `connector-listing`.
- `GeneralConnectorForm(props: ConnectorFormProps)` renders its own `EditorPage` (call 8):
  - **Create:** `Form` → `FormActions submitLabel="Save" onCancel={exit.cancel} busy disabled={discoveringHosts}`.
  - **Edit:** `SaveBar dirty onDiscard onSave busy disabled={discoveringHosts}`.
  - **Dirty** is `!sameForm(form, baseline) || any typed client secret`. The baseline is the loaded or prefilled form; after a landed patch it is the saved form (call 5).
  - **Leave guard:** `useLeaveGuard(dirty || busy)`.
  - **A landed write:** release the guard, then `leaveThen(() => exit.done(doneTo))` (3b's rule).
  - The per-slot OAuth "advanced" `Collapsible` → package `Disclosure`.
- Request page copy:
  - **No longer waiting** (danger `Notice`, no form): "This request isn’t waiting any more. Someone may have set it up or dismissed it."
  - **Failed read:** "Couldn’t load requests waiting for approval.", with Try again.
- Listing page copy, with nothing held (`Notice` plus a secondary `Button` "Find in directory" that pushes the directory): "Open this listing again from the directory."
- **Remote paths until Task 3:** the page renders today's `RemoteMcpConnectorForm` dialog, open over the page. Its `onOpenChange(false)` calls `exit.cancel()` and its `onSaved` calls `exit.done(doneTo)`. This keeps them working on this branch; Task 3 replaces it.

- [ ] **Step 1: Failing tests.** Adapt the renamed suites to render through `RoutedAdminShell` (`initialRoute`), keeping every behavioural assertion. Dialog-only assertions (role `dialog`, its close button) become their page equivalents. Add:
  - `Edit opens the connector's page, and back returns to the list`;
  - `a failed connector load shows its error with Try again`;
  - `a request's Set it up opens the prefilled general editor` and `…the remote form when it names a server`;
  - `a request that isn't waiting says so`;
  - `a listing page with nothing handed over says so`;
  - `adding from the directory lands on the list`;
  - `leaving with edits asks`, `an untouched request set-up leaves without asking`;
  - `Discard puts back the loaded connector and clears a typed secret`;
  - `a client secret that fails after the save stays with its copy`, then Save retries only the secret;
  - `one request for two presses`;
  - `Save waits for discovery` (Save during host discovery sends nothing);
  - `the chooser's General opens …/connectors/new/general`.
- [ ] **Step 2:** Run them; expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `src/components/settings`, `src/components/admin`, `src/lib` and `src/__tests__/connector-access-coverage.test.ts` with `tsc -b`; expect PASS. Then check lint counts: `GeneralConnectorForm` must be well under 38. Run `pnpm lint:ui:prune` and `pnpm lint`.
- [ ] **Step 5:** Commit: `feat(web): the connector editor and the general connector form on pages`.

### Task 3: the remote MCP server form on the page [tier: sensitive]

**Files:**
- Modify:
  - `components/settings/RemoteMcpConnectorForm.tsx`;
  - `lib/use-tool-permissions.ts` (call 7);
  - `ConnectorEditorPage.tsx`: drop Task 2's dialog bridge;
  - `packages/ui/src/components/FormActions.tsx` (`cancelLabel`), plus its story, its test and `props.test-d.ts`.
- Test:
  - the `RemoteMcpConnectorForm.*.test.tsx` suites, adapted as in Task 2;
  - `lib/__tests__/use-tool-permissions.test.ts`;
  - the package `FormActions` test.

**Interfaces:**
- `FormActions` `cancelLabel?: string`, default "Cancel".
- `useToolPermissions(...)` also returns:
  - `edited: boolean`, true while the admin's own edits exist;
  - `resetEdits(): void`, which drops them.
- `RemoteMcpConnectorForm(props: ConnectorFormProps)` renders its own `EditorPage` (call 8). The title is "Add connector" or "Edit connector", and the description is today's, step two included.
  - **Create, step one:** `FormActions submitLabel="Add connector" onCancel={exit.cancel} busy disabled={blocked}`.
  - **Create, step two:** `FormActions submitLabel="Save" cancelLabel="Skip for now" onCancel={skip} busy disabled={toolsLoading}`. Both buttons release the guard and leave.
  - **Edit:** `SaveBar dirty onDiscard onSave busy disabled={blocked}`.
    - The bar shows when `ownEdits || toolPermissions.changes.length > 0`. The guard is `ownEdits || saving`, or always on in step two.
    - `ownEdits` covers: the draft differing from its baseline, the usage note, the key mode, a typed key, header value or secret, and `toolPermissions.edited`.
    - **Discard** puts back the baseline, clears typed values and calls `toolPermissions.resetEdits()`.
  - The local `Disclosure` wrapper over shadcn `Collapsible` is deleted. The headers and advanced sections use the package `Disclosure`, controlled with `open`/`onOpenChange`, because they open themselves on discovery (TASK-887).
  - The shadcn `Separator` goes. A package part or `Stack` spacing replaces it, per the reuse rule.

- [ ] **Step 1: Failing tests.**
  - The adapted suites: keep every behavioural assertion.
  - `FormActions renders cancelLabel`.
  - `use-tool-permissions: edited and resetEdits`.
  - Remote form, add:
    - `step two: Skip for now leaves, and Save writes every choice on screen`;
    - `step two asks before leaving except through its own buttons`;
    - `a tool verdict change asks before leaving`;
    - `pending suggestions show the save bar but leaving doesn't ask`;
    - `Discard clears a re-entered key and the admin's tool edits`;
    - `tool permissions that fail after the save stay with their copy`;
    - `one request for two presses`;
    - `Save waits for discovery`;
    - `the headers section opens itself when discovery says the server needs a key`.
- [ ] **Step 2:** Run them; expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:**
  - Run `pnpm --filter @project-ax/ui build && pnpm --filter @project-ax/ui test`.
  - Run channel-web's `src/components/settings`, `src/components/admin` and `src/lib` with `tsc -b`.
  - Check lint counts: `RemoteMcpConnectorForm` must be under 23.
  - The census `grep -rlF "components/ui/dialog" packages/channel-web/src --include='*.tsx' | grep -v test` prints nothing.
  - Run `pnpm lint:ui:prune` and `pnpm lint`.
- [ ] **Step 5:** Commit: `feat(web): the remote MCP server form on the connector page`.

### Task 4: docs and memory [tier: cheap]

**Files:**
- Modify:
  - **The S6b spec, "How it ships" item 3:**
    - S6b-3b's line: "Built (not merged)" → "Merged #1323".
    - S6b-3c's line gains the routes and calls 1–10 in brief.
  - **The roadmap S6b row:** "S6b-3b merged #1323; S6b-3c built (not merged; no PR yet)", with the census below.
  - **`docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`:** a "## S6b-3c follow-ups" section listing parked findings and rulings.
  - **Repo-root `DESIGN.md`:** extend the editor-pages paragraph with the connector paths.
- Create: `.claude/memory/decisions/2026-12-13-S6B3C-1.md` via `scripts/memory-write-target.sh --shard decisions S6B3C-1`.
  - Rows for calls 1–10 and every ruling made while building.
  - Never edit a root archive; no `Memory-Rewrite` trailer.

- [ ] **Step 1:** Write the docs. The census:

  ```bash
  grep -rlF "components/ui/dialog" packages/channel-web/src --include='*.tsx' | grep -v test
  grep -rlF "components/ui/collapsible" packages/channel-web/src --include='*.tsx' | grep -v test
  ```

  Expected: dialog finds none; collapsible finds only `TodayTaskGroup`, which S6b-4 must move before its ban.
- [ ] **Step 2:** Run `scripts/memory-append-check.sh origin/main`; expect ok. Commit: `docs: S6b-3c — connector editors on pages; roadmap and follow-ups`.

### Task 5: gate, security note, PR body [tier: standard]

- [ ] **Step 1:** Rebase check (Global Constraints).
- [ ] **Step 2:** Run the gate. Each command must exit 0:
  - `pnpm --filter @project-ax/ui build && pnpm --filter @project-ax/ui test`
  - `pnpm --filter @ax/channel-web test && pnpm --filter @ax/channel-web exec tsc -b`
  - `pnpm lint`
  - `node scripts/ui-suppressions-ratchet.mjs origin/main`
  - `scripts/memory-append-check.sh origin/main`
  - `pnpm build`, then `DOCKER_HOST=… pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`

  A container-slot timeout in a package this branch doesn't touch is rerun alone; record both runs. CI is the final word.
- [ ] **Step 3:** Walk `security-checklist` over the diff. Cite file:line for:
  - path ids through `parseIdSegment`;
  - `returnTo` only via `knownAppPath`;
  - the listing hand-off is in memory only, never in the URL or history;
  - typed secrets never reach the URL, history, the hand-off or a persisted snapshot, and Discard clears them;
  - request and listing text stays text nodes;
  - the routes are admin-only in the client.
- [ ] **Step 4:** Write the PR body to `~/ax-ui-eval/s6b-3c/pr-body.md`, outside the repo. Include:
  - the directive and calls 1–10;
  - the before/after flows: each editor opens, validates, saves, shows its errors, cancels and returns focus;
  - the new URLs;
  - a Chromium walk checklist: every Review Focus line at 1280px and 390px.

  End it with the attribution lines. Don't push.

## Self-review notes

- **Spec coverage, S6b-3c line:**
  - `LegacyConnectorEditDialog`: Task 2. `RemoteMcpConnectorForm`: Task 3. The `ConnectorEditDialog` router: Task 2.
  - Their `Collapsible`s → `Disclosure`: Tasks 2 and 3.
  - Routes, back and the guard: Task 1, plus the 3a pieces.
  - The spec's exit for S6b-3, that the dialog module has no importers: Task 3's census.
- **Type names across tasks:**
  - `SettingsRoute` kinds `connector-new` (`form`), `connector-edit`, `connector-request`, `connector-directory`, `connector-listing`;
  - `ConnectorFormProps` (`isNew`, `connector?`, `prefill?`, `fallback`, `doneTo?`);
  - `holdListing` / `heldListing` / `forgetListing`, `groupRequests`;
  - `useToolPermissions().edited` / `resetEdits`;
  - `FormActions` `cancelLabel`;
  - `EditorPage`, `useEditorExit().done/cancel`, `useLeaveGuard`, `leaveThen`, `pushPath`, `currentPath`.
- **Proportion:** the editors are 2.5k lines with 5k lines of tests. The plan names the behaviours to keep and the new tests; the adapted suites carry the rest.
