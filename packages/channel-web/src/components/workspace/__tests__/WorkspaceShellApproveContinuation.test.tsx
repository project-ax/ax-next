/**
 * TASK-542 — approving a hold in the agent's thread streams the continuation.
 *
 * An approval delivered to a warm agent starts a NEW turn server-side, and the
 * approve response names it: `{ path: 'agent-executes', streamReqId }`. The
 * TASK-358 walk measured the workspace thread never opening that stream — the
 * agent's answer existed on the server ~20s after approve and was not on
 * screen at 40, 58 or 63s; it appeared only after an unrelated send. Chat had
 * this since TASK-278; `WorkspaceShell` called `useDecisionQueue()` with no
 * `onDecisionApproved`, so the id went nowhere.
 *
 * Driven through the REAL shell, queue and `AgentView`, with only the wire
 * mocked, so the wiring itself is what is under test — a harness that wired
 * the hook for us would pass on the unfixed shell.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import {
  workspaceApi,
  type AgentDetail,
  type StreamHandlers,
  type ThreadMessage,
} from '@/lib/workspace-api';
import { UserProvider } from '@/lib/user-context';
import { resetDraftsForTest } from '@/lib/workspace-draft-store';
import { continuationActions } from '@/lib/continuation-actions';
import { WorkspaceShell } from '../WorkspaceShell';
import { rail as railFixture } from './rail-fixture';
import { decisionFixture, resolvedFixture } from './decision-fixture';
import { cardLanding } from './decision-landing';

vi.mock('@/lib/skills-api', async (original) => ({ ...(await original<object>()), readSkillOffers: async () => [] }));
vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      board: vi.fn(),
      agent: vi.fn(),
      route: vi.fn(),
      decisions: vi.fn(),
      conversationDecisions: vi.fn(async () => ({decisions: []})),
      decision: vi.fn(),
      approveDecision: vi.fn(),
      dismissDecision: vi.fn(),
      undoDecision: vi.fn(),
      grants: vi.fn(async () => ({ grants: [] })),
      // TASK-933: the shell reads tasks at mount (Today, the badge, Tasks); nothing here has one.
      tasks: vi.fn(async () => ({ tasks: [], unavailableAgents: [] })),
      rail: vi.fn(async () => railFixture()),
      revokeGrant: vi.fn(),
      sendMessage: vi.fn(),
      streamReply: vi.fn(),
    },
  };
});

const boardMock = vi.mocked(workspaceApi.board);
const agentMock = vi.mocked(workspaceApi.agent);
const decisionsMock = vi.mocked(workspaceApi.decisions);
const decisionMock = vi.mocked(workspaceApi.decision);
const approveMock = vi.mocked(workspaceApi.approveDecision);
const undoMock = vi.mocked(workspaceApi.undoDecision);
const streamMock = vi.mocked(workspaceApi.streamReply);

const user = { id: 'u1', email: 'u@example.com', name: 'Uma', role: 'user' as const };

const QUILL = {
  id: 'scheduler',
  name: 'Quill',
  state: 'resting' as const,
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

const open = decisionFixture(); // agent `scheduler`, conversation `c1`
const pointer: ThreadMessage = { kind: 'approval', id: `decision-${open.id}`, decisionId: open.id };
const asked: ThreadMessage = { kind: 'user', id: 't1', text: 'move my 1:1' };
const CONTINUATION = 'Approved and done! Your 1:1 is on Thursday.';

function detail(thread: ThreadMessage[], conversationId = 'c1'): AgentDetail {
  return {
    agent: QUILL,
    conversationId,
    thread,
    decisions: { status: 'ok' },
    past: [],
    memory: {
      rules: { status: 'unavailable', doc: null },
    },
  };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

function renderAt(path: string) {
  window.history.replaceState(null, '', path);
  return render(
    <UserProvider value={user}>
      <WorkspaceShell />
    </UserProvider>,
  );
}

function answerApprove(
  streamReqId: string | null,
  over: Partial<typeof open> = {},
  pendingUntil: string | null = null,
) {
  approveMock.mockResolvedValue({
    decision: resolvedFixture('executed', { pendingUntil, ...over }),
    executed: false,
    path: 'agent-executes',
    error: null,
    pendingUntil,
    streamReqId,
  });
}

/** The handlers the view handed `streamReply` for `reqId`, or undefined. */
function handlersFor(reqId: string): StreamHandlers | undefined {
  const call = streamMock.mock.calls.find(([id]) => id === reqId);
  return call?.[1];
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  continuationActions.reset();
  boardMock.mockReset();
  boardMock.mockResolvedValue({ agents: [QUILL] });
  agentMock.mockReset();
  agentMock.mockResolvedValue(detail([asked, pointer]));
  decisionsMock.mockReset();
  decisionsMock.mockResolvedValue({ decisions: [open] });
  decisionMock.mockReset();
  decisionMock.mockImplementation(async (id: string) => ({
    decision: resolvedFixture('executed', { id }),
  }));
  approveMock.mockReset();
  undoMock.mockReset();
  streamMock.mockReset();
  // Held open until the test drives it, like a real long-running turn.
  streamMock.mockImplementation(() => new Promise<void>(() => undefined));
  resetDraftsForTest();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  resetDraftsForTest();
  continuationActions.reset();
});

describe('approve in the agent thread → the continuation streams live (TASK-542)', () => {
  it('opens the returned stream, renders it below the receipt, and keeps focus on the receipt', async () => {
    renderAt('/workspace/agents/scheduler');
    const yes = await screen.findByRole('button', { name: open.primaryLabel });

    answerApprove('req-cont-1');
    yes.focus();
    fireEvent.click(yes);
    await settle();

    // THE BUG: on main nothing ever asks for this stream.
    expect(streamMock).toHaveBeenCalledWith('req-cont-1', expect.anything());
    const handlers = handlersFor('req-cont-1')!;

    const outcome = cardLanding(open.id);
    expect(document.activeElement).toBe(outcome);
    // The receipt line, not a card still asking (which would have a landing too: its question).
    expect(outcome).toHaveTextContent(open.approvedText);

    act(() => handlers.onText(CONTINUATION));
    await settle();

    const live = screen.getByText(CONTINUATION);
    expect(outcome.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The receipt keeps focus while the continuation streams (TASK-536).
    expect(document.activeElement).toBe(outcome);
    // And no user bubble was invented for a turn the person did not send.
    expect(screen.getAllByText('move my 1:1')).toHaveLength(1);

    // The turn finishes: the durable re-read carries the answer, and the
    // receipt survives it (keepAnsweredApprovals) with its focus.
    decisionsMock.mockResolvedValue({ decisions: [] });
    agentMock.mockResolvedValue(
      detail([asked, { kind: 'agent', id: 't2', text: CONTINUATION, at: new Date().toISOString() }]),
    );
    act(() => handlers.onDone());
    await settle();

    expect(screen.getAllByText(CONTINUATION)).toHaveLength(1);
    expect(cardLanding(open.id)).toBe(outcome);
    expect(document.activeElement).toBe(outcome);
  });

  it('a warm agent still streaming with the hold open: the old stream is aborted and the continuation takes over', async () => {
    // No hold yet: the person sends, and the turn's stream opens.
    decisionsMock.mockResolvedValue({ decisions: [] });
    agentMock.mockResolvedValue(detail([asked]));
    renderAt('/workspace/agents/scheduler');
    await screen.findByLabelText('Conversation with Quill');
    vi.mocked(workspaceApi.sendMessage).mockResolvedValue({ conversationId: 'c1', reqId: 'r-orig' });
    fireEvent.change(screen.getByPlaceholderText('Message Quill'), {
      target: { value: 'try again please' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await settle();
    const original = handlersFor('r-orig')!;
    expect(original.signal?.aborted).toBe(false);

    // Mid-turn the agent stops to ask; the stream stays open (non-terminal).
    decisionsMock.mockResolvedValue({ decisions: [open] });
    agentMock.mockResolvedValue(detail([asked, pointer]));
    act(() => original.onDecisionRaised?.({ decisionId: open.id, summary: open.summary }));
    const yes = await screen.findByRole('button', { name: open.primaryLabel });

    answerApprove('req-cont-1');
    yes.focus();
    fireEvent.click(yes);
    await settle();

    // The parked stream is released rather than left writing alongside.
    expect(original.signal?.aborted).toBe(true);
    const cont = handlersFor('req-cont-1')!;
    act(() => cont.onText(CONTINUATION));
    await settle();
    expect(screen.getByText(CONTINUATION)).toBeTruthy();
    expect(document.activeElement).toBe(cardLanding(open.id));
    expect(cardLanding(open.id)).toHaveTextContent(open.approvedText);
  });

  it('opens nothing when the approve answers no streamReqId', async () => {
    renderAt('/workspace/agents/scheduler');
    const yes = await screen.findByRole('button', { name: open.primaryLabel });

    answerApprove(null);
    fireEvent.click(yes);
    await settle();

    // The answer landed: the card's first landing is its receipt line, not the question.
    expect(cardLanding(open.id)).toHaveTextContent(open.approvedText);
    expect(streamMock).not.toHaveBeenCalled();
  });

  it('opens nothing when the decision belongs to another conversation than the one on screen', async () => {
    // The thread on screen is c-now; the card's row says c1 (an older turn).
    agentMock.mockResolvedValue(detail([asked, pointer], 'c-now'));
    renderAt('/workspace/agents/scheduler');
    await screen.findByRole('region', {name:'Conversation with Quill'});
    await settle();
    expect(screen.queryByRole('button', {name:open.primaryLabel})).toBeNull();
    expect(approveMock).not.toHaveBeenCalled();
    expect(streamMock).not.toHaveBeenCalled();
  });

  it('approving from Today, with no thread mounted, opens nothing and says nothing', async () => {
    const warn = vi.spyOn(console, 'warn');
    try {
      renderAt('/workspace');
      // Today's rows start collapsed; the question itself is the toggle.
      fireEvent.click(await screen.findByRole('button', { name: new RegExp(open.summary.slice(0, 20)) }));
      const yes = await screen.findByRole('button', { name: open.primaryLabel });

      answerApprove('req-cont-1');
      fireEvent.click(yes);
      await settle();

      expect(approveMock).toHaveBeenCalledWith(open.id);
      expect(streamMock).not.toHaveBeenCalled();
      expect(warn.mock.calls.some(([m]) => String(m).includes('[continuation]'))).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });
});

/*
  TASK-574 — the host holds the attended continuation until the ten-second undo
  window closes, and says so with `pendingUntil`. Opening the stream at once
  showed "Thinking…" for the whole window; after an Undo it showed it forever,
  because nothing ever runs on that id. Only the timers are faked, and only
  after the card is on screen, so the shell mounts on the real clock.
*/
describe('approve with a deferred continuation (TASK-574)', () => {
  const WINDOW_MS = 10_000;

  function fakeTimeouts(): void {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  }

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it('does not open the stream until the undo window has passed, then opens it once', async () => {
    renderAt('/workspace/agents/scheduler');
    const yes = await screen.findByRole('button', { name: open.primaryLabel });

    fakeTimeouts();
    answerApprove('req-cont-1', {}, new Date(Date.now() + WINDOW_MS).toISOString());
    fireEvent.click(yes);
    await settle();

    // Inside the window: the agent has not been told, so there is nothing to watch.
    expect(streamMock).not.toHaveBeenCalled();
    await advance(WINDOW_MS - 1_000);
    expect(streamMock).not.toHaveBeenCalled();

    await advance(1_500);
    expect(streamMock).toHaveBeenCalledTimes(1);
    expect(streamMock).toHaveBeenCalledWith('req-cont-1', expect.anything());
  });

  it('approve then Undo inside the window never opens the stream', async () => {
    renderAt('/workspace/agents/scheduler');
    const yes = await screen.findByRole('button', { name: open.primaryLabel });

    fakeTimeouts();
    answerApprove('req-cont-1', {}, new Date(Date.now() + WINDOW_MS).toISOString());
    fireEvent.click(yes);
    await settle();

    undoMock.mockResolvedValue({
      decision: decisionFixture({ status: 'pending', undoable: false }),
      undone: true,
    });
    fireEvent.click(screen.getByRole('button', { name: /Undo/ }));
    await settle();
    expect(undoMock).toHaveBeenCalledWith(open.id);

    await advance(WINDOW_MS * 3);
    expect(streamMock).not.toHaveBeenCalled();
  });
});
