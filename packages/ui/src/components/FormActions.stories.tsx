import type { Meta, StoryObj } from '@storybook/react-vite';
import { Stack } from '../layout/Stack.js';
import { Form } from './Form.js';
import { FormActions } from './FormActions.js';
import { TextField } from './TextField.js';

const meta = {
  title: 'Components/FormActions',
  component: FormActions,
  args: { submitLabel: 'Save', onCancel: () => {} },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 480 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FormActions>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
// No onCancel: the submit button alone, still right-aligned.
export const SubmitOnly: Story = { render: () => <FormActions submitLabel="Create agent" /> };
// Busy: the submit keeps its label behind a spinner; Cancel is disabled until the request settles.
export const Busy: Story = { args: { busy: true } };
// A destructive submit: the danger look, Cancel still quiet.
export const Danger: Story = { args: { submitLabel: 'Pause agents', intent: 'danger' } };
export const Disabled: Story = { args: { disabled: true } };
// A step after something was already saved: the quiet button skips rather than cancels.
export const CancelLabel: Story = { args: { submitLabel: 'Save', cancelLabel: 'Skip for now' } };
// A dialog footer: the actions sit outside the form and submit it through form=.
export const OutsideTheForm: Story = {
  render: () => (
    <Stack gap="lg">
      <Form onSubmit={() => {}} id="rename-chat">
        <TextField label="Chat name" defaultValue="Quarterly plan" />
      </Form>
      <FormActions submitLabel="Rename" onCancel={() => {}} form="rename-chat" />
    </Stack>
  ),
};
