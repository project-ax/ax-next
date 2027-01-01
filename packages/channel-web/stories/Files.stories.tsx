import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { JUNIPER } from './data/base';
import { filesAnswers, noFilesAnswers } from './data/chat';
import { screen, type ScreenOptions } from './lib/screen';

export default { title: 'Workspace/Files' } satisfies Meta;

// The `/files` address opens the chat with its side panel closed, so the story opens it.
const openFiles: ScreenOptions['play'] = async ({ canvasElement }) => {
  await userEvent.click(await within(canvasElement).findByRole('radio', { name: 'Files' }));
  await within(document.body).findByRole('heading', { name: 'Files', level: 2 });
  (document.activeElement as HTMLElement).blur();
};

export const Folder = screen({
  path: `/workspace/agents/${JUNIPER}/files`,
  heading: 'Files',
  answers: filesAnswers,
  play: openFiles,
});

// The file takes the list's place in the panel, with a way back.
export const OneFile = screen({
  path: `/workspace/agents/${JUNIPER}/files`,
  heading: 'Files',
  answers: filesAnswers,
  play: async (context) => {
    await openFiles!(context);
    const page = within(document.body);
    await userEvent.click(await page.findByRole('button', { name: 'email-draft.md' }));
    await page.findByText('Hi all,');
    (document.activeElement as HTMLElement).blur();
  },
});

export const Empty = screen({
  path: `/workspace/agents/${JUNIPER}/files`,
  heading: 'Files',
  answers: noFilesAnswers,
  play: openFiles,
});
