import { describe, expect, it } from 'vitest';
import type { CompanySkill } from '@ax/skills';
import { compare, draftOf, isGuess, isReadable, isWhatEveryoneHas, NEW_SKILL, onTopOf, rawTextOf, skillMdOf, storedText, withFields, type Draft } from '@/lib/company-skill-draft';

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

  /** `goes`: the lines that a typed name and purpose take the place of. Every other one has to stay, and nothing else may go. */
  const SHAPES: [what: string, stored: string, goes: string[]][] = [
    ['an old skill’s sites', STORED, ['description: x']],
    ['broken YAML in the description', 'name: weekly-report\ntitle: Old\ndescription: Sort tickets: urgent first\nlicense: MIT', ['title: Old', 'description: Sort tickets: urgent first']],
    ['a quote that isn’t closed', 'name: weekly-report\ntitle: Old\ndescription: "Sort tickets\nlicense: MIT', ['title: Old']],
    ['a bad sourceUrl', 'name: weekly-report\nsourceUrl: http://a.example\ndescription: x', ['description: x']],
    ['a folded description', 'name: weekly-report\ntitle: Old\ndescription: >-\n  Sort new\n  tickets.\nallowedHosts: [a.example]', ['title: Old']],
    ['a description that goes on', 'name: weekly-report\ndescription: Sort new\n\n  tickets.\ntitle: "Old"\npackages: {}', ['title: "Old"']],
    ['a doubled key', 'name: weekly-report\ntitle: One\ndescription: x\ntitle: Two', ['description: x']],
    ['another doubled key', 'name: weekly-report\nlicense: MIT\nlicense: ISC\ntitle: Old\ndescription: x', []],
    ['a tab', "name: weekly-report\ntitle: 'Old'\ndescription: x\nmetadata:\n\tteam: Support", ["title: 'Old'", 'description: x']],
    ['two documents', 'name: weekly-report\n---\ntitle: Old\ndescription: x', []],
    ['a title in another text', 'notes: "Two lines:\ntitle: Old"\ndescription: x\ntoken: a', ['description: x']],
    ['a comment', '# Ask Dana first.\nname: weekly-report\ntitle: Old # Dana’s\ndescription: x\n# And here.\nallowedHosts: []', ['description: x']],
    ['an anchor', 'name: weekly-report\ntitle: &t Old\ndescription: x\nother: *t\nallowedHosts: []', ['description: x']],
    ['CRLF', 'name: weekly-report\r\n# From before.\r\ntitle: Old\r\ndescription: x\r\nallowedHosts: [a.example]\r', ['title: Old\r', 'description: x\r']],
    ['the line ends of an old Mac', 'name: weekly-report\rtitle: Old\rdescription: x\rallowedHosts: []', []],
    ['one line for two', 'title: Old\rdescription: x\nname: weekly-report\nallowedHosts: []', []],
    ['words', 'just words', []],
    ['a list', '- a\n- b', []],
    ['nothing', '', []],
  ];
  const linesOf = (text: string) => text.split('\n');

  it.each(SHAPES)('of one that can’t be read, with %s, loses nothing that is stored and nothing they typed', (_what, stored, goes) => {
    const s = broken(stored);
    expect(isReadable(s)).toBe(false);
    expect(rawTextOf(draftOf(s), s, s.id)).toBe(storedText(s));
    expect(rawTextOf({ ...draftOf(s), steps: 'New.' }, s, s.id)).toBe(storedText({ ...s, bodyMd: 'New.' }));
    const title = 'Friday’s “report”: 1 #2';
    const description = 'Sort: "urgent"\nfirst.';
    const text = linesOf(rawTextOf({ ...draftOf(s), title: ` ${title}`, description, steps: 'New.' }, s, s.id));
    const typed = [`title: ${JSON.stringify(title)}`, `description: ${JSON.stringify(description)}`];
    for (const line of typed) expect(text.map((l) => l.trimEnd())).toContain(line);
    expect(text.at(-1)).toBe('New.');
    // What is left without those is what is stored, line for line.
    const left = linesOf(storedText({ ...s, bodyMd: 'New.' }));
    for (const line of goes) left.splice(left.indexOf(line), 1);
    expect(text.filter((l) => !typed.includes(l.trimEnd()))).toEqual(left);
  });

  it('has the name in the place of the old one, and says just what they typed once the rest is put right', () => {
    const s = broken('name: weekly-report\ntitle: Old\n# Ask Dana.\nallowedHosts: [a.example]\n');
    const typed = { ...draftOf(s), title: '1: “yes” # \\ \'no\'', description: 'Sort:\t"all"\nof it.' };
    const text = rawTextOf(typed, s, s.id);
    expect(linesOf(text)[2]).toMatch(/^title: /);
    const right = withFields({ ...typed, raw: text.replace('allowedHosts: [a.example]\n', '') }, s.id) as Draft;
    expect([right.title, right.description]).toEqual([typed.title, typed.description]);
    expect(rawTextOf(right, s, s.id)).toContain('# Ask Dana.\n');
    // A name they emptied to write another isn't one they typed.
    expect(rawTextOf({ ...draftOf(s), title: ' ' }, s, s.id)).toBe(storedText(s));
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
    ['---\ntitle: X\ntitle: Y\ndescription: x\n---\ny', 'doubled'],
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

  it('when we can’t read theirs, mine stays what it was, with what the page has no field for', () => {
    const broken = skill({ manifestYaml: 'name: ticket-triage\nallowedHosts: [a.example]', connectors: [], revision: 'two' });
    const mine = onTopOf(broken, { ...draftOf(skill({ connectors: ['help-desk'] })), steps: 'Mine.\n' }, skill({ connectors: ['help-desk'] }));
    expect(skillMdOf(mine, ID)).toBe(`---\nname: ticket-triage\ntitle: Ticket triage\ndescription: Sort new tickets.\n${REST}connectors:\n  - help-desk\n---\nMine.\n`);
    expect([isGuess(mine, broken), rawTextOf(mine, broken, ID)]).toEqual([false, skillMdOf(mine, ID)]);
  });

  it('when we couldn’t read the one they opened, the connectors are theirs too: nobody could choose any', () => {
    const broken = skill({ manifestYaml: 'name: ticket-triage\nallowedHosts: [a.example]', connectors: [] });
    expect([isGuess(draftOf(broken), broken), isGuess(draftOf(skill()), skill())]).toEqual([true, false]);
    const mine = onTopOf(theirs, { ...draftOf(broken), steps: 'Mine.\n' }, broken);
    expect([mine.connectors, isGuess(mine, theirs)]).toEqual([['help-desk'], false]);
    expect(compare(mine, theirs, nameOf).comparison).toMatchObject({ steps: 'Mine.\n', worksWith: ['Help desk'], replacesWorksWith: ['Help desk'] });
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
