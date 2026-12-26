import { describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { stepsKey } from '../offers-store.js';
import { age, mine, useOffers, type Fixture, type Propose, type Turn } from './_skill-offers.js';

// What an agent comes up with on its own, in a routine nobody is there for: how
// many may wait, and what isn't suggested a second time.

const { boot, connectionString } = useOffers();

const ENOUGH = {
  status: 'refused',
  reason: 'Three suggestions are already waiting for this person. Stop for this time: don’t suggest anything else.',
};
const REPEAT = {
  status: 'refused',
  reason: 'This person was already offered this skill, or one with the same steps. Leave it: don’t offer it again under another name, and don’t mention it.',
};

const DONE = {
  status: 'refused',
  reason: 'You already suggested a skill this time, and one is enough. Finish now, without suggesting another.',
};

/** Every pass has a session and a conversation of its own, as the weekly look-back's do. */
let passes = 0;
const pass = (turn: Turn = {}): Turn => ({ source: 'routine', sessionId: `run-${(passes += 1)}`, conversationId: `pass-${passes}`, ...turn });
/** A suggestion like no other, unless `draft` says so. */
const idea = (title: string, draft: Propose = {}): Propose => ({ title, steps: `How to do ${title}.`, asked: false, ...draft });

describe('how many suggestions wait', () => {
  it('three for each person, over all their agents. A fourth is refused, and an answer makes room', async () => {
    const f = await boot();
    const first = await f.offered(idea('One'), pass());
    await f.offered(idea('Two'), pass({ agentId: 'fern' }));
    await f.offered(idea('Three'), pass({ agentId: 'sage' }));
    expect(await f.propose(idea('Four'), pass({ agentId: 'basil' }))).toEqual(ENOUGH);
    expect(await f.propose(idea('Four'), pass())).toEqual(ENOUGH);
    expect(await f.offers()).toHaveLength(3);
    // A colleague's are their own.
    await f.offered(idea('Four'), pass({ userId: 'dana' }));
    await f.answer(first, 'no');
    await f.offered(idea('Four'), pass());
  });

  it('what they asked for, or were offered in a chat, doesn’t count, and isn’t held up', async () => {
    const f = await boot();
    for (const title of ['A', 'B', 'C', 'D']) await f.offered({ title }, { conversationId: `chat-${title}` });
    await f.offered(idea('E'), { conversationId: 'chat-e' });
    for (const title of ['One', 'Two', 'Three']) await f.offered(idea(title), pass());
    expect(await f.propose(idea('Four'), pass())).toEqual(ENOUGH);
    await f.offered({ title: 'Asked' }, { conversationId: 'chat-f' });
    await f.offered(idea('Own idea'), { conversationId: 'chat-g' });
  });

  it('one that ran out makes room', async () => {
    const f = await boot();
    const first = await f.offered(idea('One'), pass());
    for (const title of ['Two', 'Three']) await f.offered(idea(title), pass());
    await age(f, first, 31);
    await f.offered(idea('Four'), pass());
  });

  it('a better version in the same pass takes the first one’s place, also with three waiting', async () => {
    const f = await boot();
    for (const title of ['One', 'Two']) await f.offered(idea(title), pass());
    const now = pass();
    await f.offered(idea('Three'), now);
    await f.offered(idea('Three', { steps: 'Better.' }), now);
    expect(await f.offers()).toHaveLength(3);
    expect((await f.offers()).find((o) => o.title === 'Three')?.steps).toBe('Better.');
  });

  it('two agents of one person at the same moment, with two waiting: one gets the last place', async () => {
    const f = await boot();
    for (const title of ['One', 'Two']) await f.offered(idea(title), pass());
    const outs = await atOnce([
      () => f.propose(idea('Three'), pass({ agentId: 'fern' })),
      () => f.propose(idea('Four'), pass({ agentId: 'sage' })),
    ]);
    expect(outs.map((o) => o.status).sort()).toEqual(['offered', 'refused']);
    expect(outs.find((o) => o.status === 'refused')).toEqual(ENOUGH);
    expect(await f.offers()).toHaveLength(3);
  });

  it('two agents of one person with one and the same idea: one card', async () => {
    const f = await boot();
    const outs = await atOnce([
      () => f.propose(idea('One'), pass({ agentId: 'fern' })),
      () => f.propose(idea('one'), pass({ agentId: 'sage' })),
    ]);
    expect(outs.find((o) => o.status === 'refused')).toEqual(REPEAT);
    expect(await f.offers()).toHaveLength(1);
  });

  it('one in each pass. Another idea is refused, whatever became of the first', async () => {
    const f = await boot();
    const now = pass();
    const first = await f.offered(idea('One'), now);
    expect(await f.propose(idea('Two'), now)).toEqual(DONE);
    await f.answer(first, 'no');
    expect(await f.propose(idea('Two'), now)).toEqual(DONE);
    // The next one can bring it.
    await f.offered(idea('Two'), pass());
  });

  it('a routine that keeps to one conversation has one in each run too', async () => {
    const f = await boot();
    const run = () => pass({ conversationId: 'the-same' });
    await f.offered(idea('One'), run());
    const now = run();
    await f.offered(idea('Two'), now);
    expect(await f.propose(idea('Three'), now)).toEqual(DONE);
  });

  it('a draft that was refused doesn’t use it up', async () => {
    const f = await boot();
    await f.answer(await f.offered(idea('One'), pass()), 'no');
    const now = pass();
    expect(await f.propose(idea('One'), now)).toEqual(REPEAT);
    expect((await f.propose(idea('Two', { description: '' }), now)).status).toBe('refused');
    await f.offered(idea('Two'), now);
  });

  it('two ideas in one pass at the same moment: one card', async () => {
    const f = await boot();
    const now = pass();
    const outs = await atOnce([() => f.propose(idea('One'), now), () => f.propose(idea('Two'), now)]);
    expect(outs.find((o) => o.status === 'refused')).toEqual(DONE);
    expect(await f.offers()).toHaveLength(1);
  });

  it('what an agent offers in chats that share a session isn’t held to that', async () => {
    const f = await boot();
    for (const title of ['A', 'B']) await f.offered({ title }, { conversationId: 'chat-1' });
    expect(await f.db.selectFrom('skills_v1_offers').select('session_id').distinct().execute()).toEqual([{ session_id: null }]);
  });

  /** Start both while something else holds Noor's lock, so that each has already looked and found room. */
  async function atOnce<T>(jobs: Array<() => Promise<T>>): Promise<T[]> {
    const other = new pg.Client({ connectionString: connectionString() });
    await other.connect();
    try {
      await other.query('BEGIN');
      await other.query(`SELECT pg_advisory_xact_lock(hashtextextended('skills_v1_user_skills:noor', 0))`);
      const running = jobs.map((job) => job());
      await vi.waitFor(async () => {
        const { rows } = await other.query(`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`);
        expect(rows).toHaveLength(jobs.length);
      }, { timeout: 10_000, interval: 20 });
      await other.query('COMMIT');
      return await Promise.all(running);
    } finally {
      await other.end();
    }
  }
});

describe('what isn’t suggested a second time', () => {
  const SAME: Array<[string, Propose]> = [
    ['the same title', idea('Weekly report', { steps: 'Something else.' })],
    ['a title that reads the same', idea('  weekly   REPORT ', { steps: 'Something else.' })],
    ['the same steps under another title', idea('Friday numbers', { steps: '1. Pull the numbers.\n2. Write them up.\n' })],
    ['the same steps, laid out another way', idea('Friday numbers', { steps: '- **Pull** the numbers\n\n- write them up' })],
  ];
  const first = idea('Weekly report', { steps: '1. Pull the numbers.\n2. Write them up.\n' });

  it.each(SAME)('%s, once they said no, whichever agent has it', async (_what, again) => {
    const f = await boot();
    await f.answer(await f.offered(first, pass()), 'no');
    expect(await f.propose(again, pass())).toEqual(REPEAT);
    expect(await f.propose(again, pass({ agentId: 'fern' }))).toEqual(REPEAT);
    expect(await f.offers()).toEqual([]);
    // Another person hasn't been asked, and hears nothing of it.
    await f.offered(again, pass({ userId: 'dana' }));
  });

  it.each<[string, (f: Fixture, offerId: string) => Promise<unknown>]>([
    ['still waits', async () => {}],
    ['ran out', (f, offerId) => age(f, offerId, 31)],
    ['ran out, and its text is gone', async (f, offerId) => { await age(f, offerId, 31); await f.offers(); }],
    ['was saved', (f, offerId) => f.answer(offerId, 'save')],
    ['was saved under another name', (f, offerId) => f.answer(offerId, 'save', { edit: { title: 'Mine', description: 'Mine.', steps: 'Mine.' } })],
    ['was saved, and they deleted the skill since', async (f, offerId) => { await f.answer(offerId, 'save'); await f.personal.delete('noor', 'weekly-report'); }],
  ])('one that %s', async (_what, then) => {
    const f = await boot();
    await then(f, await f.offered(first, pass()));
    const [title, steps] = [await f.propose(SAME[0]![1], pass()), await f.propose(SAME[2]![1], pass())];
    expect(steps).toEqual(REPEAT);
    // While they have a skill with that title, the title is what is wrong.
    if ((await f.titles()).includes('Weekly report')) expect(title.reason).toMatch(/already has a skill called/);
    else expect(title).toEqual(REPEAT);
  });

  it('one they said no to in a chat', async () => {
    const f = await boot();
    await f.answer(await f.offered({ ...first, asked: true }), 'no');
    expect(await f.propose(SAME[0]![1], pass())).toEqual(REPEAT);
  });

  it('one from an agent that is gone since, which leaves nothing else of it behind', async () => {
    const f = await boot();
    await f.answer(await f.offered(first, pass()), 'no');
    await f.offered(idea('Waiting'), pass());
    await f.h.bus.fire('agents:deleted', f.h.ctx(), { agentId: 'juniper', ownerId: 'noor', ownerType: 'user' });
    expect(await f.propose(first, pass({ agentId: 'fern' }))).toEqual(REPEAT);
    // They never answered this one.
    await f.offered(idea('Waiting'), pass({ agentId: 'fern' }));
    // Nor could anybody read what it was called.
    expect(await f.propose(SAME[1]![1], pass({ agentId: 'fern' }))).toEqual(REPEAT);
    const rows = await f.db.selectFrom('skills_v1_offers').selectAll().where('status', '=', 'declined').execute();
    expect(rows).toMatchObject([{ agent_id: '', conversation_id: null, session_id: null, title: '', description: '', body_md: '', bundle_tree_sha: null }]);
    expect(rows[0]!.title_key).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toMatch(/weekly/i);
  });

  it('but they can ask for it, and an agent can offer it when it does the job in a chat', async () => {
    const f = await boot();
    await f.answer(await f.offered(first, pass()), 'no');
    await f.offered(first, { conversationId: 'chat-1' });
    await f.offered({ ...first, asked: true }, { conversationId: 'chat-2' });
  });

  it('and one that only a newer version took the place of was never answered', async () => {
    const f = await boot();
    await f.personal.upsert(mine('notes', 'Meeting notes'));
    const now = pass();
    await f.offered(idea('Notes, take one', { replaces: 'notes', steps: 'One.' }), now);
    const second = await f.offered(idea('Notes, take two', { replaces: 'notes', steps: 'Two.' }), now);
    await f.answer(second, 'no');
    await f.offered(idea('Notes, take one', { steps: 'One.' }), pass());
  });
});

describe('a suggestion that changes a skill they have', () => {
  const change = (steps: string, title = 'Meeting notes') => idea(title, { replaces: 'notes', steps });
  const withNotes = async () => {
    const f = await boot();
    await f.personal.upsert(mine('notes', 'Meeting notes'));
    return f;
  };

  it('may come again, when its steps are new', async () => {
    const f = await withNotes();
    await f.answer(await f.offered(change('One.'), pass()), 'save');
    await f.answer(await f.offered(change('Two.'), pass()), 'no');
    await f.offered(change('Three.'), pass());
  });

  it('may not, with steps they said no to or let run out', async () => {
    const f = await withNotes();
    await f.answer(await f.offered(change('One.'), pass()), 'no');
    await age(f, await f.offered(change('Two.'), pass()), 31);
    for (const steps of ['1. one', 'TWO']) expect(await f.propose(change(steps), pass())).toEqual(REPEAT);
    expect(await f.propose(change('One.', 'Better notes'), pass())).toEqual(REPEAT);
  });

  it('waits its turn while a card for the same skill is unanswered', async () => {
    const f = await withNotes();
    const waiting = await f.offered(change('One.'), pass());
    expect(await f.propose(change('Two.', 'Better notes'), pass({ agentId: 'fern' }))).toEqual(REPEAT);
    await f.answer(waiting, 'no');
    await f.offered(change('Two.', 'Better notes'), pass({ agentId: 'fern' }));
  });

  it('counts as one of the three', async () => {
    const f = await withNotes();
    for (const title of ['One', 'Two', 'Three']) await f.offered(idea(title), pass());
    expect(await f.propose(change('New.'), pass())).toEqual(ENOUGH);
  });
});

describe('stepsKey', () => {
  it('is the same for the same words, however they are laid out', () => {
    const key = stepsKey('1. Open the sheet.\n2. Add a row.');
    for (const same of ['Open the sheet\nadd a row', '* open **the** sheet\n* add a row', '1) Open the sheet\r\n2) Add a row', 'Ｏpen the sheet. Add a row!']) {
      expect(stepsKey(same), same).toBe(key);
    }
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });
  it('is another for other words, numbers in them included', () => {
    expect(stepsKey('Send 2 copies')).not.toBe(stepsKey('Send 3 copies'));
    expect(stepsKey('文を書く')).not.toBe(stepsKey('文を読む'));
    // Two words that only their vowel signs tell apart.
    expect(stepsKey('दिन')).not.toBe(stepsKey('दीन'));
  });
  it('tells numbers apart by what stands between their digits', () => {
    for (const [one, other] of [['Wait 1.5 hours', 'Wait 15 hours'], ['Read pages 1-5', 'Read page 15'], ['Send 1 000', 'Send 1.000'], ['At 9:30', 'At 930'], ['Cut to 1/2', 'Cut to 12'], ['Pick 1, 2', 'Pick 12']] as const) {
      expect(stepsKey(one), one).not.toBe(stepsKey(other));
    }
    // However it was typed.
    for (const same of ['Read pages 1 - 5', 'Read pages 1–5', 'read pages: 1-5.']) expect(stepsKey(same), same).toBe(stepsKey('Read pages 1-5'));
    expect(stepsKey('Meet at 9\n10 people come')).toBe(stepsKey('Meet at 9 10 people come'));
  });
  it('is nothing for steps without a word in them', () => {
    expect(stepsKey('---\n***')).toBeNull();
  });
});
