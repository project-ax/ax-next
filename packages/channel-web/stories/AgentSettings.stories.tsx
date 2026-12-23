import type { Meta } from '@storybook/react-vite';
import type { AgentSettingsSection } from '@/lib/workspace-route';
import {
  appsAnswers,
  connectorsAnswers,
  housekeepingAnswers,
  instructionsAnswers,
  memoryAnswers,
  sharingAnswers,
  skillsAnswers,
} from './data/agent-settings';
import { FERN, JUNIPER } from './data/base';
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
export const Skills = section('skills', 'Skills', skillsAnswers);
export const Housekeeping = section('routines', 'Housekeeping', housekeepingAnswers);
