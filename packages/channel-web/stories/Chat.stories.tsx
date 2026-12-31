import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { JUNIPER } from './data/base';
import { conversationAnswers, emptyChatAnswers, learnedAnswers } from './data/chat';
import { connectorAsked } from './data/workspace';
import { screen } from './lib/screen';

export default { title: 'Workspace/Chat' } satisfies Meta;

export const Conversation = screen({
  path: `/workspace/agents/${JUNIPER}`,
  heading: 'Juniper',
  answers: conversationAnswers,
});

export const Empty = screen({
  path: `/workspace/agents/${JUNIPER}`,
  heading: 'Juniper',
  answers: emptyChatAnswers,
});

export const ConnectorAsked = screen({
  path: `/workspace/agents/${JUNIPER}`,
  heading: 'Juniper',
  answers: { ...conversationAnswers, ...connectorAsked },
});

export const MemoryPanel = screen({
  path: `/workspace/agents/${JUNIPER}`,
  heading: 'Memory',
  answers: learnedAnswers,
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('radio', { name: 'Memory' }));
    // On a phone the panel is drawn outside the page.
    await within(document.body).findByText(/people who asked for updates/);
    (document.activeElement as HTMLElement).blur();
  },
});
