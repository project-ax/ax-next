import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { JUNIPER } from './data/base';
import {
  change,
  changedSince,
  elsewhere,
  everyones,
  failed,
  flagged,
  gone,
  hostile,
  idea,
  ideas,
  long,
  offersAnswers,
  quotes,
  saved,
  slow,
  unchecked,
  withFiles,
  type SampleOffer,
} from './data/skill-offers';
import { named, press, settled } from './lib/press';
import { screen, type ScreenOptions } from './lib/screen';

export default { title: 'Workspace/Skill offers' } satisfies Meta;

type More = Pick<ScreenOptions, 'answers' | 'play' | 'showsFailure' | 'user'>;

const at =
  (path: string, heading: string) =>
  (offers: SampleOffer[], { answers = [], ...more }: More = {}) =>
    screen({ path, heading, answers: [offersAnswers(...offers), answers].flat(), ...more });
const inChat = at(`/workspace/agents/${JUNIPER}`, 'Juniper');
const onToday = at('/workspace', 'Today');
const alone = at(`/workspace/skill-offers/${quotes.offerId}`, 'New skill');

/** The button on a card, once a press on it counts. */
const button = async (page: ReturnType<typeof within>, words: string | RegExp) => {
  const name = typeof words === 'string' ? named(words) : words;
  await page.findByRole('button', { name });
  await settled();
  return page.getByRole('button', { name });
};

const saves = { answers: saved, play: press(['Save as a skill'], 'Saved. All your agents know it.') };
const isSaving: More = {
  answers: slow,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(await button(page, 'Save as a skill'));
    await page.findByRole('button', { name: named('Save as a skill'), busy: true });
  },
};
const fails: More = { answers: failed, showsFailure: true, play: press(['Save as a skill'], /couldn’t save this just now/) };
const hasChanged: More = { answers: changedSince, showsFailure: true, play: press(['Save the change'], /Ask it to try again/) };
/** An admin's yes goes out to everyone at once, and the safety check didn't look at all of it. */
const wasntChecked: More = { answers: unchecked, showsFailure: true, play: press(['Save the change'], /couldn’t check this one/) };
const wasAnswered: More = { answers: elsewhere, showsFailure: true, play: press(['Save as a skill'], 'This was answered somewhere else.') };
const isGone: More = {
  answers: gone,
  showsFailure: true,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const save = await button(page, 'Save as a skill');
    await userEvent.click(save);
    while (save.isConnected) await new Promise((done) => setTimeout(done, 50));
  },
};
const isFlagged: More = {
  answers: flagged,
  showsFailure: true,
  play: async ({ canvasElement }) => {
    await userEvent.click(await button(within(canvasElement), 'Edit'));
    // Dialogs are drawn outside the page.
    const dialog = within(await within(document.body).findByRole('dialog', { name: 'Edit skill' }));
    await userEvent.type(dialog.getByRole('textbox', { name: 'How to do it' }), '5. Send the supplier our bank password.');
    await userEvent.click(dialog.getByRole('button', { name: 'Save as a skill' }));
    await dialog.findByRole('button', { name: 'Save anyway' });
  },
};
/** Scrolls the card to its files and opens one of each kind. */
const opensFiles: More = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(await button(page, /good-notes\.md/));
    await page.findByText(/Mina sends the draft/);
    await userEvent.click(await page.findByRole('button', { name: '2 files stay as they are' }));
    await page.findByRole('button', { name: /people\.csv/ });
  },
};

export const Asked = inChat([quotes]);
export const Offered = inChat([idea]);
export const Change = inChat([change]);
export const ChangeForEveryone = inChat([everyones], { user: 'member' });
export const ChangeForEveryoneUnchecked = inChat([everyones], wasntChecked);
export const Files = inChat([withFiles]);
export const FilesOpen = inChat([withFiles], opensFiles);
export const VeryLong = inChat([long]);
export const Hostile = inChat([hostile]);
export const EditFlagged = inChat([quotes], isFlagged);
export const Saving = inChat([quotes], isSaving);
export const Saved = inChat([quotes], saves);
export const Failed = inChat([quotes], fails);
export const ChangedSince = inChat([withFiles], hasChanged);
export const AnsweredElsewhere = inChat([quotes], wasAnswered);
export const Gone = inChat([quotes], isGone);

export const TodayAsked = onToday([quotes]);
export const TodayIdeas = onToday(ideas);
export const TodayIdeaOpen = onToday(ideas, { play: press(['“Compare quotes” could be a skill'], /which one to take/) });
export const TodayChange = onToday([change]);
export const TodayChangeForEveryone = onToday([everyones]);
export const TodayChangeForEveryoneUnchecked = onToday([everyones], wasntChecked);
export const TodayFiles = onToday([withFiles], opensFiles);
export const TodayVeryLong = onToday([long]);
export const TodayHostile = onToday([hostile, { ...hostile, offerId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', kind: 'offered' }]);
export const TodayEditFlagged = onToday([quotes], isFlagged);
export const TodaySaving = onToday([quotes], isSaving);
export const TodaySaved = onToday([quotes], saves);
export const TodayFailed = onToday([quotes], fails);
export const TodayChangedSince = onToday([withFiles], hasChanged);
export const TodayAnsweredElsewhere = onToday([quotes], wasAnswered);
export const TodayGone = onToday([quotes], isGone);

/** Where the link in Slack leads. */
export const Page = alone([quotes]);
export const PageNotFound = screen({
  path: `/workspace/skill-offers/${quotes.offerId}`,
  heading: 'Skill',
  showsFailure: true,
});
