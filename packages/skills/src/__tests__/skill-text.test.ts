import { describe, expect, it } from 'vitest';
import { parseSkillManifest } from '@ax/skills-parser';
import { rewordManifest, titleTakenError } from '../skill-text.js';

it('a name that is taken stays inside its quotes', () => {
  expect(titleTakenError('Notes” for “all')).toBe('You already have a skill called “Notes’ for ‘all”.');
});

describe('rewordManifest', () => {
  const YAML = 'name: notes\ntitle: Meeting notes\ndescription: Take notes.\nversion: 4\nconnectors:\n  - drive\n';
  const was = { title: 'Meeting notes', description: 'Take notes.' };

  it('changes what the person changed, and nothing else', () => {
    expect(rewordManifest(YAML, was, was)).toBe(YAML);
    const changed = rewordManifest(YAML, was, { title: 'Notes: weekly', description: 'Take notes.' });
    expect(parseSkillManifest(changed!)).toMatchObject({
      ok: true,
      value: { id: 'notes', title: 'Notes: weekly', description: 'Take notes.', version: 4, connectors: ['drive'] },
    });
  });

  it('doesn’t write down a title that was only worked out from the id', () => {
    const untitled = 'name: notes\ndescription: Take notes.\n';
    expect(rewordManifest(untitled, { ...was, title: 'Notes' }, { title: 'Notes', description: 'Take notes.' })).toBe(untitled);
  });

  it('gives null when what comes out isn’t a skill’s manifest', () => {
    for (const yaml of ['name: Not an id\ndescription: x\n', 'description: x\n', 'name: notes\ndescription: x\nversion: -1\n']) {
      expect(rewordManifest(yaml, was, { ...was, title: 'New' }), yaml).toBeNull();
    }
  });
});
