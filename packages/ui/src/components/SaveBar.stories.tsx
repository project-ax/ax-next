import type { Meta, StoryObj } from '@storybook/react-vite';
import { HardDrive, KeyRound, Palette } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Stack } from '../layout/Stack.js';
import { AppShell } from './AppShell.js';
import { ConfirmAction } from './ConfirmAction.js';
import { Form } from './Form.js';
import { NavItem, NavSection } from './Nav.js';
import { SaveBar } from './SaveBar.js';
import { Section } from './Section.js';
import { SettingsPage } from './SettingsPage.js';
import { Sidebar } from './Sidebar.js';
import { Text } from './Text.js';
import { TextField } from './TextField.js';

const meta = {
  title: 'Components/SaveBar',
  component: SaveBar,
  args: { dirty: true, onDiscard: () => {} },
} satisfies Meta<typeof SaveBar>;

export default meta;
type Story = StoryObj<typeof meta>;

// Outside a page frame: a plain column, so nothing to stick to and no inset.
const column = (bar: ReactNode) => (
  <Stack gap="md">
    <TextField label="Workspace name" defaultValue="Canopy Labs" />
    {bar}
  </Stack>
);

export const Default: Story = {
  render: () => column(<SaveBar dirty onDiscard={() => {}} onSave={() => {}} />),
};

export const Busy: Story = {
  render: () => column(<SaveBar dirty busy onDiscard={() => {}} onSave={() => {}} />),
};

export const SaveDisabled: Story = {
  render: () => column(<SaveBar dirty disabled onDiscard={() => {}} onSave={() => {}} />),
};

const sidebar = (
  <Sidebar label="Settings" header={<Text role="body-strong">Settings</Text>}>
    <NavSection label="Workspace" hideLabel>
      <NavItem label="Storage" icon={HardDrive} current onSelect={() => {}} />
      <NavItem label="AI model keys" icon={KeyRound} onSelect={() => {}} />
      <NavItem label="Branding" icon={Palette} onSelect={() => {}} />
    </NavSection>
  </Sidebar>
);

const FIELDS = [
  'Workspace name',
  'Support email',
  'Billing contact',
  'Default region',
  'Bucket prefix',
  'Retention (days)',
  'Upload limit (MB)',
  'Archive after (days)',
  'Backup schedule',
  'Audit log destination',
  'Webhook URL',
  'Notes for admins',
];
const SAVED: Record<string, string> = Object.fromEntries(FIELDS.map((f, i) => [f, `Value ${i + 1}`]));

// A long settings page in submit mode: one field starts edited, Discard puts the saved values back, and Save is busy
// for 400 ms and then lands.
function LongSettings() {
  const [saved, setSaved] = useState(SAVED);
  const [draft, setDraft] = useState<Record<string, string>>({ ...SAVED, 'Workspace name': 'Canopy Labs (new)' });
  const [busy, setBusy] = useState(false);
  const dirty = FIELDS.some((f) => draft[f] !== saved[f]);
  const save = () => {
    setBusy(true);
    setTimeout(() => {
      setSaved(draft);
      setBusy(false);
    }, 400);
  };
  return (
    <SettingsPage title="Storage" description="Where your agents keep their files.">
      <Form onSubmit={save}>
        <Section title="Details">
          <Stack gap="md">
            {FIELDS.map((f) => (
              <TextField key={f} label={f} value={draft[f] ?? ''} onChange={(v) => setDraft((d) => ({ ...d, [f]: v }))} />
            ))}
          </Stack>
        </Section>
        <SaveBar dirty={dirty} busy={busy} onDiscard={() => setDraft(saved)} />
      </Form>
    </SettingsPage>
  );
}

export const InSettingsPage: Story = {
  parameters: { layout: 'fullscreen' },
  render: () => (
    <AppShell sidebar={sidebar} navLabel="Settings navigation">
      <LongSettings />
    </AppShell>
  ),
};

// Compact: the header scrolls away, the bar stays stuck, and so does its inset. At 390px the bar still fits on one line;
// stories.spec.ts narrows the window until it wraps.
export const InSettingsPagePhone: Story = {
  tags: ['phone'],
  parameters: { layout: 'fullscreen' },
  render: () => (
    <AppShell sidebar={sidebar} compact navLabel="Settings navigation">
      <LongSettings />
    </AppShell>
  ),
};

// Click mode, with a confirm first: Save opens the dialog, and confirming saves.
function ConfirmFirst() {
  const [saved, setSaved] = useState('Canopy Labs');
  const [draft, setDraft] = useState('Canopy Labs (new)');
  const [asking, setAsking] = useState(false);
  return (
    <SettingsPage title="Branding">
      <Section title="Name">
        <TextField label="Workspace name" value={draft} onChange={setDraft} />
      </Section>
      <SaveBar dirty={draft !== saved} onDiscard={() => setDraft(saved)} onSave={() => setAsking(true)} />
      <ConfirmAction
        open={asking}
        onOpenChange={setAsking}
        tone="neutral"
        title="Save these changes?"
        description="Everyone in the workspace sees the new name."
        confirmLabel="Save"
        onConfirm={() => setSaved(draft)}
      />
    </SettingsPage>
  );
}

export const ConfirmOnSave: Story = {
  parameters: { layout: 'fullscreen' },
  render: () => (
    <AppShell sidebar={sidebar} navLabel="Settings navigation">
      <ConfirmFirst />
    </AppShell>
  ),
};
