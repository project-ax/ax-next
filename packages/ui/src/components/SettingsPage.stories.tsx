import type { Meta, StoryObj } from '@storybook/react-vite';
import { HardDrive, KeyRound, Palette } from 'lucide-react';
import { Stack } from '../layout/Stack.js';
import { AppShell } from './AppShell.js';
import { Button } from './Button.js';
import { Card } from './Card.js';
import { KeyValueList } from './KeyValueList.js';
import { NavItem, NavSection } from './Nav.js';
import { Section } from './Section.js';
import { SettingsPage } from './SettingsPage.js';
import { Sidebar } from './Sidebar.js';
import { Text } from './Text.js';

// A page fills AppShell's main, so every story renders the whole frame.
const meta = {
  title: 'Components/SettingsPage',
  component: SettingsPage,
  parameters: { layout: 'fullscreen' },
  args: { title: 'Storage', children: null },
} satisfies Meta<typeof SettingsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const sidebar = (
  <Sidebar label="Settings" header={<Text role="body-strong">Settings</Text>}>
    <NavSection label="Workspace" hideLabel>
      <NavItem label="Storage" icon={HardDrive} current onSelect={() => {}} />
      <NavItem label="AI model keys" icon={KeyRound} onSelect={() => {}} />
      <NavItem label="Branding" icon={Palette} onSelect={() => {}} />
    </NavSection>
  </Sidebar>
);

export const TwoSections: Story = {
  render: () => (
    <AppShell sidebar={sidebar} navLabel="Settings navigation">
      <SettingsPage title="Storage" description="Where your agents keep their files.">
        <Stack gap="section">
          <Section title="Usage">
            <Card>
              <Text>You are using 2 GB of 10 GB.</Text>
            </Card>
          </Section>
          <Section
            title="Location"
            action={
              <Button intent="quiet" size="sm">
                Change
              </Button>
            }
          >
            <Card>
              <KeyValueList items={[{ label: 'Provider', value: 'Built-in' }, { label: 'Region', value: 'us-east' }]} />
            </Card>
          </Section>
        </Stack>
      </SettingsPage>
    </AppShell>
  ),
};

// An admin-only part of a page everyone sees: the section carries the marker, not the page.
export const ScopedSection: Story = {
  render: () => (
    <AppShell sidebar={sidebar} navLabel="Settings navigation">
      <SettingsPage title="Branding">
        <Stack gap="section">
          <Section title="Your theme">
            <Card>
              <Text>Light, following your system.</Text>
            </Card>
          </Section>
          <Section title="Workspace logo" scope="workspace" description="Shown on the sign-in page and in the sidebar.">
            <Card>
              <Button>Upload a logo</Button>
            </Card>
          </Section>
        </Stack>
      </SettingsPage>
    </AppShell>
  ),
};
