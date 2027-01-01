import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { JUNIPER } from './data/base';
import { brokeOff, changed, fixed, forgot, many, one, replied, saved, savedLong, some } from './data/reply-actions';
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

const fix = async (memory: string, to: string) => {
  await press('Memories used');
  await press(memory);
  const field = await body.findByRole('textbox', { name: 'What Juniper should remember' });
  await userEvent.clear(field);
  await userEvent.type(field, to);
};
const CONTACT = 'Harbor Dental main contact: Theo Okafor';
export const Fixing = chat(replied(some), () => fix(CONTACT, 'Noor Haddad'));
export const Fixed = chat(replied(some), async () => {
  await fix(CONTACT, 'Noor Haddad');
  await press('Save');
  await body.findByText('Updated.');
});
export const FixedInALongList = chat(replied(many), async () => {
  await fix('Ticket 410 waits for: Theo’s answer', 'the next release');
  await press('Save');
  await body.findByText('Updated.');
});
export const FixUndone = chat(replied(some), async () => {
  await fix(CONTACT, 'Noor Haddad');
  await press('Save');
  await press('Undo fix: Noor Haddad');
  await body.findAllByText(/^Fix undone\./);
});
export const UndoFailed = chat(
  { ...replied(some), 'POST /api/workspace/agents/:agentId/memory/uncorrect': status(500) },
  async () => {
    await fix(CONTACT, 'Noor Haddad');
    await press('Save');
    await press('Undo fix: Noor Haddad');
    await body.findByRole('button', { name: 'Try again' });
  },
  { showsFailure: true },
);

const FORGOT = ['Forget what you know about Harbor Dental’s contact and invoice day.', 'Done. I forgot who the contact is, and the invoice day.'] as const;
const FIXED = ['No, Theo left. Noor Haddad is the contact at Harbor Dental.', 'Thanks for telling me. I have Noor Haddad now.'] as const;
const SAVED = ['Remember that the booking page goes out on December 11.', 'Noted: December 11.'] as const;

/** One word beside the brain, for what somebody asked for. */
export const Forgotten = chat(changed([forgot], FORGOT, one));
export const Updated = chat(changed([fixed], FIXED, one));
export const Undone = chat(changed([forgot], FORGOT, one), async () => {
  await press('Memory forgotten');
  await press('Undo forgetting: Theo Okafor, the 28th of each month');
  await body.findByRole('button', { name: 'Memory undone' });
});
export const UsedAndChanged = chat(changed([fixed], FIXED, some), () => press('Memory updated'));
export const OnlyAChange = chat(changed([forgot], FORGOT), () => press('Memory forgotten'));
export const TwoChanges = chat(changed([forgot, saved], ['Forget Harbor Dental’s contact and invoice day, and remember that the booking page goes out on December 11.', 'Done, both.'], one), () => press('Memory updated'));
export const ALongMemory = chat(changed([savedLong], ['Remember where the preview of the booking page is, and who it is for.', 'Noted.']), () => press('Memory updated'));
/** It can’t be undone any more. */
export const FinalChange = chat(changed([{ ...fixed, final: true }], FIXED), () => press('Memory updated'));
/** Somebody fixed or forgot that memory after this reply, so there was nothing of it left to undo. */
export const ChangedAgainSince = chat(changed([fixed], FIXED, one, { final: true }), async () => {
  await press('Memory updated');
  await press('Undo fix: Noor Haddad');
  await body.findByText('This changed again since, so we left it as it is.');
});
export const UndoOfAChangeFailed = chat(
  { ...changed([saved], SAVED), 'POST /api/workspace/agents/:agentId/memory/forget': status(500) },
  async () => {
    await press('Memory updated');
    await press('Undo saving: December 11');
    await body.findByRole('button', { name: 'Try again' });
  },
  { showsFailure: true },
);
