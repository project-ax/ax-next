import { describe, expect, it, vi } from 'vitest';
import { createLogger, type PluginError } from '@ax/core';
import pg from 'pg';
import { applyMove, planMove } from '../move-to-shared.js';
import type { SkillPageData, SkillsAnswerOfferOutput } from '../types.js';
import type { Answer } from './_fake-web.js';
import { age, mine, useOffers } from './_skill-offers.js';

// Two things that happen to one person's skills or offers at the same moment.

const { boot, connectionString } = useOffers();

describe('two at once', () => {
  /**
   * Start `jobs` while another connection holds Noor's lock, wait until every one
   * of them is queued for it, and let go. So each has passed whatever it checks
   * before the lock, and only what it does under the lock can keep them apart.
   * `inOrder` starts each one once the one before it is in the queue.
   */
  async function together<T>(jobs: Array<() => Promise<T>>, { inOrder = false } = {}): Promise<T[]> {
    const other = new pg.Client({ connectionString: connectionString() });
    await other.connect();
    try {
      await other.query('BEGIN');
      await other.query(`SELECT pg_advisory_xact_lock(hashtextextended('skills_v1_user_skills:noor', 0))`);
      const queued = (count: number) =>
        vi.waitFor(
          async () => {
            const { rows } = await other.query(`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`);
            expect(rows).toHaveLength(count);
          },
          { timeout: 10_000, interval: 20 },
        );
      const started: Array<Promise<T>> = [];
      for (const job of jobs) {
        const running = job();
        running.catch(() => {});
        started.push(running);
        if (inOrder) await queued(started.length);
      }
      await queued(jobs.length);
      await other.query('COMMIT');
      return await Promise.all(started);
    } finally {
      await other.end();
    }
  }

  it('two answers save once, and the other hears it was answered', async () => {
    const f = await boot();
    const offerId = await f.offered();
    const answers = await together([() => f.answer(offerId, 'save'), () => f.answer(offerId, 'save')]);
    expect(answers.map((a) => a.status).sort()).toEqual(['already-answered', 'saved']);
    expect(await f.titles()).toEqual(['Compare quotes']);
  });

  it('a yes and a no: only one of them counts', async () => {
    const f = await boot();
    const offerId = await f.offered();
    const answers = await together([() => f.answer(offerId, 'save'), () => f.answer(offerId, 'no')]);
    const won = answers.find((a) => a.status !== 'already-answered');
    expect(answers.filter((a) => a.status === 'already-answered')).toHaveLength(1);
    expect(await f.titles()).toEqual(won?.status === 'saved' ? ['Compare quotes'] : []);
  });

  it('two offers with one name, from two chats: one gets it, the other can still be renamed', async () => {
    const f = await boot();
    const a = await f.offered();
    const b = await f.offered({}, { conversationId: 'chat-2' });
    const answers = await together([() => f.answer(a, 'save'), () => f.answer(b, 'save')]);
    expect(answers.map((x) => x.code ?? x.status).sort()).toEqual(['saved', 'title-taken']);
    expect(await f.titles()).toEqual(['Compare quotes']);
    expect(await f.offers()).toHaveLength(1);
  });

  it('two offers whose names make one id both get saved, side by side', async () => {
    const f = await boot();
    const a = await f.offered({ title: 'Compare quotes' });
    const b = await f.offered({ title: 'Compare: quotes' });
    const answers = await together([() => f.answer(a, 'save'), () => f.answer(b, 'save')]);
    expect(answers.map((x) => x.skillId).sort()).toEqual(['compare-quotes', 'compare-quotes-2']);
    expect(await f.titles()).toHaveLength(2);
  });

  it('an offer and an edit on the Skills page can’t both take a name', async () => {
    const f = await boot();
    await f.personal.upsert(mine('notes', 'Meeting notes'));
    const offerId = await f.offered();
    const { description, steps, revision } = (await f.web('noor', 'GET', '/api/skills/notes')).body as SkillPageData;
    const [saved, put] = await together<SkillsAnswerOfferOutput | Answer>([
      () => f.answer(offerId, 'save'),
      () => f.web('noor', 'PUT', '/api/skills/notes', { title: 'Compare quotes', description, steps, revision }),
    ]);
    const outcome = [(saved as SkillsAnswerOfferOutput).status, (put as Answer).status];
    expect([['saved', 409], ['refused', 204]]).toContainEqual(outcome);
    expect((await f.titles()).filter((t) => t === 'Compare quotes')).toHaveLength(1);
  });

  it('a change offered by the agent and one made by the person: the second is refused', async () => {
    const f = await boot();
    await f.personal.upsert(mine('notes', 'Meeting notes'));
    const offerId = await f.offered({ title: 'Meeting notes', steps: 'agent', replaces: 'notes' });
    const { title, description, revision } = (await f.web('noor', 'GET', '/api/skills/notes')).body as SkillPageData;
    const [saved, put] = await together<SkillsAnswerOfferOutput | Answer>([
      () => f.answer(offerId, 'save'),
      () => f.web('noor', 'PUT', '/api/skills/notes', { title, description, steps: 'noor', revision }),
    ]);
    const outcome = [(saved as SkillsAnswerOfferOutput).status, (put as Answer).status];
    expect([['saved', 409], ['refused', 204]]).toContainEqual(outcome);
    expect((await f.personal.get('noor', 'notes'))?.bodyMd).toBe(outcome[0] === 'saved' ? 'agent' : 'noor');
  });

  it('every other write of their skills waits its turn too', async () => {
    const f = await boot();
    await f.personal.upsert(mine('notes', 'Meeting notes'));
    await f.personal.upsert(mine('old', 'Old'));
    const offerId = await f.offered();
    await together<unknown>([
      () => f.answer(offerId, 'save'),
      () => f.personal.upsert(mine('new', 'New')),
      () => f.personal.delete('noor', 'old'),
      () => f.personal.deleteWithShared('noor', 'notes'),
    ]);
    expect((await f.titles()).sort()).toEqual(['Compare quotes', 'New']);
  });

  it('an offer and an old draft that moves can’t both take a name', async () => {
    const f = await boot();
    const now = new Date();
    await f.db
      .insertInto('skills_v1_authored')
      .values({ owner_user_id: 'noor', agent_id: 'fern', skill_id: 'quotes', description: 'Old', manifest_yaml: 'name: quotes\ntitle: Compare quotes\ndescription: Old\nversion: 1\n', body_md: 'old', origin: 'authored', status: 'active', scan_verdict: null, bundle_tree_sha: null, created_at: now, updated_at: now })
      .execute();
    const plan = await planMove(f.db, []);
    const offerId = await f.offered();
    const [saved, moved] = await together<unknown>([
      () => f.answer(offerId, 'save'),
      () => applyMove(f.db, createLogger({ reqId: 'move', writer: () => {} }), plan),
    ]);
    expect([['saved', 0], ['refused', 1]]).toContainEqual([
      (saved as SkillsAnswerOfferOutput).status,
      (moved as { skillsMoved: number }).skillsMoved,
    ]);
    expect((await f.titles()).filter((t) => t === 'Compare quotes')).toHaveLength(1);
  });

  it('two offers of the agent’s own accord: one', async () => {
    const f = await boot();
    const outs = await together([
      () => f.propose({ title: 'One', asked: false }),
      () => f.propose({ title: 'Two', asked: false }),
    ]);
    expect(outs.map((o) => o.status).sort()).toEqual(['offered', 'refused']);
    expect(await f.offers()).toHaveLength(1);
  });

  it('the same skill offered twice: one card', async () => {
    const f = await boot();
    const outs = await together([() => f.propose(), () => f.propose()]);
    expect(outs.map((o) => o.status)).toEqual(['offered', 'offered']);
    expect(await f.offers()).toHaveLength(1);
  });

  it.each([
    ['first', 1],
    ['second', 0],
  ])('a card that changes a skill, offered %s, and one with its name that doesn’t say so: one card, and it changes the skill', async (_when, other) => {
    const f = await boot();
    await f.personal.upsert(mine('notes', 'Meeting notes'));
    const jobs = [() => f.propose({ title: 'Better notes', replaces: 'notes' })];
    jobs.splice(other, 0, () => f.propose({ title: 'Better notes' }));
    const outs = await together(jobs, { inOrder: true });
    expect(outs[1 - other]).toMatchObject({ status: 'offered' });
    expect(await f.offers()).toMatchObject([{ replaces: 'notes' }]);
    // The one that came second heard to offer it again, and that works.
    if (other === 1) expect(outs[1]).toEqual({ status: 'refused', reason: 'Another version of this skill was offered just now. Offer yours again.' });
    const offerId = await f.offered({ title: 'Better notes' });
    expect(await f.answer(offerId, 'save')).toEqual({ status: 'saved', skillId: 'notes' });
  });

  it('an answer and a newer version: never the text the person didn’t see', async () => {
    const f = await boot();
    const files = [{ path: 'a.md', contents: 'seen' }];
    const offerId = await f.offered({ steps: 'seen', files });
    const [answered] = await together<unknown>([
      () => f.answer(offerId, 'save').catch((err: PluginError) => err.code),
      () => f.propose({ steps: 'unseen', files: [{ path: 'a.md', contents: 'unseen' }] }),
    ]);
    if (answered === 'not-found') expect(await f.forTurn()).toEqual([]);
    else expect(await f.personal.get('noor', 'compare-quotes')).toMatchObject({ bodyMd: 'seen', files });
  });

  it('an offer that ran out and is in use elsewhere holds nobody up, and goes the next time', async () => {
    const f = await boot();
    const offerId = await f.offered({ asked: false });
    await age(f, offerId, 31);
    const other = new pg.Client({ connectionString: connectionString() });
    await other.connect();
    try {
      await other.query('BEGIN');
      await other.query('SELECT 1 FROM skills_v1_offers WHERE offer_id = $1 FOR UPDATE', [offerId]);
      expect(await f.offers('dana')).toEqual([]);
      await f.offered({}, { userId: 'dana' });
      await other.query('ROLLBACK');
    } finally {
      await other.end();
    }
    const status = () => f.db.selectFrom('skills_v1_offers').select('status').where('offer_id', '=', offerId).executeTakeFirst();
    expect(await status()).toEqual({ status: 'waiting' });
    await f.offers('dana');
    expect(await status()).toEqual({ status: 'expired' });
  });
});
