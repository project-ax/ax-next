/**
 * S6b-3a — Settings has URLs: `/workspace/settings/<tab>`.
 *
 * Settings used to be a state-only swap in `App.tsx`: no address, so a reload landed back on the workspace, nothing in
 * it could be linked, and browser Back left the app instead of leaving Settings. Now the address is the source of
 * truth: opening Settings pushes its path (remembering where it was opened from), a tab click pushes the tab's path,
 * and closing pushes the path it was opened from.
 *
 * The real `App`, `AdminShell` and `WorkspaceShell` mount here with the same data mocks as
 * `settings-return-focus.test.tsx`; only each tab's body is stubbed (its own page frame kept, so its `h1` is real).
 * The address is jsdom's real one: `history.pushState`, `replaceState` and `back()` all work, and `back()` dispatches
 * `popstate` asynchronously, so every Back is awaited.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../App';
import { getSession, type AuthSession } from '../lib/auth';
import { fetchBootstrapStatus } from '../lib/bootstrap-status';
import { workspaceApi } from '../lib/workspace-api';
import { rail as railFixture } from '../components/workspace/__tests__/rail-fixture';

vi.mock('../lib/bootstrap-status', () => ({
  fetchBootstrapStatus: vi.fn(async () => 'completed'),
}));

vi.mock('../lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/auth')>();
  return { ...actual, getSession: vi.fn(async () => null) };
});

vi.mock('../lib/skills-api', async (original) => ({ ...(await original<object>()), readSkillOffers: async () => [] }));
vi.mock('../lib/workspace-api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    workspaceApi: {
      board: vi.fn(async () => ({ agents: [] })),
      agent: vi.fn(),
      route: vi.fn(),
      decisions: vi.fn(async () => ({ decisions: [] })),
      conversationDecisions: vi.fn(async () => ({ decisions: [] })),
      approveDecision: vi.fn(),
      dismissDecision: vi.fn(),
      undoDecision: vi.fn(),
      grants: vi.fn(async () => ({ grants: [] })),
      tasks: vi.fn(async () => ({ tasks: [], unavailableAgents: [] })),
      rail: vi.fn(async () => railFixture()),
      revokeGrant: vi.fn(),
      selfChanges: vi.fn(async () => ({ changes: [] })),
    },
  };
});

// Each tab this file visits: its real page frame (title, focus target), a stub inside.
vi.mock('../components/settings/CompanySkillsTab', async () => {
  const { ListPage } = await import('@project-ax/ui');
  const { useAdminPage } = await import('../components/admin/admin-page');
  return { CompanySkillsTab: () => <ListPage {...useAdminPage('skills')}><div>The company’s</div></ListPage> };
});
vi.mock('../components/settings/SitesTab', async () => {
  const { ListPage } = await import('@project-ax/ui');
  const { useAdminPage } = await import('../components/admin/admin-page');
  return { SitesTab: () => <ListPage {...useAdminPage('sites')}><div /></ListPage> };
});
vi.mock('../components/routines/RoutinesTab', async () => {
  const { ListPage } = await import('@project-ax/ui');
  const { useAdminPage } = await import('../components/admin/admin-page');
  return { RoutinesTab: () => <ListPage {...useAdminPage('routines')}><div /></ListPage> };
});
vi.mock('../components/admin/StorageTab', async () => {
  const { ListPage } = await import('@project-ax/ui');
  const { useAdminPage } = await import('../components/admin/admin-page');
  return { StorageTab: () => <ListPage {...useAdminPage('storage')}><div /></ListPage> };
});
vi.mock('../components/admin/BrandingTab', async () => {
  const { ListPage } = await import('@project-ax/ui');
  const { useAdminPage } = await import('../components/admin/admin-page');
  return { BrandingTab: () => <ListPage {...useAdminPage('branding')}><div /></ListPage> };
});
vi.mock('../components/admin/SlackTab', async () => {
  const { ListPage } = await import('@project-ax/ui');
  const { useAdminPage } = await import('../components/admin/admin-page');
  return { SlackTab: () => <ListPage {...useAdminPage('slack')}><div /></ListPage> };
});

const ALICE: AuthSession = {
  user: { id: 'u2', email: 'alice@local', name: 'Alice', role: 'user' },
};
const ALICE_ADMIN: AuthSession = { user: { ...ALICE.user, role: 'admin' } };

function installShellFetch(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/chat/agents')) {
      return {
        ok: true,
        status: 200,
        json: async () => [{ agentId: 'a1', displayName: 'Scout', visibility: 'personal' }],
      };
    }
    const body = url.endsWith('/api/skills') ? { skills: [], canTeach: false } : {};
    return { ok: true, status: 200, json: async () => body };
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  window.history.replaceState(null, '', '/workspace');
  vi.mocked(getSession).mockReset();
  vi.mocked(getSession).mockResolvedValue(ALICE);
  vi.mocked(fetchBootstrapStatus).mockReset();
  vi.mocked(fetchBootstrapStatus).mockResolvedValue('completed');
  installShellFetch();
  vi.mocked(workspaceApi.board).mockResolvedValue({ agents: [] });
});

/** The workspace's user-menu trigger, re-queried from the current tree every time. */
function userMenuTrigger(): HTMLElement {
  return screen.getByRole('button', { name: /Alice/ });
}

/** Open Settings the way a person does: user menu → Settings. */
async function openSettingsFromWorkspace(): Promise<void> {
  const trigger = await waitFor(userMenuTrigger);
  // Radix menus open on pointerdown, not click.
  fireEvent.pointerDown(trigger, new PointerEvent('pointerdown', { bubbles: true }));
  fireEvent.click(trigger);
  fireEvent.click(await waitFor(() => screen.getByRole('menuitem', { name: /Settings/i })));
  await screen.findByRole('heading', { level: 1, name: 'Sites' });
}

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });

async function expectFocusOnOpener(): Promise<void> {
  await waitFor(() => expect(document.activeElement).toBe(userMenuTrigger()));
  expect((document.activeElement as HTMLElement).isConnected).toBe(true);
}

describe('Settings URLs (S6b-3a)', () => {
  it('opening Settings from the user menu goes to its first tab and focuses the title', async () => {
    render(<App />);
    await openSettingsFromWorkspace();
    expect(window.location.pathname).toBe('/workspace/settings/sites');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Sites' })));
  });

  it('a tab click pushes its path; browser Back returns to the previous tab', async () => {
    render(<App />);
    await openSettingsFromWorkspace();
    const before = window.history.length;

    const storage = screen.getByRole('button', { name: /^Storage$/ });
    storage.focus();
    fireEvent.click(storage);
    await heading('Storage');
    expect(window.location.pathname).toBe('/workspace/settings/storage');
    expect(window.history.length).toBe(before + 1);
    // A tab click doesn't move focus: it stays on the nav item the person chose.
    expect(document.activeElement).toBe(storage);

    window.history.back();
    await heading('Sites');
    expect(window.location.pathname).toBe('/workspace/settings/sites');
  });

  it('a reload on /workspace/settings/branding opens Branding', async () => {
    vi.mocked(getSession).mockResolvedValue(ALICE_ADMIN);
    window.history.replaceState(null, '', '/workspace/settings/branding');
    render(<App />);
    await heading('Branding');
    expect(window.location.pathname).toBe('/workspace/settings/branding');
    expect(screen.queryByRole('button', { name: /Alice/ })).toBeNull();
  });

  it('the sidebar back returns to the workspace path Settings was opened from, and focus goes to the opener', async () => {
    window.history.replaceState(null, '', '/workspace/tasks');
    render(<App />);
    await openSettingsFromWorkspace();

    fireEvent.click(screen.getByRole('button', { name: /^Back to workspace$/i }));

    await waitFor(() => expect(window.location.pathname).toBe('/workspace/tasks'));
    await expectFocusOnOpener();
  });

  it('after two tab clicks, the sidebar back still returns to the path Settings was opened from', async () => {
    window.history.replaceState(null, '', '/workspace/tasks');
    render(<App />);
    await openSettingsFromWorkspace();

    fireEvent.click(screen.getByRole('button', { name: /^Routines$/ }));
    await heading('Routines');
    fireEvent.click(screen.getByRole('button', { name: /^Storage$/ }));
    await heading('Storage');
    fireEvent.click(screen.getByRole('button', { name: /^Back to workspace$/i }));

    await waitFor(() => expect(window.location.pathname).toBe('/workspace/tasks'));
    await expectFocusOnOpener();
  });

  it('with nowhere remembered (a reload on Settings), the sidebar back goes to /workspace', async () => {
    window.history.replaceState(null, '', '/workspace/settings/sites');
    render(<App />);
    await heading('Sites');

    fireEvent.click(screen.getByRole('button', { name: /^Back to workspace$/i }));

    await waitFor(() => expect(window.location.pathname).toBe('/workspace'));
    await waitFor(userMenuTrigger);
  });

  it('browser Back from Settings returns to the workspace', async () => {
    window.history.replaceState(null, '', '/workspace/tasks');
    render(<App />);
    await openSettingsFromWorkspace();

    window.history.back();

    await waitFor(() => expect(window.location.pathname).toBe('/workspace/tasks'));
    await expectFocusOnOpener();
    expect(screen.queryByRole('heading', { level: 1, name: 'Sites' })).toBeNull();
  });

  it('a non-admin on /workspace/settings/connectors lands on the first tab and the URL says so', async () => {
    window.history.replaceState(null, '', '/workspace/settings/connectors');
    render(<App />);
    await heading('Sites');
    await waitFor(() => expect(window.location.pathname).toBe('/workspace/settings/sites'));
    expect(screen.queryByRole('heading', { level: 1, name: 'Connectors' })).toBeNull();
  });

  it('a non-admin on a Workspace defaults path lands on Routines and the URL says so', async () => {
    window.history.replaceState(null, '', '/workspace/settings/routines/defaults/new');
    render(<App />);
    await heading('Routines');
    await waitFor(() => expect(window.location.pathname).toBe('/workspace/settings/routines'));
  });

  it.each([ALICE, ALICE_ADMIN])('/workspace/settings opens the first tab, and the address says so (%#)', async (session) => {
    vi.mocked(getSession).mockResolvedValue(session);
    window.history.replaceState(null, '', '/workspace/settings');
    render(<App />);
    await heading('Sites');
    await waitFor(() => expect(window.location.pathname).toBe('/workspace/settings/sites'));
  });

  it('an admin back from Slack lands on /workspace/settings/slack', async () => {
    vi.mocked(getSession).mockResolvedValue(ALICE_ADMIN);
    window.history.replaceState(null, '', '/?slack=connected');
    render(<App />);
    await heading('Slack');
    expect(window.location.pathname).toBe('/workspace/settings/slack');
    expect(window.location.search).toBe('');
  });
});

/** Skills used to be installed in Settings, per person and per agent. They have one page now, in the workspace. */
describe('where the old skill addresses lead', () => {
  const OLD = [
    '/workspace/settings/skills/new',
    '/workspace/settings/skills/weekly-report/edit',
    '/workspace/settings/skills/agents/a1/new',
    '/workspace/settings/agents/a1/authored/weekly-report/promote',
    '/workspace/agents/a1/settings/skills',
  ];
  const ADMINS = ['/workspace/settings/skills', '/workspace/settings/skills/workspace/new', '/workspace/settings/skills/workspace/weekly-report/edit'];

  /** The Skills page itself: under the workspace's own sidebar, not Settings'. */
  async function onSkillsPage(): Promise<void> {
    await heading('Skills');
    await waitFor(() => expect(window.location.pathname).toBe('/workspace/skills'));
    expect(userMenuTrigger()).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Back to workspace$/i })).toBeNull();
  }

  it.each([
    ...OLD.flatMap((path) => [[path, 'anyone', ALICE], [path, 'an admin', ALICE_ADMIN]] as const),
    ...ADMINS.map((path) => [path, 'anyone but an admin', ALICE] as const),
  ])('%s is the Skills page for %s, and Back doesn’t return to it', async (path, _who, session) => {
    vi.mocked(getSession).mockResolvedValue(session);
    window.history.pushState(null, '', '/workspace/tasks');
    window.history.pushState(null, '', path);
    const steps = window.history.length;
    render(<App />);
    await onSkillsPage();
    expect(window.history.length).toBe(steps);

    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/workspace/tasks'));
    await heading('Tasks');
  });

  // A tab that was open before the release still has these in its history.
  it.each(['/workspace/settings/skills/new', '/workspace/agents/a1/settings/skills'])(
    'Back to %s lands on the Skills page, address and all',
    async (path) => {
      window.history.pushState(null, '', path);
      window.history.pushState(null, '', '/workspace/tasks');
      render(<App />);
      await heading('Tasks');
      window.history.back();
      await onSkillsPage();
    },
  );

  it('Admin › Skills keeps its address, for an admin', async () => {
    vi.mocked(getSession).mockResolvedValue(ALICE_ADMIN);
    window.history.replaceState(null, '', '/workspace/settings/skills');
    render(<App />);
    expect(await screen.findByText('The company’s')).toBeVisible();
    expect(window.location.pathname).toBe('/workspace/settings/skills');
    expect(screen.getByRole('button', { name: /^Skills$/ })).toHaveAttribute('aria-current', 'page');
  });

  it('nobody else sees Skills in the Settings nav', async () => {
    render(<App />);
    await openSettingsFromWorkspace();
    expect(screen.queryByRole('button', { name: /^Skills$/ })).toBeNull();
  });
});
