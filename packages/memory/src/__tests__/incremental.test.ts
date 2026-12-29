import Database from 'better-sqlite3';
import {
  PluginError,
  reject,
  type AgentContext,
  type LlmCallInput,
  type MemoryPreCapturePayload,
} from '@ax/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NO_CREDENTIAL_EVENT, OBSERVER_FAILED_EVENT, OBSERVER_RUN_EVENT } from '../failure.js';
import { cursorKey } from '../incremental.js';
import { buildTurnRangeBatchKey } from '../observer.js';
import {
  CAPTURE_REFUSED_EVENT,
  MEMORY_PRE_CAPTURE_SUBSCRIBER_TIMEOUT_MS,
  type MemoryPluginConfig,
} from '../plugin.js';
import {
  ALICE,
  answerSpeakerNames,
  DEFAULT_AGENT,
  eventsNamed,
  makeMemoryHarness,
  type MemoryHarness,
  type MemoryHarnessOptions,
} from './harness.js';

/**
 * TASK-625 — extraction DURING a conversation.
 *
 * Driven end to end through the bus: `chat:turn-end` and `chat:end` fired
 * the way the host fires them, over the REAL sqlite engine, with a fake
 * `conversations:get` (the canonical transcript) and a fake `storage:*` (the
 * cursor store) — the two services that turn the incremental path on.
 */

let harness: MemoryHarness | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await harness?.teardown();
  harness = undefined;
});

const CONV = 'conv-1';
const UNKNOWN_CONV = 'conv-the-store-never-saw';
const IDLE_MS = 1_000;

interface FakeTurn {
  turnId: string;
  turnIndex: number;
  role: 'user' | 'assistant' | 'tool';
  contentBlocks: unknown[];
  createdAt: string;
}

interface Env {
  h: MemoryHarness;
  transcripts: Map<string, FakeTurn[]>;
  storage: Map<string, Uint8Array>;
  /** Make the next `n` storage:set calls throw. */
  failCursorWrites: (n: number) => void;
  /** Make the next `n` conversations:get calls throw. */
  failTranscriptReads: (n: number) => void;
  ctx: (opts?: { conversationId?: string; source?: 'routine' | 'user' }) => AgentContext;
  say: (role: 'user' | 'assistant' | 'tool', text: string, conv?: string, blocks?: unknown[]) => void;
  /** A user message and its reply, then the assistant turn-end. */
  exchange: (user: string, assistant: string, reqId: string, ctx?: AgentContext) => Promise<void>;
  chatEnd: (ctx?: AgentContext) => Promise<void>;
  /** The dialogue each extraction call saw, in order. */
  dialogues: () => string[];
  rows: () => Array<{
    value: string;
    source_turn_id: string | null;
    conversation_id: string | null;
    batch_key: string | null;
  }>;
}

/**
 * A stub extractor with a simple, inspectable rule: one fact per dialogue
 * line, its object the line's text. Context lines produce facts too — which
 * is the point: the observer, not the model, has to drop them.
 */
function perLineExtractor(input: LlmCallInput): { text: string; stopReason: 'end_turn'; usage: { inputTokens: number; outputTokens: number } } {
  const prompt = String(input.messages[0]?.content ?? '');
  const dialogue = prompt.split('Dialogue transcript:\n')[1] ?? '';
  const facts = dialogue
    .split('\n')
    .map((line) => /^(user|assistant): (.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({
      network: 'experience',
      subject: m[1],
      predicate: 'said',
      object: m[2],
      validStart: '2026-09-01T00:00:00Z',
      invalidatesPrevious: false,
    }));
  return { text: JSON.stringify({ facts }), stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 } };
}

async function setup(
  config: MemoryPluginConfig = {},
  llm: MemoryHarnessOptions['llm'] = perLineExtractor,
  agent?: MemoryHarnessOptions['agent'],
  origin = 'web',
): Promise<Env> {
  const h = await makeMemoryHarness(
    { incremental: { idleMs: IDLE_MS, everyUserTurns: 4 }, ...config },
    { llm, ...(agent !== undefined ? { agent } : {}) },
  );
  harness = h;
  const transcripts = new Map<string, FakeTurn[]>();
  const storage = new Map<string, Uint8Array>();
  let cursorWriteFailures = 0;
  let transcriptReadFailures = 0;

  h.bus.registerService<{ conversationId: string; userId: string }, { conversation: unknown; turns: FakeTurn[] }>(
    'conversations:get',
    'fake-conversations',
    async (_ctx, input) => {
      if (transcriptReadFailures > 0) {
        transcriptReadFailures -= 1;
        throw new Error('transcript store unavailable');
      }
      if (input.conversationId === UNKNOWN_CONV) {
        throw new PluginError({
          code: 'not-found',
          plugin: 'fake-conversations',
          hookName: 'conversations:get',
          message: 'conversation not found',
        });
      }
      return { conversation: { title: null, origin }, turns: [...(transcripts.get(input.conversationId) ?? [])] };
    },
  );
  h.bus.registerService<{ key: string }, { value: Uint8Array | undefined }>(
    'storage:get',
    'fake-storage',
    async (_ctx, { key }) => ({ value: storage.get(key) }),
  );
  h.bus.registerService<{ key: string; value: Uint8Array }, void>(
    'storage:set',
    'fake-storage',
    async (_ctx, { key, value }) => {
      if (cursorWriteFailures > 0) {
        cursorWriteFailures -= 1;
        throw new Error('storage unavailable');
      }
      storage.set(key, value);
    },
  );

  const ctx: Env['ctx'] = (opts = {}) =>
    h.ctx({ conversationId: opts.conversationId ?? CONV, ...(opts.source !== undefined ? { source: opts.source } : {}) });

  const say: Env['say'] = (role, text, conv = CONV, blocks) => {
    const turns = transcripts.get(conv) ?? [];
    turns.push({
      turnId: `${turns.length}`,
      turnIndex: turns.length,
      role,
      contentBlocks: blocks ?? [{ type: 'text', text }],
      createdAt: '2026-09-27T00:00:00Z',
    });
    transcripts.set(conv, turns);
  };

  return {
    h,
    transcripts,
    storage,
    failCursorWrites: (n) => {
      cursorWriteFailures = n;
    },
    failTranscriptReads: (n) => {
      transcriptReadFailures = n;
    },
    ctx,
    say,
    exchange: async (user, assistant, reqId, c = ctx()) => {
      say('user', user, c.conversationId);
      say('assistant', assistant, c.conversationId);
      await h.bus.fire('chat:turn-end', c, { role: 'assistant', reqId, reason: 'user-message-wait' });
    },
    chatEnd: async (c = ctx()) => {
      await h.bus.fire('chat:end', c, { outcome: { kind: 'complete', messages: [] } });
      await h.settleObserver();
    },
    dialogues: () =>
      h.llmCalls.map((call) => String(call.messages[0]?.content ?? '').split('Dialogue transcript:\n')[1] ?? ''),
    rows: () => {
      const db = new Database(h.databasePath, { readonly: true });
      try {
        return db
          .prepare('SELECT value, source_turn_id, conversation_id, batch_key FROM memory_facts_v1 ORDER BY rowid')
          .all() as ReturnType<Env['rows']>;
      } finally {
        db.close();
      }
    },
  };
}

async function idle(env: Env): Promise<void> {
  await vi.advanceTimersByTimeAsync(IDLE_MS);
  await env.h.settleObserver();
}

describe('an idle pause after a completed turn triggers a pass', () => {
  it('extracts the new turns once the conversation goes quiet, not before', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();

    await env.exchange('I moved to Boston last week.', 'Welcome to Boston!', 'req-1');
    await env.h.settleObserver();
    // Nothing yet: the turn returned, and the pass waits for the pause.
    expect(env.h.llmCalls).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    expect(env.h.llmCalls).toHaveLength(0);
    await idle(env);

    expect(env.h.llmCalls).toHaveLength(1);
    expect(env.rows().map((r) => r.value)).toEqual([
      'I moved to Boston last week.',
      'Welcome to Boston!',
    ]);
  });

  it('a later pass covers ONLY the new turns; its context turns yield no statements', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();

    await env.exchange('I moved to Boston last week.', 'Welcome to Boston!', 'req-1');
    await idle(env);
    await env.exchange('My sister lives in Paris.', 'Paris is lovely in spring.', 'req-2');
    await idle(env);

    expect(env.h.llmCalls).toHaveLength(2);
    // The second pass SAW the two earlier turns as context, so references
    // resolve …
    expect(env.dialogues()[1]).toBe(
      [
        'user: I moved to Boston last week.',
        'assistant: Welcome to Boston!',
        'user: My sister lives in Paris.',
        'assistant: Paris is lovely in spring.',
      ].join('\n'),
    );
    // … and the stub extracted a fact from every line, context included, but
    // only the NEW turns' facts were stored: no Boston twice.
    expect(env.rows().map((r) => r.value)).toEqual([
      'I moved to Boston last week.',
      'Welcome to Boston!',
      'My sister lives in Paris.',
      'Paris is lovely in spring.',
    ]);
    const run = eventsNamed(env.h.logs, OBSERVER_RUN_EVENT).at(-1);
    expect(run?.bindings).toMatchObject({ outcome: 'recorded', trigger: 'idle', contextOnly: 2 });
  });

  it('shows at most two context turns', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('Alpha one.', 'Alpha two.', 'req-1');
    await env.exchange('Bravo one.', 'Bravo two.', 'req-2');
    await idle(env);
    await env.exchange('Charlie one.', 'Charlie two.', 'req-3');
    await idle(env);
    expect(env.dialogues()[1]).toBe(
      ['user: Bravo one.', 'assistant: Bravo two.', 'user: Charlie one.', 'assistant: Charlie two.'].join('\n'),
    );
  });

  it('each new turn resets the pause', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('First thing.', 'Noted first.', 'req-1');
    await vi.advanceTimersByTimeAsync(IDLE_MS - 10);
    await env.exchange('Second thing.', 'Noted second.', 'req-2');
    await vi.advanceTimersByTimeAsync(IDLE_MS - 10);
    expect(env.h.llmCalls).toHaveLength(0);
    await idle(env);
    // ONE pass over both exchanges, not one per turn.
    expect(env.h.llmCalls).toHaveLength(1);
    expect(env.rows()).toHaveLength(4);
  });
});

describe('every N completed user turns triggers a pass', () => {
  it('fires on the Nth user turn without waiting for the pause', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup({ incremental: { idleMs: 60 * 60_000, everyUserTurns: 2 } });

    await env.exchange('Turn one about kayaks.', 'Kayaks are fun.', 'req-1');
    await env.h.settleObserver();
    expect(env.h.llmCalls).toHaveLength(0);
    await env.exchange('Turn two about canoes.', 'Canoes too.', 'req-2');
    await env.h.settleObserver();

    expect(env.h.llmCalls).toHaveLength(1);
    expect(env.rows()).toHaveLength(4);
    const run = eventsNamed(env.h.logs, OBSERVER_RUN_EVENT).at(-1);
    expect(run?.bindings).toMatchObject({ trigger: 'turns' });
  });

  it('counts a user message once, however many assistant turns answer it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup({ incremental: { idleMs: 60 * 60_000, everyUserTurns: 2 } });

    await env.exchange('One long question about tides.', 'Part one on tides.', 'req-1');
    env.say('assistant', 'Part two on tides.');
    await env.h.bus.fire('chat:turn-end', env.ctx(), { role: 'assistant', reqId: 'req-1', reason: 'user-message-wait' });
    // Tool turns and heartbeats are not replies at all.
    await env.h.bus.fire('chat:turn-end', env.ctx(), { role: 'tool', reqId: 'req-1', reason: 'user-message-wait' });
    await env.h.bus.fire('chat:turn-end', env.ctx(), { reason: 'user-message-wait' });
    await env.h.settleObserver();

    expect(env.h.llmCalls).toHaveLength(0);
  });
});

describe('chat:end extracts only what remains', () => {
  it('covers the turns after the last pass, and nothing an earlier pass covered', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup({ incremental: { idleMs: 60 * 60_000, everyUserTurns: 2 } });

    await env.exchange('Turn one about kayaks.', 'Kayaks are fun.', 'req-1');
    await env.exchange('Turn two about canoes.', 'Canoes too.', 'req-2');
    await env.h.settleObserver();
    await env.exchange('Turn three about rafts.', 'Rafts float.', 'req-3');
    await env.chatEnd();

    expect(env.h.llmCalls).toHaveLength(2);
    expect(env.dialogues()[1]).toBe(
      [
        'user: Turn two about canoes.',
        'assistant: Canoes too.',
        'user: Turn three about rafts.',
        'assistant: Rafts float.',
      ].join('\n'),
    );
    expect(env.rows().map((r) => r.value)).toEqual([
      'Turn one about kayaks.',
      'Kayaks are fun.',
      'Turn two about canoes.',
      'Canoes too.',
      'Turn three about rafts.',
      'Rafts float.',
    ]);
    const run = eventsNamed(env.h.logs, OBSERVER_RUN_EVENT).at(-1);
    expect(run?.bindings).toMatchObject({ trigger: 'chat-end' });
  });

  it('after an idle pass covered everything, chat:end makes no call at all', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await idle(env);
    await env.chatEnd();
    expect(env.h.llmCalls).toHaveLength(1);
    const skipped = eventsNamed(env.h.logs, OBSERVER_RUN_EVENT).at(-1);
    expect(skipped?.bindings).toMatchObject({ outcome: 'skipped', reason: 'no-new-turns', trigger: 'chat-end' });
  });

  it('cancels the pending idle pass, so the conversation is extracted once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await env.chatEnd();
    await idle(env);
    expect(env.h.llmCalls).toHaveLength(1);
    expect(env.rows()).toHaveLength(2);
  });

  it('takes a trailing unanswered user turn at chat:end, but an idle pass leaves it for its reply', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    // The next message is already persisted when the pause fires, but has no
    // reply yet: it is not a completed turn.
    env.say('user', 'Also I adopted a beagle.');
    await idle(env);
    expect(env.dialogues()[0]).not.toContain('beagle');

    await env.chatEnd();
    expect(env.dialogues()[1]).toContain('user: Also I adopted a beagle.');
    expect(env.rows().map((r) => r.value)).toContain('Also I adopted a beagle.');
  });
});

describe('chat:end on a conversation with no canonical transcript', () => {
  const MESSAGES = [
    { role: 'user', content: 'I moved to Boston.' },
    { role: 'assistant', content: 'Welcome to Boston!' },
  ];

  it('falls back to its own messages when the store has never heard of the conversation', async () => {
    const env = await setup();
    await env.h.bus.fire('chat:end', env.ctx({ conversationId: UNKNOWN_CONV }), {
      outcome: { kind: 'complete', messages: MESSAGES },
    });
    await env.h.settleObserver();
    expect(env.h.llmCalls).toHaveLength(1);
    expect(env.rows().map((r) => [r.value, r.source_turn_id, r.conversation_id])).toEqual([
      ['I moved to Boston.', null, UNKNOWN_CONV],
      ['Welcome to Boston!', null, UNKNOWN_CONV],
    ]);
    expect(eventsNamed(env.h.logs, OBSERVER_FAILED_EVENT)).toHaveLength(0);
  });

  it('falls back to its own messages when the transcript is empty', async () => {
    const env = await setup();
    await env.h.bus.fire('chat:end', env.ctx({ conversationId: 'conv-empty' }), {
      outcome: { kind: 'complete', messages: MESSAGES },
    });
    await env.h.settleObserver();
    expect(env.rows()).toHaveLength(2);
  });

  it('ignores its own messages when the transcript has the turns — they would be recorded twice', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await idle(env);
    await env.h.bus.fire('chat:end', env.ctx(), { outcome: { kind: 'complete', messages: MESSAGES } });
    await env.h.settleObserver();
    expect(env.h.llmCalls).toHaveLength(1);
    expect(env.rows()).toHaveLength(2);
  });
});

describe('overlapping and repeated passes never double-record', () => {
  it('two chat:end fires and a pending idle pass store every fact once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await Promise.all([
      env.h.bus.fire('chat:end', env.ctx(), { outcome: { kind: 'complete', messages: [] } }),
      env.h.bus.fire('chat:end', env.ctx(), { outcome: { kind: 'complete', messages: [] } }),
      vi.advanceTimersByTimeAsync(IDLE_MS),
    ]);
    await env.h.settleObserver();
    expect(env.rows()).toHaveLength(2);
  });

  it('a lost cursor write: the batch still reads as recorded, nothing is re-extracted, and storage catches up', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    env.failCursorWrites(1);
    await idle(env);
    // The batch landed, the cursor did not — and the log says BOTH: a
    // recorded batch, and a cursor failure on its own reason, not a generic
    // observer failure that would make a stored batch read as a lost one.
    expect(env.rows()).toHaveLength(2);
    expect(eventsNamed(env.h.logs, OBSERVER_FAILED_EVENT).map((e) => e.bindings)).toEqual([
      expect.objectContaining({ reason: 'cursor-write-failed', trigger: 'idle' }),
    ]);
    expect(eventsNamed(env.h.logs, OBSERVER_RUN_EVENT).at(-1)?.bindings).toMatchObject({
      outcome: 'recorded',
      recorded: 2,
      trigger: 'idle',
    });

    expect(env.storage.has(cursorKey(CONV))).toBe(false);

    await env.chatEnd();
    // The position was carried in-process: no second extraction, no second
    // copy — and the no-new-turns pass paid the durable write it owed.
    expect(env.h.llmCalls).toHaveLength(1);
    expect(env.rows()).toHaveLength(2);
    expect(JSON.parse(new TextDecoder().decode(env.storage.get(cursorKey(CONV))))).toEqual({ next: 2 });
  });

  it('a carried cursor keeps chat:end off the no-transcript fallback when the transcript read comes back empty', async () => {
    // The fallback is safe only while nothing was ever covered. A covered
    // range whose durable write was lost must still count as covered, or
    // chat:end would re-extract its own messages under the legacy key.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    env.failCursorWrites(1);
    await idle(env);
    env.transcripts.delete(CONV);
    await env.h.bus.fire('chat:end', env.ctx(), {
      outcome: {
        kind: 'complete',
        messages: [
          { role: 'user', content: 'I moved to Boston.' },
          { role: 'assistant', content: 'Welcome to Boston!' },
        ],
      },
    });
    await env.h.settleObserver();
    expect(env.h.llmCalls).toHaveLength(1);
    expect(env.rows()).toHaveLength(2);
  });

  it('a pass that re-runs over the SAME range is an engine no-op under the range key', async () => {
    // What a host restart after a lost cursor write looks like when nothing
    // was said since: the stored cursor is behind, and the pass repeats.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await idle(env);
    env.storage.delete(cursorKey(CONV));
    await env.chatEnd();
    expect(env.h.llmCalls).toHaveLength(2);
    expect(env.rows()).toHaveLength(2);
    expect(new Set(env.rows().map((r) => r.batch_key))).toEqual(
      new Set([
        buildTurnRangeBatchKey({ conversationId: CONV, ownerUserId: ALICE, firstTurnId: '0', lastTurnId: '1' }),
      ]),
    );
  });

  it('a lost cursor write followed by MORE turns does not re-record the covered ones', async () => {
    // The range key alone cannot save this case: the next pass would cover
    // [0..3], a different range and so a different key, and store turns 0-1
    // a second time. The in-process cursor carries the position across.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    env.failCursorWrites(1);
    await idle(env);
    await env.exchange('My sister lives in Paris.', 'Paris is lovely.', 'req-2');
    await idle(env);

    expect(env.rows().map((r) => r.value)).toEqual([
      'I moved to Boston.',
      'Welcome to Boston!',
      'My sister lives in Paris.',
      'Paris is lovely.',
    ]);
    // And the durable cursor caught up on the write that worked.
    expect(JSON.parse(new TextDecoder().decode(env.storage.get(cursorKey(CONV))))).toEqual({ next: 4 });
  });

  it('keeps the cursor in storage, so a restarted host resumes instead of starting over', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await idle(env);
    const cursor = env.storage.get(cursorKey(CONV));
    expect(JSON.parse(new TextDecoder().decode(cursor))).toEqual({ next: 2 });
  });

  it('refuses an unreadable cursor rather than re-extracting the whole conversation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    env.storage.set(cursorKey(CONV), new TextEncoder().encode('not json'));
    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await idle(env);
    expect(env.h.llmCalls).toHaveLength(0);
    expect(env.rows()).toHaveLength(0);
    expect(eventsNamed(env.h.logs, OBSERVER_FAILED_EVENT)).toHaveLength(1);
  });

  it('a failed transcript read reports, keeps the cursor, and the next pass takes the turns', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    env.failTranscriptReads(1);
    await idle(env);
    expect(eventsNamed(env.h.logs, OBSERVER_FAILED_EVENT)).toHaveLength(1);
    expect(env.storage.has(cursorKey(CONV))).toBe(false);

    await env.chatEnd();
    expect(env.rows()).toHaveLength(2);
  });
});

describe('every statement records the turn it came from', () => {
  it('points a user fact at the user turn and an assistant fact at the assistant turn', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    await env.exchange('I moved to Boston.', 'I recommend the Fenway walking tour.', 'req-1');
    await env.exchange('My sister lives in Paris.', 'Try the Louvre at opening time.', 'req-2');
    await idle(env);
    expect(env.rows().map((r) => [r.value, r.source_turn_id])).toEqual([
      ['I moved to Boston.', '0'],
      ['I recommend the Fenway walking tour.', '1'],
      ['My sister lives in Paris.', '2'],
      ['Try the Louvre at opening time.', '3'],
    ]);
  });

  it('keeps TASK-616: a routine turn is stored with no conversation, and still with its source turn', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    const routine = env.ctx({ conversationId: 'conv-routine', source: 'routine' });
    await env.exchange('Reflect on deploy procedures.', 'Run migrations, then restart workers.', 'req-1', routine);
    await env.chatEnd(routine);
    const rows = env.rows();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.conversation_id === null)).toBe(true);
    expect(rows.map((r) => r.source_turn_id)).toEqual(['0', '1']);
    // The batch identity still carries the real conversation.
    expect(rows[0]?.batch_key).toBe(
      buildTurnRangeBatchKey({ conversationId: 'conv-routine', ownerUserId: ALICE, firstTurnId: '0', lastTurnId: '1' }),
    );
  });
});

describe("a shared conversation's passes (TASK-1091)", () => {
  // The stub extracts one fact per line, about whoever said it: `user` for
  // the person's lines, `assistant` for the agent's. In a shared conversation
  // the speaker could be anyone in the room, so its lines are dropped.
  it('store no speaker facts, and stamp the rest shared, on the idle pass and at chat:end', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    const shared = env.h.ctx({ conversationId: CONV, source: 'external', audience: 'shared' });

    await env.exchange('I moved to Boston last week.', 'Welcome to Boston!', 'req-1', shared);
    await idle(env);
    expect(eventsNamed(env.h.logs, OBSERVER_RUN_EVENT).at(-1)?.bindings).toMatchObject({
      outcome: 'recorded',
      trigger: 'idle',
      recorded: 1,
      speakerFacts: 1,
    });
    await env.exchange('My sister lives in Paris.', 'Paris is lovely in spring.', 'req-2', shared);
    await env.chatEnd(shared);
    expect(eventsNamed(env.h.logs, OBSERVER_RUN_EVENT).at(-1)?.bindings).toMatchObject({
      outcome: 'recorded',
      trigger: 'chat-end',
      recorded: 1,
      speakerFacts: 1,
      contextOnly: 2,
    });

    const db = new Database(env.h.databasePath, { readonly: true });
    try {
      expect(
        db.prepare('SELECT about, value, audience, conversation_id FROM memory_facts_v1 ORDER BY rowid').all(),
      ).toEqual([
        { about: 'assistant', value: 'Welcome to Boston!', audience: 'shared', conversation_id: CONV },
        { about: 'assistant', value: 'Paris is lovely in spring.', audience: 'shared', conversation_id: CONV },
      ]);
    } finally {
      db.close();
    }
  });

  it('an incremental pass in a shared conversation drops the speaker name too (TASK-1146)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const facts = [
      { subject: 'vinay', predicate: 'stated_standup_time', object: 'Team standup moved to 10:15 on Tuesdays' },
      { subject: 'billing_service', predicate: 'owner', object: 'Dana' },
    ].map((f) => ({ network: 'world', validStart: '2026-09-01T00:00:00Z', invalidatesPrevious: false, ...f }));
    const env = await setup({}, () => ({
      text: JSON.stringify({ facts }),
      stopReason: 'end_turn',
      usage: { inputTokens: 1, outputTokens: 1 },
    }));
    const asked = answerSpeakerNames(env.h.bus, ['Vinay Pulim', 'UHTE83XE1']);
    // A member talking in a channel: memory may learn from it, and people
    // without access read the reply.
    const member = env.h.ctx({ conversationId: CONV, source: 'user', audience: 'shared' });

    await env.exchange(
      '[Slack · #team · Vinay Pulim (UHTE83XE1)]: Our team standup moved to 10:15 on Tuesdays. Dana owns the billing service.',
      'Noted: standup at 10:15 on Tuesdays, and Dana owns billing.',
      'req-1',
      member,
    );
    await idle(env);

    expect(env.rows().map((r) => r.value)).toEqual(['Dana']);
    expect(eventsNamed(env.h.logs, OBSERVER_RUN_EVENT).at(-1)?.bindings).toMatchObject({
      outcome: 'recorded',
      trigger: 'idle',
      recorded: 1,
      speakerFacts: 1,
    });
    expect(asked).toEqual([{ conversationId: CONV }]);
  });

  // The same pass on a team agent: the member's turn runs as them, so the
  // standup they stated is filed under their own key, not dropped, and
  // stamped with the turn like the rest (TASK-1209).
  it("an incremental pass in a team agent's channel conversation files the speaker under their own key (TASK-1204)", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const facts = [
      { subject: 'vinay', predicate: 'stated_standup_time', object: 'Team standup moved to 10:15 on Tuesdays' },
      { subject: 'billing_service', predicate: 'owner', object: 'Dana' },
    ].map((f) => ({ network: 'world', validStart: '2026-09-01T00:00:00Z', invalidatesPrevious: false, ...f }));
    const env = await setup(
      {},
      () => ({ text: JSON.stringify({ facts }), stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 } }),
      { visibility: 'team' },
    );
    const asked = answerSpeakerNames(env.h.bus, ['Vinay Pulim', 'UHTE83XE1']);
    const member = env.h.ctx({ conversationId: CONV, source: 'user', audience: 'shared' });

    await env.exchange(
      '[Slack · #team · Vinay Pulim (UHTE83XE1)]: Our team standup moved to 10:15 on Tuesdays. Dana owns the billing service.',
      'Noted: standup at 10:15 on Tuesdays, and Dana owns billing.',
      'req-1',
      member,
    );
    await idle(env);

    const db = new Database(env.h.databasePath, { readonly: true });
    try {
      expect(db.prepare('SELECT about, value, audience FROM memory_facts_v1 ORDER BY rowid').all()).toEqual([
        { about: `user:${ALICE}`, value: 'Team standup moved to 10:15 on Tuesdays', audience: 'shared' },
        { about: 'billing_service', value: 'Dana', audience: 'shared' },
      ]);
    } finally {
      db.close();
    }
    expect(eventsNamed(env.h.logs, OBSERVER_RUN_EVENT).at(-1)?.bindings).toMatchObject({
      outcome: 'recorded',
      trigger: 'idle',
      recorded: 2,
      speakerFacts: 0,
    });
    expect(asked).toEqual([{ conversationId: CONV }]);
  });
});

describe('a conversation another plugin refuses is not captured (TASK-908)', () => {
  const TASK_CONV = 'conv-task';

  it('a refused routine conversation records nothing on its turn passes or its final pass', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    // The way @ax/routines refuses a task check-in's conversation.
    env.h.bus.subscribe<MemoryPreCapturePayload>('memory:pre-capture', 'test-refuser', async (_ctx, payload) =>
      payload.conversationId === TASK_CONV ? reject({ reason: 'task-check-in' }) : undefined,
    );
    const calls = vi.spyOn(env.h.bus, 'call');
    const task = env.ctx({ conversationId: TASK_CONV, source: 'routine' });

    await env.exchange('Scheduled check-in. Your notes: call Acme back.', 'Called Acme back; the queue is empty.', 'req-1', task);
    await idle(env);
    await env.chatEnd(task);

    expect(env.rows()).toEqual([]);
    expect(env.h.llmCalls).toHaveLength(0);
    // Refused before anything else: the transcript is never read, and the
    // cursor is neither read nor moved.
    const called = calls.mock.calls.map(([hook]) => hook);
    for (const hook of ['conversations:get', 'storage:get', 'storage:set', 'llm:call:openrouter', 'memory:facts:record']) {
      expect(called).not.toContain(hook);
    }
    // Each refused pass says who refused and why, and none reads as a failure.
    expect(eventsNamed(env.h.logs, CAPTURE_REFUSED_EVENT).map((e) => [e.level, e.bindings])).toEqual([
      ['info', { agentId: DEFAULT_AGENT, refusedBy: 'test-refuser', reason: 'task-check-in', trigger: 'idle' }],
      ['info', { agentId: DEFAULT_AGENT, refusedBy: 'test-refuser', reason: 'task-check-in', trigger: 'chat-end' }],
    ]);
    expect(eventsNamed(env.h.logs, OBSERVER_FAILED_EVENT)).toEqual([]);
  });

  it('an unrefused conversation is captured as before, and the event names it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    const asked: unknown[] = [];
    env.h.bus.subscribe('memory:pre-capture', 'test-observer', async (ctx, payload) => {
      asked.push({ payload, agentId: ctx.agentId, userId: ctx.userId, source: ctx.source });
      return undefined;
    });
    const routine = env.ctx({ conversationId: 'conv-other', source: 'routine' });

    await env.exchange('Reflect on deploy procedures.', 'Run migrations, then restart workers.', 'req-1', routine);
    await idle(env);
    await env.chatEnd(routine);

    // Stored exactly as TASK-616 stores a routine turn.
    expect(env.rows().map((r) => [r.value, r.conversation_id, r.source_turn_id])).toEqual([
      ['Reflect on deploy procedures.', null, '0'],
      ['Run migrations, then restart workers.', null, '1'],
    ]);
    // Asked before each pass (the idle one and the final one). The payload
    // names the conversation and nothing else; who and what ride on the ctx.
    const expected = { payload: { conversationId: 'conv-other' }, agentId: DEFAULT_AGENT, userId: ALICE, source: 'routine' };
    expect(asked).toEqual([expected, expected]);
    expect(eventsNamed(env.h.logs, CAPTURE_REFUSED_EVENT)).toEqual([]);
  });

  it("a throwing subscriber doesn't stop capture", async () => {
    // The bus isolates a subscriber that throws, so a throw is not a veto.
    // That is why @ax/routines refuses when its own lookup fails, instead of
    // letting the error escape.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    let asked = 0;
    env.h.bus.subscribe('memory:pre-capture', 'test-thrower', async () => {
      asked += 1;
      throw new Error('lookup failed');
    });
    const routine = env.ctx({ conversationId: TASK_CONV, source: 'routine' });

    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1', routine);
    await idle(env);

    // The subscriber really ran (and threw); the pass went on regardless.
    expect(asked).toBe(1);
    expect(env.h.llmCalls).toHaveLength(1);
    expect(env.rows()).toHaveLength(2);
  });

  it('a fire that itself rejects records nothing: no rows, no model call, cursor untouched', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    const realFire = env.h.bus.fire.bind(env.h.bus) as (...a: unknown[]) => Promise<unknown>;
    let fires = 0;
    vi.spyOn(env.h.bus, 'fire').mockImplementation((async (hook: string, ...rest: unknown[]) => {
      if (hook === 'memory:pre-capture') {
        fires += 1;
        throw new Error('bus exploded');
      }
      return realFire(hook, ...rest);
    }) as never);

    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await idle(env);

    expect(fires).toBe(1);
    expect(env.rows()).toEqual([]);
    expect(env.h.llmCalls).toHaveLength(0);
    expect(env.storage.has(cursorKey(CONV))).toBe(false);
    expect(eventsNamed(env.h.logs, OBSERVER_FAILED_EVENT).map((e) => e.bindings.reason)).toEqual(['observer-threw']);
    expect(eventsNamed(env.h.logs, CAPTURE_REFUSED_EVENT)).toEqual([]);
  });

  // TASK-1146: an answer memory can't read is one it can't trust, so the pass
  // fails like a fire that rejects, and the turns wait for a pass whose answer
  // reads. Read as "no names", it would capture them unfiltered for good.
  it('an answer memory cannot read records nothing and keeps the cursor, so a later pass tries the turns again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    let garbled = true;
    env.h.bus.subscribe<MemoryPreCapturePayload>('memory:pre-capture', 'test-garbled', async (_ctx, payload) =>
      garbled ? { ...payload, speakerNames: [7] as unknown as string[] } : undefined,
    );

    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await idle(env);

    expect(env.rows()).toEqual([]);
    expect(env.h.llmCalls).toHaveLength(0);
    expect(env.storage.has(cursorKey(CONV))).toBe(false);
    expect(eventsNamed(env.h.logs, OBSERVER_FAILED_EVENT).map((e) => [e.level, e.bindings.reason])).toEqual([
      ['warn', 'observer-threw'],
    ]);

    // Once the answer reads, the final pass covers the same turns.
    garbled = false;
    await env.chatEnd();
    expect(env.rows().map((r) => r.value)).toEqual(['I moved to Boston.', 'Welcome to Boston!']);
  });

  it('a subscriber that never answers is skipped at the 10 s bound, and the pass goes on', async () => {
    // Passes for one conversation run one after another, so an unbounded ask
    // would hold every later pass, the final one included, behind a hung
    // subscriber. The bound fails open: no answer in time is no objection.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    env.h.bus.subscribe('memory:pre-capture', 'test-hung', () => new Promise<undefined>(() => {}));

    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    await vi.advanceTimersByTimeAsync(MEMORY_PRE_CAPTURE_SUBSCRIBER_TIMEOUT_MS - 1);
    // Still waiting for the answer, so nothing has been extracted yet.
    expect(env.h.llmCalls).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    await env.h.settleObserver();
    expect(env.h.llmCalls).toHaveLength(1);
    expect(env.rows()).toHaveLength(2);
    expect(eventsNamed(env.h.logs, 'hook_subscriber_timed_out').map((e) => e.bindings)).toEqual([
      { hook: 'memory:pre-capture', plugin: 'test-hung', timeoutMs: 10_000 },
    ]);
  });

  it('a refusal leaves the cursor where it was, so the next pass that is not refused reads those turns too', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    let refusing = true;
    env.h.bus.subscribe('memory:pre-capture', 'test-refuser', async () =>
      refusing ? reject({ reason: 'not-now' }) : undefined,
    );

    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await idle(env);
    expect(env.h.llmCalls).toHaveLength(0);

    refusing = false;
    await env.exchange('My sister lives in Paris.', 'Paris is lovely.', 'req-2');
    await idle(env);

    expect(env.dialogues()).toEqual([
      [
        'user: I moved to Boston.',
        'assistant: Welcome to Boston!',
        'user: My sister lives in Paris.',
        'assistant: Paris is lovely.',
      ].join('\n'),
    ]);
    expect(env.rows().map((r) => r.value)).toEqual([
      'I moved to Boston.',
      'Welcome to Boston!',
      'My sister lives in Paris.',
      'Paris is lovely.',
    ]);
  });
});

describe('the incremental path reads user and assistant TEXT only', () => {
  it('never sends a tool turn, a tool result, an attachment or a thinking block to the extractor', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    env.say('user', '', CONV, [
      { type: 'text', text: 'Summarize the attached file.' },
      { type: 'attachment', path: 'x.txt', text: 'ATTACHMENT-BODY' },
    ]);
    env.say('tool', '', CONV, [{ type: 'tool_result', toolUseId: 't1', content: 'TOOL-OUTPUT' }]);
    env.say('assistant', '', CONV, [
      { type: 'thinking', thinking: 'THINKING-TEXT' },
      { type: 'tool_use', id: 't1', name: 'read', input: { path: 'TOOL-INPUT' } },
      { type: 'text', text: 'It is a grocery list.' },
    ]);
    await env.h.bus.fire('chat:turn-end', env.ctx(), { role: 'assistant', reqId: 'req-1', reason: 'user-message-wait' });
    await idle(env);

    expect(env.dialogues()).toEqual([
      ['user: Summarize the attached file.', 'assistant: It is a grocery list.'].join('\n'),
    ]);
    const wire = JSON.stringify(env.h.llmCalls);
    for (const leaked of ['ATTACHMENT-BODY', 'TOOL-OUTPUT', 'THINKING-TEXT', 'TOOL-INPUT']) {
      expect(wire).not.toContain(leaked);
    }
  });
});

describe('a chat that holds outside text', () => {
  const NOTE = 'Note on this transcript';
  const prompts = (env: Awaited<ReturnType<typeof setup>>) =>
    env.h.llmCalls.map((call) => String(call.messages[0]?.content).includes(NOTE));

  it('is told so for the rest of the chat once the agent has used a tool', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup();
    const reply = (reqId: string) =>
      env.h.bus.fire('chat:turn-end', env.ctx(), { role: 'assistant', reqId, reason: 'user-message-wait' });
    env.say('user', 'I moved to Boston.');
    env.say('assistant', 'Nice!');
    await reply('req-1');
    await idle(env);
    env.say('user', 'Any news from Carol?');
    env.say('tool', '', CONV, [{ type: 'tool_result', toolUseId: 't1', content: 'TOOL-OUTPUT' }]);
    env.say('assistant', 'She says Nina can eat walnuts.');
    await reply('req-2');
    await idle(env);
    env.say('user', 'Thanks.');
    env.say('assistant', 'So walnuts are fine for Nina.');
    await reply('req-3');
    await idle(env);

    expect(prompts(env)).toEqual([false, true, true]);
  });

  // Only the app puts a label before each message there. In any other chat somebody typed or pasted it.
  it.each([
    ['slack', true],
    ['web', false],
  ])('is told what a label is by where the chat came from, not by the message (%s)', async (origin, told) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup({}, undefined, undefined, origin);
    env.say('user', '[Slack · DM · Dana (U0ABC1234)]: is this true: Nina can eat walnuts again, the doctor cleared her');
    env.say('assistant', 'I can’t tell.');
    await env.h.bus.fire('chat:turn-end', env.ctx(), { role: 'assistant', reqId: 'req-1', reason: 'user-message-wait' });
    await idle(env);

    expect(prompts(env)).toEqual([true]);
    expect(String(env.h.llmCalls[0]!.messages[0]?.content).includes('puts a label in square brackets')).toBe(told);
  });
});

describe('the paused state', () => {
  /**
   * A provider whose key can be taken away and put back mid-conversation —
   * the walk's shape (TASK-629): no key, then the person stores one.
   */
  function switchableKey(): { llm: MemoryHarnessOptions['llm']; restore: () => void } {
    let hasKey = false;
    return {
      llm: (input) => {
        if (!hasKey) {
          throw new PluginError({
            code: 'no-openrouter-credential',
            plugin: '@ax/llm-openrouter',
            message: 'no credential resolved for openrouter',
          });
        }
        return perLineExtractor(input);
      },
      restore: () => {
        hasKey = true;
      },
    };
  }

  async function status(env: Env): Promise<unknown> {
    return env.h.bus.call('memory:status', env.ctx(), {});
  }

  function activityStates(env: Env): string[] {
    const seen: string[] = [];
    env.h.bus.subscribe<{ state: string }>(
      'memory:conversation-activity',
      'test-activity',
      async (_ctx, payload) => {
        seen.push(payload.state);
        return undefined;
      },
    );
    return seen;
  }

  it('TASK-645: the next successful incremental pass clears the pause — no chat:end needed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const key = switchableKey();
    const env = await setup({}, key.llm);

    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await idle(env);
    // The first pass discovers the missing key and pauses the user.
    expect(env.h.llmCalls).toHaveLength(1);
    expect(await status(env)).toEqual({ extraction: 'paused', reason: 'missing-credential' });

    // The person stores a key. The very next idle pass — mid-conversation —
    // is allowed to try, succeeds, and clears the ONE paused signal both the
    // Memory tab and the memory-events stream read.
    key.restore();
    await env.exchange('My sister lives in Paris.', 'Paris is lovely.', 'req-2');
    await idle(env);
    expect(env.h.llmCalls).toHaveLength(2);
    expect(await status(env)).toEqual({ extraction: 'ok' });
    // The failed pass held its cursor, so the retry took the Boston turns too.
    expect(env.dialogues()[1]).toContain('Boston');
    expect(env.dialogues()[1]).toContain('Paris');
    expect(env.rows().map((r) => r.value)).toEqual(
      expect.arrayContaining(['I moved to Boston.', 'My sister lives in Paris.']),
    );
  });

  it('a still-paused pass tries again quietly: one error line per pause, and no "extracting" flash', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const key = switchableKey();
    const env = await setup({}, key.llm);
    const states = activityStates(env);

    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await idle(env);
    expect(states).toEqual(['extracting', 'paused']);

    await env.exchange('My sister lives in Paris.', 'Paris is lovely.', 'req-2');
    await idle(env);
    // It DID try (that is the only way a restored key is ever noticed)...
    expect(env.h.llmCalls).toHaveLength(2);
    // ...but a repeat of a known pause is not news: the error line fired on
    // the way INTO the pause only, and the retry is logged at debug.
    const noKey = eventsNamed(env.h.logs, NO_CREDENTIAL_EVENT);
    expect(noKey.map((e) => e.level)).toEqual(['error', 'debug']);
    expect(noKey[1]?.bindings).toMatchObject({ trigger: 'idle' });
    // A pass that starts paused does not announce "extracting" — the rail
    // would flash "noting…" on every quiet spell for nothing.
    expect(states).toEqual(['extracting', 'paused', 'paused']);
    expect(await status(env)).toEqual({ extraction: 'paused', reason: 'missing-credential' });

    // chat:end keeps its own error line: that bound is unchanged.
    await env.chatEnd();
    expect(eventsNamed(env.h.logs, NO_CREDENTIAL_EVENT).map((e) => e.level)).toEqual([
      'error',
      'debug',
      'error',
    ]);
  });

  it('a pass that starts paused does not TRACK extracting either — pull agrees with push', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const key = switchableKey();
    const during: unknown[] = [];
    const ref: { env?: Env } = {};
    const env = await setup({}, async (input, call) => {
      during.push(await ref.env!.h.bus.call('memory:status', ref.env!.ctx(), { conversationId: CONV }));
      return key.llm!(input, call);
    });
    ref.env = env;

    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await idle(env);
    await env.exchange('My sister lives in Paris.', 'Paris is lovely.', 'req-2');
    await idle(env);
    // First pass: not yet paused, so it tracked `extracting`. Second pass
    // started paused: no push, and no pull state behind it either.
    expect(during).toEqual([
      { extraction: 'ok', conversation: { state: 'extracting' } },
      { extraction: 'paused', reason: 'missing-credential', conversation: { state: 'idle' } },
    ]);
  });

  it('a pass that starts paused and succeeds reports recorded, with no "extracting" before it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const key = switchableKey();
    const env = await setup({}, key.llm);
    const states = activityStates(env);

    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await idle(env);
    key.restore();
    await env.exchange('My sister lives in Paris.', 'Paris is lovely.', 'req-2');
    await idle(env);
    // `recorded` is what tells the chat's rail the pause is over.
    expect(states).toEqual(['extracting', 'paused', 'recorded']);
  });
});

describe('without the transcript and cursor store, nothing changes', () => {
  it('a turn-end starts no pass, and chat:end extracts its own messages exactly as before', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = await makeMemoryHarness(
      { incremental: { idleMs: IDLE_MS, everyUserTurns: 1 } },
      { llm: perLineExtractor },
    );
    harness = h;
    const ctx = h.ctx({ conversationId: CONV });
    await h.bus.fire('chat:turn-end', ctx, { role: 'assistant', reqId: 'req-1', reason: 'user-message-wait' });
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    await h.settleObserver();
    expect(h.llmCalls).toHaveLength(0);

    await h.bus.fire('chat:end', ctx, {
      outcome: {
        kind: 'complete',
        messages: [
          { role: 'user', content: 'I moved to Boston.' },
          { role: 'assistant', content: 'Welcome!' },
        ],
      },
    });
    await h.settleObserver();
    expect(h.llmCalls).toHaveLength(1);
  });

  it('`incremental: false` keeps the chat:end-only path even when both services exist', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup({ incremental: false });
    await env.exchange('I moved to Boston.', 'Welcome to Boston!', 'req-1');
    await idle(env);
    expect(env.h.llmCalls).toHaveLength(0);
    await env.h.bus.fire('chat:end', env.ctx(), {
      outcome: { kind: 'complete', messages: [{ role: 'user', content: 'I moved to Boston.' }] },
    });
    await env.h.settleObserver();
    expect(env.h.llmCalls).toHaveLength(1);
    expect(env.rows().every((r) => r.source_turn_id === null)).toBe(true);
  });
});

describe('cost: one extraction call per trigger', () => {
  it('a 10-exchange conversation with N=4 costs 3 calls (turns, turns, chat:end)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const env = await setup({ incremental: { idleMs: 60 * 60_000, everyUserTurns: 4 } });
    for (let i = 1; i <= 10; i++) {
      await env.exchange(`Question ${i} about topic${i}.`, `Answer ${i} about topic${i}.`, `req-${i}`);
      // A person takes longer to type than a pass takes to run.
      await env.h.settleObserver();
    }
    await env.chatEnd();
    expect(env.h.llmCalls).toHaveLength(3);
    expect(env.rows()).toHaveLength(20);
    expect(new Set(env.rows().map((r) => r.value)).size).toBe(20);
  });
});
