/**
 * The workspace's create-an-agent door, and the kickoff that survives it
 * (TASK-249).
 *
 * `WorkspaceSidebar` renders a "New agent…" row only when `onCreateAgent` is
 * supplied — same prop-gated shape, and the same reason, as the Settings
 * entry `WorkspaceSettingsRoute.test.tsx` pins. These tests pin the thread
 * shell → sidebar → click, not the existence of a prop: a test that only
 * checked the prop would pass on a rail that accepted the callback and
 * dropped it.
 *
 * The other half of the card is the kickoff: a freshly-bootstrapped agent
 * gets a first message sent FOR it, through `WorkspaceShell`'s own
 * `startTurn` (not `bootstrapKickoff`, which only the chat runtime can
 * reach — see `lib/bootstrap-kickoff.ts`'s header). A failed kickoff must
 * still land the reader on the agent, and must say something went wrong
 * rather than staying quiet about it.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { workspaceApi } from '@/lib/workspace-api';
import { UserProvider } from '@/lib/user-context';
import { toast } from '@project-ax/ui';
import { KICKOFF_TEXT } from '@/lib/bootstrap-kickoff';
import { HttpError } from '@/lib/http';
import { WorkspaceShell, type WorkspaceShellProps } from '../WorkspaceShell';
import { rail as railFixture } from './rail-fixture';
import { chooseNewAgent } from './sidebar-helpers';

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
      approveDecision: vi.fn(),
      dismissDecision: vi.fn(),
      undoDecision: vi.fn(),
      // TASK-373 — the shell's mount read-back; nothing here raises a grant.
      grants: vi.fn(async () => ({ grants: [] })),
      // TASK-933: the shell reads tasks at mount (Today, the badge, Tasks); nothing here has one.
      tasks: vi.fn(async () => ({ tasks: [], unavailableAgents: [] })),
      rail: vi.fn(async () => railFixture()),
      revokeGrant: vi.fn(),
      sendMessage: vi.fn(),
      // `AgentView` streams the kickoff reply once it mounts; a no-op
      // resolve is enough — these tests assert on the send and the route,
      // not on how the reply renders.
      streamReply: vi.fn(async () => {}),
    },
  };
});

const boardMock = vi.mocked(workspaceApi.board);
const decisionsMock = vi.mocked(workspaceApi.decisions);
const agentMock = vi.mocked(workspaceApi.agent);
const sendMessageMock = vi.mocked(workspaceApi.sendMessage);

const user = {
  id: 'u1',
  email: 'u@example.com',
  name: 'Uma',
  role: 'user' as const,
};

/** Enough of `AgentDetail` for `AgentView` to mount without throwing. */
function agentDetailFixture(id: string) {
  return {
    agent: {
      id,
      name: 'New agent',
      state: 'resting' as const,
      now: null,
      counter: null,
      startedAt: null,
      stoppedReason: null,
    },
    conversationId: 'c1',
    thread: [],
    decisions: { status: 'ok' as const },
    past: [],
    memory: {
      rules: { status: 'unavailable' as const, doc: null },
    },
  };
}

beforeEach(() => {
  window.history.replaceState(null, '', '/workspace');
  boardMock.mockReset();
  boardMock.mockResolvedValue({ agents: [] });
  decisionsMock.mockReset();
  decisionsMock.mockResolvedValue({ decisions: [] });
  agentMock.mockReset();
  agentMock.mockResolvedValue(agentDetailFixture('a-new'));
  sendMessageMock.mockReset();
  // Spy rather than mock the implementation, so the real store still
  // updates (nothing here reads it back) — restored below so the call
  // count from one test can never leak into the next.
  vi.spyOn(toast, 'show');
});

afterEach(() => {
  vi.restoreAllMocks();
  toast.dismissAll();
});

function renderShell(props: WorkspaceShellProps = {}) {
  return render(
    <UserProvider value={user}>
      <WorkspaceShell {...props} />
    </UserProvider>,
  );
}

describe('workspace create-agent door', () => {
  /**
   * VACUITY: against unfixed code (no `onCreateAgent` prop on
   * `WorkspaceShell`, so it is never threaded to the sidebar), the "New
   * agent…" row never renders, `screen.findByRole` for it times out, and this
   * test goes red. It only goes green once the shell actually forwards the
   * callback through to the sidebar's click handler.
   */
  it('the "New agent…" row reaches the app, through the sidebar', async () => {
    const onCreateAgent = vi.fn();
    renderShell({ onCreateAgent });

    // No agents yet, so the switcher's place holds its one available action.
    const row = await screen.findByRole('button', { name: 'Create your first agent' });
    fireEvent.click(row);

    await waitFor(() => expect(onCreateAgent).toHaveBeenCalledTimes(1));
  });

  /**
   * Vacuity guard for the test above — passes BY DESIGN whether or not
   * `onCreateAgent` is wired through `WorkspaceShell`, because the row is
   * deliberately prop-gated in `WorkspaceSidebar` and this simply confirms
   * that gating. It is the inverse of `WorkspaceSettingsRoute.test.tsx`'s
   * guard, whose entry renders unconditionally: here, the absence IS the
   * correct behavior, so this test's job is to prove test 1 was actually
   * exercising the wiring rather than a row that shows up regardless.
   */
  it('with agents, "New agent" is the switcher menu\'s last item and reaches the app', async () => {
    // Not named "New agent": the item for that agent would share the name of the create item.
    boardMock.mockResolvedValue({ agents: [{ ...agentDetailFixture('a-quill').agent, name: 'Quill' }] });
    const onCreateAgent = vi.fn();
    renderShell({ onCreateAgent });

    await chooseNewAgent();

    await waitFor(() => expect(onCreateAgent).toHaveBeenCalledTimes(1));
  });

  it('with no onCreateAgent, the row is absent', async () => {
    renderShell();
    await screen.findByRole('heading', { name: 'Today' });
    expect(
      screen.queryByRole('button', { name: /New agent|first agent/ }),
    ).not.toBeInTheDocument();
  });

  /**
   * VACUITY: against unfixed code there is no `kickoffAgentId` prop on
   * `WorkspaceShell` and no effect to consume it, so `sendMessage` is never
   * called, the URL never moves, and `onKickoffConsumed` never fires. This
   * test goes red until the effect exists and actually sends through
   * `startTurn`.
   */
  it('a kickoffAgentId sends the bootstrap kickoff and opens the agent', async () => {
    sendMessageMock.mockResolvedValue({ reqId: 'r1', conversationId: 'c1' });
    const onKickoffConsumed = vi.fn();
    const { rerender } = renderShell({
      kickoffAgentId: 'a-new',
      onKickoffConsumed,
    });

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
    expect(sendMessageMock).toHaveBeenCalledWith({
      agentId: 'a-new',
      conversationId: null,
      text: KICKOFF_TEXT,
    });
    await waitFor(() =>
      expect(window.location.pathname).toBe('/workspace/agents/a-new'),
    );
    expect(onKickoffConsumed).toHaveBeenCalledTimes(1);

    // A re-render with the SAME kickoffAgentId must not resend it.
    rerender(
      <UserProvider value={user}>
        <WorkspaceShell
          kickoffAgentId="a-new"
          onKickoffConsumed={onKickoffConsumed}
        />
      </UserProvider>,
    );
    await waitFor(() => {
      // Give any errant re-fire a chance to land before asserting it didn't.
      expect(sendMessageMock).toHaveBeenCalledTimes(1);
    });
    expect(onKickoffConsumed).toHaveBeenCalledTimes(1);
  });

  /**
   * TASK-689 — the kickoff is the agent's opening, not something the person
   * said, so its sentence must never be drawn as their bubble. This is the
   * whole seam, end to end, with the real `AgentView` mounted: the shell sends
   * the kickoff, marks it hidden, and the agent's greeting is the first thing
   * on screen.
   *
   * VACUITY: against the code before TASK-689 the shell hands `AgentView` a
   * plain pending reply, which draws the kickoff sentence as a user bubble —
   * `queryByText(KICKOFF_TEXT)` finds it and this goes red.
   */
  it('(TASK-689) sends the kickoff hidden: the reply streams, the sentence is never drawn', async () => {
    sendMessageMock.mockResolvedValue({ reqId: 'r1', conversationId: 'c1' });
    vi.mocked(workspaceApi.streamReply).mockImplementationOnce(async (_r, h) => {
      h.onText?.('Hey — I just came online.');
      await new Promise(() => {}); // still streaming
    });

    renderShell({ kickoffAgentId: 'a-new' });

    expect(await screen.findByText('Hey — I just came online.')).toBeInTheDocument();
    expect(screen.queryByText(KICKOFF_TEXT)).not.toBeInTheDocument();
  });

  /**
   * VACUITY: against unfixed code, same as above — no effect exists at all,
   * so a rejecting `sendMessage` cannot be observed either way, `pathname`
   * never changes, and no toast is raised. This test goes red until the
   * effect both sends AND handles the rejection by navigating anyway and
   * surfacing a toast.
   */
  it('a failed kickoff still opens the agent, and raises a toast', async () => {
    sendMessageMock.mockRejectedValue(new Error('boom'));
    renderShell({ kickoffAgentId: 'a-new' });

    await waitFor(() =>
      expect(window.location.pathname).toBe('/workspace/agents/a-new'),
    );
    await waitFor(() => expect(toast.show).toHaveBeenCalledTimes(1));
    expect(toast.show).toHaveBeenCalledWith(expect.objectContaining({ tone: 'danger' }));
  });

  /**
   * TASK-695 — the toast tells the PERSON; nothing told an operator. A failed
   * kickoff now leaves the same console breadcrumb `AgentView.send` does, so
   * someone debugging a real "agent never said hello" has a line to start from.
   */
  it('a failed kickoff also leaves an operator breadcrumb in the console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    sendMessageMock.mockRejectedValue(new HttpError('/api/chat/messages', 503));
    renderShell({ kickoffAgentId: 'a-new' });

    await waitFor(() => expect(toast.show).toHaveBeenCalledTimes(1));
    expect(warn).toHaveBeenCalledWith('[workspace-kickoff] /api/chat/messages → 503');
  });

  /**
   * TASK-547 — `onKickoffRouted` is the "the route has moved" signal `App.tsx`
   * re-arms a finished create's focus restore on. It must fire AFTER the send
   * has settled, not when the kickoff starts: a send slower than the restore
   * window is exactly the case it exists for.
   *
   * VACUITY: against unfixed code there is no `onKickoffRouted` prop, so it is
   * never called and both `toHaveBeenCalledWith` assertions fail. The
   * "not before the send settles" assertion is what separates it from a call
   * made up front next to `onKickoffConsumed`.
   */
  it('fires onKickoffRouted with the id once the send has moved the route', async () => {
    let settle!: (v: { reqId: string; conversationId: string }) => void;
    sendMessageMock.mockImplementation(
      () =>
        new Promise((r) => {
          settle = r;
        }),
    );
    const onKickoffRouted = vi.fn();
    renderShell({ kickoffAgentId: 'a-new', onKickoffRouted });

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
    expect(onKickoffRouted).not.toHaveBeenCalled();

    settle({ reqId: 'r1', conversationId: 'c1' });
    await waitFor(() => expect(onKickoffRouted).toHaveBeenCalledWith('a-new'));
    expect(onKickoffRouted).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/workspace/agents/a-new');
  });

  it('fires onKickoffRouted on a failed kickoff too — the route still moves', async () => {
    sendMessageMock.mockRejectedValue(new Error('boom'));
    const onKickoffRouted = vi.fn();
    renderShell({ kickoffAgentId: 'a-new', onKickoffRouted });

    await waitFor(() => expect(onKickoffRouted).toHaveBeenCalledWith('a-new'));
    expect(onKickoffRouted).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/workspace/agents/a-new');
  });

  /**
   * The SECOND passes-either-way guard in this file, and it is declared as one
   * (review finding: the file's vacuity accounting had named only the row
   * one). It is red on neither the unfixed code — where no effect exists — nor
   * the fixed code, where `if (!kickoffAgentId) return` handles it. Its job is
   * the same as the row guard's: it makes the positive kickoff test above mean
   * something, by ruling out a shell that greets whatever it is handed. A
   * surface that sends an unasked-for message to an agent would be worse than
   * one that sends none.
   */
  it('with no kickoffAgentId, sendMessage is never called', async () => {
    renderShell();
    await screen.findByRole('heading', { name: 'Today' });
    expect(sendMessageMock).not.toHaveBeenCalled();
  });
});
