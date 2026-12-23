import type { Meta } from '@storybook/react-vite';
import { JUNIPER } from './data/base';
import { conversationAnswers, emptyChatAnswers } from './data/chat';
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
