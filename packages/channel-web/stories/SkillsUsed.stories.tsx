import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { JUNIPER } from './data/base';
import { all, command, memory, odd, replyAfter, skill, whileDoing } from './data/skills-used';
import type { Answers } from './lib/answers';
import { screen } from './lib/screen';

export default { title: 'Workspace/Skills used' } satisfies Meta;

const body = within(document.body);
/** Opens these, one after the other. */
const opening = (answers: Answers, ...lines: string[]) =>
  screen({
    path: `/workspace/agents/${JUNIPER}`,
    heading: 'Juniper',
    answers,
    play: async () => {
      for (const name of lines) await userEvent.click(await body.findByRole('button', { name }));
    },
  });

const [friday, triage] = [skill('friday-client-update'), skill('ticket-triage')];
const TWO = [memory, friday, command('git log --since=friday --oneline'), command('ls drafts'), memory, triage, command('python3 sort_tickets.py')];
const two = replyAfter(TWO);

export const Closed = opening(two);
export const Open = opening(two, 'Used 2 skills, ran 3 commands');
export const UnderTheAgentsWords = opening(
  replyAfter(TWO.map((did, i) => (i === 0 ? { ...did, intent: 'Checking what Harbor Dental asked for.' } : i === 5 ? { ...did, intent: 'Sorting the open tickets.' } : did))),
  'Used 2 skills, ran 3 commands',
);
export const One = opening(replyAfter([friday]), 'Used a skill');
export const Many = opening(replyAfter([command('ls'), ...all.map((id) => skill(id)), command('pwd')]), 'Used 5 skills, ran 2 commands');
export const ManyOpen = opening(replyAfter([command('ls'), ...all.map((id) => skill(id)), command('pwd')]), 'Used 5 skills, ran 2 commands', 'Used 5 skills');
export const OnlySkills = opening(replyAfter(all.map((id) => skill(id))), 'Used 5 skills');

export const Working = opening(whileDoing(command('ls'), memory, friday));
export const WorkingOpen = opening(whileDoing(triage, command('ls'), friday), 'Using Friday client update…');
export const Remembering = opening(whileDoing(friday, memory));

export const DidntOpen = opening(replyAfter([{ ...triage, status: 'failed' }]));
export const DidntOpenAtFirst = opening(replyAfter([{ ...triage, status: 'failed' }, triage, { ...skill('brand-voice'), status: 'waiting' }]), 'Used a skill, 1 waiting for you');
export const Deleted = opening(replyAfter([skill('vendor-check'), command('ls'), triage]), 'Used 2 skills, ran a command');
export const OddNames = opening(replyAfter([command('ls'), ...odd.map((id) => skill(id))]), 'Used 3 skills, ran a command');
/** The ids in a Slack thread may be somebody else's, so these are only names. */
export const FromSlack = opening(replyAfter(TWO, { origin: 'slack' }), 'Used 2 skills, ran 3 commands');
