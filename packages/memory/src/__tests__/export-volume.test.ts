import { mkdtemp, rm, mkdir, readFile, symlink, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MEMORY_FACTS_EXPORT_ROOT } from '@ax/sandbox-protocol';

import { factsPath, type FactsPath } from '../export-paths.js';
import { asExported, holdsAny, searchExport, SEARCH_WORK_LIMIT } from '../export-render.js';
import { escapeStatementText } from '../render.js';
import {
  memoryMountSpec,
  removeAgentFiles,
  removeFilesHolding,
  syncFactsVolume,
  validateVolumeConfig,
  volumeAgentKey,
  type MemoryVolumeConfig,
} from '../export-volume.js';

const ROOT = MEMORY_FACTS_EXPORT_ROOT;

let dir: string;
let volume: MemoryVolumeConfig;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ax-export-vol-'));
  volume = {
    hostRoot: dir,
    backing: { server: 'nfs.internal', exportPath: '/srv/ax/memory' },
  };
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function agentFactsDir(agentId: string): string {
  return join(dir, volumeAgentKey(agentId), ...ROOT.split('/'));
}

describe('validateVolumeConfig', () => {
  it.each([
    ['relative hostRoot', { hostRoot: 'rel/dir' }],
    ['non-string hostRoot', { hostRoot: 5 }],
    ['filesystem-root hostRoot', { hostRoot: '/' }],
    ['hostRoot that normalizes to the filesystem root', { hostRoot: '/tmp/..' }],
    ['empty backing server', { backing: { server: ' ', exportPath: '/e' } }],
    ['missing backing server', { backing: { exportPath: '/e' } }],
    ['relative exportPath', { backing: { server: 's', exportPath: 'rel' } }],
    ['missing exportPath', { backing: { server: 's' } }],
  ])('rejects %s', (_label, over) => {
    expect(() =>
      validateVolumeConfig({ ...volume, ...over } as MemoryVolumeConfig),
    ).toThrow();
  });

  it('accepts a well-formed config', () => {
    expect(() => validateVolumeConfig(volume)).not.toThrow();
  });
});

describe('memoryMountSpec', () => {
  it('returns one read-only NFS mount at /memory under the hashed agent dir', () => {
    const spec = memoryMountSpec('agent-1', volume);
    expect(spec).toEqual({
      kind: 'nfs',
      role: 'memory',
      mountPath: '/memory',
      server: 'nfs.internal',
      exportPath: '/srv/ax/memory',
      subPath: `${volumeAgentKey('agent-1')}/${ROOT}`,
      readOnly: true,
    });
  });

  it('gives different agents different subPaths and the same agent a stable one', () => {
    const a = memoryMountSpec('agent-1', volume);
    const b = memoryMountSpec('agent-2', volume);
    expect(a.subPath).not.toBe(b.subPath);
    expect(memoryMountSpec('agent-1', volume).subPath).toBe(a.subPath);
    expect(volumeAgentKey('agent-1')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('syncFactsVolume', () => {
  it('publishes the desired files under the agent’s own facts dir', async () => {
    const desired = new Map<FactsPath, string>([
      [factsPath({ kind: 'profile' }), '# Profile\n\n- lives_in: Seattle\n'],
      [factsPath({ kind: 'journal', speaker: 'user', month: '2026-09' }), '# User memories — 2026-09\n\n- x\n'],
    ]);
    await syncFactsVolume(volume, 'agent-1', desired);
    const facts = agentFactsDir('agent-1');
    await expect(readFile(join(facts, 'profile.md'), 'utf-8')).resolves.toContain('Seattle');
    await expect(readFile(join(facts, 'user/2026-09.md'), 'utf-8')).resolves.toContain('- x');
  });

  it('does not rewrite a file whose content is unchanged', async () => {
    const desired = new Map<FactsPath, string>([
      [factsPath({ kind: 'profile' }), '# Profile\n\nsame\n'],
    ]);
    await syncFactsVolume(volume, 'agent-1', desired);
    const target = join(agentFactsDir('agent-1'), 'profile.md');
    const before = await stat(target);
    await new Promise((r) => setTimeout(r, 10));
    await syncFactsVolume(volume, 'agent-1', desired);
    const after = await stat(target);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it('reports changed only when a file was written or removed', async () => {
    const profile = factsPath({ kind: 'profile' });
    const journal = factsPath({ kind: 'journal', speaker: 'user', month: '2026-09' });
    const both = new Map<FactsPath, string>([
      [profile, '# Profile\n\n- a\n'],
      [journal, '# User memories — 2026-09\n\n- x\n'],
    ]);
    await expect(syncFactsVolume(volume, 'agent-1', both)).resolves.toEqual({ changed: true });
    await expect(syncFactsVolume(volume, 'agent-1', both)).resolves.toEqual({ changed: false });

    // A file the export does not own is neither removed nor counted.
    await writeFile(join(agentFactsDir('agent-1'), 'notes.txt'), 'not ours');
    await expect(syncFactsVolume(volume, 'agent-1', both)).resolves.toEqual({ changed: false });

    const edited = new Map(both).set(profile, '# Profile\n\n- b\n');
    await expect(syncFactsVolume(volume, 'agent-1', edited)).resolves.toEqual({ changed: true });

    const dropped = new Map<FactsPath, string>([[profile, '# Profile\n\n- b\n']]);
    await expect(syncFactsVolume(volume, 'agent-1', dropped)).resolves.toEqual({ changed: true });
    await expect(stat(join(agentFactsDir('agent-1'), 'user/2026-09.md'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('removes only known obsolete FactsPaths and leaves foreign files alone', async () => {
    const desired = new Map<FactsPath, string>([
      [factsPath({ kind: 'profile' }), '# Profile\n\nnew\n'],
    ]);
    await syncFactsVolume(volume, 'agent-1', desired);
    const facts = agentFactsDir('agent-1');
    const obsolete = join(facts, 'recent.md');
    const foreign = join(facts, 'notes.txt');
    await writeFile(obsolete, 'stale');
    await writeFile(foreign, 'not ours');
    await syncFactsVolume(volume, 'agent-1', desired);
    await expect(stat(obsolete)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(foreign, 'utf-8')).resolves.toBe('not ours');
  });

  it('refuses to write through a symlinked directory inside the facts tree', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'ax-export-outside-'));
    try {
      const facts = agentFactsDir('agent-1');
      await mkdir(facts, { recursive: true });
      await symlink(outside, join(facts, 'about'));
      const desired = new Map<FactsPath, string>([
        [factsPath({ kind: 'subject', subject: 'acme' }), '# acme\n\n- x\n'],
      ]);
      await expect(syncFactsVolume(volume, 'agent-1', desired)).rejects.toThrow();
      const entries = await import('node:fs/promises').then((fs) => fs.readdir(outside));
      expect(entries).toHaveLength(0);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses a non-regular file already occupying a target path', async () => {
    const facts = agentFactsDir('agent-1');
    await mkdir(facts, { recursive: true });
    const outside = await mkdtemp(join(tmpdir(), 'ax-export-victim-'));
    try {
      await symlink(join(outside, 'victim.md'), join(facts, 'profile.md'));
      const desired = new Map<FactsPath, string>([
        [factsPath({ kind: 'profile' }), '# Profile\n\nx\n'],
      ]);
      await expect(syncFactsVolume(volume, 'agent-1', desired)).rejects.toThrow();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses an agent dir that is a symlink to outside, and outside stays empty', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'ax-export-outside-'));
    try {
      await symlink(outside, join(dir, volumeAgentKey('agent-1')));
      const desired = new Map<FactsPath, string>([
        [factsPath({ kind: 'profile' }), '# Profile\n\nx\n'],
      ]);
      await expect(syncFactsVolume(volume, 'agent-1', desired)).rejects.toThrow();
      await expect(
        (await import('node:fs/promises')).readdir(outside),
      ).resolves.toHaveLength(0);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses an agent dir symlinked at a sibling agent — the victim stays untouched', async () => {
    const desired = new Map<FactsPath, string>([
      [factsPath({ kind: 'profile' }), '# Profile\n\nvictim\n'],
    ]);
    await syncFactsVolume(volume, 'agent-2', desired);
    const victimProfile = join(agentFactsDir('agent-2'), 'profile.md');
    await symlink(join(dir, volumeAgentKey('agent-2')), join(dir, volumeAgentKey('agent-1')));
    await expect(
      syncFactsVolume(volume, 'agent-1', new Map([[factsPath({ kind: 'profile' }), '# Profile\n\nattacker\n']])),
    ).rejects.toThrow();
    await expect(readFile(victimProfile, 'utf-8')).resolves.toContain('victim');
  });

  it('refuses when a reserved intermediate dir (permanent) is a symlink', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'ax-export-outside-'));
    try {
      const agentDir = join(dir, volumeAgentKey('agent-1'));
      await mkdir(agentDir, { recursive: true });
      await symlink(outside, join(agentDir, 'permanent'));
      const desired = new Map<FactsPath, string>([
        [factsPath({ kind: 'profile' }), '# Profile\n\nx\n'],
      ]);
      await expect(syncFactsVolume(volume, 'agent-1', desired)).rejects.toThrow();
      await expect(
        (await import('node:fs/promises')).readdir(outside),
      ).resolves.toHaveLength(0);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses a desired path that never went through the branded constructor', async () => {
    const forged = new Map<FactsPath, string>([
      ['permanent/memory/system/rules.md' as FactsPath, '# forged\n'],
    ]);
    await expect(syncFactsVolume(volume, 'agent-1', forged)).rejects.toThrow();
    await expect(
      stat(join(dir, volumeAgentKey('agent-1'), 'permanent/memory/system/rules.md')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('never writes outside the agent dir — two agents are disjoint', async () => {
    const desired = new Map<FactsPath, string>([
      [factsPath({ kind: 'profile' }), '# Profile\n\n- a\n'],
    ]);
    await syncFactsVolume(volume, 'agent-1', desired);
    await syncFactsVolume(volume, 'agent-2', desired);
    expect(agentFactsDir('agent-1')).not.toBe(agentFactsDir('agent-2'));
    await expect(stat(join(agentFactsDir('agent-2'), 'profile.md'))).resolves.toBeDefined();
  });
});

/** The search as it was, one value at a time: the answers must not have changed. */
function heldOneByOne(text: string, value: string): boolean {
  const written = escapeStatementText(value, Number.POSITIVE_INFINITY);
  if (written === '') return false;
  return text.split('\n').some((line) =>
    ['· ', ': '].some((before) => {
      const start = `${before}${written}`;
      for (let at = line.indexOf(start); at >= 0; at = line.indexOf(start, at + 1)) {
        const rest = line.slice(at + start.length);
        if (rest === '' || rest.startsWith(' (')) return true;
      }
      return false;
    }),
  );
}

// Words that cut a line into as many pieces as it can be cut into. They can come from any memory.
const manyCuts = `- a · b · ${': ('.repeat(2730)}`;
/** One value of each length from a third of a value's most to all of it, none of them in a file. */
const manyLengths = Array.from({ length: 5000 }, (_, i) => 'q'.repeat(3000 + i));

describe('holdsAny', () => {
  const holds = (text: string, ...values: string[]): boolean => holdsAny(text, asExported(values));

  it.each([
    ['a journal line', '- 1 Jun 2026 · lives in · Seattle'],
    ['a closed one', '- 1 Jun 2026 · lives in · Seattle (until 2 Jun 2026)'],
    ['a profile line', '- lives_in: Seattle (noted June 2026)'],
    ['a bare profile line', '- lives_in: Seattle'],
    ['one among others', '# x\n\n- a · b · Tacoma\n- a · b · Seattle\n'],
  ])('finds the value in %s', (_what, text) => {
    expect(holds(text, 'Seattle')).toBe(true);
    expect(holds(text, 'Spokane', 'Seattle')).toBe(true);
  });

  it.each([
    ['a longer value', '- 1 Jun 2026 · likes · Seattle Mariners', 'Seattle'],
    ['a number inside another', '- 1 Jun 2026 · has · 15 people', '5'],
    ['a word in the label', '- 1 Jun 2026 · Seattle · Mariners', 'Seattle'],
    ['a heading', '## Seattle', 'Seattle'],
    ['a value that escapes to nothing', '- a · b · ', '\u0000'],
  ])('not in %s', (_what, text, value) => {
    expect(holds(text, value)).toBe(false);
  });

  it('finds it as the export writes it', () => {
    expect(holds('- a · b · two lines', 'two\nlines')).toBe(true);
  });

  it('answers as the search for one value at a time did', () => {
    // A fixed seed, so a failure shows again. The pieces are what the line forms are made of.
    let seed = 1;
    const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const pieces = ['a', 'b', '5', ' ', ' ', '· ', ': ', ' (', ')', '(', '·', ':', '\n', '\t', '|', '\\', '\u0000'];
    const some = (most: number): string => Array.from({ length: random(most + 1) }, () => pieces[random(pieces.length)]).join('');
    let found = 0;
    for (let round = 0; round < 3000; round += 1) {
      // No file ever held a control character: the export writes a space for it.
      const written = (most: number): string => some(most).replaceAll('\u0000', '');
      const text = written(30);
      const values = Array.from({ length: 1 + random(3) }, () => some(5));
      // Half of them made to be there, or nearly all answers would be no.
      const line = round % 2 === 0 ? `\n- x · ${escapeStatementText(values[0]!, Number.POSITIVE_INFINITY)}${written(3)}` : '';
      const expected = values.some((value) => heldOneByOne(text + line, value));
      expect(searchExport(text + line, asExported(values)).work).toBeLessThan(SEARCH_WORK_LIMIT);
      if (expected) found += 1;
      expect({ text: text + line, values, held: holds(text + line, ...values) }).toEqual({
        text: text + line,
        values,
        held: expected,
      });
    }
    expect(found).toBeGreaterThan(300);
    expect(found).toBeLessThan(2700);
  });

  describe('in a file from before hidden characters were left out of it', () => {
    /** `escapeStatementText` as it was, without the cut. */
    const asBefore = (raw: string): string =>
      raw
        .replace(/[\n\r\u2028\u2029\u0085]+/g, ' ')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\t]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\\/g, '\\\\')
        .replace(/\|/g, '\\|');
    const TAGS = '\u{e0073}\u{e0061}\u{e0079}';

    it.each([
      ['one inside a word', 'Quill\u200bfern'],
      ['one at the start, before a space', '\u200b Quillfern'],
      ['one at the end, after a space', 'Quillfern \u200b'],
      ['one between two spaces', 'Quillfern \u202e Lane'],
      ['letters that only a model sees', `Quillfern${TAGS}`],
      ['nothing but those', TAGS],
      ['one that was written as a space', 'Quillfern\ufeffLane'],
      ['ones that writing needs', 'می\u200cخواهد'],
      ['one beside a pipe and a backslash', 'a\u200b|\\\u200bb'],
    ])('finds a value with %s', (_what, value) => {
      for (const line of ['- 1 Jun 2026 · likes · VALUE', '- 1 Jun 2026 · likes · VALUE (until 2 Jun 2026)', '- likes: VALUE (noted June 2026)']) {
        const text = `# x\n\n- a · b · Tacoma\n${line.replace('VALUE', () => asBefore(value))}\n- a · b · Renton\n`;
        expect(holds(text, 'Yakima', value)).toBe(true);
        expect(holds(text, 'Yakima')).toBe(false);
      }
    });

    it('finds every value, wherever they are in it', () => {
      let seed = 7;
      const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
      const pieces = ['a', 'b', ' ', '· ', ': ', ' (', '|', '\\', '\n', '\u0000', '\u200b', '\u200c', '\u202e', '\ufeff', '\u3164', TAGS, 'ب', 'ខ', '\u{1f469}', '!'];
      for (let round = 0; round < 3000; round += 1) {
        const value = Array.from({ length: 1 + random(8) }, () => pieces[random(pieces.length)]).join('');
        const written = asBefore(value);
        if (written === '') continue;
        expect({ value, held: holds(`- 1 Jun 2026 · likes · ${written} (until 2 Jun 2026)`, value) }).toEqual({ value, held: true });
        expect({ value, held: holds(`- likes: ${written}`, value) }).toEqual({ value, held: true });
      }
    });

    it('and one of today', () => {
      const value = 'می\u200cخواهد \u200bQuillfern';
      expect(holds(`- a · b · ${escapeStatementText(value, Number.POSITIVE_INFINITY)}`, value)).toBe(true);
    });

    it('in one go, however many there are in it', () => {
      const text = `- a · b · ${' \u200b'.repeat(1_000_000)}`;
      const start = performance.now();
      expect(searchExport(text, asExported(['Quillfern']))).toMatchObject({ held: false });
      expect(performance.now() - start).toBeLessThan(2000);
    });
  });

  it('finds a value that only shares its length with the others in the file', () => {
    const text = '- a · b · Renton (noted June 2026)\n- a · b · Tacoma';
    expect(holds(text, 'Tacoma')).toBe(true);
    expect(holds(text, 'Yakima')).toBe(false);
  });

  it('cuts out only the pieces that are as long as an erased value', () => {
    // 2,731 places a piece can start at and 3.7 million it can end at, and one value of the longest kind.
    const found = searchExport(manyCuts, asExported(['q'.repeat(8192)]));
    expect(found.held).toBe(false);
    // What is left is the looking: cutting each piece out would be thousands of times this.
    expect(found.work).toBeLessThan(5_000_000);
  });

  it('gives up at a fixed amount of work, and answers that the file holds one', () => {
    const found = searchExport(manyCuts, asExported(manyLengths));
    expect(found.held).toBe(true);
    // It stops at the piece that went over.
    expect(found.work).toBeGreaterThan(SEARCH_WORK_LIMIT);
    expect(found.work).toBeLessThan(SEARCH_WORK_LIMIT + 10_000);
  });

  it('counts the places a piece starts at too, or a line of nothing else would cost nothing', () => {
    expect(searchExport('· '.repeat(1000), asExported(['q'])).work).toBeGreaterThanOrEqual(1000);
    const found = searchExport(': '.repeat(SEARCH_WORK_LIMIT + 1000), asExported(['q']));
    expect(found).toEqual({ held: true, work: SEARCH_WORK_LIMIT + 1 });
  });

  it('counts the work of the whole file, not of each line', () => {
    const one = searchExport(manyCuts, asExported(['q'.repeat(8192)])).work;
    const lines = Array.from({ length: Math.ceil(SEARCH_WORK_LIMIT / one) + 1 }, () => manyCuts).join('\n');
    expect(searchExport(lines, asExported(['q'.repeat(8192)])).held).toBe(true);
  });

  it('stays far from that for a large ordinary file and many values it does not hold', () => {
    // Exports have no cap on rows. This is 2 MB, far more than a month's journal
    // holds, and 3,000 erased values of 300 lengths.
    const text = Array.from(
      { length: 25_000 },
      (_, i) => `- 1 Jun 2026 · likes · Tinderbox number ${i} and a few words (until 2 Jun 2026)`,
    ).join('\n');
    expect(text.length).toBeGreaterThan(2_000_000);
    const values = Array.from({ length: 3000 }, (_, i) => `Quillfern ${'x'.repeat(i % 300)}`);
    const found = searchExport(text, asExported(values));
    expect(found.held).toBe(false);
    expect(found.work).toBeLessThan(SEARCH_WORK_LIMIT / 2);
  });
});

describe('removing what is exported', () => {
  const line = (value: string): string => `- 1 Jun 2026 · likes · ${value}\n`;
  const put = async (agentId: string, name: string, text: string): Promise<string> => {
    const path = join(agentFactsDir(agentId), name);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, text);
    return path;
  };
  const there = (path: string): Promise<boolean> =>
    stat(path).then(
      () => true,
      () => false,
    );

  it('deletes each file that holds one of the values, a leftover too, and no other', async () => {
    const gone = [
      await put('agent-1', 'profile.md', line('Quillfern')),
      await put('agent-1', 'user/2026-06.md', line('Marrowgate')),
      await put('agent-1', '.export-abc.tmp', line('Quillfern')),
    ];
    const kept = [await put('agent-1', 'recent.md', line('Tinderbox')), await put('agent-2', 'profile.md', line('Quillfern'))];
    await removeFilesHolding(volume, 'agent-1', ['Quillfern', 'Marrowgate']);
    for (const path of gone) expect(await there(path)).toBe(false);
    for (const path of kept) expect(await there(path)).toBe(true);
  });

  it('deletes a file that would take too long to search', async () => {
    const path = await put('agent-1', 'user/2026-06.md', manyCuts);
    await removeFilesHolding(volume, 'agent-1', manyLengths);
    expect(await there(path)).toBe(false);
  });

  it('makes nothing for an agent, or a volume, with no files', async () => {
    await removeFilesHolding(volume, 'agent-1', ['x']);
    await removeAgentFiles(volume, 'agent-1');
    await removeFilesHolding({ ...volume, hostRoot: join(dir, 'absent') }, 'agent-1', ['x']);
    await removeAgentFiles({ ...volume, hostRoot: join(dir, 'absent') }, 'agent-1');
    expect(await there(join(dir, volumeAgentKey('agent-1')))).toBe(false);
    expect(await there(join(dir, 'absent'))).toBe(false);
  });

  it.each([
    ['removeFilesHolding', () => removeFilesHolding(volume, 'agent-1', ['Quillfern'])],
    ['removeAgentFiles', () => removeAgentFiles(volume, 'agent-1')],
  ])('%s refuses a symlink, and follows none', async (_name, remove) => {
    const outside = join(dir, 'outside.md');
    await writeFile(outside, line('Quillfern'));
    const kept = await put('agent-1', 'profile.md', line('Quillfern'));
    await symlink(outside, join(agentFactsDir('agent-1'), 'recent.md'));
    await expect(remove()).rejects.toThrow(/symlink|refuses/);
    expect(await there(outside)).toBe(true);
    expect(await there(kept)).toBe(true);
  });

  it.each([
    ['removeFilesHolding', () => removeFilesHolding(volume, 'agent-1', ['Quillfern'])],
    ['removeAgentFiles', () => removeAgentFiles(volume, 'agent-1')],
  ])("%s refuses an agent folder that is another's", async (_name, remove) => {
    const theirs = await put('agent-2', 'profile.md', line('Quillfern'));
    await symlink(join(dir, volumeAgentKey('agent-2')), join(dir, volumeAgentKey('agent-1')));
    await expect(remove()).rejects.toThrow(/refuses/);
    expect(await there(theirs)).toBe(true);
  });

  it("removes a deleted agent's folder whole, and no other", async () => {
    await put('agent-1', 'about/v-x.md', line('Quillfern'));
    const theirs = await put('agent-2', 'profile.md', line('Quillfern'));
    await removeAgentFiles(volume, 'agent-1');
    expect(await there(join(dir, volumeAgentKey('agent-1')))).toBe(false);
    expect(await there(theirs)).toBe(true);
  });
});
