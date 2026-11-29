# TASK-1242: a message sent during a services restart. Pin the 202, correct the walk record

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a test proving that `POST /api/chat/messages` answers 202 at once while the conversation's turn waits for a services restart's opening sandbox, and correct the TASK-1223 walk record that said otherwise. No product code changes.

**Architecture:** The card's premise is false: the host never held the POST (see Root cause). The route already does what the card's fix asks for. It answers 202 right after its bind and never awaits `agent:invoke`, and the wait for the opening sandbox (C1) is inside that turn. So the card's Done-when is met by two pieces. One new channel-web route test (Task 1) covers "202 within a second while the turn is parked at the opening". The existing orchestrator C1 tests cover "the message is answered in the new sandbox, behind the note". Task 2 corrects the walk record that made the card look true.

**Tech Stack:** TypeScript, vitest 5.0.3 (`// @vitest-environment node`), `@ax/core` `HookBus`, channel-web's `createChatRouteHandlers`.

**Spec:** Card TASK-1242 ("Done when: a test posts during an opening restart and gets 202 within a second, and the message is still answered in the new sandbox"). Also `docs/plans/2026-11-12-sandbox-service-reach-design.md` §3.2, and the decisions shard `.claude/memory/decisions/2026-11-29-TASK-1242.md`, which holds the evidence and every alternative considered.

## Root cause (read before Task 1)

**In code, nothing can hold the POST on a restart.** At 971c09359, and the same at the walk's commit 7a30a71be:

- `packages/channel-web/src/server/routes-chat.ts` binds at `:781` (`bindActiveReqIdAuthoritative`). At `:842-843` it dispatches with `void bus.call('agent:invoke', …)`, and at `:909` it sends `res.status(202).json(...)`. The http-server writes the body as soon as `json()` is called (`http-server/src/plugin.ts:725`, `:1077-1083`).
- The opening wait is in `packages/chat-orchestrator/src/orchestrator.ts:4379-4387` (`route_waits_for_opening_sandbox`, `await opening`). That is inside `runAgentInvokeTurn`'s routing, after `chat:start` (`:4151`) and the user-row save (`:4309`).
- The steps before the dispatch don't wait on any turn: CSRF, body read, `auth:require-user`, `agents:resolve`, `conversations:get`, `conversations:bind-session`. The bind is one autocommit UPDATE (`conversations/src/store.ts:825-872`).
- Slack acks 200 before it dispatches (`channel-slack/src/events.ts:290-298`) and invokes in the background (`turn.ts:913-916`).

**The kind database shows the walk's message reached the host late.** These are the host's own timestamps for conversation `cnv_VxpNlZsJoezsr7wyP1tgCQ` (2026-11-25, UTC), read on 2026-11-29:

| Time | Event | Source |
|---|---|---|
| 01:05:37.354 | `restart_with_services` answered | `conversations_v1_events` seq 4 |
| 01:05:37.378 | the restart's sandbox session was created | `session_postgres_v1_sessions` |
| 01:05:50.366 | its host-note was queued: the open is over, and C1 releases | `session_postgres_v1_inbox` cursor 0 |
| 01:06:50.551 | the continuation's last row: its turn ends, and its chat stream closes | seq 12 |
| 01:06:50.737 | the second message's `chat:start` admission | `usage_limits_v1_turns.admitted_at` |
| 01:06:50.901 | the second message was queued into the new sandbox, after the note | inbox cursor 1 |

The POST answered at about 01:06:50.7. 73 s earlier is 01:05:37.7, just as the restart tool answered. So the request spent those 73 s before the host saw it. It went out 186 ms after the restarting turn's stream closed, and 60 s after the sandbox opened. The most likely cause is the walk browser, not the host. On kind the app is plain HTTP/1.1 through a port-forward, and Chromium opens at most 6 connections per host. Each open workspace tab holds a memory-events stream, plus a chat stream while a reply runs. The walk recorded hitting that cap the same night (`.claude/memory/mistakes/2026-11-24-TASK-1223.md`). A side effect: **walk check 10 never exercised C1 live**, so a follow-up walk is filed (see After the tasks).

**Does the new test fail on unfixed main? No, by design.** It is a guard, not a repro: main is already correct. Task 1 proves the test has teeth with a mutation: it fails once `void bus.call` at `:842` becomes `await`. No current test fails under that mutation, because every `agent:invoke` stand-in a POST reaches resolves at once. That covers channel-web's `routes-chat`, `stream-e2e`, `acceptance-e2e` and `plugin` tests, and preset-k8s `acceptance.test.ts`.

## Global Constraints

- **No product code.** `git diff --stat origin/main` at the end lists exactly these files: the new test file, `REPORT.md`, two new memory shards, this plan, and the decisions shard.
- Don't touch `packages/chat-orchestrator/src/orchestrator.ts`, `packages/channel-web/src/server/routes-workspace.ts` or `packages/channel-slack/**`. TASK-1234, TASK-1256 and TASK-1258 are editing them.
- Walk records stay verbatim (`scripts/__tests__/docs-zsh-tied-variables.test.js:38-42`). In `REPORT.md`, add lines only; never change or delete an existing one.
- Memory goes in shards only. Never touch a root `.claude/memory/*.md` archive (R2), and never delete a memory line (R1). In zsh, never name a variable `path`.
- No changeset: no package behaviour changes.
- Put `pnpm --filter` before the script. Filter vitest by a positional file: `pnpm --filter @ax/channel-web test <file>`. `-- <file>` does not filter.
- channel-web's `tsc --build` includes its test files, so the new test must typecheck under `strict` and `noUncheckedIndexedAccess`.
- If you re-read the kind database, pass `--context kind-ax-next-dev` on every `kubectl`. The default context is GKE prod.

## Review Focus

1. **A turn parked at the opening for its whole length:** the 202 doesn't depend on any of the turn's progress. Task 1, test 1: the gate is never opened before the assertion.
2. **The bind keeps the opening sandbox's id on the row.** C1 finds the opening by `activeSessionId`. A placeholder there would make routing open a second sandbox beside the opening one. Task 1, test 1: the `binds` assertion.
3. **Two sends while a turn waits (a second tab, and the API):** each is answered at once, with no serialization between them. Task 1, test 2.
4. **The parked turn's later end:** no second answer, no second bind, no `chat:turn-error` for the sender. Task 1, test 1, after `release()`.
5. **"…and the message is still answered in the new sandbox":** owned by the existing C1 tests (`restart-with-services.test.ts:1863-2034`, 6 tests, all pass at 971c09359). Task 1, Step 4 runs them. No new orchestrator test.

## Files

- Create: `packages/channel-web/src/__tests__/server/routes-chat-restart-opening.test.ts` (Task 1)
- Modify, additions only: `deploy/kind/walks/2026-11-24-TASK-1223/REPORT.md` (Task 2)
- Create: `.claude/memory/mistakes/2026-11-29-TASK-1242.md` and `.claude/memory/patterns/2026-11-29-TASK-1242.md` (Task 2)
- Already written by the planner (commit as is): this plan, `.claude/memory/decisions/2026-11-29-TASK-1242.md`

---

### Task 1: Guard test: the POST answers 202 while the turn waits for an opening restart sandbox [tier: mechanical]

**Files:**
- Create: `packages/channel-web/src/__tests__/server/routes-chat-restart-opening.test.ts`
- Pattern to copy: `packages/channel-web/src/__tests__/server/routes-chat-routine-admission.test.ts` (an in-memory `HookBus` fixture with no Docker; `request()` and `response()` helpers)

**Interfaces:**
- Consumes: `createChatRouteHandlers({ bus, initCtx })` and the types `RouteRequest` and `RouteResponse` from `../../server/routes-chat`; `HookBus`, `makeAgentContext` and `type AgentContext` from `@ax/core`.
- Produces: nothing other tasks use. Task 2's correction names this file.

- [ ] **Step 1: Write the test file**

The fixture below was checked against the built route on 971c09359: the 202 came in 1.1 ms with the turn parked, the bind kept `restart-sandbox`, the order was `['bind', 'invoke']`, and there were no turn-errors.

```ts
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { HookBus, makeAgentContext, type AgentContext } from '@ax/core';
import {
  createChatRouteHandlers,
  type RouteRequest,
  type RouteResponse,
} from '../../server/routes-chat';

/*
  TASK-1242: a message sent while a services restart opens its new sandbox.

  The walk (TASK-1223, check 10) timed a 73 s POST here and filed it as "the
  POST blocks until the new sandbox opens". The host never held it. This
  route answers 202 right after its bind and never awaits `agent:invoke`, and
  the wait for the opening sandbox (C1) is inside that turn
  (`runAgentInvokeTurn`'s routing). The walk's request reached the host only
  after the restarting turn ended (the correction at the end of
  deploy/kind/walks/2026-11-24-TASK-1223/REPORT.md).

  These tests pin the route's half: the sender gets its 202 while the turn is
  still parked at the opening. The orchestrator's half, the message answered in
  the new sandbox behind the opening note, is pinned by
  chat-orchestrator `restart-with-services.test.ts`, "a message during the
  restart open (C1)".
*/

const initCtx = makeAgentContext({
  sessionId: 'init', agentId: '@ax/channel-web', userId: 'system',
});

/** The sandbox the restart is opening; the swap's rebind (R19) already put it on the row. */
const OPENING_SESSION = 'restart-sandbox';

function fixture() {
  const order: string[] = [];
  const binds: unknown[] = [];
  const invokes: Array<{ ctx: AgentContext; input: unknown }> = [];
  const routed: string[] = [];
  const turnErrors: unknown[] = [];
  let release!: () => void;
  const opening = new Promise<void>((resolve) => { release = resolve; });
  const bus = new HookBus();
  bus.registerService('auth:require-user', 'test-auth', async () => ({
    user: { id: 'owner', isAdmin: false },
  }));
  bus.registerService('agents:resolve', 'test-agents', async (_ctx, input) => ({
    agent: { id: (input as { agentId: string }).agentId },
  }));
  bus.registerService('conversations:get', 'test-conversations', async () => ({
    conversation: {
      conversationId: 'conversation', userId: 'owner', agentId: 'agent', origin: 'web', title: null,
      activeSessionId: OPENING_SESSION, activeReqId: 'req-restarting',
      createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z',
    },
    turns: [],
  }));
  bus.registerService('conversations:bind-session', 'test-conversations', async (_ctx, input) => {
    order.push('bind');
    binds.push(input);
  });
  // Stands in for the orchestrator, which parks the turn at the opening
  // sandbox before it routes (C1).
  bus.registerService('agent:invoke', 'test-orchestrator', async (ctx: AgentContext, input) => {
    order.push('invoke');
    invokes.push({ ctx, input });
    await opening;
    routed.push(ctx.reqId);
    return { kind: 'complete', messages: [] };
  });
  bus.subscribe('chat:turn-error', 'test-observer', async (_ctx, payload) => {
    turnErrors.push(payload);
    return undefined;
  });
  return {
    order, binds, invokes, routed, turnErrors,
    release: () => release(),
    handlers: createChatRouteHandlers({ bus, initCtx }),
  };
}

function request(text: string): RouteRequest {
  return {
    headers: {}, cookies: {}, query: {}, params: {}, signedCookie() { return null; },
    body: Buffer.from(JSON.stringify({
      conversationId: 'conversation', agentId: 'agent',
      contentBlocks: [{ type: 'text', text }],
    })),
  };
}

function response() {
  const value: { status?: number; json?: unknown } = {};
  const res: RouteResponse = {
    status(status) { value.status = status; return res; },
    json(json) { value.json = json; },
    text() {}, end() {},
  };
  return { value, res };
}

/** 'answered' if `handling` settles within `ms`, else 'held'. */
async function settlesWithin(ms: number, handling: Promise<void>): Promise<'answered' | 'held'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      handling.then(() => 'answered' as const),
      new Promise<'held'>((resolve) => { timer = setTimeout(() => resolve('held'), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describe('POST /api/chat/messages while a services restart opens its sandbox (TASK-1242)', () => {
  it('answers 202 within a second while the turn still waits for the opening sandbox', async () => {
    const t = fixture();
    const { res, value } = response();

    expect(await settlesWithin(1_000, t.handlers.postMessage(request('sent during the restart'), res))).toBe('answered');
    expect(value.status).toBe(202);
    expect(value.json).toEqual({ conversationId: 'conversation', reqId: expect.any(String) });
    const { reqId } = value.json as { reqId: string };

    // Bound first, keeping the opening sandbox on the row: C1 finds the opening by it.
    expect(t.binds).toEqual([{ conversationId: 'conversation', sessionId: OPENING_SESSION, reqId }]);
    // Dispatched, and still parked at the opening.
    await vi.waitFor(() => expect(t.invokes).toHaveLength(1));
    expect(t.order).toEqual(['bind', 'invoke']);
    expect(t.invokes[0]!.ctx).toMatchObject({ reqId, conversationId: 'conversation' });
    expect(t.invokes[0]!.input).toMatchObject({ message: { role: 'user', content: 'sent during the restart' } });
    expect(t.routed).toEqual([]);

    // The sandbox opens and the turn goes on. The sender was answered once, and nothing failed.
    t.release();
    await vi.waitFor(() => expect(t.routed).toEqual([reqId]));
    expect(t.binds).toHaveLength(1);
    expect(t.turnErrors).toEqual([]);
  });

  it('two sends while a turn waits (a second tab, the API) are each answered at once', async () => {
    const t = fixture();
    const first = response();
    const second = response();

    expect(await settlesWithin(1_000, t.handlers.postMessage(request('from one tab'), first.res))).toBe('answered');
    expect(await settlesWithin(1_000, t.handlers.postMessage(request('from another'), second.res))).toBe('answered');
    expect([first.value.status, second.value.status]).toEqual([202, 202]);
    const reqIds = [first.value.json, second.value.json].map((json) => (json as { reqId: string }).reqId);
    expect(new Set(reqIds).size).toBe(2);
    expect(t.binds).toEqual(reqIds.map((reqId) => ({ conversationId: 'conversation', sessionId: OPENING_SESSION, reqId })));
    await vi.waitFor(() => expect(t.invokes).toHaveLength(2));
    expect(t.routed).toEqual([]);

    t.release();
    await vi.waitFor(() => expect([...t.routed].sort()).toEqual([...reqIds].sort()));
    expect(t.turnErrors).toEqual([]);
  });
});
```

If `tsc` rejects a fixture value's type (Step 5), adjust it to the shape `routes-chat-routine-admission.test.ts` uses. Don't loosen an assertion to fix a type.

- [ ] **Step 2: Run it. Expect a PASS on main** (it's a guard, see Root cause)

Run: `pnpm --filter @ax/channel-web test src/__tests__/server/routes-chat-restart-opening.test.ts`
Expected: `Test Files  1 passed (1)`, `Tests  2 passed (2)`.

- [ ] **Step 3: Mutation check: prove the test has teeth, then revert**

Edit `packages/channel-web/src/server/routes-chat.ts:842` from `      void bus` to `      await bus`, and leave the `.catch(...)` chain as is. Run the Step 2 command.
Expected: `Tests  2 failed (2)`, each one at `expected 'held' to be 'answered'`.
Revert with `git checkout -- packages/channel-web/src/server/routes-chat.ts`, then run `git diff --exit-code -- packages/channel-web/src/server/routes-chat.ts` (exit 0). Run Step 2 again (2 passed). Put the mutation and its result in the PR body.

- [ ] **Step 4: Run the orchestrator half of the Done-when**

Run: `pnpm --filter @ax/chat-orchestrator test src/__tests__/restart-with-services.test.ts -t "a message during the restart open"`
Expected: `Tests  6 passed | 82 skipped (88)` (the count at 971c09359; a sibling that adds tests may change the skipped number. All selected tests must pass).

- [ ] **Step 5: Typecheck and lint**

Run: `pnpm --filter @ax/channel-web exec tsc --build`. Expected: exit 0, no output.
Run: `pnpm lint`. Expected: exit 0. A new file under `__tests__/` is out of the UI rules' scope and adds no suppressions.

- [ ] **Step 6: Commit**

```bash
git add packages/channel-web/src/__tests__/server/routes-chat-restart-opening.test.ts
git commit -m "[TASK-1242] Pin that a message sent during a services restart gets its 202 at once"
```

---

### Task 2: Correct the walk record, and record the lesson [tier: mechanical]

**Files:**
- Modify, additions only: `deploy/kind/walks/2026-11-24-TASK-1223/REPORT.md`. Insert after line 8 (the blank line after the `- **Browser:**` bullet, before `## Results`), and append at the end of the file.
- Create: `.claude/memory/mistakes/2026-11-29-TASK-1242.md` and `.claude/memory/patterns/2026-11-29-TASK-1242.md`. Get the paths from `scripts/memory-write-target.sh --shard mistakes TASK-1242` and `… --shard patterns TASK-1242`. Capture each as `target=$(…)`, never `path=`.

**Interfaces:**
- Consumes: Task 1's test file name (`routes-chat-restart-opening.test.ts`), which the correction cites.
- Produces: nothing other tasks use.

This fixes stale lines `REPORT.md:22` (check 10 "Pass, with a finding … until the new sandbox was ready, 73 s later") and `REPORT.md:29` (the TASK-1242 finding). Both stay verbatim; the additions below correct them.

- [ ] **Step 1: Insert the banner before `## Results`, followed by one blank line**

```markdown
> **Correction, 2026-11-29 (TASK-1242):** check 10 didn't test what it says, and its finding was wrong. The second message reached the host only after the restarting turn had ended, a minute after the new sandbox opened. So it never waited for the opening sandbox, and the host never held its POST. The rows below are left as the walk wrote them. See "Correction" at the end.
```

- [ ] **Step 2: Append the correction section at the end of the file, after `## Cleanup`'s paragraph and a blank line**

```markdown
## Correction (2026-11-29, TASK-1242)

Check 10 and the TASK-1242 finding are withdrawn. The host's own records for
that conversation (`cnv_VxpNlZsJoezsr7wyP1tgCQ`) show the second message never
reached the host while the restart's sandbox was opening. They were read from
kind's database on 2026-11-29, and the times are UTC on 2026-11-25:

| Time | What happened | Where it's recorded |
|---|---|---|
| 01:05:37.354 | `restart_with_services` answered and the first segment ended | display row 4 |
| 01:05:37.378 | The restart's new sandbox session was created and the open began | `session_postgres_v1_sessions` |
| 01:05:50.366 | Its opening note was queued, so the open was over after about 13 s | `session_postgres_v1_inbox`, position 0 |
| 01:06:50.551 | The continuation's reply ended, and with it the turn's chat stream | display row 12 |
| 01:06:50.737 | The host started the second message's turn | `usage_limits_v1_turns.admitted_at` |
| 01:06:50.901 | The second message was queued into the new sandbox, after the note | `session_postgres_v1_inbox`, position 1 |

The POST handler starts the turn straight after its bind, then answers 202
(`routes-chat.ts`: the bind at line 781, `void bus.call('agent:invoke')` at 842,
the 202 at 909). The wait for an opening sandbox is inside that turn
(`orchestrator.ts:4379-4387`), so it can't hold the POST. Nothing the host does
between receiving a POST and starting its turn waits on another turn: the
CSRF check, the body read, the sign-in check, the agent and conversation reads,
and the bind. So the 202 went out at about 01:06:50.7. The 73 s the walk timed
were spent before the host saw the request: it was sent at about 01:05:37.7,
just as the restart tool answered, and went out when the restarting turn's
stream closed.

The likely cause is the browser, not the host. On kind the app is plain
HTTP/1.1 through a port-forward, and Chromium opens at most 6 connections per
host. Each open workspace tab holds the conversation's memory stream, plus a
chat stream while a reply runs. This cap is in the walk's mistakes notes
(`.claude/memory/mistakes/2026-11-24-TASK-1223.md`). A request sent from that
browser waited for a free connection.

So check 10 never exercised the opening wait live. Its unit tests are in
`packages/chat-orchestrator/src/__tests__/restart-with-services.test.ts`
("a message during the restart open (C1)"). The test
`packages/channel-web/src/__tests__/server/routes-chat-restart-opening.test.ts`
pins that the POST answers 202 while a turn waits. A re-walk that sends the
second message from outside the busy browser is filed as a follow-up.
```

- [ ] **Step 3: Verify no existing line changed**

Run: `git diff --numstat origin/main -- deploy/kind/walks/2026-11-24-TASK-1223/REPORT.md`
Expected: one line whose second column, the deleted-line count, is `0`, e.g. `40	0	deploy/kind/walks/2026-11-24-TASK-1223/REPORT.md`.

- [ ] **Step 4: Write the two memory shards**

`mistakes/2026-11-29-TASK-1242.md`:

```markdown
# TASK-1242 mistakes

- `2026-11-29` — **A walk timed a request from a busy browser and filed the browser's queue as a host bug.** TASK-1223 check 10 measured a 73 s POST during a services restart and filed TASK-1242 ("the POST blocks until the new sandbox opens"). The host's own timestamps say the request reached it only after the restarting turn ended, 60 s after the sandbox opened. On kind (plain HTTP/1.1 through a port-forward), Chromium's 6-connections-per-host cap most likely held it until that turn's chat stream closed. The route never awaits `agent:invoke`, and the opening wait is inside the turn, so check 10 never tested C1 live either. Before filing a latency finding, compare against the host's timestamps (patterns shard, TASK-1242). Time probes with curl, or from a browser context with no other tabs.
```

`patterns/2026-11-29-TASK-1242.md`:

```markdown
# TASK-1242 patterns

| Date | Pattern | Context |
|---|---|---|
| 2026-11-29 | **Telling host latency from client latency after the fact: read the host's own timestamps.** `usage_limits_v1_turns.admitted_at` is a turn's `chat:start`, by `request_id`. `session_postgres_v1_inbox.created_at` marks each queued entry; the payload carries `reqId`. `session_postgres_v1_sessions.created_at` marks the start of a sandbox's open. `conversations_v1_events.created_at` is `NOW()`, the append transaction's start. Read kind's database read-only: `kubectl --context kind-ax-next-dev -n ax-next exec -i ax-next-postgresql-0 -- sh -c 'PGPASSWORD="$(cat "$POSTGRES_PASSWORD_FILE")" psql -U "$POSTGRES_USER" -d "$POSTGRES_DATABASE" -At'`, with the SQL on stdin. Always pass `--context`: the default context is GKE prod. | TASK-1242: showed the walk's 73 s POST never reached the host while the restart's sandbox was opening. |
```

- [ ] **Step 5: Run the memory guard, then commit**

Run: `scripts/memory-append-check.sh` (its base defaults to `origin/main`). Expected: pass. Only new shard files were added, and no root archive was touched.

```bash
git add deploy/kind/walks/2026-11-24-TASK-1223/REPORT.md .claude/memory/mistakes/2026-11-29-TASK-1242.md .claude/memory/patterns/2026-11-29-TASK-1242.md docs/plans/2026-11-29-task-1242-restart-post-202-plan.md .claude/memory/decisions/2026-11-29-TASK-1242.md
git commit -m "[TASK-1242] Withdraw the walk's finding: the POST was never held by the host"
```

---

## After the tasks (builder, not plan tasks)

- **Full gate:** `pnpm build`, `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`, `pnpm lint`. Before calling any failure "pre-existing", run it alone at `origin/main`.
- **PR body:** say plainly that no product code changed, because the host already answers 202 before the turn routes. Include the Root cause table. Say the new test is green on main by design and fails under the Step 3 mutation. Point to the C1 tests for the new-sandbox half. Boundary review: none (no hook change). Security note: not required (a test plus docs only).
- **Follow-up walk card** (file it yourself, or hand it to the orchestrator in your handoff). Title: `[TASK-n] (walk) Re-walk TASK-1223 check 10: a message that reaches the host while a restart's sandbox opens`. Depends on: `none`. Body: send the second message from outside the busy browser, with curl (the session cookie and an allowed `Origin`) or a browser context with no other tabs, right after `restart_with_services` answers. It passes when:
  - the POST answers 202 in under a second;
  - the host logs `route_waits_for_opening_sandbox` for that reqId;
  - the message's inbox entry sits after the host-note in the new sandbox, and it gets answered there.

  Say why in the body: check 10's message arrived after the continuation ended (this PR's correction).
- **Not filed, on purpose:** workspace tabs against the HTTP/1.1 connection cap. Prod is HTTPS behind the GCE Application LB, which speaks HTTP/2 to browsers. See the decisions shard.
