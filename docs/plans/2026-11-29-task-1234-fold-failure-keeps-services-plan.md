# TASK-1234: A hiccup no longer turns a conversation's dev services off — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A transient error while a sandbox is being assembled no longer clears the conversation's service set. A failure that would come back on every turn still clears it, so a conversation can't get stuck.

**Architecture:** The fix goes one block earlier than the card says, because that is where the hiccup happens (see "What we found").
- `resolveEffectiveConnectors` tells its caller when its empty list means "the read failed" rather than "no connectors".
- The spawn's service-set drop then keeps the set on the conversation when the read failed, instead of calling the set gone. That sandbox opens without the set, as today, and the conversation's next sandbox folds it again.
- The C2 fold catch keeps clearing. Its comment is rewritten to say why, and a guard test pins that.

No hook, wire, schema, migration or dependency change.

**Tech Stack:** TypeScript and Vitest, in `@ax/chat-orchestrator` only.

**Spec:** the TASK-1234 card (a follow-up from PR #1255). `docs/plans/2026-11-12-sandbox-service-reach-design.md` §3.1 and §3.3 (decision 4: the set is sticky until the agent turns it off). The dev-services plan's rulings R29 and R32 are history. Decisions and rejected alternatives are in `.claude/memory/decisions/2026-11-29-TASK-1234.md`. Read it before Task 1.

## What we found (premise check, at 9e343553a)

**The cited site can't see a transient error.** The C2 catch is `orchestrator.ts:5582-5611`. Its only bus call is `services:validate`, and its one registrant, `@ax/validator-service`, is pure and in memory:
- no I/O and no `await`;
- it answers `invalid` instead of throwing (`validator-service/src/plugin.ts:17-23`, `:138-148`);
- `HookBus.call` runs the handler before `withTimeout` arms its timer (`core/src/hook-bus.ts:498-514`), so `timeout` can't fire;
- `hasService` gates the call, so `no-service` can't fire either.

`foldConnectorCaps` is synchronous and pure (`connector-union.ts:886`). Its one explicit throw is the collision (`:987`).

So every failure that reaches the catch comes back on the next spawn. Keeping the set there would stick the conversation, which is what C2 exists to prevent. The card's literal fix would be a no-op (a retry gives the same answer) or a regression (keeping the set makes a validator bug a stuck conversation).

**The hiccup the card describes is the connector read.** `connectors:list-effective` is a Postgres read (`connectors/src/effective-connectors.ts:64-117`). When it throws, `resolveEffectiveConnectors` returns `[]` (`connector-union.ts:216-222`). The spawn can't find the conversation's set among the offered ones, calls it `set-unavailable` and clears it (`orchestrator.ts:5541-5558`). This is silent: no turn error, and a sandbox opens with no connectors and no services. That is the card's "a brief hiccup silently turns a conversation's services off".

**Pointers that turned out wrong:** "a validate bus throw may be transient" (it can't be, with the shipped validator), and "the fix is localized to the catch". An unexpected `foldConnectorCaps` throw is real, as the brief guessed.

## Global Constraints

- Invariants 1–5 (CLAUDE.md). `resolveEffectiveConnectors` is a module function inside `@ax/chat-orchestrator`, not a hook, so there is no boundary review.
- New log value: the existing `service_set_dropped` warn line gains `reason: 'connectors-read-failed'`. Existing reasons and `setConversationServiceSet` reason strings stay as they are (`'set-unavailable'`, `'at-cap'`, `'fold-failed'`).
- Only a **thrown** `connectors:list-effective` counts as a failed read. It doesn't count when the hook is absent, and it doesn't count when `connectors:resolve` fails for a skill-referenced connector: that throws `not-found` for a deleted connector on every spawn (decisions shard, row 5).
- Stay off the in-flight siblings' hunks (#1273 / TASK-1245 and the TASK-1257 branch):
  - in `orchestrator.ts`, edit only about 5398–5415 and 5534–5600;
  - in the restart test file, edit only the setup opts type tail (after `terminateFailsFor`, line 120), add a wrapper after the `services` record (after line 272), and add a new describe after the C2 describe (after line 1542);
  - leave setup's return object, the imports and `docs/plans/2026-11-12-sandbox-service-reach-design.md` untouched.
- Plans are history: leave `docs/plans/2026-11-23-dev-services-on-demand-plan.md` as is.
- Packages resolve each other through `dist/`. `pnpm --filter @ax/chat-orchestrator build` (`tsc --build`) is the type check, because vitest tolerates type errors.
- `--filter` goes before the script: `pnpm --filter @ax/chat-orchestrator exec vitest run <file>`.
- Commit messages start with `[TASK-1234]`. The changeset uses the CLAUDE.md voice.

## Review Focus

1. **A set that is really gone still clears** when the connector list reads fine (connector deleted, or switched to always-on). Pinned by the existing `a vanished set is cleared at routing`, re-run in Task 2 Step 5.
2. **A preset with no `connectors:list-effective` has no connectors**, so a set there is gone, not unknown. Task 1's test: an absent hook doesn't call `onReadFailed`.
3. **A restart whose new sandbox can't read the connectors keeps the set.** The continuation completes, and `continueAfterServiceRestart`'s finally clears only on failure. TASK-1257 edits that finally, so this test is the cross-card guard. Task 2 Test B.
4. **A thrown `services:validate` call keeps clearing** (the stuck-conversation guard). Task 3's guard test.
5. **An operator can tell a kept set from a cleared one** in the logs: `service_set_dropped` carries `connectors-read-failed`. Asserted in Task 2 Test A.

## File map

- `packages/chat-orchestrator/src/connector-union.ts`: `resolveEffectiveConnectors` (Task 1).
- `packages/chat-orchestrator/src/orchestrator.ts`: the spawn's call site and service-set drop (Task 2); the C2 comment (Task 3).
- `packages/chat-orchestrator/src/__tests__/connector-union.test.ts` (Task 1).
- `packages/chat-orchestrator/src/__tests__/restart-with-services.test.ts` (Tasks 2–3).
- `.changeset/service-set-survives-connector-hiccup.md` (Task 2).

---

### Task 1: `resolveEffectiveConnectors` says when its empty list means the read failed `[tier: mechanical]`

**Files:**
- Modify: `packages/chat-orchestrator/src/connector-union.ts:180-223`
- Test: `packages/chat-orchestrator/src/__tests__/connector-union.test.ts`, in the `resolveEffectiveConnectors` describe, after the stripped-preset test (`:233-235`)

**Interfaces:**
- Produces: `resolveEffectiveConnectors(bus: HookBus, ctx: AgentContext, attachmentIds: readonly string[] = [], exclusions: readonly string[] = [], onReadFailed?: () => void): Promise<ResolvedConnectorForOrch[]>`. It calls `onReadFailed` exactly once, as the first statement of its catch, when `connectors:list-effective` throws. It never calls it when the hook is absent or the read succeeds. Return values are unchanged.

- [ ] **Step 1: Write the failing test**

```ts
it('TASK-1234: onReadFailed is told only when the read throws, so its [] means "unknown"', async () => {
  let told = 0;
  const onReadFailed = (): void => { told += 1; };
  await resolveEffectiveConnectors(
    busWith({ 'connectors:list-effective': async () => ({ connectors: [effective('x')] }) }), ctx(), [], [], onReadFailed,
  );
  // No hook: there are no connectors. "None", not a failure.
  await resolveEffectiveConnectors(busWith({}), ctx(), [], [], onReadFailed);
  expect(told).toBe(0);
  const failing = busWith({ 'connectors:list-effective': async () => { throw new Error('boom'); } });
  expect(await resolveEffectiveConnectors(failing, ctx(), ['att'], [], onReadFailed)).toEqual([]);
  expect(told).toBe(1);
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `pnpm --filter @ax/chat-orchestrator exec vitest run src/__tests__/connector-union.test.ts -t "onReadFailed"`
Expected: FAIL, `expected 0 to be 1`.

- [ ] **Step 3: Implement.** Add the parameter and the call. Extend the doc comment's "hasService-gated and NON-FATAL" paragraph (rule 5): an absent hook means there are no connectors, a throw means they are unknown, and `onReadFailed` says which. The spawn's service-set drop must not read "unknown" as "the set is gone" (TASK-1234). The other caller, `foldedConnectorsChanged`, is not changed.

- [ ] **Step 4: Run the file**

Run: `pnpm --filter @ax/chat-orchestrator exec vitest run src/__tests__/connector-union.test.ts`
Expected: PASS, including the existing NON-FATAL and stripped-preset tests, unedited.

- [ ] **Step 5: Type-check and commit**

Run: `pnpm --filter @ax/chat-orchestrator build`. Expected: exit 0.
Commit: `[TASK-1234] resolveEffectiveConnectors says when its empty list means the read failed`

---

### Task 2: A failed connector read keeps the conversation's set `[tier: integration]`

**Files:**
- Modify: `packages/chat-orchestrator/src/orchestrator.ts:5398-5415` (the spawn's `resolveEffectiveConnectors` call) and `:5534-5558` (comment and drop block)
- Test: `packages/chat-orchestrator/src/__tests__/restart-with-services.test.ts`
- Create: `.changeset/service-set-survives-connector-hiccup.md`

**Interfaces:**
- Consumes: Task 1's `onReadFailed` parameter.
- Produces: the drop reason `'connectors-read-failed'`, which is logged and never written to the conversation. The test option `listEffectiveThrowsOn?: number` makes the Nth `connectors:list-effective` call throw, counting every call since setup.

- [ ] **Step 1: Add the test option.** Add `listEffectiveThrowsOn?: number` (with a one-line doc comment) after `terminateFailsFor` in setup's opts type. Then, right after the `services` record closes (before `const busRef`), wrap the stub without editing it, so the edit stays clear of #1273's queue-work hunk:

```ts
  // TASK-1234 — a connector-store hiccup: the Nth connectors:list-effective call throws.
  if (opts.listEffectiveThrowsOn !== undefined) {
    const listEffective = services['connectors:list-effective']!;
    let calls = 0;
    services['connectors:list-effective'] = async (c, i) => {
      calls += 1;
      if (calls === opts.listEffectiveThrowsOn) throw new Error('connector store unavailable');
      return listEffective(c, i);
    };
  }
```

- [ ] **Step 2: Write the two failing tests** in a new describe, `'TASK-1234: a hiccup keeps the set; a failure that would repeat clears it'`, placed after the C2 describe's closing `});` and before the `// ---- Final review C3` comment.

Test A, `a failed connector read opens this sandbox without the set and keeps it; the next sandbox starts it`. Call 1 is the spawn's read; turn 2's routing retires for the set mismatch before it would read.

```ts
const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } }, listEffectiveThrowsOn: 1 });
const p1 = t.invoke('s-1', 'conv-1', 'req-1');
await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-1'), 'req-1 queued');
expect(t.opens).toHaveLength(1);
expect(t.opens[0]!.services).toBeUndefined();
expect(t.setServiceSetCalls).toEqual([]);
expect(t.row('conv-1').serviceSet).toBe('e2e');
expect(t.logs.some((l) => l.includes('service_set_dropped') && l.includes('connectors-read-failed'))).toBe(true);
await t.emitTurnEnd('s-1', 'conv-1', 'req-1', 'assistant');
expect(await p1).toEqual({ kind: 'complete', messages: [] });
expect(t.turnErrors).toEqual([]);

const p2 = t.invoke('placeholder', 'conv-1', 'req-2');
await waitFor(() => t.queued.some((q) => q.entry.reqId === 'req-2'), 'req-2 queued');
expect(t.terminated).toEqual(['s-1']);
expect(t.logs.some((l) => l.includes('service-set-changed'))).toBe(true);
expect(t.opens[1]!.services?.map((s) => s.name)).toEqual(['mongo']);
expect(t.row('conv-1').serviceSet).toBe('e2e');
await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-2', 'assistant');
expect(await p2).toEqual({ kind: 'complete', messages: [] });
```

Test B, `a restart whose new sandbox can't read the connectors continues without services and keeps the set`. Call 1 is turn 1's spawn; call 2 is the continuation's spawn.

```ts
const t = await setup({ listEffectiveThrowsOn: 2 });
const p1 = t.invoke('s-1', 'conv-1', 'req-1');
await waitFor(() => t.queued.length === 1, 'the first message');
expect((await t.tool(RESTART_WITH_SERVICES, 's-1', 'conv-1', { set: 'e2e' })).ok).toBe(true);
await t.endSegment('s-1', 'conv-1', 'req-1');
await waitFor(() => t.notes().length === 1, 'the host note');
expect(t.opens[1]!.services).toBeUndefined();
expect(t.notes()[0]!.entry.note).toContain('no longer available');
await t.emitTurnEnd(t.opens[1]!.sessionId, 'conv-1', 'req-1', 'assistant');
expect(await p1).toEqual({ kind: 'complete', messages: [] });
expect(t.setServiceSetCalls.map((c) => c.serviceSet)).toEqual(['e2e']);
expect(t.row('conv-1').serviceSet).toBe('e2e');
expect(t.turnErrors).toEqual([]);
```

- [ ] **Step 3: Run them and see them fail**

Run: `pnpm --filter @ax/chat-orchestrator exec vitest run src/__tests__/restart-with-services.test.ts -t "TASK-1234"`
Expected: both FAIL on the set write. Test A gets `[{ …, serviceSet: null }]` where `[]` was expected, and Test B gets `['e2e', null]`. If either fails anywhere else (a timeout, or a different `opens` count), stop: the call count or routing assumption is off. Fix the test, not the product.

- [ ] **Step 4: Implement in `orchestrator.ts`**
  - Just above the spawn's `resolveEffectiveConnectors` call (`:5410`), declare `const connectorRead = { failed: false };`. Use a holder object, not a `let` boolean, so the closure's write isn't narrowed away. Pass `() => { connectorRead.failed = true; }` as the fifth argument.
  - In the `serviceSetDropped` expression (`:5543-5550`), the `serviceSet === null` branch yields `'connectors-read-failed'` when `connectorRead.failed` is true, and `'set-unavailable'` otherwise. The `'at-cap'` branch is unchanged.
  - In the `if (serviceSetDropped !== null)` block, keep the warn, `serviceSet = null` and `serviceRestarts.releaseRequestSlot(ctx.reqId)` as they are. Skip the `setConversationServiceSet(…, null, serviceSetDropped)` write when the reason is `'connectors-read-failed'`.
  - Update the comment at `:5534-5540` (rule 5). After "…is cleared on the conversation and the sandbox opens without it (Review Focus 3)", add: not when the connectors couldn't be read (`connectors:list-effective` threw, TASK-1234). Then nobody knows the set is gone, so it stays on and this sandbox opens without it. At the next turn this sandbox is retired for the mismatch (it would be anyway: it folded no connectors), and the fresh spawn folds the set.

- [ ] **Step 5: Run the package's dev-services and orchestrator suites**

Run: `pnpm --filter @ax/chat-orchestrator exec vitest run src/__tests__/restart-with-services.test.ts src/__tests__/orchestrator.test.ts src/__tests__/services-canary.test.ts`
Expected: PASS. Both new tests pass. The guard `a vanished set is cleared at routing` (Review Focus 1) and both C2 tests stay green, unedited.

- [ ] **Step 6: Write the changeset** at `.changeset/service-set-survives-connector-hiccup.md`, with frontmatter `'@ax/chat-orchestrator': patch`, and this text:

> A conversation's dev services no longer switch themselves off when the list of the agent's connectors can't be read for a moment. The sandbox that starts during the hiccup still goes without them, as before. But the conversation remembers that it asked for them, so its next sandbox starts them again without the agent having to ask.

- [ ] **Step 7: Type-check and commit**

Run: `pnpm --filter @ax/chat-orchestrator build`. Expected: exit 0.
Commit: `[TASK-1234] A failed connector read keeps the conversation's dev services on`

- [ ] **Step 8: Prove the tests catch the bug (after the commit, so the restore is safe).** Delete the `!== 'connectors-read-failed'` condition, run Step 3's command, and confirm both tests fail on the set write. Then restore with `git checkout HEAD -- packages/chat-orchestrator/src/orchestrator.ts` and confirm `git status` is clean. Never use bare `git stash`.

---

### Task 3: The C2 catch says why every failure there clears the set `[tier: mechanical]`

**Files:**
- Modify: `packages/chat-orchestrator/src/orchestrator.ts:5592-5596` (comment only; no code change)
- Test: `packages/chat-orchestrator/src/__tests__/restart-with-services.test.ts` (the Task 2 describe)

**Interfaces:**
- Consumes: nothing new. Mentions Task 2's `'connectors-read-failed'` by name in the comment.

- [ ] **Step 1: Write the guard test.** It passes on main: it pins the behavior the card asked to change, and is a guard rather than evidence for a fix.

```ts
it('(guard) a services:validate call that throws still clears the set: it would throw again on every turn', async () => {
  const t = await setup({ rows: { 'conv-1': { serviceSet: 'e2e' } } });
  t.h.bus.registerService('services:validate', 'test-validator', async () => { throw new Error('validator bug'); });
  const o1 = await t.invoke('s-1', 'conv-1', 'req-1');
  expect(o1).toMatchObject({ kind: 'terminated', reason: 'connector-services-internal' });
  expect(t.opens).toHaveLength(0);
  expect(t.setServiceSetCalls).toEqual([{ conversationId: 'conv-1', userId: AGENT.ownerId, serviceSet: null }]);
  expect(t.turnErrors.map((e) => e.reason)).toEqual(['connector-services-internal']);
});
```

- [ ] **Step 2: Run it**

Run: `pnpm --filter @ax/chat-orchestrator exec vitest run src/__tests__/restart-with-services.test.ts -t "TASK-1234"`
Expected: all three PASS.

- [ ] **Step 3: Rewrite the C2 comment (rule 5).** The new comment must say:
  1. Every failure that reaches this catch comes back on the next spawn. A collision or an `invalid` verdict is configuration. An unexpected throw is the same pure fold over the same connectors. A thrown `services:validate` call is a bug in a pure, in-memory validator that answers `invalid` instead of throwing and settles before the bus arms its timeout.
  2. So the set goes off, like a failed open (R32). Otherwise every later turn fails the same way, with no sandbox to call `stop_services` from. The next turn opens without it, and the agent can ask again.
  3. The hiccup case, a failed connector read, never reaches this catch. It keeps the set (`'connectors-read-failed'`, above; TASK-1234).
  4. If a `services:validate` that does I/O is ever registered, a thrown call says nothing about the set, and this must stop clearing on it.

  Keep the existing `C2 —` lead so a search still finds it.

- [ ] **Step 4: Type-check and commit**

Run: `pnpm --filter @ax/chat-orchestrator build`. Expected: exit 0.
Commit: `[TASK-1234] Say why a fold failure still turns the set off`

---

## Before the PR

- `pnpm build`, `pnpm --filter @ax/chat-orchestrator test` and `pnpm lint`.
- The full gate, per CLAUDE.md: `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`. Docker-backed suites need an explicit `DOCKER_HOST`.
- The PR body should say:
  - the fix moved from the cited catch to the connector read, and why (the "What we found" section above);
  - no boundary review: no hook change;
  - `security-checklist` not required: reach is unchanged, a read-failed spawn folds what it folds today, and the kept label grants nothing until the next spawn re-resolves, re-checks sign-in, re-folds and re-validates.
- Follow-up candidates for the handoff (decisions shard, row 8; check the board first, since the planner's fetch timed out):
  - (a) A failed connector read at routing retires a warm sandbox as if its connectors changed (`foldedConnectorsChanged`), so a hiccup restarts a running stack empty. Needs `security-checklist`: it is TASK-833's fail-closed retire.
  - (b) A C2 clear tells the agent nothing at its next sandbox.
  - (c) `connector-services-invalid` and `-internal` have no turn-error label.
