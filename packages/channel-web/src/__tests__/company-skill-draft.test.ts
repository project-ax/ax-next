import { describe, expect, it } from 'vitest';
import type { CompanySkill } from '@ax/skills';
import { compare, draftOf, isReadable, isWhatEveryoneHas, NEW_SKILL, onTopOf, rawTextOf, skillMdOf, storedText, withFields, type Draft } from '@/lib/company-skill-draft';

const REST = 'spec: 1.0\nsheetId: 12345678901234567890\nsince: 2024-01-01\nlicense: MIT\n';
const skill = (more: Partial<CompanySkill> = {}): CompanySkill => ({
  id: 'ticket-triage',
  title: 'Ticket triage',
  description: 'Sort new tickets.',
  bodyMd: 'Read it.\n',
  manifestYaml: `name: ticket-triage\ntitle: Ticket triage\ndescription: Sort new tickets.\n${REST}`,
  connectors: [],
  files: [{ path: 'form.md', contents: 'Fill this in.\n' }],
  version: 0,
  defaultAttached: false,
  updatedAt: '2026-12-25T00:00:00.000Z',
  scope: 'global',
  revision: 'one',
  author: null,
  ...more,
});
const old = (manifestYaml: string) => skill({ id: 'weekly-report', title: 'Weekly report', manifestYaml });
const ID = 'ticket-triage';
const raw = (text: string): Draft => ({ ...NEW_SKILL, raw: text });

describe('what a save sends', () => {
  it('of a skill nobody touched is the skill, to the letter', () => {
    for (const s of [skill(), old('name: weekly-report\n# By hand.\ndescription: Sort new tickets.\n')]) {
      expect(skillMdOf(draftOf(s), s.id)).toBe(storedText(s));
    }
  });

  it('has the changed fields in it, and the rest as it was', () => {
    const changed = { ...draftOf(skill()), title: ' Phone triage ', connectors: ['help-desk'], steps: 'Pick up.' };
    expect(skillMdOf(changed, ID)).toBe(
      `---\nname: ticket-triage\ntitle: Phone triage\ndescription: Sort new tickets.\n${REST}connectors:\n  - help-desk\n---\nPick up.`,
    );
  });

  it('of a new skill has its name and no id', () => {
    const md = skillMdOf({ ...NEW_SKILL, title: '1: “yes”', description: 'no', steps: 'x' }, null);
    expect(md).toBe('---\ntitle: \'1: “yes”\'\ndescription: \'no\'\n---\nx');
  });

  it.each([
    ['says none', 'name: weekly-report\ndescription: Sort new tickets.\n', false],
    ['says one that won’t do', `name: weekly-report\ntitle: ${'x'.repeat(80)}\ndescription: Sort new tickets.\n`, true],
    ['can’t be read', 'name: [', false],
  ])('names an old skill whose manifest %s only when it has to', (_what, manifestYaml, isNamed) => {
    const s = old(manifestYaml);
    const md = skillMdOf({ ...draftOf(s), steps: 'New.' }, s.id);
    expect(md.includes('title: Weekly report\n')).toBe(isNamed);
    expect(md).toContain('name: weekly-report\n');
    expect(skillMdOf({ ...draftOf(s), title: 'Friday report' }, s.id)).toContain('title: Friday report\n');
  });

  it('of one that can’t be read is a new manifest with what we do know', () => {
    const s = old('name: weekly-report\ndescription: x\nallowedHosts: [a.example]\n');
    expect([isReadable(s), isReadable(skill())]).toEqual([false, true]);
    expect(skillMdOf(draftOf(s), s.id)).toBe('---\nname: weekly-report\ndescription: Sort new tickets.\n---\nRead it.\n');
  });
});

describe('the raw text to edit', () => {
  const STORED = 'name: weekly-report\n# From before.\ndescription: x\nallowedHosts: [a.example]\nconnectors: [help-desk]';
  const broken = (manifestYaml = STORED) => ({ ...old(manifestYaml), connectors: [] });

  it('is what a save sends', () => {
    const typed = { ...draftOf(skill()), title: 'Phone triage' };
    expect(rawTextOf(typed, skill(), ID)).toBe(skillMdOf(typed, ID));
    const isNew = { ...NEW_SKILL, title: 'Phone triage' };
    expect(rawTextOf(isNew, null, null)).toBe(skillMdOf(isNew, null));
  });

  it('of one that can’t be read is all that is stored, with the steps they typed', () => {
    const s = broken();
    expect(rawTextOf(draftOf(s), s, s.id)).toBe(storedText(s));
    // Also when they picked a connector and took it away again.
    expect(rawTextOf({ ...draftOf(s), steps: 'New.', connectors: [] }, s, s.id)).toBe(`---\n${STORED}\n---\nNew.`);
  });

  it('has the other fields they typed in it too, wherever they can go', () => {
    const s = broken();
    const typed = { ...draftOf(s), title: 'Friday report ', description: 'Sort.' };
    expect(rawTextOf(typed, s, s.id)).toBe(
      '---\nname: weekly-report\ndescription: Sort.\nallowedHosts:\n  - a.example\nconnectors:\n  - help-desk\ntitle: Friday report\n---\nRead it.\n',
    );
    for (const nothingToPutItIn of ['name: "x', 'just words', '- a\n- b', '']) {
      const b = broken(nothingToPutItIn);
      expect(rawTextOf({ ...draftOf(b), title: 'Friday report' }, b, b.id)).toBe(storedText(b));
    }
  });

  it('of one they have put right there is that, and not what is stored', () => {
    const s = broken();
    const right = { ...draftOf(s), raw: '---\nname: weekly-report\ndescription: Sort.\nlicense: MIT\n---\nNew.' };
    const back = withFields(right, s.id) as Draft;
    expect(rawTextOf(back, s, s.id)).toBe(right.raw);
  });
});

describe('the fields, from the raw text', () => {
  it('are what they were, whatever else is in there', () => {
    const d = draftOf(skill({ connectors: ['help-desk'], manifestYaml: `name: ticket-triage\ntitle: Ticket triage\ndescription: Sort new tickets.\nconnectors: [help-desk]\n${REST}` }));
    expect(withFields({ ...d, raw: skillMdOf(d, ID) }, ID)).toEqual(d);
    // As it is stored, without a new line at its end.
    const stored = draftOf(skill({ connectors: ['help-desk'], manifestYaml: d.manifestYaml.trimEnd() }));
    expect(withFields({ ...stored, raw: skillMdOf(stored, ID) }, ID)).toEqual(stored);
  });

  it.each([
    ['its title', 'title: Ticket triage\n', 'Ticket triage'],
    ['a title that won’t do, to be put right', `title: ${'x'.repeat(61)}\n`, 'x'.repeat(61)],
    ['its id in words', 'name: phone-triage\n', 'Phone triage'],
    ['nothing', 'license: MIT\n', ''],
  ])('of a new skill: its name is %s', (_what, lines, title) => {
    expect(withFields(raw(`---\n${lines}description: Sort.\n---\nRead it.`), null)).toMatchObject({ title, description: 'Sort.', steps: 'Read it.', raw: null });
  });

  it('never change the id of a skill', () => {
    const back = withFields({ ...draftOf(skill()), raw: '---\nname: other\ntitle: Other\ndescription: x\n---\ny' }, ID) as Draft;
    expect(skillMdOf(back, ID)).toContain('name: ticket-triage\n');
  });

  it.each([
    ['no fence', 'no-fence'],
    ['---\n---\ny', 'no-fence'],
    ['---\n\n---\ny', 'invalid-manifest'],
    ['---\njust words\n---\ny', 'invalid-manifest'],
    ['---\ntitle: "x\n---\ny', 'invalid-yaml'],
    ['---\ntitle: X\ndescription: Sort tickets: urgent first\n---\ny', 'invalid-yaml'],
    ['---\ntitle: No description\n---\ny', 'invalid-description'],
    [`---\ntitle: X\ndescription: ${'x'.repeat(300)}\n---\ny`, 'invalid-description'],
    ['---\ntitle: X\ndescription: x\nversion: 1.5\n---\ny', 'invalid-version'],
    ['---\ntitle: X\ndescription: x\nconnectors: Help desk\n---\ny', 'invalid-connector'],
    ['---\ntitle: X\ndescription: x\ntoken: abc\n---\ny', 'inline-secret-forbidden'],
    ['---\ntitle: X\ndescription: x\nallowedHosts: [a.example]\n---\ny', 'capability-block-forbidden'],
    ['---\ntitle: X\ndescription: x\nsourceUrl: http://a.example\n---\ny', 'bad-link'],
  ])('can’t be had from %j, and we know why: %s', (text, why) => {
    expect(withFields(raw(text), null)).toBe(why);
    expect(withFields(raw(text), ID)).toBe(why);
    // With an id that would do, too.
    expect(withFields(raw(text.replace('---\ntitle: X\n', '---\nname: x\ntitle: X\n')), ID)).toBe(why);
  });
});

describe('once somebody else has saved it too', () => {
  const nameOf = (id: string) => (id === 'help-desk' ? 'Help desk' : id);
  const theirs = skill({
    title: 'Triage',
    bodyMd: 'Theirs.\n',
    manifestYaml: 'name: ticket-triage\ntitle: Triage\ndescription: Sort new tickets.\nlicense: Apache-2.0\nconnectors:\n  - help-desk\n',
    connectors: ['help-desk'],
    files: [{ path: 'form.md', contents: 'Theirs.\n' }, { path: 'extra.md', contents: 'x' }, { path: 'same.md', contents: 's' }],
    revision: 'two',
  });

  it('what the page has no field for is theirs, and everything else is there to compare', () => {
    const files = [{ path: ' new.md', contents: 'n' }, { path: 'form.md', contents: 'Mine.\n' }, { path: 'same.md', contents: 's' }];
    const mine = onTopOf(theirs, { ...draftOf(skill()), steps: 'Mine.\n', files }, skill());
    expect(skillMdOf(mine, ID)).toBe('---\nname: ticket-triage\ntitle: Ticket triage\ndescription: Sort new tickets.\nlicense: Apache-2.0\n---\nMine.\n');
    const { comparison, texts } = compare(mine, theirs, nameOf);
    expect(comparison).toEqual({
      title: 'Ticket triage',
      description: 'Sort new tickets.',
      steps: 'Mine.\n',
      worksWith: [],
      files: [
        { path: 'extra.md', change: 'removed' },
        { path: 'form.md', change: 'changed' },
        { path: 'new.md', change: 'new' },
        { path: 'same.md', change: 'same' },
      ],
      replacesTitle: 'Triage',
      replacesDescription: 'Sort new tickets.',
      replacesSteps: 'Theirs.\n',
      replacesWorksWith: ['Help desk'],
      replacesVersion: 'two',
    });
    expect([texts.files!.get('form.md'), texts.replaces!.get('form.md'), texts.replaces!.get('extra.md')]).toEqual(['Mine.\n', 'Theirs.\n', 'x']);
  });

  const inRaw = (edit: (md: string) => string = (md) => md): Draft => ({ ...draftOf(skill()), raw: edit(skillMdOf(draftOf(skill()), ID)) });
  const changed = inRaw((md) => md.replace('MIT', 'ISC'));
  it.each<[string, Draft]>([
    ['is open, with the license from before theirs', onTopOf(theirs, inRaw(), skill())],
    ['was open, with the license from before theirs', withFields(onTopOf(theirs, inRaw(), skill()), ID) as Draft],
    ['is open, with another license', onTopOf(theirs, changed, skill())],
    ['was open and gave it another license', withFields(onTopOf(theirs, changed, skill()), ID) as Draft],
    ['was open and gave it another license, before theirs', onTopOf(theirs, withFields(changed, ID) as Draft, skill())],
  ])('all of both texts is there to compare when the raw text %s', (_when, mine) => {
    const { comparison } = compare(mine, theirs, nameOf);
    expect(comparison).toMatchObject({
      title: 'Ticket triage',
      steps: skillMdOf(mine, ID),
      replacesSteps: storedText(theirs),
      worksWith: [],
      replacesWorksWith: [],
    });
    expect(comparison.steps).toMatch(/license: (MIT|ISC)\n/);
  });

  it.each([
    ['a comment', 'name: ticket-triage\n# Ask Dana before you change this.\ntitle: Triage\ndescription: Sort new tickets.\n'],
    ['its own way of writing', 'name: ticket-triage\ntitle: "Triage"\ndescription: Sort new tickets.\ntags: [a, b]\n'],
  ])('all of both is there when a save would lose %s of theirs, and only then', (_what, manifestYaml) => {
    const dana = skill({ title: 'Triage', bodyMd: 'Theirs.\n', manifestYaml, revision: 'two' });
    const renamed = onTopOf(dana, { ...draftOf(skill()), steps: 'Mine.\n' }, skill());
    expect(compare(renamed, dana, nameOf).comparison).toMatchObject({ steps: skillMdOf(renamed, ID), replacesSteps: storedText(dana) });
    expect(skillMdOf(renamed, ID)).not.toContain(manifestYaml);
    const same = { ...renamed, title: 'Triage' };
    expect(skillMdOf(same, ID)).toContain(manifestYaml);
    expect(compare(same, dana, nameOf).comparison).toMatchObject({ steps: 'Mine.\n', replacesSteps: 'Theirs.\n' });
  });

  it('tells two connectors with one name apart, by their ids', () => {
    const names = (id: string) => (id.startsWith('help-desk') ? 'Help desk' : id === 'calendar' ? 'Calendar' : id);
    const works = (mine: string[], theirsHas: string[]) => {
      const dana = { ...theirs, connectors: theirsHas, manifestYaml: 'name: ticket-triage\ntitle: Triage\ndescription: x\n' };
      const { comparison } = compare({ ...draftOf(dana), connectors: mine }, dana, names);
      return [comparison.worksWith, comparison.replacesWorksWith];
    };
    expect(works(['help-desk', 'calendar'], ['help-desk-2', 'calendar'])).toEqual([
      ['Help desk (help-desk)', 'Calendar'],
      ['Help desk (help-desk-2)', 'Calendar'],
    ]);
    expect(works(['help-desk'], ['help-desk', 'calendar'])).toEqual([['Help desk'], ['Help desk', 'Calendar']]);
  });

  it('all of theirs is there when we can’t read it, and it never counts as saved', () => {
    const broken = skill({ manifestYaml: 'name: ticket-triage\nallowedHosts: [a.example]', revision: 'two' });
    const mine = onTopOf(broken, draftOf(broken), broken);
    expect(compare(mine, broken, nameOf).comparison).toMatchObject({ steps: skillMdOf(mine, ID), replacesSteps: storedText(broken) });
    expect(isWhatEveryoneHas(mine, broken)).toBe(false);
  });

  it('raw text that nobody can read is still there to compare', () => {
    const { comparison } = compare(raw('---\n['), theirs, nameOf);
    expect(comparison).toMatchObject({ title: 'Triage', description: 'Sort new tickets.', steps: '---\n[', replacesSteps: storedText(theirs) });
  });

  it('it is told when the two are the same', () => {
    const typed = { ...draftOf(skill()), title: 'Triage ', steps: 'Theirs.\n', connectors: ['help-desk'], files: [...theirs.files].reverse() };
    expect(isWhatEveryoneHas(onTopOf(theirs, typed, skill()), theirs)).toBe(true);
    for (const more of [{ steps: 'Theirs' }, { title: 'Triage 2' }, { files: [] }, { connectors: [] }]) {
      expect(isWhatEveryoneHas(onTopOf(theirs, { ...typed, ...more }, skill()), theirs)).toBe(false);
    }
  });
});
