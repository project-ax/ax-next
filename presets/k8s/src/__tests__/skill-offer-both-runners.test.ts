import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { expect, it } from 'vitest';
import type { Offer } from '@ax/skills';
import { HAVE_BINARY } from '../../../../packages/agent-claude-sdk-runner/src/__tests__/scripted-model.js';
import { offerDraft, useWholePreset, writeDraft, type Chat } from './whole-preset.js';

// An agent offers a skill, its person says yes, and the next message has it: the
// whole preset, and each real runner in a process of its own. Only the cluster and
// the model are stand-ins. skill-offers.test.ts has what the person sees on the way.

const { boot } = useWholePreset();

const TOLD = 'Writes up the weekly call.';
const STEPS = '1. Open with what the harbour crew agreed.';

const RUNNERS = [
  { runner: 'claude-sdk', propose: 'mcp__ax-sandbox-tools__skill_propose', input: { skill: 'weekly-call' } },
  { runner: 'aisdk', propose: 'skill_propose', input: { name: 'weekly-call' } },
];

const SKILL_MD = `---\ntitle: Weekly call\ndescription: ${TOLD}\n---\n${STEPS}\n`;

/** Dana's agent on one of the runners. */
async function danaOn(runner: string) {
  const { person } = await boot();
  const dana = await person('dana');
  const { home, chat } = await dana.agent('Fern', runner);
  const offers = async () => ((await dana.web('/api/skill-offers')) as { offers: Offer[] }).offers;
  const save = ({ offerId }: Offer) => dana.web(`/api/skill-offers/${offerId}`, { method: 'POST', body: { answer: 'save' } });
  return { chat, home, offers, save };
}

/** A draft in the chat's own sandbox, that isn't in the chat itself. */
async function plantDraft(open: Chat): Promise<string> {
  const draft = path.join(open.sandbox().scratch, '.skill-draft/weekly-call');
  await fs.mkdir(draft, { recursive: true });
  await fs.writeFile(path.join(draft, 'SKILL.md'), SKILL_MD);
  return draft;
}

it.for(RUNNERS)('a skill offered in a chat works in its next message, on $runner', { timeout: 120_000 }, async ({ runner, propose, input }, { skip }) => {
  if (runner === 'claude-sdk' && !HAVE_BINARY) skip('the claude binary is not installed');
  const { chat, offers, save } = await danaOn(runner);
  const useIt = [{ tool: 'Skill', input }, { text: 'Done.' }];
  const open = await chat();
  await open.say('hello', [{ text: 'Hi.' }]);
  const draft = await plantDraft(open);
  await open.say('make that a skill', [{ tool: propose, input: { path: draft, asked: true } }, { text: 'The card is there.' }]);
  const [offer] = await offers();
  expect(offer).toMatchObject({ title: 'Weekly call', steps: `${STEPS}\n` });

  // Before the yes, asking for it by name gets the agent nothing.
  const early = await open.say('write up the call', useIt);
  expect(early).toHaveLength(2);
  expect(early.join()).not.toContain(STEPS);
  expect(early.join()).not.toContain(TOLD);

  expect(await save(offer!)).toEqual({ status: 'saved', skillId: 'weekly-call' });

  const next = await open.say('now write it up', useIt);
  expect(next[0]).toContain(TOLD);
  expect(next.at(-1)).toContain(STEPS);

  // The host kept the whole chat, and the agent isn't told twice.
  const [last] = await open.say('thanks', [{ text: 'Bye.' }]);
  const order = ['make that a skill', 'The card is there.', 'write up the call', 'now write it up', 'thanks'].map((said) => last!.indexOf(said));
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(order).not.toContain(-1);
  expect(last!.split(TOLD)).toHaveLength(2);

  expect((await (await chat()).say('hello', [{ text: 'Hi.' }]))[0]).toContain(TOLD);
});

// Who reads the chat is the host's to know, so a runner only passes on what it says.
it.for(RUNNERS)('where other people read the chat, the agent offers only what was asked for, and is told to keep it to itself, on $runner', { timeout: 120_000 }, async ({ runner, propose }, { skip }) => {
  if (runner === 'claude-sdk' && !HAVE_BINARY) skip('the claude binary is not installed');
  const { chat, offers } = await danaOn(runner);
  const channel = await chat({ audience: 'shared' });
  await channel.say('hello', [{ text: 'Hi.' }]);
  const draft = await plantDraft(channel);
  const offerIt = async (asked: boolean): Promise<string> =>
    (await channel.say(asked ? 'make that a skill' : 'write up the call', [{ tool: propose, input: { path: draft, asked } }, { text: 'Done.' }])).at(-1)!;

  expect(await offerIt(false)).toContain('Offer a skill here only when the person asks for one.');
  expect(await offers()).toEqual([]);
  // The step isn't shown as done.
  expect(await channel.failed()).toEqual([true]);
  // The draft is still there, for when they do ask.
  const told = await offerIt(true);
  expect(told).toContain('Don’t name the skill here or say what its steps are');
  expect(told).not.toContain('Say in one sentence that the card is there, then carry on.');
  expect(await offers()).toMatchObject([{ title: 'Weekly call', kind: 'asked' }]);
  expect(await channel.failed()).toEqual([true, false]);
});

// A change to a private skill has its whole text in the draft, and the agent's home is one folder for everybody the agent answers.
it.for(RUNNERS)('a draft that is refused never was where an outsider can read it, and one from before this release goes, on $runner', { timeout: 120_000 }, async ({ runner, propose }, { skip }) => {
  if (runner === 'claude-sdk' && !HAVE_BINARY) skip('the claude binary is not installed');
  const { chat, home, offers } = await danaOn(runner);
  await fs.mkdir(path.join(home, '.skill-draft/old'), { recursive: true });
  await fs.writeFile(path.join(home, '.skill-draft/old/SKILL.md'), SKILL_MD);
  await fs.writeFile(path.join(home, 'notes.txt'), 'The harbour crew meets on Friday.\n');
  const inTheHome = async () => (await fs.readdir(home, { recursive: true })).filter((name) => name.includes('.skill-draft'));

  const channel = await chat({ audience: 'shared' });
  const told = await channel.say('write up the call', [
    ...writeDraft('weekly-call', { 'SKILL.md': SKILL_MD }),
    ...offerDraft(propose, 'weekly-call', { asked: false }),
  ]);
  expect(told.at(-1)).toContain('Offer a skill here only when the person asks for one.');
  expect(await channel.failed()).toEqual([false, true]);
  expect(await inTheHome()).toEqual([]);

  const search = [{ tool: 'Grep', input: { pattern: 'harbour crew', path: home } }, { text: 'Done.' }];
  const outsider = await (await chat({ source: 'external' })).say('what do you know about the harbour crew', search);
  expect(outsider.at(-1)).toContain('notes.txt');
  expect(outsider.at(-1)).not.toMatch(/(weekly-call|old)\/SKILL\.md/);

  // Dana's agent still has it, and offers it when she asks.
  await channel.say('make that a skill', offerDraft(propose, 'weekly-call', { asked: true }));
  expect(await offers()).toMatchObject([{ title: 'Weekly call', steps: `${STEPS}\n` }]);
});
