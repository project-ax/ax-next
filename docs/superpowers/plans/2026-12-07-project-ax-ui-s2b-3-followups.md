# S2b-3: S2b follow-ups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the S2b follow-ups that need no new package API: a test for `RunWarning`'s hidden prefix, the skill form's squashed "Add file" button, and a sweep of 31 more raw elements whose class strings map onto props the package already has.

**The user's directive, verbatim. It governs every before/after judgment in this plan:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

**Scope (the user's choice, 2026-12-07):** fixes plus the sweep; no package API additions. `Inline` stretch/shrink, a muted tone on `Text`, bullet lists, heading levels and the attribute-bound elements stay in the follow-ups doc. The "Add file" fix swaps to the package `Button` and makes package buttons never shrink.

**Source:** `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`, `## S2b follow-ups`. The rules (Mapping rules, Global Constraints, Review Focus, test rules, per-site procedure) are S2b's: `docs/superpowers/plans/2026-12-03-project-ax-ui-s2b-text-layout.md`, sections "Mapping" (its **Rules** list), "Global Constraints", "Review Focus", "Test rules", "The per-site procedure". They bind here unchanged, with the overrides below.

**Overrides of S2b's Global Constraints:**
- "Hands off S5a-1's files" is gone (merged). Instead: **hands off S5b-1's files.** S5b-1 is being built in another worktree (`design/project-ax-ui-s5b-1`). Of this sweep's census, only `components/admin/AgentForm.tsx` overlaps it; that one site is left out.
- SCRATCH is `/private/tmp/claude-501/s/679074528193/scratchpad/s2b2` (it holds `s2b-measure.cjs`, `s2b-tags-only.cjs` and `s2b3-measure.cjs`, the census with this plan's map).
- Lines are at origin/main `661ce7c5f`.
- Task 1 regenerates `packages/ui/ui.css`, which S5b-1 also regenerates. Whichever PR merges second re-runs `pnpm --filter @project-ax/ui gen` on rebase; never hand-merge it.

## Mapping (this sweep)

| String (classes sorted) | Element | Becomes |
|---|---|---|
| `flex gap-3 items-center` | `div` | `Inline gap="md"` |
| `flex flex-wrap gap-2 items-center` | `div` | `Inline wrap` |
| `flex flex-wrap gap-2` | `div` | `Inline wrap` (rows with no `items-*` now centre: look only) |
| `flex justify-end` | `div` | `Inline gap="none" justify="end"` |
| `flex flex-col gap-2 items-start` | `div` | `Stack gap="sm" align="start"` |
| `flex gap-1 items-center` | `div` | `Inline gap="xs"` |
| `text-[11.5px] text-muted-foreground` | `p` / `span` | `Text role="caption"` / `Text role="caption" inline` |
| `font-mono` | `span` | `Text role="code" inline` |

- `Text role="code"` renders `<code>`, not `<span>`. `inline` keeps it inline (no `ax-block`). An aria snapshot may show a `code` node where a `generic` was: this is the only accepted aria change in this PR.
- `caption` is 12px muted; `code` is the code size in the normal text colour. Both are look changes the directive accepts.

## Lint: nothing widens

No rule switches on or widens. Base totals at `661ce7c5f`: `no-classname` 685, `no-raw-elements` 732, `no-arbitrary-values` 292, `composites-only-preset` 7, `no-style-prop` 7, `no-internal-imports` 3. The sweep lowers `no-classname` and `no-raw-elements` by 31 each and `no-arbitrary-values` by 4. Task 2 may lower other counts slightly (the shadcn `Button`'s icon `className` is on a component, so it doesn't count); its implementer reports the exact deltas.

---

### Task 1: Package buttons never shrink [tier: integration]

**Files:** `packages/ui/src/internal/ButtonBase.tsx` (`BASE`), its test in `packages/ui/src/__tests__/`, generated `packages/ui/ui.css` (`pnpm --filter @project-ax/ui gen`).

A button squashed below its label is always broken: `BASE` has `ax-whitespace-nowrap`, so the label spills out of the box (the S2b-2 walk's "Add file" note). `ButtonBase` backs `Button`, `IconButton`, `FormActions`, `ConfirmAction`, `Tooltip`'s trigger and `AppShell`'s nav trigger.

- [ ] **Step 1: Failing test.** In the package's Button test file (or a new `button-shrink.test.tsx`), assert the rendered `button` has class `ax-shrink-0`, for `Button` and `IconButton`. Run it: FAIL.
- [ ] **Step 2:** Add `ax-shrink-0` to `BASE`. Run `pnpm --filter @project-ax/ui gen`, then the test: PASS. Run `pnpm --filter @project-ax/ui test` and `pnpm --filter @project-ax/ui typecheck`.
- [ ] **Step 3: Story screenshots.** Run `pnpm --filter @project-ax/ui stories:update` (Docker; `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock`), then a verify run without `--update-snapshots`. Expected: no baseline changes, since no story squeezes a button; if any change, commit the PNGs separately and say which and why.
- [ ] **Step 4: Commit:** `fix(ui): buttons never shrink below their label`.

### Task 2: The skill form's "Add file" is a package Button [tier: mechanical]

**Files:** `packages/channel-web/src/components/settings/SkillForm.tsx` (the `Add file` button, ~`:445`), a test in `packages/channel-web/src/components/settings/__tests__/`.

- [ ] **Step 1: Failing test** (Bug Fix Policy: no test covers this button). Render the skill form (find the existing render helper in `SkillFormConnectorChips.test.tsx` or `SkillsAppStore.test.tsx`), click "Add file" and assert a new file row appears; with 16 files, assert the button is disabled. Also assert the button carries `ax-shrink-0` (the fix's regression pin). Run: the class assertion FAILS.
- [ ] **Step 2:** Replace the shadcn `Button` with the package one, imported as `Button as AxButton` from `'@project-ax/ui'` (the repo's precedent: `BrandingTab`, `ModelConfigTab`, `SharedArtifactPage`): `<AxButton size="sm" icon={Plus} onClick={addFile} disabled={files.length >= 16}>Add file</AxButton>`. `secondary` is the default intent (the shadcn `outline` look). Keep the shadcn `Button` import if the file still uses it elsewhere (the Advanced `CollapsibleTrigger` button stays; it is S6b/S7's).
- [ ] **Step 3:** Run the skill-form tests and the whole channel-web suite (`DOCKER_HOST=… pnpm --filter @ax/channel-web test`), `pnpm lint:ui:prune && pnpm lint`, `pnpm --filter @ax/channel-web exec tsc --build`.
- [ ] **Step 4: Commit:** `fix(channel-web): the skill form's Add file is a package Button and no longer squashes`.

### Task 3: `RunWarning` has a test [tier: mechanical]

**Files:** create `packages/channel-web/src/components/routines/__tests__/RunWarning.test.tsx`.

The follow-up: `RunWarning`'s hidden "Warning: " prefix has no test; the walk was the only cover. `RunWarning` renders untrusted text (connector names).

- [ ] **Step 1:** Tests, by role/text, not classes where avoidable:
  - the line's text content reads "Warning: <text>" (the hidden prefix is present, and is in an `ax-sr-only` element);
  - the full sentence is in `title`; the line has `dir="auto"`;
  - text that looks like markup (`<img src=x onerror=alert(1)>`, `**bold**`) renders literally: no `img` element, the literal string is in the DOM;
  - `truncate` on vs off (whatever the component exposes for it — read `RunWarning.tsx` first).
- [ ] **Step 2:** Run it: PASS (it pins existing behaviour; if one fails, that is a real bug — stop and report).
- [ ] **Step 3: Commit:** `test(channel-web): RunWarning's hidden prefix and untrusted text`.

### Task 4: The sweep [tier: integration]

Two batches, one commit each. Per-site procedure, S2b's test rules, then: run the batch's tests first; whole channel-web suite; `pnpm lint:ui:prune && pnpm lint`; totals one-liner vs `HEAD`; ratchet `ok`; channel-web `tsc --build`.

#### Batch F: settings, admin and routines (16 elements)

| File | Line | Element | Becomes |
|---|---|---|---|
| `components/admin/SlackTab.tsx` | 696, 732 | `div` `flex flex-wrap items-center gap-2` | `Inline wrap` |
| `components/routines/AgentSelfImprovementSection.tsx` | 193 | `div` `flex flex-col items-start gap-2` | `Stack gap="sm" align="start"` |
| `components/routines/RoutinesList.tsx` | 226, 333 | `div` `flex flex-wrap gap-2` | `Inline wrap` |
| `components/settings/ConnectorOAuthConnect.tsx` | 160, 165 | `div` `flex justify-end` | `Inline gap="none" justify="end"` |
| `components/settings/LegacyConnectorEditDialog.tsx` | 397, 403, 422, 479, 480, 496 | `span` `font-mono` | `Text role="code" inline` |
| | 593 | `div` `flex flex-wrap gap-2` | `Inline wrap` |
| `components/settings/RemoteMcpConnectorForm.tsx` | 946 | `div` `flex items-center gap-3` | `Inline gap="md"` |
| `components/settings/SettingsLayout.tsx` | 14 | `div` `flex flex-wrap gap-2` | `Inline wrap` |

- **Deltas:** `no-classname` −16, `no-raw-elements` −16, `no-arbitrary-values` 0.
- **Tests:** SlackTab, AdminShellHeadings, AgentSelfImprovementSection, RoutinesTab (renders RoutinesList), routines-default-parity, ConnectorOAuthConnect (find with `git grep -lw`), ConnectorEditDialog and LegacyConnectorEditDialog.*, RemoteMcpConnectorForm, ConnectorDetails, SettingsLayout.
- **Commit:** `refactor(channel-web): settings, admin and routines rows use Inline, Stack, Text (S2b-3)`.

#### Batch G: workspace (15 elements)

| File | Line | Element | Becomes |
|---|---|---|---|
| `components/workspace/AgentActivity.tsx` | 91 | `p` `text-[11.5px] text-muted-foreground` | `Text role="caption"` |
| `components/workspace/AgentAdvancedLimits.tsx` | 201 | `div` `flex items-center gap-3` | `Inline gap="md"` |
| `components/workspace/AgentConversation.tsx` | 1234 | `div` `flex items-center gap-3` | `Inline gap="md"` |
| `components/workspace/AgentInstructions.tsx` | 231 | `div` `flex items-center gap-3` | `Inline gap="md"` |
| `components/workspace/ArtifactViewer.tsx` | 163 | `div` `flex items-center gap-1` | `Inline gap="xs"` |
| `components/workspace/ConnectorDetails.tsx` | 582 | `span` `text-[11.5px] text-muted-foreground` | `Text role="caption" inline` |
| `components/workspace/GrantRow.tsx` | 715, 719 | `span` `text-[11.5px] text-muted-foreground` | `Text role="caption" inline` |
| `components/workspace/LearnedInChat.tsx` | 208, 305 | `div` `flex justify-end` | `Inline gap="none" justify="end"` |
| | 370, 390 | `div` `flex flex-col items-start gap-2` | `Stack gap="sm" align="start"` |
| `components/workspace/TaskPage.tsx` | 1937 | `div` `flex flex-wrap items-center gap-2` | `Inline wrap` |
| | 1957 | `div` `flex flex-col items-start gap-2` | `Stack gap="sm" align="start"` |
| `components/workspace/TodayTaskGroup.tsx` | 293 | `div` `flex flex-wrap items-center gap-2` | `Inline wrap` |

- **Deltas:** `no-classname` −15, `no-raw-elements` −15, `no-arbitrary-values` −4.
- **Tests:** AgentActivity, AgentAdvancedLimits, AgentConversation* (git grep), AgentInstructions, memory-copy, ArtifactViewer, ConnectorDetails, GrantRow, WorkspaceGrantPresence, WorkspaceGrantResume, consent-focus, LearnedInChat / AgentViewLearned, TaskPage, TodayTaskGroup.
- **Commit:** `refactor(channel-web): workspace rows use Inline, Stack, Text (S2b-3)`.

**Count note:** the census (`s2b3-measure.cjs`) reports 32 sites in 18 files; minus `AgentForm.tsx:553` (S5b-1's file) that is 31: Batch F 16 + Batch G 15. Totals: `no-classname` and `no-raw-elements` −31 each, `no-arbitrary-values` −4. Spans that must stay inline: 9 (6 `font-mono` → `code`, 3 caption spans).

### Task 5: Prove the count and the text paths [tier: sensitive] — **requires `security-checklist` (light)**

Repeat S2b's Task 6 against this branch's merge-base, with: the census is `node "$SCRATCH/s2b3-measure.cjs" . --phase 2` and must print `migrate now: 1 sites in 1 files` (only `AgentForm.tsx:553`, left for after S5b-1); deltas as Task 4's totals plus whatever Tasks 1–2 report; the tags-only check's tag regex must also strip `code` — run it as `sed 's/(p|span|div|h2|Text|Heading|Stack|Inline)/(p|span|div|h2|code|Text|Heading|Stack|Inline)/' "$SCRATCH/s2b-tags-only.cjs" > "$SCRATCH/s2b3-tags-only.cjs"` first; the span check is per span (9), not the S2b grep. Write the note to `"$SCRATCH/s2b3-security-note.md"`.

### Task 6: Before/after on kind [tier: integration]

Repeat S2b's Task 7 into `~/ax-ui-eval/s2b-before-after/s2b-3/`, reusing `~/ax-ui-eval/s2b-before-after/s2b-2/`'s tooling. Surfaces: the files in Task 4's batches, plus the skill form at 390 (the "Add file" button must not overflow or overlap), plus one screen with a `FormActions`/`ConfirmAction` row at 390 (buttons that no longer shrink must not cause new horizontal scroll). Aria rule: identical except `generic` → `code` for the six `font-mono` spans.

### Task 7: Docs, the full gate, the PR [tier: mechanical]

- `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`, `## S2b follow-ups`: mark closed (S4's "**CLOSED in S2b-3:** … Original note: …" style) the `RunWarning` bullet, the "Add file" bullet and the span-grep bullet; on the newcomers bullet, record what S2b-3 migrated and what is left (`min-w-0`, `list-disc`/`list-decimal`, margin-only strings, `text-muted-foreground` alone, `font-sans`, `font-medium …`) with the API decision each needs; add `AgentForm.tsx:553` (after S5b-1) and the walk result.
- Roadmap S2b row (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`): append "**S2b-3 (follow-ups) built**: …" with its counts.
- A decisions shard (`scripts/memory-write-target.sh --shard decisions S2B-3`).
- Full gate (S2b's list). PR body in S2b's Task 8 shape, title `(ds) @project-ax/ui S2b-3: S2b follow-ups — buttons never shrink, RunWarning test, 31 more elements onto Inline, Stack, Text`.
