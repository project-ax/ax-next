import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { FERN, JUNIPER, SAGE } from './data/base';
import { cannotSort, couldNotLoad, FELLSIDE_LINE, fern, juniper, nothingYet, onlyAFew, sage, sorting } from './data/memory';
import type { Answers } from './lib/answers';
import { press } from './lib/press';
import { screen, type ScreenOptions } from './lib/screen';

export default { title: 'Workspace/Memory' } satisfies Meta;

const memory = (answers: Answers, over: Partial<ScreenOptions> = {}, agent = JUNIPER) =>
  screen({ path: `/workspace/agents/${agent}/settings/memory`, heading: 'Memory', answers, ...over });

const topic = (id: string, heading: string, play?: () => Promise<void>) =>
  memory(juniper, { path: `/workspace/agents/${JUNIPER}/settings/memory/${id}`, heading, ...(play !== undefined ? { play } : {}) });

export const TheMemoryPage = memory(juniper);
export const Customers = topic('customers', 'Customers and partners');
export const AboutYou = topic('you', 'About you');
/** Somebody kept its address, and the last of it has gone. */
export const EmptyTopic = topic('market', 'Market');
export const IsThisRight = topic('customers', 'Customers and partners', press([FELLSIDE_LINE], 'Is this right?'));
/** The line says so where it was, with its Undo. */
export const Forgotten = topic('customers', 'Customers and partners', press([FELLSIDE_LINE, 'Forget this'], 'Forgotten.'));
/** All of a thing: the row says what that means from now on. */
export const ForgottenWhole = topic('customers', 'Customers and partners', press([FELLSIDE_LINE, 'Forget all of “Fellside”'], /^Forgotten\. Juniper/));

export const Found = memory(juniper, {
  play: async () => {
    const body = within(document.body);
    await userEvent.type(await body.findByRole('searchbox'), 'Fellside{Enter}');
    await body.findByRole('list', { name: 'Found' });
    // What was looked for may be there too.
    await body.findByRole('button', { name: 'Recently forgotten' });
  },
});
export const RecentlyForgotten = memory(juniper, { play: press(['Recently forgotten'], /They’re deleted for good after 30 days/) });

export const SharedAgent = memory(fern, {}, FERN);
/** Sam can read it and search it, and only its owner can change it. */
export const SomeoneElsesAgent = memory(sage, {}, SAGE);
export const OnlyAFew = memory(onlyAFew);
export const NothingYet = memory(nothingYet);
export const Sorting = memory(sorting);
export const CannotSort = memory(cannotSort);
export const CouldNotLoad = memory(couldNotLoad, { showsFailure: true });
