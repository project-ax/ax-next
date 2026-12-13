# S6b-3b — the skill, agent and Promote editors on pages; the sharing and app-grant dialogs on `FormDialog`

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the skill editor, the agent editor and Promote skill stop opening in dialogs or swapping out the page. Each becomes a Settings page with its own URL, a back link to where it was opened, and the leave guard. The three dialogs within rule 4's line (who can use an agent, the share confirmation, an app's connector grant) move onto the package `FormDialog`.

**Architecture:**
- Everything S6b-3a built is reused as is: `lib/app-history.ts`, `lib/leave-guard.tsx`, `EditorPage`/`useEditorExit`, the Settings grammar in `lib/settings-route.ts`, `SaveBar` (with `warning`), `FormActions`, `Disclosure`, `FormDialog`.
- `lib/settings-route.ts` gains seven editor routes (Task 1). `AdminShell` renders each page; the nav item that owns it stays current (`settingsRouteTab`).
- Openers push the editor path with `{ returnTo: currentPath() }` through `leaveThen`, the 3a pattern (`RoutinesList.tsx` `openEditor`).

**Tech Stack:** React 19, TypeScript, `@project-ax/ui`, Vitest + Testing Library (jsdom).

**Spec:** `docs/superpowers/specs/2026-12-11-project-ax-ui-s6b-editing-design.md` ("How it ships" item 3, S6b-3b), under `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` §6.3 rules 4–6. S6b-3a's plan (`docs/superpowers/plans/2026-12-12-project-ax-ui-s6b-3a-routed-editors.md`) and decisions shard (`.claude/memory/decisions/2026-12-12-S6B3A-1.md`) are the precedent; its rule-4 measurements (row "Rule-4 measurements for 3b") bind this plan.

**User directive (binding on every task, review and before/after comparison), verbatim:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

## Calls this plan makes (the spec leaves them to the plan, or didn't foresee them)

1. **Every 3b editor page lives under Settings,** including the skill editor opened from an agent's settings. This follows 3a, where agent settings' routine pencil opens the Settings routine editor with `returnTo` set to agent settings.
   - Agent settings is drawn by the mounted `AgentView` (TASK-888, so a streaming reply survives). A route inside it would thread editor state through `AgentView` and `AgentSettings`.
   - Cost: "Create" in an agent's Skills leaves the workspace for Settings; back returns to that agent's Skills.
2. **The routes** (all under `/workspace/settings`):

   | Route | Path | Who |
   |---|---|---|
   | `skill-new` | `…/skills/new` | anyone |
   | `skill-new` + `agentId` | `…/skills/agents/<agentId>/new` (the new skill is attached to that agent, as the agent page's Create does today) | anyone |
   | `skill-edit` | `…/skills/<skillId>/edit` | anyone (own skills) |
   | `workspace-skill-new` | `…/skills/workspace/new` | admin |
   | `workspace-skill-edit` | `…/skills/workspace/<skillId>/edit` | admin |
   | `agent-new` | `…/agents/new` | anyone (agents are owner-scoped) |
   | `agent-edit` | `…/agents/<agentId>/edit` | anyone |
   | `skill-promote` | `…/agents/<agentId>/authored/<skillId>/promote` | admin |

   - `…/<id>/edit` is matched before `new`, so an id that is literally `new`, `workspace` or `agents` still has an edit link (3a's rule).
   - A non-admin on a workspace-skill path lands on Skills; on a promote path, on that agent's edit page.
3. **Save model, as 3a:** edit pages save through `SaveBar` (Discard puts back what was loaded); create pages end with `FormActions`.
   - Create labels are kept: "Create skill", "Save" (New agent), "Promote".
   - Edit pages: the skill editor's "Save changes" and the agent form's "Save" become the bar's "Save".
   - After a write that landed, `done()`: back to the opener (today the dialog closed, or the agent form returned to the list).
4. **The agent editor's sub-sections stay on its edit page:** Skills (`SkillAttachmentsSection`, with its own S6b-2 `SaveBar`) and, for admins, Authored Skills.
   - `SkillAttachmentsSection` turns the leave guard on while it holds edits or is saving. Leaving the page used to drop them silently; the anti-goal forbids that.
5. **Promote opens its own page,** from the agent's edit page. Opening it with unsaved agent edits asks first (the guard).
   - Cost: the dialog used to sit over the form, keeping those edits.
6. **ShareConfirmDialog's second action ("Remove connections first") moves into the body,** under the connections line, as a package `Button intent="secondary"`. `FormDialog` keeps one submit; no new package prop.
   - Cost: the button leaves the footer.
7. **`SkillsAppStore` remembers its picked agent and its tab for the session,** in a module-level `Map` keyed by the agent-settings agent id (`''` for Settings > Skills). Coming back from an editor lands on the same agent and tab.
   - Before, the dialog sat over the store, so nothing was lost. A reload still starts fresh, as it does today.
8. **Adopt** (an authored draft into the person's own skills) still ends in the editor: it pushes `skill-edit` for the adopted copy.
9. **Skill edit pages' description says "your agent"** when not opened from an agent (`skill-edit` carries no agent).
   - The dialog named the agent when opened from agent settings.
   - `skill-new` with `agentId` names it through `useAgentStore()`, falling back to "your agent".

## Global Constraints

- **Process.**
  - Every `file:line` here is on `69abdf5a5`. Once an earlier task has edited a file, find the code by its name.
  - Run `pnpm install` once in the new worktree, and again after any merge that changes `pnpm-lock.yaml`.
  - Put `--filter` before the script name.
  - Run `pnpm --filter @project-ax/ui build` before any channel-web test.
  - Every channel-web test run also runs `pnpm --filter @ax/channel-web exec tsc -b`.
  - **Docker:** `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock` for the full suite.
  - **Lint one file without its frozen suppressions:**

    ```bash
    empty=$(mktemp -t s6b3b-supp).json && echo '{}' > "$empty"
    npx eslint --suppressions-location "$empty" <files> | grep -c "ax-ui/"
    ```

    The count must not go up for any file a task touches, and should go down where a package part replaces raw markup.
  - **Toasts in tests:** spy on `toast.show` (`admin/__tests__/StorageTab.test.tsx`).
  - **History in tests:**
    - `window.history.replaceState(null, '', '/workspace')` in `beforeEach`.
    - `back()` dispatches `popstate` asynchronously, so await it with `waitFor`.
    - Admin-shell suites render through `components/admin/__tests__/routed-admin-shell.tsx` (`RoutedAdminShell`).
- **Order.**
  - Task 1 first.
  - Tasks 2 and 3 are independent of everything else.
  - Tasks 4 and 5 need Task 1. Task 6 needs Task 5.
  - Task 7 and then Task 8 go last.
- **Suppressions.**
  - After removing violations, run `pnpm lint:ui:prune` and stage `eslint-suppressions.json`. Never hand-edit it; never run `lint:ui:suppress`.
  - After a merge from main: `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs origin/main` prints `ok`.
- **Rebase check,** before Task 4, before Task 7 and before the PR:

  ```bash
  git fetch origin && git log --oneline HEAD..origin/main && git branch -r --list 'origin/design/project-ax-ui-*'
  ```

  If `origin/main` moved, run `git merge origin/main` once, keep both sides, regenerate the suppressions as above, and rerun the finished tasks' suites.
- **Files this PR must not touch.**
  - S6b-3c: `LegacyConnectorEditDialog`, `RemoteMcpConnectorForm`, `ConnectorEditDialog`, `ConnectorsTab`.
  - S6b-4 (may be in flight in another session): `TaskForm`'s `SettingChip` and popover, `TaskFinishDate.tsx`.
  - `AgentView`'s rail `Sheet`, `TodayTaskGroup`'s `Collapsible`, `packages/ui/src/components/Toast.tsx`.
  - `AgentView.tsx` and `AgentSettings.tsx` (call 1), except `AgentSettings`' one `SkillsAppStore` line if Task 4's props need it.
  - The 3a editors and `lib/app-history.ts` / `lib/leave-guard.tsx`. A gap there is a ruling, not an edit.
- **Package rules.** No `className`, `style` or `as` prop; text is a text node, never an `aria-label` or `title`; every new prop joins `props.test-d.ts`. This plan adds no package prop; if a task finds it needs one, that is a ruling.
- **Migration rules (function over look).**
  - Keep the request logic, validation, copy, field order, error copy and load-failure paths. Examples:
    - `SkillForm`'s live parse and save gates;
    - `AgentForm`'s TASK-147 bare-agent gate, #401 `effectiveModelId`, TASK-1214 tool catalog, TASK-989 identity lock;
    - `AudienceDialog`'s fresh-read-then-widen check;
    - `AppGrantEditor`'s savable-key rule.
  - The page or dialog title and description are the old dialog's.
  - "Blocked while pending" in a dialog becomes the guard being on while busy.
  - **Reuse first:** a caller that keeps its own `busy`/`error` state only to drive a dialog footer is a review finding (spec, "Decisions"). `FormDialog` owns busy, the error `Notice`, close-on-success, Escape/overlay while pending, and focus return.
  - Inner `disabled={saving}` props go: `FormDialog` disables its body while pending.
- **Leave-guard copy** is 3a's, unchanged.
- **Security.**
  - No new dependency. Task 8 walks `security-checklist` over the whole diff.
  - Path ids go through `parseIdSegment`: a malformed escape, `.` or `..` is refused.
  - `returnTo` only through `knownAppPath`, re-serialized.
  - Promote stays admin-only in the client (the server enforces it too). Promote's grants (hosts, credential slots) are sent exactly as today: blank rows filtered, slots trimmed.
  - Untrusted text (tool names, descriptions, skill ids, people's names) stays a text node.
  - No regex lookbehind.

## Review Focus

1. **A reload or a pasted link on every new path:** malformed ids (`%E0%A4%A`, `..`), a skill, agent or draft that doesn't exist, and a non-admin on a workspace-skill or promote path.
   Expected: the page reopens, or its own load error shows with Try again, or the person lands on the nearest page they may open. The shell never goes blank.
   Tests: Task 1 grammar table; Task 4 `a reload on …/skills/<id>/edit reopens the editor`; Task 5 `a failed agent load shows its error with Try again`; Task 6 `a draft that isn't there says so`.
2. **Leaving any editor with edits:** the back link, a Settings tab, browser Back. This includes the agent edit page's skill attachments.
   Expected:
   - it asks once; Cancel keeps the draft;
   - Discard on an edit page's bar puts back what was loaded;
   - a write that landed never asks.

   Tests: Task 4 `leaving with edits asks`; Task 5 `skill attachment edits also ask before leaving`, `Discard puts back the loaded agent`.
3. **The sharing two-step:**
   - widening opens the confirm, and its Cancel returns to the picker with the draft intact;
   - Share writes once; a failed Share shows its error inside the confirm and stays open;
   - after a Share that landed, both close and focus is on "Change";
   - "Remove connections first" closes both and opens Connectors;
   - a failed fresh read shows its copy and writes nothing.

   Tests: Task 2.
4. **Coming back from an editor to Skills:** the agent picked in Settings > Skills and the tab (Installed, Browse, Review) are as they were.
   Tests: Task 4 `back from the editor keeps the picked agent and tab`.
5. **Double submit:** Enter twice, or Save while busy, sends one request in every editor and dialog. A write that lands after Discard-and-leave moves nobody.
   Tests: Task 2, 3 `one request for two presses`; Task 4, 5, 6 `one request for two presses`.

---

### Task 1: the editor routes [tier: sensitive]

**Files:**
- Modify:
  - `packages/channel-web/src/lib/settings-route.ts`: the seven kinds, grammar and spelling (call 2); `allowedSettingsRoute`; new `settingsRouteTab`.
  - `components/editor/EditorPage.tsx`: `backLabelFor`.
  - `components/admin/AdminShell.tsx:62`: `activeTab = settingsRouteTab(shown)`. The routines `{activeTab === 'routines' && …}` body condition becomes `shown.kind === 'settings' && shown.tab === 'routines'`. Likewise every tab body renders only for `shown.kind === 'settings'`, so an editor route never draws its tab under it.
- Test: `lib/__tests__/settings-route.test.ts`, `components/editor/__tests__/EditorPage.test.tsx`, `components/admin/__tests__/AdminShell.test.tsx`.

**Interfaces:**
- Produces, in `settings-route.ts`:

  ```ts
  | { kind: 'skill-new'; agentId?: string }
  | { kind: 'skill-edit'; skillId: string }
  | { kind: 'workspace-skill-new' }
  | { kind: 'workspace-skill-edit'; skillId: string }
  | { kind: 'agent-new' }
  | { kind: 'agent-edit'; agentId: string }
  | { kind: 'skill-promote'; agentId: string; skillId: string }
  export function settingsRouteTab(route: SettingsRoute): AdminTabId
  ```

  - `settingsRouteTab`: `settings` → its tab; routine kinds → `routines`; skill and workspace-skill kinds → `skills`; agent kinds and `skill-promote` → `agents`.
  - `allowedSettingsRoute(route, isAdmin)`, for a non-admin:
    - `workspace-skill-*` → `{ kind: 'settings', tab: 'skills' }`;
    - `skill-promote` → `{ kind: 'agent-edit', agentId }`;
    - the 3a rules otherwise.
  - `backLabelFor(path)`: an `agent-edit` path → "Edit agent"; any other Settings path → `SETTINGS_TAB_LABELS[settingsRouteTab(route)]`.
  - `skill-new` without an agent is spelled with no `agentId` key (exactOptionalPropertyTypes).

- [ ] **Step 1: Failing tests.** A parse→path table in `settings-route.test.ts` (each row: path, expected route, canonical path):
  - `/workspace/settings/skills/new` → `skill-new`;
  - `…/skills/agents/a1/new` → `skill-new` `agentId: 'a1'`;
  - `…/skills/s1/edit` → `skill-edit s1`;
  - `…/skills/new/edit` → `skill-edit 'new'`;
  - `…/skills/workspace/edit` → `skill-edit 'workspace'`;
  - `…/skills/agents/edit` → `skill-edit 'agents'`;
  - `…/skills/workspace/new` → `workspace-skill-new`;
  - `…/skills/workspace/w1/edit` → `workspace-skill-edit w1`;
  - `…/skills/workspace/new/edit` → `workspace-skill-edit 'new'`;
  - `…/agents/new` → `agent-new`;
  - `…/agents/new/edit` → `agent-edit 'new'`;
  - `…/agents/a1/edit` → `agent-edit a1`;
  - `…/agents/a1/authored/d1/promote` → `skill-promote a1 d1`;
  - `…/skills/%E0%A4%A/edit`, `…/skills/../edit`, `…/agents/%E0%A4%A/edit` and `…/skills/agents/../new` → the tab (`skills` / `agents`);
  - `…/agents/a1` and `…/agents/a1/authored/d1` → the `agents` tab;
  - an id with a slash (`a%2Fb`) round-trips encoded.

  Also: `allowedSettingsRoute` for a non-admin on each admin path (as above); `settingsRouteTab` for one route of each kind; `knownAppPath` accepts each canonical path; `backLabelFor('/workspace/settings/agents/a1/edit') === 'Edit agent'` and `backLabelFor('/workspace/settings/skills/s1/edit') === 'Skills'`.
  In `AdminShell.test.tsx`: `on an editor path the owning nav item is current and its tab's body is not drawn`, with `…/agents/a1/edit` (Agents current, no "New agent" list button).
- [ ] **Step 2:** Run them; expect FAIL.
- [ ] **Step 3:** Implement. Keep parsing lenient the 3a way: a tail that can't be read is its tab.
- [ ] **Step 4:** Run `src/lib`, `src/components/editor` and `src/components/admin` with `tsc -b`; expect PASS. The editor kinds render nothing yet in `AdminShell`; Tasks 4–6 add each page in the same change as its opener, so nothing links to an empty route.
- [ ] **Step 5:** Commit: `feat(web): Settings paths for the skill, agent and Promote editors`.

### Task 2: who can use an agent, and the share confirmation, on `FormDialog` [tier: sensitive]

**Files:**
- Modify: `components/workspace/AudienceDialog.tsx`, `components/workspace/ShareConfirmDialog.tsx`, `components/workspace/AgentSharing.tsx` (only if the props change).
- Test: `workspace/__tests__/AudienceDialog.test.tsx`, `workspace/__tests__/ShareConfirmDialog.test.tsx` (adapt and extend).

**Interfaces:**
- `AudienceDialog` keeps its props (`open, agentId, agentName, saved, ownerIds, onSaved, onOpenConnections, onClose`).
  - It is a controlled `FormDialog` `size="md"`, title `SHARING_COPY.picker.title(agentName)`, no description, `submitLabel={SHARING_COPY.picker.save}`, `submitDisabled={unchanged}`.
  - `onSubmit` is today's `save`. A widening returns `'keep-open'` and opens the confirm.
  - A failed fresh read, or a missing `sharing`, throws. `errorMessage` maps it to today's copy: `notFound` / `forbidden` / `generic`.
  - A write failure maps through `sharingErrorMessage(e, agentName)`.
  - `saving` and `error` state go. `copyError` and the narrowed `Notice` stay in the body.
  - The cancel label is `FormActions`' "Cancel", the same words as `SHARING_COPY.picker.cancel` and `confirm.cancel`. Those two constants become unused; delete them.
- `ShareConfirmDialog`:
  - Props become `open, agentId, agentName, attachedConnectorIds, who, onShare: () => Promise<void>, onRemoveConnectionsFirst, onCancel`. `saving` and `error` go.
  - It is a controlled `FormDialog` `size="sm"`: title `SHARING_COPY.confirm.title(…)`, description `SHARING_COPY.confirm.lead`, `submitLabel={SHARING_COPY.confirm.share}`.
  - `submitDisabled` until the connections read is `ready`, keeping the fail-closed rule.
  - `errorMessage` maps through `sharingErrorMessage`. A failed Share stays open with the error inside it.
  - "Remove connections first" is a body `Button intent="secondary"` after the connections line, shown only when connections are listed (call 6).
  - The read keeps its per-opening remount (keyed body).
- The remove-person buttons in `DraftRows` become the package `IconButton` with the same label text (`SHARING_COPY.picker.remove(label)`).
- After a Share that landed: `onSaved(sharing)` runs and both dialogs close. Focus ends on the section's "Change" button.

- [ ] **Step 1: Failing tests:**
  - `Save with no change is disabled`;
  - `a narrowing saves straight away and closes`;
  - `a widening opens the confirm; its Cancel returns to the picker with the draft intact`;
  - `Share writes once for two presses`;
  - `a failed Share shows sharingErrorMessage inside the confirm and stays open`;
  - `after a Share that landed both close and focus is on "Change"`;
  - `Remove connections first closes both and calls onOpenConnections`;
  - `a failed fresh read shows the not-found / forbidden / generic copy and writes nothing`;
  - `Share stays disabled until the connections read lands; a failed read offers Try again`;
  - `the dialogs import no shadcn dialog, button or spinner`.
  - Keep every existing assertion that still describes behaviour; rewrite the ones that query shadcn markup.
- [ ] **Step 2–4:** Run (FAIL), implement, then run `src/components/workspace` with `tsc -b` and per-file lint; expect PASS.
- [ ] **Step 5:** `pnpm lint:ui:prune`, then commit: `feat(web): who can use an agent and the share confirmation on FormDialog`.

### Task 3: an app's connector grant on `FormDialog` [tier: standard]

**Files:**
- Modify: `components/workspace/AppGrantEditor.tsx`, `components/workspace/AgentApps.tsx` (`onSaved` no longer closes).
- Test: `workspace/__tests__/AgentApps.test.tsx` (adapt), `workspace/__tests__/AppGrantEditor.test.tsx` (new).

**Interfaces:**
- `AppGrantEditor({ agentId, target, onClose, onSaved, onStale })`, same props.
  - It is a controlled `FormDialog` `size="md"`, `open={target !== null}`.
  - Title: "Add a connector" / "Edit {connectorName}". Description: "What {appName} can use, and whose sign-in it uses." as a plain string.
  - `submitLabel="Save"`, `submitDisabled={connectorId === null || chosen.length === 0}`.
  - `onSubmit`:
    - calls `saveGrant`, then `onSaved()`;
    - on failure: `logRequestFailure(err, 'agent-apps')`, `onStale()` if `agentAppsStale(err)`, then rethrow;
    - `errorMessage={agentAppsErrorCopy}`.
  - `useHeldThroughClose`'s `release` runs from `FormDialog`'s `onClosed`.
- `AgentApps`: `onSaved={onReread}`. The dialog closes itself on a resolved submit, through `onClose`.
- `ToolPicker`'s raw `<ul>/<li>/<span className>` become package parts (`Stack`, `Text`); the per-file lint count goes down. The "No longer offered. Saving removes it." row and the `aria-describedby` "why" lines stay.

- [ ] **Step 1: Failing tests:**
  - `Save is disabled until a connector and a tool are picked`;
  - `one request for two presses, then the dialog closes and the page reads again`;
  - `a stale answer reads the page again and shows agentAppsErrorCopy in the dialog`;
  - `a non-Allow tool can't be newly ticked, and its why line describes it`;
  - `a granted tool no longer offered says Saving removes it and isn't sent`;
  - `Cancel closes and returns focus to the row's Edit`.
- [ ] **Step 2–4:** Run (FAIL), implement, then run `src/components/workspace` with `tsc -b` and per-file lint; expect PASS.
- [ ] **Step 5:** `pnpm lint:ui:prune`, then commit: `feat(web): an app's connector grant on FormDialog`.

### Task 4: the skill editor on a page [tier: sensitive]

**Files:**
- Create: `components/settings/SkillEditorPage.tsx`.
- Modify:
  - `components/settings/SkillForm.tsx`:
    - the "Advanced" `Collapsible` (`:407-493`) becomes `Disclosure summary="Advanced"`;
    - the footer `div` (`:499-511`) goes: edit gets `SaveBar`, create gets `FormActions submitLabel="Create skill"` in a package `Form`;
    - `Separator` → `Divider`; the `<p className>` empty-files line → `Text role="meta"`;
    - `useLeaveGuard(dirty || saving)`;
    - `onCancel` is the page's `exit.cancel`.
  - `components/settings/SkillsAppStore.tsx`:
    - the editor `Dialog` (`:735-771`), `EditorTarget`, `editor` state, `editorApiFor` and `onEditorSaved` go;
    - every `setEditor(…)` becomes `openEditor(route)` = `leaveThen(() => pushPath(settingsRoutePath(route), { returnTo: currentPath() }))`. The callers are `:369` adopt, `:424` Edit skill, `:514` and `:656` Edit workspace skill, `:578` workspace create, and `:679` Create. Create from agent settings opens `skill-new` with `agentId`;
    - the picked agent and tab are remembered (call 7).
  - `components/admin/AdminShell.tsx`: render `SkillEditorPage` for the four skill kinds, keyed by `settingsRoutePath(shown)`.
- Test: `settings/__tests__/SkillsAppStore.test.tsx`, `SkillsTab.test.tsx`, `SkillFormAddFile.test.tsx`, `SkillFormConnectorChips.test.tsx` and `__tests__/admin-settings.test.tsx` (adapt), plus `settings/__tests__/SkillEditorPage.test.tsx` (new).

**Interfaces:**
- `SkillEditorPage({ route })` for `skill-new | skill-edit | workspace-skill-new | workspace-skill-edit`:
  - Titles: "Create skill" / "Edit skill" / "Add a skill to the workspace" / "Edit workspace skill: {skillId}".
  - Description: "Write instructions {agentName ?? 'your agent'} can use again." (call 9).
  - `fallback`: `skill-new` with `agentId` → `workspaceRoutePath({ kind: 'agent-settings', id: agentId, section: 'skills' })`; else `/workspace/settings/skills`.
  - API:
    - the user kinds use the user skill API (`getUserSkill`, `createUserSkill`, `updateUserSkill`);
    - `skill-new` with `agentId` also calls `attachConnectionSkill(agentId, skillId)` after the create, as the store's `scopedApi` does today;
    - the workspace kinds use `SkillForm`'s default admin API.
  - After a write that landed, `done()`.
- `SkillForm({ skillId?, api?, onSaved, onCancel })`: props unchanged.
  - `dirty` compares the active SKILL.md, the bundle files and `defaultAttached` with a snapshot taken when the skill loaded. A create page's snapshot is the empty form.
  - The snapshot is assembled by the same functions the save uses, so a freshly loaded skill is never dirty.
  - `SaveBar`:
    - `disabled` = today's save gate;
    - Discard restores the snapshot (form, files, `defaultAttached`, raw mode and raw text).

- [ ] **Step 1: Failing tests:**
  - `Create opens …/skills/new focused on "Create skill"; Create skill saves once and Back is not the empty form`;
  - `Create from an agent's Skills opens …/skills/agents/<id>/new, attaches the new skill to that agent, and returns to the agent's Skills`;
  - `Edit skill opens …/skills/<id>/edit; a freshly loaded skill shows no save bar`;
  - `editing shows the bar; Discard puts back the loaded skill; Save saves once and returns`;
  - `a reload on …/skills/<id>/edit reopens the editor; a failed load shows its error`;
  - `leaving with edits asks, and Cancel keeps the draft`;
  - `a non-admin on …/skills/workspace/w1/edit lands on Skills`;
  - `Adopt opens the adopted copy's editor`;
  - `back from the editor keeps the picked agent and tab`;
  - `Advanced is a disclosure`;
  - `SkillsAppStore imports no shadcn dialog`.
- [ ] **Step 2–4:** Run (FAIL), implement, then run `src/components/settings`, `src/components/admin` and `src/__tests__` with `tsc -b` and per-file lint; expect PASS.
- [ ] **Step 5:** `pnpm lint:ui:prune`, then commit: `feat(web): the skill editor on a page — create and edit get Settings URLs; the store's editor dialog is gone`.

### Task 5: the agent editor on a page [tier: sensitive]

**Files:**
- Create: `components/admin/AgentEditorPage.tsx`. The form view (`AgentForm.tsx:556-753`), its state, effects and `submit` move here.
- Modify:
  - `components/admin/AgentForm.tsx`:
    - only the list remains;
    - "New agent" pushes `agent-new`, and the row menu's Edit pushes `agent-edit` (`openEditor`, with `returnTo`);
    - `startEdit`, `editing` and `editRequest` go, along with the form-only state and effects (teams, models, tools, identity);
    - `effectiveModelId` and `agentCaption` stay exported here (their tests import them).
  - `components/admin/SkillAttachmentsSection.tsx`: `useLeaveGuard(dirty || saving)` (call 4).
  - `components/admin/AdminShell.tsx`: render `AgentEditorPage` for `agent-new | agent-edit`, keyed by path.
- Test:
  - `admin/__tests__/AgentForm.test.tsx` and `__tests__/admin-agents.test.tsx` (adapt): form-view tests render the page through `RoutedAdminShell` at its path;
  - `admin/__tests__/SkillAttachmentsSection.test.tsx` (one guard test);
  - `admin/__tests__/AgentEditorPage.test.tsx` (new).

**Interfaces:**
- `AgentEditorPage({ route, isAdmin })`:
  - Titles: "New agent", "Edit {saved displayName}" once loaded, "Edit agent" while loading.
  - `fallback` `/workspace/settings/agents`.
  - Edit loads with `getAdminAgent(agentId)`. A failure shows "We could not load this agent. Try opening it again." (today's copy) in a `Notice` with Try again.
  - Every rule in the form is kept: TASK-147 bare agents, #401, TASK-1214, TASK-989, the moved-model `Notice`, visibility and team.
  - Edit: `SaveBar dirty busy` inside the `Form`.
    - `dirty` compares the form with the loaded agent (`formFromAgent`, plus identity and soul once loaded).
    - Discard puts the loaded values back.
    - `useLeaveGuard(dirty || busy)`.
  - Create: `FormActions submitLabel="Save"` with Cancel = `exit.cancel`.
  - After a write that landed, `done()`.
  - Edit also renders `SkillAttachmentsSection` and, for admins, `AuthoredSkillsSection`, as today. `SkillAttachmentsSection`'s `onSaved` updates the page's loaded agent.
  - The section's "Back" button goes: `EditorPage`'s back link replaces it.

- [ ] **Step 1: Failing tests:**
  - `New agent opens …/agents/new focused on "New agent"; Save creates once and returns to the list, which shows it`;
  - `Edit opens …/agents/<id>/edit; a freshly loaded agent shows no save bar`;
  - `editing shows the bar; Discard puts back the loaded agent; Save patches once, writes identity, and returns`;
  - `a failed agent load shows its error with Try again`;
  - `a failed identity load keeps the fields locked and Save leaves identity alone`;
  - `leaving with edits asks`;
  - `skill attachment edits also ask before leaving`;
  - `the list no longer swaps for a form`;
  - `one request for two presses`.
  - Move the existing form-view tests over; their assertions stay.
- [ ] **Step 2–4:** Run (FAIL), implement, then run `src/components/admin` and `src/__tests__` with `tsc -b` and per-file lint; expect PASS.
- [ ] **Step 5:** `pnpm lint:ui:prune`, then commit: `feat(web): the agent editor on a page — New agent and Edit agent get Settings URLs; the agents list no longer swaps for a form`.

### Task 6: Promote skill on a page [tier: standard]

**Files:**
- Create: `components/admin/PromoteSkillPage.tsx`, holding `PromoteDialog`'s form (`AuthoredSkillsSection.tsx:57-202`) on `EditorPage`.
- Modify:
  - `components/admin/AuthoredSkillsSection.tsx`:
    - `PromoteDialog`, `promoting` and the shadcn `Dialog`/`Button` imports go;
    - Promote is a package `Button size="sm"`, disabled when `hasForbiddenCapabilities`, that pushes `skill-promote` with `returnTo`.
  - `components/admin/AdminShell.tsx`: render `PromoteSkillPage` for `skill-promote` (an admin-only route, per Task 1).
- Test: `admin/__tests__/AuthoredSkillsSection.test.tsx` (adapt), `admin/__tests__/PromoteSkillPage.test.tsx` (new).

**Interfaces:**
- `PromoteSkillPage({ route })`:
  - Title "Promote skill". Description, once loaded: "Install {skillId} (v{version}) as a managed skill. Choose the scope and the capabilities the skill will be granted — the skill file itself cannot self-grant reach."
  - `fallback` = the agent's edit path.
  - It loads `listAuthoredSkills(agentId)` and finds the draft by id:
    - a failed read: `Notice` with the error and Try again;
    - no such draft: `Notice tone="danger"` "We couldn’t find that draft. It may have been promoted or deleted.";
    - `hasForbiddenCapabilities`: a `Notice tone="danger"` with "declares capabilities — remove from SKILL.md before promoting", and Promote disabled.
  - The fields are as today: target scope, allowed hosts, credential slots, and the MCP caption.
  - `FormActions submitLabel="Promote"`, with Cancel = `exit.cancel`.
  - `useLeaveGuard(dirty || busy)`, where `dirty` means scope ≠ `global`, or any host or credential row.
  - The grants payload is unchanged.
  - After a promote that landed, `done()`. Back on the agent page, the authored list reads again as it mounts.

- [ ] **Step 1: Failing tests:**
  - `Promote opens …/agents/<a>/authored/<d>/promote with returnTo the agent page`;
  - `Promote sends the grants with blank rows dropped and slots trimmed, once for two presses, and returns`;
  - `a failed promote shows its error and stays`;
  - `a draft that isn't there says so`;
  - `a draft that declares capabilities can't be promoted`;
  - `leaving with a host added asks`;
  - `AuthoredSkillsSection imports no shadcn dialog or button`.
- [ ] **Step 2–4:** Run (FAIL), implement, then run `src/components/admin` with `tsc -b` and per-file lint; expect PASS.
- [ ] **Step 5:** `pnpm lint:ui:prune`, then commit: `feat(web): Promote skill on a page`.

### Task 7: docs and memory [tier: cheap]

**Files:**
- Modify:
  - the S6b spec, "How it ships" item 3: S6b-3b's line gains the routes and calls 1–9 in brief;
  - the roadmap S6b row: "S6b-3b built (not merged; no PR yet)", with the census below;
  - `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`: a "## S6b-3b follow-ups" section listing parked findings and rulings;
  - repo-root `DESIGN.md`: extend the editor-pages paragraph with the new paths.
- Create: `.claude/memory/decisions/2026-12-13-S6B3B-1.md`, via `scripts/memory-write-target.sh --shard decisions S6B3B-1`. Rows for calls 1–9 and every ruling made while building. Never edit a root archive; no `Memory-Rewrite` trailer.

- [ ] **Step 1:** Write the docs. The census for the roadmap row:

  ```bash
  grep -rlF "components/ui/dialog" packages/channel-web/src --include='*.tsx' | grep -v test
  grep -rlF "components/ui/collapsible" packages/channel-web/src --include='*.tsx' | grep -v test
  ```

  Expected:
  - dialog: only `LegacyConnectorEditDialog`, `RemoteMcpConnectorForm` and `ConnectorEditDialog` (S6b-3c);
  - collapsible: the two connector editors and `TodayTaskGroup`. Note in the roadmap that `TodayTaskGroup` must move before S6b-4's ban.
- [ ] **Step 2:** Run `scripts/memory-append-check.sh origin/main`; expect ok. Commit: `docs: S6b-3b — skill, agent and Promote editors on pages; roadmap and follow-ups`.

### Task 8: gate, security note, PR body [tier: standard]

- [ ] **Step 1:** Rebase check (Global Constraints).
- [ ] **Step 2:** Run the gate, each command exiting 0:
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
  - promote is admin-only in the client, and its grants payload is unchanged;
  - the share confirmation still fails closed (Share off until the read lands);
  - untrusted text stays text nodes.
- [ ] **Step 4:** Write the PR body to `~/ax-ui-eval/s6b-3b/pr-body.md`, outside the repo. Include:
  - the directive and calls 1–9;
  - the before/after flows: each editor and dialog opens, validates, saves, shows its errors, cancels and returns focus;
  - the new URLs;
  - a Chromium walk checklist: every Review Focus line at 1280px and 390px.

  End it with the attribution lines. Don't push.

## Self-review notes

- **Spec coverage, S6b-3b line:**
  - SkillForm: Task 4. Promote: Task 6. AgentForm: Task 5.
  - AudienceDialog and ShareConfirmDialog: Task 2. AppGrantEditor: Task 3.
  - Collapsible → `Disclosure` (SkillForm's): Task 4.
  - Routes, back and guard: Task 1 plus 3a's pieces.
  - "AgentForm stops swapping out the page": Task 5.
- **Type names across tasks:**
  - `SettingsRoute` kinds `skill-new` (`agentId?`), `skill-edit`, `workspace-skill-new`, `workspace-skill-edit`, `agent-new`, `agent-edit`, `skill-promote`;
  - `settingsRouteTab`, `backLabelFor`;
  - `EditorPage`, `useEditorExit().done/cancel`, `useLeaveGuard`, `leaveThen`, `pushPath`, `currentPath`;
  - `FormDialog` `size`, `submitDisabled`, `errorMessage`, `onClosed`.
- **3a's self-review said AgentForm would get `/workspace/settings/agents/<id>`.** This plan spells it `…/<id>/edit`, matching the routine and default-routine edit paths.
