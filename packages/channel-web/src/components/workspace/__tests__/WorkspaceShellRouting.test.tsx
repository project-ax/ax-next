/**
 * The workspace's URL, from the shell's side.
 *
 * `workspace-route.test.ts` pins the grammar; this pins that the shell
 * actually uses it — that a deep link opens what it names, that navigating
 * leaves an address behind, and that Back unwinds inside the workspace
 * instead of leaving it.
 *
 * Everything here mounts at a real `window.location`, so each test sets one
 * and the shared `beforeEach` puts it back. jsdom keeps one location per
 * FILE: without the reset, a test that drills into an agent leaves the next
 * one mounting on that agent's URL.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { uploadAttachment, type AttachmentUploadResult } from '@/lib/attachment-upload';
import { workspaceApi } from '@/lib/workspace-api';
import { HttpError } from '@/lib/http';
import type { TaskCheckin, TaskDetail } from '@/lib/workspace-types';
import { toast } from '@project-ax/ui';
import { UserProvider } from '@/lib/user-context';
import { WorkspaceShell } from '../WorkspaceShell';
import { COMPANY } from './memory-pages-fixture';
import { rail as railFixture } from './rail-fixture';
import { clearViewport, setViewport } from './viewport';
import { openAgentOptions, pickAgent, switcherTrigger } from './sidebar-helpers';

vi.mock('@/lib/skills-api', async (original) => ({ ...(await original<object>()), readSkillOffers: async () => [] }));
vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '@/lib/workspace-api',
  );
  return {
    ...actual,
    workspaceApi: {
      board: vi.fn(),
      agent: vi.fn(),
      route: vi.fn(),
      decisions: vi.fn(),
      conversationDecisions: vi.fn(async () => ({decisions: []})),
      tasks: vi.fn(),
      task: vi.fn(),
      taskCheckin: vi.fn(),
      duplicateTask: vi.fn(),
      approveDecision: vi.fn(),
      dismissDecision: vi.fn(),
      undoDecision: vi.fn(),
      // TASK-373 — the shell's mount read-back; nothing in this file raises a
      // grant, so an empty page keeps every subject out of the render.
      grants: vi.fn(async () => ({ grants: [] })),
      rail: vi.fn(async () => railFixture()),
      revokeGrant: vi.fn(),
      saveRules: vi.fn(),
      recallMemory: vi.fn(async () => ({ statements: [], degraded: [] })),
      readMemoryPages: vi.fn(),
      memoryEvents: vi.fn(() => new Promise(() => {})),
      correctMemory: vi.fn(),
      forgetMemory: vi.fn(),
      unforgetMemory: vi.fn(),
      connectors: vi.fn(async () => ({ connectors: [], shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true })),
      abilities: vi.fn(async () => ({ abilities: {} })),
    },
  };
});

vi.mock('@/lib/attachment-upload', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/attachment-upload')>();
  return { ...actual, uploadAttachment: vi.fn() };
});

const boardMock = vi.mocked(workspaceApi.board);
const agentMock = vi.mocked(workspaceApi.agent);
const decisionsMock = vi.mocked(workspaceApi.decisions);
const tasksMock = vi.mocked(workspaceApi.tasks);
const taskMock = vi.mocked(workspaceApi.task);
const taskCheckinMock = vi.mocked(workspaceApi.taskCheckin);
const duplicateMock = vi.mocked(workspaceApi.duplicateTask);
const saveRulesMock = vi.mocked(workspaceApi.saveRules);

const user = {
  id: 'u1',
  email: 'u@example.com',
  name: 'Uma',
  role: 'user' as const,
};

/** Quill's one task, never reported, as the task page reads it. */
const TASK_DETAIL: TaskDetail = {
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

/** Quill's one check-in, as its own page reads it. */
const CHECKIN: TaskCheckin = {
  taskName: 'Zero open support tickets',
  agentName: 'Quill',
  checkIn: {
    firedAt: new Date(2026, 9, 22, 10, 2).toISOString(),
    status: 'ok',
    error: null,
    report: { status: 'needs-you', update: '3 open.', reading: null },
    conversationId: 'c1',
  },
  triggerSource: 'tick',
  thread: [],
  decisions: { status: 'ok' },
};

const AGENTS = [
  {
    id: 'a-quill',
    name: 'Quill',
    state: 'resting' as const,
    now: null,
    counter: null,
    startedAt: null,
    stoppedReason: null,
  },
];

/** Mount at `path`, as a browser landing there would. */
function renderAt(path: string, onOpenAdminSettings?: (tab?: import('../../admin/AdminSidebar').AdminTabId) => void) {
  window.history.replaceState(null, '', path);
  return render(
    <UserProvider value={user}>
      <WorkspaceShell onOpenAdminSettings={onOpenAdminSettings} />
    </UserProvider>,
  );
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  vi.mocked(uploadAttachment).mockReset();
  vi.mocked(workspaceApi.connectors).mockResolvedValue({ connectors: [], shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true });
  boardMock.mockReset();
  boardMock.mockResolvedValue({ agents: AGENTS });
  agentMock.mockReset();
  agentMock.mockResolvedValue({
    agent: AGENTS[0]!,
    conversationId: null,
    thread: [],
    decisions: { status: 'ok' },
    past: [],
    memory: { rules: { status: 'unavailable', doc: null } },
  });
  decisionsMock.mockReset();
  decisionsMock.mockResolvedValue({ decisions: [] });
  tasksMock.mockReset();
  tasksMock.mockResolvedValue({ tasks: [], unavailableAgents: [] });
  taskMock.mockReset();
  taskMock.mockResolvedValue(TASK_DETAIL);
  taskCheckinMock.mockReset();
  taskCheckinMock.mockResolvedValue(CHECKIN);
  duplicateMock.mockReset();
});

afterEach(clearViewport);

describe('landing on a URL', () => {
  it('opens the agent a deep link names', async () => {
    // The whole point of the card: a reload used to land on Today no matter
    // where you were.
    renderAt('/workspace/agents/a-quill/files');

    expect(await screen.findByRole('heading', { level: 1, name: 'Quill' })).toBeTruthy();
    expect(await screen.findByRole('radio', { name: 'Files' })).toBeTruthy();
  });

  it('opens Activity from its own URL', async () => {
    renderAt('/workspace/tasks');

    expect(await screen.findByRole('heading', { name: 'Tasks' })).toBeTruthy();
  });

  it('opens Tasks from its own URL, with its sidebar row active', async () => {
    renderAt('/workspace/tasks');

    expect(await screen.findByRole('heading', { name: 'Tasks' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tasks' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: /^Today/ })).not.toHaveAttribute('aria-current');
    expect(screen.queryByRole('button', { name: 'Activity' })).toBeNull();
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(1));
  });

  it('opens a task from its own URL, with Tasks active in the sidebar', async () => {
    renderAt('/workspace/tasks/a1/t1');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tasks' })).toHaveAttribute('aria-current', 'page');
    expect(taskMock).toHaveBeenCalledWith('a1', 't1');
  });

  it('opens a check-in from its own URL, with Tasks active in the sidebar', async () => {
    renderAt('/workspace/tasks/a1/t1/checkins/c1');

    expect(
      await screen.findByRole('heading', { level: 1, name: /^Check-in/ }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tasks' })).toHaveAttribute('aria-current', 'page');
    expect(taskCheckinMock).toHaveBeenCalledWith('a1', 't1', 'c1');
  });

  it('See what it did on a task opens that check-in at its own address', async () => {
    taskMock.mockResolvedValue({
      ...TASK_DETAIL,
      updates: [
        {
          firedAt: new Date(2026, 9, 22, 10, 2).toISOString(),
          status: 'ok',
          error: null,
          report: { status: 'needs-you', update: '3 open.', reading: null },
          conversationId: 'c1',
        },
      ],
    });
    renderAt('/workspace/tasks/a1/t1');
    await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' });

    // The latest-update card can link too; the entry's link is the one with a
    // time. jsdom reads the time's sr-only span as its own word, so the name
    // comes out as "See what it did , 10:02 AM".
    fireEvent.click(await screen.findByRole('link', { name: /^See what it did\s*,/ }));

    await waitFor(() =>
      expect(window.location.pathname).toBe('/workspace/tasks/a1/t1/checkins/c1'),
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: /^Check-in/ }),
    ).toBeTruthy();
    expect(taskCheckinMock).toHaveBeenCalledWith('a1', 't1', 'c1');
  });

  it('a Tasks row leaves the task’s address behind', async () => {
    tasksMock.mockResolvedValue({
      tasks: [
        {
          agentId: 'a1',
          agentName: 'Quill',
          routineId: 't1',
          name: 'Zero open support tickets',
          enabled: true,
          kind: 'stay-on-top',
          steps: null,
          finishBy: null,
          task: null,
          noRecentUpdate: null,
          doneAt: null,
          canMarkDone: true,
        },
      ],
      unavailableAgents: [],
    });
    renderAt('/workspace/tasks');

    fireEvent.click(await screen.findByRole('link', { name: /Zero open support tickets/ }));

    await waitFor(() => expect(window.location.pathname).toBe('/workspace/tasks/a1/t1'));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' }),
    ).toBeTruthy();
  });

  it('a needs-you row’s Reply opens the task with its reply box focused, once', async () => {
    tasksMock.mockResolvedValue({
      tasks: [
        {
          agentId: 'a1',
          agentName: 'Quill',
          routineId: 't1',
          name: 'Zero open support tickets',
          enabled: true,
          kind: 'stay-on-top',
          steps: null,
          finishBy: null,
          task: {
            status: 'needs-you',
            update: '3 open.',
            ask: 'Draft a reply?',
            reading: null,
            doneClaimed: false,
            reportedAt: new Date(2026, 9, 22, 10, 2).toISOString(),
          },
          noRecentUpdate: null,
          doneAt: null,
          canMarkDone: true,
        },
      ],
      unavailableAgents: [],
    });
    renderAt('/workspace/tasks');

    fireEvent.click(await screen.findByRole('button', { name: 'Reply' }));
    // The same address a plain visit has: the focus is shell memory, never the URL.
    await waitFor(() => expect(window.location.pathname).toBe('/workspace/tasks/a1/t1'));
    const box = await screen.findByRole('textbox', { name: 'Reply to Quill about this task' });
    await waitFor(() => expect(document.activeElement).toBe(box));

    // Back to Tasks and in again by the row's link: a plain visit, so nothing takes focus.
    act(() => {
      window.history.back();
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    fireEvent.click(await screen.findByRole('link', { name: /Zero open support tickets/ }));
    const again = await screen.findByRole('textbox', { name: 'Reply to Quill about this task' });
    expect(document.activeElement).not.toBe(again);
  });

  it('the Tasks row leaves an address behind', async () => {
    renderAt('/workspace');
    await screen.findByRole('heading', { name: 'Today' });

    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));

    await waitFor(() => expect(window.location.pathname).toBe('/workspace/tasks'));
    expect(await screen.findByRole('heading', { name: 'Tasks' })).toBeTruthy();
  });

  it('rewrites bare / to the workspace root without adding history', async () => {
    // App renders the workspace at `/` when the flag is on. One canonical
    // URL per view is the goal — but a PUSH here would put a phantom entry
    // between the visitor and wherever they came from, so this must replace.
    const before = window.history.length;
    renderAt('/');

    await waitFor(() => expect(window.location.pathname).toBe('/workspace'));
    expect(window.history.length).toBe(before);
  });

  it('keeps a query string when it canonicalizes', async () => {
    renderAt('/?ref=email');

    await waitFor(() => expect(window.location.pathname).toBe('/workspace'));
    expect(window.location.search).toBe('?ref=email');
  });

  it('says so honestly when the link names an agent that is not there', async () => {
    // A shared link outlives the agent it names, and a URL is the first way
    // to reach an agent the roster never listed. The panel already has a
    // sentence for this; what is new is that a stranger's link can land on
    // it, so pin that it lands there and not on a blank shell.
    // A real HttpError: toReadOutcome classifies on the CLASS, so a plain
    // Error with a status property lands on 'failed' and the wrong sentence.
    agentMock.mockRejectedValue(
      new HttpError('/api/workspace/agents/a-gone', 404),
    );

    renderAt('/workspace/agents/a-gone');

    expect(
      await screen.findByText(/We could not open this agent/i),
    ).toBeTruthy();
  });

  it('falls back to Today on a path it cannot read', async () => {
    renderAt('/workspace/agents/%E0%A4%A');

    expect(await screen.findByRole('heading', { name: 'Today' })).toBeTruthy();
    await waitFor(() => expect(window.location.pathname).toBe('/workspace'));
  });
});

describe('navigating', () => {
  /**
   * The agent switcher, by role rather than by bare text.
   *
   * "Quill" is not unique on Today: a one-agent roster shows the agent's name
   * in the composer's picker slot too (TASK-250), and the switcher shows it
   * again. The trigger's accessible name ends "Switch agent".
   */
  async function rosterRow() {
    await screen.findByRole('button', { name: /^Quill, .*Switch agent/ });
    return switcherTrigger();
  }

  it('keeps the whole agent name on screen (TASK-436)', async () => {
    /*
      The switcher used to clamp the agent's name to the sidebar's width and
      carry the whole name in `title`. Since S8-1 it wraps the name instead
      (the SidebarMenu composite), so all of it is on screen and nothing
      needs a hover. jsdom has no CSS, so this asserts that the element holding
      the name has the whole name and is not the truncating kind.
    */
    renderAt('/workspace');
    const row = await rosterRow();
    const label = Array.from(row.querySelectorAll('span')).find((s) => s.textContent === 'Quill');
    expect(label).toBeDefined();
    expect(label!.className).toMatch(/ax-break-anywhere/);
    expect(label!.className).not.toMatch(/truncate/);
  });

  it('gives an opened agent an address', async () => {
    renderAt('/workspace');

    await pickAgent('Quill');

    await waitFor(() =>
      expect(window.location.pathname).toBe('/workspace/agents/a-quill'),
    );
  });

  it('still opens the agent from a legacy /files link, with Files one press away', async () => {
    /*
      The rail used to have a Chats tab and a Files tab, and each was a URL.
      Chats moved to the sidebar and the panel is now opened from the chat
      header's icons, but links already shared with /files on the end must
      keep landing on the agent.
    */
    renderAt('/workspace/agents/a-quill/files');

    const files = await screen.findByRole('radio', { name: 'Files' });
    expect(window.location.pathname).toBe('/workspace/agents/a-quill/files');
    fireEvent.click(files);
    expect(await screen.findByRole('complementary', { name: 'Files' })).toBeTruthy();
  });

  it('unwinds in-workspace navigation with Back', async () => {
    renderAt('/workspace');
    await pickAgent('Quill');
    await waitFor(() =>
      expect(window.location.pathname).toBe('/workspace/agents/a-quill'),
    );

    // jsdom moves the URL on back() but does not dispatch popstate for it.
    act(() => {
      window.history.back();
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(await screen.findByRole('heading', { name: 'Today' })).toBeTruthy();
    expect(window.location.pathname).toBe('/workspace');
  });

  it('does not stack a history entry for the view already on screen', async () => {
    renderAt('/workspace');
    await rosterRow();
    const before = window.history.length;

    // The sidebar's Today button, while Today is what is showing.
    fireEvent.click(screen.getByRole('button', { name: /today/i }));

    await waitFor(() => expect(window.location.pathname).toBe('/workspace'));
    expect(window.history.length).toBe(before);
  });
});

describe('agent settings page (TASK-888)', () => {
  /** The detail read, with a thread and a readable rules file. */
  function withRules(body = '- cc Priya') {
    agentMock.mockResolvedValue({
      agent: AGENTS[0]!,
      conversationId: 'c-now',
      thread: [{ kind: 'user', id: 't1', text: 'what is on today' }],
      decisions: { status: 'ok' },
      past: [],
      memory: {
        rules: { status: 'ok', doc: { name: 'Your rules', scope: 'rules', body } },
      },
    });
  }

  function navItem(name: string) {
    return within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole(
      'button',
      { name },
    );
  }

  it('opens the section a deep link names, and that section is selected', async () => {
    renderAt('/workspace/agents/a-quill/settings/model');

    expect(await screen.findByRole('heading', { level: 1, name: 'Quill settings' })).toBeTruthy();
    expect(navItem('Model')).toHaveAttribute('aria-current', 'page');
    expect(navItem('Instructions')).not.toHaveAttribute('aria-current');
    expect(screen.getByText('Using the workspace default')).toBeTruthy();
    // It replaces the chat and the rail rather than sitting beside them.
    expect(screen.queryByRole('complementary', { name: 'Agent details' })).toBeNull();
    expect(window.location.pathname).toBe('/workspace/agents/a-quill/settings/model');
  });

  it('rewrites a bare /settings to the Instructions address without adding history', async () => {
    const before = window.history.length;
    renderAt('/workspace/agents/a-quill/settings');

    expect(await screen.findByRole('heading', { level: 2, name: 'Instructions' })).toBeTruthy();
    expect(window.location.pathname).toBe('/workspace/agents/a-quill/settings/instructions');
    expect(window.history.length).toBe(before);
  });

  it('gives each section its own address as you move through the nav', async () => {
    renderAt('/workspace/agents/a-quill/settings/instructions');
    await screen.findByRole('heading', { level: 1, name: 'Quill settings' });

    fireEvent.click(navItem('Housekeeping'));

    await waitFor(() =>
      expect(window.location.pathname).toBe('/workspace/agents/a-quill/settings/routines'),
    );
    expect(screen.getByRole('link', {name:'Open Tasks'})).toHaveAttribute('href','/workspace/tasks');
    expect(navItem('Housekeeping')).toHaveAttribute('aria-current', 'page');
  });

  /** The sidebar's ⋮ beside the agent switcher → Agent settings. */
  async function openAgentSettings() {
    const menu = await openAgentOptions('Quill');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Agent settings' }));
  }

  it('opens from the agent menu and comes back to the same conversation', async () => {
    withRules();
    renderAt('/workspace/agents/a-quill');
    expect(await screen.findByText('what is on today')).toBeTruthy();
    const reads = agentMock.mock.calls.length;

    await openAgentSettings();

    await waitFor(() =>
      expect(window.location.pathname).toBe('/workspace/agents/a-quill/settings/instructions'),
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Quill settings' })).toBeTruthy();
    expect(screen.getByText('what is on today')).not.toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Back to Quill' }));

    await waitFor(() => expect(window.location.pathname).toBe('/workspace/agents/a-quill'));
    expect(screen.getByText('what is on today')).toBeTruthy();
    // The SAME mounted view came back — a remount would have re-read the agent
    // and opened its newest conversation, not the one that was on screen.
    expect(agentMock.mock.calls.length).toBe(reads);
  });

  it('keeps a chat row\'s menu about the chat — agent settings live on the agent menu', async () => {
    withRules();
    renderAt('/workspace/agents/a-quill');
    const options = await screen.findByRole('button', { name: 'Options for Untitled conversation' });
    fireEvent.pointerDown(options, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Rename' })).toBeTruthy();
    expect(within(menu).queryByRole('menuitem', { name: 'Agent settings' })).toBeNull();
  });

  it.each(['uploaded', 'pending'] as const)('preserves a %s attachment draft through Settings', async (state) => {
    withRules();
    const result: AttachmentUploadResult = {
      attachmentId: 'att-settings', displayName: 'notes.txt', mediaType: 'text/plain',
      sizeBytes: 5, expiresAt: '2026-10-09T00:00:00.000Z',
    };
    let finishUpload: (value: AttachmentUploadResult) => void = () => {};
    const pendingUpload = new Promise<AttachmentUploadResult>((resolve) => { finishUpload = resolve; });
    vi.mocked(uploadAttachment).mockReturnValue(state === 'uploaded' ? Promise.resolve(result) : pendingUpload);
    const { container } = renderAt('/workspace/agents/a-quill');
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'Please read this file' } });
    const picker = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(picker).not.toBeNull();
    fireEvent.change(picker!, { target: { files: [new File(['notes'], 'notes.txt', { type: 'text/plain' })] } });
    if (state === 'uploaded') await screen.findByText('Ready to send');
    await openAgentSettings();
    await screen.findByRole('button', { name: 'Back to Quill' });
    if (state === 'pending') await act(async () => { finishUpload(result); });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Quill' }));
    expect(screen.getByPlaceholderText('Message Quill')).toHaveValue('Please read this file');
    expect(screen.getByTitle('notes.txt')).toBeVisible();
    expect(screen.getByText('Ready to send')).toBeVisible();
    expect(uploadAttachment).toHaveBeenCalledTimes(1);
  });

  it('refreshes the skipped-connector warning after returning from Settings', async () => {
    withRules();
    const read = { connectors: [], shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true };
    vi.mocked(workspaceApi.connectors).mockResolvedValue({
      ...read,
      connectors: [{ id: 'gmail', name: 'Gmail', source: 'attached', editable: false,
        health: 'needs-sign-in', setup: 'sign-in', removable: true }],
    });
    renderAt('/workspace/agents/a-quill');
    const sentence = 'Gmail isn’t signed in yet, so it’s off for this chat.';
    await screen.findByText(sentence);
    await openAgentSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Connectors' }));
    // A sign-in or removal in Settings changes the next authoritative read.
    vi.mocked(workspaceApi.connectors).mockResolvedValue(read);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Quill' }));
    await waitFor(() => expect(screen.queryByText(sentence)).toBeNull());
  });

  it('loads, edits and saves the rules from Instructions', async () => {
    withRules('- cc Priya');
    const show = vi.spyOn(toast, 'show').mockReturnValue(undefined as never);
    saveRulesMock.mockResolvedValue({ body: '- cc Priya\n- no weekends\n' } as never);
    renderAt('/workspace/agents/a-quill/settings/instructions');

    const box = await screen.findByRole('textbox', { name: 'Instructions for Quill' });
    expect(box).toHaveValue('- cc Priya');
    expect(screen.getByText('Kept word for word. Quill reads them before every run.')).toBeTruthy();

    fireEvent.change(box, { target: { value: '- cc Priya\n- no weekends' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(saveRulesMock).toHaveBeenCalledWith('a-quill', '- cc Priya\n- no weekends'),
    );
    await waitFor(() => expect(show).toHaveBeenLastCalledWith({ title: 'Instructions saved' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
    expect(screen.queryByText('Saved.')).toBeNull();
    show.mockRestore();
  });

  it('canonicalizes a legacy Memory link into settings without a rail Memory tab', async () => {
    withRules('- cc Priya');
    renderAt('/workspace/agents/a-quill/memory');
    await screen.findByRole('heading', { level: 2, name: 'Memory' });
    expect(window.location.pathname).toBe('/workspace/agents/a-quill/settings/memory');
    expect(screen.queryByRole('tab', { name: 'Memory' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /Instructions/u })).toBeNull();
  });

  it('a topic of the Memory page has an address, there and back', async () => {
    vi.mocked(workspaceApi.readMemoryPages).mockResolvedValue(COMPANY);
    agentMock.mockResolvedValue({
      agent: AGENTS[0]!,
      conversationId: null,
      thread: [],
      decisions: { status: 'ok' },
      past: [],
      memory: { rules: { status: 'unavailable', doc: null }, factsAvailable: true },
    });
    renderAt('/workspace/agents/a-quill/settings/memory');
    fireEvent.click(await screen.findByRole('button', { name: 'Customers and partners' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Customers and partners' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/workspace/agents/a-quill/settings/memory/customers');
    fireEvent.click(screen.getByRole('button', { name: 'Back to Memory' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Memory' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/workspace/agents/a-quill/settings/memory');
    expect(workspaceApi.readMemoryPages).toHaveBeenCalledTimes(1);
  });
});


describe('a settings address for an agent you only use (TASK-1247)', () => {
  it('lands in the chat by REPLACING the history entry, so Back is not a trap', async () => {
    agentMock.mockResolvedValue({
      agent: { ...AGENTS[0]!, access: 'audience' as const },
      conversationId: null,
      thread: [],
      decisions: { status: 'ok' },
      past: [],
      memory: { rules: { status: 'unavailable', doc: null } },
    });
    window.history.replaceState(null, '', '/workspace/agents/a-quill/settings/connectors');
    const before = window.history.length;
    renderAt('/workspace/agents/a-quill/settings/connectors');

    await waitFor(() => expect(window.location.pathname).toBe('/workspace/agents/a-quill'));
    expect(window.history.length).toBe(before);
    expect(screen.queryByRole('heading', { level: 1, name: 'Quill settings' })).toBeNull();
  });
});

describe('Connectors settings migration (TASK-889)', () => {
  it.each(['connectors', 'rules'])('replaces a legacy %s URL with the settings section', async (tab) => {
    window.history.replaceState(null, '', `/workspace/agents/a-quill/${tab}`);
    const before = window.history.length;
    renderAt(`/workspace/agents/a-quill/${tab}`);

    expect(await screen.findByRole('heading', { level: 1, name: 'Quill settings' })).toBeVisible();
    expect(window.location.pathname).toBe('/workspace/agents/a-quill/settings/connectors');
    expect(window.history.length).toBe(before);
    expect(screen.queryByRole('tab', { name: 'Connectors' })).toBeNull();
  });

  it.each([false, true])('Open Connectors opens its settings content with compact=%s', async (compact) => {
    if (compact) setViewport(true);
    vi.mocked(workspaceApi.connectors).mockResolvedValue({
      connectors: [{ id: 'gmail', name: 'Gmail', source: 'attached', editable: false,
        health: 'needs-sign-in', setup: 'sign-in', removable: true }],
      shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true,
    });
    renderAt('/workspace/agents/a-quill');
    await screen.findByRole('button', { name: 'Open Connectors' });
    if (compact) {
      // Below md the agent menu lives in the nav sheet, behind the hamburger.
      fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
      const menu = await openAgentOptions('Quill');
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Agent settings' }));
      expect(await screen.findByRole('heading', { level: 1, name: 'Quill settings' })).toBeVisible();
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Back to Quill' }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Open Connectors' }));

    await waitFor(() => expect(window.location.pathname).toBe('/workspace/agents/a-quill/settings/connectors'));
    expect(await screen.findByRole('button', { name: 'Add connector' })).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'Files' })).toBeNull();
    // The mobile generic-settings index is not the destination of a named link.
    expect(screen.getByRole('heading', { level: 1, name: 'Quill settings' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Connectors' })).toBeVisible();
  });
});


describe('one tasks read (TASK-933)', () => {
  it('reads tasks once at mount, whichever page it lands on', async () => {
    renderAt('/workspace/agents/a-quill');
    await screen.findByRole('radio', { name: 'Files' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(1));
  });

  it('reads again on entering Tasks or Today, never on entering an agent', async () => {
    renderAt('/workspace');
    await screen.findByRole('heading', { name: 'Today' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    await screen.findByRole('heading', { name: 'Tasks' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(2));

    await pickAgent('Quill');
    await waitFor(() =>
      expect(window.location.pathname).toBe('/workspace/agents/a-quill'),
    );
    await screen.findByRole('radio', { name: 'Files' });
    expect(tasksMock).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: /^Today/ }));
    await screen.findByRole('heading', { name: 'Today' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(3));
  });

  it('entering Tasks while the tasks read is running joins it, and its answer lands (TASK-933 review)', async () => {
    let land!: (page: Awaited<ReturnType<typeof workspaceApi.tasks>>) => void;
    tasksMock.mockReturnValueOnce(new Promise((res) => (land = res)));
    renderAt('/workspace');
    await screen.findByRole('heading', { name: 'Today' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    await screen.findByRole('heading', { name: 'Tasks' });
    fireEvent.click(screen.getByRole('button', { name: /^Today/ }));
    await screen.findByRole('heading', { name: 'Today' });
    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    await screen.findByRole('heading', { name: 'Tasks' });
    expect(tasksMock).toHaveBeenCalledTimes(1);

    await act(async () =>
      land({
        tasks: [
          {
            agentId: 'a-quill',
            agentName: 'Quill',
            routineId: 't1',
            name: 'Zero open support tickets',
            enabled: true,
            kind: 'stay-on-top',
            steps: null,
            finishBy: null,
            task: null,
            noRecentUpdate: null,
            doneAt: null,
            canMarkDone: true,
          },
        ],
        unavailableAgents: [],
      }),
    );
    expect(await screen.findByText('Zero open support tickets')).toBeTruthy();
    expect(tasksMock).toHaveBeenCalledTimes(1);
  });

  // A read started before a reply, pause or resume on the task page may
  // predate it, so coming back from the task page starts a fresh read rather
  // than joining that one, and the fresh answer wins even if the old one lands
  // after it.
  it('coming back to Tasks from a task page reads afresh, and the older read can’t overwrite it (TASK-933 review)', async () => {
    const taskRow = (name: string) => ({
      agentId: 'a1',
      agentName: 'Quill',
      routineId: 't1',
      name,
      enabled: true,
      kind: 'stay-on-top' as const,
      steps: null,
      finishBy: null,
      task: null,
      noRecentUpdate: null,
      doneAt: null,
      canMarkDone: true,
    });
    let landStale!: (page: Awaited<ReturnType<typeof workspaceApi.tasks>>) => void;
    tasksMock
      .mockResolvedValueOnce({ tasks: [taskRow('Zero open support tickets')], unavailableAgents: [] })
      .mockReturnValueOnce(new Promise((res) => (landStale = res)))
      .mockResolvedValueOnce({ tasks: [taskRow('Fresh after the reply')], unavailableAgents: [] });
    renderAt('/workspace');
    await screen.findByRole('heading', { name: 'Today' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    await screen.findByRole('heading', { name: 'Tasks' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(2));

    fireEvent.click(await screen.findByRole('link', { name: /Zero open support tickets/ }));
    await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' });

    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    await screen.findByRole('heading', { name: 'Tasks' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(3));
    expect(await screen.findByRole('link', { name: /Fresh after the reply/ })).toBeTruthy();

    await act(async () => landStale({ tasks: [taskRow('Stale from before')], unavailableAgents: [] }));
    expect(screen.getByRole('link', { name: /Fresh after the reply/ })).toBeTruthy();
    expect(screen.queryByText('Stale from before')).toBeNull();
    expect(tasksMock).toHaveBeenCalledTimes(3);
  });

  // The reload rule must survive a hop: the task page's writes postdate a read
  // started before them, however many pages sit between that page and the next
  // Today or Tasks. Activity is the hop because it writes no task rows itself.
  it('a hop through Activity still reads afresh on the way back to Tasks (TASK-933 review)', async () => {
    renderAt('/workspace');
    await screen.findByRole('heading', { name: 'Today' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(1));

    // Entering Tasks starts a read that never answers.
    tasksMock.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    await screen.findByRole('heading', { name: 'Tasks' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(2));

    // Task page → Activity → Tasks, that read still held.
    act(() => {
      window.history.pushState(null, '', '/workspace/tasks/a1/t1');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' });
    act(() => {
      window.history.pushState(null, '', '/workspace/agents/a-quill/files');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { level: 1, name: 'Zero open support tickets' })).toBeNull(),
    );
    expect(tasksMock).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    await screen.findByRole('heading', { name: 'Tasks' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(3));
  });

  // The check-in arm: a check-in page's decisions also write task rows. Drop
  // `task-checkin` from the shell's rule and this goes back to joining the
  // held read (one call), which is what fails here.
  it('coming back to Tasks from a check-in page reads afresh (TASK-933 review)', async () => {
    tasksMock.mockReturnValueOnce(new Promise(() => {}));
    renderAt('/workspace/tasks');
    await screen.findByRole('heading', { name: 'Tasks' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(1));

    act(() => {
      window.history.pushState(null, '', '/workspace/tasks/a1/t1/checkins/c1');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(taskCheckinMock).toHaveBeenCalledWith('a1', 't1', 'c1'));
    expect(tasksMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    await screen.findByRole('heading', { name: 'Tasks' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(2));
  });

  // Every page that can write task rows arms the reload. Drop a kind from the
  // shell's rule and the matching case goes back to joining the held read
  // (one call).
  it.each([
    ['an agent’s settings (the routine editor)', '/workspace/agents/a-quill/settings/routines'],
    ['an agent’s page (its chat approves routine changes)', '/workspace/agents/a-quill'],
  ])('coming back to Tasks from %s reads afresh (TASK-933 review)', async (_name, path) => {
    tasksMock.mockReturnValueOnce(new Promise(() => {}));
    renderAt('/workspace/tasks');
    await screen.findByRole('heading', { name: 'Tasks' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(1));

    act(() => {
      window.history.pushState(null, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Tasks' })).toBeNull());
    expect(tasksMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    await screen.findByRole('heading', { name: 'Tasks' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(2));
  });

  // Arming counts the page the app opened on: arm only after a route change
  // and this goes back to joining the held mount read (one call).
  it('opening the app on a task page arms the reload for the first trip to Tasks (TASK-933 review)', async () => {
    tasksMock.mockReturnValueOnce(new Promise(() => {}));
    renderAt('/workspace/tasks/a1/t1');
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole('button', { name: 'Tasks' }));
    await screen.findByRole('heading', { name: 'Tasks' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(2));
  });

  // A reload spends the arming: after it, hops between Today, Tasks and
  // Activity join the read in flight again. Keep the arming after a reload and
  // every later entry restarts the read (4 calls); let Activity arm and the
  // trip to Today restarts it (3 calls).
  it('a reload spends the arming, so later hops join the read again (TASK-933 review)', async () => {
    // Every read is held, so a join stays put and only a reload adds a call.
    tasksMock.mockReturnValue(new Promise(() => {}));
    renderAt('/workspace/agents/a-quill');
    await screen.findByRole('radio', { name: 'Files' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(1));

    // Opening on an agent's page armed the reload: the trip to Tasks reads afresh.
    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    await screen.findByRole('heading', { name: 'Tasks' });
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(2));

    act(() => {
      window.history.pushState(null, '', '/workspace/tasks');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await screen.findByRole('heading', { name: 'Tasks' });
    fireEvent.click(screen.getByRole('button', { name: /^Today/ }));
    await screen.findByRole('heading', { name: 'Today' });
    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    await screen.findByRole('heading', { name: 'Tasks' });
    expect(tasksMock).toHaveBeenCalledTimes(2);
  });

  it('the badge counts a task that needs you on an agent’s page too (TASK-933)', async () => {
    tasksMock.mockResolvedValue({
      tasks: [
        {
          agentId: 'a-quill',
          agentName: 'Quill',
          routineId: 't1',
          name: 'Zero open support tickets',
          enabled: true,
          kind: 'stay-on-top',
          steps: null,
          finishBy: null,
          task: {
            status: 'needs-you',
            update: 'Two tickets are still open.',
            ask: 'Want me to draft a reply to #4410?',
            reading: null,
            doneClaimed: false,
            reportedAt: '2026-10-23T10:00:00.000Z',
          },
          noRecentUpdate: null,
          doneAt: null,
          canMarkDone: true,
        },
      ],
      unavailableAgents: [],
    });
    renderAt('/workspace/agents/a-quill');
    await screen.findByRole('radio', { name: 'Files' });

    // Today isn't mounted here, so only the shell's own count can say 1.
    await waitFor(() =>
      expect(
        within(screen.getByRole('button', { name: /^Today/ })).queryByText(/^\d+$/)?.textContent,
      ).toBe('1'),
    );
  });
});

describe('Duplicate opens a paused copy (TASK-953)', () => {
  const COPY_LINE = 'This is a paused copy. Change what you need, then press Resume.';
  const COPY: TaskDetail = {
    ...TASK_DETAIL,
    name: 'Copy of Zero open support tickets',
    enabled: false,
    revision: 'rev-copy',
    nextCheckAt: null,
  };

  /** The source answers as itself, the copy as a paused copy. */
  function answerByTask() {
    taskMock.mockImplementation(async (_agentId: string, routineId: string) =>
      routineId === 't2' ? COPY : TASK_DETAIL,
    );
    duplicateMock.mockResolvedValue({ routineId: 't2' });
  }

  async function duplicateFromSource() {
    const view = renderAt('/workspace/tasks/a1/t1');
    await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' });
    const trigger = screen.getByRole('button', { name: 'More actions' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    await screen.findByRole('heading', { level: 1, name: 'Copy of Zero open support tickets' });
    return view;
  }

  it('Duplicate opens the copy at its own address, which says once that it’s a paused copy', async () => {
    answerByTask();
    await duplicateFromSource();
    expect(window.location.pathname).toBe('/workspace/tasks/a1/t2');
    expect(duplicateMock).toHaveBeenCalledWith('a1', 't1', { requestId: expect.any(String) });
    expect(screen.getByText(COPY_LINE)).toBeInTheDocument();
  });

  it('the line doesn’t come back after Back and Forward, or on opening the copy’s address again', async () => {
    answerByTask();
    const view = await duplicateFromSource();

    act(() => {
      window.history.back();
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' });
    expect(window.location.pathname).toBe('/workspace/tasks/a1/t1');

    act(() => {
      window.history.forward();
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await screen.findByRole('heading', { level: 1, name: 'Copy of Zero open support tickets' });
    expect(screen.queryByText(COPY_LINE)).toBeNull();

    // A reload: the same address, mounted fresh.
    view.unmount();
    renderAt('/workspace/tasks/a1/t2');
    await screen.findByRole('heading', { level: 1, name: 'Copy of Zero open support tickets' });
    expect(screen.queryByText(COPY_LINE)).toBeNull();
  });

  it('someone who left while the copy was being made stays where they went', async () => {
    answerByTask();
    let resolve!: (copy: { routineId: string }) => void;
    duplicateMock.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    renderAt('/workspace/tasks/a1/t1');
    await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' });
    const trigger = screen.getByRole('button', { name: 'More actions' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    await waitFor(() => expect(duplicateMock).toHaveBeenCalledTimes(1));

    act(() => {
      window.history.pushState(null, '', '/workspace');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { level: 1, name: 'Zero open support tickets' })).toBeNull(),
    );

    await act(async () => resolve({ routineId: 't2' }));
    expect(window.location.pathname).toBe('/workspace');
    expect(screen.queryByRole('heading', { level: 1, name: 'Copy of Zero open support tickets' })).toBeNull();
  });

  it('someone who left for Tasks gets a fresh list read once the copy is saved', async () => {
    answerByTask();
    let resolve!: (copy: { routineId: string }) => void;
    duplicateMock.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    renderAt('/workspace/tasks/a1/t1');
    await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' });
    const trigger = screen.getByRole('button', { name: 'More actions' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    await waitFor(() => expect(duplicateMock).toHaveBeenCalledTimes(1));

    act(() => {
      window.history.pushState(null, '', '/workspace/tasks');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    // Entering Tasks read the list, before the copy was saved.
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(2));

    await act(async () => resolve({ routineId: 't2' }));
    await waitFor(() => expect(tasksMock).toHaveBeenCalledTimes(3));
    expect(window.location.pathname).toBe('/workspace/tasks');
  });
});
