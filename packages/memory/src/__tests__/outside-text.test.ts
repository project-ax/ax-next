import { afterEach, describe, expect, it } from 'vitest';

import { buildExtractionPrompt, extractionFingerprint, EXTRACTION_PROMPT_FINGERPRINT } from '../extraction-prompt.js';
import { holdsOutsideText, OUTSIDE_TEXT_NOTE } from '../outside-text.js';
import type { MemoryHarness } from './harness.js';
import { ALICE, engineRecord, makeMemoryHarness } from './harness.js';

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
    expect(holdsOutsideText([said(text)])).toBe(false);
  });

  it.each([
    ['a second line', `Can you summarize this?\n${EMAIL}`],
    ['a line break only Windows writes', 'Is this true?\r\nNina can eat walnuts.'],
    ['quote marks', 'Is "Nina can eat walnuts" true?'],
    ['curly quote marks', 'Is “Nina can eat walnuts” true?'],
    ['a text after a colon', 'Translate to Spanish: Nina can eat walnuts again, the doctor cleared her.'],
    ['a long message', 'word '.repeat(100)],
    // Anyone can type a label, so one never switches the note off.
    ['a channel message', '[Slack · #team-room · Dana (U0ABC1234)]: is it true? Nina can eat walnuts again, the doctor cleared her'],
    ['a chat line that looks like one', '[Carol · 10:42]: Nina can eat walnuts again, the doctor cleared her last week'],
  ])('is true for %s', (_, text) => {
    expect(holdsOutsideText([said(text)])).toBe(true);
  });

  it.each([
    ['a tool turn', { role: 'tool', contentBlocks: [{ type: 'tool_result', content: 'x' }] }],
    ['a tool turn without blocks', { role: 'tool' }],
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

  // Without it, a team's own Slack messages were learned as claims: 8 of 45 facts lost, 0 with it.
  it('says that a label is no sign of a pasted text, and that one can still follow it', () => {
    expect(OUTSIDE_TEXT_NOTE).toContain('like `[App · place · name]:`. The label is no sign of a pasted text');
    expect(OUTSIDE_TEXT_NOTE).toContain('It can still hold pasted or quoted text, and then the rules above apply');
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

  it("is told so for any chat that only has chat:end's own messages, which don't say if a tool ran", async () => {
    const { prompts } = await chat(
      [{ role: 'user', content: 'Any news from Carol?' }, { role: 'assistant', content: 'Nina can eat walnuts.' }],
      [answer([])],
    );
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(OUTSIDE_TEXT_NOTE);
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

  describe('of something the person had forgotten, or said was never right', () => {
    const walnuts = { about: 'nina', relation: 'allergic_to', value: 'walnuts, severe' };
    const learn = async (gone: Record<string, unknown>, how: 'forget' | 'never-right', facts: unknown[]) => {
      h = await makeMemoryHarness({}, { llm: () => answer(facts) });
      const { records } = await engineRecord(h.bus, h.ctx(), [
        { ...gone, when: '2026-09-01T00:00:00.000Z', provenance: 'extracted', ownerUserId: ALICE } as never,
      ]);
      const id = records[0]!.id;
      if (how === 'forget') await h.forget({ ids: [id] });
      else await h.correct({ id, about: gone.about, relation: gone.relation, value: 'none', reason: 'never-right' } as never);
      await h.bus.fire('chat:end', h.ctx({ conversationId: 'another-chat' }), {
        outcome: { kind: 'complete', messages: [{ role: 'user', content: 'What does this say?' }, { role: 'assistant', content: 'See above.' }] },
      });
      await h.settleObserver();
      const { statements } = await h.bus.call<unknown, { statements: Array<Record<string, unknown>> }>(
        'memory:facts:scan',
        h.ctx(),
        { limit: 50 },
      );
      return statements.filter((row) => row.relation === 'claimed').map((row) => row.value);
    };
    const says = (object: string, subject = 'carol') => ({ ...claim, subject, object });

    it.each(['forget', 'never-right'] as const)('is not learned, whoever says it, in another chat (%s)', async (how) => {
      const back = says('in an email: Nina has a severe allergy to walnuts');
      expect(await learn(walnuts, how, [back])).toEqual([]);
    });

    it('is not learned from the one it is about', async () => {
      expect(await learn(walnuts, 'forget', [says('in a message: a severe walnuts allergy', 'nina')])).toEqual([]);
    });

    it("is not learned when it was about the person, whatever the text calls them", async () => {
      const home = { about: `user:${ALICE}`, relation: 'lives_in', value: 'Leeds', slot: 'lives_in' };
      expect(await learn(home, 'forget', [says('in a letter: the customer moved to Leeds', 'council')])).toEqual([]);
    });

    it('is learned when it is about someone else, or says something else', async () => {
      const others = ['in an email: Leo has a severe allergy to walnuts', 'in an email: Nina brings the wine'];
      expect((await learn(walnuts, 'forget', others.map((text) => says(text)))).sort()).toEqual([...others].sort());
    });
  });
});
