import type { Meta } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import {
  answerLost,
  cantDelete,
  changedMeanwhile,
  companySkills,
  couldntOpen,
  editing,
  failed,
  goneMeanwhile,
  long,
  longTitle,
  nameTaken,
  noAdmin,
  notFound,
  tooBig,
  unchecked,
  unreadable,
  warned,
} from './data/admin-skills';
import type { Answers } from './lib/answers';
import { press, settled } from './lib/press';
import { screen, type ScreenOptions } from './lib/screen';

export default { title: 'Admin skills' } satisfies Meta;

type Play = () => Promise<void>;
type More = Pick<ScreenOptions, 'play' | 'showsFailure'> & { heading?: string };
const body = () => within(document.body);
const then = (...steps: Play[]) => async () => {
  for (const step of steps) await step();
};
const type = (name: string, text: string) => async () => userEvent.type(await body().findByRole('textbox', { name }), text);

/* Admin › Skills: who still has a skill once it is deleted. */
const asks = (name: string, says: RegExp) =>
  screen({
    path: '/workspace/settings/skills',
    heading: 'Skills',
    answers: companySkills,
    play: async () => {
      await userEvent.click(await body().findByRole('button', { name: `Actions for ${name}` }));
      await userEvent.click(await body().findByRole('menuitem', { name: 'Delete' }));
      await body().findByText(says);
    },
  });
export const Delete = asks('Brand voice', /^Everyone’s agents will forget it\.$/);
export const DeleteYours = asks('Expense check', /Yours keep your own version/);
export const DeleteColleagues = asks('Ticket triage', /Dana Kim’s agents keep Dana Kim’s own version/);
export const DeleteLeavers = asks('Quarterly business review: slides and talking points for all', /nobody keeps it/);

export const CouldntDelete = screen({
  path: '/workspace/settings/skills',
  heading: 'Skills',
  answers: cantDelete,
  showsFailure: true,
  play: async () => {
    await userEvent.click(await body().findByRole('button', { name: 'Actions for Brand voice' }));
    await userEvent.click(await body().findByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(within(await body().findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await body().findByText('You can’t delete this skill any more.');
  },
});

/* A new one. */
const adding = (answers: Answers, more: More = {}) =>
  screen({ path: '/workspace/settings/skills/workspace/new', heading: 'Add a skill', answers, ...more });
const fills = then(
  type('Name', 'Ticket triage'),
  type('What it’s for', 'Sort new tickets.'),
  type('How to do it', 'Put outages first.'),
);
export const Add = adding(editing());
export const NameTaken = adding(nameTaken, { showsFailure: true, play: then(fills, press(['Add skill'], /already has a skill called/)) });
export const NameMaybeYours = adding(answerLost(), {
  showsFailure: true,
  play: then(fills, press(['Add skill'], /couldn’t save this just now/), press(['Add skill'], /It may be yours/)),
});

/* One that everyone has. */
const edit = (answers: Answers, { heading = 'Edit Ticket triage', ...more }: More = {}) =>
  screen({ path: '/workspace/settings/skills/workspace/ticket-triage/edit', heading, answers, ...more });
const types = type('How to do it', '5. Close it once they’ve answered.');
/** Changes the steps, presses these, and what comes of it is where the keyboard is, in full view. */
const saves = (buttons: string[], says: RegExp): Play =>
  then(types, press(buttons, says), async () => {
    await settled();
    const said = document.activeElement!;
    await expect(said).toHaveTextContent(says);
    const { left, top, bottom, width } = said.getBoundingClientRect();
    for (const y of [top + 4, bottom - 4]) await expect(said.contains(document.elementFromPoint(left + width / 2, y))).toBe(true);
  });
export const Unsaved = edit(editing(), { play: types });
export const Files = edit(editing(), {
  showsFailure: true,
  play: then(press(['Add file'], 'Name of file 3'), type('Name of file 3', 'First Reply.md'), async () => void (await body().findByText(/^Use lowercase letters/))),
});
export const RemoveFile = edit(editing(), { play: press(['Remove tone.md'], 'Its text goes with it.') });
/** The keyboard is on Add file, wherever on the page they were. */
export const FileRemoved = edit(editing(), {
  play: async () => {
    await press(['Remove first-reply.md'], 'Its text goes with it.')();
    await userEvent.click(body().getByRole('button', { name: 'Remove file' }));
    await settled();
    await expect(body().getByRole('button', { name: 'Add file' })).toHaveFocus();
    await expect(body().getByRole('textbox', { name: 'Name of file 1' })).toHaveValue('tone.md');
  },
});
export const Advanced = edit(editing(), { play: press(['Advanced'], /Agents know this skill by its id/) });
const showsRaw = then(press(['Advanced'], 'Edit the raw text'), async () => userEvent.click(body().getByRole('checkbox', { name: 'Edit the raw text' })));
export const RawText = edit(editing(), { play: showsRaw });
export const RawTextStuck = edit(editing(), {
  showsFailure: true,
  play: then(
    showsRaw,
    async () => userEvent.clear(await body().findByRole('textbox', { name: 'Raw text' })),
    type('Raw text', '---\ntitle: Ticket triage\ndescription: Sort tickets: urgent first\n---\nPut outages first.'),
    async () => userEvent.click(body().getByRole('checkbox', { name: 'Edit the raw text' })),
    async () => void (await body().findByText(/^We can’t read this as fields yet/)),
  ),
});
export const Unreadable = edit(unreadable);
/** What they typed is in all that is stored. */
export const UnreadableRawText = edit(unreadable, {
  play: then(types, type('Name', ' and first reply'), press(['Advanced'], 'Edit the raw text'), async () => {
    // Which connectors it names we can't tell.
    await expect(body().queryByRole('combobox')).toBeNull();
    await userEvent.click(body().getByRole('checkbox', { name: 'Edit the raw text' }));
    const { value } = await body().findByRole<HTMLTextAreaElement>('textbox', { name: 'Raw text' });
    await expect(value).toMatch(/# Ask Dana[^]*allowedHosts:[^]*help-desk[^]*title: "Ticket triage and first reply"[^]*5\. Close it/);
  }),
});
export const Long = edit(long, { heading: `Edit ${longTitle}` });

/* A save that doesn't go through at once. */
export const Warned = edit(warned, { showsFailure: true, play: saves(['Save'], /seems to send a password/) });
export const Unchecked = edit(unchecked, { showsFailure: true, play: saves(['Save'], /couldn’t check this one/) });
export const TooBig = edit(tooBig, { showsFailure: true, play: saves(['Save'], /too big to save/) });
export const NoLongerAdmin = edit(noAdmin, { showsFailure: true, play: saves(['Save'], /can’t change the company’s skills any more/) });
export const CouldntSave = edit(failed, { showsFailure: true, play: saves(['Save'], /couldn’t save this just now/) });

/* Somebody else was first. */
export const ChangedMeanwhile = edit(changedMeanwhile, { showsFailure: true, play: saves(['Save'], /^Someone else changed this skill/) });
export const GoneMeanwhile = edit(goneMeanwhile, { heading: 'Add a skill', showsFailure: true, play: saves(['Save'], /^This skill is gone/) });

export const NotFound = edit(notFound, { heading: 'Edit skill', showsFailure: true });
export const CouldntOpen = edit(couldntOpen, { heading: 'Edit skill', showsFailure: true });
