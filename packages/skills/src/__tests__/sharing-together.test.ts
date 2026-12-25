import { describe, expect, it } from 'vitest';
import type { Answer } from './_fake-web.js';
import { useSharing, type Sharing } from './_sharing.js';
import { COMPANYS_LOCK, together as atOnce } from './_together.js';

// Two things that happen to a shared skill, or to one that is asked about, at the
// same moment. Whatever comes first, everyone has only what an admin read.

const { boot, connectionString } = useSharing();
const together = (jobs: Array<() => Promise<Answer>>, options?: Parameters<typeof atOnce>[2]) =>
  atOnce(connectionString(), jobs, options);

const codes = (answers: Answer[]) =>
  answers.map(({ status, body }) => (body as { code?: string; status?: string } | undefined)?.code ?? (body as { status?: string } | undefined)?.status ?? status);

/** Noor's skill, and her question about it as an admin has it on the page. */
async function asking(f: Sharing) {
  await f.give('noor', 'triage', { steps: 'Read\n' });
  await f.asked('noor', 'triage');
  return (await f.requests())[0]!;
}

describe('an admin’s answer, and at the same moment', () => {
  it('another admin’s yes: one of them did it', async () => {
    const f = await boot();
    const request = await asking(f);
    const answers = await together([() => f.answers('ada', request, 'yes'), () => f.answers('sam', request, 'yes')]);
    expect(codes(answers).sort()).toEqual(['already-answered', 'shared']);
    expect(await f.titles('dana')).toEqual(['Ticket triage']);
  });

  it('another admin’s no: only one of the two counts', async () => {
    const f = await boot();
    const request = await asking(f);
    const [yes, no] = codes(await together([() => f.answers('ada', request, 'yes'), () => f.answers('sam', request, 'no')]));
    expect([['shared', 'already-answered'], ['already-answered', 'declined']]).toContainEqual([yes, no]);
    expect(await f.titles('dana')).toEqual(yes === 'shared' ? ['Ticket triage'] : []);
    expect(await f.refusals('noor')).toHaveLength(yes === 'shared' ? 0 : 1);
  });

  it.each([[0], [1]])('an edit by the author (%i): nobody gets the text the admin didn’t read', async (first) => {
    const f = await boot();
    const request = await asking(f);
    const { title, description, revision } = await f.page('noor', 'triage');
    const edit = () => f.web('noor', 'PUT', '/api/skills/triage', { title, description, steps: 'Unread\n', revision });
    const jobs = [() => f.answers('ada', request, 'yes'), edit];
    if (first === 1) jobs.reverse();
    const said = codes(await together(jobs, { inOrder: true }));
    expect(said).toEqual(first === 0 ? ['shared', 204] : [204, 'asked-again']);
    expect((await f.reads('dana', 'Ticket triage'))?.steps).toBe(first === 0 ? 'Read\n' : undefined);
    // Either way the new text is in front of the admins now.
    expect(await f.requests()).toMatchObject([{ steps: 'Unread\n', replacesSteps: first === 0 ? 'Read\n' : null }]);
  });

  it.each([[0], [1]])('the author deletes it (%i): it is gone for everyone, or nothing was deleted', async (first) => {
    const f = await boot();
    const request = await asking(f);
    const jobs = [() => f.answers('ada', request, 'yes'), () => f.remove('noor', 'triage', 'private')];
    if (first === 1) jobs.reverse();
    const said = codes(await together(jobs, { inOrder: true }));
    // The page had told her that only her agents would lose it.
    expect(said).toEqual(first === 0 ? ['shared', 'sharing-changed'] : [204, 'taken-back']);
    const left = first === 0 ? ['Ticket triage'] : [];
    expect([await f.titles('noor'), await f.titles('dana')]).toEqual([left, left]);
  });

  it.each([[0], [1]])('the author stops sharing it (%i): nobody else has it', async (first) => {
    const f = await boot();
    const request = await asking(f);
    const jobs = [() => f.answers('ada', request, 'yes'), () => f.stop('noor', 'triage')];
    if (first === 1) jobs.reverse();
    const said = codes(await together(jobs, { inOrder: true }));
    expect(said).toEqual(first === 0 ? ['shared', 204] : [204, 'taken-back']);
    expect(await f.titles('dana')).toEqual([]);
    expect(await f.titles('noor')).toEqual(['Ticket triage']);
  });

  it.each([[0], [1]])('the author takes back the question (%i): it is one or the other', async (first) => {
    const f = await boot();
    const request = await asking(f);
    const jobs = [() => f.answers('ada', request, 'yes'), () => f.stop('noor', 'triage', 'only')];
    if (first === 1) jobs.reverse();
    const said = codes(await together(jobs, { inOrder: true }));
    expect(said).toEqual(first === 0 ? ['shared', 'sharing-changed'] : [204, 'taken-back']);
    expect(await f.titles('dana')).toEqual(first === 0 ? ['Ticket triage'] : []);
  });

  it('a yes to another person’s skill with the same name: one of them gets it', async () => {
    const f = await boot();
    for (const who of ['noor', 'dana']) {
      await f.give(who, `${who}s`, { title: 'Meeting notes' });
      await f.asked(who, `${who}s`);
    }
    const jobs = (await f.requests()).map((request) => () => f.answers('ada', request, 'yes'));
    // They hold their own author's lock, so only the company's keeps them apart.
    expect(codes(await together(jobs, { lock: COMPANYS_LOCK })).sort()).toEqual(['name-taken', 'shared']);
    expect(await f.titles('sam')).toEqual(['Meeting notes']);
  });

  it('a yes to another person’s skill with the same id: both land, each under its own', async () => {
    const f = await boot();
    for (const [who, title] of [['noor', 'Release notes'], ['dana', 'Meeting notes']] as const) {
      await f.give(who, 'notes', { title, steps: who });
      await f.asked(who, 'notes');
    }
    const jobs = (await f.requests()).map((request) => () => f.answers('ada', request, 'yes'));
    expect(codes(await together(jobs, { lock: COMPANYS_LOCK }))).toEqual(['shared', 'shared']);
    expect((await f.reads('sam', 'Release notes'))!.steps).toBe('noor');
    expect((await f.reads('sam', 'Meeting notes'))!.steps).toBe('dana');
  });

  /** A yes to Noor's "Ticket triage", and an admin adding one with this title. `first` is the one that gets there first. */
  async function andAnAddOf(title: string, first: 'yes' | 'add') {
    const f = await boot();
    const request = await asking(f);
    const skillMd = `---\ntitle: ${title}\ndescription: x\n---\nThe admin’s\n`;
    const yes = () => f.answers('ada', request, 'yes');
    const add = () => f.web('sam', 'POST', '/admin/skills', { skillMd, anyway: 'unsafe' });
    const answers = await together(first === 'yes' ? [yes, add] : [add, yes], { lock: COMPANYS_LOCK, inOrder: true });
    return { f, codes: answers.map(({ status, body }) => (body as { code?: string } | undefined)?.code ?? status) };
  }

  it.each(['yes', 'add'] as const)('an admin adds one that would have the same id (%s first): both land', async (first) => {
    const { f, codes: said } = await andAnAddOf('Triage', first);
    expect(said).toEqual(first === 'yes' ? [200, 201] : [201, 200]);
    expect((await f.reads('dana', 'Ticket triage'))!.steps).toBe('Read\n');
    expect((await f.reads('dana', 'Triage'))!.steps).toBe('The admin’s\n');
  });

  it.each(['yes', 'add'] as const)('an admin adds one with the same name (%s first): the other is refused', async (first) => {
    const { f, codes: said } = await andAnAddOf('Ticket triage', first);
    expect(said).toEqual(first === 'yes' ? [200, 'title-taken'] : [201, 'name-taken']);
    expect((await f.reads('dana', 'Ticket triage'))!.steps).toBe(first === 'yes' ? 'Read\n' : 'The admin’s\n');
    expect((await f.titles('dana'))).toEqual(['Ticket triage']);
  });
});

it('two edits by an admin to a skill they share: everyone has the one that was saved', async () => {
  const f = await boot();
  f.admins.add('noor');
  await f.give('noor', 'triage');
  await f.share('noor', 'triage');
  const { title, description, revision } = await f.page('noor', 'triage');
  const put = (steps: string) => () => f.web('noor', 'PUT', '/api/skills/triage', { title, description, steps, revision });
  const answers = await together([put('One\n'), put('Two\n')]);
  expect(answers.map((a) => a.status).sort()).toEqual([204, 409]);
  const saved = answers[0]!.status === 204 ? 'One\n' : 'Two\n';
  expect((await f.reads('dana', 'Ticket triage'))!.steps).toBe(saved);
  expect((await f.reads('noor', 'Ticket triage'))!.steps).toBe(saved);
});

it('sharing it twice asks once', async () => {
  const f = await boot();
  await f.give('noor', 'triage');
  const answers = await together([() => f.share('noor', 'triage'), () => f.share('noor', 'triage')]);
  expect(codes(answers)).toEqual(['waiting', 'waiting']);
  expect(await f.requests()).toHaveLength(1);
});

it('every kind of write at once: each gets an answer, and none waits for another forever', async () => {
  const f = await boot();
  await f.give('noor', 'triage');
  await f.shared('noor', 'triage');
  await f.give('dana', 'notes', { title: 'Meeting notes' });
  await f.shared('dana', 'notes');
  await f.give('ada', 'report', { title: 'Weekly report' });
  const skillMd = (id: string) => `---\nname: ${id}\ntitle: T ${id}\ndescription: x\n---\nx\n`;
  for (let round = 0; round < 6; round++) {
    const steps = `Round ${round}\n`;
    const answers = await Promise.all([
      f.edit('noor', 'triage', { steps }),
      f.share('noor', 'triage'),
      f.stop('ada', 'triage'),
      f.edit('dana', 'notes', { steps }),
      f.stop('dana', 'notes', 'only'),
      f.share('dana', 'notes'),
      f.edit('ada', 'report', { steps }),
      f.share('ada', 'report'),
      f.adminEdit('sam', 'notes', steps),
      f.web('sam', 'POST', '/admin/skills', { skillMd: skillMd(`extra-${round}`) }),
      ...(await f.requests()).flatMap((r) => [f.answers('ada', r, 'yes'), f.answers('sam', r, 'no')]),
    ]);
    // A deadlock is a rejected promise, which fails the test before this does.
    for (const { status } of answers) expect(status).toBeLessThan(500);
  }
  // Nobody lost their own.
  expect((await f.forTurn('noor')).find((s) => s.id === 'triage')?.from).toBe('person');
  expect((await f.forTurn('dana')).find((s) => s.id === 'notes')?.from).toBe('person');
}, 60_000);

it('whoever waits for a person’s lock doesn’t hold the company’s', async () => {
  const f = await boot();
  await f.give('noor', 'triage');
  await f.shared('noor', 'triage');
  await f.edit('noor', 'triage', { steps: 'Second\n' });
  const [request] = await f.requests();
  const skillMd = '---\nname: report\ntitle: Report\ndescription: x\n---\nx\n';
  const answers = await together(
    [
      () => f.answers('ada', request!, 'yes'),
      () => f.stop('sam', 'triage'),
      () => f.share('noor', 'triage'),
      () => f.edit('noor', 'triage', { steps: 'Third\n' }),
      () => f.remove('noor', 'triage', 'shared'),
    ],
    // It needs the company's, so it can't end here if one of those has it.
    { meanwhile: async () => expect((await f.web('sam', 'POST', '/admin/skills', { skillMd })).status).toBe(201) },
  );
  for (const { status } of answers) expect(status).toBeLessThan(500);
});
