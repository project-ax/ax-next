import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { JUNIPER } from './data/base';
import { brokeOff, many, one, replied, some } from './data/reply-actions';
import { status, type Answers } from './lib/answers';
import { screen, type ScreenOptions } from './lib/screen';

export default { title: 'Workspace/Under a reply' } satisfies Meta;

const body = within(document.body);
const press = async (name: string) => userEvent.click(await body.findByRole('button', { name }));

const chat = (answers: Answers, play?: () => Promise<void>, over: Partial<ScreenOptions> = {}) =>
  screen({ path: `/workspace/agents/${JUNIPER}`, heading: 'Juniper', answers, ...(play !== undefined ? { play } : {}), ...over });

/** Copies into this instead of the clipboard of whoever is looking. */
const clipboard = (writeText: () => Promise<void>) => Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

export const Finished = chat(replied());
export const WithMemories = chat(replied(some));
/** Only a card, so there is nothing to copy. */
export const NoWords = chat(replied([], { text: '', artifacts: [{ artifactId: 'artifact-update', version: 1, title: 'Harbor Dental, this week', kind: 'document', extension: 'PDF' }] }));
export const BrokeOff = chat(brokeOff, undefined, { showsFailure: true });
export const FromSlack = chat(replied(some, {}, { origin: 'slack' }));

/** The tick stands for two seconds. Here it stays, to be looked at. */
export const Copied = chat(replied(some), async () => {
  clipboard(async () => {});
  const later = window.setTimeout;
  window.setTimeout = ((run: () => void, ms?: number) => (ms === 2000 ? 0 : later(run, ms))) as typeof window.setTimeout;
  await press('Copy');
  await body.findByRole('button', { name: 'Copied' });
});
export const CopyRefused = chat(
  replied(some),
  async () => {
    clipboard(() => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError')));
    await press('Copy');
  },
  { showsFailure: true },
);

export const OneMemory = chat(replied(one), () => press('Memories used'));
export const SomeMemories = chat(replied(some), () => press('Memories used'));
export const ManyMemories = chat(replied(many), () => press('Memories used'));

const fix = async (value: string, to: string) => {
  await press('Memories used');
  await press(`Fix: ${value}`);
  const field = await body.findByRole('textbox', { name: 'What should I remember?' });
  await userEvent.clear(field);
  await userEvent.type(field, to);
};
export const Fixing = chat(replied(some), () => fix('Theo Okafor', 'Noor Haddad'));
export const Fixed = chat(replied(some), async () => {
  await fix('Theo Okafor', 'Noor Haddad');
  await press('Save');
  await body.findByText('Updated.');
});
export const FixedInALongList = chat(replied(many), async () => {
  await fix('Theo’s answer', 'the next release');
  await press('Save');
  await body.findByText('Updated.');
});
export const FixUndone = chat(replied(some), async () => {
  await fix('Theo Okafor', 'Noor Haddad');
  await press('Save');
  await press('Undo fix: Noor Haddad');
  await body.findAllByText(/^Fix undone\./);
});
export const UndoFailed = chat(
  { ...replied(some), 'POST /api/workspace/agents/:agentId/memory/uncorrect': status(500) },
  async () => {
    await fix('Theo Okafor', 'Noor Haddad');
    await press('Save');
    await press('Undo fix: Noor Haddad');
    await body.findByRole('button', { name: 'Try again' });
  },
  { showsFailure: true },
);
