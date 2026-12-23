# TASK-1263: a services restart tells the continuations it can't carry — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two kinds of request that a services restart can't carry stop hanging. (1) A restart called off after its segment was already held now tells the requests folded into that segment. (2) A decision continuation queued on the old sandbox, and not folded, is ended clearly once the swap cuts that sandbox off.

**Architecture:** All behaviour lives in `@ax/chat-orchestrator` (`continueAfterServiceRestart` and its `resumedContinuations` book). `@ax/decisions` adds one boolean to the `chat:resume` payload (`streamed`), so the orchestrator records only resumes a caller actually follows. The orchestrator also records only resumes that every gate let through (a late subscriber priority). One shared claim helper serves the existing TASK-1257 path and both new paths.

**Tech Stack:** TypeScript, vitest (fake timers for the race tests), the in-process HookBus.

**Spec:** card TASK-1263 (parent TASK-1257, from the PR #1274 review); `docs/plans/2026-11-12-sandbox-service-reach-design.md` §3 step 4; decisions shard `.claude/memory/decisions/2026-12-23-TASK-1263.md` (every design call and residual is logged there with alternatives).

**Premise check (done by the planner, on 52f816897):**
- Gap 1 is real. In the harness, a routed restarting request that times out while its turn-error is slow, then has its segment held, is called off (`turn-ended`). On unfixed code a folded decision continuation gets no turn-error, ever. A folded routed request waits until its own turn limit and then shows a false `chat-run-timeout`.
- Gap 2 is real. A continuation resumed during the turn, not folded, gets nothing at a successful swap. The code says why: R30 moves only `MovableWait`s, the old session's terminate strands its inbox, and `deliverResolution` is one-shot (it returned `delivered: true`, so the replay fallback never runs).
- Nothing in the card is already done or moot. TASK-1262/1264/1265 did not touch either path. TASK-1264 made the folded-fire `.catch` unreachable, and that still holds.
- A planner prototype of Tasks 2–4 (scratch copy, not this tree) passes all 786 `@ax/chat-orchestrator` tests plus the 8 new ones, and `tsc --noEmit` is clean. Every new test below was run red against unfixed code, with the failure quoted. Each guard was mutation-checked. The prototype is at `/private/tmp/claude-501/s/195580539465/scratchpad/co-1263/root/orchestrator.fixed.ts` and `plugin.fixed.ts`, as a reference only. It has no comments, and the plan is what you implement.

## Global Constraints

- Stay off TASK-1267's lines. TASK-1267 is building agent-facing notices for a cleared or kept set in parallel, in the same file. Keep every existing line of the called-off branch byte-identical (`serviceRestarts.cancel`, the `service_restart_abandoned` log, the `setConversationServiceSet(... 'restart-abandoned')` block) and add only new lines. Do not touch `restartWithServices`, `stopServices`, or the swap's `finally` set-clear block.
- No new reason code and no label change. Gap 2 uses `'sandbox-terminated'`. Gap 1 uses the restarting request's own `outcome.reason`.
- `fireTurnError` cannot reject (TASK-1264). Don't add `.catch` to new fires.
- Tests go in the middle of `restart-with-services.test.ts`, never at the end, to avoid parallel-branch append collisions. New describes go between the end of the TASK-1257 describe (`});` at line 2098) and the `// TASK-1225 — the old session's terminate is what cuts...` comment (line 2100). Both are nested in the top-level `describe('restart_with_services (dev services on demand)')`, so `track`, `waitFor`, `flush` and `setup` are in scope.
- Negative tests that pass on unfixed code by construction are labelled `(guard)` (the TASK-1257 convention).
- Comments use the file's existing voice: plain sentences, TASK ids in parentheses, no "now"/"new" phrasing that rots.
- `security-checklist` is required for the PR (see the end). Add the boundary-review answers for `chat:resume` to the PR description.

## Review Focus

1. **The set must be off before a folded request's caller hears.** Otherwise that person can send the next message while the row still says the set is on, and a sandbox with services starts unasked. Pinned in Task 3, test A (`setWhenTold` is `[null]`).
2. **A called-off restart must not tell an unfolded, queued continuation.** The old sandbox stays up and its runner answers it. Pinned in Task 3, test A (`cont-queued` gets nothing).
3. **A swap whose new sandbox fails to open after the close tells each continuation exactly once.** The queued one gets `sandbox-terminated` at the close, and the folded one gets the failure from the finally. Pinned in Task 4, test C.
4. **A swap that throws before closing the old sandbox tells the queued one nothing.** The old runner still has it. Pinned in Task 4, test D (guard).
5. **A malformed continuation id runs dark, so `streamed` is false.** Pinned in Task 1.

---

### Task 1: `chat:resume` says whether a caller follows the continuation `[tier: integration]`

**Files:**
- Modify: `packages/decisions/src/delivery.ts`. The `CHAT_RESUME_HOOK` doc at lines 40–49, and the `bus.fire(CHAT_RESUME_HOOK, …)` payload at lines ~180–186.
- Test: `packages/decisions/src/__tests__/attendance.test.ts`. The `chat:resume` describe, lines 442–520.

**Interfaces:**
- Produces: the `chat:resume` payload `{ decisionId: string; outcome: 'approved' | 'dismissed'; streamed: boolean }`. `streamed` is `streamReqId !== null`: true exactly when the fire's `ctx.reqId` is the continuation id a caller follows. When it is false, the ctx carries a stand-in reqId (`makeAgentContext` mints one) that no turn-end ever names.

- [ ] **Step 1: Write the failing tests.** In `asks first, as the decision’s OWNER…`, change the expected payload (line 463) to `{ decisionId: 'dec_1', outcome: 'approved', streamed: false }`. Then add this test right after `gates the continuation under the request id its terminal events carry`:

```ts
    it('TASK-1263: tells the gate whether a caller follows the continuation (streamed)', async () => {
      const bus = new HookBus();
      withConversations(bus, { 'conv-web': { origin: 'web', activeSessionId: 'sess-1' } });
      withSessionQueue(bus);
      const seen: unknown[] = [];
      bus.subscribe<unknown>('chat:resume', 'test-gate', async (_c, payload) => { seen.push(payload); });
      await deliverResolution({ bus, ctx: ctx(), decision: decision(), outcome: 'approved', continuationReqId: 'req-follow' });
      // A malformed id rides as absent: the agent runs it dark.
      await deliverResolution({ bus, ctx: ctx(), decision: decision(), outcome: 'approved', continuationReqId: '' });
      await deliverResolution({ bus, ctx: ctx(), decision: decision(), outcome: 'dismissed' });
      expect(seen).toEqual([
        { decisionId: 'dec_1', outcome: 'approved', streamed: true },
        { decisionId: 'dec_1', outcome: 'approved', streamed: false },
        { decisionId: 'dec_1', outcome: 'dismissed', streamed: false },
      ]);
    });
```

- [ ] **Step 2: Run them and see them fail.** Run `pnpm --filter @ax/decisions exec vitest run src/__tests__/attendance.test.ts`. This file is pure HookBus and needs no Docker. Expected: 2 FAIL. Each received payload lacks `streamed`, for example `- streamed: false`.
- [ ] **Step 3: Implement.** In `delivery.ts`, send `{ decisionId: decision.id, outcome, streamed: streamReqId !== null }`. Extend the `CHAT_RESUME_HOOK` doc with the payload and what `streamed` means. It should also say that `@ax/chat-orchestrator` records only streamed resumes, so a restart can tell a caller its reply won't come (TASK-1263). Keep the existing "ctx must be host-built" sentence.
- [ ] **Step 4: Run it and see it pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit.** `git add packages/decisions/src/delivery.ts packages/decisions/src/__tests__/attendance.test.ts && git commit -m "[TASK-1263] chat:resume says whether a caller follows the continuation"`

### Task 2: record only streamed resumes that every gate let through `[tier: sensitive]`

**Files:**
- Modify: `packages/chat-orchestrator/src/orchestrator.ts`. The interface line 2044 (`onChatResume`), the `resumedContinuations` comment at 3510–3536, and `onChatResume` at 3539–3549.
- Modify: `packages/chat-orchestrator/src/plugin.ts:477-489`, the `chat:resume` subscription and its comment.
- Test: `packages/chat-orchestrator/src/__tests__/restart-with-services.test.ts`. Change the harness `resume()` at 400–418 and the `@ax/core` import at lines 2–13 (add `reject`). Add two tests in the TASK-1257 describe, right after `(guard) a folded id the host never resumed gets no turn-error` (line 1987).

**Interfaces:**
- Consumes: Task 1's `streamed`.
- Produces: `onChatResume(ctx: AgentContext, payload: unknown): void`. It returns without recording unless `payload` is an object whose `streamed === true`. `plugin.ts` adds `const CHAT_RESUME_RECORD_PRIORITY = 100;` and subscribes with `{ priority: CHAT_RESUME_RECORD_PRIORITY }`, passing the payload through. Usage-limits' gate runs at the default 0. A rejection ends `fire` before this subscriber runs, and a gate skipped at its 60 s bound doesn't.
- Produces, for the test harness: `resume(conversationId, reqId, agentId = AGENT.id, { streamed = true }: { streamed?: boolean } = {})`, whose payload is `{ decisionId: 'dec-1', outcome: 'approved', streamed }`. Keep the `expect(fired).toEqual({ rejected: false, payload })` line.

- [ ] **Step 1: Update the harness and write the failing tests.**

```ts
    it('TASK-1263: a resume a gate refused is not recorded, so a runner naming it gets it nothing', async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      // usage-limits' gate: the default priority, registered after the orchestrator.
      t.h.bus.subscribe<unknown>('chat:resume', 'test/usage-gate', async () => reject({ reason: 'usage-limit-daily' }));
      const refused = await t.h.bus.fire(
        'chat:resume',
        makeAgentContext({
          sessionId: 'decision-replay-dec-1', agentId: AGENT.id, userId: AGENT.ownerId,
          conversationId: 'conv-1', reqId: 'cont-refused', source: 'routine',
        }),
        { decisionId: 'dec-1', outcome: 'approved', streamed: true },
      );
      expect(refused.rejected).toBe(true);
      await failedRestartFolding(t, ['cont-refused']);
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1']);
    });

    it('TASK-1263: a dark resume (no caller follows its id) is not recorded, so a runner naming it gets it nothing', async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      await t.resume('conv-1', 'cont-dark', AGENT.id, { streamed: false });
      await failedRestartFolding(t, ['cont-dark']);
      expect(t.turnErrors.map((e) => e.reqId)).toEqual(['req-1']);
    });
```

- [ ] **Step 2: Run them and see them fail.** Run `pnpm --filter @ax/chat-orchestrator exec vitest run src/__tests__/restart-with-services.test.ts -t "TASK-1263"`. Expected, verified: `expected [ 'req-1', 'cont-refused' ] to deeply equal [ 'req-1' ]` and `expected [ 'req-1', 'cont-dark' ] to deeply equal [ 'req-1' ]`. The 112 existing tests stay green once the harness passes `streamed: true`.
- [ ] **Step 3: Implement** the interfaces above. Rewrite the `resumedContinuations` comment's second paragraph ("'Resumed' is all this records: chat:resume is fired before any gate…") and the eviction sentence ("a resume a gate refused after this one saw it, a delivery that ran dark"). What it records now is a resume that a caller follows and that every gate let through. A delivery whose queue later failed can still leave an entry behind. Update `plugin.ts`'s comment to say why the priority is late and why only streamed resumes are recorded.
- [ ] **Step 4: Run it and see it pass.** Run `pnpm --filter @ax/chat-orchestrator test`. Expected: all green.
- [ ] **Step 5: Commit.** `[TASK-1263] Record only resumed continuations a caller follows and every gate let through`

### Task 3: a restart called off after its segment ended tells the requests folded into it `[tier: sensitive]`

**Files:**
- Modify: `packages/chat-orchestrator/src/orchestrator.ts`. The called-off branch at 3880–3893 (add lines only), the swap's `foldedWithoutInvoke` filter at 3934–3942 (becomes a helper call), and the helper itself, placed after `forgetEndedContinuations` (~3566).
- Comments in the same task: in the design block, add a paragraph after the TASK-1257 one (after line 3440, before "In-memory, like…"). In the `fireTurnError` comment (2236–2246), "The one exception…" now names three sites. The swap's TASK-1257 comment (3917–3933) should point at the helper.
- Modify: `packages/chat-orchestrator/src/service-sets.ts:279-287`. The `foldedReqIds` doc should add that a restart called off after the segment ended ends them with the turn's failure (TASK-1263).
- Test: `restart-with-services.test.ts`. Add a new describe at the placement given in Global Constraints.

**Interfaces:**
- Produces: `function claimResumedContinuations(reqIds: Iterable<string>, conversationId: string | undefined, agentId: string): string[]`. It is the exact logic of today's swap filter: skip an id in `invokeConversationByReqId`; keep it only if `resumedContinuations` has it for this conversation and agent; delete each kept id (the claim) and return it. The swap's line becomes `const foldedWithoutInvoke = claimResumedContinuations(folded, conversationId, ctx.agentId);`.
- Called-off branch, in this order:
  - After the unchanged log line, compute `foldedFailure = pending.segmentEnded && outcome.kind === 'terminated' ? outcome.reason : null`. Claim right away, before any await (as the swap does): `claimResumedContinuations(new Set(pending.foldedReqIds), …)` when `foldedFailure !== null`.
  - The unchanged set clear.
  - Then, if `foldedFailure !== null`: for each reqId in `reqIdsBySession.get(pending.sessionId)` that isn't `ctx.reqId`, is in the folded set, and is unsettled, call `movableWaits.get(reqId)?.end(foldedFailure)`. The request's own path then fires its turn-error and chat:end.
  - Then `await Promise.all(claimed.map((reqId) => fireTurnError(ctx, reqId, foldedFailure)))`. Use `ctx`, the same ctx the restarting request's own turn-error used.
  - Then `return outcome`.
  - `segment-not-held` has no folds, so nothing changes for it.

- [ ] **Step 1: Write the failing tests.** These are fake-clock tests. The restarting request is routed on purpose. A fresh-spawned one's own `chat:end` reaches the oldest co-resident waiter first, through `resolveWaiterFor`'s fallback (a pre-existing behaviour, logged in the shard), and that would hide the folded-wait half.

```ts
  // TASK-1263 — a restart called off after its segment ended (the turn
  // failed while that segment was ending, so it was held) leaves requests
  // folded into it that no turn-end will name. The restarting request here is
  // ROUTED into a warm sandbox: a fresh-spawned one's own chat:end reaches a
  // co-resident waiter first through resolveWaiterFor's oldest-waiter fallback.
  describe('TASK-1263: a restart called off after its segment ended tells the requests folded into it', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** s-1 warm (req-0 ran there); req-1 routed in asks for a restart; req-1's turn-error waits for `release`. */
    async function routedRestartWithSlowError() {
      const t = await setup({ chatTimeoutMs: 1_000 });
      const p0 = t.invoke('s-1', 'conv-1', 'req-0');
      await waitFor(() => t.queued.length === 1, 'turn 0');
      await t.emitTurnEnd('s-1', 'conv-1', 'req-0', 'assistant');
      await p0;
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      t.h.bus.subscribe<{ reqId: string }>('chat:turn-error', 'test/slow', async (_c, p) => {
        if (p.reqId === 'req-1') await gate;
        return undefined;
      });
      const p1 = t.invoke('placeholder', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 2, 'turn 1 routed into s-1');
      await flush();
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      return { t, p1, release };
    }

    it("a folded decision continuation gets the turn's failure; a folded id the host did not resume here gets nothing", async () => {
      const { t, p1, release } = await routedRestartWithSlowError();
      const setWhenTold: Array<string | null> = [];
      t.h.bus.subscribe<{ reqId: string }>('chat:turn-error', 'test/set-when-told', async (_c, p) => {
        if (p.reqId === 'cont-1') setWhenTold.push(t.row('conv-1').serviceSet);
        return undefined;
      });
      await t.resume('conv-1', 'cont-1');
      await t.resume('conv-2', 'cont-other');
      await t.resume('conv-1', 'cont-queued'); // queued behind, not folded: the old sandbox stays, so it is answered there
      await vi.advanceTimersByTimeAsync(1_000); // req-1's limit, with its restart pending
      await waitFor(() => t.turnErrors.some((e) => e.reqId === 'req-1'), 'req-1 timed out');
      await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-1', 'cont-other', 'cont-forged']);
      expect(t.segmentEnds).toHaveLength(2); // held: no caller saw it
      release();
      expect(await p1).toMatchObject({ kind: 'terminated', reason: 'chat-run-timeout' });
      await flush();
      expect(t.turnErrors.filter((e) => e.reqId !== 'req-1')).toEqual([{ reqId: 'cont-1', reason: 'chat-run-timeout' }]);
      expect(setWhenTold).toEqual([null]); // the set went off first
      expect(t.opens).toHaveLength(1);
      expect(t.row('conv-1').serviceSet).toBeNull();
    });

    it('a folded request waiting in that sandbox ends with the turn now, not at its own limit, and is told once', async () => {
      const { t, p1, release } = await routedRestartWithSlowError();
      await vi.advanceTimersByTimeAsync(500);
      const p2 = t.invoke('placeholder', 'conv-1', 'req-2'); // its own limit: at 1_500
      await waitFor(() => t.queued.length === 3, 'message 2 routed into s-1');
      const out2 = track(p2);
      await t.resume('conv-1', 'req-2'); // even if its id was resumed too
      await vi.advanceTimersByTimeAsync(500); // req-1's limit, at 1_000
      await waitFor(() => t.turnErrors.some((e) => e.reqId === 'req-1'), 'req-1 timed out');
      await t.endSegment('s-1', 'conv-1', 'req-1', ['req-2']);
      release();
      await p1;
      await flush();
      expect(out2).toEqual([expect.objectContaining({ kind: 'terminated', reason: 'chat-run-timeout' })]);
      expect(t.turnErrors.filter((e) => e.reqId === 'req-2')).toEqual([{ reqId: 'req-2', reason: 'chat-run-timeout' }]);
    });
  });
```

- [ ] **Step 2: Run them and see them fail.** Run `… -t "called off after its segment ended"`. Expected, verified on unfixed code: `expected [] to deeply equal [ { reqId: 'cont-1', …(1) } ]` and `expected [] to deeply equal [ ObjectContaining{…} ]`. On unfixed code req-2 ends only at 1_500, with a false timeout.
- [ ] **Step 3: Implement** the interfaces and comments above. The design-block paragraph should say: if a restart is called off after its segment ended (the turn failed while that segment was ending, so step 2 held it), the requests folded into it end with the turn's failure. A waiting one ends through its own path, and a continuation the host resumed gets a turn-error from here (TASK-1263), because no turn-end will name them. Claimed before any await, as at the swap.
- [ ] **Step 4: Run it and see it pass.** Run `pnpm --filter @ax/chat-orchestrator test`. Expected: all green, the TASK-1257 describe included (the helper refactor).
- [ ] **Step 5: Mutation check (do not commit).** Remove the `invokeConversationByReqId` skip from the helper, then remove the `.end(foldedFailure)` call. Each must turn test 2 red. Restore both.
- [ ] **Step 6: Commit.** `[TASK-1263] A restart called off after its segment ended tells the requests folded into it`

### Task 4: the swap ends a queued decision continuation it can't carry `[tier: sensitive]`

**Files:**
- Modify: `packages/chat-orchestrator/src/orchestrator.ts`. Touch these places:
  - The `resumedContinuations` declaration and `onChatResume` (add `seq`).
  - `runAgentInvoke` at 4192–4239: set the lower bound next to `invokeConversationByReqId.set` (4198), delete it in the finally next to 4232.
  - The swap, after `serviceRestarts.take` (3894): capture the upper bound.
  - Right after `await closeSandboxForServiceRestart(ctx, pending.sessionId);` (4074): claim and tell.
  - Comments: the swap's R30 comment (3903–3916) ends with "A waiter with no movable wait yet … is left as is". Add that a queued decision continuation has no wait at all and is told after the close (below). In the design block's step 3, add one sentence. In the `fireTurnError` comment, add the third site.
- Test: `restart-with-services.test.ts`. Add a second new describe directly after Task 3's.

**Interfaces:**
- Consumes: `claimResumedContinuations` (Task 3) and Task 2's recording rule.
- Produces:
  - `resumedContinuations: Map<string, { conversationId: string; agentId: string; seq: number }>`, with `let resumeSeq = 0`. `onChatResume` sets `seq: ++resumeSeq`. A repeat resume is deleted and then set, as now, so it gets a new `seq`.
  - `const resumeSeqAtInvokeStart = new Map<string, number>()`.
  - `function resumedBetween(after: number, upTo: number): string[]` returns the ids with `after < seq <= upTo`. Folded ids need no filter: the swap's TASK-1257 claim at the take already removed them. The planner's mutation check showed an extra filter changes nothing. Say so in a comment.
  - In the swap: `const resumedBeforeSwap = resumeSeq;` right after `take`. After the close:
    ```ts
    const lost = claimResumedContinuations(
      resumedBetween(resumeSeqAtInvokeStart.get(ctx.reqId) ?? resumedBeforeSwap, resumedBeforeSwap),
      conversationId, ctx.agentId,
    );
    await Promise.all(lost.map((reqId) => fireTurnError(restartCtx, reqId, 'sandbox-terminated')));
    ```
- Why each bound (put this in the comment):
  - Lower bound: a continuation resumed before this request started ran before its turn (the inbox is FIFO). An entry left from then is one whose turn failed or whose delivery failed, and its caller is long gone.
  - Upper bound at the take: `chat:resume` fires after the delivery reads the row, so every resume recorded before the take read the row before R19 and was queued to the old sandbox, never the new one.
  - After the close: until the terminate the old runner can still answer it. Its turn-end removes the entry (`forgetEndedContinuations`).
  - Awaited: the turn clock is paused here (TASK-1245), and each subscriber is bounded at 30 s.

- [ ] **Step 1: Write the failing tests.**

```ts
  // TASK-1263 — a decision continuation @ax/decisions queued on the old
  // sandbox that the runner didn't fold has no wait to move (R30): its entry
  // goes with the old inbox. Once that sandbox is cut off, its caller is told.
  describe('TASK-1263: a decision continuation queued on the old sandbox and not folded is told it ended', () => {
    it('told sandbox-terminated once the old sandbox is cut off, not before; one the old runner finished first is not', async () => {
      let releaseTerminate!: () => void;
      const t = await setup({ terminateGate: new Promise<void>((r) => { releaseTerminate = r; }) });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      // @ax/decisions resumes each, then queues its entry on s-1. The runner folds neither.
      await t.resume('conv-1', 'cont-1');
      await t.resume('conv-1', 'cont-done');
      await t.endSegment('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.proxyCloses.includes('s-1'), 'the old sandbox closing');
      for (let i = 0; i < 20; i++) await flush();
      expect(t.turnErrors).toEqual([]); // until the terminate, the old runner can still answer them
      await t.emitTurnEnd('s-1', 'conv-1', 'cont-done', 'assistant'); // and it answers one
      releaseTerminate();
      await waitFor(() => t.notes().length === 1, 'the note');
      await flush();
      expect(t.turnErrors).toEqual([{ reqId: 'cont-1', reason: 'sandbox-terminated' }]);
      await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(t.turnErrors).toEqual([{ reqId: 'cont-1', reason: 'sandbox-terminated' }]);
    });

    it('only one resumed while this request ran and before its swap, streamed, for this conversation and agent, and not folded', async () => {
      let releaseTerminate!: () => void;
      const t = await setup({ terminateGate: new Promise<void>((r) => { releaseTerminate = r; }) });
      await t.resume('conv-1', 'cont-early'); // before this request: its own turn ran before this one
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.resume('conv-1', 'cont-1');
      await t.resume('conv-1', 'cont-dark', AGENT.id, { streamed: false });
      await t.resume('conv-2', 'cont-conv2');
      await t.resume('conv-1', 'cont-agent2', 'agent-2');
      await t.resume('conv-1', 'cont-folded');
      await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-folded']);
      await waitFor(() => t.proxyCloses.includes('s-1'), 'the old sandbox closing');
      await t.resume('conv-1', 'cont-late'); // after the swap began: it may have read the new session
      releaseTerminate();
      await waitFor(() => t.notes().length === 1, 'the note');
      await flush();
      expect(t.turnErrors).toEqual([{ reqId: 'cont-1', reason: 'sandbox-terminated' }]);
      await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
      expect(await p1).toEqual({ kind: 'complete', messages: [] });
      expect(t.turnEnds).toEqual([{ reqId: 'req-1', sessionId: t.opens[1]!.sessionId, foldedReqIds: ['cont-folded'] }]);
      expect(t.turnErrors).toEqual([{ reqId: 'cont-1', reason: 'sandbox-terminated' }]);
    });

    it('a restart whose new sandbox fails to open: the queued one is told at the close, the folded one by the finally, each once', async () => {
      const t = await setup({ openSessionThrowsOn: 2 });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.resume('conv-1', 'cont-1');
      await t.resume('conv-1', 'cont-folded');
      await t.endSegment('s-1', 'conv-1', 'req-1', ['cont-folded']);
      expect(await p1).toMatchObject({ kind: 'terminated', reason: 'dev-service-failed' });
      await flush();
      expect(t.turnErrors).toEqual([
        { reqId: 'cont-1', reason: 'sandbox-terminated' },
        { reqId: 'req-1', reason: 'dev-service-failed', detail: expect.stringContaining('mongo') },
        { reqId: 'cont-folded', reason: 'dev-service-failed' },
      ]);
    });

    it('(guard) a swap that throws before closing the old sandbox tells the queued one nothing: the old runner still has it', async () => {
      let acted = false;
      const t = await setup({
        throwOnLog: 'conversation_bind_failed_restart',
        onBind: (i, r) => {
          if (acted || i.reqId !== 'req-1' || i.sessionId === 's-1') return;
          acted = true;
          Object.assign(r, { activeSessionId: i.sessionId, activeReqId: i.reqId });
          throw new Error('connection reset');
        },
      });
      const p1 = t.invoke('s-1', 'conv-1', 'req-1');
      await waitFor(() => t.queued.length === 1, 'turn 1');
      expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
      await t.resume('conv-1', 'cont-1');
      const thrown = p1.then(() => null, (err: unknown) => err);
      await t.endSegment('s-1', 'conv-1', 'req-1');
      expect(await thrown).toBeInstanceOf(Error);
      await flush();
      expect(t.terminated).toEqual([]);
      expect(t.turnErrors.filter((e) => e.reqId === 'cont-1')).toEqual([]);
    });
  });
```

- [ ] **Step 2: Run them and see them fail.** Run `… -t "queued on the old sandbox"`. Expected on unfixed code: tests A and B fail with `expected [] to deeply equal [ { reqId: 'cont-1', …(1) } ]` (verified). Test C fails because `cont-1` is missing from `turnErrors`. Test D is a guard and passes.
- [ ] **Step 3: Implement** the interfaces and comments above.
- [ ] **Step 4: Run it and see it pass.** Run `pnpm --filter @ax/chat-orchestrator test` and `pnpm --filter @ax/chat-orchestrator build`. Expected: green, and tsc clean.
- [ ] **Step 5: Mutation check (do not commit).** Each of these must turn the named test red:
  - Lower bound replaced by `0`: test B.
  - Upper bound replaced by `resumeSeq` read at the close: test B.
  - Tells moved before the close: test A.
  - Claim moved to the take: test A, because `cont-done` gets told.
  - Plugin priority removed: Task 2's gate test.
  - The `streamed` check removed: Task 2's dark test and test B.

  All six were verified by the planner. Restore everything.
- [ ] **Step 6: Commit.** `[TASK-1263] The swap ends a queued decision continuation it can't carry`

### Task 5: docs and changeset `[tier: mechanical]`

**Files:**
- Modify: `docs/plans/2026-11-12-sandbox-service-reach-design.md:109-112` (step 4). The sentence "If the turn fails instead, that message fails with it…" is the stale line that made gap 1 look handled. Make it say that if the turn fails, before or after the swap, that message fails with it and its caller gets the same error (TASK-1257, TASK-1263). Add one sentence: a decision answered while the first segment ran, which the runner didn't fold, can't follow the swap. Its reply ends with an error when the old sandbox closes, and it is not re-delivered. The approval still stands.
- Modify: `docs/plans/2026-05-24-current-architecture.md:493-505`. The payload is `{ decisionId, outcome, streamed }`. The orchestrator row now records only streamed resumes, after every gate. It tells folded ones when the continuation fails or the restart is called off after its segment ended, and unfolded ones queued on the old sandbox once the swap closes it (TASK-1257, TASK-1263).
- Create: `.changeset/task-1263-restart-continuations.md`:

```md
---
'@ax/chat-orchestrator': patch
'@ax/decisions': patch
---

When an agent restarts its sandbox to start dev services, a reply someone is waiting on no longer spins forever just because it can't follow the restart. If the turn ran out of time (or its sandbox died) right as it was handing over, the messages and decision replies it had picked up now end with that same error instead of hanging. And a reply to a decision you answered while the agent was busy, still sitting in the old sandbox, now ends with a clear "didn't finish" once that sandbox shuts down. Your approval still stands: the agent can make the approved call the next time it tries.
```

- [ ] **Step 1:** Make the edits. Grep the prose spellings too: `grep -n "fails with it\|{ decisionId, outcome }" docs/plans/2026-11-12-sandbox-service-reach-design.md docs/plans/2026-05-24-current-architecture.md`. Nothing stale should remain.
- [ ] **Step 2: Commit.** Commit this together with the planner's shard (`.claude/memory/decisions/2026-12-23-TASK-1263.md`, which the builder commits): `[TASK-1263] Docs and changeset`

## Verification gate (before the PR)

```bash
pnpm --filter @ax/chat-orchestrator test
pnpm --filter @ax/decisions exec vitest run src/__tests__/attendance.test.ts
pnpm --filter @ax/chat-orchestrator build && pnpm --filter @ax/decisions build
pnpm lint
pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts   # @ax/decisions' other suites need an explicit DOCKER_HOST
```

## For the PR description

**Boundary review (`chat:resume` payload gains `streamed`):**
- Alternate impl: any host-started continuation that wakes a parked agent, such as a future task or routine wake-up, fires `chat:resume` and sets `streamed` by whether it hands a caller-followed reqId.
- Leaky names: none. `streamed` is a fact about the caller, not about a backend.
- Subscriber risk: usage-limits ignores it. The orchestrator treats an absent value as false (fail-closed), so a producer that leaves it out gets no restart tells, which was the behaviour before TASK-1263.
- Wire: in-process only, not an IPC action.

**`security-checklist`:** required.
- Runner-written `foldedReqIds` now reach a host-emitted, persisted `chat:turn-error` on a second path, the called-off one. It goes through the same claim filter: only host-resumed, streamed, gate-admitted continuations of this conversation and agent, and never an in-flight invoke.
- Gap 2 names ids the host itself recorded, bounded in time.
- `chat:resume` subscriber ordering now follows the usage gate.
- No sandbox, IPC wire, plugin loading or dependency change.

**Accepted residuals:** see the decisions shard. In brief:
- A resume recorded after the take whose row read came before R19 stays untold.
- In the TASK-1226 kept-newer race, a continuation queued to a newer sandbox can be told wrongly.
- A delivery whose queue fails after the close gets the error while decisions replays the call.
- A turn-end in flight at the terminate can show next to an error card.
- Each fire clears agent-activity by agentId, as TASK-1257's fires already do.
