import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import type { AgentSettingsSection } from '@/lib/workspace-route';
import {
  advancedAnswers,
  appsAnswers,
  connectorsAnswers,
  housekeepingAnswers,
  instructionsAnswers,
  memoryAnswers,
  sharingAnswers,
  suggestionsOffForAll,
} from './data/agent-settings';
import { FERN, HAZEL, JUNIPER } from './data/base';
import { fernInSlack } from './data/slack';
import type { Answers } from './lib/answers';
import { screen } from './lib/screen';

export default { title: 'Agent settings' } satisfies Meta;

const section = (id: AgentSettingsSection, heading: string, answers: Answers = {}, agent = JUNIPER) =>
  screen({ path: `/workspace/agents/${agent}/settings/${id}`, heading, answers });

export const Instructions = section('instructions', 'Instructions', instructionsAnswers);
export const Sharing = section('sharing', 'Sharing', sharingAnswers);
export const Model = section('model', 'Model');
export const Connectors = section('connectors', 'Connectors', connectorsAnswers);
export const Slack = section('slack', 'Slack', fernInSlack, FERN);
export const Apps = section('apps', 'Apps', appsAnswers);
export const Memory = section('memory', 'Memory', memoryAnswers);
export const Housekeeping = section('routines', 'Housekeeping', housekeepingAnswers);

const advanced = (answers: Answers) =>
  screen({
    path: `/workspace/agents/${HAZEL}/settings/routines`,
    heading: 'Housekeeping',
    answers,
    play: async () => {
      const page = within(document.body);
      await userEvent.click(await page.findByRole('button', { name: 'Advanced' }));
      const suggest = await page.findByRole('switch', { name: 'Suggest skills' });
      await page.findByLabelText('Longest one reply can run (minutes)');
      suggest.scrollIntoView({ block: 'center' });
    },
  });
export const Advanced = advanced(advancedAnswers);
export const AdvancedSuggestionsOffForAll = advanced(suggestionsOffForAll);
