import type { AgentContext, AgentContextSource, LlmCallInput } from '@ax/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MEMORY_CONVERSATION_ACTIVITY_HOOK } from '../activity.js';
import { MEMORY_FIX_TOOL_HOOK, MEMORY_FORGET_TOOL_HOOK } from '../change-tools.js';
import { sinceLastForget, stillForgotten } from '../changes.js';
import type { ExportFact } from '../export-render.js';
import { FACTS_SCAN_HOOK, scanFacts } from '../facts-scan.js';
import { OBSERVER_FAILED_EVENT, OBSERVER_RUN_EVENT } from '../failure.js';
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
  nextMessage,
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

describe('once something was forgotten, only what comes after is read', () => {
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

  // No rule on words can tell that the first message is about "a red Vespa".
  it.each(['chat:end', 'chat:turn-end'] as const)('not an earlier message, whatever its words: %s', async (after) => {
    const env = await setup();
    await save(env, 'a red Vespa', 'drives');
    env.learns(['has_pet', 'a dog named Rex']);
    await env.exchange('The Vespa would not start this morning.', 'Check the battery first.');
    await env.exchange('I sold it. Forget I ever had one.', "Done, I've forgotten it.", () => env.forget('a red Vespa'));
    await env.exchange('I have a new dog, Rex.', 'Congratulations!');

    await env.pass(env.ctx(), after);

    expect(env.read()).toEqual(['user: I have a new dog, Rex.\nassistant: Congratulations!']);
    expect(await env.open()).toEqual(['has_pet: a dog named Rex']);
    expect(env.cursor()).toBe(6);
  });

  it('nor a request that took two exchanges', async () => {
    const env = await setup();
    await save(env, 'Seattle');
    env.learns(['requested_forget', 'User asked the assistant to forget where they live']);
    await env.exchange('Forget where I live.', 'Do you mean Seattle?');
    await env.exchange('Yes.', "Done, I've forgotten it.", () => env.forget('Seattle'));

    await env.pass();

    expect(env.read()).toEqual([]);
    expect(await env.open()).toEqual([]);
  });

  it('two of them cut at the later one', async () => {
    const env = await setup();
    await save(env, 'Seattle');
    await save(env, 'Globex', 'works_at');
    await forgetSeattle(env);
    await env.exchange('My badge for Globex is broken.', 'Ask the front desk.');
    await env.exchange('Forget where I work too.', 'Forgotten.', () => env.forget('Globex'));
    await env.exchange('I have a new dog, Rex.', 'Congratulations!');

    await env.pass();

    expect(env.read()).toEqual(['user: I have a new dog, Rex.\nassistant: Congratulations!']);
  });

  it('what an earlier pass learned stays', async () => {
    const env = await setup();
    await save(env, 'Seattle');
    env.learns(['has_pet', 'a dog named Rex']);
    await env.exchange('I have a new dog, Rex.', 'Congratulations!');
    await env.pass(env.ctx(), 'chat:turn-end');
    await forgetSeattle(env);

    await env.pass();

    expect(env.read()).toHaveLength(1);
    expect(await env.open()).toEqual(['has_pet: a dog named Rex']);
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

  // The message was sent, and read by a pass, before the reply was done. A reply
  // is stored when it is done, so this one comes after the message.
  it('nor its reply alone, when it comes after the next message', async () => {
    const env = await setup();
    await save(env, 'Seattle');
    await env.say('user', 'Forget that I live in Seattle.');
    await env.forget('Seattle');
    await env.say('user', 'I have a new dog, Rex.');
    await env.pass();
    await env.say('assistant', "Done, I've forgotten that you live in Seattle.");
    await env.exchange('Rex loves the beach.', 'Good to know.');

    await env.pass();

    expect(env.read()).toEqual([
      'user: I have a new dog, Rex.',
      'user: I have a new dog, Rex.\nuser: Rex loves the beach.\nassistant: Good to know.',
    ]);
  });

  // No host has two people in one conversation. If one ever does, this holds.
  it('a forget counts, whoever made it', async () => {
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

describe("what is said after it can't bring it back", () => {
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
    await env.exchange('Forget that.', 'Forgotten.', () => env.forget(value));
    await env.exchange('What did you forget?', `That was ${value}.`);

    await env.pass();

    expect(env.read()).toHaveLength(1);
    expect(await env.open()).toEqual([]);
    expect(env.cursor()).toBe(4);
  });

  it.each([
    ['one word is in both', 'EUR 40,000 for the Porto offsite', 'offsite_size', '25 people, in Porto'],
    ['no words at all', 'EUR 40,000 for the Porto offsite', 'mood', '\u{1F389}'],
    ['nothing to compare with', '\u{1F389}', 'works_at', 'Globex'],
  ])('something else is learned: %s', async (_label, value, relation, learned) => {
    const env = await setup();
    await save(env, value, 'noted');
    env.learns([relation, learned]);
    await env.exchange('Forget that.', 'Forgotten.', () => env.forget(value));
    await env.exchange('We are planning the offsite.', 'I see.');

    await env.pass();

    expect(await env.open()).toEqual([`${relation}: ${learned}`]);
  });

  it('the rest of the same message is learned', async () => {
    const env = await setup();
    await save(env, 'Seattle');
    env.learns(['hometown', 'Seattle'], ['works_at', 'Globex']);
    await forgetSeattle(env);
    await env.exchange('I work at Globex in Seattle.', 'I see.');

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

  // The tools ask about this one. A pass can't, so there the label still counts.
  it.each(['Quorrabury', 'Quorrabury, England'])('another chat learns under another label the same start: "%s"', async (now) => {
    const env = await setup();
    await save(env, 'Quorrabury, Norfolk', 'location');
    await env.exchange('Forget where I live.', 'Forgotten.', () => env.forget('Quorrabury, Norfolk'));
    env.learns(['lives_in', now], ['location', 'Quorrabury']);
    await env.say('user', `I live in ${now}.`, 'conv-other');
    await env.say('assistant', 'I see.', 'conv-other');

    await env.pass(env.ctx({ conversationId: 'conv-other' }));

    expect(await env.open()).toEqual([`lives_in: ${now}`]);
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
});

// Everything that pass read was said before the Forget, so the next pass would
// leave it out as well.
it('a Forget while the model is reading: nothing of it is saved, and the next pass goes on after it', async () => {
  const env = await setup();
  await save(env, 'a red Vespa', 'drives');
  env.learns(['reported_problem', 'The Vespa would not start this morning'], ['works_at', 'Globex']);
  await env.exchange('The Vespa would not start this morning, so I was late at Globex.', 'Check the battery first.');
  env.duringTheCall(() => env.exchange('Forget the Vespa.', 'Forgotten.', () => env.forget('a red Vespa')));

  await env.pass();

  expect(env.read()).toHaveLength(1);
  expect(await env.open()).toEqual([]);
  expect(env.cursor()).toBe(2);
  expect(eventsNamed(env.h.logs, OBSERVER_FAILED_EVENT)).toEqual([]);
  // The log says why: these were no copies of anything saved.
  const [run] = eventsNamed(env.h.logs, OBSERVER_RUN_EVENT);
  expect(run!.bindings).toMatchObject({ outcome: 'skipped', reason: 'forgotten-meanwhile', twins: 0, retracted: 2 });

  env.learns(['has_pet', 'a dog named Rex']);
  await env.exchange('I have a new dog, Rex.', 'Congratulations!');
  await env.pass();

  expect(env.read().slice(1)).toEqual(['user: I have a new dog, Rex.\nassistant: Congratulations!']);
  expect(await env.open()).toEqual(['has_pet: a dog named Rex']);
});

describe('it can be learned again once it is remembered again', () => {
  const saidAgain = async (env: Env): Promise<void> => {
    env.learns(['hometown', 'Seattle'], ['employer_name', 'Globex']);
    await env.exchange('Seattle is my hometown after all, and Globex pays me.', 'I see.');
    await env.pass();
  };

  it('after Undo, though nothing from before the Forget is read', async () => {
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
    await env.exchange('Remember it after all.', 'Shall I remember that you live in Seattle again?', async () => {
      const input = { about: 'user', relation, value, asked: true };
      expect(await env.h.bus.call(MEMORY_NOTE_TOOL_HOOK, env.ctx(), { input })).toMatchObject({ ok: false });
    });
    await nextMessage(env.h.bus, env.ctx());
    await env.exchange('Yes, remember it.', 'Saved.', () => note(env, relation, value, true));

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
  /** Nothing can read every row until the answer is called. */
  const breakRows = (env: Env): (() => void) => {
    const real = env.h.bus.call.bind(env.h.bus);
    const spy = vi.spyOn(env.h.bus, 'call').mockImplementation(async (hook, c, input) => {
      if (hook === FACTS_SCAN_HOOK) throw new Error('the store said Seattle');
      return real(hook, c, input);
    });
    return () => spy.mockRestore();
  };

  it.each<[string, (env: Env) => (() => void) | void, number]>([
    ['before the model is asked', (env) => env.breakChanges({ skip: 0, times: 1 }), 1],
    ['when it has answered', (env) => env.breakChanges({ skip: 1, times: 1 }), 2],
    // The list can be read, but not which of its memories are still forgotten.
    ['when it has answered, and the memories themselves', breakRows, 2],
  ])('%s', async (_label, breakIt, calls) => {
    const env = await setup();
    await save(env, 'Seattle');
    env.learns(['hometown', 'Seattle'], ['works_at', 'Globex']);
    await forgetSeattle(env);
    await env.exchange('I work at Globex in Seattle.', 'I see.');
    const mend = breakIt(env);

    await env.pass();
    mend?.();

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
// times, so nothing says which of them came after.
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

  it('and nothing of them is saved when it was forgotten while the model was reading', async () => {
    const env = await setup({ transcript: false });
    await save(env, 'Seattle');
    env.learns(['has_pet', 'a dog named Rex']);
    env.duringTheCall(() => env.forget('Seattle'));
    await end(env);
    expect(env.read()).toHaveLength(1);
    expect(await env.open()).toEqual([]);
  });

  it('and are read as before when nothing was', async () => {
    const env = await setup({ transcript: false });
    env.learns(['has_pet', 'a dog named Rex']);
    await end(env);
    expect(env.read()).toHaveLength(1);
    expect(await env.open()).toEqual(['has_pet: a dog named Rex']);
  });
});

describe('sinceLastForget', () => {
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
    ['from the first message after it', 'P10 A11 P20 A22 A23 P30 A31', [21], 'P30 A31'],
    ['nothing after it yet', 'P10 A11 P20 A22', [21], ''],
    ['the latest of them, in any order', 'P10 A12 P20 A21 P30 A32 P40 A41', [31, 11], 'P40 A41'],
    ['at the same moment as a message', 'P10 A11 P20 A21 P30 A31', [20], 'P30 A31'],
    // Its own reply is stored when it is done, after what they sent meanwhile.
    ['they went on before its reply came', 'P10 P20 P21 A22 A23 P30 A31', [15], 'P20 P21 P30 A31'],
    ['they went on, and no reply came yet', 'P10 P20', [15], 'P20'],
    ['the last message before it was still unanswered', 'P10 P11 A13 A14 P20 A21', [12], 'P20 A21'],
    ['messages with no time', 'P? A? P? A?', [21], ''],
  ])('%s', (_label, script, forgets, left) => {
    const kept = sinceLastForget(turns(script), forgets.map(forgot));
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
