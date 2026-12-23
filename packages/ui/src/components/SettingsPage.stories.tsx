import type { Meta, StoryObj } from '@storybook/react-vite';
import { Bot, Brain, HardDrive, KeyRound, Palette, Plug, Shield, Sparkles, Users, Wrench } from 'lucide-react';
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
      </SettingsPage>
    </AppShell>
  ),
};

// An admin-only part of a page everyone sees: the section carries the marker, not the page.
export const ScopedSection: Story = {
  render: () => (
    <AppShell sidebar={sidebar} navLabel="Settings navigation">
      <SettingsPage title="Branding">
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
      </SettingsPage>
    </AppShell>
  ),
};

const AGENT_SECTIONS = [
  { label: 'Model', icon: Bot },
  { label: 'Instructions', icon: Sparkles },
  { label: 'Memory', icon: Brain },
  { label: 'Skills', icon: Wrench },
  { label: 'Connectors', icon: Plug },
  { label: 'Sharing', icon: Users },
  { label: 'Permissions', icon: Shield },
  { label: 'Storage', icon: HardDrive },
  { label: 'Advanced', icon: KeyRound },
];

// The caller passes `nav` only where there is room (lg and up); the page is as wide with it as without.
export const WithSectionNav: Story = {
  name: 'With section nav',
  render: () => (
    <AppShell sidebar={sidebar} navLabel="Settings navigation">
      <SettingsPage
        title="Quill settings"
        description="How this agent thinks and what it can reach."
        nav={
          <NavSection label="Agent settings sections" hideLabel>
            {AGENT_SECTIONS.map((s) => (
              <NavItem key={s.label} label={s.label} icon={s.icon} current={s.label === 'Instructions'} onSelect={() => {}} />
            ))}
          </NavSection>
        }
      >
        <Section title="Instructions">
          <Card>
            <Text>You are Quill, a careful editor. Keep replies short.</Text>
          </Card>
        </Section>
        <Section title="Memory">
          <Card>
            <Text>Quill remembers what you tell it to.</Text>
          </Card>
        </Section>
      </SettingsPage>
    </AppShell>
  ),
};
