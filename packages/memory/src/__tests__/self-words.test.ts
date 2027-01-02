import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentContext, LlmCallOutput } from '@ax/core';
import { afterEach, describe, expect, it } from 'vitest';

import { MEMORY_EXPORT_FLUSH_HOOK } from '../exporter.js';
import { scanFacts } from '../facts-scan.js';
import { OBSERVER_RUN_EVENT } from '../failure.js';
import { withSubjectOfToday } from '../member-names.js';
import { MEMORY_NOTE_TOOL_HOOK, PERSON_IN_SHARED_MESSAGE, TEAM_PERSON_KEY_MESSAGE } from '../note-tool.js';
import { checkPrompt, type Reader } from '../pages-prompts.js';
import { MEMORY_RECALL_RECEIPTS_HOOK } from '../recall-receipts.js';
import { MEMORY_RECALL_TOOL_HOOK } from '../recall-tool.js';
import type { MemoryPagesOutput, MemoryRecallReceiptsOutput, MemoryUsedStatement } from '../types.js';
import {
  ALICE,
  answerSpeakerNames,
  BOB,
  engineRecord,
  eventsNamed,
  fixInChat,
  makeMemoryHarness,
  type MemoryHarness,
  type MemoryHarnessOptions,
} from './harness.js';
import { row } from './pages-harness.js';
import { pagesModel } from './pages-model.js';

/**
 * A subject stored as plain "you" (or "me", "the user", …) says nothing about who
 * was meant. Where other people's memories are in the same store, it must not read
 * as the person who asks. Everything here goes through a surface somebody reads.
 */

const JAN = '2026-01-01T00:00:00Z';
const CONV = 'conv-1';

/** What the page, the block and the evidence table call the person talking, and how else it can be written. */
const SELF_WORDS = [
  'you',
  'You',
  ' You.',
  'YOU',
  'yourself',
  'User',
  'the user',
  'the_user',
  'i',
  'I',
  'me',
  'myself',
  '\uff59\uff4f\uff55', // fullwidth "you"
  'y\u200bou', // a zero-width space inside
  'yo\u{e0061}u', // a tag character inside
  'you\u3164', // a filler after it, which Unicode calls a letter
  // Printed without what nobody sees in them, these two are the key `user:abc`.
  'user\u3164:abc',
  'user\ufe0f:abc',
  // And these two where an underscore is shown as a space.
  '_user:abc',
  'user_:abc',
];
/** Nothing a person can see: without a word for it, a page takes the memory for the reader's own. */
const BLANK = ['\u200b', '\u3164\ufe0f', '_\u200b_'];
/** Also a company, a country, a mine and a thing with "you" in its name. */
const NAMES_OF_THINGS = ['we', 'us', 'mine', 'my', 'you_media', 'user_research', 'users'];

const TEAM: MemoryHarnessOptions['agent'] = { visibility: 'team' };

const open: MemoryHarness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const h of open.splice(0)) await h.teardown();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** An agent with a memory about each of these, all of them from Bob. The value says which. */
async function agentWith(
  abouts: readonly string[],
  options: MemoryHarnessOptions = {},
  owner = BOB,
): Promise<{ h: MemoryHarness; files: () => Promise<Map<string, string>> }> {
  const hostRoot = await mkdtemp(join(tmpdir(), 'ax-self-words-'));
  dirs.push(hostRoot);
  const volume = { hostRoot, backing: { server: 'nfs.internal', exportPath: '/srv/ax/memory' } };
  const h = await makeMemoryHarness({ exports: { debounceMs: 5, volume } }, { agent: TEAM, storage: true, ...options });
  open.push(h);
  await engineRecord(
    h.bus,
    h.ctx({ userId: owner }),
    abouts.map((about, n) => ({
      about,
      relation: 'likes',
      value: `tea number ${n}`,
      when: JAN,
      ownerUserId: owner,
      conversationId: CONV,
      audience: 'shared' as const,
    })),
  );
  const files = async (): Promise<Map<string, string>> => {
    await h.bus.call(MEMORY_EXPORT_FLUSH_HOOK, h.ctx({ userId: owner }), {});
    const found = (await readdir(hostRoot, { recursive: true, withFileTypes: true })).filter((e) => e.isFile());
    return new Map(
      await Promise.all(
        found.map(async (e) => [e.name, await readFile(join(e.parentPath, e.name), 'utf-8')] as const),
      ),
    );
  };
  return { h, files };
}

async function aboutTexts(h: MemoryHarness, ctx: AgentContext): Promise<(string | undefined)[]> {
  return (await h.recall({ limit: 100 }, ctx)).statements.map((s) => s.aboutText);
}

/** The subject of each row in what `memory_recall` answers the model. */
async function evidence(h: MemoryHarness, ctx: AgentContext): Promise<string[]> {
  const text = await h.bus.call<unknown, string>(MEMORY_RECALL_TOOL_HOOK, ctx, { input: { query: 'tea number' } });
  return [...text.matchAll(/\| ([^|]*) likes: tea number \d+ \|$/gm)].map((m) => m[1]!);
}

async function block(h: MemoryHarness, ctx: AgentContext): Promise<string> {
  const out = await h.bus.call<unknown, { recall?: string }>('system-prompt:augment:optional:memory', ctx, {});
  return out.recall ?? '';
}

describe('a memory about "you", read by somebody else', () => {
  it.each(SELF_WORDS)('stored as %j, it reads "someone" on a team agent', async (about) => {
    const { h, files } = await agentWith([about]);
    const alice = h.ctx({ userId: ALICE });

    expect(await aboutTexts(h, alice)).toEqual(['someone']);
    expect(await evidence(h, alice)).toEqual(['someone']);

    const injected = await block(h, alice);
    expect(injected).toContain('- 2026-01-01 — someone likes: tea number 0 ');
    expect(injected).toContain('I also hold memory about: someone (1, Jan 2026).');

    const exported = await files();
    expect(exported.get('recent.md')).toContain('2026-01-01 · someone · likes · tea number 0');
    const [name, page] = [...exported].find(([, text]) => text.startsWith('# someone\n'))!;
    expect(page).toContain('likes · tea number 0');
    // The name of the file is read too, by an agent that lists them.
    expect(name).toMatch(/^h-[0-9a-f]+\.md$/);
  });

  it.each(BLANK)('a subject nobody can see (%j) reads "someone" as well', async (about) => {
    const { h, files } = await agentWith([about]);
    const alice = h.ctx({ userId: ALICE });
    expect(await aboutTexts(h, alice)).toEqual(['someone']);
    expect(await evidence(h, alice)).toEqual(['someone']);
    expect(await block(h, alice)).toContain('- 2026-01-01 — someone likes: tea number 0 ');
    const [name] = [...(await files())].find(([, text]) => text.startsWith('# someone\n'))!;
    expect(name).toMatch(/^h-[0-9a-f]+\.md$/);
    expect(withSubjectOfToday({ about, aboutText: about }, true)).toEqual({ about, aboutText: 'someone' });
  });

  it('a key with no id in it reads the same wherever it is shown', async () => {
    const shared = await agentWith(['user:']);
    const alice = shared.h.ctx({ userId: ALICE });
    expect([await aboutTexts(shared.h, alice), await evidence(shared.h, alice)]).toEqual([['someone'], ['someone']]);
    expect(await block(shared.h, alice)).toContain('— someone likes: tea number 0 ');

    const { h } = await agentWith(['user:'], { agent: { visibility: 'personal' } }, ALICE);
    expect([await aboutTexts(h, h.ctx()), await evidence(h, h.ctx())]).toEqual([['user:'], ['user:']]);
    expect(await block(h, h.ctx())).toContain('— user: likes: tea number 0 ');
  });

  it('and on a personal agent shared with other people', async () => {
    const { h } = await agentWith(['you'], { agent: { shared: true, members: new Set([BOB]) } });
    for (const userId of [ALICE, BOB]) {
      expect(await aboutTexts(h, h.ctx({ userId }))).toEqual(['someone']);
      expect(await block(h, h.ctx({ userId }))).not.toMatch(/\byou (likes|\()/);
    }
  });

  it.each(['team', 'personal'] as const)("in an outsider's turn on a %s agent", async (visibility) => {
    const { h } = await agentWith(['you', 'the_user'], { agent: { visibility } }, ALICE);
    const outsider = h.ctx({ source: 'external', audience: 'shared' });
    expect(await aboutTexts(h, outsider)).toEqual(['someone', 'someone']);
    expect(await evidence(h, outsider)).toEqual(['someone', 'someone']);
    expect(await block(h, outsider)).not.toMatch(/\b(you|user) (likes|\()/);
  });

  it("nobody's key gets to an outsider, on an agent that was shared once", async () => {
    const keys = [`user:${BOB}`, 'user\u3164:abc', 'User:abc'];
    const { h } = await agentWith(keys, { agent: { visibility: 'personal' } }, ALICE);
    const outsider = h.ctx({ source: 'external', audience: 'shared' });
    expect((await aboutTexts(h, outsider)).sort()).toEqual(['a teammate', 'someone', 'someone']);
    const injected = await block(h, outsider);
    expect(injected).toContain('a teammate likes: tea number 0 ');
    for (const text of [injected, (await evidence(h, outsider)).join()]) expect(text).not.toMatch(/user:/i);
  });

  it('their own key still reads "you", and things keep their names', async () => {
    const { h } = await agentWith([`user:${ALICE}`, 'assistant', 'acme_corp', ...NAMES_OF_THINGS]);
    const alice = h.ctx({ userId: ALICE });
    expect((await aboutTexts(h, alice)).sort()).toEqual(
      ['you', 'assistant', 'acme corp', 'we', 'us', 'mine', 'my', 'you media', 'user research', 'users'].sort(),
    );
    expect(await evidence(h, alice)).toContain('user');
    expect(await block(h, alice)).not.toContain('someone');
  });

  it('on an agent only its owner uses, it stays as it was', async () => {
    const { h, files } = await agentWith(['you', 'the_user'], { agent: { visibility: 'personal' } }, ALICE);
    expect((await aboutTexts(h, h.ctx())).sort()).toEqual(['the user', 'you']);
    expect((await evidence(h, h.ctx())).sort()).toEqual(['the user', 'user']);
    expect(await block(h, h.ctx())).toContain('you likes: tea number 0');
    const before = await files();
    expect(before.get('v-you.md')).toContain('# you\n');
    // One file for all its sessions, so it can't change with who made it.
    await h.bus.call(MEMORY_EXPORT_FLUSH_HOOK, h.ctx({ source: 'external', audience: 'shared' }), {});
    expect(await files()).toEqual(before);
  });

  it('the pages say "someone", to people and to the model that writes them', async () => {
    const anthropic = pagesModel({ 'tea number 0': { page: 'Projects', thing: 'Tea' } });
    const { h } = await agentWith(['you'], { anthropic });
    const alice = h.ctx({ userId: ALICE });
    const read = (): Promise<MemoryPagesOutput> => h.bus.call('memory:pages', alice, {});
    let pages = await read();
    while (pages.sorting === 'working') {
      await new Promise((resolve) => setTimeout(resolve, 5));
      pages = await read();
    }
    expect(pages.topics[0]!.things[0]!.sentences[0]!.memories[0]!.aboutText).toBe('someone');
    const sent = h.anthropicCalls.map(({ messages }) => JSON.stringify(messages)).join('\n');
    expect(sent).toContain('someone: likes: tea number 0');
    expect(sent).not.toContain('you: likes');
  });

  it('a prompt for a shared page says it without a name from a lookup too', () => {
    const who = { today: new Date(JAN), labels: new Map<string, string>() };
    const line = (reader: Reader): string => checkPrompt([row('a', 0, 'the_user | likes | tea')], reader).user;
    expect(line({ ...who, audience: 'shared' })).toContain('] 2026-12-01 someone: likes: tea');
    expect(line({ ...who, audience: 'own' })).toContain('] 2026-12-01 the user: likes: tea');
    for (const about of BLANK) {
      const { user } = checkPrompt([row('a', 0, `${about} | likes | tea`)], { ...who, audience: 'shared' });
      expect(user).toContain('] 2026-12-01 someone: likes: tea');
    }
  });

  it('a correction that leaves the shown words in has them taken off', async () => {
    const { h } = await agentWith(['you']);
    const alice = h.ctx({ userId: ALICE });
    const { id } = (await h.recall({}, alice)).statements[0]!;
    await h.correct({ ids: [id], value: 'Someone likes: coffee' }, alice);
    expect((await h.recall({}, alice)).statements.map((s) => s.value)).toEqual(['coffee']);
  });

  it('a chat from before, which kept the old word, shows the new one', async () => {
    const { h } = await agentWith(['you']);
    const alice = h.ctx({ userId: ALICE, conversationId: 'conv-alice' });
    const answer = await h.bus.call<unknown, string>(MEMORY_RECALL_TOOL_HOOK, alice, { input: { query: 'tea' } });
    const { id } = (await h.recall({}, alice)).statements[0]!;
    await h.bus.call('tool:execute:memory_use', alice, {
      input: { recallId: /Recall ID: (\S+)/.exec(answer)![1], ids: [id] },
    });
    const [[key, value]] = [...h.storage.values].filter(([name]) => name.includes('receipts')) as [[string, Uint8Array]];
    const kept = new TextDecoder().decode(value);
    expect(kept).toContain('"aboutText":"someone"');
    h.storage.values.set(key, new TextEncoder().encode(kept.replace('"aboutText":"someone"', '"aboutText":"you"')));

    const out = await h.bus.call<unknown, MemoryRecallReceiptsOutput>(MEMORY_RECALL_RECEIPTS_HOOK, alice, {
      conversationId: 'conv-alice',
    });
    expect(out.receipts[0]!.statements[0]!.aboutText).toBe('someone');
  });
});

describe('what a reply changed, on a shared agent', () => {
  it('says "someone", also where the chat kept "you"', async () => {
    const { h } = await agentWith([]);
    const ctx = h.ctx({ conversationId: 'conv-alice' });
    const changed = async (): Promise<string[]> => {
      const { changes } = await h.bus.call<unknown, MemoryRecallReceiptsOutput>(MEMORY_RECALL_RECEIPTS_HOOK, ctx, {
        conversationId: 'conv-alice',
      });
      const says = (row?: MemoryUsedStatement): string => (row === undefined ? '' : `${row.aboutText}: ${row.value}`);
      return changes!.map(({ kind, before, after }) => `${kind} ${before.map(says).join()} > ${says(after)}`);
    };
    const kept = (): string => [...h.storage.values.values()].map((value) => new TextDecoder().decode(value)).join('\n');

    // Alone with the agent it is stored as the agent wrote it.
    await h.bus.call(MEMORY_NOTE_TOOL_HOOK, ctx, { input: { about: 'you', relation: 'likes', value: 'tea', asked: true } });
    expect(await changed()).toEqual(['saved  > someone: tea']);
    expect(kept()).toContain('"aboutText":"someone"');

    await fixInChat(h, 'tea', 'coffee', 'changed', ctx);
    expect(await changed()).toEqual(['saved  > someone: tea', 'fixed someone: tea > someone: coffee']);

    for (const [key, value] of h.storage.values) {
      const before = new TextDecoder().decode(value).replaceAll('"aboutText":"someone"', '"aboutText":"you"');
      h.storage.values.set(key, new TextEncoder().encode(before));
    }
    expect(kept()).not.toContain('someone');
    expect(await changed()).toEqual(['saved  > someone: tea', 'fixed someone: tea > someone: coffee']);
  });
});

describe('a new memory about "you"', () => {
  const shared = { conversationId: CONV, source: 'user', audience: 'shared' } as const;
  const stored = async (h: MemoryHarness): Promise<string[]> =>
    (await scanFacts(h.bus, h.ctx(), {})).map((one) => one.about);

  it.each([
    ['team', TEAM_PERSON_KEY_MESSAGE],
    ['personal', PERSON_IN_SHARED_MESSAGE],
  ] as const)('on a %s agent in a channel, a note is refused and says what to do', async (visibility, message) => {
    const { h } = await agentWith([], { agent: { visibility } });
    answerSpeakerNames(h.bus, ['Alice Smith', 'U123']);
    for (const about of SELF_WORDS) {
      const out = await h.bus.call(MEMORY_NOTE_TOOL_HOOK, h.ctx(shared), { input: { about, relation: 'likes', value: 'tea' } });
      expect(out, about).toMatchObject({ ok: false, error: 'forbidden', message: expect.stringContaining(message) });
    }
    expect(await stored(h)).toEqual([]);
  });

  it.each(['team', 'personal'] as const)('on a %s agent in a channel, what was learned from the chat is not kept', async (visibility) => {
    const facts = [...SELF_WORDS, 'billing_service'].map((subject, n) => ({
      network: 'world',
      subject,
      predicate: 'likes',
      object: `tea number ${n}`,
      validStart: JAN,
      invalidatesPrevious: false,
    }));
    const llm = (): LlmCallOutput => ({
      text: JSON.stringify({ facts }),
      stopReason: 'end_turn',
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const { h } = await agentWith([], { agent: { visibility }, llm });
    answerSpeakerNames(h.bus, ['Alice Smith', 'U123']);
    const messages = [
      { role: 'user', content: 'We like tea.' },
      { role: 'assistant', content: 'Noted.' },
    ];
    await h.bus.fire('chat:end', h.ctx(shared), { outcome: { kind: 'complete', messages } });
    await h.settleObserver();
    expect(await stored(h)).toEqual(['billing_service']);
    expect(eventsNamed(h.logs, OBSERVER_RUN_EVENT).at(-1)?.bindings).toMatchObject({ recorded: 1, speakerFacts: SELF_WORDS.length });
  });

  it('the agent can fix one from before in a private chat, and not in a channel', async () => {
    const { h } = await agentWith(['you']);
    answerSpeakerNames(h.bus, ['Alice Smith', 'U123']);
    await expect(fixInChat(h, 'tea number 0', 'coffee', 'changed', h.ctx(shared))).rejects.toThrow(/"error":"forbidden"/);
    expect((await h.recall({})).statements.map((one) => one.value)).toEqual(['tea number 0']);
    await fixInChat(h, 'tea number 0', 'coffee', 'changed');
    expect((await h.recall({})).statements.map((one) => one.value)).toEqual(['coffee']);
  });

  it('in a private chat it is stored as before', async () => {
    const { h } = await agentWith([], { agent: { visibility: 'personal' } });
    await h.remember({ about: 'you', relation: 'likes', value: 'tea' });
    expect(await stored(h)).toEqual(['you']);
  });
});
