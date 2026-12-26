import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { collectBundleRefs } from '../blob-refs-store.js';
import { runSkillsMigration } from '../migrations.js';
import type { BundleFile } from '../types.js';
import { askedLongAgo, useSharing, type Given, type Sharing } from './_sharing.js';
import { together } from './_together.js';

// Skills that everyone has from before sharing worked this way. A yes in the old
// queue deleted the author's own copy, so everyone's is the only one there is. Who
// takes it from everyone is told that its author keeps it, and that has to be so.

const { boot, connectionString } = useSharing();

const DONE = { status: 204, body: undefined };
const FILES: BundleFile[] = [{ path: 'form.md', contents: 'Fill this in.\n' }];

const asWas = { title: 'Ticket triage', steps: 'The old steps.\n', extra: 'connectors:\n  - linear\nlicense: MIT\n', files: FILES };

/** Everyone has `who`'s skill, and `who` has no copy: the rows as a yes in the old queue left them. */
async function fromBefore(f: Sharing, who = 'noor', id = 'triage', skill: Given = asWas): Promise<void> {
  const { title = 'Ticket triage', description = 'Sort new tickets.', steps = 'The old steps.\n', extra = '', files = [] } = skill;
  const requestId = await askedLongAgo(f, who, id, skill);
  await f.company.upsert({
    id,
    description,
    manifestYaml: `name: ${id}\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\nversion: 1\n${extra}`,
    bodyMd: steps,
    version: 1,
    files,
  });
  await f.db
    .updateTable('skills_v1_catalog_requests')
    .set({ status: 'admitted', decided_at: new Date(), decided_by_user_id: 'ada' })
    .where('request_id', '=', requestId)
    .execute();
  await runSkillsMigration(f.db);
  expect(await own(f, who)).toEqual([]);
}

const own = async (f: Sharing, who: string) =>
  (await f.db.selectFrom('skills_v1_user_skills').select('skill_id').where('owner_user_id', '=', who).orderBy('skill_id').execute()).map(
    (r) => r.skill_id,
  );

const adminRemoves = (f: Sharing, id: string) => f.web('ada', 'DELETE', `/admin/skills/${id}`);

describe('who takes it from everyone', () => {
  const ways: Array<[string, (f: Sharing) => Promise<unknown>]> = [
    ['its author', (f) => f.stop('noor', 'triage')],
    ['an admin', (f) => f.stop('ada', 'triage')],
    ['an admin who deletes it in Admin › Skills', (f) => adminRemoves(f, 'triage')],
  ];

  // Then the only pointer to them moves from the company's table to the person's.
  it.each(ways)('%s: a sweep that is looking right then never takes the files for nobody’s', async (_who, take) => {
    const f = await boot();
    await fromBefore(f);
    const { bundle_tree_sha: files } = await f.db.selectFrom('skills_v1_skills').select('bundle_tree_sha').executeTakeFirstOrThrow();
    const other = new pg.Client({ connectionString: connectionString() });
    await other.connect();
    try {
      // A table that taking it from everyone has nothing to do with: only the sweep waits here.
      await other.query('BEGIN');
      await other.query('LOCK TABLE skills_v1_authored IN ACCESS EXCLUSIVE MODE');
      const held = collectBundleRefs(f.db, [files!]);
      await vi.waitFor(
        async () => {
          const { rows } = await other.query(`SELECT 1 FROM pg_locks WHERE relation = 'skills_v1_authored'::regclass AND NOT granted`);
          expect(rows).toHaveLength(1);
        },
        { timeout: 10_000, interval: 20 },
      );
      expect(await take(f)).toEqual(DONE);
      await other.query('COMMIT');
      expect(await held).toEqual([{ sha256: files, userIds: ['noor'] }]);
    } finally {
      await other.end();
    }
  });

  it.each(ways)('%s: the author keeps the text and the files that everyone had, as their own', async (_who, take) => {
    const f = await boot();
    await fromBefore(f);
    // What an admin made of it since is all there is, too.
    expect(await f.adminEdit('ada', 'triage', 'The admin’s steps.\n')).toMatchObject({ status: 200 });
    // They have no copy of their own, and are told all the same that they keep it.
    const share = { state: 'shared', nameTaken: null };
    expect(await f.page('noor', 'triage')).toMatchObject({ mine: false, share });
    expect((await f.page('noor', 'triage')).share).toEqual(share);
    expect((await f.page('ada', 'triage')).share).toEqual({ ...share, keptBy: 'author' });
    expect((await f.page('dana', 'triage')).share).toBeNull();
    const before = (await f.reads('noor', 'Ticket triage'))!;
    expect(before).toMatchObject({ steps: 'The admin’s steps.\n', files: FILES });

    expect(await take(f)).toEqual(DONE);
    expect(await f.titles('sam')).toEqual([]);
    expect(await f.titles('noor')).toEqual(['Ticket triage']);
    expect(await f.reads('noor', 'Ticket triage')).toEqual(before);
    expect(await f.page('noor', 'triage')).toMatchObject({ mine: true, sharing: 'private', share: { state: 'private' } });

    // And from here on it is like any other of theirs.
    expect(await f.edit('noor', 'triage', { steps: 'Better.\n' })).toEqual(DONE);
    await f.shared('noor', 'triage');
    expect((await f.reads('sam', 'Ticket triage'))!.steps).toBe('Better.\n');
    expect(await f.stop('noor', 'triage')).toEqual(DONE);
    expect(await own(f, 'noor')).toEqual(['triage']);
    expect((await f.reads('noor', 'Ticket triage'))!.steps).toBe('Better.\n');
  });

  it.each(ways)('%s: an author who has a copy keeps that one, whatever it is called by now, and gets no other', async (_who, take) => {
    const f = await boot();
    await f.give('noor', 'triage', { steps: 'First\n' });
    await f.shared('noor', 'triage');
    expect(await f.edit('noor', 'triage', { title: 'Inbox triage', steps: 'Second\n' })).toEqual(DONE);
    expect(await take(f)).toEqual(DONE);
    expect(await f.titles('sam')).toEqual([]);
    expect(await own(f, 'noor')).toEqual(['triage']);
    expect((await f.reads('noor', 'Inbox triage'))!.steps).toBe('Second\n');
  });

  it.each(ways)('%s: with a newer version of it from after the yes, the author keeps that', async (_who, take) => {
    const f = await boot();
    await fromBefore(f);
    await f.give('noor', 'triage', { steps: 'Newer\n' });
    expect(await take(f)).toEqual(DONE);
    expect(await own(f, 'noor')).toEqual(['triage']);
    expect((await f.reads('noor', 'Ticket triage'))!.steps).toBe('Newer\n');
  });

  it('two at once leave one copy', async () => {
    const f = await boot();
    for (let round = 0; round < 5; round++) {
      await fromBefore(f);
      await together<unknown>(connectionString(), [() => f.stop('noor', 'triage'), () => f.stop('ada', 'triage'), () => adminRemoves(f, 'triage')]);
      expect(await f.titles('sam')).toEqual([]);
      expect(await own(f, 'noor')).toEqual(['triage']);
      expect((await f.reads('noor', 'Ticket triage'))!.steps).toBe('The old steps.\n');
      await f.db.deleteFrom('skills_v1_user_skills').execute();
      await f.db.deleteFrom('skills_v1_catalog_requests').execute();
    }
  });
});

describe('an author who has something else by now', () => {
  it('another skill with that name: they can tell the two apart', async () => {
    const f = await boot();
    await fromBefore(f);
    await f.give('noor', 'mine', { title: 'ticket  triage', steps: 'Hers\n' });
    expect(await f.stop('ada', 'triage')).toEqual(DONE);
    expect(await f.titles('noor')).toEqual(['ticket  triage', 'Ticket triage (company)']);
    expect(await own(f, 'noor')).toEqual(['mine', 'triage']);
    expect(await f.reads('noor', 'Ticket triage (company)')).toMatchObject({ steps: 'The old steps.\n', files: FILES });
    // With what nobody is shown of it, and works with what it did.
    const { manifest_yaml } = await f.db
      .selectFrom('skills_v1_user_skills')
      .select('manifest_yaml')
      .where('skill_id', '=', 'triage')
      .executeTakeFirstOrThrow();
    expect(manifest_yaml).toContain('license: MIT');
    expect((await f.forTurn('noor')).find((s) => s.id === 'triage')?.connectors).toEqual(['linear']);
    expect((await f.reads('noor', 'ticket  triage'))!.steps).toBe('Hers\n');
  });

  it('that name is taken as well', async () => {
    const f = await boot();
    await fromBefore(f);
    await f.give('noor', 'mine');
    await f.give('noor', 'other', { title: 'Ticket triage (company)' });
    expect(await f.stop('noor', 'triage')).toEqual(DONE);
    expect(await f.titles('noor')).toEqual(['Ticket triage', 'Ticket triage (2)', 'Ticket triage (company)']);
  });

  it('another skill with that id: both stay, whoever takes it from everyone', async () => {
    const f = await boot();
    for (const take of [() => f.stop('noor', 'triage'), () => adminRemoves(f, 'triage')]) {
      await fromBefore(f);
      await f.give('noor', 'triage', { title: 'My own list', steps: 'Hers\n' });
      expect(await take()).toEqual(DONE);
      expect(await f.titles('sam')).toEqual([]);
      expect(await own(f, 'noor')).toEqual(['ticket-triage', 'triage']);
      expect((await f.reads('noor', 'My own list'))!.steps).toBe('Hers\n');
      expect((await f.reads('noor', 'Ticket triage'))!.steps).toBe('The old steps.\n');
      await f.db.deleteFrom('skills_v1_user_skills').execute();
      await f.db.deleteFrom('skills_v1_catalog_requests').execute();
    }
  });

  it('one with that id that nobody can read any more: it stays as it is, and they get theirs', async () => {
    const f = await boot();
    await fromBefore(f);
    await f.give('noor', 'triage');
    await f.db.updateTable('skills_v1_user_skills').set({ manifest_yaml: 'name: [' }).execute();
    expect(await f.stop('noor', 'triage')).toEqual(DONE);
    expect(await own(f, 'noor')).toEqual(['ticket-triage', 'triage']);
    expect((await f.reads('noor', 'Ticket triage'))!.steps).toBe('The old steps.\n');
  });

  it('an id that is AX’s own by now is nobody’s', async () => {
    const f = await boot();
    await fromBefore(f);
    // How the move to shared skills renames one of the company's.
    await f.db.updateTable('skills_v1_skills').set({ author_skill_id: 'ax-triage' }).execute();
    expect(await f.stop('noor', 'triage')).toEqual(DONE);
    expect(await own(f, 'noor')).toEqual(['ticket-triage']);
    expect(await f.titles('noor')).toEqual(['Ticket triage']);
  });
});

describe('an author who left', () => {
  it('keeps nothing, and the page says so before anyone presses', async () => {
    const f = await boot();
    await fromBefore(f);
    f.people.delete('noor');
    expect((await f.page('ada', 'triage')).share).toEqual({ state: 'shared', nameTaken: null, keptBy: 'nobody' });
    expect(await f.stop('ada', 'triage')).toEqual(DONE);
    expect(await own(f, 'noor')).toEqual([]);
    await fromBefore(f, 'noor', 'report', { title: 'Report' });
    expect(await adminRemoves(f, 'report')).toEqual(DONE);
    expect(await own(f, 'noor')).toEqual([]);
  });

  it('is somebody auth says isn’t there: when it can’t say, they are taken to be, and keep it', async () => {
    const f = await boot({
      services: {
        'auth:get-user': async () => {
          throw new Error('down');
        },
      },
    });
    await fromBefore(f);
    expect((await f.page('ada', 'triage')).share).toEqual({ state: 'shared', nameTaken: null, keptBy: 'author' });
    expect(await f.stop('ada', 'triage')).toEqual(DONE);
    expect(await own(f, 'noor')).toEqual(['triage']);
  });
});

describe('Admin › Skills', () => {
  it('deleting one there puts away what its author was told about it, as stopping does', async () => {
    const f = await boot();
    await f.give('noor', 'triage');
    await f.shared('noor', 'triage');
    await f.edit('noor', 'triage', { steps: 'Second\n' });
    await f.give('noor', 'report', { title: 'Report' });
    await f.asked('noor', 'report');
    for (const request of await f.requests()) await f.answers('ada', request, 'no');
    expect((await f.refusals('noor')).map((r) => r.title).sort()).toEqual(['Report', 'Ticket triage']);
    expect(await adminRemoves(f, 'triage')).toEqual(DONE);
    // The other one is about a skill nobody deleted.
    expect((await f.refusals('noor')).map((r) => r.title)).toEqual(['Report']);
  });

  it('deleting one there takes back the change its author asked for, as stopping does', async () => {
    const f = await boot();
    await f.give('noor', 'triage');
    await f.shared('noor', 'triage');
    await f.edit('noor', 'triage', { steps: 'Second\n' });
    await f.give('noor', 'report', { title: 'Report' });
    await f.asked('noor', 'report');
    expect((await f.requests()).map((r) => r.title).sort()).toEqual(['Report', 'Ticket triage']);
    expect(await adminRemoves(f, 'triage')).toEqual(DONE);
    // The other one is about a skill nobody deleted.
    expect((await f.requests()).map((r) => r.title)).toEqual(['Report']);
    expect((await f.page('noor', 'triage')).share).toEqual({ state: 'private', nameTaken: null });
    expect((await f.reads('noor', 'Ticket triage'))!.steps).toBe('Second\n');
  });

  it('goes by whose it is once nobody can change that any more', async () => {
    let meanwhile = async () => {};
    const f = await boot({
      services: {
        // Noor has left. While that is looked up, the skill becomes Sam's.
        'auth:get-user': async (_ctx, input) => {
          const { userId } = input as { userId: string };
          if (userId !== 'noor') return { id: userId, displayName: userId, isAdmin: userId === 'ada' };
          await meanwhile();
          return null;
        },
      },
    });
    await fromBefore(f);
    meanwhile = async () => void (await f.db.updateTable('skills_v1_skills').set({ author_user_id: 'sam' }).execute());
    expect(await adminRemoves(f, 'triage')).toEqual(DONE);
    expect(await own(f, 'sam')).toEqual(['triage']);
    expect(await own(f, 'noor')).toEqual([]);
  });

  it('one nobody shared goes, and one nobody can read', async () => {
    const f = await boot();
    for (const [id, manifestYaml] of [['ours', 'name: ours\ntitle: Ours\ndescription: Ours.\nversion: 1\n'], ['broken', 'name: [']] as const) {
      await f.company.upsert({ id, description: 'Ours.', manifestYaml, bodyMd: 'Ours\n', version: 1 });
      expect(await adminRemoves(f, id)).toEqual(DONE);
    }
    expect(await f.db.selectFrom('skills_v1_skills').selectAll().execute()).toEqual([]);
    expect(await f.db.selectFrom('skills_v1_user_skills').selectAll().execute()).toEqual([]);
    // Nor is one that is gone already a mistake.
    expect((await adminRemoves(f, 'ours')).status).toBe(204);
  });
});
