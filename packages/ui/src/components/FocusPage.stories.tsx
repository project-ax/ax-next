import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './Button.js';
import { FocusPage } from './FocusPage.js';
import { Form } from './Form.js';
import { FormActions } from './FormActions.js';
import { Notice } from './Notice.js';
import { Text } from './Text.js';
import { TextField } from './TextField.js';

// A full-screen page is the whole screen: it renders its own main, never inside AppShell. The `phone` tag renders at phone width.
const meta = {
  title: 'Components/FocusPage',
  component: FocusPage,
  parameters: { layout: 'fullscreen' },
  args: { title: 'Sign in', children: null },
} satisfies Meta<typeof FocusPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const brand = <Text role="body-strong">Acme</Text>;

export const SignIn: Story = {
  render: () => (
    <FocusPage title="Sign in" brand={brand} description="Use your work account.">
      <Button intent="primary">Continue with Google</Button>
      <Notice tone="info">Signing in is limited to people at Acme.</Notice>
    </FocusPage>
  ),
};

function StepFields({ more = false }: { more?: boolean }) {
  return (
    <Form onSubmit={() => {}}>
      <TextField label="Your name" required />
      <TextField label="Email" required />
      {more ? <TextField label="Workspace name" description="Shown to everyone you invite." required /> : null}
      {more ? <TextField label="Job title" description="Optional. Helps your team find you." /> : null}
      <FormActions submitLabel="Continue" />
    </Form>
  );
}

export const Step: Story = {
  render: () => (
    <FocusPage title="Create your admin account" brand={brand} step={{ current: 2, total: 3 }} description="You will manage the workspace.">
      <StepFields />
    </FocusPage>
  ),
};

// Taller than 600px: the page starts at the top and scrolls to its last control.
export const StepPhone: Story = {
  tags: ['phone'],
  render: () => (
    <FocusPage title="Create your admin account" brand={brand} step={{ current: 2, total: 3 }} description="You will manage the workspace.">
      <Notice tone="danger" title="That did not work">
        We could not create the account. Check the details and try again, and if it keeps happening, ask whoever invited you
        to send a fresh link.
      </Notice>
      <StepFields more />
    </FocusPage>
  ),
};

const LONG_NAME = 'A'.repeat(120);

export const LongUnbrokenNamePhone: Story = {
  tags: ['phone'],
  render: () => (
    <FocusPage
      title={
        <>
          <strong>
            <bdi>{LONG_NAME}</bdi>
          </strong>{' '}
          wants to use <bdi>Linear</bdi> as you
        </>
      }
    >
      <Button intent="primary">Allow</Button>
    </FocusPage>
  ),
};

export const Boot: Story = {
  render: () => <FocusPage title="Loading your workspace…" brand={brand} description="This takes a moment." />,
};
