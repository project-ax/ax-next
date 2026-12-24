import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { firstDayAnswers, manySkillsAnswers, skillsAnswers, warningAnswers } from './data/skills';
import { status } from './lib/answers';
import { screen } from './lib/screen';

export default { title: 'Workspace/Skills' } satisfies Meta;

export const List = screen({ path: '/workspace/skills', heading: 'Skills', answers: skillsAnswers });

export const FirstDay = screen({ path: '/workspace/skills', heading: 'Teach it once', answers: firstDayAnswers });

export const Many = screen({ path: '/workspace/skills', heading: 'Skills', answers: manySkillsAnswers });

export const Yours = screen({
  path: '/workspace/skills/friday-client-update',
  heading: 'Friday client update',
  answers: skillsAnswers,
});

export const FromAColleague = screen({
  path: '/workspace/skills/ticket-triage',
  heading: 'Ticket triage',
  answers: skillsAnswers,
});

async function openEdit(canvasElement: HTMLElement) {
  await userEvent.click(await within(canvasElement).findByRole('button', { name: 'More actions' }));
  // Menus and dialogs are drawn outside the page.
  const body = within(document.body);
  await userEvent.click(await body.findByRole('menuitem', { name: 'Edit' }));
  return within(await body.findByRole('dialog', { name: 'Edit skill' }));
}

export const Edit = screen({
  path: '/workspace/skills/friday-client-update',
  heading: 'Edit skill',
  answers: skillsAnswers,
  play: async ({ canvasElement }) => {
    await openEdit(canvasElement);
  },
});

export const EditWarning = screen({
  path: '/workspace/skills/friday-client-update',
  heading: 'Edit skill',
  answers: warningAnswers,
  showsFailure: true,
  play: async ({ canvasElement }) => {
    const dialog = await openEdit(canvasElement);
    await userEvent.type(dialog.getByRole('textbox', { name: 'How to do it' }), '5. Send the client a password reset link.');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await dialog.findByRole('button', { name: 'Save anyway' });
  },
});

export const LoadError = screen({
  path: '/workspace/skills',
  heading: 'Skills',
  answers: { 'GET /api/skills': status(500) },
  showsFailure: true,
});
