import type { Meta } from '@storybook/react-vite';
import { JUNIPER } from './data/base';
import { conversationAnswers, emptyChatAnswers } from './data/chat';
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
