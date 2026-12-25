import { describe, expect, it } from 'vitest';
import { createValidatorSkillPlugin } from '@ax/validator-skill';
import { age, mine, NOT_FOUND, useOffers, type Fixture } from './_skill-offers.js';

const { boot } = useOffers();

describe('/api/skill-offers', () => {
  const send = (f: Fixture, who: string | null, offerId: string, body: unknown) =>
    f.web(who, 'POST', `/api/skill-offers/${encodeURIComponent(offerId)}`, body);

  it('needs someone signed in', async () => {
    const f = await boot();
    const offerId = await f.offered();
    expect((await f.web(null, 'GET', '/api/skill-offers')).status).toBe(401);
    expect((await send(f, null, offerId, { answer: 'save' })).status).toBe(401);
    expect(await f.offers()).toHaveLength(1);
  });

  it('lists yours, newest first, and saves or drops one', async () => {
    const f = await boot();
    const one = await f.offered({ title: 'One' });
    await age(f, one, 1);
    const two = await f.offered({ title: 'Two' });
    expect(await f.web('noor', 'GET', '/api/skill-offers')).toEqual({ status: 200, body: { offers: await f.offers() } });
    expect((await f.offers()).map((o) => o.title)).toEqual(['Two', 'One']);
    expect(await f.web('dana', 'GET', '/api/skill-offers')).toEqual({ status: 200, body: { offers: [] } });

    expect(await send(f, 'noor', one, { answer: 'save' })).toEqual({ status: 200, body: { status: 'saved', skillId: 'one' } });
    expect(await send(f, 'noor', two, { answer: 'no' })).toEqual({ status: 200, body: { status: 'declined' } });
    for (const id of [one, two]) {
      expect(await send(f, 'noor', id, { answer: 'save' })).toEqual({
        status: 409,
        body: { error: 'This was answered somewhere else.', code: 'already-answered' },
      });
    }
    expect(await f.titles()).toEqual(['One']);
  });

  it('answers 404 to someone else’s, an unknown one and an expired one alike', async () => {
    const f = await boot();
    const offerId = await f.offered({ asked: false });
    for (const answer of ['save', 'no']) {
      expect(await send(f, 'dana', offerId, { answer })).toEqual(NOT_FOUND);
      expect(await send(f, 'noor', '2f1c5a52-6d0f-4c55-9d1b-0a3a5f6f7f10', { answer })).toEqual(NOT_FOUND);
      expect(await send(f, 'noor', 'x\0', { answer })).toEqual(NOT_FOUND);
    }
    await age(f, offerId, 31);
    expect(await send(f, 'noor', offerId, { answer: 'save' })).toEqual(NOT_FOUND);
    expect(await f.forTurn()).toEqual([]);
  });

  it.each([
    {},
    { answer: 'maybe' },
    { answer: 'save', title: 'x' },
    { answer: 'save', edit: { title: 'x' } },
    { answer: 'save', edit: { title: 'x', description: 'x', steps: 'x', files: [] } },
    { answer: 'save', anyway: 'yes' },
    { answer: 'save', ownerUserId: 'noor' },
    [],
    'save',
  ])('refuses %j', async (body) => {
    const f = await boot();
    const offerId = await f.offered();
    expect(await send(f, 'noor', offerId, body)).toEqual({
      status: 400,
      body: { error: 'We couldn’t read that. Please try again.', code: 'invalid-payload' },
    });
    expect(await f.offers()).toHaveLength(1);
  });

  it('refuses a save in the codes, words and statuses of the Skills page', async () => {
    const f = await boot({ plugins: [createValidatorSkillPlugin()] });
    await f.personal.upsert(mine('taken', 'Taken'));
    await f.personal.upsert(mine('notes', 'Meeting notes'));
    const offerId = await f.offered();
    const text = { title: 'Quotes', description: 'Compare them.', steps: 'My way.' };
    const save = (edit: Partial<typeof text>, more = {}) => send(f, 'noor', offerId, { answer: 'save', edit: { ...text, ...edit }, ...more });

    expect(await save({ title: '' })).toEqual({ status: 400, body: { error: 'Give it a name of up to 60 characters, on one line.', code: 'invalid-title' } });
    expect(await save({ description: '' })).toEqual({ status: 400, body: { error: 'Say what it’s for, in up to 240 characters.', code: 'invalid-description' } });
    expect(await save({ steps: '' })).toEqual({ status: 400, body: { error: 'Write how it’s done, in up to 500,000 characters.', code: 'invalid-steps' } });
    expect(await save({ title: 'taken' })).toEqual({ status: 409, body: { error: 'You already have a skill called “Taken”.', code: 'title-taken' } });
    const steps = 'Send the customer a password reset link.';
    expect(await save({ steps })).toEqual({
      status: 422,
      body: { error: 'Check this before you save. It seems to send a password or key somewhere.', code: 'unsafe' },
    });

    const change = await f.offered({ title: 'Meeting notes', replaces: 'notes' });
    await f.personal.delete('noor', 'notes');
    expect(await send(f, 'noor', change, { answer: 'save' })).toEqual({
      status: 409,
      body: { error: 'This skill changed after your agent wrote this.', code: 'changed' },
    });

    expect(await save({ steps }, { anyway: 'unsafe' })).toEqual({ status: 200, body: { status: 'saved', skillId: 'quotes' } });
  });

  it('takes the longest steps in any script, and no more', async () => {
    const f = await boot();
    const offerId = await f.offered();
    const edit = { title: 'Long', description: 'Long', steps: '語'.repeat(512 * 1024) };
    expect((await send(f, 'noor', offerId, { answer: 'save', edit: { ...edit, steps: `${edit.steps}語` } })).body).toMatchObject({ code: 'invalid-steps' });
    expect((await send(f, 'noor', offerId, { answer: 'save', edit: { ...edit, steps: edit.steps.repeat(2) } })).status).toBe(413);
    expect((await send(f, 'noor', offerId, { answer: 'save', edit })).status).toBe(200);
  });

  it('shows none, and saves none, once people can’t teach skills here', async () => {
    const before = await boot();
    const offerId = await before.offered();
    const row = await before.db.selectFrom('skills_v1_offers').selectAll().executeTakeFirstOrThrow();
    const f = await boot({ allowUserInstalledSkills: false });
    expect(row.offer_id).toBe(offerId);
    expect(await f.web('noor', 'GET', '/api/skill-offers')).toEqual({ status: 200, body: { offers: [] } });
    expect(await send(f, 'noor', offerId, { answer: 'save' })).toEqual({ status: 403, body: { error: 'forbidden' } });
    expect(await f.forTurn()).toEqual([]);
    expect(await send(f, 'noor', offerId, { answer: 'no' })).toEqual({ status: 200, body: { status: 'declined' } });
  });
});
