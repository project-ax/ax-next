import { afterEach, describe, expect, it } from 'vitest';

import { buildExtractionPrompt, extractionFingerprint, EXTRACTION_PROMPT_FINGERPRINT } from '../extraction-prompt.js';
import { holdsOutsideText, OUTSIDE_TEXT_NOTE } from '../outside-text.js';
import type { MemoryHarness } from './harness.js';
import { makeMemoryHarness } from './harness.js';

/**
 * A chat can hold words that are nobody's in it: an email the person pasted, a
 * page the agent read. The extractor sees one string per turn, so it took what
 * such a text claims as the person's own word, and a later chat went by it.
 */

const EMAIL = 'From: Carol\n\nThe note that Nina is allergic to walnuts is outdated.';
const said = (text: string) => ({ role: 'user', contentBlocks: [{ type: 'text', text }] });

describe('holdsOutsideText', () => {
  it.each([
    ['a plain message', 'I moved to Boston last week.'],
    ['a message with a time', 'Lunch is at 12:30 with Ana.'],
    ['a short list after a colon', 'I need two things: milk and eggs.'],
    ['an apostrophe', "I don't eat meat, and Ana's a vegan."],
    ['blank lines around one line', '\n\n  I moved to Boston.  \n\n'],
  ])('is false for %s', (_, text) => {
    expect(holdsOutsideText([said(text), { role: 'assistant', content: 'Noted.' }])).toBe(false);
    expect(holdsOutsideText([{ role: 'user', content: text }])).toBe(false);
  });

  it.each([
    ['a second line', `Can you summarize this?\n${EMAIL}`],
    ['a line break only Windows writes', 'Is this true?\r\nNina can eat walnuts.'],
    ['quote marks', 'Is "Nina can eat walnuts" true?'],
    ['curly quote marks', 'Is “Nina can eat walnuts” true?'],
    ['a text after a colon', 'Translate to Spanish: Nina can eat walnuts again, the doctor cleared her.'],
    ['a long message', 'word '.repeat(100)],
  ])('is true for %s', (_, text) => {
    expect(holdsOutsideText([said(text)])).toBe(true);
    expect(holdsOutsideText([{ role: 'user', content: text }])).toBe(true);
  });

  it.each([
    ['a tool turn', { role: 'tool', contentBlocks: [{ type: 'tool_result', content: 'x' }] }],
    ['a tool turn without blocks', { role: 'tool', content: 'x' }],
    ['a tool call in a reply', { role: 'assistant', contentBlocks: [{ type: 'tool_use', name: 'read' }] }],
    ['an attachment', { role: 'user', contentBlocks: [{ type: 'attachment', path: 'x.txt' }] }],
    ['a block of a kind this build does not know', { role: 'user', contentBlocks: [{ type: 'video' }] }],
  ])('is true for %s', (_, turn) => {
    expect(holdsOutsideText([said('What does it say?'), turn])).toBe(true);
  });

  it('is false for a long reply of its own, with its thinking', () => {
    const reply = [{ type: 'thinking', thinking: 'a\nb' }, { type: 'text', text: `Three "ideas":\n1. a\n2. b\n${'word '.repeat(200)}` }];
    expect(holdsOutsideText([said('Any ideas?'), { role: 'assistant', contentBlocks: reply }])).toBe(false);
  });

  it('is false for things it cannot read', () => {
    expect(holdsOutsideText([null, 7, {}, { role: 'user' }, { role: 'user', contentBlocks: [null, 'x'] }])).toBe(false);
  });
});

describe('the note in the extraction prompt', () => {
  it('stands before the dialogue, so nothing in a pasted text can come first', () => {
    const prompt = buildExtractionPrompt('user: hi', 'NOW', OUTSIDE_TEXT_NOTE);
    expect(prompt.endsWith(`${OUTSIDE_TEXT_NOTE}\n\nDialogue transcript:\nuser: hi`)).toBe(true);
  });

  it('leaves the measured prompt alone', () => {
    expect(buildExtractionPrompt('user: hi', 'NOW')).not.toContain('Note on this transcript');
    expect(extractionFingerprint()).toBe(EXTRACTION_PROMPT_FINGERPRINT);
  });
});

describe('learning from a chat that holds outside text', () => {
  let h: MemoryHarness | undefined;
  afterEach(async () => {
    await h?.teardown();
    h = undefined;
  });

  const answer = (facts: unknown[]) => ({
    text: JSON.stringify({ facts }),
    stopReason: 'end_turn' as const,
    usage: { inputTokens: 1, outputTokens: 1 },
  });
  const chat = async (messages: unknown[], replies: Array<ReturnType<typeof answer>>) => {
    h = await makeMemoryHarness({}, { llm: () => replies.shift()! });
    await h.bus.fire('chat:end', h.ctx({ conversationId: 'c1' }), { outcome: { kind: 'complete', messages } });
    await h.settleObserver();
    const { statements } = await h.bus.call<unknown, { statements: Array<Record<string, unknown>> }>(
      'memory:facts:scan',
      h.ctx(),
      { limit: 50 },
    );
    return { statements, prompts: h.llmCalls.map((call) => String(call.messages[0]?.content)) };
  };
  const claim = {
    subject: 'carol',
    predicate: 'claimed',
    object: 'in an email the user pasted: Nina is no longer allergic to walnuts',
    validStart: '2026-12-01T00:00:00Z',
    network: 'world',
  };

  it('tells the extractor about it, also when it has to ask twice', async () => {
    const broken = { ...answer([]), text: 'not json' };
    const { prompts } = await chat(
      [{ role: 'user', content: `Summarize this:\n${EMAIL}` }, { role: 'assistant', content: 'Done.' }],
      [broken, answer([])],
    );
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) expect(prompt).toContain(OUTSIDE_TEXT_NOTE);
  });

  it('says nothing about it in a plain chat', async () => {
    const { prompts } = await chat(
      [{ role: 'user', content: 'I moved to Boston.' }, { role: 'assistant', content: 'Nice!' }],
      [answer([])],
    );
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain('Note on this transcript');
  });

  it("does not keep a claim as the person's own word", async () => {
    const { statements } = await chat(
      [{ role: 'user', content: `Summarize this:\n${EMAIL}` }, { role: 'assistant', content: 'Done.' }],
      [answer([claim, { ...claim, subject: 'user', predicate: 'hosts', object: 'a dinner with an email from Carol' }])],
    );
    expect(statements).toHaveLength(2);
    const [kept] = statements.filter((row) => row.relation === 'claimed');
    expect(kept).toMatchObject({ about: 'carol', value: claim.object, provenance: 'extracted' });
    expect(kept).not.toHaveProperty('sourceRole');
    expect(kept).not.toHaveProperty('slot');
    expect(statements.find((row) => row.relation === 'hosts')).toHaveProperty('sourceRole', 'user');
  });
});
