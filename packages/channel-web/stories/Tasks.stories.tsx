import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { JUNIPER } from './data/base';
import { LAUNCH_TASK, launchTaskAnswers, tasksAnswers } from './data/tasks';
import { screen } from './lib/screen';

export default { title: 'Workspace/Tasks' } satisfies Meta;

export const List = screen({
  path: '/workspace/tasks',
  heading: 'Tasks',
  answers: tasksAnswers,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(await page.findByRole('button', { name: /1 paused/ }));
    await userEvent.click(await page.findByRole('button', { name: /1 done/ }));
    (document.activeElement as HTMLElement).blur();
  },
});

export const Empty = screen({ path: '/workspace/tasks', heading: 'Tasks' });

export const OneTask = screen({
  path: `/workspace/tasks/${JUNIPER}/${LAUNCH_TASK}`,
  heading: 'Launch the new scheduling page',
  answers: launchTaskAnswers,
});
