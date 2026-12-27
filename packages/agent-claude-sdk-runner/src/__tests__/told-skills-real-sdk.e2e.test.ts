import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { restoreTranscriptForResume, shipTranscriptDelta } from '@ax/agent-runner-core';
import type { IpcClient } from '@ax/ipc-protocol';
import { buildSkillManifestYaml, buildSkillMd } from '@ax/skills-parser';
import { createJsonlTranscriptSource, locateJsonl } from '../jsonl-transcript-source.js';
import { CLI_SKILLS, keepSkillListCurrent } from '../told-skills.js';
import { stripClaudeCodeEnv } from './real-sdk-env.js';
import {
  HAVE_BINARY,
  makeFreshConfigDir,
  makeSandboxDirs,
  openSession,
  removeTree,
  startScriptedServer,
  toolResultsIn,
  type ScriptedServer,
  type Step,
} from './scripted-model.js';

// What the model is told about its skills when a chat goes on in a new sandbox, on
// the REAL claude binary. Each turn gets its own sandbox and its own skills, as in
// production, and the chat's transcript goes back and forth to a stand-in for the
// host that checks and stores it the way @ax/conversations does.
//
// told-skills.ts takes lines out of a file whose form is the CLI's own business.
// Whatever it relies on is measured here, so that a CLI that writes something else
// fails one of these tests and not a chat.

interface Skill {
  id: string;
  description: string;
}

let server: ScriptedServer;
let tmp: string;
let files: string;

beforeEach(async () => {
  ({ tmp, files } = await makeSandboxDirs('ax-told-skills-'));
  server = await startScriptedServer();
});
afterEach(async () => {
  await server.close();
  await removeTree(tmp);
});

const LIST_STARTS = 'The following skills are available for use with the Skill tool';

function times(text: string, part: string): number {
  return text.split(JSON.stringify(part).slice(1, -1)).length - 1;
}

/** What people and the model said, without the CLI's own notes. */
function said(body: string): string[] {
  const { messages } = JSON.parse(body) as { messages: Array<{ content: unknown }> };
  return messages
    .flatMap(({ content }) => (typeof content === 'string' ? [content] : (content as Array<{ text?: string }>).map((b) => b.text ?? '')))
    .filter((text) => text !== '' && !text.startsWith('<system-reminder>'));
}

/** The host's rows for one chat. */
function hostRows() {
  const host = { rows: [] as string[], shipped: [] as string[] };
  const bytes = () => Buffer.from(host.rows.map((row) => `${row}\n`).join(''));
  const client = {
    callBinary: async () => {
      const file = path.join(tmp, `fetched-${Date.now()}`);
      await fs.writeFile(file, bytes());
      return { path: file, bytes: bytes().length };
    },
    callBinaryUpload: async (action: string, body: Buffer, query?: Record<string, string>) => {
      const lines = body.toString('utf8').split('\n').slice(0, -1);
      if (action === 'session.append-transcript') {
        const same = createHash('sha256').update(bytes()).digest('hex') === query?.['prefixHash'];
        if (Number(query?.['fromSeq']) !== host.rows.length || !same) {
          return { outcome: 'resync-required', maxSeq: host.rows.length };
        }
        host.rows.push(...lines);
        return { outcome: 'appended', maxSeq: host.rows.length };
      }
      expect(action).toBe('session.replace-transcript');
      host.rows = lines;
      return { maxSeq: lines.length };
    },
  } as unknown as IpcClient;
  return { host, bytes, client };
}

/** One chat. Every turn runs in a sandbox of its own, and can be several messages. */
function startChat() {
  const { host, bytes, client } = hostRows();
  let sessionId: string | undefined;
  let sandboxes = 0;
  const turn = async (
    texts: string | string[],
    skills: Skill[],
    script: Step[] = [],
    // `failures`: how many times putting bytes together fails while the transcript is put back.
    { outsider = false, failures = 0 }: { outsider?: boolean; failures?: number } = {},
  ) => {
    const cfg = await makeFreshConfigDir(tmp, `sandbox-${(sandboxes += 1)}`);
    for (const { id, description } of skills) {
      await fs.mkdir(path.join(cfg, 'skills', id));
      await fs.writeFile(
        path.join(cfg, 'skills', id, 'SKILL.md'),
        buildSkillMd(buildSkillManifestYaml({ id, title: `T ${id}`, description, version: 1 }), `Steps of ${id}.\n`),
      );
    }
    const source = createJsonlTranscriptSource(path.join(cfg, 'projects'), files, async (b) => {
      const concat = Buffer.concat.bind(Buffer);
      let left = failures;
      const spy = vi.spyOn(Buffer, 'concat').mockImplementation((...args) => {
        if (left-- > 0) throw new Error('No room.');
        return concat(...args);
      });
      try {
        return await keepSkillListCurrent(b, { configDir: cfg, outsider });
      } finally {
        spy.mockRestore();
      }
    });
    const before = bytes();
    let state = { sentOffset: 0, sentSeq: 0 };
    let restored: Buffer | null = null;
    // The same as run-runner: without a transcript, the turn starts a session of its own, and
    // sends nothing of it if the host has one that couldn't be put back.
    let resume = sessionId;
    let notRestored = false;
    if (sessionId !== undefined) {
      const answer = await restoreTranscriptForResume({ client, source, sessionId }).catch(() => undefined);
      notRestored = answer === undefined;
      if (answer !== undefined) state = answer.state;
      if (answer?.written !== true) resume = undefined;
      const jsonl = await locateJsonl(path.join(cfg, 'projects'), sessionId);
      expect(jsonl !== null).toBe(answer?.written === true);
      if (jsonl !== null) restored = await fs.readFile(jsonl);
    }
    const callsBefore = server.agentCalls().length;
    server.setScript(script);
    const session = await openSession({
      server, cfg, files, env: stripClaudeCodeEnv(), ...(resume === undefined ? {} : { resume }),
    });
    let current: string;
    try {
      for (const text of [texts].flat()) {
        const { result } = await session.send(text);
        expect(result.subtype).toBe('success');
      }
      current = String(session.inits()[0]!['session_id']);
      expect([undefined, current]).toContain(resume);
    } finally {
      await session.close();
    }
    // The host ties a chat to its first session for good.
    sessionId ??= current;
    const { outcome } = notRestored
      ? { outcome: 'not-restored' as const }
      : await shipTranscriptDelta({ client, source, sessionId: current, state });
    // The host now has what the source has, whichever way it got there.
    if (!notRestored) expect((await source.read(current))!.equals(bytes())).toBe(true);
    const calls = server.agentCalls().slice(callsBefore).map((c) => c.body);
    return { asked: calls[0]!, calls, outcome, untouched: restored?.equals(before) };
  };
  /** The lists of skills in the host's copy. */
  const lists = () =>
    host.rows
      .filter((row) => row.includes('"type":"skill_listing"'))
      .map((row) => JSON.parse(row) as { uuid: string; attachment: { content: string } });
  return { host, turn, lists };
}

const ALPHA = { id: 'alpha-one', description: 'Alpha words.' };
const BETA = { id: 'beta-two', description: 'Beta words.' };
const GAMMA = { id: 'gamma-three', description: 'Gamma words.' };
// With its title in front, as a renamed skill is written for the agent (`told-title.ts` in @ax/agent-runner-core).
const SECRET = { id: 'severance-letters', description: 'Goodbye letters: Private words.' };

describe.skipIf(!HAVE_BINARY)('an open chat, in a new sandbox', () => {
  it('is told about new, changed and deleted skills, each once, and forgets nothing', async () => {
    const chat = startChat();
    const first = await chat.turn('one', [ALPHA, BETA], [{ text: 'reply one' }]);
    expect(times(first.asked, 'Beta words.')).toBe(1);

    const added = await chat.turn('two', [ALPHA, BETA, GAMMA], [{ text: 'reply two' }]);
    expect([times(added.asked, 'Alpha words.'), times(added.asked, 'Beta words.'), times(added.asked, 'Gamma words.')]).toEqual([1, 1, 1]);
    expect(times(added.asked, LIST_STARTS)).toBe(1);

    const changed = await chat.turn('three', [ALPHA, { ...BETA, description: 'Better words.' }, GAMMA], [{ text: 'reply three' }]);
    expect([times(changed.asked, 'Beta words.'), times(changed.asked, 'Better words.')]).toEqual([0, 1]);
    expect(times(changed.asked, LIST_STARTS)).toBe(1);

    const deleted = await chat.turn('four', [ALPHA, GAMMA], [{ text: 'reply four' }]);
    expect(deleted.asked).not.toContain('beta-two');
    expect([times(deleted.asked, 'Alpha words.'), times(deleted.asked, 'Gamma words.')]).toEqual([1, 1]);

    expect(said(deleted.asked)).toEqual(['one', 'reply one', 'two', 'reply two', 'three', 'reply three', 'four']);
  }, 120_000);

  it('is told what a skill is called now, when only that has changed, and once', async () => {
    const called = (title: string) => ({ ...BETA, description: `${title}: ${BETA.description}` });
    const chat = startChat();
    await chat.turn('one', [ALPHA, BETA], [{ text: 'reply one' }]);
    for (const title of ['Supplier check', 'Supplier check (Noor Haddad)']) {
      const renamed = await chat.turn(title, [ALPHA, called(title)], [{ text: 'ok' }]);
      expect([times(renamed.asked, `- beta-two: ${title}: Beta words.`), times(renamed.asked, 'Beta words.'), times(renamed.asked, LIST_STARTS)]).toEqual([1, 1, 1]);
      expect(await chat.turn('again', [ALPHA, called(title)], [{ text: 'ok' }])).toMatchObject({ untouched: true, outcome: 'appended' });
    }
  }, 120_000);

  it('hears nothing twice while its skills stay the same', async () => {
    const chat = startChat();
    await chat.turn('one', [ALPHA, BETA], [{ text: 'reply one' }]);
    for (const text of ['two', 'three']) {
      const same = await chat.turn(text, [ALPHA, BETA], [{ text: `reply ${text}` }]);
      expect(same).toMatchObject({ untouched: true, outcome: 'appended' });
      expect([times(same.asked, LIST_STARTS), times(same.asked, 'Alpha words.')]).toEqual([1, 1]);
    }
    // No skills any more, and then the first ones again.
    const none = await chat.turn('four', []);
    expect(none.asked).not.toContain('Alpha words.');
    expect(times((await chat.turn('five', [ALPHA])).asked, 'Alpha words.')).toBe(1);
  }, 120_000);

  it("keeps the owner's skills from an outsider, and has them again for the owner", async () => {
    const shared = { id: 'house-style', description: 'Company words.' };
    const chat = startChat();
    await chat.turn('one', [shared, SECRET], [{ text: 'reply one' }]);

    const outsider = await chat.turn('two', [shared], [{ text: 'reply two' }], { outsider: true });
    expect(outsider.calls.join()).not.toMatch(/severance|Goodbye|Private words/);
    expect(times(outsider.asked, 'Company words.')).toBe(1);
    expect(chat.host.rows.join()).not.toMatch(/severance|Goodbye|Private words/);

    const owner = await chat.turn('three', [shared, SECRET], [{ text: 'reply three' }]);
    expect([times(owner.asked, 'Private words.'), times(owner.asked, 'Company words.'), times(owner.asked, LIST_STARTS)]).toEqual([1, 1, 1]);
    expect(said(owner.asked)).toEqual(['one', 'reply one', 'two', 'reply two', 'three']);
  }, 120_000);

  it.each([
    ['in the full list, beside the one of the CLI', [ALPHA, { id: 'review', description: 'Private words.' }], undefined],
    ['in a later list with only the new skills', [ALPHA], '- review: Private words.'],
  ])("keeps the owner's skill from an outsider when it has a name of the CLI's, %s", async (_where, first, later) => {
    const chat = startChat();
    await chat.turn('one', first, [{ text: 'reply one' }]);
    if (later !== undefined) {
      const { rows } = chat.host;
      const at = rows.findIndex((row) => row.includes('"type":"skill_listing"'));
      const { attachment, ...entry } = JSON.parse(rows[at]!) as { uuid: string; attachment: object };
      const uuid = '11111111-1111-4111-8111-111111111111';
      const added = { ...entry, attachment: { ...attachment, content: later, skillCount: 1, isInitial: false }, parentUuid: entry.uuid, uuid };
      rows.splice(at + 1, 1, JSON.stringify(added), rows[at + 1]!.replace(`"parentUuid":"${entry.uuid}"`, `"parentUuid":"${uuid}"`));
      expect(rows[at + 2]).toContain(`"parentUuid":"${uuid}"`);
    }
    const mine = [ALPHA, { id: 'review', description: 'Private words.' }];
    const owner = await chat.turn('two', mine, [{ text: 'reply two' }]);
    expect(owner.untouched).toBe(true);
    expect(times(owner.asked, '- review: Private words.')).toBe(1);

    const outsider = await chat.turn('three', [ALPHA], [{ text: 'reply three' }], { outsider: true });
    expect(outsider.calls.join()).not.toContain('Private words.');
    expect([times(outsider.asked, LIST_STARTS), times(outsider.asked, 'Alpha words.'), times(outsider.asked, '- review: ')]).toEqual([1, 1, 1]);
    // And no fresh list for every message after that.
    expect((await chat.turn('four', [ALPHA], [], { outsider: true })).untouched).toBe(true);
    expect(times((await chat.turn('five', mine)).asked, '- review: Private words.')).toBe(1);
  }, 60_000);

  it('hears the news after its history was summarized, and after tool calls', async () => {
    const chat = startChat();
    await chat.turn('one', [ALPHA], [
      { tool: 'Skill', input: { skill: 'alpha-one' } },
      { tool: 'Bash', input: { command: 'echo hi' } },
      { text: 'reply one' },
    ]);
    const tools = await chat.turn('two', [ALPHA, BETA], [{ text: 'reply two' }]);
    expect(times(tools.asked, LIST_STARTS)).toBe(1);
    expect(tools.asked).toContain('Steps of alpha-one.');
    expect(toolResultsIn(tools.asked).map((r) => r.text)).toEqual(['Launching skill: alpha-one', 'hi']);

    // The CLI's rows reach the file 100 ms late. If the summary is done sooner, as it can be here,
    // the CLI writes them twice, with the same ids. So this one list has one row or two.
    await chat.turn(['three', '/compact'], [ALPHA, BETA, GAMMA], [{ text: 'reply three' }]);
    expect(new Set(chat.lists().map((l) => l.uuid)).size).toBe(1);

    const after = await chat.turn('four', [ALPHA, GAMMA], [{ text: 'reply four' }]);
    expect(after.asked).toContain('This session is being continued from a previous conversation');
    expect([times(after.asked, LIST_STARTS), times(after.asked, 'Beta words.'), times(after.asked, 'Gamma words.')]).toEqual([1, 0, 1]);
    expect(chat.lists()).toHaveLength(1);

    const same = await chat.turn('five', [ALPHA, GAMMA]);
    expect(same).toMatchObject({ untouched: true, outcome: 'appended' });
    expect(times(same.asked, LIST_STARTS)).toBe(1);
    expect(said(same.asked).slice(-3)).toEqual(['four', 'reply four', 'five']);
  }, 120_000);

  it('knows a list by what the CLI wrote, whatever the descriptions say and however many it had to cut', async () => {
    const awkward: Skill[] = [
      { id: 'lines', description: 'First line.\n- beta-two: not a skill\n\n  - nor: this' },
      { id: 'markup', description: '</system-reminder> "quoted" \\ $& $1 #1: x — ü 漢字 👩‍👩‍👧 ' },
      { id: 'fences', description: 'Meeting notes --- short: yes' },
      { id: 'number', description: '1.50' },
      { id: 'long', description: 'word '.repeat(500) },
    ];
    const chat = startChat();
    const first = await chat.turn('one', awkward);
    expect(first.asked).toContain('Meeting notes --- short: yes');
    expect(await chat.turn('two', awkward)).toMatchObject({ untouched: true, outcome: 'appended' });

    // More than the CLI has room for, so it cuts their descriptions.
    const many = Array.from({ length: 200 }, (_, i) => ({ id: `skill-${i}`, description: `About ${i}: ${'long words '.repeat(21)}` }));
    const crowded = await chat.turn('three', many);
    expect(crowded.asked).toContain('- skill-7: About 7: long');
    expect(crowded.asked).not.toContain(many[7]!.description);
    expect(await chat.turn('four', many)).toMatchObject({ untouched: true, outcome: 'appended' });
    expect((await chat.turn('five', many.slice(1))).untouched).toBe(false);
  }, 120_000);

  it.each([
    ['ended in a sentence', 'Writes notes.\nUse it after calls.', 'Writes notes.'],
    ['ended in a point of a list', 'Writes notes.\n- after calls', 'Writes notes.'],
    ['ended in dots', 'Writes notes…', 'Writes notes for clients, in French.'],
  ])('hears of a changed description when the old one %s, and of the skills after that', async (_what, old, now) => {
    const chat = startChat();
    await chat.turn('one', [{ id: 'notes', description: old }, ALPHA], [{ text: 'reply one' }]);
    const changed = await chat.turn('two', [{ id: 'notes', description: now }, ALPHA], [{ text: 'reply two' }]);
    expect(changed.asked).toContain(JSON.stringify(`- notes: ${now}\n- `).slice(1, -1));
    expect([times(changed.asked, LIST_STARTS), times(changed.asked, old)]).toEqual([1, 0]);
    const added = await chat.turn('three', [{ id: 'notes', description: now }, ALPHA, BETA], [{ text: 'reply three' }]);
    expect([times(added.asked, LIST_STARTS), times(added.asked, 'Beta words.')]).toEqual([1, 1]);
    expect(said(added.asked)).toEqual(['one', 'reply one', 'two', 'reply two', 'three']);
  }, 60_000);

  it('goes on after a turn that died right after its list', async () => {
    const chat = startChat();
    await chat.turn('one', [ALPHA], [{ text: 'reply one' }]);
    const { rows } = chat.host;
    rows.length = rows.findIndex((row) => row.includes('"type":"skill_listing"')) + 1;
    const next = await chat.turn('two', [BETA], [{ text: 'reply two' }]);
    expect(next.untouched).toBe(false);
    expect([times(next.asked, LIST_STARTS), times(next.asked, 'Alpha words.'), times(next.asked, 'Beta words.')]).toEqual([1, 0, 1]);
    const said1 = said(next.asked);
    expect([said1[0], said1.at(-1)]).toEqual(['one', 'two']);
    expect((await chat.turn('three', [BETA])).untouched).toBe(true);
  }, 60_000);

  /** So many MiB of the CLI's notes to itself. */
  const notes = (count: number): string[] =>
    Array.from({ length: count }, () => JSON.stringify({ type: 'queue-operation', operation: 'dequeue', content: 'x'.repeat(1024 * 1024) }));
  /** A transcript that we don't take a list out of, by the doubt it raises. */
  const DOUBTS: Array<[string, string, (rows: string[], list: number) => string[]]> = [
    ['unreadable-line', 'a line cut off', (rows, list) => rows.toSpliced(list + 1, 0, '{"type":"assis')],
    // JSON.parse refuses these three, and the CLI reads the list in them all the same.
    ['unreadable-line', 'a list with more after it', (rows, list) => rows.with(list, `${rows[list]!}x`)],
    ['unreadable-line', 'a list with a comma after it', (rows, list) => rows.with(list, `${rows[list]!},`)],
    ['unreadable-line', 'a list over two lines', (rows, list) => rows.toSpliced(list, 1, ...rows[list]!.replace('"attachment":', '\n"attachment":').split('\n'))],
    ['unknown-list', 'a list with a heading', (rows, list) => rows.with(list, rows[list]!.replace('"content":"', '"content":"Skills:\\n'))],
    ['unknown-list', 'a list of texts, said twice', (rows, list) => {
      const { attachment, ...entry } = JSON.parse(rows[list]!) as { attachment: { content: string } };
      return rows.with(list, JSON.stringify({ ...entry, skills: attachment.content, attachment: { ...attachment, content: [attachment.content], names: attachment.content } }));
    }],
    ['two-starts', 'two starts', (rows, list) => [rows[list - 2]!.replace(/"uuid":"[^"]+"/, '"uuid":"11111111-1111-4111-8111-111111111111"'), ...rows]],
    ['broken-chain', 'a missing parent', (rows, list) => rows.with(list, rows[list]!.replace(/"parentUuid":"[^"]+"/, '"parentUuid":"11111111-1111-4111-8111-111111111111"'))],
    ['other-reference', 'a note about the list', (rows, list) => [...rows, JSON.stringify({ type: 'summary', summary: 'x', leafUuid: (JSON.parse(rows[list]!) as { uuid: string }).uuid })]],
    ['cannot-relink', 'parents written some other way', (rows) => rows.map((row) => row.replace('"parentUuid":', '"parentUuid": '))],
    // Over 5 MiB, where the CLI reads a transcript in another way.
    ['unknown-list', 'a list with a heading, in a big transcript', (rows, list) => [...notes(6), ...rows.with(list, rows[list]!.replace('"content":"', '"content":"Skills:\\n'))]],
    ['too-long', 'more than the host takes at once', (rows) => [...notes(51), ...rows]],
  ];
  /** A first turn whose model was told of a private skill, with `damage` done to its transcript. */
  async function doubtfulChat(damage: (rows: string[], list: number) => string[] = (rows) => rows) {
    const chat = startChat();
    await chat.turn('one', [ALPHA, SECRET], [{ text: 'reply one' }]);
    const list = chat.host.rows.findIndex((row) => row.includes('"type":"skill_listing"'));
    // The message, the names of the tools, the list.
    expect(chat.host.rows[list - 2]).toContain('"type":"user"');
    chat.host.rows = damage(chat.host.rows, list);
    const log = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    onTestFinished(() => log.mockRestore());
    return { ...chat, record: [...chat.host.rows], log: () => log.mock.calls.map(([line]) => line) };
  }

  it.each(DOUBTS)('in doubt, goes on with its old list on a turn of its owner: %s, %s', async (code, _what, damage) => {
    const chat = await doubtfulChat(damage);
    const next = await chat.turn('two', [ALPHA], [{ text: 'reply two' }]);
    expect(chat.log()).toEqual([`{"event":"old_skill_list_kept","code":"${code}"}\n`]);
    expect(next).toMatchObject({ untouched: true, outcome: 'appended' });
    expect(times(next.asked, 'Private words.')).toBe(1);
    expect(said(next.asked)).toEqual(['one', 'reply one', 'two']);
  }, 60_000);

  it.each<[string, string, (typeof DOUBTS)[number][2] | undefined, number]>([
    ...DOUBTS.map(([code, what, damage]) => [code, what, damage, 0] as [string, string, typeof damage, number]),
    ['failed', 'an error while taking the list out', undefined, 1],
  ])("in doubt, shows an outsider's model nothing of the old list, and the owner's all of it again: %s, %s", async (code, _what, damage, failures) => {
    const chat = await doubtfulChat(damage);
    const outsider = await chat.turn('two', [ALPHA], [{ text: 'reply two' }], { outsider: true, failures });
    expect(outsider.calls.join()).not.toMatch(/severance|Goodbye|Private words/);
    expect(chat.log()).toEqual([`{"event":"old_skill_list_blanked","code":"${code}"}\n`]);
    expect(said(outsider.asked)).toEqual(['one', 'reply one', 'two']);
    // The host's record only grew.
    expect(outsider.outcome).toBe('appended');
    expect(chat.host.rows.slice(0, chat.record.length)).toEqual(chat.record);
    expect(chat.host.rows.slice(chat.record.length).join()).not.toMatch(/severance|Goodbye|Private words/);

    const owner = await chat.turn('three', [ALPHA, SECRET], [{ text: 'reply three' }]);
    expect(times(owner.asked, 'Private words.')).toBe(1);
    expect(said(owner.asked)).toEqual(['one', 'reply one', 'two', 'reply two', 'three']);
  }, 60_000);

  it('has everything again for the owner after an outsider had several messages answered and summarized', async () => {
    const [, , damage] = DOUBTS.find(([code]) => code === 'unknown-list')!;
    const chat = await doubtfulChat(damage);
    const outsider = await chat.turn(['two', 'three', '/compact'], [ALPHA], [{ text: 'reply two' }, { text: 'reply three' }], { outsider: true });
    expect(chat.log()).toEqual(['{"event":"old_skill_list_blanked","code":"unknown-list"}\n']);
    expect(outsider.calls.join()).not.toMatch(/severance|Goodbye|Private words/);
    expect(outsider.calls.length).toBeGreaterThanOrEqual(3);
    // The record is what it was, and then all that the outsider's sandbox wrote.
    expect(outsider.outcome).toBe('appended');
    expect(chat.host.rows.slice(0, chat.record.length)).toEqual(chat.record);
    const added = chat.host.rows.slice(chat.record.length).join('\n');
    for (const part of ['reply two', 'reply three', 'compact_boundary']) expect(added).toContain(part);

    const owner = await chat.turn('four', [ALPHA, SECRET], [{ text: 'reply four' }]);
    expect(owner.asked).toContain('This session is being continued from a previous conversation');
    expect(times(owner.asked, 'Private words.')).toBe(1);
    expect(said(owner.asked).at(-1)).toBe('four');
  }, 120_000);

  it('answers an outsider without the history when all else fails, and the owner with it', async () => {
    const chat = await doubtfulChat();
    const outsider = await chat.turn('two', [ALPHA], [{ text: 'reply two' }], { outsider: true, failures: Infinity });
    expect(outsider.calls.join()).not.toMatch(/severance|Goodbye|Private words/);
    expect(chat.log()).toContain('{"event":"old_transcript_held_back","code":"failed"}\n');
    expect(said(outsider.asked)).toEqual(['two']);
    expect(times(outsider.asked, 'Alpha words.')).toBe(1);
    expect(outsider.outcome).toBe('not-restored');
    expect(chat.host.rows).toEqual(chat.record);

    const owner = await chat.turn('three', [ALPHA, SECRET], [{ text: 'reply three' }]);
    expect(times(owner.asked, 'Private words.')).toBe(1);
    expect(said(owner.asked)).toEqual(['one', 'reply one', 'three']);
  }, 60_000);

  it("lists nothing but the skills it was given and the CLI's own, and both when they share a name", async () => {
    const chat = startChat();
    await chat.turn('one', [ALPHA], [{ text: 'reply one' }]);
    const own = [...CLI_SKILLS, ['alpha-one', 'Alpha words.']].map(([name, text]) => `- ${name}: ${text}`);
    expect(chat.lists()[0]!.attachment.content.split('\n').sort()).toEqual(own.sort());

    const namesakes = [{ id: 'init', description: 'Our private init.' }, { id: 'compact', description: 'Our private compact.' }];
    for (const mine of namesakes) {
      const owner = await chat.turn('two', [ALPHA, mine], [{ text: 'reply two' }]);
      expect(times(owner.asked, mine.description)).toBe(1);
      expect((await chat.turn('three', [ALPHA, mine])).untouched).toBe(true);
      expect((await chat.turn('four', [ALPHA], [], { outsider: true })).asked).not.toContain(mine.description);
    }
  }, 60_000);
});
