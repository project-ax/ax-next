import type { Meta } from '@storybook/react-vite';
import { userEvent, waitFor, within } from 'storybook/test';
import { JUNIPER } from './data/base';
import { skillsAnswers } from './data/skills';
import { cantLoad, chat, loading, manyChat, newChat, noSkills, oddChat, oddNames, thenWithout } from './data/use-a-skill';
import { screen, type ScreenOptions } from './lib/screen';

export default { title: 'Workspace/Use a skill' } satisfies Meta;

// Menus and dialogs are drawn outside the page.
const body = within(document.body);
const press = async (name: string) => userEvent.click(await body.findByRole('button', { name }));

async function openMenu() {
  await press('Add to your message');
  await body.findByRole('menuitem', { name: 'Use a skill' });
}
async function openSkills() {
  await openMenu();
  await userEvent.click(body.getByRole('menuitem', { name: 'Use a skill' }));
  return within(await body.findByRole('dialog', { name: 'Use a skill' }));
}
/** Picks these and closes the dialog, then types. */
async function pick(titles: string[], words = '') {
  const dialog = await openSkills();
  for (const name of titles) await userEvent.click(await dialog.findByRole('checkbox', { name }));
  await userEvent.click(dialog.getByRole('button', { name: 'Done' }));
  await waitFor(() => {
    if (document.activeElement?.tagName !== 'TEXTAREA') throw new Error('the message box has no focus');
  });
  if (words !== '') await userEvent.keyboard(words);
}

const inChat = (answers: ScreenOptions['answers'], play: () => Promise<unknown>, more: Partial<ScreenOptions> = {}) =>
  screen({ path: `/workspace/agents/${JUNIPER}`, heading: 'Juniper', ...(answers === undefined ? {} : { answers }), play: async () => void (await play()), ...more });

const WORDS = 'Which one should we take?';

export const TheMenu = inChat(chat, openMenu);
export const Picking = inChat(
  chat,
  async () => {
    const dialog = await openSkills();
    for (const name of ['Compare quotes (Noor Haddad)', 'Compare quotes']) await userEvent.click(await dialog.findByRole('checkbox', { name }));
  },
  { heading: 'Use a skill' },
);
export const PickingFromMany = inChat(manyChat, async () => (await openSkills()).findByRole('searchbox'), { heading: 'Use a skill' });
export const NothingFound = inChat(
  manyChat,
  async () => {
    const dialog = await openSkills();
    await userEvent.type(await dialog.findByRole('searchbox'), 'zebra');
    await dialog.findByText('Nothing called “zebra”.');
  },
  { heading: 'Use a skill' },
);
export const NoSkills = inChat(noSkills, async () => (await openSkills()).findByText('No skills yet.'), { heading: 'Use a skill' });
export const Loading = inChat(loading, async () => (await openSkills()).findByText('Loading skills'), { heading: 'Use a skill' });
export const CouldntLoad = inChat(cantLoad, async () => (await openSkills()).findByRole('button', { name: 'Try again' }), { heading: 'Use a skill', showsFailure: true });

export const Picked = inChat(chat, () => pick(['Compare quotes', 'Brand voice'], WORDS));
export const PickedOddNames = inChat(oddChat, () => pick(oddNames.map((s) => s.title)));

/** All of them, by somebody who wants to be very sure. */
export const PickedAll = inChat(manyChat, async () => {
  const dialog = await openSkills();
  for (const box of await dialog.findAllByRole('checkbox')) await userEvent.click(box);
  await userEvent.click(dialog.getByRole('button', { name: 'Done' }));
});

export const Sent = inChat(chat, async () => {
  await pick(['Compare quotes', 'Brand voice'], `${WORDS}{Enter}`);
  await body.findByText(/^Oak & Pine\. It costs more/);
});
export const SentWithNoWords = inChat(chat, async () => {
  await pick(['Compare quotes', 'Brand voice'], '{Enter}');
  await body.findByText(/^Oak & Pine\. It costs more/);
});
export const SentWithoutOne = inChat(thenWithout(chat, 'Brand voice'), async () => {
  await pick(['Compare quotes', 'Brand voice'], `${WORDS}{Enter}`);
  await body.findByText(/^Oak & Pine\. It costs more/);
  await body.findAllByText(/your message went without it/);
});
export const NothingWasSent = inChat(thenWithout(chat, 'Brand voice'), async () => {
  await pick(['Brand voice'], '{Enter}');
  await body.findAllByText(/so nothing was sent/);
});

const onToday = (play: () => Promise<unknown>, more: Partial<ScreenOptions> = {}) =>
  screen({ path: '/workspace', heading: 'Today', answers: chat, play: async () => void (await play()), ...more });

export const TodayMenu = onToday(openMenu);
export const TodayPicked = onToday(() => pick(['Compare quotes', 'Brand voice'], WORDS));
export const TodayNothingWasSent = onToday(
  async () => {
    await pick(['Brand voice']);
    // Whom it is for, or we would ask that first.
    await press('Auto');
    await userEvent.click(await body.findByRole('menuitem', { name: 'Juniper' }));
    await press('Send');
    await body.findByText(/so nothing was sent/);
  },
  { answers: thenWithout(chat, 'Brand voice'), showsFailure: true },
);

export const FromItsPage = screen({
  path: '/workspace/skills/ticket-triage',
  heading: 'Juniper',
  answers: [skillsAnswers, newChat],
  play: async () => {
    await press('Use it');
    await body.findByRole('button', { name: 'Remove Ticket triage' });
  },
});
