import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { screen } from './lib/screen';
import {
  branded,
  companySkills,
  connectorAnswers,
  editCompanySkill,
  editConnector,
  modelAnswers,
  modelKeys,
  noCompanySkills,
  noConnectors,
  signInMethods,
  skillNameTaken,
  teamAnswers,
  usage,
} from './data/admin';
import { slackConnected, slackNotSetUp } from './data/slack';

export default { title: 'Admin' } satisfies Meta;

export const Skills = screen({ path: '/workspace/settings/skills', heading: 'Skills', answers: companySkills });

export const SkillsEmpty = screen({ path: '/workspace/settings/skills', heading: 'Skills', answers: noCompanySkills });

export const SkillEditor = screen({
  path: '/workspace/settings/skills/workspace/ticket-triage/edit',
  heading: 'Edit skill: ticket-triage',
  answers: editCompanySkill,
});

export const SkillNameTaken = screen({
  path: '/workspace/settings/skills/workspace/new',
  heading: 'Add a skill',
  answers: [companySkills, skillNameTaken],
  showsFailure: true,
  play: async () => {
    const page = within(document.body);
    await userEvent.type(await page.findByLabelText('Name'), 'ticket-triage');
    await userEvent.type(page.getByLabelText('Description'), 'Sort new tickets.');
    await userEvent.type(page.getByLabelText('Instructions'), 'Put outages first.');
    await userEvent.click(page.getByRole('button', { name: 'Create skill' }));
    await page.findByText(/There is already a skill/);
  },
});

export const Connectors = screen({
  path: '/workspace/settings/connectors',
  heading: 'Connectors',
  answers: connectorAnswers,
});

export const ConnectorsEmpty = screen({
  path: '/workspace/settings/connectors',
  heading: 'Connectors',
  answers: noConnectors,
});

export const ConnectorEditor = screen({
  path: '/workspace/settings/connectors/help-desk/edit',
  heading: 'Edit connector',
  answers: editConnector,
});

export const ConnectorDirectory = screen({
  path: '/workspace/settings/connectors/directory',
  heading: 'Find a connector',
  answers: connectorAnswers,
  play: async () => {
    const page = within(document.body);
    await userEvent.type(await page.findByRole('searchbox', { name: 'Search the directory' }), 'calendar');
    await page.findByRole('list', { name: 'Directory results' });
  },
});

export const ModelKeys = screen({
  path: '/workspace/settings/providers',
  heading: 'AI model keys',
  answers: modelKeys,
});

export const Models = screen({
  path: '/workspace/settings/models',
  heading: 'Available models',
  answers: modelAnswers,
});

export const HelperModel = screen({
  path: '/workspace/settings/model-config',
  heading: 'Helper model',
  answers: modelAnswers,
});

export const SignInMethods = screen({
  path: '/workspace/settings/auth-providers',
  heading: 'Sign-in methods',
  answers: signInMethods,
});

export const Teams = screen({ path: '/workspace/settings/teams', heading: 'Teams', answers: teamAnswers });

export const Slack = screen({ path: '/workspace/settings/slack', heading: 'Slack', answers: slackConnected });

export const SlackNotSetUp = screen({ path: '/workspace/settings/slack', heading: 'Slack', answers: slackNotSetUp });

export const Branding = screen({ path: '/workspace/settings/branding', heading: 'Branding', answers: branded });

export const Usage = screen({ path: '/workspace/settings/usage', heading: 'Usage and limits', answers: usage });
