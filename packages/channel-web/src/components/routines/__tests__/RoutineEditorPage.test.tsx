/**
 * The Settings routine editor on a page (S6b-3a): New routine at `…/routines/agents/<agentId>/new`, Edit at
 * `…/<routineId>/edit`, inside Settings. It was the list's editor `Dialog`.
 *
 * The real `App` mounts (so the URL, history, the leave guard's question and Settings' shell are the real ones) with
 * only the data calls mocked and the Routines tab's two other panels stubbed. Pages are checked for what they do, not
 * how they look.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '@/App';
import { getSession, type AuthSession } from '@/lib/auth';
import { currentPath, pushPath, readReturnTo } from '@/lib/app-history';
import { knownAppPath } from '@/lib/settings-route';
import { routineApi, RoutineApiError } from '@/lib/routines';
import { workspaceApi } from '@/lib/workspace-api';
import { rail as railFixture } from '@/components/workspace/__tests__/rail-fixture';
import { routineFixture } from './routine-fixture';

vi.mock('@/lib/bootstrap-status', () => ({ fetchBootstrapStatus: vi.fn(async () => 'completed') }));
vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return { ...actual, getSession: vi.fn(async () => null) };
});
vi.mock('@/lib/skills-api', async (original) => ({ ...(await original<object>()), readSkillOffers: async () => [] }));
vi.mock('@/lib/workspace-api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    workspaceApi: {
      board: vi.fn(async () => ({ agents: [] })),
      agent: vi.fn(),
      route: vi.fn(),
      decisions: vi.fn(async () => ({ decisions: [] })),
      conversationDecisions: vi.fn(async () => ({ decisions: [] })),
      grants: vi.fn(async () => ({ grants: [] })),
      tasks: vi.fn(async () => ({ tasks: [], unavailableAgents: [] })),
      rail: vi.fn(async () => railFixture()),
      selfChanges: vi.fn(async () => ({ changes: [] })),
      connectors: vi.fn(),
    },
  };
});
vi.mock('@/lib/routines', async (original) => ({
  ...(await original<typeof import('@/lib/routines')>()),
  routineApi: {
    list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), recentFires: vi.fn(),
    getReceiverAccess: vi.fn(), getReceiver: vi.fn(), getConsent: vi.fn(),
  },
}));
// The other two categories aren't under test.
vi.mock('../AgentSelfImprovementSection', () => ({
  AgentSelfImprovementSection: () => null,
  AgentDefaultControls: () => null,
}));
vi.mock('@/components/admin/DefaultRoutinesSection', () => ({ DefaultRoutinesSection: () => null }));
// Settings opens on Sites, whose lists have their own data layer and tests: only its body is stubbed.
vi.mock('@/components/settings/SitesTab', async () => {
  const { ListPage } = await import('@project-ax/ui');
  const { useAdminPage } = await import('@/components/admin/admin-page');
  return { SitesTab: () => <ListPage {...useAdminPage('sites')}><div /></ListPage> };
});

const LIST = '/workspace/settings/routines';
const NEW = `${LIST}/agents/a1/new`;
const EDIT = `${LIST}/agents/a1/opaque-r1/edit`;
const DISCARD_TITLE = 'Discard unsaved changes?';
const ALICE: AuthSession = { user: { id: 'u2', email: 'alice@local', name: 'Alice', role: 'user' } };
const row = { ...routineFixture, agentId: 'a1' };

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, '', '/workspace');
  vi.mocked(getSession).mockResolvedValue(ALICE);
  vi.mocked(workspaceApi.board).mockResolvedValue({ agents: [] });
  vi.mocked(workspaceApi.tasks).mockResolvedValue({ tasks: [], unavailableAgents: [] });
  vi.mocked(workspaceApi.rail).mockResolvedValue(railFixture());
  vi.mocked(workspaceApi.decisions).mockResolvedValue({ decisions: [] });
  vi.mocked(workspaceApi.grants).mockResolvedValue({ grants: [] });
  vi.mocked(routineApi.list).mockResolvedValue({ routines: [row], unreadable: [] });
  vi.mocked(routineApi.get).mockResolvedValue(row);
  vi.mocked(routineApi.recentFires).mockResolvedValue([]);
  vi.mocked(routineApi.getConsent).mockResolvedValue({ enabled: false, revision: 'c1' });
  vi.mocked(workspaceApi.connectors).mockResolvedValue({
    connectors: [], shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true,
  } as unknown as Awaited<ReturnType<typeof workspaceApi.connectors>>);
  vi.mocked(routineApi.create).mockResolvedValue({ ...row, routineId: 'opaque-new', name: 'Morning sweep' });
  vi.mocked(routineApi.update).mockResolvedValue({ ...row, name: 'Renamed', revision: 'opaque-v2' });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    const body = url.includes('/api/chat/agents')
      ? [{ agentId: 'a1', displayName: 'Scout', visibility: 'personal' }]
      : {};
    return { ok: true, status: 200, json: async () => body };
  }) as unknown as typeof fetch;
});

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const question = () => screen.queryByRole('dialog', { name: DISCARD_TITLE });

async function openList() {
  window.history.replaceState(null, '', LIST);
  render(<App />);
  await heading('Routines');
  await screen.findByText(row.name);
}

/** The list, then its pencil: the editor opened as a person gets there. */
async function editFromList() {
  await openList();
  fireEvent.click(await screen.findByRole('button', { name: `Edit ${row.name}` }));
  await heading('Edit routine');
  await screen.findByDisplayValue(row.name);
}

describe('the Settings routine editor on a page', () => {
  // With no agent in scope the list offers one New routine per agent; a delete parks focus on the first of them.
  it('after a delete, focus lands on the first agent’s New routine', async () => {
    vi.mocked(routineApi.remove).mockResolvedValue({ deleted: true, cleanupPending: false });
    await openList();
    fireEvent.click(screen.getByRole('button', { name: `Recent runs for ${row.name}` }));
    const trigger = await screen.findByRole('button', { name: 'Delete routine' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog');
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [], unreadable: [] });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText(row.name)).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', { name: 'New routine for Scout' })).toHaveFocus());
  });

  it('New routine for X opens …/agents/X/new focused on "New routine"', async () => {
    await openList();
    fireEvent.click(await screen.findByRole('button', { name: 'New routine for Scout' }));
    const title = await heading('New routine');
    expect(window.location.pathname).toBe(NEW);
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(screen.getByText('Set the trigger and the work this agent should do.')).toBeVisible();
    // The agent's name, from the agent store.
    expect(screen.getByLabelText('What should Scout do?')).toBeVisible();
  });

  it('Create saves once and Back is not the empty form', async () => {
    await openList();
    fireEvent.click(await screen.findByRole('button', { name: 'New routine for Scout' }));
    await heading('New routine');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Morning sweep' } });
    fireEvent.change(screen.getByLabelText('What should Scout do?'), { target: { value: 'Check the queue.' } });
    const create = screen.getByRole('button', { name: 'Create' });
    fireEvent.click(create);
    fireEvent.click(create);
    await heading('Routines');
    expect(routineApi.create).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe(LIST);
    expect(screen.queryByRole('heading', { level: 1, name: 'New routine' })).toBeNull();
    // Saved, so no question: nothing to discard.
    expect(question()).toBeNull();
    // Back is pressed for real: the empty New form is not where it goes.
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    window.history.back();
    await popped;
    expect(window.location.pathname).not.toBe(NEW);
  });

  it('a late save after leaving moves nothing', async () => {
    let finish!: (value: typeof row) => void;
    vi.mocked(routineApi.update).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    await editFromList();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(routineApi.update).toHaveBeenCalledTimes(1));
    // Mid-save, the person leaves for the workspace and chooses Discard.
    fireEvent.click(screen.getByRole('button', { name: 'Back to workspace' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: DISCARD_TITLE })).getByRole('button', { name: 'Discard' }));
    await heading('Today');
    const where = window.location.pathname;
    await act(async () => finish({ ...row, name: 'Renamed', revision: 'opaque-v2' }));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(window.location.pathname).toBe(where);
    expect(screen.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  });

  it('the pencil opens …/edit; Save returns to the list, which shows the change', async () => {
    await editFromList();
    expect(window.location.pathname).toBe(EDIT);
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [{ ...row, name: 'Renamed', revision: 'opaque-v2' }], unreadable: [] });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await heading('Routines');
    expect(routineApi.update).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe(LIST);
    expect(await screen.findByText('Renamed')).toBeVisible();
    expect(question()).toBeNull();
  });

  it('a Settings tab click with edits asks, and Cancel keeps the draft', async () => {
    await editFromList();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Half typed' } });
    fireEvent.click(screen.getByRole('button', { name: /^Sites$/ }));
    const ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(EDIT);
    expect(screen.getByLabelText('Name')).toHaveValue('Half typed');
  });

  it('Enabled is in the form and saves with Save', async () => {
    await editFromList();
    const enabled = screen.getByRole('switch', { name: 'Enabled' });
    expect(enabled).toBeChecked();
    // No save bar until something changes, and no Enabled beside Cancel/Save.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.click(enabled);
    expect(routineApi.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(routineApi.update).toHaveBeenCalledWith(
        expect.objectContaining({ routineId: 'opaque-r1', patch: { enabled: false } }),
      ),
    );
  });

  it('Optional settings is a disclosure', async () => {
    await editFromList();
    const toggle = screen.getByRole('button', { name: 'Optional settings' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('Silence token')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('Silence token')).toBeVisible();
  });

  it('a reload on an edit link reopens it', async () => {
    window.history.replaceState(null, '', EDIT);
    render(<App />);
    await heading('Edit routine');
    expect(await screen.findByDisplayValue(row.name)).toBeVisible();
    expect(routineApi.get).toHaveBeenCalledWith({ agentId: 'a1', routineId: 'opaque-r1' });
    // Nothing remembered, so back goes to the list.
    expect(screen.getByRole('link', { name: 'Back to Routines' })).toHaveAttribute('href', LIST);
  });

  it('the conflict Notice still offers "Reload and discard my changes"', async () => {
    vi.mocked(routineApi.update).mockRejectedValue(new RoutineApiError(409, 'revision-conflict'));
    await editFromList();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'My draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('This routine changed. Refresh it before saving.')).toBeVisible();
    expect(screen.getByLabelText('Name')).toHaveValue('My draft');
    vi.mocked(routineApi.get).mockResolvedValue({ ...row, name: 'Server copy', revision: 'opaque-v3' });
    fireEvent.click(screen.getByRole('button', { name: 'Reload and discard my changes' }));
    expect(await screen.findByDisplayValue('Server copy')).toBeVisible();
  });

  it('a routine that does not exist shows its own load error, not a blank page', async () => {
    vi.mocked(routineApi.get).mockRejectedValue(new Error('gone'));
    window.history.replaceState(null, '', `${LIST}/agents/a1/missing/edit`);
    render(<App />);
    await heading('Edit routine');
    expect(await screen.findByText('We couldn’t load this routine.')).toBeVisible();
  });
});

describe('from agent settings', () => {
  const AGENT_SETTINGS = '/workspace/agents/a1/settings/routines';
  const SCOUT = { id: 'a1', name: 'Scout', state: 'resting' as const, now: null, counter: null, startedAt: null, stoppedReason: null };

  /** The workspace knows Scout, so agent settings is a real page with a real title. */
  function withScout() {
    vi.mocked(workspaceApi.board).mockResolvedValue({ agents: [SCOUT] });
    vi.mocked(workspaceApi.agent).mockResolvedValue({
      agent: SCOUT,
      conversationId: 'c-now',
      thread: [],
      decisions: { status: 'ok' },
      past: [],
      latest: null,
      memory: { rules: { status: 'unavailable', doc: null } },
    } as unknown as Awaited<ReturnType<typeof workspaceApi.agent>>);
    vi.mocked(routineApi.list).mockResolvedValue({
      routines: [{ ...row, routineId: 'default:heartbeat', origin: 'default', name: 'Heartbeat' }],
      unreadable: [],
    });
  }

  // The real App: agent settings is a workspace page, the editor is a Settings path. Leaving the editor must land on
  // agent settings' title — not on the user menu, which is where closing a Settings TAB sends focus.
  it('from agent settings, the pencil’s editor goes back to agent settings, focus on its title', async () => {
    withScout();
    window.history.replaceState(null, '', AGENT_SETTINGS);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Heartbeat' }));
    await heading('Edit routine');
    expect(window.location.pathname).toBe(`${LIST}/agents/a1/default%3Aheartbeat/edit`);
    expect(readReturnTo(knownAppPath)).toBe(AGENT_SETTINGS);
    const back = screen.getByRole('link', { name: 'Back to Agent settings' });
    expect(back).toHaveAttribute('href', AGENT_SETTINGS);
    back.focus();
    fireEvent.click(back);
    await waitFor(() => expect(currentPath()).toBe(AGENT_SETTINGS));
    const title = await heading('Scout settings');
    await waitFor(() => expect(document.activeElement).toBe(title));
    // And it stays there: nothing arrives later to take it to the user menu.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Scout settings' }));
    expect(await screen.findByRole('button', { name: 'Edit Heartbeat' })).toBeVisible();
  });
});

describe('leaving a Settings editor for a workspace page', () => {
  it('"Back to Tasks" puts focus on Tasks’ title, not the user menu', async () => {
    window.history.replaceState(null, '', '/workspace/tasks');
    render(<App />);
    await heading('Tasks');
    act(() => pushPath(EDIT, { returnTo: '/workspace/tasks' }));
    await heading('Edit routine');
    await screen.findByDisplayValue(row.name);
    const back = screen.getByRole('link', { name: 'Back to Tasks' });
    back.focus();
    fireEvent.click(back);
    await waitFor(() => expect(currentPath()).toBe('/workspace/tasks'));
    const title = await heading('Tasks');
    await waitFor(() => expect(document.activeElement).toBe(title));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Tasks' }));
    expect(document.activeElement?.hasAttribute('data-settings-opener')).toBe(false);
  });
});

describe('closing Settings after an editor', () => {
  /** Settings opened from Tasks the way a person does it: the user menu's Settings item, then Routines. */
  async function openRoutinesFromTasks() {
    window.history.replaceState(null, '', '/workspace/tasks');
    render(<App />);
    await heading('Tasks');
    const trigger = screen.getByRole('button', { name: /Alice/ });
    fireEvent.pointerDown(trigger, new PointerEvent('pointerdown', { bubbles: true }));
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('menuitem', { name: /Settings/i }));
    await heading('Sites');
    fireEvent.click(screen.getByRole('button', { name: /^Routines$/ }));
    await heading('Routines');
    fireEvent.click(await screen.findByRole('button', { name: `Edit ${row.name}` }));
    await heading('Edit routine');
  }

  it('Back to the tab, then close: back on Tasks', async () => {
    await openRoutinesFromTasks();
    fireEvent.click(screen.getByRole('link', { name: 'Back to Routines' }));
    await heading('Routines');
    fireEvent.click(screen.getByRole('button', { name: /^Back to workspace$/i }));
    await heading('Tasks');
    expect(currentPath()).toBe('/workspace/tasks');
  });

  it('a tab reached from the editor, then close: back on Tasks', async () => {
    await openRoutinesFromTasks();
    fireEvent.click(screen.getByRole('button', { name: /^Sites$/ }));
    await heading('Sites');
    fireEvent.click(screen.getByRole('button', { name: /^Back to workspace$/i }));
    await heading('Tasks');
    expect(currentPath()).toBe('/workspace/tasks');
  });

  it('closed straight from the editor: back on Tasks', async () => {
    await openRoutinesFromTasks();
    fireEvent.click(screen.getByRole('button', { name: /^Back to workspace$/i }));
    await heading('Tasks');
    expect(currentPath()).toBe('/workspace/tasks');
  });
});

// Keeps `pushPath` honest as the way a page opens: an entry pushed by hand reads the same as the list's.
it('an editor link pushed by hand reads its opener', () => {
  window.history.replaceState(null, '', LIST);
  pushPath(NEW, { returnTo: LIST });
  expect(readReturnTo(knownAppPath)).toBe(LIST);
});
