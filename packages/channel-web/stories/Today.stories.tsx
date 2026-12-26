import type { Meta } from '@storybook/react-vite';
import { status } from './lib/answers';
import { screen } from './lib/screen';
import { busyToday, connectorsAsked } from './data/workspace';

export default { title: 'Workspace/Today' } satisfies Meta;

export const NeedsYou = screen({ path: '/workspace', heading: 'Today', answers: busyToday });

export const ConnectorsAsked = screen({ path: '/workspace', heading: 'Today', answers: connectorsAsked });

export const Empty = screen({ path: '/workspace', heading: 'Today' });

export const LoadError = screen({
  path: '/workspace',
  heading: 'We could not load your workspace.',
  answers: { 'GET /api/workspace/state': status(500) },
  showsFailure: true,
});
