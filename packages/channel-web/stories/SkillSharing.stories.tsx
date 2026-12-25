import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import {
  answeredFirst,
  comparedAgain,
  danasNotes,
  filesAgain,
  flagged,
  flaggedShare,
  hostile,
  long,
  nameTaken,
  newer,
  nobodys,
  nothingToCompare,
  refusals,
  refused,
  requestAnswers,
  requestThen,
  takenShare,
  triage,
  triageChange,
  triageFiles,
  triagePage,
  triageThen,
  type SampleRequest,
} from './data/skill-sharing';
import { status, type Answers } from './lib/answers';
import { screen, type ScreenOptions } from './lib/screen';

export default { title: 'Workspace/Skill sharing' } satisfies Meta;

type More = Pick<ScreenOptions, 'play' | 'showsFailure' | 'user'>;

/** A press on a card counts from half a second after it came in. */
const settled = () => new Promise((done) => setTimeout(done, 600));
/** Presses each button in turn, wherever it is, then waits for the words that say how it went. */
const press =
  (buttons: string[], then: string | RegExp): NonNullable<More['play']> =>
  async () => {
    // Dialogs are drawn outside the page.
    const body = within(document.body);
    for (const name of buttons) {
      await body.findByRole('button', { name });
      await settled();
      await userEvent.click(body.getByRole('button', { name }));
    }
    await body.findByText(then);
  };

/* The page of a skill, as its author sees it. */
const mine = (answers: Answers, more: More = {}) =>
  screen({ path: '/workspace/skills/ticket-triage', heading: 'Ticket triage', user: 'member', answers, ...more });

export const Private = mine(triagePage('private'));
export const Ask = mine(triagePage('private'), { play: press(['Share'], /once an admin says yes/) });
export const AskNameTaken = mine(takenShare, { showsFailure: true, play: press(['Share', 'Share'], /Rename yours first/) });
export const AskedForIt = mine(triageThen('private', 'POST', { status: 'waiting' }, 'waiting'), {
  play: press(['Share', 'Share'], 'Waiting for an admin'),
});
export const Waiting = mine(triagePage('waiting'));
export const WaitingNameTaken = mine(triagePage('waiting', danasNotes));
export const AnsweredFirst = mine(answeredFirst, { showsFailure: true, play: press(['Take it back'], 'An admin has answered already.') });
export const Shared = mine(triagePage('shared'));
export const StopSharing = mine(triagePage('shared'), { play: press(['Stop sharing'], /except yours/) });
export const ChangeWaiting = mine(triagePage('change-waiting'));
export const AnotherVersion = mine(triagePage('differs'));
const edit = (says: RegExp) => async () => {
  const body = within(document.body);
  await userEvent.click(await body.findByRole('button', { name: 'More actions' }));
  await userEvent.click(await body.findByRole('menuitem', { name: 'Edit' }));
  await body.findByText(says);
};
export const EditShared = mine(triagePage('shared'), { play: edit(/once an admin says yes/) });

/** An admin asks nobody. */
export const AdminShares = mine(triagePage('private'), { user: 'admin', play: press(['Share'], 'Every agent at Example Co will know it.') });
/** Another admin changed everyone's. This one's edit doesn't go over that. */
export const AdminEditsAnotherVersion = mine(triagePage('differs'), { user: 'admin', play: edit(/keeps the version they have/) });
export const AdminWarned = mine(flaggedShare, { user: 'admin', showsFailure: true, play: press(['Share', 'Share'], /seems to send a password/) });

/* What an admin is asked on Today. */
const asked = (answers: Answers, more: More = {}) => screen({ path: '/workspace', heading: 'Today', answers, ...more });
const of = (...requests: SampleRequest[]) => requestAnswers(...requests);
/** They press yes, and this is what comes of it. */
const yes = (answers: Answers, then: string | RegExp, button = 'Share with everyone', more: More = {}) =>
  asked(answers, { play: press([button], then), ...more });

export const Today = asked(of(triage));
export const TodayChange = asked(of(triageChange));
/** Open the file that changes, and what it says for everyone now. */
async function openTone(): Promise<void> {
  const body = within(document.body);
  const tone = await body.findByRole('button', { name: /tone\.md/ });
  await settled();
  await userEvent.click(tone);
  await userEvent.click(await body.findByRole('button', { name: 'What everyone has now' }));
  await body.findByText('Short. Kind.');
}
export const TodayFiles = asked(of(triageFiles), { play: openTone });
export const TodayWarning = asked(of(flagged));
export const TodayNameTaken = asked(of(nameTaken));
export const TodayNoAuthor = asked(of(nobodys));
export const TodayVeryLong = asked(of(long));
export const TodayHostile = asked(of(hostile, { ...triage, requestId: newer.requestId, aboutSkill: 'another' }));
export const TodayShared = yes(requestThen(triage, { status: 'shared' }), 'Shared. Everyone’s agents know it.');
export const TodayFailed = yes(requestThen(triage, status(500), triage), /couldn’t share this just now/, undefined, { showsFailure: true });
export const TodayAnsweredElsewhere = yes(
  requestThen(triage, refused('already-answered', 'This was answered somewhere else.')),
  'This was answered somewhere else.',
  undefined,
  { showsFailure: true },
);
export const TodayTakenBack = yes(
  requestThen(triage, refused('taken-back', 'The person who asked took this back.')),
  'The person who asked took this back.',
  undefined,
  { showsFailure: true },
);
export const TodayAskedAgain = yes(
  requestThen(triage, refused('asked-again', 'This skill changed after it came up here. The new version is waiting for you.'), newer),
  /^This is newer/,
  undefined,
  { showsFailure: true },
);
const changed = refused('changed', 'The version everyone has changed while this was open.');
export const TodayCompareAgain = yes(
  requestThen(triageChange, changed, comparedAgain),
  /Compare them again/,
  'Share the change',
  { showsFailure: true },
);
/** The open file has the new text by the time they can answer again. */
export const TodayFilesAgain = asked(requestThen(triageFiles, changed, filesAgain), {
  showsFailure: true,
  play: async () => {
    await openTone();
    const body = within(document.body);
    await userEvent.click(body.getByRole('button', { name: 'Share the change' }));
    await body.findByText('Short. Kind. Never promise a time.');
  },
});
export const TodayNothingToCompare = yes(requestThen(triageChange, changed, nothingToCompare), /was deleted while this was open/, 'Share the change', {
  showsFailure: true,
});

/** The author's own Today, after an admin's no. */
export const TodayNotShared = screen({ path: '/workspace', heading: 'Today', user: 'member', answers: refusals });
