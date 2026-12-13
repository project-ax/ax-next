# S6b-3a — routed editors: the leave guard, Settings URLs, and the routine and task editors on pages

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the routine and task editors stop opening in dialogs. Each one becomes a page with its own URL, a back link to where it was opened, and a guard that asks before leaving with unsaved edits. To give the Settings editors URLs, Settings itself gets URLs.

**Architecture:**
- One small history module, `lib/app-history.ts`, does every push, replace and `popstate` in the app. Both shells go through it.
- A leave guard in `lib/leave-guard.tsx` sits in front of it. Pages turn the guard on while they hold edits; leaving then asks first ("Discard unsaved changes?").
- Settings, today a state-only swap in `App.tsx`, is driven by `/workspace/settings/…` paths with their own grammar, `lib/settings-route.ts`.
- A shared `EditorPage` (`DetailPage` + the back link + title focus + exits) hosts every editor in this PR, and S6b-3b/3c reuse it.

**Tech Stack:** React 19, TypeScript, `@project-ax/ui`, Vitest + Testing Library (jsdom), Playwright component tests in `packages/ui`.

**Spec:** `docs/superpowers/specs/2026-12-11-project-ax-ui-s6b-editing-design.md` ("How it ships" item 3), under `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` §6.3 rules 4 and 6. Roadmap row: S6b Editing model.

**User directive (binding on every task, review and before/after comparison), verbatim:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

## Calls this plan makes (the spec leaves them to the plan, or didn't foresee them)

1. **S6b-3 ships as three PRs, none stacked, each off main after the previous merges.** The spec allows a 3a/3b split "if one PR is too large".
   - **S6b-3a (this plan):** the routing pieces every editor needs, and the routines and tasks.
   - **S6b-3b:** SkillForm, Promote, AgentForm. AudienceDialog, ShareConfirmDialog and AppGrantEditor go onto `FormDialog`.
   - **S6b-3c:** the two connector editors, `LegacyConnectorEditDialog` (1,318 lines) and `RemoteMcpConnectorForm` (1,224), and the `ConnectorEditDialog` router.

   Task 8 amends the spec and the roadmap row.
2. **Settings gets URLs.** The spec says "a route under the existing WorkspaceShell routing", but Settings has none: `App.tsx:330-338` holds it in state, and `AdminShell.tsx:55-63` holds its tab in state. Four of the six editors live there.
   - Paths go under `/workspace/settings/…`, because `/admin/…` and `/settings/…` are API handler paths (104 and 41 handlers) and `/workspace/…` has none.
   - The static-files fallback serves `index.html` for any path not under `/api` (`static-files/src/plugin.ts:52-67`), so nothing changes on the server.
3. **"Back to where it was opened" rides in `history.state`.** The opener pushes the editor with `{ returnTo: <the path it was on> }`.
   - The browser keeps that state across a reload, so the back link still points at the opener after one.
   - A pasted link has no state, so the back link uses the route's natural parent.
   - `returnTo` is read only if it parses as a known app route (Task 2).
4. **Edit pages save through `SaveBar`; create pages keep a form footer.** An edit page has saved values for Discard to return to. A create page has none.
   - A bar that appears only once you type would hide the way forward on a blank form.
   - So create pages end with `FormActions`: Cancel, which leaves through the guard, and the editor's own submit label ("Start task", "Create").
   - This is the only place this PR departs from "each page saves through the S6b-2 save model". Sign-off: see the handoff.
5. **The two `taskMode` warnings ride on the bar.** "Saving these changes cancels any app updates still waiting to run" and the kind-switch warning were read through Save's `aria-describedby`.
   - `SaveBar` gains `warning?: string`: a text node in the bar, which Save's `aria-describedby` points to (Task 1).
6. **"Try again" becomes "Save" on an edit page.** The bar's words are fixed (rule 6).
   - The uncertain-result line becomes "We couldn’t confirm the result. Save sends the same change again."
   - On a create page, "Try again" stays the submit label.
7. **Rule-4 measurements for S6b-3b, recorded now so the 3b plan inherits them.**
   - A field whose value is a set picked from a list counts as **one field**: a people picker, a tool checklist, connector chips. A **sub-list** is a repeatable group of fields: credential slots, service rows, header rows, bundle files.
   - So **AudienceDialog** (one people field plus "Same people as…") and **AppGrantEditor** (connector, mode, tool checklist) are within the line, and go onto `FormDialog` `md`.
   - **ShareConfirmDialog** is a confirm with a second action ("Remove connections first"), so it goes onto `FormDialog` `sm`, not `ConfirmAction`.
   - **SkillForm** has bundle files and **Promote** has credential slots, so both become pages.

## Global Constraints

- **Process.**
  - Every `file:line` here is on `ac608fca0`. Once an earlier task has edited a file, find the code by its name.
  - `pnpm install` is done; rerun it after any merge that changes `pnpm-lock.yaml`.
  - Put `--filter` before the script name.
  - Run `pnpm --filter @project-ax/ui build` before any channel-web test.
  - Every channel-web test run also runs `pnpm --filter @ax/channel-web exec tsc -b`.
  - After any `ax-` class change in `packages/ui`, run `pnpm --filter @project-ax/ui gen`, then `pnpm --filter @ax/channel-web exec vitest run src/__tests__/composites-css.test.ts`.
  - **Docker:** `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock` for `stories:update` and the full suite.
  - **Lint one file without its frozen suppressions:**

    ```bash
    empty=$(mktemp -t s6b3a-supp).json && echo '{}' > "$empty"
    npx eslint --suppressions-location "$empty" <files> | grep -c "ax-ui/"
    ```

    The count must not go up for any file a task touches.
  - **Toasts in tests:** spy on `toast.show` (`admin/__tests__/StorageTab.test.tsx:178-193`).
  - **History in tests:**
    - jsdom implements `history.pushState`, `replaceState` and `back()`. `back()` dispatches `popstate` asynchronously, so await it with `waitFor`.
    - Reset with `window.history.replaceState(null, '', '/workspace')` in `beforeEach`.
- **Order.**
  - Tasks 1–3 first, in any order.
  - Task 4 needs Tasks 2 and 3.
  - Tasks 5–7 need Tasks 1 and 4.
  - Task 8 and then Task 9 go last.
- **Suppressions.**
  - After removing violations, run `pnpm lint:ui:prune` and stage `eslint-suppressions.json`. Never hand-edit it; never run `lint:ui:suppress`.
  - After a merge from main: `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs origin/main` prints `ok`.
- **Rebase check,** before Task 5, before Task 8 and before the PR:

  ```bash
  git fetch origin && git log --oneline HEAD..origin/main && git branch -r --list 'origin/design/project-ax-ui-*'
  ```

  If `origin/main` moved, run `git merge origin/main` once, keep both sides, regenerate `ui.css` and the suppressions as above, and rerun the finished tasks' suites.
  - **An S6b-4 branch may be in flight in another session.** It moves TaskForm's and TaskFinishDate's popovers onto the package `Popover`. If it merged first, keep its `SettingChip` and popover lines exactly as main has them.
- **Files this PR must not touch.**
  - TaskForm's `SettingChip` and its popover (`TaskForm.tsx:47`, `:107-120`, and the chips at `:333-422`), and `TaskFinishDate.tsx`. These belong to S6b-4.
  - The S6b-3b/3c editors and their hosts: `SkillForm`, `SkillsAppStore`, `AuthoredSkillsSection`, `AgentForm`, the connector editors, `ConnectorsTab`, `AudienceDialog`, `ShareConfirmDialog`, `AppGrantEditor`.
  - AgentView's rail `Sheet`, and TodayTaskGroup's `Collapsible`.
  - `packages/ui/src/components/Toast.tsx`.
- **Package rules.**
  - No `className`, `style` or `as` prop, and `renderToString` output has no `style=`.
  - Text is a text node, never an `aria-label` or `title`.
  - Every new prop joins `props.test-d.ts`.
- **Migration rules (function over look).**
  - Keep the request logic, the validation, the copy constants, the field order and the conflict path ("Reload and discard my changes").
  - Keep `onWriteSucceeded`/`onTaskWriteSucceeded` invalidation.
  - The page title and description are the dialog's title and description.
  - A dialog's "blocked while pending" becomes the guard being on while busy.
- **Leave-guard copy (fixed):**
  - title "Discard unsaved changes?"
  - description "You have changes that haven’t been saved. If you leave now, they’re lost."
  - confirm "Discard", `tone="danger"`
- **Kept product decision:** Escape does not leave Settings (TASK-475, `App.tsx:593-610`). The pinned test "Escape leaves Settings open" stays green.
- **Security.**
  - No new dependency. Task 9 walks `security-checklist` over the whole diff.
  - Path ids go through the existing `parseIdSegment` rules: a malformed escape, `.` or `..` is refused.
  - `returnTo` is used only if it parses as a known route, and it is re-serialized from the parse, never used raw.
  - No regex lookbehind (`no-lookbehind.test.ts`).

## Review Focus

1. **Every way out of an editor with edits:**
   - the back link, Settings' sidebar back and its tabs, the workspace sidebar, the user menu's Settings item;
   - browser Back;
   - reload or closing the tab.

   Expected:
   - in-app exits ask once; "Cancel" keeps the page and the draft;
   - "Discard" leaves for where the person was going;
   - browser Back asks the same way, and on Cancel the URL is the editor's again;
   - reload or tab close gets the browser's own prompt;
   - a save that landed never asks.

   Tests: Task 2 guard set; Task 5 `browser Back with edits asks…`; Task 6 `a Settings tab click with edits asks…`.
2. **A reload or a pasted link on every new path.** Malformed ids (`%E0%A4%A`, `..`), a routine that doesn't exist or was deleted, an edit link for a routine the person can't edit, and a non-admin on a Workspace defaults path.
   Expected: the right page reopens, or its own load error shows, or the person lands on the nearest page they're allowed. The shell never goes blank.
   Tests: Task 2 and 3 grammar tables; Task 5 `a reload on an edit link reopens the editor`; Task 7 `a non-admin on a defaults path lands on Routines`.
3. **History after saving.**
   - After **New task** → Start task, Back goes to Tasks, not to an empty New task form.
   - After an edit → Save, the person is back where they opened it, and Back doesn't reopen the editor with stale values.

   Tests: Task 5 `after Start task, Back goes to Tasks`; Task 6 `after Save the list shows the change`.
4. **Saving twice, or leaving mid-save.**
   - Enter twice, or Save while busy, sends one request.
   - Leaving while a save is in flight asks.
   - A save that lands after the person chose Discard-and-leave doesn't navigate them again.

   Tests: Task 5 `leaving while saving asks…`, `a late save after leaving moves nothing`.
5. **Focus.**
   - Opening an editor page focuses its title.
   - Leaving puts focus on the title of the page returned to, never `<body>`.
   - The guard's dialog returns focus to the control that tried to leave on Cancel.

   Tests: Task 4 focus set; Task 2 `Cancel returns focus…`.

## Accessibility contract

| Behaviour | Owner | Test |
|---|---|---|
| An editor page is a `DetailPage`: one `h1` (the title), a back link named "Back to {label}". The title takes focus on mount. | `EditorPage` | Task 4 |
| Leaving with edits opens an alertdialog titled "Discard unsaved changes?"; Cancel returns focus to the control that tried to leave. | leave guard | Task 2 |
| `SaveBar warning` is a text node in the bar, and Save's `aria-describedby` names it. | `SaveBar` | Task 1 |
| Settings' URL changes don't move focus on a tab click; opening Settings still focuses its title; closing still restores focus to the opener (`focusSettingsOpenerWhenReady`). | App, AdminShell | Task 3 (existing `settings-return-focus` tests stay green) |

---

### Task 1: `SaveBar warning` [tier: cheap]

**Files:**
- Modify: `packages/ui/src/components/SaveBar.tsx`
- Test: `packages/ui/src/components/__tests__/SaveBar.test.tsx`, `packages/ui/src/props.test-d.ts`

**Interfaces:**
- Produces: `SaveBarProps.warning?: string | undefined`. Tasks 5 and 6 use it.

- [ ] **Step 1: Failing tests** in `SaveBar.test.tsx`:
  - `warning: shows the text in the bar and Save is described by it`: render `<SaveBar dirty warning="Saving cancels updates." onDiscard={vi.fn()} />`, then expect `getByText('Saving cancels updates.')` inside the bar, and `getByRole('button', { name: 'Save' })` to have an accessible description `'Saving cancels updates.'` (`toHaveAccessibleDescription`).
  - `no warning, no description`: Save's `aria-describedby` is absent.

  In `props.test-d.ts`, `warning` accepts `string | undefined`.
- [ ] **Step 2:** Run `pnpm --filter @project-ax/ui exec vitest run src/components/__tests__/SaveBar.test.tsx`. Expect FAIL.
- [ ] **Step 3:** Implement. The warning is a `Text` (role `meta`) after "Unsaved changes", with a `useId` id; Save gets `aria-describedby={id}` only when `warning` is set.
- [ ] **Step 4:** Run the tests, then `pnpm --filter @project-ax/ui build` and `exec tsc -b`. Expect PASS.
- [ ] **Step 5:** Commit: `feat(ui): SaveBar warning — a text the Save button is described by`.

### Task 2: `app-history` and the leave guard [tier: sensitive]

**Files:**
- Create: `packages/channel-web/src/lib/app-history.ts`, `packages/channel-web/src/lib/leave-guard.tsx`
- Modify: `packages/channel-web/src/components/workspace/WorkspaceShell.tsx` (`navigate` at `:190-197`, the `popstate` listener at `:237-241`)
- Modify: `packages/channel-web/src/App.tsx` (mount `LeaveGuardHost` once, beside the toaster)
- Test: `packages/channel-web/src/lib/__tests__/app-history.test.ts`, `packages/channel-web/src/lib/__tests__/leave-guard.test.tsx`

**Interfaces:**
- Produces, from `lib/app-history.ts`:

  ```ts
  export function currentPath(): string;                       // location.pathname
  export function pushPath(path: string, opts?: { returnTo?: string }): void;
  export function replacePath(path: string, opts?: { returnTo?: string }): void;
  export function goBack(): void;                              // history.back()
  export function subscribePath(listener: (path: string) => void): () => void;
  export function useAppPath(): string;                        // useSyncExternalStore over the above
  export function readReturnTo(isKnown: (path: string) => string | null): string | null;
  ```

  - `pushPath` and `replacePath` write `{ returnTo }` into `history.state` when given. Without it they write `null`.
  - Listeners are told about every push and replace made here, and about every `popstate` that the guard lets through.
  - `readReturnTo` returns `isKnown(state.returnTo)`: the canonical path, or null.
- Produces, from `lib/leave-guard.tsx`:

  ```ts
  export function useLeaveGuard(active: boolean): { release(): void };
  export function leaveThen(go: () => void): void;   // runs go now if no guard is active, else asks first
  export function isLeaveGuarded(): boolean;
  export function LeaveGuardHost(): JSX.Element;    // the one ConfirmAction, mounted in App
  ```

  - Any number of guards may be on at once. `release()` turns its own guard off until `active` next goes from false to true.
  - While any guard is on, a `beforeunload` listener calls `preventDefault()`.
- `popstate` while guarded:
  - `app-history` restores the guarded entry by calling `history.pushState(stateBefore, '', pathBefore)`.
  - It asks. On Discard it releases every guard and calls `history.back()`; the `popstate` that follows passes through unasked, once.
  - On Cancel nothing else happens.
  - This is documented in the module: after a Cancel, the forward history is gone. Accepted.
- `WorkspaceShell.navigate(next, opts)` becomes `leaveThen(() => { setRoute(next); push/replace via app-history })`, with an `opts.force` that skips `leaveThen`, for exits a page makes after its own save.
- Its `popstate` listener becomes `subscribePath` and only calls `setRoute` when the parsed route differs from `routeNow.current`.
- The mount canonicalization (`:257-268`) stays a bare `replaceState`, keeping search and hash.

- [ ] **Step 1: Failing tests,** `app-history.test.ts`:
  - `pushPath writes returnTo into history.state and tells listeners`;
  - `replacePath without returnTo writes null state`;
  - `readReturnTo returns the canonical path only when isKnown accepts it` (cases: absent state, `{returnTo: 42}`, `{returnTo: '/evil'}` → null; `{returnTo: '/workspace/tasks'}` → `'/workspace/tasks'`);
  - `a popstate tells listeners the new path`.
- [ ] **Step 2: Failing tests,** `leave-guard.test.tsx`. Render a probe component that calls `useLeaveGuard(active)` and `<LeaveGuardHost />`.
  - `no guard: leaveThen runs at once, no dialog`.
  - `guarded: leaveThen asks with the fixed copy; Cancel keeps; Discard runs go once`. Check the title, description and "Discard" button text exactly as in Global Constraints.
  - `Cancel returns focus to the control that tried to leave`.
  - `release() lets the next leaveThen through without asking`.
  - `beforeunload is prevented only while a guard is on`: dispatch a cancelable `beforeunload` and check `defaultPrevented`.
  - `browser Back while guarded asks; Cancel puts the guarded path back; Discard goes back once`. Use `history.pushState` ×2, then `history.back()`, and `waitFor` the dialog. After Cancel, `location.pathname` is the guarded path. After Discard, it is the previous path and the listener was called once.
  - `two leaves while the dialog is open ask once`.
- [ ] **Step 3:** Run `pnpm --filter @ax/channel-web exec vitest run src/lib/__tests__/app-history.test.ts src/lib/__tests__/leave-guard.test.tsx`. Expect FAIL.
- [ ] **Step 4:** Implement both modules. Wire `WorkspaceShell` and mount `LeaveGuardHost` in `App.tsx` outside the workspace `ErrorBoundary`, next to the toaster (`App.tsx:637-640`). The dialog is the package `ConfirmAction` in controlled mode.
- [ ] **Step 5:** Run the two new suites plus `src/components/workspace/__tests__/WorkspaceShellRouting.test.tsx`, `WorkspaceSettingsRoute.test.tsx` and `src/lib/__tests__/workspace-route.test.ts`, then `tsc -b`. Expect PASS, with no existing test edited except to import from `app-history`.
- [ ] **Step 6:** Commit: `feat(web): app-history and the leave guard — one place for pushes and Back, and a Discard question before leaving edits`.

### Task 3: Settings URLs [tier: sensitive]

**Files:**
- Create: `packages/channel-web/src/lib/settings-route.ts`
- Modify:
  - `packages/channel-web/src/App.tsx` (`:330-338`, `:385-401`, `:612-635`, and the Slack returns at `:157-195`, `:320-338`)
  - `packages/channel-web/src/components/admin/AdminShell.tsx`
  - `packages/channel-web/src/components/admin/AdminSidebar.tsx` (exports a `SETTINGS_TAB_LABELS` record for the back label)
  - `packages/channel-web/src/components/routines/RoutinesTab.tsx` (the category comes from the route)
- Test: `packages/channel-web/src/lib/__tests__/settings-route.test.ts`, `packages/channel-web/src/__tests__/settings-url.test.tsx`

**Interfaces:**
- Produces, from `lib/settings-route.ts`:

  ```ts
  export type RoutineCategory = 'scheduled' | 'self-improvement' | 'defaults';
  export type SettingsRoute =
    | { kind: 'settings'; tab: AdminTabId; category?: RoutineCategory }
    | { kind: 'routine-new'; agentId: string }
    | { kind: 'routine-edit'; agentId: string; routineId: string }
    | { kind: 'default-routine-new' }
    | { kind: 'default-routine-edit'; id: string };
  export const SETTINGS_ROOT_PATH = '/workspace/settings';
  export function parseSettingsRoute(pathname: string): SettingsRoute | null; // null = not a Settings path
  export function settingsRoutePath(route: SettingsRoute): string;
  export function knownAppPath(path: string): string | null; // canonical path if Settings or workspace grammar reads it, else null
  ```

  `knownAppPath` is the `isKnown` for `readReturnTo`. A workspace path counts only if `workspaceRoutePath(parseWorkspaceRoute(p)) === p`; anything else is null.
- Paths (one spelling each):

  | Route | Path |
  |---|---|
  | settings | `/workspace/settings/<tab>`; Routines with a category: `/workspace/settings/routines/<category>`; `scheduled` is the default and is left off |
  | routine-new | `/workspace/settings/routines/agents/<agentId>/new` |
  | routine-edit | `/workspace/settings/routines/agents/<agentId>/<routineId>/edit` |
  | default-routine-new | `/workspace/settings/routines/defaults/new` |
  | default-routine-edit | `/workspace/settings/routines/defaults/<id>/edit` |

  Ids decode with the same rules as `parseIdSegment` in `workspace-route.ts`; export it from there rather than copying it. Parsing is lenient like the workspace grammar:
  - a bare `/workspace/settings` and an unknown tab are `{kind:'settings', tab:'skills'}`;
  - an editor path that can't be read is its tab.

  `parseWorkspaceRoute` is unchanged: it never sees a Settings path while Settings is showing.
- App:
  - `const path = useAppPath()`; Settings shows iff `parseSettingsRoute(path) !== null`. The `adminSettingsOpen` and `adminSettingsTab` state goes.
  - Opening: `leaveThen(() => pushPath(settingsRoutePath({kind:'settings', tab}), { returnTo: currentPath() }))`.
  - Closing (the sidebar back, the phone back): `leaveThen(() => readReturnTo(knownAppPath) !== null ? goBack() : pushPath('/workspace'))`.
  - The `settingsCloseArmed` focus restore runs whenever Settings goes away, whether by the back button or browser Back.
  - The Slack returns: `replacePath('/workspace/settings/slack')` in the effect that strips the query, admin only, as today.
  - The admin-only rule stays: a non-admin on an admin-only tab, or on any `default-routine-*` path, sees the default tab. The URL is replaced to match.
- `AdminShell` props become `{ isAdmin, route: SettingsRoute, onNavigate(route: SettingsRoute): void, onClose, backLabel }`.
  - `onNavigate` is `leaveThen(() => pushPath(settingsRoutePath(route)))`.
  - `initialTab` and the `activeTab` state go.
  - For editor kinds, the sidebar shows Routines as active and the body renders the editor page (Tasks 6 and 7). Until those land, an editor kind renders the Routines tab.
- `RoutinesTab` takes `category` and `onCategory` from the route when it has no `agentId`.

- [ ] **Step 1: Failing grammar tests,** `settings-route.test.ts`. Use a table of path → route → canonical path covering:
  - every row above;
  - `/workspace/settings` → skills;
  - `/workspace/settings/nope` → skills;
  - `/workspace/settings/routines/scheduled` → canonical `/workspace/settings/routines`;
  - ids with `%2F` round-trip; `%E0%A4%A` and `..` are refused (the path reads as the Routines tab);
  - `/workspace/tasks` → `parseSettingsRoute` null.

  Plus `knownAppPath`: `'/workspace/tasks'` → itself; `'/workspace/agents/a/settings'` → null (not canonical); `'https://x/y'`, `'//x'`, `'/api/x'` → null.
- [ ] **Step 2: Failing app tests,** `settings-url.test.tsx`. Use App's existing test harness from `__tests__/settings-return-focus.test.tsx`.
  - `opening Settings from the user menu goes to /workspace/settings/skills and focuses its title`.
  - `a tab click pushes its path; browser Back returns to the previous tab`.
  - `a reload on /workspace/settings/branding opens Branding`.
  - `the sidebar back returns to the workspace path Settings was opened from, and focus goes to the opener`.
  - `browser Back from Settings returns to the workspace`.
  - `a non-admin on /workspace/settings/connectors lands on Skills and the URL says so`.
  - `an admin back from Slack lands on /workspace/settings/slack`.
  - `Escape leaves Settings open` (moved or kept; still pinned).
- [ ] **Step 3:** Run both suites. Expect FAIL.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** Run them plus every existing App, AdminShell, AdminSidebar, RoutinesTab and settings-return-focus suite (`grep -rl "AdminShell\|onOpenAdminSettings\|adminSettings" src --include='*.test.tsx'`), then `tsc -b`. Expect PASS. Existing tests may change only where they asserted the old state-only behaviour; list each such change in the report.
- [ ] **Step 6:** Commit: `feat(web): Settings URLs — /workspace/settings/<tab>, so Settings links, reloads and goes Back`.

### Task 4: `EditorPage` [tier: standard]

**Files:**
- Create: `packages/channel-web/src/components/editor/EditorPage.tsx`
- Modify: `packages/channel-web/src/__tests__/page-convention.test.ts` (sweep the new file)
- Test: `packages/channel-web/src/components/editor/__tests__/EditorPage.test.tsx`

**Interfaces:**
- Consumes: `readReturnTo`, `pushPath`, `replacePath`, `goBack` (Task 2); `knownAppPath` (Task 3); `parseWorkspaceRoute` and `parseSettingsRoute` for the label.
- Produces:

  ```ts
  export interface EditorPageProps {
    title: string;
    description?: string | undefined;
    /** Where back goes when the page was reached by a link, not opened from somewhere. A canonical app path. */
    fallback: string;
    children: ReactNode;
  }
  export function EditorPage(props: EditorPageProps): JSX.Element;
  /** For the editor inside: leave after a landed save (no question), back to the opener or to `to`. */
  export function useEditorExit(): { done(to?: string): void; cancel(): void };
  export function backLabelFor(path: string): string;
  ```

  - `EditorPage` renders `DetailPage` with `back={{ label: backLabelFor(target), href: target, onNavigate }}` and `titleRef`. The title takes focus in a layout effect on mount.
  - `target` is `readReturnTo(knownAppPath) ?? fallback`.
  - `onNavigate` is `leaveThen(() => fromOpener ? goBack() : pushPath(target))`.
  - `done(to)` releases every guard, then:
    - with `to`, `replacePath(to)`;
    - otherwise `goBack()` if opened from somewhere, else `replacePath(fallback)`.
  - `cancel()` is the back link's action.
  - `backLabelFor` names a workspace path's kind (Today, Tasks, Task, Check-in, Chat, Agent settings) or a Settings tab's nav label (`SETTINGS_TAB_LABELS`).

- [ ] **Step 1: Failing tests:**
  - `opened from a page: back says "Back to Tasks" and goes back in history`;
  - `reached by a link: back goes to the fallback`;
  - `a returnTo that isn't a known path is ignored`;
  - `the title has focus on mount`;
  - `done() leaves without asking even with a guard on, and done(to) replaces the entry`;
  - `cancel with a guard on asks first`;
  - `leaving puts focus on the next page's title`: render a two-route harness and check `document.activeElement` is not `body`.
- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS) with `tsc -b` and the page-convention test.
- [ ] **Step 5:** Commit: `feat(web): EditorPage — the DetailPage every routed editor sits on`.

### Task 5: the task editor on a page [tier: sensitive]

**Files:**
- Modify:
  - `packages/channel-web/src/lib/workspace-route.ts`: add `{ kind: 'task-new' }` at `/workspace/tasks/new` and `{ kind: 'task-edit'; agentId; routineId }` at `/workspace/tasks/<agentId>/<routineId>/edit`.
  - `WorkspaceShell.tsx`: render them.
  - `TasksPage.tsx:90-110`: New task becomes `leaveThen(() => pushPath('/workspace/tasks/new', { returnTo: currentPath() }))`.
  - `TaskPage.tsx`: every `onEdit` at `:541`, `:647-650`, `:690`, `:753`, `:771`, `:797` pushes the edit path with `returnTo`.
  - `TaskForm.tsx`:
    - the sticky footer at `:508-519` goes;
    - edit mode: `SaveBar dirty busy disabled warning`;
    - create mode: `FormActions` with Cancel (`useEditorExit().cancel`) and "Start task" / "Try again";
    - the `Collapsible` "More options" at `:427-487` becomes a package `Disclosure` with summary "More options", replacing the ⋯ toggle;
    - `useLeaveGuard(dirty || busy)`.
  - `RoutineEditor.tsx`: `taskMode` passes `dirty` and the discard action down.
- Create: `packages/channel-web/src/components/workspace/TaskEditorPage.tsx`
- Delete: `packages/channel-web/src/components/workspace/TaskDialog.tsx`, and fold `__tests__/TaskDialog.test.tsx` into `__tests__/TaskEditorPage.test.tsx`.
- Test: `workspace-route.test.ts`, `TaskEditorPage.test.tsx`, `TaskForm.test.tsx` (adapt), `TasksPage`/`TaskPage` tests that opened the dialog.

**Interfaces:**
- Consumes: `EditorPage`, `useEditorExit` (Task 4); `useLeaveGuard` (Task 2); `SaveBar warning` (Task 1); `useRoutineDraft().dirty` (`use-routine-draft.ts:116`).
- `TaskEditorPage({ route, onTaskWriteSucceeded })`:
  - create: title "New task". It loads `workspaceApi.taskAgents()` and keeps TaskDialog's loading, error and "No agents are available…" states (`TaskDialog.tsx:44-49`).
  - edit: title "Edit task".
  - fallback: create → `/workspace/tasks`; edit → the task's path.
  - after a landed write: `onTaskWriteSucceeded()`, then:
    - create → `done(<new task path>)`;
    - edit → `done()`.
- Discard on an edit page puts the loaded definition back. That is the draft's `initial`; add `reset()` to `useRoutineDraft` if it lacks one.

- [ ] **Step 1: Failing grammar rows:**
  - `/workspace/tasks/new` → task-new;
  - `/workspace/tasks/a/r/edit` → task-edit;
  - `/workspace/tasks/a/r/edit/x` → task-edit (tail dropped);
  - `/workspace/tasks/a/new` → task (two ids, a routine called "new");
  - canonical round-trips.
- [ ] **Step 2: Failing behaviour tests** in `TaskEditorPage.test.tsx`. Carry over every TaskDialog test, re-aimed at the page, plus:
  - `New task opens /workspace/tasks/new with the agent list, focus on "New task"`;
  - `after Start task, the URL is the new task and Back goes to Tasks`;
  - `Edit opens …/edit; Save sends one patch, then returns to the task, which shows the change`;
  - `Discard puts the saved values back and the bar goes`;
  - `browser Back with edits asks; Cancel keeps the draft`;
  - `leaving while saving asks`;
  - `a late save after leaving moves nothing`: Discard-and-leave mid-save, then resolve the save, and the path is unchanged;
  - `a reload on an edit link reopens the editor with the saved values`;
  - `the waiting-updates warning describes Save`;
  - `More options is a disclosure that opens the custom schedule`;
  - `an edit link for a routine that can't be read shows the load error`.
- [ ] **Step 3–5:** Run (FAIL), implement, run every task suite: `pnpm --filter @ax/channel-web exec vitest run src/components/workspace src/lib/__tests__/workspace-route.test.ts`, then `tsc -b` and lint. The single-file lint count for `TaskForm.tsx` goes down: the footer's arbitrary classes are gone.
- [ ] **Step 6:** `pnpm lint:ui:prune`, then commit: `feat(web): the task editor on a page — /workspace/tasks/new and …/edit, the save bar on edits, More options as a Disclosure; TaskDialog deleted`.

### Task 6: the Settings routine editor on a page [tier: standard]

**Files:**
- Modify:
  - `RoutinesList.tsx`:
    - "New routine" (`:217-237`) and the pencil (`:316-323`) push `routine-new` / `routine-edit` with `returnTo`;
    - the editor `Dialog` at `:407-439`, `editing`, `creating`, `editorPending` and `saved()` go;
    - `createRequest`, `hideCreateAction` and their effect (`:46-49`, `:86-88`) go: no caller passes them.
  - `RoutineEditor.tsx` (the Settings `RoutineForm`, `:161-541`):
    - the action row (`:503-529`) goes; the Enabled switch moves into the form as its last field;
    - edit: `SaveBar dirty busy disabled={invalid} warning`;
    - create: `FormActions` (Cancel, "Create");
    - the "Optional settings" `Collapsible` (`:442-472`) becomes a `Disclosure`;
    - `useLeaveGuard(dirty || busy)`.
  - `AdminShell.tsx`: render `RoutineEditorPage` for `routine-new` / `routine-edit`.
- Create: `packages/channel-web/src/components/routines/RoutineEditorPage.tsx`
- Test: `routines/__tests__/RoutinesList.test.tsx`, `RoutineEditor.test.tsx`, `RoutineEditor.methods.test.tsx` (adapt), `routines/__tests__/RoutineEditorPage.test.tsx` (new)

**Interfaces:**
- `RoutineEditorPage({ route })`:
  - titles "New routine" / "Edit routine", description "Set the trigger and the work this agent should do." (from `RoutinesList.tsx:420-425`);
  - fallback `/workspace/settings/routines`;
  - the agent name comes from `useAgentStore()`, as `nameFor` does today;
  - after a landed write, `done()`.
- The agent settings Routines section (`RoutinesTab.tsx:51`, `origin="default"`) has a pencil for each routine it can edit. That pencil pushes `routine-edit` with `returnTo` set to the agent settings path, so Back returns there.

- [ ] **Step 1: Failing tests:**
  - `New routine for X opens …/agents/X/new focused on "New routine"`;
  - `Create saves once and Back is not the empty form`;
  - `the pencil opens …/edit; Save returns to the list, which shows the change`;
  - `from agent settings, the pencil's editor goes back to agent settings`;
  - `a Settings tab click with edits asks, and Cancel keeps the draft`;
  - `Enabled is in the form and saves with Save`;
  - `Optional settings is a disclosure`;
  - `a reload on an edit link reopens it`;
  - `the conflict Notice still offers "Reload and discard my changes"`.
- [ ] **Step 2–4:** Run (FAIL), implement, run `src/components/routines` and `src/components/admin` with `tsc -b` and lint.
- [ ] **Step 5:** `pnpm lint:ui:prune`, then commit: `feat(web): the Settings routine editor on a page — New routine and Edit routine get URLs; the list's editor dialog is gone`.

### Task 7: the Workspace defaults editor on a page [tier: standard]

**Files:**
- Modify:
  - `admin/DefaultRoutinesSection.tsx`:
    - the create `Dialog` + `DialogTrigger` (`:146-175`) becomes a button pushing `default-routine-new` with `returnTo`;
    - the edit `Dialog` (`:192-231`) becomes the row action pushing `default-routine-edit`;
    - `editingId`, `editingInitial`, the load effect (`:68-92`) and `showNew` move to the page.
  - `RoutineEditor.tsx` `DefaultRoutineEditor` (`:141-160`): the same create/edit save shapes as Task 6.
  - `AdminShell.tsx`: render the page.
- Create: `packages/channel-web/src/components/admin/DefaultRoutineEditorPage.tsx`
- Test: `admin/__tests__/DefaultRoutinesSection.test.tsx` (adapt), `admin/__tests__/DefaultRoutineEditorPage.test.tsx`

**Interfaces:**
- `DefaultRoutineEditorPage({ route })`:
  - titles "Create a default routine" / "Edit default routine: {id}", kept from the dialogs (`:160`, `:201`); `{id}` is a text node;
  - fallback `/workspace/settings/routines/defaults`;
  - it loads with `getDefaultRoutine(id)` and saves with `upsertDefaultRoutine` / `updateDefaultRoutine`, as today;
  - after a landed write, `done()`.
- Admin only: a non-admin never renders it (Task 3's rule).

- [ ] **Step 1: Failing tests:**
  - `Create a default routine opens its page; Create saves once and lands on Workspace defaults`;
  - `Edit loads the definition; a failed load shows its error with Try again`;
  - `Save returns to Workspace defaults, which re-reads`;
  - `a non-admin on a defaults path lands on Routines`;
  - `leaving with edits asks`.
- [ ] **Step 2–4:** Run (FAIL), implement, run `src/components/admin` with `tsc -b` and lint.
- [ ] **Step 5:** `pnpm lint:ui:prune`, then commit: `feat(web): Workspace defaults editor on a page — the last routine editor dialog is gone`.

### Task 8: docs and memory [tier: cheap]

**Files:**
- Modify:
  - the S6b spec: "How it ships" item 3 → 3a/3b/3c, the Settings-URL and `returnTo` calls, and the create/edit save split (calls 1–7 above);
  - the roadmap S6b row: "S6b-3a built (…)";
  - `docs/superpowers/plans/2026-11-24-project-ax-ui-s3-followups.md` (a "## S6b-3a follow-ups" section);
  - `packages/channel-web/DESIGN.md`: one paragraph on editor pages, the leave guard and the Settings paths.
- Create: `.claude/memory/decisions/2026-12-12-S6B3A-1.md` with `scripts/memory-write-target.sh --shard decisions S6B3A-1`. Rows for calls 1–7 and any ruling made while building.

- [ ] **Step 1:** Write the docs, plus a census for the roadmap row:

  ```bash
  grep -rlF "components/ui/dialog" packages/channel-web/src --include='*.tsx' | grep -v test
  grep -rlF "components/ui/collapsible" packages/channel-web/src --include='*.tsx' | grep -v test
  ```

  Expected: `TaskDialog`, `RoutinesList` and `DefaultRoutinesSection` are gone from the dialog list, and `RoutineEditor` and `TaskForm` from the collapsible list. TaskForm may still import the shadcn `popover` until S6b-4 merges.
- [ ] **Step 2:** Run `scripts/memory-append-check.sh origin/main`; expect ok. Commit: `docs: S6b-3a — the spec's three-way split, Settings URLs, the leave guard; roadmap and follow-ups`.

### Task 9: gate, security note, PR body [tier: standard]

- [ ] **Step 1:** Rebase check (Global Constraints).
- [ ] **Step 2:** Run the gate, each command exiting 0:
  - `pnpm --filter @project-ax/ui build && pnpm --filter @project-ax/ui test`
  - `pnpm --filter @ax/channel-web test && pnpm --filter @ax/channel-web exec tsc -b`
  - `pnpm lint`
  - `node scripts/ui-suppressions-ratchet.mjs origin/main`
  - `DOCKER_HOST=… pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`

  A container-slot timeout in a package this branch doesn't touch is rerun alone; record both runs.
- [ ] **Step 3:** Walk `security-checklist` over the diff. Cite file:line for:
  - path ids through `parseIdSegment`;
  - `returnTo` accepted only via `knownAppPath` and re-serialized;
  - no path text put into `href` except a canonical path from a parse;
  - the guard can't be used to trap someone: Discard always leaves, and `beforeunload` is only the browser's own prompt.
- [ ] **Step 4:** Write the PR body to `~/ax-ui-eval/s6b-3a/pr-body.md` (outside the repo). Include:
  - the user directive;
  - calls 1–7;
  - the before/after flows: each editor opens, validates, saves, shows its errors, cancels and returns focus;
  - the new URLs;
  - a Chromium walk checklist: every Review Focus line at 1280px and 390px.

  End it with the attribution lines. Don't push.

## Self-review notes

- **Spec coverage:**
  - Rule 4 for the routine/task editors: Tasks 5–7.
  - Routes with back + guard: Tasks 2–4.
  - Collapsibles → `Disclosure`: Tasks 5 and 6.
  - Save model: Tasks 5–7 plus call 4.
  - The AudienceDialog/AppGrantEditor measurement: call 7.
  - The ban: S6b-4, not here.
  - AgentForm's page swap: S6b-3b. With Task 3's Settings URLs in place, it gets `/workspace/settings/agents/<id>`.
- **Type names used across tasks:** `SettingsRoute`, `knownAppPath`, `readReturnTo`, `useLeaveGuard`, `leaveThen`, `EditorPage`, `useEditorExit().done/cancel`, `SaveBarProps.warning`.
