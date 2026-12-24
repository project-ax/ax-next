import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSkillManifestYaml, buildSkillMd } from '@ax/skills-parser';
import { CLI_SKILLS, keepSkillListCurrent, readGivenSkills, withEmptyLists, withoutOldLists, type GivenSkill } from '../told-skills.js';

// The forms a transcript can have, one by one. What the real CLI writes and does with
// the result is in told-skills-real-sdk.e2e.test.ts.

const ALPHA: GivenSkill = { name: 'alpha-one', description: 'Alpha words.' };
const BETA: GivenSkill = { name: 'beta-two', description: 'Beta words.' };

type Entry = Record<string, unknown>;

const user = (uuid: string, parentUuid: string | null, more: Entry = {}): Entry => ({
  parentUuid, isSidechain: false, type: 'user', message: { role: 'user', content: `said ${uuid}` }, uuid, ...more,
});
const reply = (uuid: string, parentUuid: string | null, more: Entry = {}): Entry => ({
  parentUuid, isSidechain: false, type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `reply ${uuid}` }] }, uuid, ...more,
});
const list = (uuid: string, parentUuid: string | null, skills: GivenSkill[], more: Entry = {}): Entry => ({
  parentUuid,
  isSidechain: false,
  attachment: {
    type: 'skill_listing',
    content: ['- init: Initialize a new CLAUDE.md file with codebase documentation', ...skills.map((s) => `- ${s.name}: ${s.description}`)].join('\n'),
    skillCount: skills.length + 1,
    isInitial: true,
  },
  type: 'attachment',
  uuid,
  ...more,
});
const boundary = (uuid: string, logicalParentUuid: string, compactMetadata: Entry = {}): Entry => ({
  parentUuid: null, logicalParentUuid, isSidechain: false, type: 'system', subtype: 'compact_boundary', compactMetadata, uuid,
});
const note: Entry = { type: 'queue-operation', operation: 'dequeue' };

const file = (...entries: Entry[]): Buffer => Buffer.from(entries.map((e) => `${JSON.stringify(e)}\n`).join(''));

/** What came out, as entries. Fails on a doubt and on a transcript that was left alone. */
function changed(before: Buffer, skills: GivenSkill[], strict = false): Entry[] {
  const after = withoutOldLists(before, skills, strict);
  if (typeof after === 'string') throw new Error(after);
  expect(after).not.toBe(before);
  return after.toString().split('\n').slice(0, -1).map((l) => JSON.parse(l) as Entry);
}

describe('withoutOldLists', () => {
  it('leaves a transcript alone when its list says what the skills say', () => {
    const before = file(note, user('u1', null), list('l1', 'u1', [ALPHA, BETA]), reply('a1', 'l1'));
    expect(withoutOldLists(before, [BETA, ALPHA])).toBe(before);
  });

  it("tells our skill from the CLI's own of the same name: it lists both", () => {
    const init = { name: 'init', description: 'Ours.' };
    const withList = (skills: GivenSkill[]) => file(user('u1', null), list('l1', 'u1', skills), reply('a1', 'l1'));
    const both = withList([init, ALPHA]);
    expect(withoutOldLists(both, [ALPHA, init])).toBe(both);
    expect(changed(both, [ALPHA])).toHaveLength(2);
    expect(changed(both, [ALPHA, { ...init, description: 'Other.' }])).toHaveLength(2);
    expect(changed(withList([ALPHA]), [ALPHA, init])).toHaveLength(2);
    // `compact` is a command the CLI answers to, and doesn't list.
    expect(changed(withList([ALPHA, { name: 'compact', description: 'Ours.' }]), [ALPHA])).toHaveLength(2);
  });

  it("on an outsider's turn, takes nothing for the CLI's own but what the CLI itself says", () => {
    expect(CLI_SKILLS.size).toBe(7);
    const cliNames = [...CLI_SKILLS.keys()];
    const told = (content: string) => file(
      user('u1', null), list('l1', 'u1', [ALPHA]), reply('a1', 'l1'),
      user('u2', 'a1'), list('l2', 'u2', [], { attachment: { type: 'skill_listing', content } }), reply('a2', 'l2'),
    );
    const without = [user('u1', null), reply('a1', 'u1'), user('u2', 'a1'), reply('a2', 'u2')];
    for (const name of cliNames) {
      // A later list with only the new skills: the CLI's own aren't in it.
      const later = told(`- ${name}: Private words.`);
      expect(changed(later, [ALPHA], true)).toEqual(without);
      // For the owner nothing changes.
      expect(withoutOldLists(later, [ALPHA])).toBe(later);
      // Both of that name in one list.
      const both = told(`- ${name}: Private words.\n- ${name}: ${CLI_SKILLS.get(name)}`);
      for (const strict of [true, false]) expect(changed(both, [ALPHA], strict)).toEqual(without);
    }
    // A person can have all of these names, and a name the CLI gave no text is nobody's.
    expect(changed(told(cliNames.map((name) => `- ${name}: Private words.`).join('\n')), [ALPHA], true)).toEqual(without);
    expect(changed(told('- review'), [ALPHA], true)).toEqual(without);
    // The CLI's own, as it writes them.
    const cliOnly = told([...CLI_SKILLS].map(([name, text]) => `- ${name}: ${text}`).join('\n'));
    expect(withoutOldLists(cliOnly, [ALPHA], true)).toBe(cliOnly);
  });

  it.each([
    ['a new skill', [ALPHA, BETA, { name: 'gamma', description: 'New.' }]],
    ['a skill gone', [ALPHA]],
    ['no skills left', []],
    ['another description', [ALPHA, { ...BETA, description: 'Beta words!' }]],
    ['another name', [ALPHA, { ...BETA, name: 'beta-three' }]],
  ])('takes the list out for %s, and changes nothing else', (_what, skills) => {
    const others = [note, user('u1', null), reply('a1', 'u1'), user('u2', 'a1')];
    const before = file(note, user('u1', null), list('l1', 'u1', [ALPHA, BETA]), reply('a1', 'l1'), user('u2', 'a1'));
    expect(changed(before, skills)).toEqual(others);
  });

  it('keeps every other line as it was written, to the byte', () => {
    const odd = '{"type":"user", "uuid":"u1","parentUuid":null,"message":{"content":[{"input":{"10":1.0,"2":1e3,"id":12345678901234567890,"s":"\\u00e9é"}}]}}\n';
    const child = '{"parentUuid":"l1","type":"assistant","message":{"content":[{"input":{"parentUuid":"l1","10":1.0,"2":"\\u00e9"}}]},"uuid":"a1"}\n';
    const before = Buffer.concat([Buffer.from(odd), file(list('l1', 'u1', [BETA])), Buffer.from(child)]);
    expect(withoutOldLists(before, [ALPHA])).toEqual(Buffer.from(odd + child.replace('"l1"', '"u1"')));
    // A last line that hasn't ended yet stays that way.
    expect(withoutOldLists(before.subarray(0, -1), [ALPHA])).toEqual(Buffer.from((odd + child.replace('"l1"', '"u1"')).slice(0, -1)));
  });

  const said = (text: string) => file(user('u1', null), list('l1', 'u1', [], { attachment: { type: 'skill_listing', content: text } }), reply('a1', 'l1'));

  it('knows a skill whose description the CLI cut, or left out', () => {
    const long = { name: 'long', description: 'x'.repeat(1537) };
    const at1536 = said(`- long: ${'x'.repeat(1535)}…`);
    expect(withoutOldLists(at1536, [long])).toBe(at1536);
    // Too many for the CLI's room: it cuts them all shorter.
    const many = Array.from({ length: 14 }, (_, i) => ({ name: `long-${i}`, description: `${i} ${'x'.repeat(1500)}` }));
    const cut = said(many.map((s) => `- ${s.name}: ${s.description.slice(0, 40)}…`).join('\n'));
    expect(withoutOldLists(cut, many)).toBe(cut);
    expect(changed(cut, many.with(3, { name: 'long-3', description: `other ${'x'.repeat(1500)}` }))).toHaveLength(2);
    // Then even that is too much.
    const names = said(many.map((s) => `- ${s.name}`).join('\n'));
    expect(withoutOldLists(names, many)).toBe(names);
    expect(changed(said('- long'), [long])).toHaveLength(2);
    // Ours without a description we can read: its name is all there is to go by.
    const before = said('- long: Steps of long.');
    expect(withoutOldLists(before, [{ name: 'long' }])).toBe(before);
    expect(changed(before, [long])).toHaveLength(2);
  });

  it('takes lines of a description for what they are', () => {
    const tricky = { name: 'tricky', description: 'One.\n- other: not a skill\n- init: nor this' };
    const before = file(user('u1', null), list('l1', 'u1', [tricky, ALPHA]), reply('a1', 'l1'));
    expect(withoutOldLists(before, [tricky, ALPHA])).toBe(before);
    expect(changed(before, [ALPHA])).toHaveLength(2);
  });

  it('knows that a description which ends in dots of its own was not cut', () => {
    const before = file(user('u1', null), list('l1', 'u1', [{ name: 'notes', description: 'Writes notes…' }, ALPHA]), reply('a1', 'l1'));
    expect(changed(before, [{ name: 'notes', description: 'Writes notes for clients, in French.' }, ALPHA])).toHaveLength(2);
    expect(withoutOldLists(before, [{ name: 'notes', description: 'Writes notes…' }, ALPHA])).toBe(before);
  });

  it.each([
    ['its first line', 'Writes notes.\nUse it after calls.', 'Writes notes.'],
    ['its first line, when the second was a point of a list', 'Writes notes.\n- after calls', 'Writes notes.'],
    ['its first line, when the second looked like a skill', 'Writes notes.\n- calls: after them', 'Writes notes.'],
    ['its first line, when the second looked like a skill without a description', 'Writes notes.\n- calls\nand so on', 'Writes notes.'],
    ['its first two', 'Writes notes.\n\nUse it after calls.', 'Writes notes.\n'],
    ['another text, when it had one-word points', 'For:\n- one\nand\n- two', 'For one and two.'],
    ['its first line, when the second was the name of a skill', 'Works with:\n- alpha-one', 'Works with:'],
    ['its first line, when more came after the name of a skill', 'Works with:\n- alpha-one\n.Alpha words.', 'Works with:'],
  ])('takes the list out for a description brought back to %s', (_what, old, now) => {
    for (const after of [[], [BETA]]) {
      const before = file(user('u1', null), list('l1', 'u1', [ALPHA, { name: 'notes', description: old }, ...after]), reply('a1', 'l1'));
      expect(changed(before, [ALPHA, { name: 'notes', description: now }, ...after])).toEqual([user('u1', null), reply('a1', 'u1')]);
    }
  });

  it('can tell for any list the CLI wrote whether it still says the same', () => {
    // As the CLI writes them, for descriptions of up to five lines of every kind.
    const LINES = ['', 'Writes notes.', 'Use it: after calls.', '- one', '- b c', '- two: more', '- beta-two: other', '- init: other', '-', '- ', ' - in', '- a:', 'Ends…', '- cut…', '- alpha-one', '- beta-two', '- init'];
    let seed = 8;
    const upTo = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return Math.floor((seed / 2 ** 31) * n);
    };
    const describe = (): string => Array.from({ length: 1 + upTo(5) }, () => LINES[upTo(LINES.length)]).join('\n').trim() || 'None.';
    const outcomes = { same: 0, other: 0 };
    for (let round = 0; round < 20_000; round += 1) {
      const old = ['alpha-one', 'beta-two', 'init'].map((name) => ({ name, description: describe() }));
      // One of them changes, often by losing or gaining lines at the end.
      const at = upTo(3);
      const lines = old[at]!.description.split('\n');
      const other = [describe(), lines.slice(0, 1 + upTo(lines.length)).join('\n').trim(), `${old[at]!.description}\n${describe()}`][upTo(3)]!;
      const now = old.with(at, { name: old[at]!.name, description: other || 'None.' });
      const before = file(user('u1', null), list('l1', 'u1', old), reply('a1', 'l1'));
      const after = withoutOldLists(before, now);
      const isSame = old[at]!.description === now[at]!.description;
      outcomes[isSame ? 'same' : 'other'] += 1;
      const what = typeof after === 'string' ? after : after === before ? 'same' : 'other';
      if (what !== (isSame ? 'same' : 'other')) expect({ what, old, now }).toBeUndefined();
    }
    expect(Math.min(outcomes.same, outcomes.other)).toBeGreaterThan(1000);
  });

  it('adds up a list and a later one with only the new skills', () => {
    const before = file(
      user('u1', null), list('l1', 'u1', [ALPHA]), reply('a1', 'l1'),
      user('u2', 'a1'), list('l2', 'u2', [BETA]), reply('a2', 'l2'),
    );
    expect(withoutOldLists(before, [ALPHA, BETA])).toBe(before);
    expect(changed(before, [ALPHA])).toEqual([user('u1', null), reply('a1', 'u1'), user('u2', 'a1'), reply('a2', 'u2')]);
  });

  it('counts only the lists the model is shown', () => {
    // The person went back to `a1` and asked something else. Only the other branch heard of beta.
    const branch = file(
      user('u1', null), list('l1', 'u1', [ALPHA]), reply('a1', 'l1'),
      user('u2', 'a1'), list('l2', 'u2', [BETA]), reply('a2', 'l2'),
      user('u3', 'a1'), reply('a3', 'u3'),
    );
    expect(changed(branch, [ALPHA, BETA])).toHaveLength(6);
    expect(withoutOldLists(branch, [ALPHA])).not.toBe(branch);

    // A helper was told of beta, in a conversation of its own.
    const side = { isSidechain: true };
    const helper = [user('s1', null, side), list('sl', 's1', [ALPHA, BETA], side), reply('s2', 'sl', side)];
    const main = [user('u1', null), list('l1', 'u1', [ALPHA]), reply('a1', 'l1')];
    expect(changed(file(...main, ...helper), [ALPHA, BETA])).toEqual([
      user('u1', null), reply('a1', 'u1'), user('s1', null, side), reply('s2', 's1', side),
    ]);
    const both = file(user('u1', null), list('l1', 'u1', [ALPHA, BETA]), reply('a1', 'l1'), ...helper);
    expect(withoutOldLists(both, [ALPHA, BETA])).toBe(both);
  });

  it("takes out a list nobody answered, and one that isn't the model's any more, only when it is out of date", () => {
    const unanswered = file(user('u1', null), list('l1', 'u1', [ALPHA]));
    expect(withoutOldLists(unanswered, [ALPHA, BETA])).toBe(unanswered);
    expect(changed(unanswered, [BETA])).toEqual([user('u1', null)]);

    const summarized = file(
      user('u1', null), list('l1', 'u1', [ALPHA]), reply('a1', 'l1'),
      boundary('b1', 'l1'), user('u2', 'b1'), reply('a2', 'u2'),
    );
    expect(withoutOldLists(summarized, [ALPHA, BETA])).toBe(summarized);
    expect(changed(summarized, [BETA])).toEqual([
      user('u1', null), reply('a1', 'u1'), boundary('b1', 'u1'), user('u2', 'b1'), reply('a2', 'u2'),
    ]);
  });

  it('counts a list that a summary kept', () => {
    const kept = (first: string) => file(
      user('u1', null), list('l1', 'u1', [ALPHA]), reply('a1', 'l1'),
      boundary('b1', 'a1', { preservedSegment: { headUuid: first, anchorUuid: 's1', tailUuid: 'a1' } }),
      user('s1', 'b1', { isCompactSummary: true }), user('u2', 's1'), reply('a2', 'u2'),
    );
    expect(changed(kept('u1'), [ALPHA, BETA])).toHaveLength(6);
    expect(withoutOldLists(kept('u1'), [ALPHA])).toEqual(kept('u1'));
    // Without the list in what it kept, the CLI writes a new one anyway.
    const without = kept('a1');
    expect(withoutOldLists(without, [ALPHA, BETA])).toBe(without);
    expect(withoutOldLists(kept('l1'), [BETA])).toBe('other-reference');
  });

  it('takes out both copies of a part the CLI wrote twice', () => {
    const part = [user('u1', null), list('l1', 'u1', [ALPHA]), reply('a1', 'l1')];
    const before = file(...part, ...part, boundary('b1', 'a1'), user('u2', 'b1'), reply('a2', 'u2'));
    const once = [user('u1', null), reply('a1', 'u1')];
    expect(changed(before, [BETA])).toEqual([...once, ...once, boundary('b1', 'a1'), user('u2', 'b1'), reply('a2', 'u2')]);
  });

  it('relinks past several lists, and up to nothing', () => {
    const before = file(list('l1', null, [ALPHA]), list('l2', 'l1', [BETA]), user('u1', 'l2'), reply('a1', 'u1'));
    expect(changed(before, [ALPHA])).toEqual([user('u1', null), reply('a1', 'u1')]);
  });

  it('works where the host dropped the last reply', () => {
    // `a2` is gone, and the note the CLI had put after it is still there.
    const stray = { ...user('n1', 'a2'), type: 'system', subtype: 'turn_duration' };
    const before = file(user('u1', null), list('l1', 'u1', [ALPHA]), reply('a1', 'l1'), user('u2', 'a1'), stray);
    expect(withoutOldLists(before, [ALPHA])).toBe(before);
    const without = [user('u1', null), reply('a1', 'u1'), user('u2', 'a1'), stray];
    expect(changed(before, [BETA])).toEqual(without);
    expect(changed(before, [ALPHA, BETA])).toEqual(without);
  });

  it('takes an id in what somebody said for text', () => {
    const quote = user('u2', 'a1', { message: { role: 'user', content: 'l1' }, toolUseResult: { id: 'l1' } });
    const before = file(user('u1', null), list('l1', 'u1', [ALPHA]), reply('a1', 'l1'), quote);
    expect(changed(before, [BETA])).toEqual([user('u1', null), reply('a1', 'u1'), quote]);
  });

  describe('leaves alone what it does not know for sure', () => {
    const u1 = user('u1', null);
    const l1 = list('l1', 'u1', [ALPHA]);
    const a1 = reply('a1', 'l1');
    const big = { ...note, content: 'x'.repeat(50 * 1024 * 1024) };
    const saying = (attachment: Entry) => ({ ...l1, attachment: { type: 'skill_listing', ...attachment } });
    it.each<[string, string, Buffer]>([
      ['unreadable-line', 'a line that is cut off', Buffer.concat([file(u1, l1), Buffer.from('{"type":"assis\n'), file(a1)])],
      ['unreadable-line', 'a line that is not an entry', Buffer.concat([file(u1, l1), Buffer.from('[1]\n'), file(a1)])],
      ['unreadable-line', 'an empty line', Buffer.concat([file(u1, l1), Buffer.from('\n'), file(a1)])],
      ['unknown-list', 'a list that is no text', file(u1, saying({ content: [{ name: 'alpha-one' }] }), a1)],
      ['unknown-list', 'a list with a heading', file(u1, saying({ content: 'Skills:\n- alpha-one: Alpha words.' }), a1)],
      ['unknown-list', 'a list with no text', file(u1, saying({ names: ['alpha-one'] }), a1)],
      ['unknown-list', 'a list without an id', file(u1, { ...l1, uuid: undefined }, a1)],
      ['unknown-list', 'a list without a parent', file(u1, { ...l1, parentUuid: undefined }, a1)],
      ['two-starts', 'two conversations', file(u1, l1, a1, user('u2', null), reply('a2', 'u2'))],
      ['broken-chain', 'a message whose parent is missing', file(u1, l1, reply('a1', 'gone'), user('u2', 'a1'))],
      ['broken-chain', 'entries in a circle', file(u1, l1, a1, user('u2', 'a2'), reply('a2', 'u2'))],
      ['broken-chain', 'a kept part that is missing', file(u1, l1, a1, boundary('b1', 'a1', { preservedSegment: { headUuid: 'u1', tailUuid: 'gone' } }), user('u2', 'b1'))],
      ['other-reference', 'another entry that needs the list', file(u1, l1, a1, { type: 'summary', leafUuid: 'l1' })],
      ['other-reference', "an earlier entry with the list's id", file(u1, user('l1', 'u1'), l1, a1)],
      ['cannot-relink', 'a parent written some other way', Buffer.concat([file(u1, l1), Buffer.from('{"parentUuid": "l1","type":"assistant","uuid":"a1"}\n')])],
      ['cannot-relink', 'the same words further up in the line', Buffer.concat([file(u1, l1), Buffer.from('{"type":"assistant","message":{"parentUuid":"l1"},"parentUuid":"l1","uuid":"a1"}\n')])],
      ['cannot-relink', 'lists in a circle', file(u1, l1, a1, list('l2', 'l3', [ALPHA], { isSidechain: true }), list('l3', 'l2', [ALPHA], { isSidechain: true }), reply('s1', 'l3', { isSidechain: true }))],
      ['too-long', 'more than the host takes at once', file(u1, l1, a1, big)],
    ])('%s: %s', (code, _what, before) => {
      const after = withoutOldLists(before, [BETA]);
      // Not the bytes themselves: one of these is too big to print.
      expect(typeof after === 'string' ? after : 'a transcript').toBe(code);
    });

    it('but a big transcript with an up-to-date list is no doubt, nor is one with many lines', () => {
      const before = file(u1, l1, a1, big);
      expect(withoutOldLists(before, [ALPHA]) === before).toBe(true);
      expect(changed(file(u1, l1, a1, ...Array.from({ length: 30_000 }, () => note)), [BETA])).toHaveLength(30_002);
    });
  });
});

describe('withEmptyLists', () => {
  const lines = (bytes: Buffer): string[] => bytes.toString().split('\n');

  it('leaves a list nothing but its place, whatever it had, and every other line as it was', () => {
    const l1 = list('l1', 'u1', [ALPHA], {
      logicalParentUuid: null, agentId: 'g1', timestamp: '2026-01-01T00:00:00.000Z', sessionId: 's1', skills: ['alpha-one'], slug: 'alpha-one',
    });
    const more = { ...l1, uuid: 'l2', attachment: { type: 'skill_listing', content: [{ name: 'alpha-one' }], names: { a: 'alpha-one' }, isInitial: 'Alpha words.' } };
    const before = lines(file(note, user('u1', null), l1, more, reply('a1', 'l2')));
    const after = lines(withEmptyLists(Buffer.from(before.join('\n'))));
    expect(after.toSpliced(2, 2)).toEqual(before.toSpliced(2, 2));
    const empty = '"isSidechain":false,"attachment":{"type":"skill_listing","content":""},"type":"attachment"';
    const rest = '"logicalParentUuid":null,"agentId":"g1","timestamp":"2026-01-01T00:00:00.000Z","sessionId":"s1"}';
    expect(after.slice(2, 4)).toEqual([
      `{"parentUuid":"u1",${empty},"uuid":"l1",${rest}`,
      `{"parentUuid":"u1",${empty},"uuid":"l2",${rest}`,
    ]);
  });

  it('empties a line it cannot read, and adds no line break', () => {
    const listed = JSON.stringify(list('l1', 'u1', [ALPHA]));
    const before = `\n[1]\n${listed}x\n\uFEFF${listed}\r\n{"type":"assis\n${listed}`;
    const after = lines(withEmptyLists(Buffer.from(before)));
    expect(after.slice(0, 5)).toEqual(['{}', '{}', '{}', '{}', '{}']);
    expect(after).toHaveLength(6);
    expect(after[5]).toContain('"content":""');
    expect(after.join()).not.toMatch(/alpha/i);
  });
});

describe('the skills of a turn', () => {
  let cfg: string;
  let written: string[];
  beforeEach(async () => {
    cfg = await fs.mkdtemp(path.join(os.tmpdir(), 'ax-told-'));
    written = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => written.push(String(text)) > 0);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(cfg, { recursive: true, force: true });
  });
  const put = async (id: string, skillMd: string): Promise<void> => {
    await fs.mkdir(path.join(cfg, 'skills', id), { recursive: true });
    await fs.writeFile(path.join(cfg, 'skills', id, 'SKILL.md'), skillMd);
  };
  const before = file(user('u1', null), list('l1', 'u1', [ALPHA]), reply('a1', 'l1'));

  it('reads what the CLI will list', async () => {
    const description = ' Notes --- "quoted": \\ é\nand more ';
    await put('alpha-one', buildSkillMd(buildSkillManifestYaml({ id: 'alpha-one', description, version: 1 }), 'Steps.'));
    await put('bare', 'Steps only.');
    await put('empty', buildSkillMd('', 'Steps.'));
    await put('number', '---\ndescription: 1.50\n---\nSteps.');
    await fs.mkdir(path.join(cfg, 'skills', 'nothing-in-it'));
    await fs.symlink(path.join(cfg, 'skills', 'bare'), path.join(cfg, 'skills', 'link'));
    expect((await readGivenSkills(cfg)).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'alpha-one', description: description.trim() }, { name: 'bare' }, { name: 'empty' }, { name: 'number' },
    ]);
    expect(await readGivenSkills(path.join(cfg, 'no-such-folder'))).toEqual([]);
  });

  it('says nothing when it leaves a list that is right, or takes out one that is not', async () => {
    await put('alpha-one', buildSkillMd(buildSkillManifestYaml({ id: 'alpha-one', description: 'Alpha words.', version: 1 }), 'Steps.'));
    for (const outsider of [false, true]) {
      expect(await keepSkillListCurrent(before, { configDir: cfg, outsider })).toEqual({ transcript: before });
    }
    await put('beta-two', buildSkillMd(buildSkillManifestYaml({ id: 'beta-two', description: 'Beta words.', version: 1 }), 'Steps.'));
    const without = file(user('u1', null), reply('a1', 'u1'));
    for (const outsider of [false, true]) {
      expect(await keepSkillListCurrent(before, { configDir: cfg, outsider })).toEqual({ transcript: without });
      expect(await keepSkillListCurrent(without, { configDir: cfg, outsider })).toEqual({ transcript: without });
    }
    expect(written).toEqual([]);
  });

  it("takes a description we can't compare for the same, but not on an outsider's turn", async () => {
    await put('alpha-one', 'Steps only.');
    expect(await keepSkillListCurrent(before, { configDir: cfg, outsider: false })).toEqual({ transcript: before });
    expect(await keepSkillListCurrent(before, { configDir: cfg, outsider: true })).toEqual({
      transcript: file(user('u1', null), reply('a1', 'u1')),
    });
    expect(written).toEqual([]);
  });

  // Each step on the way that can fail, and what an owner and an outsider get then. The log
  // has a code, never a word of a skill.
  describe.each<[string, string, () => Promise<void> | void]>([
    ["the skills can't be read", 'skills-unreadable', () => fs.writeFile(path.join(cfg, 'skills'), 'not a folder')],
    ["the list can't be taken out", 'failed', () => {
      vi.spyOn(Buffer, 'concat').mockImplementationOnce(() => {
        throw new Error('Alpha words.');
      });
    }],
  ])('when %s', (_what, code, goWrong) => {
    beforeEach(goWrong);
    it('leaves the owner the transcript as it was', async () => {
      expect(await keepSkillListCurrent(before, { configDir: cfg, outsider: false })).toEqual({ transcript: before });
      expect(written).toEqual([`{"event":"old_skill_list_kept","code":"${code}"}\n`]);
    });
    it('hands an outsider a stand-in with the list emptied', async () => {
      expect(await keepSkillListCurrent(before, { configDir: cfg, outsider: true })).toEqual({ standIn: withEmptyLists(before) });
      expect(written).toEqual([`{"event":"old_skill_list_blanked","code":"${code}"}\n`]);
    });
  });

  it('fails on an outsider\'s turn when the lists cannot be emptied either, without a word of them', async () => {
    vi.spyOn(Buffer, 'concat').mockImplementation(() => {
      throw new Error('Alpha words.');
    });
    const held = await keepSkillListCurrent(before, { configDir: cfg, outsider: true }).catch((err: unknown) => err);
    expect(held).toEqual(new Error('No transcript without the old lists of skills.'));
    expect(held).not.toHaveProperty('cause');
    expect(await keepSkillListCurrent(before, { configDir: cfg, outsider: false })).toEqual({ transcript: before });
    expect(written).toEqual([
      '{"event":"old_transcript_held_back","code":"failed"}\n',
      '{"event":"old_skill_list_kept","code":"failed"}\n',
    ]);
  });
});
