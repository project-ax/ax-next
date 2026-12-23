import type { Meta } from '@storybook/react-vite';
import { screen } from './lib/screen';

export default { title: 'Sign in' } satisfies Meta;

export const SignedOut = screen({ path: '/', heading: 'Sign in to start chatting', user: null });
