import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useState } from 'react';
import { render as renderComponent, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { RoutedAdminShell as AdminShell } from './routed-admin-shell';
import { AdminShell as ControlledShell } from '../AdminShell';
import type { AdminTabId } from '../AdminSidebar';
import { LeaveGuardHost, leaveThen, useLeaveGuard } from '../../../lib/leave-guard';
import type { SettingsRoute } from '../../../lib/settings-route';
import { UserProvider } from '../../../lib/user-context';
import type { AuthUser } from '../../../lib/auth';

function render(...args: Parameters<typeof renderComponent>) {
  const result = renderComponent(...args);
  const administration = screen.queryByRole('button', { name: 'Administration' });
  if (administration?.getAttribute('aria-expanded') === 'false') fireEvent.click(administration);
  return result;
}

const MB = 1_048_576;
const MY_STORAGE = {
  usedBytes: 512 * MB,
  limitBytes: 1024 * MB,
  warnBytes: 819 * MB,
  workspaceBytes: 500 * MB,
  fileBytes: 12 * MB,
  status: 'ok',
};
const ADMIN_STORAGE = {
  limits: { limitMb: 1024, warnPercent: 80 },
  defaults: { limitMb: 1024, warnPercent: 80 },
  bounds: { limitMb: { min: 64, max: 10_485_760 }, warnPercent: { min: 1, max: 99 } },
  owners: [],
  ownerCount: 0,
  totalBytes: 0,
};

// ProvidersPanel and ModelConfigTab fetch on mount — stub to avoid leaking
// unhandled promise rejections.
const fetchMock = vi.fn();
function emptyResponse(url: string): Response {
  // ProvidersPanel (default tab) calls adminCredentials.list() which hits
  // /admin/credentials (no trailing path) and expects { credentials: [] }.
  // ModelConfigTab calls listProviders() → /admin/credentials/providers → { providers: [] }.
  if (/\/admin\/credentials(\?|$)/.test(url) || /\/settings\/credentials(\?|$)/.test(url)) {
    return new Response(JSON.stringify({ credentials: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  // SkillsTab (the default tab) → SkillsAppStore calls, on mount:
  //   listUserSkills()      → GET /settings/skills            → { skills: [] }
  //   listAuthoredSkills()  → GET /settings/skills/authored   → { skills: [] }
  //   listCatalogSkills()   → GET /api/chat/catalog-skills    → { skills: [] }
  //   listChatAgents()      → GET /api/chat/agents            → []
  //   getConnections(id)    → GET /api/chat/connections/:id   → { agentId, skills:[] }
  // (an admin also calls listCatalogRequests() → /admin/catalog/requests.)
  if (/\/settings\/skills\/authored(\?|$)/.test(url)) {
    return new Response(JSON.stringify({ skills: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (/\/settings\/skills(\?|$)/.test(url)) {
    return new Response(JSON.stringify({ skills: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (/\/api\/chat\/catalog-skills(\?|$)/.test(url)) {
    return new Response(JSON.stringify({ skills: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (/\/admin\/catalog\/requests(\?|$)/.test(url)) {
    return new Response(JSON.stringify({ requests: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (/\/api\/chat\/connections\//.test(url)) {
    return new Response(JSON.stringify({ agentId: 'a1', skills: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (/\/api\/chat\/agents(\?|$)/.test(url)) {
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  // UsageTab reads GET /admin/usage on mount (an empty day is a valid report).
  if (/\/admin\/usage(\?|$)/.test(url)) {
    return new Response(
      JSON.stringify({
        windowHours: 24,
        truncated: false,
        limits: { dailySpendUsd: 5, turnsPerHour: 60, assumedTurnCostUsd: 0.25, fleetDailySpendUsd: 100 },
        totals: { turns: 0, spendUsd: 0, users: 0 },
        users: [],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  // StorageTab (TASK-690) reads the person's own storage, and an admin's also
  // reads the limits and the biggest owners.
  if (/\/settings\/storage(\?|$)/.test(url)) {
    return new Response(JSON.stringify(MY_STORAGE), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (/\/admin\/storage(\?|$)/.test(url)) {
    return new Response(JSON.stringify(ADMIN_STORAGE), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  // The connector directory (TASK-1101): on and synced, nothing listed until someone types.
  if (url.startsWith('/admin/connectors/directory')) {
    return new Response(
      JSON.stringify({ enabled: true, entries: [], syncedAt: new Date().toISOString(), stale: false, verifiedOnly: false }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  if (url.startsWith('/admin/models/policy')) return new Response(JSON.stringify({ source: 'builtin', version: 0, allowed: ['anthropic/claude-sonnet-4-6'], default: 'anthropic/claude-sonnet-4-6' }), { status: 200 });
  if (url.startsWith('/admin/models/catalog')) return new Response(JSON.stringify({ providers: [] }), { status: 200 });
  return new Response(JSON.stringify({ providers: [], agents: [], teams: [], connectors: [] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}
beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  fetchMock.mockImplementation((input: RequestInfo | URL) =>
    Promise.resolve(emptyResponse(String(input))),
  );
});

const fakeUser: AuthUser = {
  id: 'u1',
  email: 'ana@example.co',
  name: 'Ana K.',
  role: 'admin',
};

function renderShell(onClose = vi.fn(), isAdmin = true) {
  return render(
    <UserProvider value={fakeUser}>
      <AdminShell isAdmin={isAdmin} onClose={onClose} />
    </UserProvider>,
  );
}

describe('AdminShell', () => {
  it('renders the user Settings tabs plus admin tabs, with Skills active by default', () => {
    renderShell();
    // The agent-centric Settings tabs (every user). No separate Credentials tab —
    // each connector owns its own key(s) (credentials-into-connectors).
    expect(screen.getByRole('button', { name: 'Skills' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sites' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Credentials' })).toBeNull();
    // Agents is a USER Settings tab now (owner-scoped — every user manages their
    // own agents), no longer in the Admin group.
    expect(screen.getByRole('button', { name: 'Agents' })).toBeTruthy();
    // Admin tabs (Admin section) — present for admins. The Admin group is now
    // keys / model / sign-in / teams / branding / usage; the duplicate Catalog /
    // Connector-catalog surfaces are gone.
    // Slice 2a: only admins define connectors, so Connectors is an Admin tab.
    expect(screen.getByRole('button', { name: 'Connectors' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'AI model keys' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Helper model' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Teams' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Branding' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Usage' })).toBeTruthy();
    // Skills is the default active tab for everyone.
    expect(
      screen.getByRole('button', { name: 'Skills' }).getAttribute('aria-current'),
    ).toBe('page');
  });

  it('hides admin tabs when isAdmin is false — but keeps the user Agents tab', () => {
    renderShell(vi.fn(), false);
    expect(screen.getByRole('button', { name: 'Skills' })).toBeTruthy();
    // Agents is owner-scoped → a user Settings tab, shown even to non-admins.
    expect(screen.getByRole('button', { name: 'Agents' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sites' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connectors' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'AI model keys' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Teams' })).toBeNull();
    // Usage is money and a pause switch: an admin's tab, never offered to a user.
    expect(screen.queryByRole('button', { name: 'Usage' })).toBeNull();
  });

  it('opens Usage and limits from the Usage nav item (admins only)', async () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Usage' }));
    expect(
      screen.getByRole('button', { name: 'Usage' }).getAttribute('aria-current'),
    ).toBe('page');
    // The nav says "Usage"; the page says what it is for.
    expect(
      screen.getByRole('heading', { level: 1, name: 'Usage and limits' }),
    ).toBeTruthy();
    // …and the tab really mounted and read its data, not just a title.
    expect(await screen.findByText('No usage in the last 24 hours')).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(([url]) => /\/admin\/usage$/.test(String(url))),
    ).toBe(true);
  });

  it('offers Storage to everyone, admin or not', () => {
    const { unmount } = renderShell(vi.fn(), true);
    expect(screen.getByRole('button', { name: 'Storage' })).toBeTruthy();
    unmount();
    renderShell(vi.fn(), false);
    expect(screen.getByRole('button', { name: 'Storage' })).toBeTruthy();
  });

  it('opens Storage for an ordinary person: their own bar, and no admin request', async () => {
    renderShell(vi.fn(), false);
    fireEvent.click(screen.getByRole('button', { name: 'Storage' }));
    expect(
      screen.getByRole('button', { name: 'Storage' }).getAttribute('aria-current'),
    ).toBe('page');
    expect(screen.getByRole('heading', { level: 1, name: 'Storage' })).toBeTruthy();
    // …and the tab really mounted and read their data, not just a title.
    expect(await screen.findByText('512 MB of 1 GB used')).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(([url]) => /\/settings\/storage$/.test(String(url))),
    ).toBe(true);
    expect(
      fetchMock.mock.calls.some(([url]) => /\/admin\/storage/.test(String(url))),
    ).toBe(false);
    expect(screen.queryByLabelText('Limit per person (MB)')).toBeNull();
  });

  it('opens Storage for an admin with workspace limits in a disclosure', async () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Storage' }));
    expect(await screen.findByText('512 MB of 1 GB used')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /^Storage limits/ }));
    expect(await screen.findByLabelText('Limit per person (MB)')).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(([url]) => /\/admin\/storage$/.test(String(url))),
    ).toBe(true);
  });

  it('clicking Default AI model makes it the active tab', () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Helper model' }));
    expect(
      screen.getByRole('button', { name: 'Helper model' }).getAttribute('aria-current'),
    ).toBe('page');
    expect(
      screen.getByRole('button', { name: 'Skills' }).getAttribute('aria-current'),
    ).toBeNull();
  });

  it('clicking the back link in the sidebar calls onClose', () => {
    const onClose = vi.fn();
    renderShell(onClose);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Workspace' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not render the folded Catalog / Skills-awaiting-review / Connector-catalog nav items, even for admins', () => {
    // settings-unified epic: these admin surfaces were folded out of the nav;
    // their curation moves inline into the user Skills/Connectors tabs. No nav
    // entry — and therefore no orphaned tab route — remains.
    renderShell();
    expect(screen.queryByRole('button', { name: 'Catalog' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Skills awaiting review' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Connector catalog' })).toBeNull();
  });
});

describe('AdminShell — initialTab (TASK-627)', () => {
  function active(name: string): boolean {
    return screen.getByRole('button', { name }).getAttribute('aria-current') === 'page';
  }

  it('opens on the tab it was asked for — the rail sends admins to AI model keys', () => {
    render(
      <UserProvider value={fakeUser}>
        <AdminShell isAdmin onClose={vi.fn()} initialTab="providers" />
      </UserProvider>,
    );
    expect(active('AI model keys')).toBe(true);
    expect(active('Skills')).toBe(false);
  });

  it('on an editor path the owning nav item is current and its tab\'s body is not drawn', async () => {
    render(
      <UserProvider value={fakeUser}>
        <ControlledShell isAdmin onClose={vi.fn()} route={{ kind: 'agent-edit', agentId: 'a1' }} onNavigate={vi.fn()} />
      </UserProvider>,
    );
    expect(active('Agents')).toBe(true);
    expect(active('Skills')).toBe(false);
    // The editor page is drawn instead (its title says so while the agent loads, or if it can't), and the list isn't.
    expect(await screen.findByRole('heading', { level: 1, name: /^Edit / })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New agent' })).toBeNull();
  });

  it('the directory address draws the directory under Connectors', async () => {
    render(
      <UserProvider value={fakeUser}>
        <ControlledShell isAdmin onClose={vi.fn()} route={{ kind: 'connector-directory' }} onNavigate={vi.fn()} />
      </UserProvider>,
    );
    expect(active('Connectors')).toBe(true);
    expect(screen.getByRole('heading', { level: 1, name: 'Connectors' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 2, name: 'Find a connector' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Search the directory')).toBeInTheDocument();
    // The directory is in place of the list: the list's own actions aren't drawn.
    expect(screen.queryByRole('button', { name: 'New connector' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Find in directory' })).toBeNull();
  });

  it.each([
    ['connector-new remote', { kind: 'connector-new', form: 'remote' }, 'Add connector'],
    ['connector-new general', { kind: 'connector-new', form: 'general' }, 'New connector'],
    ['connector-edit', { kind: 'connector-edit', connectorId: 'c1' }, 'Edit connector'],
    ['connector-request', { kind: 'connector-request', connectorId: 'c1' }, 'New connector'],
    ['connector-listing', { kind: 'connector-listing' }, 'New connector'],
  ] as const)('on a connector editor path Connectors is current and its editor page is drawn, not the list (%s)', (_name, route, title) => {
    render(
      <UserProvider value={fakeUser}>
        <ControlledShell isAdmin onClose={vi.fn()} route={route} onNavigate={vi.fn()} />
      </UserProvider>,
    );
    const current = (name: string) =>
      screen.getByRole('button', { name }).getAttribute('aria-current') === 'page';
    expect(current('Connectors')).toBe(true);
    expect(current('Skills')).toBe(false);
    expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Connectors' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New connector' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Find a connector' })).toBeNull();
    // The list itself is not read.
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/admin/connectors')).toBe(false);
  });

  it('never draws a connector path for someone who is not an admin', () => {
    render(
      <UserProvider value={{ ...fakeUser, role: 'user' }}>
        <ControlledShell isAdmin={false} onClose={vi.fn()} route={{ kind: 'connector-directory' }} onNavigate={vi.fn()} />
      </UserProvider>,
    );
    expect(active('Skills')).toBe(true);
    expect(screen.queryByRole('heading', { name: 'Find a connector' })).toBeNull();
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).startsWith('/admin/connectors')),
    ).toBe(false);
  });

  it('opens on Usage and limits when asked, for an admin', async () => {
    render(
      <UserProvider value={fakeUser}>
        <AdminShell isAdmin onClose={vi.fn()} initialTab="usage" />
      </UserProvider>,
    );
    expect(active('Usage')).toBe(true);
    expect(await screen.findByText('No usage in the last 24 hours')).toBeTruthy();
  });

  it('never opens Usage for someone who is not an admin, and never asks the server for it', () => {
    render(
      <UserProvider value={{ ...fakeUser, role: 'user' }}>
        <AdminShell isAdmin={false} onClose={vi.fn()} initialTab="usage" />
      </UserProvider>,
    );
    expect(active('Skills')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Usage' })).toBeNull();
    expect(
      fetchMock.mock.calls.some(([url]) => /\/admin\/usage/.test(String(url))),
    ).toBe(false);
  });

  it('opens on Storage when asked, for someone who is not an admin, without touching /admin/storage', async () => {
    render(
      <UserProvider value={{ ...fakeUser, role: 'user' }}>
        <AdminShell isAdmin={false} onClose={vi.fn()} initialTab="storage" />
      </UserProvider>,
    );
    // Storage is a Settings tab, not an admin-only one: it is honoured.
    expect(active('Storage')).toBe(true);
    expect(await screen.findByText('512 MB of 1 GB used')).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(([url]) => /\/admin\/storage/.test(String(url))),
    ).toBe(false);
  });

  it('ignores an admin-only tab for someone who is not an admin', () => {
    render(
      <UserProvider value={{ ...fakeUser, role: 'user' }}>
        <AdminShell isAdmin={false} onClose={vi.fn()} initialTab="providers" />
      </UserProvider>,
    );
    expect(active('Skills')).toBe(true);
    expect(screen.queryByRole('button', { name: 'AI model keys' })).toBeNull();
  });

  it('never opens Connectors for someone who is not an admin, and never asks /admin/connectors', () => {
    render(
      <UserProvider value={{ ...fakeUser, role: 'user' }}>
        <AdminShell isAdmin={false} onClose={vi.fn()} initialTab="connectors" />
      </UserProvider>,
    );
    expect(active('Skills')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Connectors' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Skills' })).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(([url]) => /\/admin\/connectors/.test(String(url))),
    ).toBe(false);
  });

  it('opens Admin › Connectors when an admin asks for it', () => {
    render(
      <UserProvider value={fakeUser}>
        <AdminShell isAdmin onClose={vi.fn()} initialTab="connectors" />
      </UserProvider>,
    );
    expect(active('Connectors')).toBe(true);
    expect(screen.getByRole('heading', { level: 1, name: 'Connectors' })).toBeTruthy();
  });

  // The pre-2a id. Nothing in the app passes it any more, but a stale caller
  // (or a stored tab) must land somewhere real, not on a tab with no title.
  it.each([
    ['an admin', true],
    ['someone who is not an admin', false],
  ])('falls back to Skills for the retired connectors-user id, for %s', (_who, isAdmin) => {
    render(
      <UserProvider value={isAdmin ? fakeUser : { ...fakeUser, role: 'user' }}>
        <AdminShell
          isAdmin={isAdmin}
          onClose={vi.fn()}
          initialTab={'connectors-user' as unknown as AdminTabId}
        />
      </UserProvider>,
    );
    expect(active('Skills')).toBe(true);
    expect(screen.getByRole('heading', { level: 1, name: 'Skills' })).toBeTruthy();
  });

  it('opens Sites for someone who is not an admin', () => {
    render(
      <UserProvider value={{ ...fakeUser, role: 'user' }}>
        <AdminShell isAdmin={false} onClose={vi.fn()} initialTab="sites" />
      </UserProvider>,
    );
    expect(active('Sites')).toBe(true);
    expect(screen.getByRole('heading', { level: 1, name: 'Sites' })).toBeTruthy();
  });
});

it('moves Settings navigation into a closable sheet on narrow screens', async () => {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: query === 'not all and (min-width: 768px)', media: query,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
  try {
    renderShell();
    expect(screen.queryByRole('complementary')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open settings navigation' }));
    const sheet = await screen.findByRole('dialog', { name: 'Settings navigation' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Administration' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Models' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('heading', { level: 1, name: 'Available models' })).toBeInTheDocument();
  } finally { vi.unstubAllGlobals(); }
});

/*
  A TAB PICKED IN THE DRAWER WITH UNSAVED EDITS (S6-walk). The pick closes the drawer and asks "Discard unsaved
  changes?". The tab that asked has gone with the drawer, so Cancel can't hand focus back to it: it lands on the
  drawer's trigger, as the workspace drawer's does.
*/
it('on a phone, Cancel on the leave question after a drawer pick puts focus on "Open settings navigation", never <body>', async () => {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: query === 'not all and (min-width: 768px)', media: query,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
  function Unsaved() {
    useLeaveGuard(true);
    return null;
  }
  function Guarded() {
    const [route, setRoute] = useState<SettingsRoute>({ kind: 'settings', tab: 'teams' });
    return (
      <UserProvider value={fakeUser}>
        <ControlledShell isAdmin onClose={vi.fn()} route={route} onNavigate={(next) => leaveThen(() => setRoute(next))} />
        <Unsaved />
        <LeaveGuardHost />
      </UserProvider>
    );
  }
  try {
    render(<Guarded />);
    fireEvent.click(screen.getByRole('button', { name: 'Open settings navigation' }));
    const sheet = await screen.findByRole('dialog', { name: 'Settings navigation' });
    const skills = within(sheet).getByRole('button', { name: 'Skills' });
    skills.focus();
    fireEvent.click(skills);
    const question = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Settings navigation' })).toBeNull());
    fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard unsaved changes?' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open settings navigation' })));
  } finally { vi.unstubAllGlobals(); }
});

/*
  SETTINGS ON A PHONE (S5b Review Focus 4). The exit names where
  it goes (Workspace) and closes Settings. On desktop the sidebar's own back is the
  exit (it carries the same name), so the page itself shows none.
*/
describe('AdminShell — the way back out', () => {
  function stubCompact(compact: boolean) {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: compact && query === 'not all and (min-width: 768px)', media: query,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
  }
  function renderOn(initialTab: AdminTabId, onClose = vi.fn()) {
    render(
      <UserProvider value={fakeUser}>
        <AdminShell isAdmin onClose={onClose} initialTab={initialTab} />
      </UserProvider>,
    );
    return onClose;
  }

  it('on a phone, the page offers Back to Workspace and it closes Settings', () => {
    stubCompact(true);
    try {
      const onClose = renderOn('teams');
      // The sidebar sits in a closed drawer, so the page carries its opener too.
      expect(within(screen.getByRole('main')).getByRole('button', { name: 'Open settings navigation' })).toBeInTheDocument();
      const back = within(screen.getByRole('main')).getByRole('button', { name: 'Back to Workspace' });
      // Capitalised, as every other back link is ("Settings", "Tasks").
      expect(back).toHaveTextContent(/^Workspace$/);
      fireEvent.click(back);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllGlobals(); }
  });

  it('on desktop, the sidebar has the back link, in the same words, and the page shows none', () => {
    stubCompact(false);
    try {
      renderOn('teams');
      expect(within(screen.getByRole('main')).queryByRole('button', { name: /^Back to/ })).toBeNull();
      expect(screen.getByRole('button', { name: 'Back to Workspace' })).toHaveTextContent(/^Workspace$/);
    } finally { vi.unstubAllGlobals(); }
  });
});

/*
  WHICH PAGES SAY THEY ARE WORKSPACE-WIDE (S5b Review Focus 5). The
  Administration group's pages carry the marker; a personal Settings page
  never does.
*/
describe('AdminShell — the workspace scope marker', () => {
  const MARKER = 'Workspace setting — applies to everyone';

  it('marks Teams as a workspace setting', () => {
    render(
      <UserProvider value={fakeUser}>
        <AdminShell isAdmin onClose={vi.fn()} initialTab="teams" />
      </UserProvider>,
    );
    expect(screen.getByText(MARKER)).toBeInTheDocument();
  });

  it('does not mark Skills', () => {
    renderShell();
    // The Skills page is the one on screen, so the missing marker means something.
    expect(screen.getByRole('heading', { level: 1, name: 'Skills' })).toBeInTheDocument();
    expect(screen.queryByText(MARKER)).toBeNull();
  });
});
