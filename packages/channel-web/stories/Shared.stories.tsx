import type { Meta } from '@storybook/react-vite';
import { screen } from './lib/screen';
import { status } from './lib/answers';

export default { title: 'Shared' } satisfies Meta;

export const LoadError = screen({
  path: '/a/sampleSharedPageCode000000000001',
  heading: 'Shared with you',
  answers: { 'GET /api/shared/:code': status(500) },
  showsFailure: true,
});
