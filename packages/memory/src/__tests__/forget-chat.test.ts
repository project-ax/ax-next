import type { AgentContext, AgentContextSource, LlmCallInput } from '@ax/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MEMORY_CONVERSATION_ACTIVITY_HOOK } from '../activity.js';
import { MEMORY_FIX_TOOL_HOOK, MEMORY_FORGET_TOOL_HOOK } from '../change-tools.js';
import { stillForgotten, withoutForgetTurns } from '../changes.js';
import type { ExportFact } from '../export-render.js';
import { scanFacts } from '../facts-scan.js';
import { OBSERVER_FAILED_EVENT } from '../failure.js';
import { cursorKey } from '../incremental.js';
import { MEMORY_NOTE_TOOL_HOOK } from '../note-tool.js';
import { MEMORY_RECALL_TOOL_HOOK } from '../recall-tool.js';
import type { IdentifiedTurn } from '../transcript.js';
import type { MemoryChange } from '../types.js';
import {
  ALICE,
  BOB,
  engineRecord,
  eventsNamed,
  makeMemoryHarness,
  type MemoryHarness,
  type MemoryHarnessOptions,
} from './harness.js';

/**
 * A chat that forgets something is read afterwards by the pass that learns from
 * it. Over the REAL engine and the real tools; the model is a stub that answers
 * what the real one did when it was measured, and `conversations:get` and
 * `storage:*` are fakes.
 */

const CONV = 'conv-forget';

let harness: MemoryHarness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.teardown();
  harness = undefined;
});

/** Later things are later: the rule goes by time, and one millisecond is a tie. */
const aMoment = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

/** What the stub model answers: `[label, value]`, about the person. */
type Learned = readonly [relation: string, value: string];

interface StoredTurn {
  turnId: string;
  turnIndex: number;
  role: 'user' | 'assistant';
  contentBlocks: unknown[];
  createdAt: string;
}

interface Env {
  h: MemoryHarness;
  storage: Map<string, Uint8Array>;
  ctx: (opts?: { userId?: string; conversationId?: string; source?: AgentContextSource }) => AgentContext;
  /** What the model answers from now on, whatever it reads. */
  learns: (...facts: Learned[]) => void;
  /** Run once while the model is still answering. */
  duringTheCall: (work: () => Promise<unknown>) => void;
  /** Run once, just before the list of changes is read again after the answer. */
  asTheListIsRead: (work: () => Promise<unknown>) => void;
  /** The next reads of the list of changes throw, after letting `skip` through. */
  breakChanges: (reads: { skip: number; times: number }) => void;
  say: (role: 'user' | 'assistant', text: string, conversationId?: string) => Promise<void>;
  /** A message and its reply. `work` is what the agent does in between. */
  exchange: (user: string, assistant: string, work?: () => Promise<unknown>) => Promise<void>;
  /** Let a pass read the chat: the last one, or the one after a reply. */
  pass: (c?: AgentContext, after?: 'chat:end' | 'chat:turn-end') => Promise<void>;
  /** The dialogue of each model call. */
  read: () => string[];
  /** The agent searches for these open memories, and forgets them. */
  forget: (...values: string[]) => Promise<void>;
  /** Every open row, as `label: value`. */
  open: () => Promise<string[]>;
  cursor: () => number | undefined;
}

async function setup(options: MemoryHarnessOptions & { transcript?: boolean } = {}): Promise<Env> {
  let facts: readonly Learned[] = [];
  let during: (() => Promise<unknown>) | undefined;
  let atTheList: (() => Promise<unknown>) | undefined;
  const h = await makeMemoryHarness(
    { incremental: { everyUserTurns: 1 } },
    {
      ...options,
      llm: async () => {
        const work = during;
        during = undefined;
        await work?.();
        const answer = facts.map(([predicate, object]) => ({
          network: 'world',
          subject: 'user',
          predicate,
          object,
          validStart: new Date().toISOString(),
          invalidatesPrevious: false,
        }));
        return {
          text: JSON.stringify({ facts: answer }),
          stopReason: 'end_turn',
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      },
    },
  );
  harness = h;

  const storage = new Map<string, Uint8Array>();
  let broken = { skip: 0, times: 0 };
  h.bus.registerService<{ key: string }, { value: Uint8Array | undefined }>(
    'storage:get',
    'fake-storage',
    async (_c, { key }) => {
      if (key.startsWith('memory:changes:') && h.llmCalls.length > 0) {
        const work = atTheList;
        atTheList = undefined;
        await work?.();
      }
      if (key.startsWith('memory:changes:') && broken.times > 0) {
        if (broken.skip > 0) broken.skip -= 1;
        else {
          broken.times -= 1;
          throw new Error('storage unavailable');
        }
      }
      return { value: storage.get(key) };
    },
  );
  h.bus.registerService<{ key: string; value: Uint8Array }, void>(
    'storage:set',
    'fake-storage',
    async (_c, { key, value }) => void storage.set(key, value),
  );
  const transcripts = new Map<string, StoredTurn[]>();
  if (options.transcript !== false) {
    h.bus.registerService<{ conversationId: string }, { turns: StoredTurn[] }>(
      'conversations:get',
      'fake-conversations',
      async (_c, { conversationId }) => ({ turns: [...(transcripts.get(conversationId) ?? [])] }),
    );
  }

  const ctx: Env['ctx'] = (o = {}) => h.ctx({ conversationId: CONV, ...o });
  const say: Env['say'] = async (role, text, conversationId = CONV) => {
    const turns = transcripts.get(conversationId) ?? [];
    turns.push({
      turnId: `${turns.length}`,
      turnIndex: turns.length,
      role,
      contentBlocks: [{ type: 'text', text }],
      createdAt: new Date().toISOString(),
    });
    transcripts.set(conversationId, turns);
    await aMoment();
  };
  return {
    h,
    storage,
    ctx,
    learns: (...next) => {
      facts = next;
    },
    duringTheCall: (work) => {
      during = work;
    },
    asTheListIsRead: (work) => {
      atTheList = work;
    },
    breakChanges: (reads) => {
      broken = { ...reads };
    },
    say,
    exchange: async (user, assistant, work) => {
      await say('user', user);
      await work?.();
      await aMoment();
      await say('assistant', assistant);
    },
    pass: async (c = ctx(), after = 'chat:end') => {
      await h.bus.fire(after, c, { role: 'assistant', outcome: { kind: 'complete', messages: [] } });
      await h.settleObserver();
    },
    read: () => h.llmCalls.map(dialogueOf),
    forget: async (...values) => {
      const input = await find(h, ctx(), ...values);
      expect(await h.bus.call(MEMORY_FORGET_TOOL_HOOK, ctx(), { input })).toMatchObject({ ok: true });
      await aMoment();
    },
    open: async () =>
      (await scanFacts(h.bus, h.ctx(), {}))
        .filter((row) => row.until === undefined)
        .map((row) => `${row.relation}: ${row.value}`)
        .sort(),
    cursor: () => {
      const stored = storage.get(cursorKey(CONV));
      return stored && (JSON.parse(new TextDecoder().decode(stored)) as { next: number }).next;
    },
  };
}

const dialogueOf = (call: LlmCallInput): string =>
  String(call.messages[0]?.content ?? '').split('Dialogue transcript:\n')[1] ?? '';

/** What the agent does first: search, and take the open memories with these values. */
async function find(
  h: MemoryHarness,
  c: AgentContext,
  ...values: string[]
): Promise<{ recallId: string; ids: string[] }> {
  const table = await h.bus.call<unknown, string>(MEMORY_RECALL_TOOL_HOOK, c, {
    input: { query: values.join(' ') },
  });
  const rows = await scanFacts(h.bus, c, {});
  return {
    recallId: table.match(/Recall ID: ([a-f0-9-]+)/)![1]!,
    ids: values.map((value) => rows.find((row) => row.value === value && row.until === undefined)!.id),
  };
}

/** Something the person saved before this chat. */
async function save(env: Env, value: string, relation = 'lives_in', c = env.ctx()): Promise<string> {
  const { id } = await env.h.remember({ about: 'user', relation, value }, c);
  await aMoment();
  return id;
}

async function note(env: Env, relation: string, value: string, asked: boolean, c = env.ctx()): Promise<void> {
  const input = { about: 'user', relation, value, ...(asked ? { asked } : {}) };
  expect(await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, c, { input })).toEqual({ ok: true });
  await aMoment();
}

/** "Forget that I live in Seattle", done. */
const forgetSeattle = (env: Env): Promise<void> =>
  env.exchange('Forget that I live in Seattle.', "Done, I've forgotten that you live in Seattle.", () =>
    env.forget('Seattle'),
  );

describe('the message that asks to forget, and its reply, are never read', () => {
  it.each(['chat:end', 'chat:turn-end'] as const)('a chat with only that exchange makes no model call: %s', async (after) => {
    const env = await setup();
    const activity = vi.fn(async () => undefined);
    env.h.bus.subscribe(MEMORY_CONVERSATION_ACTIVITY_HOOK, 'test-activity', activity);
    await save(env, 'Seattle');
    env.learns(['requested_forget', 'User asked the assistant to forget where they live']);
    await forgetSeattle(env);

    await env.pass(env.ctx(), after);

    expect(env.read()).toEqual([]);
    expect(await env.open()).toEqual([]);
    expect(activity).not.toHaveBeenCalled();
    // Dealt with, so the next pass doesn't look at it again.
    expect(env.cursor()).toBe(2);
  });

  it.each(['chat:end', 'chat:turn-end'] as const)('the rest of the chat is read, before and after it: %s', async (after) => {
    const env = await setup();
    await save(env, 'Seattle');
    env.learns(['has_pet', 'a dog named Rex']);
    await env.exchange('I have a new dog, Rex.', 'Congratulations!');
    await forgetSeattle(env);
    await env.exchange('Rex loves the beach.', 'Good to know.');

    await env.pass(env.ctx(), after);

    expect(env.read()).toEqual([
      ['user: I have a new dog, Rex.', 'assistant: Congratulations!', 'user: Rex loves the beach.', 'assistant: Good to know.'].join('\n'),
    ]);
    expect(await env.open()).toEqual(['has_pet: a dog named Rex']);
    expect(env.cursor()).toBe(6);
  });

  it('nor as the lines a later pass sees before its own', async () => {
    const env = await setup();
    await save(env, 'Seattle');
    await forgetSeattle(env);
    await env.pass();
    await env.exchange('I have a new dog, Rex.', 'Congratulations!');

    await env.pass();

    expect(env.read()).toEqual(['user: I have a new dog, Rex.\nassistant: Congratulations!']);
  });

  // They asked while the agent was still on their last message, and a pass ran in
  // between: the message is behind that pass, and its reply is not.
  it('nor the reply alone, when an earlier pass went past the message', async () => {
    const env = await setup();
    await save(env, 'Seattle');
    await env.say('user', 'I have a new dog, Rex.');
    await env.say('user', 'Forget that I live in Seattle.');
    await env.say('assistant', 'Congratulations!');
    await env.say('assistant', 'What breed is he?');
    await env.pass(env.ctx(), 'chat:turn-end');
    await env.forget('Seattle');
    await env.say('assistant', "Done, I've forgotten that you live in Seattle.");
    await env.exchange('Rex loves the beach.', 'Good to know.');

    await env.pass(env.ctx(), 'chat:turn-end');

    expect(env.read().at(-1)).toBe('user: Rex loves the beach.\nassistant: Good to know.');
  });

  it("another person's forget counts too", async () => {
    const env = await setup({ agent: { visibility: 'team' } });
    const bob = env.ctx({ userId: BOB });
    await save(env, 'Seattle');
    await save(env, 'Globex', 'works_at');
    await forgetSeattle(env);
    await env.exchange('We opened the Seattle office. I moved to Boston.', 'Noted.');
    env.learns(['office_opened', 'Seattle office'], ['lives_in', 'Boston']);

    await env.pass(bob);

    expect(env.read()).toEqual(['user: We opened the Seattle office. I moved to Boston.\nassistant: Noted.']);
    expect(await env.open()).toEqual(['lives_in: Boston', 'works_at: Globex']);
  });

  it("a fix doesn't hide its message", async () => {
    const env = await setup();
    await save(env, 'Porto');
    env.learns(['has_pet', 'a dog named Rex']);
    await env.exchange("It's Lisbon, not Porto. And I have a new dog, Rex.", 'Corrected.', async () => {
      const { recallId, ids } = await find(env.h, env.ctx(), 'Porto');
      const input = { recallId, id: ids[0], value: 'Lisbon', reason: 'never-right' };
      expect(await env.h.bus.call(MEMORY_FIX_TOOL_HOOK, env.ctx(), { input })).toMatchObject({ ok: true });
    });

    await env.pass();

    expect(await env.open()).toEqual(['has_pet: a dog named Rex', 'lives_in: Lisbon']);
  });
});

describe("the rest of the chat can't bring it back", () => {
  it.each([
    ['Seattle', 'lives_in', 'hometown', 'Seattle'],
    ['$85,000', 'salary', 'stated_salary', 'User said their salary is $85,000'],
    ['Dr. Kim', 'dentist', 'sees', 'Dr. Kim on Tuesdays'],
    // Its words in another order, and only some of them.
    ['EUR 40,000 for the Porto offsite', 'budget', 'has_budget_for', 'Porto offsite: EUR 40,000'],
    ['a cat named Miso', 'has_pet', 'pet_name', 'Miso'],
  ])('%s, %s: the model answers %s: %s', async (value, relation, label, learned) => {
    const env = await setup();
    await save(env, value, relation);
    env.learns([label, learned]);
    await env.exchange(`About ${value}.`, 'I see.');
    await env.exchange('Forget that.', 'Forgotten.', () => env.forget(value));
    await env.exchange('What did you forget?', `That was ${value}.`);

    await env.pass();

    expect(env.read()).toHaveLength(1);
    expect(await env.open()).toEqual([]);
    expect(env.cursor()).toBe(6);
  });

  it.each([
    ['one word is in both', 'EUR 40,000 for the Porto offsite', 'offsite_size', '25 people, in Porto'],
    ['no words at all', 'EUR 40,000 for the Porto offsite', 'mood', '\u{1F389}'],
    ['nothing to compare with', '\u{1F389}', 'works_at', 'Globex'],
  ])('something else is learned: %s', async (_label, value, relation, learned) => {
    const env = await setup();
    await save(env, value, 'noted');
    env.learns([relation, learned]);
    await env.exchange('We are planning the offsite.', 'I see.');
    await env.exchange('Forget that.', 'Forgotten.', () => env.forget(value));

    await env.pass();

    expect(await env.open()).toEqual([`${relation}: ${learned}`]);
  });

  it('the rest of the same message is learned', async () => {
    const env = await setup();
    await save(env, 'Seattle');
    env.learns(['hometown', 'Seattle'], ['works_at', 'Globex']);
    await env.exchange('I work at Globex in Seattle.', 'I see.');
    await forgetSeattle(env);

    await env.pass();

    expect(await env.open()).toEqual(['works_at: Globex']);
  });

  it("another chat still follows step 1's rule", async () => {
    const env = await setup();
    await save(env, 'Seattle');
    await forgetSeattle(env);
    env.learns(['hometown', 'Seattle'], ['lives_in', 'Seattle']);
    await env.say('user', 'Seattle is my hometown, and I live there.', 'conv-other');
    await env.say('assistant', 'I see.', 'conv-other');

    await env.pass(env.ctx({ conversationId: 'conv-other' }));

    expect(await env.open()).toEqual(['hometown: Seattle']);
  });

  // The ban on any order holds in the chat that forgot it. Between chats a line in
  // another order can be news: Boston to Denver, then Denver to Boston.
  it('another chat learns its words in another order', async () => {
    const env = await setup();
    await save(env, 'EUR 40,000 for the Porto offsite', 'budget');
    await env.exchange('Forget the budget.', 'Forgotten.', () => env.forget('EUR 40,000 for the Porto offsite'));
    env.learns(['budget', 'Porto offsite: EUR 40,000']);
    await env.say('user', 'The Porto offsite has EUR 40,000.', 'conv-other');
    await env.say('assistant', 'I see.', 'conv-other');

    await env.pass(env.ctx({ conversationId: 'conv-other' }));

    expect(await env.open()).toEqual(['budget: Porto offsite: EUR 40,000']);
  });

  it('not even when it is forgotten while the model is reading', async () => {
    const env = await setup();
    await save(env, 'Seattle');
    env.learns(['hometown', 'Seattle'], ['works_at', 'Globex']);
    await env.exchange("I'm flying home to Seattle on Friday, from Globex.", 'Safe travels!');
    env.duringTheCall(() => forgetSeattle(env));

    await env.pass();

    expect(env.read()).toHaveLength(1);
    expect(await env.open()).toEqual(['works_at: Globex']);
  });

  // Rows read before the list would still show it open, like one that was undone.
  it('nor when it is forgotten just as the list is read again', async () => {
    const env = await setup();
    await save(env, 'Seattle');
    env.learns(['hometown', 'Seattle'], ['works_at', 'Globex']);
    await env.exchange("I'm flying home to Seattle on Friday, from Globex.", 'Safe travels!');
    env.asTheListIsRead(() => forgetSeattle(env));

    await env.pass();

    expect(await env.open()).toEqual(['works_at: Globex']);
  });
});

describe('it can be learned again once it is remembered again', () => {
  const saidAgain = async (env: Env): Promise<void> => {
    env.learns(['hometown', 'Seattle'], ['employer_name', 'Globex']);
    await env.exchange('Seattle is my hometown after all, and Globex pays me.', 'I see.');
    await env.pass();
  };

  it('after Undo, though the message that asked to forget is still not read', async () => {
    const env = await setup();
    const id = await save(env, 'Seattle');
    await forgetSeattle(env);
    await env.h.unforget({ ids: [id] });

    await saidAgain(env);

    expect(env.read()).toEqual(['user: Seattle is my hometown after all, and Globex pays me.\nassistant: I see.']);
    expect(await env.open()).toEqual(['employer_name: Globex', 'hometown: Seattle', 'lives_in: Seattle']);
  });

  it('after Undo of one of two, only that one', async () => {
    const env = await setup();
    const id = await save(env, 'Seattle');
    await save(env, 'Globex', 'works_at');
    await env.exchange('Forget both of those.', 'Done.', () => env.forget('Seattle', 'Globex'));
    await env.h.unforget({ ids: [id] });

    await saidAgain(env);

    expect(await env.open()).toEqual(['hometown: Seattle', 'lives_in: Seattle']);
  });

  it.each([
    ['under the same label', 'lives_in', 'Seattle'],
    ['with more detail', 'lives_in', 'Seattle, Washington'],
    ['under another label', 'home_city', 'seattle'],
  ])('after they asked to have it remembered, %s', async (_label, relation, value) => {
    const env = await setup();
    await save(env, 'Seattle');
    await forgetSeattle(env);
    await env.exchange('Remember it after all.', 'Saved.', () => note(env, relation, value, true));

    await saidAgain(env);

    expect(await env.open()).toEqual(['employer_name: Globex', `${relation}: ${value}`, 'hometown: Seattle'].sort());
  });

  it('after they saved it again themselves, on the page', async () => {
    const env = await setup();
    await save(env, 'Seattle');
    await forgetSeattle(env);
    await save(env, 'Seattle');

    await saidAgain(env);

    expect(await env.open()).toEqual(['employer_name: Globex', 'hometown: Seattle', 'lives_in: Seattle']);
  });

  // The person didn't ask for any of these.
  it.each<[string, (env: Env) => Promise<void>, (env: Env) => Promise<void>, string]>([
    ['a row that was there already', (env) => row(env, 'born_in', 'agent'), async () => {}, 'born_in: Seattle'],
    ['a row learned in another chat', async () => {}, (env) => row(env, 'born_in', 'extracted'), 'born_in: Seattle'],
    ["someone else's", async () => {}, (env) => row(env, 'lives_in', 'agent', 'priya'), 'lives_in: Seattle'],
  ])('not because of %s', async (_label, before, after, still) => {
    const env = await setup();
    await before(env);
    await save(env, 'Seattle');
    await env.exchange('Forget where I live.', 'Done.', async () => {
      const { recallId, ids } = await find(env.h, env.ctx(), 'Seattle');
      const mine = (await scanFacts(env.h.bus, env.ctx(), {})).filter((r) => r.relation === 'lives_in');
      expect(ids).toHaveLength(1);
      const input = { recallId, ids: [mine[0]!.id] };
      expect(await env.h.bus.call(MEMORY_FORGET_TOOL_HOOK, env.ctx(), { input })).toMatchObject({ ok: true });
      await aMoment();
    });
    await after(env);

    await saidAgain(env);

    expect(await env.open()).toEqual([still, 'employer_name: Globex'].sort());
  });
});

/** "Seattle" as another writer left it, about the person unless said otherwise. */
async function row(env: Env, relation: string, provenance: 'agent' | 'extracted', about = `user:${ALICE}`): Promise<void> {
  const when = new Date().toISOString();
  await engineRecord(env.h.bus, env.ctx(), [
    { about, relation, value: 'Seattle', when, provenance, ownerUserId: ALICE, conversationId: 'conv-older' },
  ]);
  await aMoment();
}

describe("if the changes can't be read, the pass waits", () => {
  it.each([
    ['before the model is asked', 0, 1],
    ['when it has answered', 1, 2],
  ])('%s', async (_label, skip, calls) => {
    const env = await setup();
    await save(env, 'Seattle');
    env.learns(['hometown', 'Seattle'], ['works_at', 'Globex']);
    await env.exchange('I work at Globex in Seattle.', 'I see.');
    await forgetSeattle(env);
    env.breakChanges({ skip, times: 1 });

    await env.pass();

    expect(await env.open()).toEqual([]);
    expect(env.cursor()).toBeUndefined();
    expect(eventsNamed(env.h.logs, OBSERVER_FAILED_EVENT)).toHaveLength(1);

    await env.pass();

    expect(env.read()).toHaveLength(calls);
    expect(env.read().at(-1)).toBe('user: I work at Globex in Seattle.\nassistant: I see.');
    expect(await env.open()).toEqual(['works_at: Globex']);
    expect(env.cursor()).toBe(4);
  });
});

// A host that keeps no transcript reads the messages `chat:end` carries, and so
// does the last pass over a chat the transcript store never saw. They have no
// times, so nothing says which of them asked.
describe("messages without times aren't read once something was forgotten in the chat", () => {
  const end = async (env: Env): Promise<void> => {
    const messages = [
      { role: 'user', content: 'Forget that I live in Seattle.' },
      { role: 'assistant', content: 'Forgotten.' },
      { role: 'user', content: 'Thanks. I have a new dog, Rex.' },
      { role: 'assistant', content: 'Congratulations!' },
    ];
    await env.h.bus.fire('chat:end', env.ctx(), { outcome: { kind: 'complete', messages } });
    await env.h.settleObserver();
  };

  it.each([
    ['no transcript', false],
    ['a transcript without this chat', true],
  ])('%s', async (_label, transcript) => {
    const env = await setup({ transcript });
    await save(env, 'Seattle');
    env.learns(['has_pet', 'a dog named Rex']);

    await env.forget('Seattle');
    await end(env);
    expect(env.read()).toEqual([]);
    expect(await env.open()).toEqual([]);
  });

  it('and one forgotten while the model is reading them stays out', async () => {
    const env = await setup({ transcript: false });
    await save(env, 'Seattle');
    env.learns(['hometown', 'Seattle'], ['has_pet', 'a dog named Rex']);
    env.duringTheCall(() => env.forget('Seattle'));
    await end(env);
    expect(env.read()).toHaveLength(1);
    expect(await env.open()).toEqual(['has_pet: a dog named Rex']);
  });

  it('and are read as before when nothing was', async () => {
    const env = await setup({ transcript: false });
    env.learns(['has_pet', 'a dog named Rex']);
    await end(env);
    expect(env.read()).toHaveLength(1);
    expect(await env.open()).toEqual(['has_pet: a dog named Rex']);
  });
});

describe('withoutForgetTurns', () => {
  /** `P10` is a person's turn at second 10, `A11` a reply at 11, `P?` one with no time. */
  const turns = (script: string): IdentifiedTurn[] =>
    script.split(' ').map((name, turnIndex) => ({
      role: name.startsWith('P') ? 'user' : 'assistant',
      content: name,
      turnId: `${turnIndex}`,
      turnIndex,
      ...(name.endsWith('?') ? {} : { createdAt: at(Number(name.slice(1))) }),
    }));
  const at = (second: number): string => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const forgot = (second: number): MemoryChange => ({ id: `c${second}`, at: at(second), kind: 'forgot', before: [] });

  it.each([
    ['nothing forgotten', 'P10 A11 P20 A21', [], 'P10 A11 P20 A21'],
    ['the last message before it, up to the next one', 'P10 A11 P20 A22 A23 P30 A31', [21], 'P10 A11 P30 A31'],
    ['at the same moment as its message', 'P10 A11 P20 A21', [20], 'P10 A11'],
    ['two of them', 'P10 A12 P20 A21 P30 A32', [11, 31], 'P20 A21'],
    ['before every message', 'P10 A11', [5], 'P10 A11'],
    ['a reply whose message is not there', 'A11 P20 A21', [21], 'A11'],
    // They sent another before the reply came, so either may be the one.
    ['messages sent one after the other', 'P10 A11 P20 P21 A23 A24 P30 A31', [22], 'P10 A11 P30 A31'],
    ['a message with no time may be the one', 'P10 A11 P? A13 P20 A21 P30 A31', [21], 'P10 A11 P30 A31'],
  ])('%s', (_label, script, forgets, left) => {
    const kept = withoutForgetTurns(turns(script), forgets.map(forgot));
    expect(kept.map((turn) => turn.content).join(' ')).toBe(left);
  });
});

describe('stillForgotten', () => {
  const T = (minute: number): string => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
  const lives = { about: `user:${ALICE}`, relation: 'lives in', slot: 'lives_in', when: T(0) };
  const fact = (id: string, value: string, minute: number, more: Partial<ExportFact> = {}): ExportFact => ({
    ...lives,
    id,
    value,
    provenance: 'agent',
    recordedAt: T(minute),
    ...more,
  });
  const closed = { until: T(10) };
  const forgets: MemoryChange[] = [{ id: 'c1', at: T(10), kind: 'forgot', before: [{ ...lives, id: 'old', value: 'Seattle' }] }];

  it.each<[string, ExportFact[], string[]]>([
    ['its row is closed', [fact('old', 'Seattle', 1, closed)], ['Seattle']],
    ['its row is gone', [], ['Seattle']],
    ['its row is open again', [fact('old', 'Seattle', 1)], []],
    ['it was undone, and replaced later', [fact('old', 'Seattle', 1, { ...closed, closedBy: 'new' }), fact('new', 'Boston', 12)], []],
    ['a copy a half-done Forget left open', [fact('old', 'Seattle', 1, closed), fact('copy', 'Seattle, Washington', 2)], ['Seattle']],
    ['a note of it, closed again since', [fact('old', 'Seattle', 1, closed), fact('note', 'Seattle', 11, { until: T(12) })], ['Seattle']],
    [
      'a note of it that memory hides, because the value was marked never right',
      [
        fact('old', 'Seattle', 1, closed),
        fact('wrong', 'Seattle', 11, { until: T(12), neverTrue: true }),
        fact('note', 'Seattle', 13),
      ],
      ['Seattle'],
    ],
  ])('%s', (_label, rows, left) => {
    expect(stillForgotten(forgets, rows)).toEqual(left);
  });
});
