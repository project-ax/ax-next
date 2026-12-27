import type { Meta } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import {
  answeredFirst,
  cantCompare,
  changedSinceRead,
  comparedAgain,
  danasNotes,
  filesAgain,
  firstShare,
  flagged,
  flaggedShare,
  hidden,
  hostile,
  leaversPage,
  long,
  nameTaken,
  newer,
  noAdmin,
  nobodys,
  noorsPage,
  nothingToCompare,
  quoted,
  refusals,
  refused,
  requestAnswers,
  requestThen,
  shareOver,
  takenShare,
  tenWait,
  triage,
  triageChange,
  triageFiles,
  triagePage,
  triageThen,
  unchecked,
  uncheckedEdit,
  uncheckedShare,
  unreadable,
  whileReading,
  withoutACopy,
  type SampleRequest,
} from './data/skill-sharing';
import { status, type Answers } from './lib/answers';
import { choose, named, press, settled } from './lib/press';
import { screen, type ScreenOptions } from './lib/screen';

export default { title: 'Workspace/Skill sharing' } satisfies Meta;

type More = Pick<ScreenOptions, 'play' | 'showsFailure' | 'user'>;

/* The page of a skill, as its author sees it. */
const mine = (answers: Answers, more: More = {}) =>
  screen({ path: '/workspace/skills/ticket-triage', heading: 'Ticket triage', user: 'member', answers, ...more });

export const Private = mine(triagePage('private'));
export const Ask = mine(triagePage('private'), { play: press(['Share'], /once an admin says yes/) });
export const AskNameTaken = mine(takenShare, { showsFailure: true, play: press(['Share', 'Share'], /Rename yours first/) });
export const AskTooMany = mine(tenWait, { showsFailure: true, play: press(['Share', 'Share'], /Take one back first/) });
/** It closes, and the page as it is now says why. */
export const AskChangedSince = mine(changedSinceRead, { showsFailure: true, play: press(['Share', 'Share'], /changed after you opened it/) });
export const AskedForIt = mine(triageThen('private', 'POST', { status: 'waiting' }, 'waiting'), {
  play: press(['Share', 'Share'], 'Waiting for an admin'),
});
export const Waiting = mine(triagePage('waiting'));
export const WaitingNameTaken = mine(triagePage('waiting', danasNotes));
export const AnsweredFirst = mine(answeredFirst, { showsFailure: true, play: press(['Take it back'], 'An admin has answered already.') });
export const Shared = mine(triagePage('shared'));
const stops = async () => {
  await choose('Stop sharing');
  await within(document.body).findByText(/agents will forget it/);
};
export const StopSharing = mine(triagePage('shared'), { play: stops });
/** Everyone has another version than its author. */
export const StopSharingAnotherVersion = mine(triagePage('differs'), { play: stops });
export const ChangeWaiting = mine(triagePage('change-waiting'));
export const AnotherVersion = mine(triagePage('differs'));
export const ShareThisVersion = mine(shareOver('differs', [triageFiles]), { play: press(['Share this version'], 'What everyone has now') });
const edit = (says: RegExp) => async () => {
  await choose('Edit');
  await within(document.body).findByText(says);
};
export const EditShared = mine(triagePage('shared'), { play: edit(/once an admin says yes/) });

/** An admin asks nobody, so they read all of it here. */
const readsFirst = async () => {
  await press(['Share'], 'Every agent at Example Co will know it.')();
  await within(document.body).findByRole('group', { name: 'How to do Ticket triage' });
};
export const AdminShares = mine(firstShare(triage), { user: 'admin', play: readsFirst });
/** What the page behind leaves out is there to read. */
export const AdminSharesHidden = mine(firstShare(hidden), {
  user: 'admin',
  play: async () => {
    await readsFirst();
    const line = await within(document.body).findByText(/files@example\.com/);
    line.closest('[role="group"]')!.scrollTo({ top: 10_000 });
  },
});
export const AdminCantRead = mine(
  { ...firstShare(triage), 'GET /api/skills/ticket-triage/share': status(500) },
  { user: 'admin', showsFailure: true, play: press(['Share'], 'We couldn’t load this skill just now.') },
);
/** Another admin changed everyone's. This one's edit doesn't go over that. */
export const AdminEditsAnotherVersion = mine(triagePage('differs'), { user: 'admin', play: edit(/keeps the version they have/) });
export const AdminWarned = mine(flaggedShare, { user: 'admin', showsFailure: true, play: press(['Share', 'Share'], /seems to send a password/) });
export const AdminUnchecked = mine(uncheckedShare, { user: 'admin', showsFailure: true, play: press(['Share', 'Share'], /couldn’t check this one/) });
export const AdminEditUnchecked = mine(uncheckedEdit, {
  user: 'admin',
  showsFailure: true,
  play: async () => {
    await choose('Edit');
    const dialog = within(await within(document.body).findByRole('dialog', { name: 'Edit skill' }));
    await userEvent.type(dialog.getByRole('textbox', { name: 'How to do it' }), '5. Close it once they’ve answered.');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await dialog.findByRole('button', { name: 'Save anyway' });
  },
});
/** They asked before they were one. */
export const AdminWaiting = mine(triagePage('waiting'), { user: 'admin' });
export const AdminChangeWaiting = mine(triagePage('change-waiting'), { user: 'admin' });
export const AdminCompareAgain = mine(shareOver('differs', [triageChange, comparedAgain]), {
  user: 'admin',
  showsFailure: true,
  play: press(['Share this version', 'Share'], /Have another look/),
});
/** They open a file, and it is of a newer version than what they have read. */
export const AdminFilesAgain = mine(shareOver('differs', whileReading, true), {
  user: 'admin',
  play: async () => {
    await press(['Share this version'], 'What everyone has now')();
    const dialog = within(await within(document.body).findByRole('dialog'));
    await userEvent.click(dialog.getByRole('button', { name: /tone\.md/ }));
    await dialog.findByText(/when we’ll write again/);
    await settled();
    // The keyboard is on what says so, in full view, though a file has opened above it.
    const said = document.activeElement!;
    const { left, top, bottom, width } = said.getBoundingClientRect();
    await expect(said).toHaveTextContent('Everyone’s version changed. Have another look.');
    for (const y of [top + 4, bottom - 4]) await expect(said.contains(document.elementFromPoint(left + width / 2, y))).toBe(true);
  },
});
export const AdminStopsColleagues = mine(noorsPage, { user: 'admin', play: stops });
/** Nobody has it after that. */
export const AdminStopsLeavers = mine(leaversPage, { user: 'admin', play: stops });
/** They have no copy of their own, and get one. */
export const StopSharingOnlyCopy = mine(withoutACopy, { play: stops });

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
  await userEvent.click(await body.findByRole('button', { name: 'Before this change' }));
  await body.findByText('Short. Kind.');
}
export const TodayFiles = asked(of(triageFiles), { play: openTone });
export const TodayWarning = asked(of(flagged));
export const TodayUnchecked = asked(of(unchecked));
/** The other one can still be answered. */
export const TodayUnreadable = asked(of(unreadable, { ...triage, requestId: newer.requestId, aboutSkill: 'another', title: 'Shift handover' }));
export const TodayCantCompare = asked(of(cantCompare));
export const TodayNameTaken = asked(of(nameTaken));
export const TodayNoAuthor = asked(of(nobodys));
export const TodayVeryLong = asked(of(long));
/** What is outside the box is only what we say. */
export const TodayQuotes = asked(of(quoted));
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
  requestThen(triage, refused('taken-back', 'This isn’t waiting for an answer any more.')),
  'This isn’t waiting for an answer any more.',
  undefined,
  { showsFailure: true },
);
export const TodayAskedAgain = yes(
  requestThen(triage, refused('asked-again', 'This skill changed after it came up here. The new version is waiting for you.'), newer),
  /^This is newer/,
  undefined,
  { showsFailure: true },
);
const changed = refused('changed', 'Everyone’s version changed. Have another look.');
export const TodayCompareAgain = yes(
  requestThen(triageChange, changed, comparedAgain),
  /Have another look/,
  'Share the change',
  { showsFailure: true },
);
/** Whoever answered was an admin when they opened this. */
export const TodayNoAdmin = yes(noAdmin, /aren’t one any more/, undefined, { showsFailure: true });
/** The open file has the new text by the time they can answer again. */
export const TodayFilesAgain = asked(requestThen(triageFiles, changed, filesAgain), {
  showsFailure: true,
  play: async () => {
    await openTone();
    const body = within(document.body);
    await userEvent.click(body.getByRole('button', { name: named('Share the change') }));
    await body.findByText('Short. Kind. Never promise a time.');
  },
});
export const TodayNothingToCompare = yes(requestThen(triageChange, changed, nothingToCompare), /was deleted while this was open/, 'Share the change', {
  showsFailure: true,
});

/** The author's own Today, after an admin's no. */
export const TodayNotShared = screen({ path: '/workspace', heading: 'Today', user: 'member', answers: refusals });
