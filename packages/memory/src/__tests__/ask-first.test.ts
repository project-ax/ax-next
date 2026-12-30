import { describe, expect, it } from 'vitest';
import { makeAgentContext, type AgentContext, type AgentContextSource } from '@ax/core';

import { createAskFirst, type AskFirst } from '../ask-first.js';

/**
 * The three states a refused note goes through, without a store or a bus. What
 * the tools do with them is in `note-tool.test.ts` and `change-tools.test.ts`.
 */

const ALICE = 'user-alice';
const BOB = 'user-bob';

function ctxOf(
  opts: { agentId?: string; userId?: string; conversationId?: string | null; source?: AgentContextSource } = {},
): AgentContext {
  const { agentId = 'agent-1', userId = ALICE, conversationId = 'conv-1', source } = opts;
  return makeAgentContext({
    sessionId: 'session-1',
    agentId,
    userId,
    ...(conversationId === null ? {} : { conversationId }),
    ...(source === undefined ? {} : { source }),
  });
}

const SEATTLE = { about: `user:${ALICE}`, relation: 'lives in', value: 'Seattle', slot: 'lives_in' };
const TEA = { about: `user:${ALICE}`, relation: 'likes', value: 'tea' };

/** The reply goes out, and the person's next message comes in. */
function answer(ask: AskFirst, ctx: AgentContext): void {
  ask.replied(ctx);
  ask.message(ctx);
}

/** Whether they were asked about this one, and wrote since. */
function hasAnswer(ask: AskFirst, ctx: AgentContext, note: typeof TEA): boolean {
  return ask.answered(ctx).some((one) => one.value === note.value);
}

describe('what was refused may come back', () => {
  it('once the reply is out and the same person has sent their next message, and not before', () => {
    const ask = createAskFirst();
    const ctx = ctxOf();
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(false);
    ask.refused(ctx, SEATTLE);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(false);
    ask.replied(ctx);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(false);
    ask.message(ctx);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(true);
    // For that whole turn, so a save that failed can be tried again.
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(true);
    ask.replied(ctx);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(true);
    ask.message(ctx);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(false);
  });

  it('never because of a message sent before the reply was out', () => {
    const ask = createAskFirst();
    const ctx = ctxOf();
    ask.refused(ctx, SEATTLE);
    ask.message(ctx);
    ask.message(ctx);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(false);

    // It still waits for the question.
    answer(ask, ctx);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(true);
  });

  it('refused again: an answer stands, a question starts over', () => {
    const ask = createAskFirst();
    const ctx = ctxOf();
    ask.refused(ctx, SEATTLE);
    ask.replied(ctx);
    // Refused once more before the person said anything.
    ask.refused(ctx, SEATTLE);
    ask.message(ctx);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(false);

    answer(ask, ctx);
    ask.refused(ctx, SEATTLE);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(true);
    // It wasn't put on the list a second time either.
    answer(ask, ctx);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(false);
  });

  it.each([
    ['another person', { userId: BOB }],
    ['another chat', { conversationId: 'conv-2' }],
    ['another agent', { agentId: 'agent-2' }],
  ])('only for who was asked, where they were asked: not %s', (_label, other) => {
    const ask = createAskFirst();
    const [ctx, elsewhere] = [ctxOf(), ctxOf(other)];
    ask.refused(ctx, SEATTLE);
    ask.replied(elsewhere);
    ask.message(ctx);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(false);

    ask.replied(ctx);
    ask.message(elsewhere);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(false);
    expect(hasAnswer(ask, elsewhere, SEATTLE)).toBe(false);

    ask.message(ctx);
    ask.message(elsewhere);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(true);
    expect(hasAnswer(ask, elsewhere, SEATTLE)).toBe(false);
  });

  it.each<[string, Parameters<typeof ctxOf>[0]]>([
    ['has no conversation', { conversationId: null }],
    ['is a scheduled task', { source: 'routine' }],
    ["is an outsider's", { source: 'external' }],
    ['comes from a source nobody knows', { source: 'unrecognized' }],
  ])('never in a turn that %s: there is nobody to ask', (_label, opts) => {
    const ask = createAskFirst();
    const ctx = ctxOf(opts);
    ask.refused(ctx, SEATTLE);
    answer(ask, ctx);
    expect(hasAnswer(ask, ctx, SEATTLE)).toBe(false);
  });

  it('for a person whose turn says where it came from, and one whose turn does not', () => {
    const ask = createAskFirst();
    ask.refused(ctxOf({ source: 'user' }), SEATTLE);
    answer(ask, ctxOf());
    expect(hasAnswer(ask, ctxOf({ source: 'user' }), SEATTLE)).toBe(true);
  });
});

describe('what they were asked about', () => {
  it('is each note that was refused, as it was said last', () => {
    const ask = createAskFirst();
    const ctx = ctxOf();
    const again = { ...SEATTLE, relation: 'resides_in', value: 'seattle.' };
    for (const note of [SEATTLE, TEA, again]) ask.refused(ctx, note);
    answer(ask, ctx);
    expect(ask.answered(ctx)).toEqual([TEA, again]);
  });

  // What a yes to one of them says about the other is for the tools to tell.
  it('and one that is only like another needs its own question', () => {
    const ask = createAskFirst();
    const ctx = ctxOf();
    const street = { ...SEATTLE, value: 'Seattle, 98 Pine Street' };
    ask.refused(ctx, SEATTLE);
    answer(ask, ctx);
    ask.refused(ctx, street);
    expect(ask.answered(ctx)).toEqual([SEATTLE]);
    answer(ask, ctx);
    expect(ask.answered(ctx)).toEqual([street]);
  });
});

describe('how much is kept', () => {
  /** Unlike each other, so one is never another way of saying the next. */
  const city = (n: number) => ({ ...SEATTLE, value: `city${n}` });

  it('20 notes a chat: the 21st pushes out the oldest', () => {
    const ask = createAskFirst();
    const ctx = ctxOf();
    for (let n = 1; n <= 21; n += 1) ask.refused(ctx, city(n));
    answer(ask, ctx);
    expect([1, 2, 21].map((n) => hasAnswer(ask, ctx, city(n)))).toEqual([false, true, true]);
  });

  it('1,000 chats: the 1,001st pushes out the oldest', () => {
    const ask = createAskFirst();
    const chat = (n: number) => ctxOf({ conversationId: `conv-${n}` });
    for (let n = 1; n <= 1001; n += 1) ask.refused(chat(n), SEATTLE);
    for (const n of [1, 2, 1001]) answer(ask, chat(n));
    expect([1, 2, 1001].map((n) => hasAnswer(ask, chat(n), SEATTLE))).toEqual([false, true, true]);
  });

  it('a chat where something was refused just now is not the oldest', () => {
    const ask = createAskFirst();
    const chat = (n: number) => ctxOf({ conversationId: `conv-${n}` });
    for (let n = 1; n <= 1000; n += 1) ask.refused(chat(n), SEATTLE);
    ask.refused(chat(1), TEA);
    ask.refused(chat(1001), SEATTLE);
    for (const n of [1, 2]) answer(ask, chat(n));
    expect([hasAnswer(ask, chat(1), SEATTLE), hasAnswer(ask, chat(2), SEATTLE)]).toEqual([true, false]);
  });

  // No store takes a value that long, so it couldn't come back anyway.
  it('nothing for a value no store would take', () => {
    const ask = createAskFirst();
    const ctx = ctxOf();
    const long = { ...SEATTLE, value: `Seattle, ${'x'.repeat(20_000)}` };
    ask.refused(ctx, long);
    answer(ask, ctx);
    expect(hasAnswer(ask, ctx, long)).toBe(false);
  });
});
