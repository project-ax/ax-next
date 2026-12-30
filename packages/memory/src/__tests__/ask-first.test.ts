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

describe('what was refused may come back', () => {
  it('once the reply is out and the same person has sent their next message, and not before', () => {
    const ask = createAskFirst();
    const ctx = ctxOf();
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(false);
    ask.refused(ctx, SEATTLE);
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(false);
    ask.replied(ctx);
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(false);
    ask.message(ctx);
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(true);
    // For that whole turn, so a save that failed can be tried again.
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(true);
    ask.replied(ctx);
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(true);
    ask.message(ctx);
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(false);
  });

  it('never because of a message sent before the reply was out', () => {
    const ask = createAskFirst();
    const ctx = ctxOf();
    ask.refused(ctx, SEATTLE);
    ask.message(ctx);
    ask.message(ctx);
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(false);

    // It still waits for the question.
    answer(ask, ctx);
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(true);
  });

  it('refused again: an answer stands, a question starts over', () => {
    const ask = createAskFirst();
    const ctx = ctxOf();
    ask.refused(ctx, SEATTLE);
    ask.replied(ctx);
    // Refused once more before the person said anything.
    ask.refused(ctx, SEATTLE);
    ask.message(ctx);
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(false);

    answer(ask, ctx);
    ask.refused(ctx, SEATTLE);
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(true);
    // It wasn't put on the list a second time either.
    answer(ask, ctx);
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(false);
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
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(false);

    ask.replied(ctx);
    ask.message(elsewhere);
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(false);
    expect(ask.mayComeBack(elsewhere, SEATTLE)).toBe(false);

    ask.message(ctx);
    ask.message(elsewhere);
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(true);
    expect(ask.mayComeBack(elsewhere, SEATTLE)).toBe(false);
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
    expect(ask.mayComeBack(ctx, SEATTLE)).toBe(false);
  });

  it('for a person whose turn says where it came from, and one whose turn does not', () => {
    const ask = createAskFirst();
    ask.refused(ctxOf({ source: 'user' }), SEATTLE);
    answer(ask, ctxOf());
    expect(ask.mayComeBack(ctxOf({ source: 'user' }), SEATTLE)).toBe(true);
  });
});

describe('a yes to one thing', () => {
  function answered(...notes: Parameters<AskFirst['refused']>[1][]): (note: typeof TEA) => boolean {
    const ask = createAskFirst();
    const ctx = ctxOf();
    for (const note of notes) ask.refused(ctx, note);
    answer(ask, ctx);
    return (note) => ask.mayComeBack(ctx, note);
  }

  it('is one to another way of saying it', () => {
    const may = answered(SEATTLE);
    for (const value of ['seattle.', 'Seattle, Washington', 'Seattle (WA)']) expect(may({ ...SEATTLE, value })).toBe(true);
    expect(may({ ...SEATTLE, relation: 'resides_in' })).toBe(true);
  });

  it('is none to another value, person or thing', () => {
    const may = answered(SEATTLE);
    expect(may({ ...SEATTLE, value: 'Porto' })).toBe(false);
    expect(may({ ...SEATTLE, about: 'priya' })).toBe(false);
    expect(may(TEA)).toBe(false);
  });

  it('of two that were refused goes for both', () => {
    const may = answered(SEATTLE, TEA);
    expect([may(SEATTLE), may(TEA)]).toEqual([true, true]);
  });

  // What was marked never right is one value, not all that is like it.
  it('that was marked never right is one to that value only', () => {
    const may = answered({ ...SEATTLE, neverTrue: true });
    expect(may({ ...SEATTLE, value: 'seattle.' })).toBe(true);
    expect(may({ ...SEATTLE, value: 'Seattle, Washington' })).toBe(false);
    expect(may({ ...SEATTLE, about: 'priya' })).toBe(false);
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
    expect([1, 2, 21].map((n) => ask.mayComeBack(ctx, city(n)))).toEqual([false, true, true]);
  });

  it('1,000 chats: the 1,001st pushes out the oldest', () => {
    const ask = createAskFirst();
    const chat = (n: number) => ctxOf({ conversationId: `conv-${n}` });
    for (let n = 1; n <= 1001; n += 1) ask.refused(chat(n), SEATTLE);
    for (const n of [1, 2, 1001]) answer(ask, chat(n));
    expect([1, 2, 1001].map((n) => ask.mayComeBack(chat(n), SEATTLE))).toEqual([false, true, true]);
  });

  it('a chat where something was refused just now is not the oldest', () => {
    const ask = createAskFirst();
    const chat = (n: number) => ctxOf({ conversationId: `conv-${n}` });
    for (let n = 1; n <= 1000; n += 1) ask.refused(chat(n), SEATTLE);
    ask.refused(chat(1), TEA);
    ask.refused(chat(1001), SEATTLE);
    for (const n of [1, 2]) answer(ask, chat(n));
    expect([ask.mayComeBack(chat(1), SEATTLE), ask.mayComeBack(chat(2), SEATTLE)]).toEqual([true, false]);
  });

  // No store takes a value that long, so it couldn't come back anyway.
  it('nothing for a value no store would take', () => {
    const ask = createAskFirst();
    const ctx = ctxOf();
    const long = { ...SEATTLE, value: `Seattle, ${'x'.repeat(20_000)}` };
    ask.refused(ctx, long);
    answer(ask, ctx);
    expect(ask.mayComeBack(ctx, long)).toBe(false);
  });
});
