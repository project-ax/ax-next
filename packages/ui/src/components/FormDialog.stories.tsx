import type { Decorator, Meta, StoryObj } from '@storybook/react-vite';
import { Divider } from '../layout/Divider.js';
import { Stack } from '../layout/Stack.js';
import { FormDialog, FormDialogView } from './FormDialog.js';
import { Markdown } from './Markdown.js';
import { Text } from './Text.js';
import { TextArea } from './TextArea.js';
import { TextField } from './TextField.js';

// The open dialog renders into a portal under <body>, so this puts a page behind it: something for the scrim to cover,
// and an element in #storybook-root for the screenshot runner to wait on.
const pageBehind: Decorator = (Story) => (
  <Stack gap="sm">
    <Text role="body-strong">Agents</Text>
    <Text>Juniper</Text>
    <Story />
  </Stack>
);

const meta = {
  title: 'Components/FormDialog',
  decorators: [pageBehind],
} satisfies Meta;

export default meta;
type Story = StoryObj;

const rename = {
  title: 'Rename agent',
  description: 'People see the new name everywhere Juniper shows up.',
} as const;

const fields = (
  <>
    <TextField label="Name" defaultValue="Juniper" />
    <TextArea label="Why the change" placeholder="Optional. Shown in the activity log." />
  </>
);

// Open through the controlled form so the screenshot captures the dialog.
export const Form: Story = {
  tags: ['opens'],
  render: () => (
    <FormDialog {...rename} size="md" submitLabel="Save" onSubmit={() => {}} open onOpenChange={() => {}}>
      {fields}
    </FormDialog>
  ),
};

// The screenshot runner does not wait for play functions, so busy and failed are pinned through the internal view that
// FormDialog itself renders, rather than by submitting a pending or failing onSubmit.
export const BusyAndError: Story = {
  tags: ['opens'],
  render: () => (
    <FormDialogView
      {...rename}
      size="md"
      open
      onOpenChange={() => {}}
      mode={{ submitLabel: 'Save', intent: 'primary', submitDisabled: false, onSubmit: () => {} }}
      busy
      error="That didn't work. Try again."
    >
      {fields}
    </FormDialogView>
  ),
};

export const ViewOnly: Story = {
  tags: ['opens'],
  render: () => (
    <FormDialog title="Share link" description="Anyone with the link can view this page." size="sm" closeLabel="Done" open onOpenChange={() => {}}>
      <TextField label="Link" value="https://canopy.example/s/9f2c41" readOnly />
    </FormDialog>
  ),
};

const SECTIONS = ['What it can read', 'What it can change', 'Who it can message', 'When it runs', 'Where it keeps notes', 'How to undo it'];

// A line between groups: it shows on the dialog's own background, in the dark theme too.
export const WithDivider: Story = {
  tags: ['opens'],
  render: () => (
    <FormDialog title="Everything Juniper can do" size="sm" closeLabel="Done" open onOpenChange={() => {}}>
      <Text>Read your calendar</Text>
      <Divider />
      <Text>Send mail, after asking</Text>
    </FormDialog>
  ),
};

// What an agent wrote, in a dialog: the quote's mark and the rule show there too.
export const WithMarkdown: Story = {
  tags: ['opens'],
  render: () => (
    <FormDialog title="What Juniper wrote" size="sm" closeLabel="Done" open onOpenChange={() => {}}>
      <Markdown text={'> The page opens on Thursday.\n\n---\n\nSent to Ines for a look.'} />
    </FormDialog>
  ),
};

// Phone width: a title that is one long name breaks inside the dialog, the body is taller than the screen and scrolls
// between the pinned title and the pinned buttons.
export const LongBody: Story = {
  tags: ['opens', 'phone'],
  render: () => (
    <FormDialog
      title="Approve Bartholomew_Featherstonehaugh-Wolfeschlegelsteinhausenbergerdorff_quarterly-finance-export?"
      description="Read what this skill does before you approve it. It runs with your connectors."
      size="lg"
      submitLabel="Approve"
      onSubmit={() => {}}
      open
      onOpenChange={() => {}}
    >
      {SECTIONS.map((heading) => (
        <Stack key={heading} gap="xs">
          <Text role="body-strong">{heading}</Text>
          <Text>
            It reads the quarterly sheets from the finance drive, totals each region, and writes a summary into the shared
            folder. It never deletes a file, and it asks before it sends anything to anyone outside the workspace.
          </Text>
        </Stack>
      ))}
      <TextArea label="Note for the author" placeholder="Optional." />
    </FormDialog>
  ),
};

// Closed: the built-in trigger button, on the page.
export const Trigger: Story = {
  render: () => (
    <FormDialog {...rename} size="md" submitLabel="Save" onSubmit={() => {}} trigger={{ label: 'Rename' }}>
      {fields}
    </FormDialog>
  ),
};
