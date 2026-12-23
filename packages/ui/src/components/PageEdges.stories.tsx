import type { Meta, StoryObj } from '@storybook/react-vite';
import { Home, Settings } from 'lucide-react';
import type { ReactNode } from 'react';
import { AppShell } from './AppShell.js';
import { DetailPage } from './DetailPage.js';
import { ListPage } from './ListPage.js';
import { NavItem, NavSection } from './Nav.js';
import { SettingsPage } from './SettingsPage.js';
import { Sidebar } from './Sidebar.js';
import { Text } from './Text.js';
import { Thread } from './Thread.js';
import { WorkspacePage } from './WorkspacePage.js';

// Every page type in the app frame, with probes as wide as its column. stories.spec.ts ("page edges") measures them:
// they must all share the same left and right edges, so nothing moves sideways between pages.
const meta = {
  title: 'Components/PageEdges',
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;
type Story = StoryObj;

// Compact below md, as the app does it: the sidebar goes to the drawer and the gutters narrow.
function Shell({ children }: { children: ReactNode }) {
  return (
    <AppShell
      compact={window.innerWidth < 768}
      navLabel="Navigation"
      sidebar={
        <Sidebar label="Workspace" header={<Text role="body-strong">Acme</Text>}>
          <NavSection label="Pages" hideLabel>
            <NavItem label="Today" icon={Home} current onSelect={() => {}} />
          </NavSection>
        </Sidebar>
      }
    >
      {children}
    </AppShell>
  );
}

function Probe({ edge }: { edge: 'body' | 'footer' }) {
  return (
    <div data-edge={edge} className="ax-bg-accent-soft ax-p-lg">
      <Text>{edge === 'body' ? 'As wide as the page' : 'As wide as the footer'}</Text>
    </div>
  );
}

export const List: Story = {
  render: () => (
    <Shell>
      <ListPage title="Connectors">
        <Probe edge="body" />
      </ListPage>
    </Shell>
  ),
};

export const Detail: Story = {
  render: () => (
    <Shell>
      <DetailPage title="Edit agent" back={{ label: 'Agents', onBack: () => {} }}>
        <Probe edge="body" />
      </DetailPage>
    </Shell>
  ),
};

export const SettingsStory: Story = {
  name: 'Settings',
  render: () => (
    <Shell>
      <SettingsPage title="Branding">
        <Probe edge="body" />
      </SettingsPage>
    </Shell>
  ),
};

export const SettingsWithNav: Story = {
  render: () => (
    <Shell>
      <SettingsPage
        title="Quill settings"
        nav={
          <NavSection label="Settings" hideLabel>
            <NavItem label="Instructions" icon={Settings} current onSelect={() => {}} />
          </NavSection>
        }
      >
        <Probe edge="body" />
      </SettingsPage>
    </Shell>
  ),
};

export const Workspace: Story = {
  render: () => (
    <Shell>
      <WorkspacePage title="Today" footer={<Probe edge="footer" />}>
        <Probe edge="body" />
      </WorkspacePage>
    </Shell>
  ),
};

export const Chat: Story = {
  render: () => (
    <Shell>
      <WorkspacePage title="Quill" body="fill" density="compact">
        <Thread label="Conversation with Quill" conversationKey="c1" contentKey="1" footer={<Probe edge="footer" />}>
          <Probe edge="body" />
          <Text wrap="words">{'unbroken'.repeat(25)}</Text>
        </Thread>
      </WorkspacePage>
    </Shell>
  ),
};
