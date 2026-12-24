/**
 * The Workspace defaults editor on a page (S6b-3a): Create a default routine at `…/routines/defaults/new`, Edit at
 * `…/defaults/<id>/edit`, inside Settings. They were `DefaultRoutinesSection`'s create and edit dialogs.
 *
 * The real `App` mounts with only the data calls mocked and the Routines tab's other two panels stubbed. Pages are
 * checked for what they do, not how they look.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '@/App';
import { getSession, type AuthSession } from '@/lib/auth';
import { currentPath } from '@/lib/app-history';
import {
  deleteDefaultRoutine,
  getDefaultRoutine,
  listDefaultRoutines,
  updateDefaultRoutine,
  upsertDefaultRoutine,
  type DefaultRoutineDetail,
  type DefaultRoutineSummary,
} from '@/lib/default-routines';
import { routineApi } from '@/lib/routines';
import { workspaceApi } from '@/lib/workspace-api';
import { rail as railFixture } from '@/components/workspace/__tests__/rail-fixture';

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
    },
  };
});
vi.mock('@/lib/default-routines', () => ({
  listDefaultRoutines: vi.fn(),
  deleteDefaultRoutine: vi.fn(),
  getDefaultRoutine: vi.fn(),
  upsertDefaultRoutine: vi.fn(),
  updateDefaultRoutine: vi.fn(),
}));
vi.mock('@/lib/routines', async (original) => ({
  ...(await original<typeof import('@/lib/routines')>()),
  routineApi: {
    list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), recentFires: vi.fn(),
    getReceiverAccess: vi.fn(), getReceiver: vi.fn(),
  },
}));
vi.mock('@/components/routines/AgentSelfImprovementSection', () => ({
  AgentSelfImprovementSection: () => null,
  AgentDefaultControls: () => null,
}));

const ROUTINES = '/workspace/settings/routines';
const LIST = `${ROUTINES}/defaults`;
const NEW = `${LIST}/new`;
const EDIT = `${LIST}/heartbeat/edit`;
const DISCARD_TITLE = 'Discard unsaved changes?';
const ADMIN: AuthSession = { user: { id: 'u1', email: 'admin@local', name: 'Admin', role: 'admin' } };
const ALICE: AuthSession = { user: { id: 'u2', email: 'alice@local', name: 'Alice', role: 'user' } };

const HEARTBEAT: DefaultRoutineSummary = {
  defaultRoutineId: 'heartbeat',
  name: 'heartbeat',
  description: 'Daily check-in.',
  trigger: { kind: 'interval', every: '1d' },
  enabled: true,
  updatedAt: '2026-05-19T00:00:00.000Z',
};
const DETAIL: DefaultRoutineDetail = {
  ...HEARTBEAT,
  silenceToken: null,
  silenceMaxChars: 300,
  conversation: 'shared',
  kind: 'repeat',
  goodWhen: null,
  activeHours: null,
  promptBody: 'check in',
};

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, '', '/workspace');
  vi.mocked(getSession).mockResolvedValue(ADMIN);
  vi.mocked(workspaceApi.board).mockResolvedValue({ agents: [] });
  vi.mocked(workspaceApi.tasks).mockResolvedValue({ tasks: [], unavailableAgents: [] });
  vi.mocked(workspaceApi.rail).mockResolvedValue(railFixture());
  vi.mocked(workspaceApi.decisions).mockResolvedValue({ decisions: [] });
  vi.mocked(workspaceApi.grants).mockResolvedValue({ grants: [] });
  vi.mocked(routineApi.list).mockResolvedValue({ routines: [], unreadable: [] });
  vi.mocked(listDefaultRoutines).mockResolvedValue([HEARTBEAT]);
  vi.mocked(getDefaultRoutine).mockResolvedValue(DETAIL);
  vi.mocked(upsertDefaultRoutine).mockResolvedValue(undefined as never);
  vi.mocked(updateDefaultRoutine).mockResolvedValue(undefined as never);
  vi.mocked(deleteDefaultRoutine).mockResolvedValue(undefined);
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({}) })) as unknown as typeof fetch;
});

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const question = () => screen.queryByRole('dialog', { name: DISCARD_TITLE });

async function openList() {
  window.history.replaceState(null, '', LIST);
  render(<App />);
  await heading('Routines');
  await screen.findByText('Daily check-in.');
}

async function editFromList() {
  await openList();
  fireEvent.click(await screen.findByRole('button', { name: 'Edit heartbeat' }));
  await heading('Edit default routine: heartbeat');
  await screen.findByDisplayValue('Daily check-in.');
}

describe('the Workspace defaults editor on a page', () => {
  it('Create a default routine opens its page; Create saves once and lands on Workspace defaults', async () => {
    // Something to go back to behind the list.
    window.history.pushState(null, '', '/workspace');
    await openList();
    fireEvent.click(screen.getByRole('button', { name: 'New default routine' }));
    const title = await heading('Create a default routine');
    expect(window.location.pathname).toBe(NEW);
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(screen.getByRole('link', { name: 'Back to Routines' })).toHaveAttribute('href', LIST);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'nightly' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Every night.' } });
    fireEvent.change(screen.getByLabelText('What should The agent do?'), { target: { value: 'Tidy up.' } });
    const create = screen.getByRole('button', { name: 'Create' });
    fireEvent.click(create);
    fireEvent.click(create);
    await heading('Routines');
    expect(upsertDefaultRoutine).toHaveBeenCalledTimes(1);
    expect(upsertDefaultRoutine).toHaveBeenCalledWith(expect.objectContaining({ name: 'nightly', trigger: { kind: 'interval', every: '1h' } }));
    expect(window.location.pathname).toBe(LIST);
    expect(screen.queryByRole('heading', { level: 1, name: 'Create a default routine' })).toBeNull();
    expect(question()).toBeNull();
    // Back is pressed for real: the empty Create form is not where it goes.
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    window.history.back();
    await popped;
    expect(window.location.pathname).not.toBe(NEW);
  });

  it('Edit loads the definition; a failed load shows its error with Try again', async () => {
    vi.mocked(getDefaultRoutine).mockRejectedValueOnce(new Error('edit-read-failed'));
    await openList();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit heartbeat' }));
    await heading('Edit default routine: heartbeat');
    expect(window.location.pathname).toBe(EDIT);
    expect(await screen.findByText('edit-read-failed')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByDisplayValue('Daily check-in.')).toBeVisible();
    expect(screen.getByLabelText('What should The agent do?')).toHaveValue('check in');
    expect(getDefaultRoutine).toHaveBeenCalledTimes(2);
    expect(getDefaultRoutine).toHaveBeenCalledWith('heartbeat');
    // The id is a text node of the title, and a saved routine's name is not editable.
    expect(screen.getByLabelText('Name')).toBeDisabled();
  });

  it('Save returns to Workspace defaults, which re-reads', async () => {
    await editFromList();
    const reads = vi.mocked(listDefaultRoutines).mock.calls.length;
    vi.mocked(listDefaultRoutines).mockResolvedValue([{ ...HEARTBEAT, description: 'Changed.' }]);
    // No save bar until something changes.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Changed.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await heading('Routines');
    expect(updateDefaultRoutine).toHaveBeenCalledTimes(1);
    expect(updateDefaultRoutine).toHaveBeenCalledWith('heartbeat', expect.objectContaining({ description: 'Changed.' }));
    expect(window.location.pathname).toBe(LIST);
    expect(await screen.findByText('Changed.')).toBeVisible();
    expect(vi.mocked(listDefaultRoutines).mock.calls.length).toBeGreaterThan(reads);
    expect(question()).toBeNull();
  });

  // R8: Discard after a save we couldn't confirm reads the default again instead of putting back the old values.
  it('Discard after an unconfirmed save reads the default again and shows what it fetched', async () => {
    vi.mocked(updateDefaultRoutine).mockRejectedValueOnce(new Error('network'));
    await editFromList();
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Changed.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('We couldn’t confirm the result. Save sends the same change again.')).toBeVisible();
    vi.mocked(getDefaultRoutine).mockResolvedValue({ ...DETAIL, description: 'Changed.' });
    const reads = vi.mocked(getDefaultRoutine).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(getDefaultRoutine).toHaveBeenCalledTimes(reads + 1));
    expect(await screen.findByDisplayValue('Changed.')).toBeVisible();
    expect(screen.queryByText('We couldn’t confirm the result. Save sends the same change again.')).toBeNull();
    expect(window.location.pathname).toBe(EDIT);
  });

  it('a non-admin on a defaults path lands on Routines', async () => {
    vi.mocked(getSession).mockResolvedValue(ALICE);
    for (const path of [NEW, EDIT, LIST]) {
      window.history.replaceState(null, '', path);
      const { unmount } = render(<App />);
      expect(await heading('Routines')).toBeVisible();
      expect(screen.queryByRole('heading', { level: 1, name: /default routine/i })).toBeNull();
      expect(screen.queryByRole('tab', { name: 'Workspace defaults' })).toBeNull();
      expect(getDefaultRoutine).not.toHaveBeenCalled();
      unmount();
    }
  });

  it('a reload on an edit link reopens the editor', async () => {
    window.history.replaceState(null, '', EDIT);
    render(<App />);
    await heading('Edit default routine: heartbeat');
    expect(await screen.findByDisplayValue('Daily check-in.')).toBeVisible();
    // Nothing remembered, so back goes to Workspace defaults.
    expect(screen.getByRole('link', { name: 'Back to Routines' })).toHaveAttribute('href', LIST);
  });

  it('leaving with edits asks, and Cancel keeps the draft', async () => {
    await editFromList();
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Half typed' } });
    fireEvent.click(screen.getByRole('button', { name: /^Sites$/ }));
    const ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(EDIT);
    expect(screen.getByLabelText('Description')).toHaveValue('Half typed');
    // The back link asks the same way, and Discard leaves.
    fireEvent.click(screen.getByRole('link', { name: 'Back to Routines' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: DISCARD_TITLE })).getByRole('button', { name: 'Discard' }));
    await heading('Routines');
    expect(window.location.pathname).toBe(LIST);
    expect(updateDefaultRoutine).not.toHaveBeenCalled();
  });

  it('a late save after leaving moves nothing', async () => {
    let finish!: () => void;
    vi.mocked(updateDefaultRoutine).mockImplementation(() => new Promise((resolve) => { finish = () => resolve(undefined as never); }));
    await editFromList();
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Changed.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateDefaultRoutine).toHaveBeenCalledTimes(1));
    // Mid-save, the person leaves for the workspace and chooses Discard.
    fireEvent.click(screen.getByRole('button', { name: 'Back to workspace' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: DISCARD_TITLE })).getByRole('button', { name: 'Discard' }));
    await heading('Today');
    await act(async () => finish());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(currentPath()).toBe('/workspace');
    expect(screen.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  });
});
