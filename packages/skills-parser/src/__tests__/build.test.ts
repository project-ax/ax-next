import { describe, it, expect } from 'vitest';
import { load as yamlLoad } from 'js-yaml';
import { buildSkillManifestYaml, editSkillManifest, renameSkillManifest } from '../build.js';
import { parseSkillManifest } from '../manifest.js';
import { buildSkillMd } from '../skill-md.js';

describe('buildSkillManifestYaml', () => {
  it('never emits a capabilities: key (skills carry no capability block — TASK-100)', () => {
    const yaml = buildSkillManifestYaml({
      id: 'my-skill',
      description: 'Does something useful.',
      version: 2,
    });
    expect(yaml).not.toContain('capabilities');
    expect(yaml).not.toContain('allowedHosts');
    expect(yaml).not.toContain('credentials');
    expect(yaml).not.toContain('mcpServers');
    expect(yaml).not.toContain('packages');
  });

  it('round-trips: parseSkillManifest(buildSkillManifestYaml(...)) returns ok:true with same id/description/version', () => {
    const input = {
      id: 'my-skill',
      description: 'Does something useful.',
      version: 2,
    };
    const yaml = buildSkillManifestYaml(input);
    const result = parseSkillManifest(yaml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.id).toBe(input.id);
    expect(result.value.description).toBe(input.description);
    expect(result.value.version).toBe(input.version);
    expect(result.value.connectors).toEqual([]);
  });

  it('emits the bare name/description/version manifest', () => {
    const yaml = buildSkillManifestYaml({
      id: 'simple-skill',
      description: 'A skill with no connectors.',
      version: 0,
    });
    expect(yaml).toContain('name: simple-skill');
    expect(yaml).toContain('description:');
    const result = parseSkillManifest(yaml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.id).toBe('simple-skill');
  });

  it('round-trips version field correctly', () => {
    const yaml = buildSkillManifestYaml({ id: 'versioned', description: 'Has a version.', version: 5 });
    const result = parseSkillManifest(yaml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.version).toBe(5);
  });

  it('round-trips a non-empty connectors[] reference list', () => {
    const yaml = buildSkillManifestYaml({
      id: 'demo', description: 'd', version: 1,
      connectors: ['salesforce', 'google-drive'],
    });
    const parsed = parseSkillManifest(yaml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.connectors).toEqual(['salesforce', 'google-drive']);
  });

  it('omits connectors entirely when none are declared (absent ≡ [] on parse)', () => {
    const yaml = buildSkillManifestYaml({ id: 'demo', description: 'd', version: 1 });
    expect(yaml).not.toContain('connectors');
    const parsed = parseSkillManifest(yaml);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.connectors).toEqual([]);
  });

  describe('title', () => {
    const base = { id: 'weekly-report', description: 'd', version: 1 };

    it('round-trips', () => {
      const parsed = parseSkillManifest(buildSkillManifestYaml({ ...base, title: 'Friday client update' }));
      expect(parsed.ok && parsed.value.title).toBe('Friday client update');
      expect(buildSkillManifestYaml(base)).not.toContain('title');
    });

    it('wins over a leftover one in extra, which is kept when there is no other', () => {
      const extra = { title: 2024 };
      expect(yamlLoad(buildSkillManifestYaml({ ...base, title: 'Yearly', extra }))).toMatchObject({
        title: 'Yearly',
      });
      expect(yamlLoad(buildSkillManifestYaml({ ...base, extra }))).toMatchObject({ title: 2024 });
    });
  });

  // ---- TASK-133: unknown-key round-trip (form ⇄ raw must not drop them) ----
  describe('extra (unknown-key) round-trip', () => {
    it('emits extra keys so a full parse→build→parse round-trip preserves them', () => {
      const src =
        'name: my-skill\ndescription: Does something.\nversion: 3\nconnectors:\n  - github\nlicense: MIT\ntags:\n  - cli\n  - docs\n';
      const first = parseSkillManifest(src);
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      expect(first.value.extra).toEqual({ license: 'MIT', tags: ['cli', 'docs'] });

      // Rebuild from the parsed fields + extra (what the form-first editor does).
      const rebuilt = buildSkillManifestYaml({
        id: first.value.id,
        description: first.value.description,
        version: first.value.version,
        connectors: first.value.connectors,
        extra: first.value.extra,
      });
      const second = parseSkillManifest(rebuilt);
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(second.value.id).toBe('my-skill');
      expect(second.value.connectors).toEqual(['github']);
      // The unknown keys survived the form's structured round-trip.
      expect(second.value.extra).toEqual({ license: 'MIT', tags: ['cli', 'docs'] });
    });

    it('lets the known fields win over a colliding extra key (no shadowing)', () => {
      // A crafted extra.name must NOT override the typed name field.
      const yaml = buildSkillManifestYaml({
        id: 'real-name',
        description: 'd',
        version: 1,
        extra: { name: 'forged', author: 'jane' },
      });
      const parsed = parseSkillManifest(yaml);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.value.id).toBe('real-name');
      expect(parsed.value.extra).toEqual({ author: 'jane' });
    });

    it('omits nothing extra when extra is empty/undefined', () => {
      const yaml = buildSkillManifestYaml({ id: 'x', description: 'd', version: 0, extra: {} });
      const parsed = parseSkillManifest(yaml);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.value.extra).toEqual({});
    });
  });
});

describe('renameSkillManifest', () => {
  const SRC =
    'name: notes\ntitle: Meeting notes\ndescription: d\nversion: 3\n' +
    'sourceUrl: https://example.com/SKILL.md\nconnectors:\n  - mail\nlicense: MIT\n';

  it('changes the name and nothing else', () => {
    const renamed = renameSkillManifest(SRC, 'notes-company');
    expect(yamlLoad(renamed)).toEqual({ ...(yamlLoad(SRC) as object), name: 'notes-company' });
  });

  it('returns the same text when the name already matches', () => {
    const src = `# kept\n${SRC}`;
    expect(renameSkillManifest(src, 'notes')).toBe(src);
  });

  it('changes the title too when given one, or adds it', () => {
    const names = { name: 'other', title: 'Meeting notes (Fern)' };
    for (const src of [SRC, SRC.replace('title: Meeting notes\n', '')]) {
      expect(yamlLoad(renameSkillManifest(src, names.name, names.title))).toEqual({
        ...(yamlLoad(src) as object),
        ...names,
      });
    }
    expect(yamlLoad(renameSkillManifest(SRC, 'notes', 'Notes'))).toMatchObject({ title: 'Notes' });
    expect(renameSkillManifest(`# kept\n${SRC}`, 'notes', 'Meeting notes')).toBe(`# kept\n${SRC}`);
  });

  it('finds the name however it is written', () => {
    for (const src of ['{description: "name: x", name: "notes"}', '"name": >-\n  notes\ndescription: d\n']) {
      expect(parseSkillManifest(renameSkillManifest(src, 'other'))).toMatchObject({
        ok: true,
        value: { id: 'other' },
      });
    }
  });

  // Each level lists the one before it nine times: 9^12 items if written out.
  it('does not write out nested YAML aliases, which would exhaust memory', () => {
    const levels = Array.from({ length: 12 }, (_, i) =>
      i === 0 ? 'l0: &l0 [x]' : `l${i}: &l${i} [${Array(9).fill(`*l${i - 1}`).join(', ')}]`,
    );
    const renamed = renameSkillManifest(`name: notes\ndescription: d\n${levels.join('\n')}\n`, 'other');
    expect(renamed.length).toBeLessThan(5_000);
  });

  it('copes with YAML that contains itself', () => {
    const renamed = renameSkillManifest('name: notes\ndescription: d\nloop: &a {self: *a}\n', 'other');
    expect(renamed).toContain('name: other');
  });
});

describe('editSkillManifest', () => {
  const SRC =
    'name: notes\ntitle: Meeting notes\ndescription: d\nversion: 3\n' +
    'connectors:\n  - mail\nlicense: MIT\nshared: &s {a: 1}\nagain: *s\n';

  it('changes only the keys it is given', () => {
    const src = yamlLoad(SRC) as object;
    expect(yamlLoad(editSkillManifest(SRC, { description: 'e: "f" --- #g\nh' }))).toEqual({
      ...src,
      description: 'e: "f" --- #g\nh',
    });
    expect(yamlLoad(editSkillManifest(SRC, { title: 'Notes' }))).toEqual({ ...src, title: 'Notes' });
  });

  // Compared as text: read back, `1.0` and `1` are the same number.
  const AS_WRITTEN = `version: 1.0
spec: 1.10
sheetId: 12345678901234567890
since: 2024-01-01
at: 2024-01-01 09:30:00 +01:00
limits:
  - 0x1F
  - 1e3
  - +0.50
code: '007'
label: '1.10'
`;

  it('leaves the other values as they were written', () => {
    const src = (title: string) => `name: notes\ntitle: ${title}\ndescription: d\n${AS_WRITTEN}`;
    expect(editSkillManifest(src('Old'), { title: 'New' })).toBe(src('New'));
    // What a person types is text, even when it looks like a number.
    expect(editSkillManifest(src('Old'), { title: '1.10' })).toBe(src("'1.10'"));
    expect(renameSkillManifest(src('Old'), 'notes-fern')).toBe(src('Old').replace('notes', 'notes-fern'));
  });

  it('changes which connectors a skill names, and nothing else', () => {
    const src = `name: notes\ndescription: d\n${AS_WRITTEN}connectors:\n  - mail\n`;
    const bare = src.replace('connectors:\n  - mail\n', '');
    expect(editSkillManifest(src, { connectors: ['mail', 'drive'] })).toBe(`${src}  - drive\n`);
    expect(editSkillManifest(bare, { connectors: ['mail'] })).toBe(src);
    expect(editSkillManifest(src, { connectors: [] })).toBe(bare);
    // The same ones: the same text, however it is laid out.
    expect(editSkillManifest('connectors: [mail]  # kept', { connectors: ['mail'] })).toBe('connectors: [mail]  # kept');
    expect(editSkillManifest(`# kept\n${bare}`, { connectors: [] })).toBe(`# kept\n${bare}`);
  });

  it('leaves the keys as they were written, but for quotes', () => {
    const src = 'name: notes\ndescription: d\nchanges:\n  2024-01-02: first\n  1.10: second\n';
    expect(editSkillManifest(src, { description: 'e' })).toBe(
      "name: notes\ndescription: e\nchanges:\n  '2024-01-02': first\n  '1.10': second\n",
    );
  });

  // js-yaml takes these, so a stored manifest can have them.
  it.each([
    ['two keys that differ only in their quotes', '"3.50": a\n3.50: b\n'],
    ['a date where a mapping goes', '<<: 2024-01-01\n'],
    ['bytes where a mapping goes', '<<: !!binary aGk=\n'],
  ])('manages %s', (_what, extra) => {
    const src = `name: notes\ndescription: d\n${extra}`;
    expect(yamlLoad(editSkillManifest(src, { description: 'e' }))).toEqual({ ...(yamlLoad(src) as object), description: 'e' });
    expect(buildSkillMd(src, 'body')).toBe('---\nname: "notes"\ndescription: "d"\n---\nbody');
  });

  it('returns the same text, comments and all, when nothing changes', () => {
    const src = `# kept\n${SRC}`;
    expect(editSkillManifest(src, {})).toBe(src);
    expect(editSkillManifest(src, { title: 'Meeting notes', description: 'd' })).toBe(src);
  });
});
