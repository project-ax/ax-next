import { describe, it, expect, vi } from 'vitest';
import { render as renderComponent, fireEvent, screen, within } from '@testing-library/react';
import { AdminSidebar, FIRST_SETTINGS_TAB } from '../AdminSidebar';

function render(...args: Parameters<typeof renderComponent>) {
  const result = renderComponent(...args);
  const administration = screen.queryByRole('button', { name: 'Administration' });
  if (administration?.getAttribute('aria-expanded') === 'false') fireEvent.click(administration);
  return result;
}

const noop = () => {};

describe('AdminSidebar (role-aware Settings surface)', () => {
  /**
   * The back button used to say "chat" unconditionally. That was correct while
   * chat was the only shell that could open Settings, and became a wrong sign
   * the moment the workspace could — pointing people at the surface being
   * retired, from the surface replacing it.
   *
   * Naming the destination rather than saying a bare "Back" is the existing
   * design and worth keeping. It just has to be the caller's destination.
   */
  it('names the destination its caller came from', () => {
    const { unmount } = render(
      <AdminSidebar activeTab="sites" isAdmin={false} onTabChange={noop} onBack={noop} backLabel="workspace" />,
    );
    expect(screen.getByRole('button', { name: /workspace/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^chat$/i })).toBeNull();
    unmount();

    render(
      <AdminSidebar activeTab="sites" isAdmin={false} onTabChange={noop} onBack={noop} backLabel="chat" />,
    );
    expect(screen.getByRole('button', { name: /chat/i })).toBeInTheDocument();
  });

  it('renders the shared Sidebar', () => {
    render(
      <AdminSidebar activeTab="sites" isAdmin={false} onTabChange={noop} onBack={noop} backLabel="workspace" />,
    );
    const aside = screen.getByRole('complementary', { name: 'Sidebar' });
    const nav = within(aside).getByRole('navigation', { name: 'Settings' });
    const back = within(aside).getByRole('button', { name: 'Back to workspace' });
    expect(nav.contains(back)).toBe(false);
    expect(within(nav).getByRole('button', { name: 'Sites' })).toBeInTheDocument();
  });

  // The back button is the first stop in Tab order: before the Settings nav and
  // before every item in it.
  it('puts the back button before the Settings nav in DOM and Tab order', () => {
    render(
      <AdminSidebar activeTab="sites" isAdmin={false} onTabChange={noop} onBack={noop} backLabel="workspace" />,
    );
    const back = screen.getByRole('button', { name: 'Back to workspace' });
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    expect(back.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const item of within(nav).getAllByRole('button')) {
      expect(back.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('shows the user tabs (Sites, Agents) — no Connectors, no Skills, no separate Credentials tab', () => {
    render(
      <AdminSidebar activeTab="sites" isAdmin={false} onTabChange={noop} onBack={noop} backLabel="chat" />,
    );
    // A person's skills are a page of the workspace's own; Settings has only the company's, for admins.
    expect(screen.queryByText('Skills')).not.toBeInTheDocument();
    // Slice 2a: only admins define connectors, so Connectors moved to Admin and
    // the two site lists it used to carry got their own Settings page.
    expect(screen.getByText('Sites')).toBeInTheDocument();
    expect(screen.queryByText('Connectors')).not.toBeInTheDocument();
    // Agents is a user-facing Settings tab now — every user lists + manages their
    // OWN agents (owner-scoped). Visible even to a non-admin.
    expect(screen.getByText('Agents')).toBeInTheDocument();
    // The Credentials tab was folded into Connectors — each connector owns its
    // own key(s), so there's no standalone Credentials nav entry.
    expect(screen.queryByText('Credentials')).not.toBeInTheDocument();
  });

  it('hides admin tabs from non-admins (but NOT Agents — it is a user tab now)', () => {
    render(
      <AdminSidebar activeTab="sites" isAdmin={false} onTabChange={noop} onBack={noop} backLabel="chat" />,
    );
    expect(screen.queryByText('AI model keys')).not.toBeInTheDocument();
    expect(screen.queryByText('Teams')).not.toBeInTheDocument();
    expect(screen.queryByText('Usage')).not.toBeInTheDocument();
    // The "Admin" section label is also absent for non-admins.
    expect(screen.queryByText('Admin')).not.toBeInTheDocument();
    // Agents is owner-scoped and lives in the user Settings group → still shown.
    expect(screen.getByText('Agents')).toBeInTheDocument();
  });

  it('routes the Agents user tab to the agents tab id', () => {
    const onTabChange = vi.fn();
    render(
      <AdminSidebar activeTab="sites" isAdmin={false} onTabChange={onTabChange} onBack={noop} backLabel="chat" />,
    );
    screen.getByText('Agents').click();
    expect(onTabChange).toHaveBeenCalledWith('agents');
  });

  it('shows admin tabs to admins alongside the user tabs', () => {
    render(
      <AdminSidebar activeTab="providers" isAdmin onTabChange={noop} onBack={noop} backLabel="chat" />,
    );
    expect(screen.getByText('Skills')).toBeInTheDocument();
    expect(screen.getByText('AI model keys')).toBeInTheDocument();
    expect(screen.getByText('Teams')).toBeInTheDocument();
    expect(screen.getByText('Usage')).toBeInTheDocument();
  });

  it('routes the admin Usage tab to the usage tab id', () => {
    const onTabChange = vi.fn();
    render(
      <AdminSidebar activeTab="branding" isAdmin onTabChange={onTabChange} onBack={noop} backLabel="chat" />,
    );
    screen.getByText('Usage').click();
    expect(onTabChange).toHaveBeenCalledWith('usage');
  });

  it('lists Usage in the Admin group, right after Branding', () => {
    render(
      <AdminSidebar activeTab="usage" isAdmin onTabChange={noop} onBack={noop} backLabel="chat" />,
    );
    const items = screen
      .getAllByRole('button')
      .map((b) => b.textContent?.trim() ?? '')
      .filter((t) => t.length > 0);
    expect(items.indexOf('Usage')).toBe(items.indexOf('Branding') + 1);
    expect(screen.getByRole('button', { name: 'Usage' }).getAttribute('aria-current')).toBe('page');
  });

  // TASK-1093 — Admin › Slack sits between Teams and Branding, so Usage stays
  // right after Branding (pinned above).
  it('lists Slack in the Admin group between Teams and Branding, for admins only', () => {
    const { unmount } = render(
      <AdminSidebar activeTab="slack" isAdmin onTabChange={noop} onBack={noop} backLabel="chat" />,
    );
    const items = screen
      .getAllByRole('button')
      .map((b) => b.textContent?.trim() ?? '')
      .filter((t) => t.length > 0);
    expect(items.indexOf('Slack')).toBe(items.indexOf('Teams') + 1);
    expect(items.indexOf('Branding')).toBe(items.indexOf('Slack') + 1);
    expect(items.filter((t) => t === 'Slack')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Slack' }).getAttribute('aria-current')).toBe('page');
    unmount();

    render(<AdminSidebar activeTab="sites" isAdmin={false} onTabChange={noop} onBack={noop} backLabel="chat" />);
    expect(screen.queryByRole('button', { name: 'Slack' })).toBeNull();
  });

  it('routes the admin Slack tab to the slack tab id', () => {
    const onTabChange = vi.fn();
    render(
      <AdminSidebar activeTab="branding" isAdmin onTabChange={onTabChange} onBack={noop} backLabel="chat" />,
    );
    screen.getByText('Slack').click();
    expect(onTabChange).toHaveBeenCalledWith('slack');
  });

  // TASK-690 — everyone has a storage limit, so everyone gets the tab that
  // shows it. (An admin's extra controls live INSIDE the tab: the nav does not
  // grow a second entry.)
  it('shows Storage to everyone, not just admins', () => {
    render(
      <AdminSidebar activeTab="sites" isAdmin={false} onTabChange={noop} onBack={noop} backLabel="chat" />,
    );
    expect(screen.getByRole('button', { name: 'Storage' })).toBeInTheDocument();
  });

  it('lists Storage in the Settings group, right after Routines, and once for an admin', () => {
    render(
      <AdminSidebar activeTab="storage" isAdmin onTabChange={noop} onBack={noop} backLabel="chat" />,
    );
    const items = screen
      .getAllByRole('button')
      .map((b) => b.textContent?.trim() ?? '')
      .filter((t) => t.length > 0);
    expect(items.indexOf('Storage')).toBe(items.indexOf('Routines') + 1);
    // Still in the Settings group: the Admin section starts after it.
    expect(items.indexOf('Storage')).toBeLessThan(items.indexOf('AI model keys'));
    expect(items.filter((t) => t === 'Storage')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Storage' }).getAttribute('aria-current')).toBe('page');
  });

  it('routes the Storage tab to the storage tab id', () => {
    const onTabChange = vi.fn();
    render(
      <AdminSidebar activeTab="sites" isAdmin={false} onTabChange={onTabChange} onBack={noop} backLabel="chat" />,
    );
    screen.getByText('Storage').click();
    expect(onTabChange).toHaveBeenCalledWith('storage');
  });

  it('folds the catalog / admit-queue / connector-registry surfaces out of the nav', () => {
    // settings-unified epic: the duplicate admin Skills/Connectors surfaces
    // (Catalog, Skills awaiting review, Connector catalog) no longer have nav
    // entries. Even for admins, none of these labels render.
    render(
      <AdminSidebar activeTab="providers" isAdmin onTabChange={noop} onBack={noop} backLabel="chat" />,
    );
    expect(screen.queryByText('Catalog')).not.toBeInTheDocument();
    expect(screen.queryByText('Skills awaiting review')).not.toBeInTheDocument();
    expect(screen.queryByText('Connector catalog')).not.toBeInTheDocument();
  });

  it('fires onTabChange when a tab is clicked', () => {
    const onTabChange = vi.fn();
    render(
      <AdminSidebar activeTab="sites" isAdmin onTabChange={onTabChange} onBack={noop} backLabel="chat" />,
    );
    screen.getByText('Skills').click();
    expect(onTabChange).toHaveBeenCalledWith('skills');
  });

  it('Sites is the first tab, and uses the sites id', () => {
    const onTabChange = vi.fn();
    render(
      <AdminSidebar activeTab="sites" isAdmin={false} onTabChange={onTabChange} onBack={noop} backLabel="chat" />,
    );
    const items = screen.getAllByRole('button').map((item) => item.textContent);
    expect(items.slice(0, 2)).toEqual(['Chat', 'Sites']);
    expect(FIRST_SETTINGS_TAB).toBe('sites');
    screen.getByText('Sites').click();
    expect(onTabChange).toHaveBeenCalledWith('sites');
  });

  it('Connectors is the first Admin tab, then Skills, for admins only', () => {
    const onTabChange = vi.fn();
    render(
      <AdminSidebar activeTab="providers" isAdmin onTabChange={onTabChange} onBack={noop} backLabel="chat" />,
    );
    const items = screen.getAllByRole('button').map((item) => item.textContent);
    expect(items.indexOf('Skills')).toBe(items.indexOf('Connectors') + 1);
    expect(items.indexOf('AI model keys')).toBe(items.indexOf('Skills') + 1);
    expect(items.indexOf('Connectors')).toBeGreaterThan(items.indexOf('Storage'));
    screen.getByText('Connectors').click();
    expect(onTabChange).toHaveBeenCalledWith('connectors');
  });
  it('lists Models right after AI model keys, for admins only', () => {
    const { rerender } = render(<AdminSidebar activeTab="providers" isAdmin onTabChange={noop} onBack={noop} backLabel="chat" />);
    const items = screen.getAllByRole('button').map((item) => item.textContent);
    expect(items.indexOf('Models')).toBe(items.indexOf('AI model keys') + 1);
    expect(items).toContain('Models');
    rerender(<AdminSidebar activeTab="providers" isAdmin={false} onTabChange={noop} onBack={noop} backLabel="chat" />);
    expect(screen.queryByText('Models')).not.toBeInTheDocument();
  });

});

it('collapses Administration on personal screens and follows the active section', () => {
  const props = { isAdmin: true, onTabChange: noop, onBack: noop, backLabel: 'workspace' };
  const { rerender } = renderComponent(<AdminSidebar {...props} activeTab="sites" />);
  expect(screen.getByRole('button', { name: 'Administration' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('button', { name: 'Models' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Administration' }));
  expect(screen.getByRole('button', { name: 'Models' })).toBeVisible();
  rerender(<AdminSidebar {...props} activeTab="models" />);
  expect(screen.getByRole('button', { name: 'Administration' })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('button', { name: 'Models' })).toHaveAttribute('aria-current', 'page');
  rerender(<AdminSidebar {...props} activeTab="agents" />);
  expect(screen.getByRole('button', { name: 'Administration' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('button', { name: 'Agents' })).toHaveAttribute('aria-current', 'page');
});
