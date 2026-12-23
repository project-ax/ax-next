import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { screen, type ScreenOptions } from './lib/screen';
import { FERN, JUNIPER } from './data/base';
import {
  editAgent,
  editRoutine,
  editSkill,
  INVOICE_ROUTINE,
  manyAgents,
  manyRoutines,
  manySites,
  manySkills,
  memberSkills,
  noAgents,
  noRoutines,
  noSites,
  noSkills,
  noStorage,
  usedStorage,
} from './data/settings';

export default { title: 'Settings' } satisfies Meta;

const openEveryonesStorage: ScreenOptions['play'] = async ({ canvasElement }) => {
  await userEvent.click(await within(canvasElement).findByRole('button', { name: /^Everyone’s storage/ }));
};

export const Skills = screen({ path: '/workspace/settings/skills', heading: 'Skills', answers: manySkills });

export const SkillsEmpty = screen({ path: '/workspace/settings/skills', heading: 'Skills', answers: noSkills });

export const SkillsAsMember = screen({ path: '/workspace/settings/skills', heading: 'Skills', user: 'member', answers: memberSkills });

export const EditSkill = screen({
  path: '/workspace/settings/skills/weekly-customer-update/edit',
  heading: 'Edit skill',
  answers: editSkill,
});

export const Sites = screen({ path: '/workspace/settings/sites', heading: 'Sites', answers: manySites });

export const SitesEmpty = screen({ path: '/workspace/settings/sites', heading: 'Sites', answers: noSites });

export const Agents = screen({ path: '/workspace/settings/agents', heading: 'Agents', answers: manyAgents });

export const AgentsEmpty = screen({ path: '/workspace/settings/agents', heading: 'Agents', answers: noAgents });

export const EditAgent = screen({
  path: `/workspace/settings/agents/${JUNIPER}/edit`,
  heading: 'Edit Juniper',
  answers: editAgent,
});

export const Routines = screen({ path: '/workspace/settings/routines', heading: 'Routines', answers: manyRoutines });

export const RoutinesEmpty = screen({ path: '/workspace/settings/routines', heading: 'Routines', answers: noRoutines });

export const EditRoutine = screen({
  path: `/workspace/settings/routines/agents/${FERN}/${INVOICE_ROUTINE}/edit`,
  heading: 'Edit routine',
  answers: editRoutine,
});

export const Storage = screen({
  path: '/workspace/settings/storage',
  heading: 'Storage',
  answers: usedStorage,
  play: openEveryonesStorage,
});

export const StorageEmpty = screen({
  path: '/workspace/settings/storage',
  heading: 'Storage',
  answers: noStorage,
  play: openEveryonesStorage,
});
