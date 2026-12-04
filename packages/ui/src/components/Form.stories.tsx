import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Form } from './Form.js';
import type { FormProps } from './Form.js';
import { FormActions } from './FormActions.js';
import { Select } from './Select.js';
import { Switch } from './Switch.js';
import { TextArea } from './TextArea.js';
import { TextField } from './TextField.js';

const MODELS = [
  { value: 'sonnet', label: 'Claude Sonnet' },
  { value: 'haiku', label: 'Claude Haiku' },
];

function AgentFields({ busy }: { busy?: boolean }) {
  const [model, setModel] = useState('sonnet');
  const [memory, setMemory] = useState(true);
  return (
    <>
      <TextField label="Agent name" defaultValue="Juniper" required />
      <TextArea label="Instructions" description="What this agent should focus on." defaultValue="Answer questions about our docs." />
      <Select label="Model" value={model} onChange={setModel} options={MODELS} />
      <Switch label="Remember past chats" checked={memory} onChange={setMemory} />
      <FormActions submitLabel="Save" onCancel={() => {}} busy={busy ?? false} />
    </>
  );
}

const meta = {
  title: 'Components/Form',
  component: Form,
  render: (args: FormProps) => <Form {...args} />,
  args: { onSubmit: () => {}, children: <AgentFields /> },
  // stories.spec.ts runs at 800px wide; a form column is 480px.
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 480 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Form>;

export default meta;
type Story = StoryObj<typeof meta>;

// Fields, then Cancel and Save, right-aligned. Enter in the name field submits.
export const Default: Story = {};
// Saving: the button keeps its label, shows a spinner and swallows a second submit.
export const Busy: Story = { args: { children: <AgentFields busy /> } };
