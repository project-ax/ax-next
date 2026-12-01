# TASK-921: after a clear, the next check-in skips reports from before it — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Once a person clears a task's agent notes, no later check-in message carries a report from a check-in that started at or before the clear. The person's replies that those earlier check-ins already saw must still read as seen.

**Architecture:** `RoutinesStore.recentReports` gains one SQL predicate against the `agent_notes_cleared_at` stamp TASK-910 already writes (no migration). The check-in message currently marks a reply "new" relative to `reports[0].firedAt`. Filtering would move that anchor, so a new read, `lastReportedRun`, returns the newest reporting run's start under the same owner rule but ignoring the clear. `renderCheckInMessage` takes that start as a required input, and `fire.ts` reads it next to `recentReports`. Task 1 lands the anchor with no change in behaviour, because the newest reporting run's start equals `reports[0].firedAt` until there's a filter. Task 2 adds the filter.

**Tech Stack:** TypeScript, Kysely + Postgres (testcontainers), vitest.

**Spec:** the TASK-921 card (follow-up (1) of TASK-910's whole-branch review: `.claude/memory/decisions/2026-10-22-TASK-910.md`, last row); `docs/plans/2026-10-20-agent-tasks-design.md` §4.2, §7; decisions for this card: `.claude/memory/decisions/2026-12-01-TASK-921.md`.

## Short design

- **Why:** design §7's mitigation for an instruction injected through a ticket is that the person can see the agent's notes and clear them. A clear stops notes coming back (TASK-910). But each check-in message also quotes the agent's last three report updates, and those can come from check-ins that started before the clear. An injection echoed into an `update` therefore still reaches the next check-in after Clear.
- **Goals:** (1) the reports list skips every run accepted at or before `agent_notes_cleared_at`, filtered before the limit; (2) a check-in that was running at the clear is covered too, since the stamp is already ≥ its start; (3) after a clear, replies keep their seen/new marks.
- **Non-goals:** the person's views (Updates thread, latest-update card) keep every report. A clear still writes only `agent_notes` and `agent_notes_cleared_at` (TASK-910 row 5). Agent-added steps are out of scope (the person deletes them, TASK-949). The model tools' `task` view is out of scope. No copy changes.
- **Anti-goals:** the first check-in after each clear marking every earlier reply "(new since your last report)". The agent could then act again on requests it already handled. Also ruled out: any migration, any hook-surface change, and treating a run accepted in the same instant as the clear as "after" it.
- **Approaches** (chosen: A):
  - **A.** SQL predicate in `recentReports`, plus a separate `lastReportedRun` read and a required renderer input. Each read has one job, and the security filter lives in the store, the one place the check-in message reads reports from.
  - **B.** `recentReports` returns `{ reports, lastReportedRun }`. Same logic, but return-shape churn across three test files and two fakes.
  - **C.** Return unfiltered, tagged rows and filter in the renderer. This puts the filter outside the store, and the accepted snapshot doesn't carry the stamp.
  - **D.** The bare filter. Rejected: the anti-goal above.
  - **E.** Anchor replies on max(newest shown report, stamp). Rejected: a reply that no reporting check-in answered would read as seen.

## Global Constraints

- No migration: `agent_notes_cleared_at` exists since routines schema version 6 (`migrations.ts:736-738`). No new dependency, no `pnpm-lock.yaml` change, no hook or IPC payload change, nothing in channel-web.
- The cut is strict and matches `recordReport`'s notes guard (`store.ts:1420-1421`, `clearedAt < accepted_at`). A report is shown only when `fired_at > agent_notes_cleared_at`. `fired_at` is the run's `accepted_at` on every fire row that can carry a report (`finishDispatch`, `store.ts:1297-1299`).
- Model-facing copy is byte for byte unchanged: "No earlier reports yet.", " (new since your last report)", every paragraph heading.
- `renderCheckInMessage`'s new input is **required**, `lastReportedRun: Date | null`. Add it to every call, including the test calls that only routines' vitest (not tsc) sees.
- Run one file with `pnpm --filter @ax/routines test <file>`: the filter goes before the script, never `-- <file>`. Check the file count in the summary.
- Docker: export `DOCKER_HOST=unix://$HOME/.orbstack/run/docker.sock` and `AX_TESTCONTAINER_START_SLOT_WAIT_MS=240000` before any routines test (store, fire and check-in tests start Postgres).
- Isolated worktree: run each git command as its own plain call (no `git add … && git commit …`; TASK-910 patterns shard).
- Memory rows go to shards only (`scripts/memory-write-target.sh --shard <kind> TASK-921`).
- Final gate: `pnpm build && pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`, then `pnpm lint`. If Docker-backed files fail with "Waited … ms for a container start slot", re-run those packages singly and report both runs (TASK-910 patterns shard).
- `security-checklist` (prompt-injection walk) runs over Tasks 1 and 2 and goes in the PR body. No boundary review: no service-hook signature or payload changes, and `routines:clear-notes` keeps `{ agentId, routineId } → { cleared: true }`.

## Review Focus

1. **A run accepted in the same instant as the clear** must be treated as before it, so its report is hidden. → Task 2, "skips the reports of runs accepted at or before the clear…".
2. **A check-in running when the person clears**, including when the clear's clock reads earlier than that run's start. It reads the old notes, reports after the clear, and its report must never reach a later check-in. → Task 2, "leaves out a check-in open at the clear…", and the rewritten TASK-910 end-to-end test.
3. **Replies after a clear:** a reply that a now-hidden check-in already saw must not turn "new"; one sent after it must still be new. → Task 1, the renderer test; Task 2, the new end-to-end test.
4. **More pre-clear reports than the limit, few after:** the list holds only post-clear reports and is never padded with older ones. (Post-clear runs are strictly newer, so they can't be crowded out.) → Task 2, first store test.
5. **An owner change:** the anchor follows the same owner rule as the reports. An earlier owner's report times never anchor the new owner's replies. → Task 1, the extended owner-change test.

## Where the code refined the card

- **The replies anchor.** `checkin-message.ts:193` passes `input.reports[0]?.firedAt` to `repliesParagraph` (TASK-931 decisions row 10). With only the card's change, every first check-in after a clear would mark up to 20 earlier replies new. Hence `lastReportedRun`, which lands first (Task 1).
- **The card's test already half-exists and pins the gap.** `checkin.test.ts:304-342` (TASK-910) asserts that run 1's report is still in the message after a clear (`:313`, "Run 1's report is still there; its notes aren't."). Task 2 rewrites both tests to the new behaviour and adds one with a reply.
- **"Filter before the limit so post-clear reports aren't crowded out"** can't fail the way it sounds. Every pre-clear run has `fired_at ≤ stamp`, and every post-clear run is later. The real risk is padding: older reports filling empty slots. Task 2 pins that.

## Out of scope (logged in the decisions shard)

"No earlier reports yet." after a clear, like TASK-910's accepted "You have no saved notes yet." · `routine_list`/`routine_get` still show the owner's latest update during a check-in (a tool result, same text as the page) · agent-added steps · a tick batch's shared `now` can put a run accepted just after a clear before the stamp (safe direction, TASK-910 review Minor (2)) · the stamp survives owner and kind changes, so a clear also hides earlier runs' reports from later owners (safe direction). **Follow-up candidate for the builder to file:** Clear notes is only offered when notes exist (`TaskNotes.tsx`), so an injected update with no notes can't be cleared. That's a product call for a later card.

---

### Task 1: Replies are anchored on the newest reporting run, read on its own (no change in behaviour) [tier: sensitive]

Runs `security-checklist` (what a check-in's user turn says about the person's replies).

**Files:**
- Modify: `packages/routines/src/store.ts`. A module-level `reportedRunsQuery` next to `historyQuery` (`:827`). The new `lastReportedRun` declaration and doc after `recentReports`' (`:272-283`). `recentReports` impl (`:1839-1864`) moves onto the helper, plus the new impl after it.
- Modify: `packages/routines/src/checkin-message.ts`: `CheckInMessageInput` (new field after `reports`, `:24-31`), `repliesParagraph` (`:100-117`), the renderer's call (`:193`).
- Modify: `packages/routines/src/fire.ts`: the `FireDeps.store` `Pick` (`:145`), and the task branch's read and renderer call (`:380-397`).
- Test: `report-store.test.ts`, `owner-change-store.test.ts`, `checkin-message.test.ts`, `fire.test.ts`, `repeat-fire-privacy.test.ts:28`, `brief.test.ts` (`:132`, `:150`), `checkin.test.ts` (the four exact `renderCheckInMessage` calls), all in `packages/routines/src/__tests__/`.

**Interfaces:**
- Produces: `RoutinesStore.lastReportedRun(input: RoutineKey & Actor): Promise<Date | null>`; `CheckInMessageInput.lastReportedRun: Date | null` (required); `reportedRunsQuery(db: DB, input: RoutineKey & Actor)` (module-private), which Task 2 extends in `recentReports`.

- [ ] **Step 1: Write the failing store tests.** In `report-store.test.ts`, inside `describe('recentReports (TASK-908)')`, reuse its `finished` and `minute`:

```ts
it('lastReportedRun: when the newest run that left a report started, or null (TASK-921)', async () => {
  const row = await f.store.createAuthored(taskInput('last'));
  const last = (agentId = 'a', actorUserId = 'owner') => f.store.lastReportedRun({ agentId, routineId: row.routineId, actorUserId });
  expect(await last()).toBeNull();
  await finished(row, 'reported', minute(1), onTrack);
  await finished(row, 'quiet', minute(2), null);                         // no report: never the anchor
  expect(await last()).toEqual(minute(1));
  expect(await last('b')).toBeNull();
  expect(await last('a', 'someone-else')).toBeNull();
});
```

In `owner-change-store.test.ts`, extend `it('a check-in reads only the reports of runs that ran as the person it runs as, on a task they own now')`. Add `const last = (actorUserId: string) => f.store.lastReportedRun({ agentId: 'a', routineId: task.routineId, actorUserId });` and put one `last` expectation next to each existing `reports` one: `'owner'` → `minute(1)`; after the move, `'new-owner'` → `null` and `'owner'` → `null`; after the new owner's run, `'new-owner'` → `minute(2)`; after the move back, `'owner'` → `minute(1)` and `'new-owner'` → `null`.

- [ ] **Step 2: Write the failing renderer test.** In `checkin-message.test.ts`, give `SCHEDULED` `lastReportedRun: REPORTS[0]!.firedAt` (13:45). Give `'with no report yet, every reply is new'` `lastReportedRun: null` beside its `reports: []`. Add `lastReportedRun: null` to each literal call (`{ source: …, agentNotes: …, reports: [], … }`). Reword the comment in `'a reply sent the instant…'` so it says the anchor is `SCHEDULED.lastReportedRun`. Add this inside `describe('the check-in message carries the person’s replies (TASK-931)')`, where `at`, `reply`, `paragraphs` and `HEADING` are defined (`:121-124`):

```ts
it('when a clear hides every report, a reply the hidden check-ins saw isn’t new; a later one is (TASK-921)', () => {
  const parts = paragraphs(renderCheckInMessage({ ...SCHEDULED, reports: [], lastReportedRun: new Date('2026-10-22T13:45:00Z'),
    replies: [reply('Second.', at(13, 50)), reply('First.', at(13, 40))] }));
  expect(parts[2]).toBe([HEADING, '- 2026-10-22 13:40 UTC:', '  > First.', '- 2026-10-22 13:50 UTC (new since your last report):', '  > Second.'].join('\n'));
  expect(parts[3]).toBe('No earlier reports yet.');
});
```

- [ ] **Step 3: Write the failing fire tests and fix the fixtures.**
  - In `fire.test.ts`, add a `lastReportedRun?: (input: { agentId: string; routineId: string; actorUserId: string }) => Promise<Date | null>` setup option, spread into `store` like `lastCompletedRun` (`:72`). Add `lastReportedRun: null` to the two exact `renderCheckInMessage` calls (`:382`, `:559`). Add two tests:
    - `'a task run anchors its replies on its newest reported run, read for the accepted row’s owner (TASK-921)'`. Fake `lastReportedRun` → `new Date('2030-12-31T23:00:00Z')`; reply at the same instant (copy `:386-388`). Expect the calls `toEqual([[{ agentId: 'a', routineId: h.row.routineId, actorUserId: 'owner' }]])`. The message contains `'- 2030-12-31 23:00 UTC:\n  > Refunds under $100 are fine.'` and not `'(new since your last report)'`.
    - `'a failed last-report read fails the task run before the agent starts (TASK-921)'`: the `'a failed report read fails…'` test (`:407-414`) with `lastReportedRun` throwing.
  - In `repeat-fire-privacy.test.ts:28`'s literal store, add `lastReportedRun:async()=>null`. In `brief.test.ts:132,150`, add `lastReportedRun: null`.
  - In `checkin.test.ts`, the four exact calls keep their current `reports` and gain the matching anchor: `:38` `null`, `:56` `first!.firedAt`, `:314` `first!.firedAt`, `:336` `second!.firedAt`. That is the newest report each one lists; Task 2 then empties the last two's `reports`.

- [ ] **Step 4: Run and watch the new tests fail.** `pnpm --filter @ax/routines test report-store owner-change-store checkin-message fire`. Expected: the new `lastReportedRun`, renderer and fire tests FAIL (`lastReportedRun is not a function`; the reply reads new).

- [ ] **Step 5: Implement.**
  - **`store.ts`, the helper:** `reportedRunsQuery(db: DB, input: RoutineKey & Actor)`. Move into it everything `recentReports` has today except the select list, order and limit: the `routines_v1_fires as f` ⋈ `routines_v1_definitions as r` join with its `owner_user_id = run_as_user_id` clause; the `agent_id`, `routine_id` and `run_as_user_id = actorUserId` conditions; and both report columns `is not null`. Move its TASK-936 comment (with the 42702 note) onto the helper. `recentReports` becomes the helper + its existing select, order and limit, with identical results.
  - **`store.ts`, the new read:** `lastReportedRun` = helper + `select('f.fired_at')`, `orderBy('f.fired_at', 'desc')`, `limit(1)`, returning `row?.fired_at ?? null`. Its interface doc, modelled on `lastCompletedRun`'s: the start of the newest run that left a report, under `recentReports`' owner rule; what a check-in message marks a reply new against; null when there's none.
  - **`checkin-message.ts`:** `lastReportedRun: Date | null` goes on `CheckInMessageInput` after `reports`. Doc: it's the start of the newest check-in that left a report, read for the person this check-in runs as (`RoutinesStore.lastReportedRun`). A reply sent after it is new; null means none has reported, so every reply is new. `repliesParagraph(replies, lastReportedRun: Date | null)` marks a reply when `lastReportedRun === null || sentAt > lastReportedRun`. Reword its doc, which names `newestReport`, to match. The renderer passes `input.lastReportedRun`.
  - **`fire.ts`:** add `'lastReportedRun'` to the `Pick`. Inside the existing try, right after `recentReports`, read it for `{ agentId: row.agentId, routineId: row.routineId, actorUserId: row.ownerUserId }`. A failure goes through `fail(err)` like its siblings. Pass it to `renderCheckInMessage`.

- [ ] **Step 6: Run the package.** `pnpm --filter @ax/routines test`, then `pnpm --filter @ax/routines build`. Expected: PASS (every existing check-in message test is byte-identical, since nothing filters yet) and exit 0. Grep check: `grep -rn "renderCheckInMessage(" packages/routines/src` shows `lastReportedRun` in every call (or a spread of `SCHEDULED`).

- [ ] **Step 7: Commit.** Stage the files above, then commit `[TASK-921] Check-in replies are marked new against the newest reporting run, read on its own`.

---

### Task 2: A check-in after a clear reads no report from before it [tier: sensitive]

Runs `security-checklist` (which model-written text reaches a later model turn). This is the card's fix.

**Files:**
- Modify: `packages/routines/src/store.ts`: `recentReports`' interface doc (`:272-283`) and impl (the predicate).
- Modify (docs a clear now makes incomplete): `packages/routines/src/migrations.ts:69-72` (column doc) and `:727-728` (`addNotesClearedColumn` doc); `packages/routines-contract/src/services.ts:128` (`routines:clear-notes`); `packages/routines/src/checkin-message.ts` (`reports` doc `:24-31`, the `lastReportedRun` doc from Task 1, the renderer doc `:145-175`); `packages/routines/src/fire.ts` (task-branch comment `:366-379`).
- Test: `packages/routines/src/__tests__/clear-notes-store.test.ts`, `checkin.test.ts`.

**Interfaces:**
- Consumes: `reportedRunsQuery`, `lastReportedRun`, `CheckInMessageInput.lastReportedRun` (Task 1).
- Produces: nothing new; `recentReports`' signature is unchanged.

- [ ] **Step 1: Write the failing store tests.** In `clear-notes-store.test.ts`, add `describe('what a check-in reads after a clear (TASK-921)')`. Add local helpers:
  - `finished(row, requestId, at, report = onTrack)`: `bound(row, requestId, \`c-${requestId}\`, at)`, then `record(run, { report })`, then `f.store.finishDispatch({ dispatchId: run.dispatchId, outcome })`, each expected to succeed.
  - `reports(routineId)` = `recentReports({ agentId: 'a', routineId, actorUserId: 'owner', limit: 3 })`.
  - `last(routineId)` = `lastReportedRun({ agentId: 'a', routineId, actorUserId: 'owner' })`.
  - `offTrack = { status: 'off-track', update: 'Three tickets are past an hour.', ask: null } as const`.

```ts
it('skips the reports of runs accepted at or before the clear, keeps one accepted after, and never fills the limit with older ones', async () => {
  const row = await f.store.createAuthored(taskInput('task'));
  await finished(row, 'before', now);
  await finished(row, 'same-instant', later, needsYou);
  expect(await clear(row.routineId, later)).toBe('cleared');            // stamp = later
  expect(await reports(row.routineId)).toEqual([]);
  expect(await last(row.routineId)).toEqual(later);                     // the hidden run still anchors replies
  await finished(row, 'after', at(later, 1), offTrack);
  expect(await reports(row.routineId)).toEqual([{ firedAt: at(later, 1), report: { ...offTrack, reading: null } }]);
  expect(await last(row.routineId)).toEqual(at(later, 1));
});

it('leaves out a check-in open at the clear, though it reports after it, even when the host clock stepped back', async () => {
  const row = await f.store.createAuthored(taskInput('task'));
  const open = await bound(row, 'open', 'c-open', later);
  expect(await clear(row.routineId, now)).toBe('cleared');              // its clock reads a minute before `open` started
  expect(await record(open, { report: needsYou, now: at(later, 1000) })).toBe('recorded');
  expect(await f.store.finishDispatch({ dispatchId: open.dispatchId, outcome })).toBe(true);
  expect(await reports(row.routineId)).toEqual([]);
  expect(await last(row.routineId)).toEqual(later);
});
```

- [ ] **Step 2: Rewrite and add the end-to-end tests** in `checkin.test.ts`'s `describe('clearing a task’s notes (TASK-910)')`. Import `type Clock` from `'../clock.js'`.
  - `"after the person clears the notes, the next check-in's message has none"`: expect `reports: []` (keeping `lastReportedRun: first!.firedAt`). Change the `:313` comment to "Run 1 started before the clear: neither its notes nor its report comes back (TASK-921)." Add `expect(message).not.toContain(NEEDS_YOU.update)`.
  - `'notes cleared while a check-in runs stay cleared, even when it reports notes'`: run 3 expects `reports: []` (keeping `lastReportedRun: second!.firedAt`), plus `not.toContain(RUN_2.update)` and `not.toContain(NEEDS_YOU.update)`. Comment: run 2 started before the clear (the stamp is at least its start), so neither its report nor run 1's reaches run 3.
  - New test, on a manual clock that only the test moves (`canary.test.ts:816-824`'s `Clock`, passed as `createCheckInHarness({ clock })`):

```ts
it('TASK-921: after a clear, a check-in reads only reports from check-ins that started after it, and replies the earlier ones saw stay seen', async () => {
  // clock at 2026-10-09T12:00:00Z; `now += 60_000` before each step
  // 12:01 replyCheckIn(task, 'reply-1', REPLY, reports { ...NEEDS_YOU, notes: NOTES }); const [first] = await runs(task, 1)
  // 12:02 clearNotes(task)
  // 12:03 second = checkIn(task, 'run-2', reports RUN_2)   (RUN_2 = { status: 'off-track', update: 'One ticket still waits on a refund rule.', ask: null })
  expect(second.message).toBe(renderCheckInMessage({ source: 'manual', agentNotes: null, reports: [], lastReportedRun: first!.firedAt,
    replies: [{ sentAt: new Date('2026-10-09T12:01:00Z'), text: REPLY }], missesInARow: 0, steps: null, doneClaimed: false }));
  expect(second.message).not.toContain('(new since your last report)');
  // 12:04 await runs(task, 2); third = checkIn(task, 'run-3', no report)
  expect(third.message).toContain(`> ${RUN_2.update}`);
  expect(third.message).not.toContain(NEEDS_YOU.update);
});
```

- [ ] **Step 3: Run and watch them fail.** `pnpm --filter @ax/routines test clear-notes-store checkin`. Expected: the two store tests and the three clear tests FAIL, because the pre-clear reports are still listed.

- [ ] **Step 4: Implement the predicate.** In `recentReports`, after the helper and before the limit: `r.agent_notes_cleared_at IS NULL OR f.fired_at > r.agent_notes_cleared_at`. In Kysely: `.where(eb => eb.or([eb('r.agent_notes_cleared_at', 'is', null), eb('f.fired_at', '>', eb.ref('r.agent_notes_cleared_at'))]))`. Keep `lastReportedRun` without it, with one line saying why: replies those runs saw stay seen.
  - Docs:
    - `recentReports`' interface doc gains a TASK-921 sentence. It returns none of the reports of runs accepted at or before the person last cleared the task's notes (`agent_notes_cleared_at`, the same cut as `recordReport`'s notes guard), because those runs read the notes the person removed. That rule holds before the limit too.
    - `lastReportedRun`'s doc adds "whatever the person last cleared: a clear hides those reports, yet the check-ins that made them saw every reply sent before they started".
    - `migrations.ts:69-72`: add "…and no such run's report reaches a later check-in's message (`recentReports`, TASK-921)".
    - `migrations.ts:727-728`: after "the rest of the report still lands", add that its report, like every earlier run's, stays out of later check-in messages, while the task page still shows it (TASK-921).
    - `routines-contract/src/services.ts:128`: "No run accepted at or before the clear can write notes again, and none of their reports reaches a later check-in (TASK-921)."
    - `checkin-message.ts`: the `reports` doc and the renderer doc each gain "none from a check-in that started at or before the person last cleared the notes (TASK-921)". The `lastReportedRun` doc gains "whether or not a clear hides its report from `reports`".
    - The `fire.ts` task-branch comment gains: reports skip check-ins that started at or before the person last cleared the notes (TASK-921), and the newest reporting check-in's start is read on its own, so replies those check-ins saw aren't marked new again.

- [ ] **Step 5: Run the package.** `pnpm --filter @ax/routines test`, then `pnpm --filter @ax/routines-contract build && pnpm --filter @ax/routines build`. Expected: PASS and exit 0, including every existing `recentReports` test (`limit is clamped`, the tie order, the owner tests).

- [ ] **Step 6: Commit.** Stage the files above, then commit `[TASK-921] After a notes clear, check-in messages leave out reports from check-ins that started before it`.

---

### Task 3: The design doc says what a clear keeps out [tier: mechanical]

**Files:**
- Modify: `docs/plans/2026-10-20-agent-tasks-design.md`: §4.2 (`:432-434`), §7 (`:788-790`), §15 (a new last row).

**Interfaces:** none (prose only; Tasks 1 and 2 define the behaviour described).

- [ ] **Step 1: §4.2.** "the last three updates" becomes "the last three updates (only from check-ins that started after the person last cleared the notes, TASK-921)".
- [ ] **Step 2: §7.** After "but can’t put notes back (TASK-910).", insert: "Nor does its report, or any earlier one, come back: a check-in message lists only the reports of check-ins that started after the clear, and replies those earlier check-ins saw still read as seen (TASK-921). The task page still shows every report."
- [ ] **Step 3: §15.** Append `| 2026-12-01 | Implemented (TASK-921) | A clear also keeps earlier reports out of the check-in message: it lists only the reports of check-ins that started after the person last cleared the notes, and one that started in the same instant counts as before. Replies those earlier check-ins saw still read as seen. The task page still shows every report. |`
- [ ] **Step 4: Verify.** `grep -n "TASK-921" docs/plans/2026-10-20-agent-tasks-design.md` shows three hits (§4.2, §7, §15).
- [ ] **Step 5: Commit.** Stage the design doc, then commit `[TASK-921] Design doc: what a notes clear keeps out of check-ins`.

---

**Addendum (review round 1).** As planned, the stamp only counted runs still open at the clear. So "every pre-clear run has `fired_at ≤ stamp`" was false for a finished run under a clock that stepped back. Commit `cd9906623` makes `clearAgentNotes` also take the routine's newest fire row start into the GREATEST, which makes it true. See the decisions shard's review rows.
