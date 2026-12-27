/**
 * The task editor on a page (S6b-3a): New task at `/workspace/tasks/new`, Edit at `…/<agentId>/<routineId>/edit`.
 *
 * Two mounts. The editor's own behaviour (the dialog's tests, carried over) mounts `TaskEditorPage` alone at its
 * address. The ways in and out (New task, Edit, Back, a reload) mount the real `WorkspaceShell` with the leave guard's
 * question, so the URL, history and the pages on either side are the real ones.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { RoutineView } from '@ax/routines-contract';
import { pushPath } from '@/lib/app-history';
import { HttpError } from '@/lib/http';
import { LeaveGuardHost } from '@/lib/leave-guard';
import { routineApi, RoutineApiError } from '@/lib/routines';
import { UserProvider } from '@/lib/user-context';
import { workspaceApi, type AgentDetail } from '@/lib/workspace-api';
import type { TaskDetail } from '@/lib/workspace-types';
import { routineFixture } from '@/components/routines/__tests__/routine-fixture';
import { TaskEditorPage } from '../TaskEditorPage';
import { WorkspaceShell } from '../WorkspaceShell';
import { rail as railFixture } from './rail-fixture';
import { chooseNewAgent, openAgentOptions, pickAgent } from './sidebar-helpers';
import { clearViewport, setViewport } from './viewport';

vi.mock('@/lib/skills-api', async (original) => ({ ...(await original<object>()), readSkillOffers: async () => [] }));
vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      board: vi.fn(),
      agent: vi.fn(),
      decisions: vi.fn(),
      conversationDecisions: vi.fn(async () => ({ decisions: [] })),
      tasks: vi.fn(),
      task: vi.fn(),
      taskAgents: vi.fn(),
      grants: vi.fn(async () => ({ grants: [] })),
      rail: vi.fn(async () => railFixture()),
      connectors: vi.fn(async () => ({ connectors: [], shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true })),
      abilities: vi.fn(async () => ({ abilities: {} })),
    },
  };
});
vi.mock('@/lib/routines', async (original) => ({
  ...(await original<typeof import('@/lib/routines')>()),
  routineApi: { create: vi.fn(), get: vi.fn(), update: vi.fn(), getReceiverAccess: vi.fn(), getReceiver: vi.fn(), getTaskReceiver: vi.fn(), replaceTaskReceiver: vi.fn() },
}));

const taskMock = vi.mocked(workspaceApi.task);
const tasksMock = vi.mocked(workspaceApi.tasks);
const agentsMock = vi.mocked(workspaceApi.taskAgents);
const createMock = vi.mocked(routineApi.create);
const getMock = vi.mocked(routineApi.get);
const updateMock = vi.mocked(routineApi.update);

const TASKS = '/workspace/tasks';
const TASK = '/workspace/tasks/a1/t1';
const EDIT = '/workspace/tasks/a1/t1/edit';
const NEW = '/workspace/tasks/new';
const DISCARD_TITLE = 'Discard unsaved changes?';
const SAVE_NOTICE = 'Saving these changes cancels any app updates still waiting to run.';

const saved = { ...routineFixture, agentId: 'a1', routineId: 'saved-task' };
/** Quill's task as the editor reads it. */
const VIEW: RoutineView = {
  ...routineFixture,
  agentId: 'a1',
  routineId: 't1',
  name: 'Zero open support tickets',
  kind: 'stay-on-top',
  goodWhen: 'Nothing waits.',
};
/** The same task as its page reads it. */
const DETAIL: TaskDetail = {
  agentName: 'Quill',
  name: 'Zero open support tickets',
  kind: 'stay-on-top',
  enabled: true,
  revision: 'rev-1',
  permissions: { fire: true, stop: true, edit: true },
  schedule: 'every hour',
  nextCheckAt: null,
  brief: { promptBody: 'Keep the support queue empty.', goodWhen: null },
  task: null,
  steps: [],
  finishBy: null,
  noRecentUpdate: null,
  doneAt: null,
  updates: [],
  replies: [],
};
const user = { id: 'u1', email: 'u@example.com', name: 'Uma', role: 'user' as const };
const AGENTS = [
  { id: 'a1', name: 'Quill', state: 'resting' as const, now: null, counter: null, startedAt: null, stoppedReason: null },
];

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, '', '/workspace');
  vi.mocked(workspaceApi.board).mockResolvedValue({ agents: AGENTS });
  // The agent read: the sidebar's chat list, and the agent's page. A past chat has its own thread.
  vi.mocked(workspaceApi.agent).mockImplementation(async (_id: string, conversationId?: string) => ({
    agent: AGENTS[0]!,
    conversationId: conversationId ?? 'c-now',
    thread: [{ kind: 'user', id: conversationId ?? 'n1', text: conversationId === 'c-march' ? 'the march thread' : 'the live thread' }],
    decisions: { status: 'ok' },
    past: [{ id: 'c-march', title: 'March planning', lastActivityAt: '2026-10-01T10:00:00Z' }],
    latest: { id: 'c-now', title: 'Earlier today', lastActivityAt: '2026-10-03T10:00:00Z' },
    memory: { rules: { status: 'unavailable', doc: null } },
  }) as AgentDetail);
  vi.mocked(workspaceApi.decisions).mockResolvedValue({ decisions: [] });
  vi.mocked(workspaceApi.conversationDecisions).mockResolvedValue({ decisions: [] });
  vi.mocked(workspaceApi.grants).mockResolvedValue({ grants: [] });
  vi.mocked(workspaceApi.rail).mockResolvedValue(railFixture());
  tasksMock.mockResolvedValue({ tasks: [], unavailableAgents: [] });
  taskMock.mockResolvedValue(DETAIL);
  agentsMock.mockResolvedValue({ agents: [{ agentId: 'a1', agentName: 'Caveman' }] });
  createMock.mockResolvedValue(saved);
  getMock.mockResolvedValue(VIEW);
  updateMock.mockResolvedValue({ ...VIEW, name: 'Inbox zero', revision: 'opaque-v2' });
});
afterEach(() => {
  vi.restoreAllMocks();
  clearViewport();
});

/** The New task editor alone, at its address. */
function showNew() {
  window.history.replaceState(null, '', NEW);
  const onTaskWriteSucceeded = vi.fn();
  const view = render(
    <>
      <TaskEditorPage route={{ kind: 'task-new' }} onTaskWriteSucceeded={onTaskWriteSucceeded} />
      <LeaveGuardHost />
    </>,
  );
  return { ...view, onTaskWriteSucceeded };
}

/** The whole workspace, as a browser landing on `path` would mount it. */
function renderAt(path: string) {
  window.history.replaceState(null, '', path);
  return render(
    <UserProvider value={user}>
      <WorkspaceShell />
      <LeaveGuardHost />
    </UserProvider>,
  );
}

async function fill(agentName = 'Caveman') {
  await screen.findByLabelText(`What should ${agentName} do?`);
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Look after the queue' } });
  fireEvent.change(screen.getByLabelText(`What should ${agentName} do?`), { target: { value: 'Answer easy questions.' } });
  fireEvent.change(screen.getByLabelText('Going well when'), { target: { value: 'No question waits a day.' } });
}

/** The task page's ⋯ menu, then its Edit task. */
async function openEdit() {
  await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' });
  const trigger = screen.getByRole('button', { name: 'More actions' });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit task' }));
  await screen.findByDisplayValue('Zero open support tickets');
}

/** Opened from the task page, as a person gets there: the task's entry, then the editor's. */
async function editFromTask() {
  renderAt(TASK);
  await openEdit();
  expect(window.location.pathname).toBe(EDIT);
}

const question = () => screen.queryByRole('dialog', { name: DISCARD_TITLE });

describe('the task editor (carried over from TaskDialog)', () => {
  it('offers Try again when the agents cannot be loaded, and reads them again on click', async () => {
    agentsMock.mockRejectedValueOnce(new Error('boom'));
    showNew();
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t load available agents.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByLabelText('What should Caveman do?');
    expect(agentsMock).toHaveBeenCalledTimes(2);
  });

  it('says so plainly when there is no agent to give a task to', async () => {
    agentsMock.mockResolvedValue({ agents: [] });
    showNew();
    expect(await screen.findByText('No agents are available for a new task')).toBeVisible();
    expect(screen.getByText('Join an agent or create one first.')).toBeVisible();
    // The way out is the page's back link.
    expect(screen.getByRole('link', { name: 'Back to Tasks' })).toHaveAttribute('href', TASKS);
  });

  it('uses its sole eligible agent, announces a landed write first, and opens the real saved ID', async () => {
    const h = showNew();
    let pathAtWrite = '';
    h.onTaskWriteSucceeded.mockImplementation(() => {
      pathAtWrite = window.location.pathname;
    });
    await fill();
    expect(screen.queryByRole('button', { name: /^Agent:/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start task' }));
    await waitFor(() => expect(window.location.pathname).toBe('/workspace/tasks/a1/saved-task'));
    expect(h.onTaskWriteSucceeded).toHaveBeenCalledTimes(1);
    expect(pathAtWrite).toBe(NEW);
    expect(createMock.mock.calls[0]![0]).toMatchObject({ agentId: 'a1', definition: { kind: 'stay-on-top' } });
  });

  it('shows a picker only for multiple eligible agents and preserves the brief while switching', async () => {
    agentsMock.mockResolvedValue({ agents: [{ agentId: 'a1', agentName: 'Caveman' }, { agentId: 'a2', agentName: 'Juniper' }] });
    showNew();
    await fill();
    fireEvent.click(screen.getByRole('button', { name: 'Agent: Caveman' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Juniper' }));
    expect(screen.getByRole('button', { name: 'Agent: Juniper' })).toBeVisible();
    expect(screen.getByLabelText('What should Juniper do?')).toHaveValue('Answer easy questions.');
    fireEvent.click(screen.getByRole('button', { name: 'Start task' }));
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock.mock.calls[0]![0].agentId).toBe('a2');
  });

  it('lets a pick move through agents without closing the picker, and Enter or Done closes it', async () => {
    agentsMock.mockResolvedValue({ agents: [{ agentId: 'a1', agentName: 'Caveman' }, { agentId: 'a2', agentName: 'Juniper' }, { agentId: 'a3', agentName: 'Pip' }] });
    showNew();
    await fill();
    fireEvent.click(screen.getByRole('button', { name: 'Agent: Caveman' }));
    const caveman = await screen.findByRole('radio', { name: 'Caveman' });
    expect(caveman).toBeChecked();
    // Native radios sharing one name: one tab stop, and the browser's arrow keys move and pick among them
    // (jsdom doesn't move native radios on arrow keys, so a click stands in for the arrow).
    const agents = screen.getByRole('radiogroup', { name: 'Agent' });
    const names = within(agents).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).name);
    expect(names).toHaveLength(3);
    expect(names[0]).not.toBe('');
    expect(new Set(names).size).toBe(1);
    fireEvent.click(screen.getByRole('radio', { name: 'Juniper' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Juniper' })).toBeChecked());
    expect(screen.getByRole('radio', { name: 'Pip' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Agent: Juniper' })).toBeInTheDocument();
    // Enter closes the picker and never submits the form.
    expect(fireEvent.keyDown(screen.getByRole('radio', { name: 'Juniper' }), { key: 'Enter' })).toBe(false);
    await waitFor(() => expect(screen.queryByRole('radio', { name: 'Pip' })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Agent: Juniper' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Pip' }));
    expect(screen.getByRole('radio', { name: 'Pip' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('radio', { name: 'Pip' })).not.toBeInTheDocument());
    expect(screen.getByLabelText('What should Pip do?')).toHaveValue('Answer easy questions.');
  });

  it('caps the agent picker’s height, so many agents scroll and Done stays reachable', async () => {
    agentsMock.mockResolvedValue({ agents: Array.from({ length: 30 }, (_, i) => ({ agentId: `a${i}`, agentName: `Agent ${i}` })) });
    showNew();
    await screen.findByLabelText('What should Agent 0 do?');
    fireEvent.click(screen.getByRole('button', { name: 'Agent: Agent 0' }));
    // The picker's own popover (the nearest dialog, named in our words): the package Popover's classes are the cap.
    const popover = (await screen.findByRole('radiogroup', { name: 'Agent' })).closest('[role="dialog"]');
    expect(popover).toBe(screen.getByRole('dialog', { name: 'Agent' }));
    expect(popover).toHaveClass('ax-max-h-popover', 'ax-overflow-y-auto');
    expect(popover).toContainElement(screen.getByRole('button', { name: 'Done' }));
  });

  it('keeps an uncertain retry on one logical request, and leaving meanwhile asks first', async () => {
    createMock.mockRejectedValueOnce(new RoutineApiError(500, 'unavailable')).mockResolvedValue(saved);
    const h = showNew();
    await fill();
    fireEvent.click(screen.getByRole('button', { name: 'Start task' }));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getByText('We couldn’t confirm the result. Try again sends the same change.')).toBeVisible();
    // The dialog froze its dismissal; the page asks before leaving instead, and Cancel keeps it.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('dialog', { name: DISCARD_TITLE })).toBeVisible();
    fireEvent.click(within(screen.getByRole('dialog', { name: DISCARD_TITLE })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(NEW);
    fireEvent.click(retry);
    await waitFor(() => expect(h.onTaskWriteSucceeded).toHaveBeenCalledTimes(1));
    expect(createMock.mock.calls[1]![0]).toEqual(createMock.mock.calls[0]![0]);
  });

  it('still invalidates the shell read when a saved response arrives after unmount', async () => {
    let finish!: (value: typeof saved) => void;
    createMock.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const h = showNew();
    await fill();
    fireEvent.click(screen.getByRole('button', { name: 'Start task' }));
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    h.unmount();
    await act(async () => finish(saved));
    expect(h.onTaskWriteSucceeded).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe(NEW);
  });
});

describe('the task editor on a page (S6b-3a)', () => {
  it('New task opens /workspace/tasks/new with the agent list, focus on "New task"', async () => {
    renderAt(TASKS);
    await screen.findByRole('heading', { level: 1, name: 'Tasks' });
    fireEvent.click(screen.getByRole('button', { name: 'New task' }));
    expect(window.location.pathname).toBe(NEW);
    const title = await screen.findByRole('heading', { level: 1, name: 'New task' });
    await waitFor(() => expect(title).toHaveFocus());
    await screen.findByLabelText('What should Caveman do?');
    expect(agentsMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Tasks' })).toHaveAttribute('aria-current', 'page');
    // Nothing typed: Cancel leaves without asking, back to Tasks, focus on its title.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const tasks = await screen.findByRole('heading', { level: 1, name: 'Tasks' });
    expect(window.location.pathname).toBe(TASKS);
    expect(question()).toBeNull();
    await waitFor(() => expect(tasks).toHaveFocus());
  });

  it('after Start task, the URL is the new task and Back goes to Tasks', async () => {
    taskMock.mockResolvedValue({ ...DETAIL, name: 'Look after the queue' });
    renderAt(TASKS);
    await screen.findByRole('heading', { level: 1, name: 'Tasks' });
    const reads = tasksMock.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'New task' }));
    await fill();
    fireEvent.click(screen.getByRole('button', { name: 'Start task' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Look after the queue' })).toBeVisible();
    expect(window.location.pathname).toBe('/workspace/tasks/a1/saved-task');
    expect(taskMock).toHaveBeenCalledWith('a1', 'saved-task');
    // The landed write re-read the shared tasks list.
    expect(tasksMock.mock.calls.length).toBeGreaterThan(reads);
    // Back skips the editor: the new task took its entry.
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe(TASKS));
    expect(await screen.findByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();
    expect(question()).toBeNull();
  });

  it('Edit opens …/edit; Save sends one patch, then returns to the task, which shows the change', async () => {
    await editFromTask();
    const title = screen.getByRole('heading', { level: 1, name: 'Edit task' });
    await waitFor(() => expect(title).toHaveFocus());
    expect(screen.getByRole('link', { name: 'Back to Task' })).toHaveAttribute('href', TASK);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    taskMock.mockResolvedValue({ ...DETAIL, name: 'Inbox zero' });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Inbox zero' } });
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(await screen.findByRole('heading', { level: 1, name: 'Inbox zero' })).toBeVisible();
    expect(window.location.pathname).toBe(TASK);
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock.mock.calls[0]![0]).toMatchObject({ agentId: 'a1', routineId: 't1', expectedRevision: VIEW.revision, patch: { name: 'Inbox zero' } });
    expect(question()).toBeNull();
  });

  it('Discard puts the saved values back and the bar goes', async () => {
    await editFromTask();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Something else' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Get done' }));
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Name')).toHaveValue('Zero open support tickets');
    expect(screen.getByRole('radio', { name: 'Stay on top' })).toBeChecked();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    // Nothing left to lose: leaving doesn't ask.
    fireEvent.click(screen.getByRole('link', { name: 'Back to Task' }));
    await waitFor(() => expect(window.location.pathname).toBe(TASK));
    expect(question()).toBeNull();
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('browser Back with edits asks; Cancel keeps the draft', async () => {
    await editFromTask();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Half typed' } });
    act(() => window.history.back());
    expect(await screen.findByRole('dialog', { name: DISCARD_TITLE })).toBeVisible();
    expect(window.location.pathname).toBe(EDIT);
    fireEvent.click(within(screen.getByRole('dialog', { name: DISCARD_TITLE })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(EDIT);
    expect(screen.getByLabelText('Name')).toHaveValue('Half typed');
    // Discard this time: Back goes on to the task.
    act(() => window.history.back());
    fireEvent.click(within(await screen.findByRole('dialog', { name: DISCARD_TITLE })).getByRole('button', { name: 'Discard' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' })).toBeVisible();
    expect(window.location.pathname).toBe(TASK);
  });

  it('leaving while saving asks', async () => {
    updateMock.mockReturnValue(new Promise(() => {}));
    await editFromTask();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Inbox zero' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-busy', 'true'));
    fireEvent.click(screen.getByRole('link', { name: 'Back to Task' }));
    expect(await screen.findByRole('dialog', { name: DISCARD_TITLE })).toBeVisible();
    expect(window.location.pathname).toBe(EDIT);
    // The sidebar asks too.
    fireEvent.click(within(screen.getByRole('dialog', { name: DISCARD_TITLE })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /^Today/ }));
    expect(await screen.findByRole('dialog', { name: DISCARD_TITLE })).toBeVisible();
    expect(window.location.pathname).toBe(EDIT);
  });

  it('New agent from the sidebar asks first with edits, and Discard opens the create flow', async () => {
    const onCreateAgent = vi.fn();
    window.history.replaceState(null, '', EDIT);
    render(
      <UserProvider value={user}>
        <WorkspaceShell onCreateAgent={onCreateAgent} />
        <LeaveGuardHost />
      </UserProvider>,
    );
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Half typed' } });
    await chooseNewAgent();
    const ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    expect(onCreateAgent).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(onCreateAgent).toHaveBeenCalledTimes(1));
  });

  // Fix round 1. A sidebar pick sets shell state for the page it opens; Cancel on the question must leave none behind.
  it('a sidebar chat picked and then cancelled is not what the agent opens on later', async () => {
    renderAt(EDIT);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Half typed' } });
    fireEvent.click(await screen.findByRole('button', { name: 'March planning' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: DISCARD_TITLE })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(EDIT);
    // Later, the agent itself, from the switcher: its default chat, not the cancelled one.
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await pickAgent('Quill');
    await waitFor(() => expect(window.location.pathname).toBe('/workspace/agents/a1'));
    expect(await screen.findByText('the live thread')).toBeVisible();
    expect(screen.queryByText('the march thread')).toBeNull();
    expect(workspaceApi.agent).not.toHaveBeenCalledWith('a1', 'c-march');
  });

  it('Agent settings from the menu, cancelled, leaves a later deep link drilling into its section', async () => {
    // Tablet width: settings stack, so "from the menu" means "start on the section list".
    setViewport(900);
    renderAt(EDIT);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Half typed' } });
    const menu = await openAgentOptions('Quill');
    fireEvent.click(await within(menu).findByRole('menuitem', { name: 'Agent settings' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: DISCARD_TITLE })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(EDIT);
    // A deep link to a section (as a failure card's Connectors link is) drills straight in.
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    act(() => pushPath('/workspace/agents/a1/settings/model'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Quill settings' })).toBeVisible();
    expect(await screen.findByRole('heading', { level: 2, name: 'Model' })).toBeVisible();
    expect(screen.queryByRole('list', { name: 'Settings sections' })).toBeNull();
  });

  // The replace confirm stays open while the request runs, so browser Back is the way out.
  it('asks before leaving while the app address is being replaced, with nothing else changed', async () => {
    getMock.mockResolvedValue({ ...VIEW, webhook: { kind: 'webhook', path: '/updates' } });
    const receiver = { url: '/webhooks/r', version: 'a'.repeat(64), legacyActive: false };
    vi.mocked(routineApi.getTaskReceiver).mockResolvedValue(receiver);
    let land!: (value: typeof receiver) => void;
    vi.mocked(routineApi.replaceTaskReceiver).mockReturnValue(new Promise((resolve) => { land = resolve; }));
    await editFromTask();
    fireEvent.click(await screen.findByRole('button', { name: 'More options' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Replace address' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Replace this task’s address?' })).getByRole('button', { name: 'Replace address' }));
    await waitFor(() => expect(routineApi.replaceTaskReceiver).toHaveBeenCalledTimes(1));
    act(() => window.history.back());
    expect(await screen.findByRole('dialog', { name: DISCARD_TITLE })).toBeVisible();
    expect(window.location.pathname).toBe(EDIT);
    fireEvent.click(within(screen.getByRole('dialog', { name: DISCARD_TITLE })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    await act(async () => land({ ...receiver, version: 'b'.repeat(64) }));
    expect(await screen.findByText('Address replaced. Update the address in the other app.')).toBeVisible();
    expect(window.location.pathname).toBe(EDIT);
  });

  it('an edit link for a task the person can’t edit is read-only: no save bar, and leaving doesn’t ask', async () => {
    getMock.mockResolvedValue({ ...VIEW, permissions: { ...VIEW.permissions, edit: false } });
    renderAt(EDIT);
    expect(await screen.findByText('You don’t have permission to edit this task.')).toBeVisible();
    expect(screen.getByLabelText('Name')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Back to Task' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' })).toBeVisible();
    expect(question()).toBeNull();
  });

  it('a late save after leaving moves nothing', async () => {
    let finish!: (value: RoutineView) => void;
    updateMock.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    await editFromTask();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Inbox zero' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    // Mid-save, the person leaves for Today and chooses Discard.
    fireEvent.click(screen.getByRole('button', { name: /^Today/ }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: DISCARD_TITLE })).getByRole('button', { name: 'Discard' }));
    await screen.findByRole('heading', { level: 1, name: 'Today' });
    expect(window.location.pathname).toBe('/workspace');
    const reads = tasksMock.mock.calls.length;
    await act(async () => finish({ ...VIEW, name: 'Inbox zero', revision: 'opaque-v2' }));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    // The save landed, but the editor is gone: Today stays.
    expect(window.location.pathname).toBe('/workspace');
    expect(screen.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    // The write still invalidates the shared list.
    expect(tasksMock.mock.calls.length).toBeGreaterThan(reads);
  });

  it('a reload on an edit link reopens the editor with the saved values', async () => {
    renderAt(EDIT);
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit task' })).toBeVisible();
    expect(await screen.findByLabelText('Name')).toHaveValue('Zero open support tickets');
    expect(screen.getByLabelText('What should Quill do?')).toHaveValue(VIEW.promptBody);
    expect(getMock).toHaveBeenCalledWith({ agentId: 'a1', routineId: 't1' });
    // A pasted link has no opener: back goes to the task.
    const back = screen.getByRole('link', { name: 'Back to Task' });
    expect(back).toHaveAttribute('href', TASK);
    fireEvent.click(back);
    expect(await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' })).toBeVisible();
    expect(window.location.pathname).toBe(TASK);
  });

  it('the waiting-updates warning describes Save', async () => {
    getMock.mockResolvedValue({ ...VIEW, kind: 'repeat', goodWhen: null, silenceToken: 'QUIET', webhook: { kind: 'webhook', path: '/updates' } });
    renderAt(EDIT);
    fireEvent.change(await screen.findByLabelText('What should Quill do?'), { target: { value: 'Review updates differently.' } });
    expect(screen.getByText(SAVE_NOTICE)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAccessibleDescription(SAVE_NOTICE);
  });

  it('More options is a disclosure that opens the custom schedule', async () => {
    showNew();
    await screen.findByLabelText('What should Caveman do?');
    const more = screen.getByRole('button', { name: 'More options' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('radio', { name: 'Custom schedule' })).toBeNull();
    fireEvent.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('radio', { name: 'Custom schedule' }));
    expect(screen.getByLabelText('Cron expression')).toHaveValue('0 8 * * 1-5');
    fireEvent.click(more);
    expect(screen.queryByLabelText('Cron expression')).toBeNull();
    // How often's "Custom schedule…" opens it too.
    fireEvent.click(screen.getByRole('button', { name: /^How often:/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Custom schedule…' }));
    expect(more).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('Cron expression')).toBeVisible();
  });

  it('an edit link for a routine that can’t be read shows the load error', async () => {
    taskMock.mockRejectedValue(new HttpError('/api/workspace/tasks/a1/gone', 404));
    renderAt('/workspace/tasks/a1/gone/edit');
    expect(await screen.findByText('We couldn’t find this task. It may have been deleted, or it belongs to someone else.')).toBeVisible();
    expect(screen.getByRole('heading', { level: 1, name: 'Edit task' })).toBeVisible();
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to Task' })).toHaveAttribute('href', '/workspace/tasks/a1/gone');
  });

  it('an edit link whose routine read fails offers Try again', async () => {
    getMock.mockRejectedValueOnce(new Error('boom'));
    renderAt(EDIT);
    expect(await screen.findByText('We couldn’t load this routine.')).toBeVisible();
    fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Name')).toHaveValue('Zero open support tickets');
  });

  it('says on Save that a switch of kind starts the task over', async () => {
    renderAt(EDIT);
    await screen.findByLabelText('Name');
    fireEvent.click(screen.getByRole('radio', { name: 'Get done' }));
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAccessibleDescription(
      'Switching kinds starts this task over. Its steps, latest update, notes and finish date will be cleared.',
    );
  });

  // R9: the warning is also where the switch happened, a warning Notice by the kind radio (announced), and still
  // Save's description on the save bar. The same words, both places.
  it('shows the kind-switch warning by the kind radio too, and Save is still described by it', async () => {
    const words = 'Switching kinds starts this task over. Its steps, latest update, notes and finish date will be cleared.';
    renderAt(EDIT);
    const name = await screen.findByLabelText('Name');
    const kind = screen.getByRole('radiogroup', { name: 'Kind of task' });
    expect(screen.queryAllByRole('status').filter((n) => n.textContent === words)).toHaveLength(0);
    fireEvent.click(screen.getByRole('radio', { name: 'Get done' }));
    const notices = screen.getAllByRole('status').filter((n) => n.textContent === words);
    expect(notices).toHaveLength(1);
    const notice = notices[0]!;
    expect(notice).toBeVisible();
    // By the kind radio: after it, before the fields.
    expect(kind.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAccessibleDescription(words);
    // Switching back takes both away.
    fireEvent.click(screen.getByRole('radio', { name: 'Stay on top' }));
    expect(screen.queryAllByRole('status').filter((n) => n.textContent === words)).toHaveLength(0);
  });

  // The page's own focus net acts last (S6-walk fix): an ordinary Discard still hands focus back to the field the
  // person came from, as SaveBar promises, not to the page title.
  it('Discard from the keyboard puts focus back on the field the person came from, not the title', async () => {
    renderAt(EDIT);
    await screen.findByDisplayValue(VIEW.name);
    const name = screen.getByLabelText('Name');
    name.focus();
    fireEvent.change(name, { target: { value: 'Inbox zero' } });
    const discard = screen.getByRole('button', { name: 'Discard' });
    discard.focus();
    fireEvent.click(discard);
    expect(await screen.findByDisplayValue(VIEW.name)).toBeVisible();
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(document.activeElement).toBe(screen.getByLabelText('Name'));
  });

  // R8: after a save we couldn't confirm, nobody knows what's saved. Discard reads the task again (the same path as
  // "Reload and discard my changes") rather than putting back the values from before the save.
  it('Discard after an unconfirmed edit reads the task again and shows what it fetched', async () => {
    updateMock.mockRejectedValueOnce(new RoutineApiError(500, 'unavailable'));
    renderAt(EDIT);
    await screen.findByDisplayValue(VIEW.name);
    // As a person does it: type in Name, Tab to Save, and (after the failure) Tab to Discard. The bar returns focus to
    // Name, but the re-read replaces that field.
    const name = screen.getByLabelText('Name');
    name.focus();
    fireEvent.change(name, { target: { value: 'Inbox zero' } });
    const save = screen.getByRole('button', { name: 'Save' });
    save.focus();
    fireEvent.click(save);
    expect(await screen.findByText('We couldn’t confirm the result. Save sends the same change again.')).toBeVisible();
    // It did land, as it turns out.
    getMock.mockResolvedValue({ ...VIEW, name: 'Inbox zero', revision: 'opaque-v2' });
    const reads = getMock.mock.calls.length;
    const discard = screen.getByRole('button', { name: 'Discard' });
    discard.focus();
    fireEvent.click(discard);
    await waitFor(() => expect(getMock.mock.calls.length).toBe(reads + 1));
    expect(await screen.findByDisplayValue('Inbox zero')).toBeVisible();
    // The re-read remounts the form, Discard and the Name field with it: focus lands on the title, never <body>.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));
    expect(screen.queryByText('We couldn’t confirm the result. Save sends the same change again.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('says an unconfirmed edit is retried by Save, with the same request', async () => {
    updateMock.mockRejectedValueOnce(new RoutineApiError(500, 'unavailable')).mockResolvedValue({ ...VIEW, name: 'Inbox zero' });
    await editFromTask();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Inbox zero' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('We couldn’t confirm the result. Save sends the same change again.')).toBeVisible();
    expect(within(screen.getByRole('main')).queryByRole('button', { name: 'Try again' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(window.location.pathname).toBe(TASK));
    expect(updateMock.mock.calls[1]![0]).toEqual(updateMock.mock.calls[0]![0]);
  });
});
