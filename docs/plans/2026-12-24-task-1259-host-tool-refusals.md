# Refused host tools read as refused (TASK-1259) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a host tool turns a request down with `{ ok: false, message }`, both runners report a failed tool result. The web step then reads "— didn't finish" (live and on reload), and the model sees the refusal flagged as an error. A closed panel of exactly one failed step keeps that suffix in its title.

**Architecture:** One pure predicate, `isToolRefusal(output)`, defines the convention. It lives in `@ax/ipc-protocol`, beside `tool.execute-host`'s schemas. Each runner applies it at the one spot that holds the raw host-tool output:
- claude-sdk returns its MCP result with `isError: true`.
- aisdk throws, which is ai@7's only model-visible error channel.

Everything downstream already exists and reads only the boolean: live `isError`, durable `is_error`, and the web's `failed` status. channel-web's `stepsTitle` gains one rule, for a lone failed step.

**Tech Stack:** TypeScript, zod, vitest, `@anthropic-ai/claude-agent-sdk` 0.2.119 (CLI 2.1.119), `ai` 7.0.70 with `@ai-sdk/provider` 4.0.7 (the only copy installed), React 19 and Testing Library (channel-web).

**Spec:** card [TASK-1259] with Vinay's answer of 2026-12-24, quoted below. Also the appendix of `docs/plans/2026-11-28-task-1243-dev-services-polish.md`, which is dated history: its line numbers are from f298b6c82 and have moved. Decisions: `.claude/memory/decisions/2026-12-24-TASK-1259.md`.

> **Answer (Vinay, 2026-12-24):** Yes, but only for a panel of one step. When the closed panel holds a single step and that step failed, its title keeps the row's full text, status included: "Restarting with dev services — didn't finish". A panel of two or more steps keeps the 2026-11-08 rule: a failed step shows only on its own row inside, never in the title.

## Global Constraints

- No new hook, IPC action, wire field, schema change or dependency. `ToolExecuteHostResponseSchema` stays `{ output: z.unknown() }`. The host (ipc-core) changes only in a comment.
- The refusal test reads only the types of `ok` and `message`. Nothing anywhere keys off a message's words.
- Producers (`@ax/agents`, `@ax/memory`, `@ax/chat-orchestrator`, `@ax/tool-connector-propose`) change only in comments, and none of them starts importing `@ax/ipc-protocol`.
- aisdk: a refusal is a throw. It never calls `onToolFailure` and never returns `{ output, failed: true }`, so policy-wrap's two failure channels stay disjoint (`policy-wrap.ts:231-238`, invariant 4).
- channel-web: words only. No change to `StatusMark`, `className`, parts or composite markup (invariant 6).
- Exact copy: the row and the lone-failed title are `<phrase> — didn't finish` (spaced em dash, straight apostrophe, from `STATUS_SUFFIX`). For the card's case that is `Restarting with dev services — didn't finish`.
- `pnpm --filter <pkg> <script>`: the filter goes **before** the script.
- After Task 1, run `pnpm --filter @ax/ipc-protocol build` before any runner test. The runners resolve `@ax/ipc-protocol` from `dist`.
- channel-web's `tsc` checks its test files, so run `pnpm --filter @ax/channel-web typecheck` after Task 5.
- Comments and the changeset follow the CLAUDE.md voice: plain words, short sentences, "we".

## Review Focus

1. **A success that carries `ok: true` and a `message`** (restart's own success) never reads as failed. Pinned by Task 1 ("is false for a success…"), Task 2 ("leaves a success…") and Task 3 (the unit and parity control rows).
2. **Look-alikes that are not refusals stay done.** That means `ok` of `'false'`, `0`, `null` or missing; a `message` that isn't a string; and a string output that spells a refusal (`memory_recall` returns text). Pinned by Task 1's three negative tests and Task 2 ("never reads a string…").
3. **A refusal with extra keys reads as failed.** memory_note, update_identity, complete_bootstrap and connector_propose all add `error`, and update_identity can also add `current`. Pinned by Task 1 ("allows the extra keys…") and by Task 3's unit test, whose refusal carries `error`.
4. **Holds and other lone steps keep their titles.** A lone held step still reads "…, 1 waiting for you", and a lone done, settled or running step keeps today's title. A hold never shows as a failure. Pinned by Task 5: the existing lib tests stay unchanged, and the new line sits after the present-tense branch and tests `status === 'failed'` only.
5. **Two timing and count cases keep their titles.** While the reply is still streaming, a lone failed step's title stays in the present tense ("Restarting with dev services…"). A panel of two or more steps never gains the suffix, even when every step failed. Pinned by two new lib tests in Task 5.

---

## Premise check (read at 2cedb0265)

The card's premise holds. Here is the whole path, traced in code:

| Hop | claude-sdk | aisdk |
|---|---|---|
| A host tool returns `{ ok: false, … }` | ipc-core `tool-execute-host.ts` passes `{ output }` through with HTTP 200 | same |
| Runner today | `host-mcp-server.ts:155-156` returns `renderOutput(output)` with no flag. `isError` is set only in the catch. | `tools/host-tools.ts:83-84` returns the string. Only a throw counts as an error. |
| Runner after | Returns `{ ...renderOutput(output), isError: true }`. Measured in the pinned CLI binary: it throws `McpToolCallError` with the joined text. The dispatcher writes `tool_result` with `is_error: true` and that same text, runs `PostToolUseFailure` (not `PostToolUse`), and the loop continues. `main.ts:931` forwards the flag (holds excepted). | `throw new Error(text)`. policy-wrap fires `postToolUse(… "Error: <text>")` and rethrows (`policy-wrap.ts:212-229`). ai@7 then raises `tool-error`, and the model gets `{ type: 'error-text', value: 'Error: <text>' }`. The live chunk carries `isError: true` (`main.ts:581-590`), and the durable block carries `is_error: true` (`turn-blocks.ts:156-161`). |
| Web, live | SSE `tool-result` `isError` (`server/sse.ts:810-820`) → `onToolResult` (`lib/workspace-api.ts:2530`) → `applyToolResult` → `failed` | same |
| Web, reload | `toolOutcomes` reads `is_error === true` (`server/routes-workspace.ts:3932-3947`) → `failed` | same |
| Row words | `shapeSteps` writes `"<phrase> — didn't finish"` (`lib/workspace-steps.ts:721`) | same |

Pointers corrected from the brief and the TASK-1243 appendix:

1. `stepsTitle` is at `packages/channel-web/src/lib/workspace-steps.ts:597-615`, and the closed title is drawn by `composites/ActivitySteps.tsx:259`. It is not in `AgentConversation.tsx`.
2. Not every refusal is the two-key `{ ok, message }`. memory_note, update_identity, complete_bootstrap and connector_propose add `error`, and update_identity's `old-not-found` adds `current`. So the predicate must allow extra keys.
3. "Shows the message": the step panel never draws tool output (TASK-352, invariant 5). The row shows "<phrase> — didn't finish". The message goes to the model, which relays it in its reply.
4. The two models read slightly different text. On aisdk it is `Error: <json>`, because `@ai-sdk/provider` 4.0.7's `getErrorMessage` returns `error.toString()`. On claude-sdk it is `<json>`. Both are flagged, with the same refusal text.
5. claude-sdk runs `PostToolUseFailure` for an error result, and the runner hooks only `PostToolUse` (`main.ts:633`). So a refusal sends no `event.tool-post-call`, just like every failed MCP tool today. `tool:post-call` has no production subscriber; audit-log subscribes only to `event.http-egress` (`audit-log/src/plugin.ts:44`).
6. Connector (MCP) tools never go through `tool.execute-host`. TASK-792 retired host MCP servers. claude-sdk now uses projected MCP servers, and aisdk uses `tools/connector-tools.ts` (TASK-826). Two aisdk test comments still say otherwise, and Task 3 fixes them.
7. The `ToolSearch` call before a deferred host tool doesn't make a two-step panel. `shapeSteps` drops `PLUMBING_TOOL_NAMES` on both paths (`workspace-steps.ts:704`; callers `routes-workspace.ts:4371` and `live-segments.ts:66`). So a refused restart is a one-step panel in production.

Nothing here is a human-only decision. Vinay answered the one open question on 2026-12-24.

## Design

### Approaches (runner side)

- **A. A predicate in ipc-protocol, applied in each runner to the raw output (chosen).** Two one-line changes, at the only places that see the raw value. One definition, and no change on the wire.
- **B. A new `isError` field on `ToolExecuteHostResponse`.** Rejected in TASK-1243. It needs a host change, a protocol change, a new wire field and a boundary review to get the same effect, and every producer would have to set it.
- **C. Have the web key off `{ ok: false }` in the output.** Rejected. The web never sees tool output (TASK-352), the model wouldn't learn anything, and the browser would be parsing untrusted text.

**The aisdk channel is a throw (chosen), not `{ output, failed: true }`** (TASK-430's `ToolFailure`). Only a throw reaches the aisdk model as an error. `failed: true` flags only the host's record, so the two runners would tell the model different things. There is precedent: `tools/connector-tools.ts:546-553` already throws when a connector reports `isError`, "for parity".

### The predicate (exact)

`isToolRefusal(output: unknown): boolean` is true only when all three hold:

- `output` is a non-null object whose prototype is `Object.prototype` or `null`. Arrays, class instances and boxed values are false.
- It has an **own** `ok` property that is exactly `false`.
- It has an **own** `message` property of type string. An empty string counts.

Other own keys are allowed. A string output is never parsed, and the predicate never reads the message's words.

Why this strictness is safe:
- All 20 host tools are first-party, and every `ok: false` object they return is built by host code.
- Third-party text appears only nested inside an output, never as the whole output.
- Connector tools never arrive here.
- A false positive marks a step failed and flags the same text to the model. It grants nothing, retries nothing (the IPC call returned 200, and only a 5xx is retried), and runs nothing again.

### The title rule (exact)

In `stepsTitle`, after the present-tense return (`if (current !== undefined) …`) and before `const base = …`, add:

```ts
if (steps.length === 1 && steps[0]!.status === 'failed') return steps[0]!.text;
```

| Panel | Title |
|---|---|
| one failed step, settled | `Restarting with dev services — didn't finish` |
| one failed step, reply still streaming (`live`) | `Restarting with dev services…` (unchanged) |
| one held step | `Sending the email, 1 waiting for you` (unchanged) |
| one done, settled or running step | unchanged |
| two or more steps, any of them failed (even all) | the 11-08 summary with no suffix. Two failed restarts read `Restarting with dev services`. |

The title gets words only, no mark. `StatusMark` on the title stays reserved for holds (`ActivitySteps.tsx:270`).

### Hook surface and boundary review

This is **not a hook-surface change.** No service-hook signature, subscriber payload or IPC action changes, and `tool.execute-host`'s request and response schemas stay as they are. What's new is a documented convention for one existing output value, plus a pure helper.

**Boundary review is not required.** The PR answers its four bullets briefly anyway; see Finish.

## Files

| File | Change | Task |
|---|---|---|
| `packages/ipc-protocol/src/actions.ts` | the contract doc on the `tool.execute-host` section, and `isToolRefusal` | 1 |
| `packages/ipc-protocol/src/__tests__/tool-refusal.test.ts` | new | 1 |
| `packages/agent-claude-sdk-runner/src/host-mcp-server.ts` | flag a refusal `isError` | 2 |
| `packages/agent-claude-sdk-runner/src/__tests__/host-mcp-server.test.ts` | 3 tests | 2 |
| `packages/agent-aisdk-runner/src/tools/host-tools.ts` | throw on a refusal | 3 |
| `packages/agent-aisdk-runner/src/__tests__/host-tools.test.ts` | 2 tests, plus the stale connector comment and name | 3 |
| `packages/agent-aisdk-runner/src/__tests__/parity.e2e.test.ts` | a host-output knob, 2 rows, the stale comment | 3 |
| `packages/agent-claude-sdk-runner/src/__tests__/scripted-model.ts` | optional `mcpServers`, and the header line | 4 |
| `packages/agent-claude-sdk-runner/src/__tests__/host-tool-refusal-real-sdk.e2e.test.ts` | new | 4 |
| `packages/channel-web/src/lib/workspace-steps.ts` | 1 line, plus the doc | 5 |
| `packages/channel-web/src/composites/ActivitySteps.tsx` | comments only | 5 |
| `packages/channel-web/src/lib/__tests__/workspace-steps.test.ts` | rewrite 1 test, add 2 | 5 |
| `packages/channel-web/src/components/workspace/__tests__/AgentConversationSteps.test.tsx` | fix 1 test, add 1 | 5 |
| `packages/channel-web/src/__tests__/workspace-steps-seam.test.tsx` | 1 describe | 5 |
| `packages/agents/src/identity/tools.ts`, `packages/memory/src/note-tool.ts`, `packages/chat-orchestrator/src/service-tools.ts`, `packages/tool-connector-propose/src/plugin.ts`, `packages/ipc-core/src/handlers/tool-execute-host.ts` | comments only | 6 |
| `.changeset/task-1259-host-tool-refusals.md` | new | 6 |
| `.claude/memory/patterns/2026-12-24-TASK-1259.md` | new shard | 6 |

Task order: 1, then 2, 3 and 5 in any order, then 4 (it needs 2), then 6.

---

### Task 1: `isToolRefusal` and the `tool.execute-host` contract [tier: sensitive]

Needs `security-checklist` (the IPC contract between host tools and runners).

**Files:**
- Modify: `packages/ipc-protocol/src/actions.ts:129-145`. Replace the section header at 130-134 and add the function after `ToolExecuteHostResponse` (line 145).
- Create: `packages/ipc-protocol/src/__tests__/tool-refusal.test.ts`

**Interfaces:**
- Produces: `export function isToolRefusal(output: unknown): boolean`, exported from `@ax/ipc-protocol`. `src/index.ts` already does `export * from './actions.js'`, so the index needs no change.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { isToolRefusal } from '../actions.js';

describe('isToolRefusal — the tool.execute-host refusal convention (TASK-1259)', () => {
  it('is true for a refusal: ok is false and message is a string', () => {
    expect(isToolRefusal({ ok: false, message: 'Two service sets are already running.' })).toBe(true);
  });
  it('allows the extra keys real refusals carry', () => {
    expect(isToolRefusal({ ok: false, error: 'refused', message: 'Nothing was saved.' })).toBe(true);
    expect(isToolRefusal({ ok: false, error: 'old-not-found', message: 'Nothing was saved.', current: 'I am Quill.' })).toBe(true);
  });
  it('accepts a null-prototype record and an empty message', () => {
    expect(isToolRefusal(Object.assign(Object.create(null), { ok: false, message: 'x' }))).toBe(true);
    expect(isToolRefusal({ ok: false, message: '' })).toBe(true);
  });
  it('is false for a success, including one that carries a message', () => {
    for (const v of [{ ok: true, message: 'Restarting.' }, { ok: true }, { hits: [] }, {}]) {
      expect(isToolRefusal(v)).toBe(false);
    }
  });
  it('is false unless ok is exactly false', () => {
    for (const ok of ['false', 0, null, undefined, '']) expect(isToolRefusal({ ok, message: 'x' })).toBe(false);
    expect(isToolRefusal({ message: 'x' })).toBe(false);
  });
  it('is false unless message is a string', () => {
    for (const v of [{ ok: false }, { ok: false, error: 'refused' }, { ok: false, message: 42 }, { ok: false, message: null }, { ok: false, message: ['x'] }]) {
      expect(isToolRefusal(v)).toBe(false);
    }
  });
  it('never parses a string, even one that spells a refusal', () => {
    expect(isToolRefusal('{"ok":false,"message":"x"}')).toBe(false);
  });
  it('is false for anything but a plain object, and for inherited keys', () => {
    class Refusal { ok = false; message = 'x'; }
    for (const v of [null, undefined, 0, false, [], [{ ok: false, message: 'x' }], new Refusal(), Object.create({ ok: false, message: 'x' })]) {
      expect(isToolRefusal(v)).toBe(false);
    }
  });
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `pnpm --filter @ax/ipc-protocol exec vitest run src/__tests__/tool-refusal.test.ts`
Expected: FAIL, because `isToolRefusal` is not exported.

- [ ] **Step 3: Implement it in `packages/ipc-protocol/src/actions.ts`**

The strictness is the security property, so here is the exact body:

```ts
export function isToolRefusal(output: unknown): boolean {
  if (typeof output !== 'object' || output === null) return false;
  const proto: unknown = Object.getPrototypeOf(output);
  if (proto !== Object.prototype && proto !== null) return false;
  const o = output as Record<string, unknown>;
  return Object.hasOwn(o, 'ok') && o['ok'] === false && Object.hasOwn(o, 'message') && typeof o['message'] === 'string';
}
```

Put a short JSDoc on the function: it is the one definition, and callers key off it, never off a message's words.

Replace the stale section header ("Schema only — no runtime wiring in 6.5a…") with the contract. It should say:
- The runner sends this action when the model calls a descriptor that declares `executesIn: 'host'`. ipc-core calls that tool's `tool:execute:<name>` hook and returns `{ output }` untouched.
- A thrown error reaches the runner redacted (apart from `SafeToolError`'s closed templates), and a 5xx is retried.
- So a host tool that turns a request down **returns** a refusal instead: a plain object whose own `ok` is `false` and whose own `message` is a string that says, on its own, what didn't happen. Other keys, such as an `error` code, ride along.
- Both runners flag a refusal as a failed tool result. claude-sdk does it with MCP `isError`; aisdk throws, which reaches the model as `error-text`. So the model and the person both see that the step didn't happen.
- Never return `ok: false` for an answer that worked.

- [ ] **Step 4: Run the test and confirm it passes, then build**

Run: `pnpm --filter @ax/ipc-protocol exec vitest run src/__tests__/tool-refusal.test.ts && pnpm --filter @ax/ipc-protocol test && pnpm --filter @ax/ipc-protocol build`
Expected: PASS, and the build exits 0. The runners resolve this package from `dist`.

- [ ] **Step 5: Commit**

```bash
git add packages/ipc-protocol/src/actions.ts packages/ipc-protocol/src/__tests__/tool-refusal.test.ts
git commit -m "feat(ipc-protocol): define a host tool refusal, isToolRefusal [TASK-1259]"
```

---

### Task 2: claude-sdk marks a refusal as an error result [tier: sensitive]

Needs `security-checklist`: this changes what the model is told and how an IPC output is read.

**Files:**
- Modify: `packages/agent-claude-sdk-runner/src/host-mcp-server.ts`. Add `isToolRefusal` to the `@ax/ipc-protocol` import at 34-38, and change the success return at 155-156.
- Test: `packages/agent-claude-sdk-runner/src/__tests__/host-mcp-server.test.ts`. Add the tests inside `describe('buildHostToolEntries')`, after "handler on IPC error returns isError=true with the error message" (line 142).

**Interfaces:**
- Consumes: `isToolRefusal(output: unknown): boolean` (Task 1).
- Produces: for a refusal, the handler returns `{ content: [{ type: 'text', text }], isError: true }`, where `text` is today's rendering. Every other output is unchanged.

- [ ] **Step 1: Write the failing tests** (copy the shape of the IPC-error test at 142-157: `mkClient`, `buildHostToolEntries(client, [HOST_TOOL_A], () => 'id-1')`, `(entries[0] as ToolEntry).handler({}, {})`)

- `'handler marks a host tool refusal as an error result, in its own words (TASK-1259)'`. The client returns `{ output: REFUSAL }`, where `REFUSAL = { ok: false, error: 'refused', message: 'Nothing was saved.' }`. Assert `expect(result).toEqual({ content: [{ type: 'text', text: JSON.stringify(REFUSAL) }], isError: true })`.
- `'handler leaves a success that says ok: true unflagged'`. The client returns `{ output: { ok: true, message: 'Restarting.' } }`. Assert `expect(result).toEqual({ content: [{ type: 'text', text: '{"ok":true,"message":"Restarting."}' }] })`.
- `'handler never reads a string output as a refusal'`. The client returns `{ output: '{"ok":false,"message":"x"}' }`. Assert `expect(result).toEqual({ content: [{ type: 'text', text: '{"ok":false,"message":"x"}' }] })`.

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `pnpm --filter @ax/agent-claude-sdk-runner exec vitest run src/__tests__/host-mcp-server.test.ts`
Expected: the refusal test FAILS (no `isError`), and the other two PASS.

- [ ] **Step 3: Implement**

```ts
const parsed = ToolExecuteHostResponseSchema.parse(raw);
const rendered = renderOutput(parsed.output);
return isToolRefusal(parsed.output) ? { ...rendered, isError: true } : rendered;
```

Add a two-line comment there: the CLI turns `isError` into a `tool_result` with `is_error: true` and the same text (TASK-1259), and the real-binary test in Task 4 pins that.

- [ ] **Step 4: Run the tests and confirm they pass, then typecheck**

Run: `pnpm --filter @ax/agent-claude-sdk-runner exec vitest run src/__tests__/host-mcp-server.test.ts && pnpm --filter @ax/agent-claude-sdk-runner build`
Expected: PASS, and tsc exits 0.

- [ ] **Step 5: Commit**

```bash
git add packages/agent-claude-sdk-runner/src/host-mcp-server.ts packages/agent-claude-sdk-runner/src/__tests__/host-mcp-server.test.ts
git commit -m "fix(agent-claude-sdk-runner): a refused host tool is an error result [TASK-1259]"
```

---

### Task 3: aisdk throws a refusal, so the model sees an error [tier: sensitive]

Needs `security-checklist`: this changes what the model is told and how an IPC output is read.

**Files:**
- Modify: `packages/agent-aisdk-runner/src/tools/host-tools.ts`. Add `isToolRefusal` to the import at 26-30, and change the `run` function at 77-85.
- Test: `packages/agent-aisdk-runner/src/__tests__/host-tools.test.ts`. Add the new tests next to "rejects actionable routine IPC refusals…" (line 332). Also fix the stale comment at 78-81: rename `CONNECTOR_TOOL` to `MCP_NAMED_HOST_TOOL`, and rename the test at 117 to `'registers a host tool whose name looks like an MCP tool like any other host tool'`. The new comment should say that connector tools no longer come this way (TASK-792 retired host MCP servers; this runner reaches connectors through `connector-tools.ts`, TASK-826), and that a name is not a routing signal here.
- Test: `packages/agent-aisdk-runner/src/__tests__/parity.e2e.test.ts`:
  - Add `let hostToolOutput: unknown;` beside the other fakes (≈50-65).
  - Reset it to `'host tool output'` in `beforeEach` (≈257-280).
  - Make the `case 'tool.execute-host':` at ≈332 return `{ output: hostToolOutput }`.
  - Add two rows after "dispatches a catalog host tool over tool.execute-host" (≈741).
  - Replace the stale comment at 742-743 with: every `executesIn: 'host'` catalog tool reaches this runner this way; connector tools don't, they come through `tools/connector-tools.ts`.

**Interfaces:**
- Consumes: `isToolRefusal` (Task 1).
- Produces: for a refusal, the wrapped `run` throws `new Error(renderOutput(output))`, a plain `Error`, so `name` is `'Error'`. Everything else returns the rendered string as today.

- [ ] **Step 1: Write the failing unit tests** in `host-tools.test.ts`, copying the routine-refusal test's shape at 332-343:

- `'throws a host tool refusal so the model sees an error, and tells the policy (TASK-1259)'`:
  ```ts
  const REFUSAL = { ok: false, error: 'refused', message: 'Nothing was saved.' };
  const { client } = mkClient(async () => ({ output: REFUSAL }));
  const policy = fakePolicy();
  const onToolFailure = vi.fn();
  const tools = buildHostTools({ policy, client, tools: [HOST_TOOL_A], holdLatch, onHold: () => {}, onToolFailure });
  await expect(unwrap(tools['memory.recall']?.execute)({}, OPTS)).rejects.toThrow(JSON.stringify(REFUSAL));
  expect(policy.postToolUse).toHaveBeenCalledWith('memory.recall', 'call-1', {}, `Error: ${JSON.stringify(REFUSAL)}`, false);
  // A thrown executor is marked by the SDK's own channel; the returned-failure channel stays unused.
  expect(onToolFailure).not.toHaveBeenCalled();
  ```
- `'returns a success that says ok: true, unflagged'`. The client returns `{ output: { ok: true, message: 'Restarting.' } }`. Assert that `execute` resolves to `'{"ok":true,"message":"Restarting."}'`, and that `onToolFailure` was not called.

- [ ] **Step 2: Write the failing parity rows** in `parity.e2e.test.ts`. Model them on the TASK-430 pair at ≈651-712. Both rows use the catalog `[{ name: 'restart_with_services', description: 'restart with services', inputSchema: { type: 'object', properties: { set: { type: 'string' } } }, executesIn: 'host' }]`, the script `modelReplaying([toolStep('restart_with_services', { set: 'pg' }), textStep('two are running already')])`, `inboxEntries = [userMessage('start the database')]`, and `await expect(main()).resolves.toBe(0)`.

- `'publishes a host tool refusal as a FAILED tool result, on the wire, in the turn, and to the model (TASK-1259)'`. Set `hostToolOutput = { ok: false, message: 'Two service sets are already running.' }` and `const text = \`Error: ${JSON.stringify(hostToolOutput)}\``. Assert:
  1. Live: `chunks().find((c) => c.kind === 'tool-result')` matches `{ toolCallId: 'c1', isError: true, output: text }`.
  2. Durable: `turnEnds().find((t) => t.role === 'tool')!.contentBlocks` equals `[expect.objectContaining({ type: 'tool_result', tool_use_id: 'c1', is_error: true, content: text })]`.
  3. Model: in `(sentPrompts[1] as Array<{ role: string; content: unknown }>).find((m) => m.role === 'tool')!.content`, the result equals `[expect.objectContaining({ type: 'tool-result', toolCallId: 'c1', output: { type: 'error-text', value: text } })]`.
- `'publishes a host tool success that says ok: true with no failure flag on any surface'`. Set `hostToolOutput = { ok: true, message: 'Restarting.' }`. Assert:
  1. The live chunk has no `isError` property.
  2. The durable block has no `is_error` property.
  3. The model's tool result `output` equals `{ type: 'text', value: '{"ok":true,"message":"Restarting."}' }`.

- [ ] **Step 3: Run the tests and confirm they fail**

Run: `pnpm --filter @ax/agent-aisdk-runner exec vitest run src/__tests__/host-tools.test.ts src/__tests__/parity.e2e.test.ts`
Expected: the two refusal tests FAIL (it resolves, with no flag). The two success tests and every existing row PASS.

- [ ] **Step 4: Implement** in the `run` passed to `wrapWithPolicy`:

```ts
const parsed = ToolExecuteHostResponseSchema.parse(raw);
const text = renderOutput(parsed.output);
if (isToolRefusal(parsed.output)) throw new Error(text);
return text;
```

Add a comment saying three things. A throw is ai@7's only model-visible error channel, so it gives parity with claude-sdk. The model reads `Error: <text>`, the same register as every failed tool on this runner. It is deliberately not `{ output, failed: true }`, which flags only the host's record.

- [ ] **Step 5: Run the tests and confirm they pass, then typecheck**

Run: `pnpm --filter @ax/agent-aisdk-runner test && pnpm --filter @ax/agent-aisdk-runner build`
Expected: PASS, and tsc exits 0.

- [ ] **Step 6: Commit**

```bash
git add packages/agent-aisdk-runner/src/tools/host-tools.ts packages/agent-aisdk-runner/src/__tests__/host-tools.test.ts packages/agent-aisdk-runner/src/__tests__/parity.e2e.test.ts
git commit -m "fix(agent-aisdk-runner): a refused host tool reaches the model as an error [TASK-1259]"
```

---

### Task 4: Prove it through the real claude CLI [tier: integration]

This is the evidence for Tasks 2 and 3's security note. The parity claim rests on CLI behaviour we read from the pinned binary, and a unit test can't see that hop.

**Files:**
- Modify: `packages/agent-claude-sdk-runner/src/__tests__/scripted-model.ts`:
  - At 149-158, add `mcpServers?: QueryOptions['mcpServers'];` to `SessionOptions`.
  - Beside `:222`, spread `...(opts.mcpServers !== undefined ? { mcpServers: opts.mcpServers } : {})` into `query`'s options.
  - At 19-20, the header line "Used only by the TASK-1217 real-binary e2e files (…)" must also name `host-tool-refusal-real-sdk.e2e.test.ts`.
- Create: `packages/agent-claude-sdk-runner/src/__tests__/host-tool-refusal-real-sdk.e2e.test.ts`

**Interfaces:**
- Consumes: `createHostMcpServer({ client, tools, idGen? })` from `../host-mcp-server.js` (Task 2's handler), and `MCP_HOST_SERVER_NAME` (`'ax-host-tools'`) from `../tool-names.js`.

Constraints the file must meet:
- Its name must match `/real-sdk.*\.e2e\.test\.ts$/`, and it must contain `env: { ...stripClaudeCodeEnv(), ...mainFloors() }`. `real-sdk-env.test.ts:94-104` scans every such file for both.
- Use `describe.skipIf(!HAVE_BINARY)` and a `90_000` test timeout, the same as `slash-text-real-sdk.e2e.test.ts`.
- **No `ToolSearch` step.** The CLI turns tool search off for a non-Anthropic base URL (`tool-allowlist-real-sdk.e2e.test.ts:180-182`), so the host tool is offered directly.
- Use a local descriptor and the test's own client. Don't use `restart_with_services`: a real successful restart ends the turn on the host.

- [ ] **Step 1: Add `mcpServers` to the harness**, then run `pnpm --filter @ax/agent-claude-sdk-runner build`. Expected: exit 0. No existing caller changes.

- [ ] **Step 2: Write the test**

The file contains:
- `beforeEach` and `afterEach` as in `slash-text-real-sdk.e2e.test.ts:45-53`: `makeSandboxDirs('ax-t1259-refusal-')`, `startScriptedServer()`, `server.close()`, `removeTree(tmp)`.
- `PROBE: ToolDescriptor = { name: 'probe_save', description: 'Save a note (test tool).', inputSchema: { type: 'object', properties: { mode: { type: 'string' } }, required: ['mode'] }, executesIn: 'host' }`. The declared `properties` matter: the SDK strips input keys the shape doesn't declare (see the `host-mcp-server.ts` header), and without `mode` the client would see `{}`.
- `REFUSAL = { ok: false, error: 'refused', message: 'Nothing was saved because the note is empty.' }` and `SUCCESS = { ok: true, message: 'Saved the note.' }`. Neither message contains a character JSON would escape, so `toContain` works whatever wrapper the CLI uses.
- A client shaped like `stubIpcClient()`. Its `call` records each `tool.execute-host` payload and answers `{ output: input.mode === 'refuse' ? REFUSAL : SUCCESS }`. Any other action throws, and so do the other methods.

Then the test itself, `'reaches the model as an error result in its own words, and a success stays unflagged'`:
1. Script: `server.setScript([{ tool: 'mcp__ax-host-tools__probe_save', input: { mode: 'refuse' } }, { tool: 'mcp__ax-host-tools__probe_save', input: { mode: 'ok' } }, { text: 'done' }])`.
2. Open the session: `openSession({ server, cfg, files, env: { ...stripClaudeCodeEnv(), ...mainFloors() }, mcpServers: { [MCP_HOST_SERVER_NAME]: createHostMcpServer({ client, tools: [PROBE] }) } })`. Then `await s.send('save a note')`, then `await s.close()`.
3. Assert both handlers ran, so the test isn't vacuous: the recorded inputs equal `[{ mode: 'refuse' }, { mode: 'ok' }]`.
4. Take `const results = toolResultsIn(server.agentCalls().at(-1)!.body)` and assert:
   - `expect(results).toHaveLength(2)`
   - `expect(results[0]!.isError).toBe(true)` and `expect(results[0]!.text).toContain(REFUSAL.message)`
   - `expect(results[1]!.isError).toBe(false)` and `expect(results[1]!.text).toContain(SUCCESS.message)`

The describe is `describe.skipIf(!HAVE_BINARY)('a host tool that turns a request down, on the real claude-sdk binary (TASK-1259)', …)`.

- [ ] **Step 3: Run it, and confirm it RAN rather than skipped**

Run: `pnpm --filter @ax/agent-claude-sdk-runner exec vitest run src/__tests__/host-tool-refusal-real-sdk.e2e.test.ts src/__tests__/real-sdk-env.test.ts`
Expected: PASS, with the e2e counted as **passed, not skipped**. If `HAVE_BINARY` is false locally, say so in the PR and confirm in the CI log that the case ran. A skipped test is not evidence.

- [ ] **Step 4: Mutation check.** Temporarily drop the `isError` spread from Task 2. Re-run and expect a FAIL on `results[0]!.isError`. Then restore the code and re-run to PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/agent-claude-sdk-runner/src/__tests__/scripted-model.ts packages/agent-claude-sdk-runner/src/__tests__/host-tool-refusal-real-sdk.e2e.test.ts
git commit -m "test(agent-claude-sdk-runner): the real CLI sends a host tool refusal as is_error [TASK-1259]"
```

---

### Task 5: A closed panel of one failed step says so [tier: integration]

**Files:**
- Modify: `packages/channel-web/src/lib/workspace-steps.ts`. Insert the new line after 609 (the present-tense return) and before 610 (`const base = …`). Rewrite the doc at 581-592:
  - The "A panel of one step is just that step" bullet gains: "and when that one step failed, its whole row, status included: 'Restarting with dev services — didn't finish' (Vinay, 2026-12-24, TASK-1259)".
  - The "A FAILED STEP IS NOT RAISED HERE" paragraph now starts "In a panel of two or more steps, a failed step is not raised here…". Keep its 2026-11-08 reasons, and add that the title gets words only, never a mark.
- Modify (comments only): `packages/channel-web/src/composites/ActivitySteps.tsx`.
  - At 24-26: only a hold puts a **mark** on the title. A failure stays off the title too, except in words when it is the panel's only step (`stepsTitle`).
  - At 263-264: a failed step's mark stays on its own row inside, and a panel of that one step says so in the title's words.
  - Leave the IntentRow doc ("a failure stays inside, as in the title"). It is still true of marks.
- Test: `packages/channel-web/src/lib/__tests__/workspace-steps.test.ts`. Rewrite 102-107 and add two tests beside it.
- Test: `packages/channel-web/src/components/workspace/__tests__/AgentConversationSteps.test.tsx`. Fix 544-557 and add one test after it.
- Test: `packages/channel-web/src/__tests__/workspace-steps-seam.test.tsx`. Add a describe at the end of the file.

**Interfaces:**
- Produces: `stepsTitle(steps, opts)` keeps its signature. Its new behaviour is the one row of the title table above.

- [ ] **Step 1: Write the failing lib tests** (using the `done()` helper and `texts()`)

- Replace `'says a failed step failed on its row, but does not raise it in the title'` with `'titles a one-step panel whose step failed by that row, status and all (TASK-1259)'`:
  ```ts
  const panel = shapeSteps([done({ status: 'failed', phrase: 'Restarting with dev services' })]);
  expect(texts(panel)).toEqual(["Restarting with dev services — didn't finish"]);
  expect(panel?.label).toBe("Restarting with dev services — didn't finish");
  // Any lone failed step, not only a host tool's.
  expect(shapeSteps([done({ status: 'failed', detail: 'pnpm test' })])?.label).toBe("Ran a command — didn't finish");
  ```
- `'keeps a failure out of the title of a panel of two or more steps, even when every step failed'`:
  ```ts
  expect(shapeSteps([done({ id: 'a', name: 'Read', detail: 'src/a.ts' }), done({ id: 'b', status: 'failed', detail: 'ls' })])?.label)
    .toBe('Read a file, ran a command');
  const allFailed = shapeSteps([
    done({ id: 'a', status: 'failed', phrase: 'Restarting with dev services' }),
    done({ id: 'b', status: 'failed', phrase: 'Restarting with dev services' }),
  ]);
  expect(allFailed?.label).toBe('Restarting with dev services');
  ```
- `'a live one-step panel whose step failed still reads in the present tense'`:
  ```ts
  const { steps } = shapeSteps([done({ status: 'failed', phrase: 'Restarting with dev services' })])!;
  expect(stepsTitle(steps, { live: true })).toBe('Restarting with dev services…');
  ```

Keep these existing tests as they are: lone held ("Sending the email, 1 waiting for you"), lone running ("Searching the web…"), lone done, lone settled, and "raises the hold, not the failure…".

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `pnpm --filter @ax/channel-web exec vitest run src/lib/__tests__/workspace-steps.test.ts`
Expected: only the first new test FAILS, because its label lacks the suffix. The other two PASS: they pin behaviour that must not change.

- [ ] **Step 3: Implement** the one line from Design, then update the two doc comments.

- [ ] **Step 4: Fix the component test and add one**

Changing the title breaks `'says in words, on screen, what a failed row did'` (544-557). `within(panel).getByText(...)` now finds two matches, the title and the row. Rewrite its assertions as:

```ts
const words = within(panel).getAllByText("Sending the email — didn't finish");
expect(words).toHaveLength(2); // the closed title of a one-step panel is that row (TASK-1259)
for (const w of words) expect(w.closest('[title]')).toBeNull();
expect(cutOrHidden(panel)).toEqual([]);
```

Add `"titles a closed panel of one failed step with that row's words, and puts no mark on the title"`:

```ts
const { container } = renderThread([steps({ steps: [{ text: "Restarting with dev services — didn't finish", status: 'failed' }] })]);
const title = panelOf(container).querySelector('button')!;
expect(title.textContent).toBe("Restarting with dev services — didn't finish");
expect(title.querySelector('[data-tone]')).toBeNull();
expect(title.querySelectorAll('svg')).toHaveLength(1); // the chevron only
```

- [ ] **Step 5: Add the seam case.** In `describe('a host tool the host turned down (TASK-1259)', …)`, use the same `beforeEach` mock resets as `describe('a turn that ran tools')`.

Fixture: `REFUSED = { id: 'tu1', name: 'mcp__ax-host-tools__restart_with_services', phrase: 'Restarting with dev services' }`, with no `input`, like `CALLS`.

Write `refusedTurns()`, built from `storedTurns()` the way `connectorTurns()` is (≈809-826):
- The assistant turn's blocks are `[toolUseBlock(REFUSED), { type: 'text', text: REPLY }]`.
- The tool turn's blocks are `[{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: JSON.stringify({ ok: false, message: 'Two service sets are already running.' }) }], is_error: true }]`.

Then `it("reads \"— didn't finish\" on its row and on the closed title, live and on reload", …)`:
- Reload: `readPanel(render(<AgentConversation {...conversationProps(await reloadThread(refusedTurns()))} />).container)`.
- Live: copy the first seam test's live half, with one call. `h.onToolUse?.({ toolCallId: 'tu1', toolName: REFUSED.name, activityPhrase: REFUSED.phrase })`, then `h.onToolResult?.({ toolCallId: 'tu1', isError: true })`, then `h.onText(REPLY)`, and leave the stream in flight.
- Assert:
  - `expect(onReload).toEqual({ label: "Restarting with dev services — didn't finish", steps: ["Restarting with dev services — didn't finish"] })`
  - `expect(onLive).toEqual(onReload)`
  - `expect(live.container.textContent).not.toContain('mcp__')`
  - `expect(live.container.textContent).not.toContain('Two service sets')`. The refusal's words go to the model, never into the panel.

- [ ] **Step 6: Run everything for channel-web**

Run: `pnpm --filter @ax/channel-web test && pnpm --filter @ax/channel-web typecheck`
Expected: PASS, and typecheck exits 0. If any other test pinned a lone failed step's title, update it to the new rule and list it in the PR. The search at 2cedb0265 found only the two above. No Storybook story renders a failed step (`stories/data/chat.ts` has none), so `stories:test` baselines don't move.

- [ ] **Step 7: Commit**

```bash
git add packages/channel-web/src/lib/workspace-steps.ts packages/channel-web/src/composites/ActivitySteps.tsx packages/channel-web/src/lib/__tests__/workspace-steps.test.ts packages/channel-web/src/components/workspace/__tests__/AgentConversationSteps.test.tsx packages/channel-web/src/__tests__/workspace-steps-seam.test.tsx
git commit -m "fix(channel-web): a closed panel of one failed step says it didn't finish [TASK-1259]"
```

---

### Task 6: The comments that said this couldn't happen, the changeset, the pattern row [tier: mechanical]

**Files:**
- Modify (comments only). Each rewrite says that a throw reaches the model redacted, so a failure is an `ok: false` result whose message stands on its own, and that both runners flag that shape as a failed tool result (`isToolRefusal` in `@ax/ipc-protocol`). Keep each comment's existing facts.
  - `packages/agents/src/identity/tools.ts:40-43`. False today: "a host tool cannot mark its own result as an error to the model".
  - `packages/memory/src/note-tool.ts:37-39`. False today: "A host tool can't flag its own result as an error to the model".
  - `packages/chat-orchestrator/src/service-tools.ts:18-21`. Accurate; append the runner fact and "never return `ok: false` for a call that worked".
  - `packages/tool-connector-propose/src/plugin.ts:70-73`. Accurate; append the runner fact.
  - `packages/ipc-core/src/handlers/tool-execute-host.ts:24-27`. "6.5a ships with NO host-side tools… lights up once host-only tools land (Week 10+)" becomes: host tools are registered (dev services, identity, memory and more). Output passes through untouched, and the refusal convention is documented beside the schemas in `@ax/ipc-protocol`.
- Create: `.changeset/task-1259-host-tool-refusals.md`
- Create: `.claude/memory/patterns/2026-12-24-TASK-1259.md`

Checked and left alone, all still accurate:
- `packages/chat-orchestrator/src/plugin.ts:519-521` ("Refusals are `ok: false` results, never throws")
- `packages/tool-connector-propose/src/__tests__/plugin.test.ts:252-254`
- the `ActivitySteps.tsx` IntentRow doc
- the comment in `AgentConversationSteps.test.tsx:374`
- `docs/plans/2026-11-28-task-1243-dev-services-polish.md` (dated history)
- the root `.claude/memory/*.md` archives, which are frozen

- [ ] **Step 1: Rewrite the five comments.** Verify that only comments changed:

Run: `git diff -U0 -- packages/agents packages/memory packages/chat-orchestrator packages/tool-connector-propose packages/ipc-core | grep -E '^[+-][^+-]' | grep -vE '^[+-]\s*(//|\*|/\*)'`
Expected: no output.

- [ ] **Step 2: Write the changeset**

```md
---
"@ax/ipc-protocol": minor
"@ax/agent-claude-sdk-runner": patch
"@ax/agent-aisdk-runner": patch
"@ax/channel-web": patch
---

When AX turns down something the agent asked for (starting dev services past the limit, saving a memory note, changing how the agent describes itself, asking for a connector), that step now reads "didn't finish" instead of looking like it worked. If it was the only step in a reply, the collapsed line says so too: "Restarting with dev services — didn't finish". The agent gets the refusal marked as a failed step, with the same explanation as before, so it can tell you what happened.
```

- [ ] **Step 3: Write the pattern shard**

Create the path the same way the decisions shard was created (CLAUDE.md, "Codex Memory Bootstrap"): `target=$(scripts/memory-write-target.sh --shard patterns TASK-1259); mkdir -p "$(dirname "$target")"`. Don't name the variable `path`.

The file holds `# TASK-1259 patterns` and one row:

- `` `2026-12-24` — **A host tool refuses by returning `{ ok: false, message }`, and both runners flag it.** `isToolRefusal` in `@ax/ipc-protocol` (`actions.ts`, beside `tool.execute-host`) is the one definition: a plain object whose own `ok` is `false` and whose own `message` is a string; other keys ride along. claude-sdk returns the MCP result with `isError: true`. The CLI then sends `is_error: true` with the same text via `PostToolUseFailure`, so there is no `event.tool-post-call`. aisdk throws, so its model reads `Error: <json>` as `error-text`. Never return `ok: false` for an answer that worked. A closed panel of one failed step is titled by that row. Supersedes the 2026-11-28 TASK-1243 row "A host tool can't mark its own result as failed." ``

- [ ] **Step 4: Commit**, including the decisions shard the planner wrote:

```bash
git add packages/agents/src/identity/tools.ts packages/memory/src/note-tool.ts packages/chat-orchestrator/src/service-tools.ts packages/tool-connector-propose/src/plugin.ts packages/ipc-core/src/handlers/tool-execute-host.ts .changeset/task-1259-host-tool-refusals.md .claude/memory/patterns/2026-12-24-TASK-1259.md .claude/memory/decisions/2026-12-24-TASK-1259.md docs/plans/2026-12-24-task-1259-host-tool-refusals.md
git commit -m "docs: host tools can flag a refusal now; changeset and memory [TASK-1259]"
```

---

## Finish

**Gate.** Run all of it; the recursive suite alone is one of three:

```bash
pnpm build
pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts
pnpm lint
```

If Docker-backed packages fail on container slots, re-run them serially and grep `Test Files .* failed` (the exit code can mislead). `scripts/memory-append-check.sh` must pass: shards only, no archive edits.

**Security note (`security-checklist`, for Tasks 1–3, with Task 4 as evidence).** Pre-answered from the planning trace, for the builder to confirm:

- **Sandbox escape: N/A, no new reach.**
  - No new path, process, network or env access, and no new action.
  - The runner reads a value it already receives, and the host is untouched.
  - A flagged result grants nothing. It neither retries (the call returned 200, and only a 5xx is retried) nor runs anything again.
- **Untrusted content and prompt injection.**
  - A false positive needs a *whole* host-tool output that is a plain object with own `ok: false` and a string `message`. All 20 host tools are first-party, and every such object is built by host code.
  - Third-party text is only ever nested: `web_extract.text`, search titles, routine payload strings, memories inside `memory_recall`'s string.
  - Strings are never parsed. Third-party connector tools never use `tool.execute-host` (TASK-792, TASK-826).
  - The worst case is a step that reads "didn't finish", while the model sees the same text, flagged.
  - The model reads the same refusal text as before. aisdk adds an `Error: ` prefix, the register every failed aisdk tool already has. No new text enters the prompt, and the web shows no tool output (TASK-352).
- **Audit.** claude-sdk records no `event.tool-post-call` for a refusal, because it goes through `PostToolUseFailure`, as every failed MCP tool already does. aisdk records one, with `Error: <text>`. `tool:post-call` has no production subscriber. This asymmetry is pre-existing; noted, not changed.
- **Supply chain.** No new dependency or version change. The claude-sdk half relies on the pinned CLI's MCP `isError` handling (2.1.119). Task 4 pins it against the real binary, so an SDK bump that changes it fails a test.

**Boundary note for the PR.** Not a hook-surface change, so boundary review isn't required. Answering its bullets anyway, because one output shape of `tool.execute-host` gains a meaning:
- **Alternate impl:** any host tool's owner, or a future remote tool host, returns the same shape.
- **Leaky names:** none (`ok`, `message`).
- **Subscriber risk:** none. Only the runners read it, and no subscriber sees the raw output.
- **Wire:** the existing `tool.execute-host` with its schemas unchanged; the convention is documented beside them.

**Follow-ups for the board** (observed, not built):
1. Decisions replay counts any non-throw as executed (`decisions/src/replay.ts:172-191`), so a replayed `{ ok: false }` gets an approval receipt. Only `connector_propose` can return one, and it is held by default.
2. `complete_bootstrap` answers `ok: false` for `already-done` and `not-bootstrapping`, which will now read "didn't finish". Whether those should be `ok: true` no-ops (as `stop_services`, `memory_note` and `update_identity` already are) is the producer's call.
3. `tool.execute-host` doesn't enforce the agent's tool scope. Unchanged here.

**Kind walk (optional, not a merge gate).** Rebuild the runner image first. The Docker build cache has hidden runner fixes before, so grep the image's compiled `host-mcp-server.js` for `isToolRefusal`.
