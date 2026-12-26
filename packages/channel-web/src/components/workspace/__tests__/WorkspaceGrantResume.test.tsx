/**
 * Approving a grant starts the agent it stopped (TASK-374).
 *
 * THE FIXTURE GENUINELY STOPS A TURN, and that is the point of the file. A test
 * that seeded a grant into the store and then asserted "the turn is not parked"
 * would pass against a product that never parked anything. So the first half of
 * each case here drives a REAL turn through the shipped path — the composer
 * posts, `streamReply` delivers a `permissionRequest` frame and then the `done`
 * that ends the turn, exactly as the wire does — and only then answers the row.
 *
 * And what it asserts is that the turn CONTINUED: the model was re-invoked with
 * the text the person originally sent, in the conversation the grant was raised
 * on, and the reply that came back reached the screen. Not that a flag flipped.
 *
 * Deleting the resume — the `onGranted` call in `GrantRow`, or the shell's
 * `resumeAfterGrant` — reddens this file and nothing else in the suite.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { workspaceApi, type AgentDetail, type ThreadMessage } from '@/lib/workspace-api';
import { UserProvider } from '@/lib/user-context';
import {
  getWorkspaceGrantSnapshot,
  workspaceGrantActions,
} from '@/lib/workspace-grant-store';
import {
  GRANT_NOT_RESUMED,
  GRANT_NOT_RESUMED_ELSEWHERE,
  GRANT_NOT_RESUMED_MOVED_ON,
} from '@/lib/grant-copy';
import { ConversationReadOnlyError } from '@/lib/conversation-read-only';
import { toast } from '@project-ax/ui';
import type { StreamHandlers } from '@/lib/workspace-api';
import type { PermissionRequest } from '@/server/types';
import { WorkspaceShell } from '../WorkspaceShell';
import { rail as railFixture } from './rail-fixture';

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
      grants: vi.fn(async () => ({ grants: [] })),
      // TASK-933: the shell reads tasks at mount (Today, the badge, Tasks); nothing here has one.
      tasks: vi.fn(async () => ({ tasks: [], unavailableAgents: [] })),
      rail: vi.fn(async () => railFixture()),
      revokeGrant: vi.fn(),
      attachConnector: vi.fn(),
      sendMessage: vi.fn(),
      streamReply: vi.fn(),
    },
  };
});

const boardMock = vi.mocked(workspaceApi.board);
const agentMock = vi.mocked(workspaceApi.agent);
const decisionsMock = vi.mocked(workspaceApi.decisions);
const grantsMock = vi.mocked(workspaceApi.grants);
const sendMock = vi.mocked(workspaceApi.sendMessage);
const streamMock = vi.mocked(workspaceApi.streamReply);

const user = {
  id: 'u1',
  email: 'u@example.com',
  name: 'Uma',
  role: 'user' as const,
};

const agentRow = (id: string, name: string) => ({
  id,
  name,
  state: 'resting' as const,
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
});

const QUILL = agentRow('a-quill', 'Quill');
const SCOUT = agentRow('a-scout', 'Scout');

/** The words the person types, and the only text a resume may re-send. */
const ASK = 'file my open Linear issues';
/** What the agent says as it stops. Deliberately the LAST thread message. */
const STOPPED = 'I have asked for access to Linear.';
/** What comes back once it is started again. Only ever produced by a resume. */
const ANSWER = 'Filed three issues.';

/**
 * A connector that needs nothing more, so Add is live on first render and
 * answering it is one click with nothing to type. Same fixture as
 * `WorkspaceGrantPresence.test.tsx`, for the same reason.
 */
const linear = (): PermissionRequest => ({
  kind: 'connector',
  connectorId: 'linear',
  name: 'Linear',
  needs: 'nothing',
});

/** The reactive egress wall, which stops nothing and must start nothing. */
const hostWall = (): PermissionRequest => ({
  kind: 'host',
  host: 'example.org',
  sessionId: 'sess-9',
});

/** As the host works it out: has the person said anything since the agent stopped to ask? */
const followedIn = (thread: ThreadMessage[]): boolean => {
  const asked = thread.findIndex((m) => m.kind === 'agent' && m.text === STOPPED);
  return asked !== -1 && thread.slice(asked).some((m) => m.kind === 'user');
};

const detailFor = (
  agent: ReturnType<typeof agentRow>,
  conversationId: string | null,
  thread: ThreadMessage[],
): AgentDetail => ({
  agent,
  conversationId,
  thread,
  connectorAsks: ['linear', 'calendar'].map((connectorId) => ({ connectorId, followed: followedIn(thread) })),
  decisions: { status: 'ok' },
  past: [],
  memory: { rules: { status: 'unavailable', doc: null } },
});

/**
 * What the server would hold after the asking turn: the person's message, then
 * the agent saying it has asked. This is what a resume has to read back, and
 * the agent line being last is why it cannot just take the final message.
 */
const stoppedThread = (): ThreadMessage[] => [
  { kind: 'user', id: 't1', text: ASK },
  { kind: 'agent', id: 't2', text: STOPPED, at: '2026-09-17T10:04:00.000Z' },
];

/** Per-conversation transcript, as the server would hold it. Mutated as turns land. */
let threads: Record<string, ThreadMessage[]>;
/** `reqId` → what that stream does. An unscripted reqId is a bug, so it throws. */
let scripts: Map<string, (h: StreamHandlers) => void | Promise<void>>;
/** Did the shell announce the resume? See `beforeEach` for why this is a spy. */
let toastSpy: MockInstance<typeof toast.show>;

/*
  Held at `visible` for the whole file. Not something this file is pinning —
  `WorkspaceGrantPresence.test.tsx` owns the rule — but a PREREQUISITE for it:
  presence only routes a grant into the thread while the tab is visible, and
  jsdom's default is not something to leave to chance in a file whose first act
  is to find that grant in the thread.
*/
Object.defineProperty(document, 'visibilityState', {
  configurable: true,
  get: () => 'visible',
});

function renderAt(path: string) {
  window.history.replaceState(null, '', path);
  return render(
    <UserProvider value={user}>
      <WorkspaceShell />
    </UserProvider>,
  );
}

/** Say yes to the connector on screen. */
function add() {
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  workspaceGrantActions.resetForTest();
  threads = { 'cnv-1': [], 'cnv-2': stoppedThread() };
  scripts = new Map();

  boardMock.mockReset();
  boardMock.mockResolvedValue({ agents: [QUILL, SCOUT] });
  agentMock.mockReset();
  agentMock.mockImplementation(async (id: string, conversationId?: string) => {
    const agent = id === 'a-scout' ? SCOUT : QUILL;
    const current = id === 'a-scout' ? 'cnv-2' : 'cnv-1';
    const target = conversationId ?? current;
    return detailFor(agent, target, threads[target] ?? []);
  });
  decisionsMock.mockReset();
  decisionsMock.mockResolvedValue({ decisions: [] });
  grantsMock.mockReset();
  grantsMock.mockResolvedValue({ grants: [] });
  sendMock.mockReset();
  streamMock.mockReset();
  streamMock.mockImplementation(async (reqId: string, h: StreamHandlers) => {
    const script = scripts.get(reqId);
    if (script === undefined) throw new Error(`unscripted stream: ${reqId}`);
    await script(h);
  });

  // The answer itself — the Add, or a site's Allow — succeeds in these tests.
  // What is under test is what happens AFTER it.
  vi.mocked(workspaceApi.attachConnector).mockResolvedValue({ attached: true, changed: true });
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ ok: true }), { status: 200 }),
  );

  /*
    Spied rather than read out of the store, which has no getter — and spying on
    the action is the right level anyway: what is under test is whether the SHELL
    decided to say something, not whether the toast component drew it. `<Toast />`
    is mounted by `App.tsx`, above this tree.
  */
  toastSpy = vi.spyOn(toast, 'show');
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Send a message to Quill and let the turn stop on a capability request, the
 * way the wire actually does it: the frame, then `done`.
 *
 * Returns once the grant is on screen in the thread. `request` is a parameter so
 * the `host` case can travel the identical path — the difference then is in the
 * answer, not in how the turn stopped.
 */
async function stopATurn(request: PermissionRequest): Promise<void> {
  sendMock.mockResolvedValueOnce({ conversationId: 'cnv-1', reqId: 'req-ask' });
  scripts.set('req-ask', (h) => {
    h.onPermissionRequest?.(request);
    // The turn ENDS here. `request_connector` returned to the model, the model
    // said it had asked, and `chat:turn-end` fired. Nothing is waiting to be
    // attached to — which is the whole reason this task exists.
    threads['cnv-1'] = stoppedThread();
    h.onDone();
  });

  renderAt('/workspace/agents/a-quill/chat');
  const box = await screen.findByPlaceholderText('Message Quill');
  fireEvent.change(box, { target: { value: ASK } });
  fireEvent.keyDown(box, { key: 'Enter' });

  // The agent really has stopped: its closing line is in the durable thread.
  expect(await screen.findByText(STOPPED)).toBeInTheDocument();
  await screen.findByTestId('thread-grants');
}

describe('a grant answered in the thread', () => {
  it('re-invokes the model with the parked turn and the answer lands', async () => {
    await stopATurn(linear());
    // The positive control for the assertion below: the answer is NOT on screen
    // before the grant is answered, so finding it afterwards means a turn ran.
    expect(screen.queryByText(ANSWER)).toBeNull();

    sendMock.mockResolvedValueOnce({ conversationId: 'cnv-1', reqId: 'req-resume' });
    scripts.set('req-resume', (h) => {
      threads['cnv-1'] = [
        ...stoppedThread(),
        { kind: 'user', id: 't3', text: ASK },
        { kind: 'agent', id: 't4', text: ANSWER, at: '2026-09-17T10:06:00.000Z' },
      ];
      h.onText(ANSWER);
      h.onDone();
    });

    add();

    /*
      THE RE-INVOCATION. Two facts, and the conversation id is the sharper one:
      a resume that started a FRESH conversation (`conversationId: null`, which
      is what `startTurn` passes) would still post the right text and still
      stream a reply, and the answer would land somewhere nobody was looking.
    */
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    expect(sendMock).toHaveBeenLastCalledWith({
      agentId: 'a-quill',
      conversationId: 'cnv-1',
      text: ASK,
    });

    // THE OUTPUT REACHED THE TRANSCRIPT. This is only on screen because the
    // shell handed the resumed turn to the panel to stream; a resume that
    // posted and dropped the reqId would pass everything above and fail here.
    expect(await screen.findByText(ANSWER)).toBeInTheDocument();
    expect(streamMock).toHaveBeenCalledWith('req-resume', expect.anything());

    // And the question is finished with, on both render sites at once.
    await waitFor(() =>
      expect(getWorkspaceGrantSnapshot().grants).toHaveLength(0),
    );
    expect(screen.queryByTestId('thread-grants')).toBeNull();

    // NO TOAST HERE. The reply is streaming in front of the person; a
    // notification saying the agent picked up would be telling them about
    // something they are watching happen. The Today case below is where the
    // sentence is the only evidence there is.
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it('says so, and keeps the row, when it cannot start the agent again', async () => {
    await stopATurn(linear());

    // The conversation read behind the resume fails. The GRANT still landed —
    // that POST succeeded — so this is the state the person must be told about
    // rather than the state the row used to vanish in.
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    agentMock.mockRejectedValue(new Error('boom'));

    add();

    expect(await screen.findByText(`Added. ${GRANT_NOT_RESUMED}`)).toBeInTheDocument();
    // Nothing was posted on a read that failed, and the row is still here to
    // carry the sentence.
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(getWorkspaceGrantSnapshot().grants).toHaveLength(1);

    // The way out clears it, and only then.
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    await waitFor(() =>
      expect(getWorkspaceGrantSnapshot().grants).toHaveLength(0),
    );
  });

  it('leaves a host wall exactly as it was', async () => {
    /*
      The egress wall never stopped the agent — `/api/chat/allow-host` widens the
      LIVE session's allowlist and the proxy already answered the blocked request
      — so there is no turn to re-issue and a resume here would post a duplicate
      message into a conversation that never asked for one.
    */
    await stopATurn(hostWall());

    fireEvent.click(screen.getByRole('button', { name: 'Just this once' }));

    await waitFor(() =>
      expect(getWorkspaceGrantSnapshot().grants).toHaveLength(0),
    );
    // One send in this test: the message that started the turn. No resume.
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});

/*
  A card stays open while the conversation goes on without it. The last thing the
  person said is then not what the agent stopped on, and it is already done.
*/
describe('a grant answered after the person said something else', () => {
  const INSTEAD = 'Leave it. Send the invoice to Harbor Dental.';
  const sayInstead = async (): Promise<void> => {
    sendMock.mockResolvedValueOnce({ conversationId: 'cnv-1', reqId: 'req-instead' });
    scripts.set('req-instead', (h) => {
      threads['cnv-1'] = [
        ...stoppedThread(),
        { kind: 'user', id: 't3', text: INSTEAD },
        { kind: 'agent', id: 't4', text: 'The invoice is out.', at: '2026-09-17T10:06:00.000Z' },
      ];
      h.onDone();
    });
    const box = screen.getByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: INSTEAD } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByText('The invoice is out.')).toBeInTheDocument();
  };

  it('sends nothing again, and says what to do', async () => {
    await stopATurn(linear());
    await sayInstead();
    expect(sendMock).toHaveBeenCalledTimes(2);

    add();

    expect(await screen.findByText(`Added. ${GRANT_NOT_RESUMED_MOVED_ON}`)).toBeInTheDocument();
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(toastSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(getWorkspaceGrantSnapshot().grants).toHaveLength(0));
  });

  it('two cards of one reply, both answered at once, send the message once', async () => {
    await stopATurn(linear());
    act(() => workspaceGrantActions.raise({ ...linear(), connectorId: 'calendar', name: 'Calendar' } as PermissionRequest, { agentId: 'a-quill', conversationId: 'cnv-1' }));
    // The host has the message only a moment after it answered the send. Until then the reply is live.
    let sent = false;
    let over = false;
    agentMock.mockImplementation(async (_id: string, conversationId?: string) => ({
      ...detailFor(QUILL, conversationId ?? 'cnv-1', threads['cnv-1']!),
      liveReqId: sent && !over ? 'req-resume' : null,
    }));
    sendMock.mockImplementation(async () => {
      sent = true;
      return { conversationId: 'cnv-1', reqId: 'req-resume' };
    });
    scripts.set('req-resume', async (h) => {
      await new Promise((done) => setTimeout(done, 20));
      threads['cnv-1'] = [
        ...stoppedThread(),
        { kind: 'user', id: 't3', text: ASK },
        { kind: 'agent', id: 't4', text: ANSWER, at: '2026-09-17T10:06:00.000Z' },
      ];
      over = true;
      h.onDone();
    });

    for (const button of await screen.findAllByRole('button', { name: 'Add' })) fireEvent.click(button);

    expect(await screen.findByText(`Added. ${GRANT_NOT_RESUMED_MOVED_ON}`)).toBeInTheDocument();
    expect(await screen.findByText(ANSWER)).toBeInTheDocument();
    // The one that asked, and the one Add sent.
    expect(sendMock).toHaveBeenCalledTimes(2);
  });
});

/** The thread draws the open cards of all of an agent's chats. */
describe('a grant from another chat of the agent on screen', () => {
  beforeEach(() => {
    threads['cnv-1'] = [
      { kind: 'user', id: 'q1', text: 'Which supplier is cheapest?' },
      { kind: 'agent', id: 'q2', text: 'Harbor Dental.', at: '2026-09-17T10:04:00.000Z' },
    ];
    threads['cnv-other'] = stoppedThread();
    grantsMock.mockResolvedValue({ grants: [{ conversationId: 'cnv-other', agentId: 'a-quill', request: linear() }] });
  });

  it('starts the agent over there, and leaves the page and what is typed where they are', async () => {
    sendMock.mockResolvedValueOnce({ conversationId: 'cnv-other', reqId: 'req-other' });
    scripts.set('req-other', () => undefined);
    renderAt('/workspace/agents/a-quill/chat');
    await screen.findByTestId('thread-grants');
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'And how fast do they' } });

    add();

    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({ title: 'Added. Quill is picking up where it left off.' }));
    expect(sendMock).toHaveBeenCalledWith({ agentId: 'a-quill', conversationId: 'cnv-other', text: ASK });
    await waitFor(() => expect(getWorkspaceGrantSnapshot().grants).toHaveLength(0));
    expect(streamMock).not.toHaveBeenCalled();
    expect(screen.getByText('Harbor Dental.')).toBeInTheDocument();
    expect(screen.queryByText(STOPPED)).toBeNull();
    expect(box).toHaveValue('And how fast do they');
  });

  // It said "send it a message", and the box under it goes to another chat.
  it('says what is true there too when the agent can’t be started again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    sendMock.mockRejectedValueOnce(new Error('boom'));
    renderAt('/workspace/agents/a-quill/chat');
    await screen.findByTestId('thread-grants');
    add();
    expect(await screen.findByText(`Added. ${GRANT_NOT_RESUMED}`)).toBeInTheDocument();
    expect(GRANT_NOT_RESUMED).toMatch(/any chat/);
  });
});

/**
 * TASK-1150 — Add is live while the asking reply is still streaming. The
 * resume waits for that reply to finish, then re-sends; it never re-sends into
 * the busy session (which would cut the reply off).
 */
describe('a grant answered while the asking reply is still running', () => {
  /** What the `cnv-1` detail reports as the reply still being written. */
  let liveReq: string | null = null;

  /**
   * The asking turn raises its card, then stays open until `release()`. Every
   * handler set it was given is ended on release, the panel's own stream and
   * the resume's wait alike.
   */
  async function startAskingTurn() {
    liveReq = null;
    threads['cnv-1'] = [{ kind: 'user', id: 't1', text: ASK }];
    agentMock.mockImplementation(async (id: string, conversationId?: string) => {
      const agent = id === 'a-scout' ? SCOUT : QUILL;
      const target = conversationId ?? (id === 'a-scout' ? 'cnv-2' : 'cnv-1');
      return {
        ...detailFor(agent, target, threads[target] ?? []),
        ...(target === 'cnv-1' ? { liveReqId: liveReq } : {}),
      };
    });

    let releaseHeld!: () => void;
    const held = new Promise<void>((r) => {
      releaseHeld = r;
    });
    const handlers: StreamHandlers[] = [];
    sendMock.mockResolvedValueOnce({ conversationId: 'cnv-1', reqId: 'req-ask' });
    scripts.set('req-ask', async (h) => {
      handlers.push(h);
      // Only the panel's own stream (the first) raises the card.
      if (handlers.length === 1) {
        // From here the server reports this reply as still being written.
        liveReq = 'req-ask';
        h.onPermissionRequest?.(linear());
      }
      await held;
    });

    renderAt('/workspace/agents/a-quill/chat');
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: ASK } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await screen.findByTestId('thread-grants');

    sendMock.mockResolvedValueOnce({ conversationId: 'cnv-1', reqId: 'req-resume' });
    scripts.set('req-resume', (h) => {
      threads['cnv-1'] = [
        ...stoppedThread(),
        { kind: 'user', id: 't3', text: ASK },
        { kind: 'agent', id: 't4', text: ANSWER, at: '2026-09-17T10:06:00.000Z' },
      ];
      h.onText(ANSWER);
      h.onDone();
    });

    return {
      release: () => {
        threads['cnv-1'] = stoppedThread();
        liveReq = null;
        releaseHeld();
        for (const h of handlers) h.onDone();
      },
    };
  }

  const waitingOnAsk = () =>
    expect(streamMock).toHaveBeenCalledWith(
      'req-ask',
      expect.objectContaining({ resume: true }),
    );

  it('finishes first, then the message is re-sent and its answer lands', async () => {
    const { release } = await startAskingTurn();

    add();
    await waitFor(waitingOnAsk);
    // Nothing re-sent while the reply is still running.
    expect(sendMock).toHaveBeenCalledTimes(1);

    release();

    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    expect(sendMock).toHaveBeenLastCalledWith({
      agentId: 'a-quill',
      conversationId: 'cnv-1',
      text: ASK,
    });
    expect(await screen.findByText(ANSWER)).toBeInTheDocument();
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it('the person moves to Today while it finishes: the resumed turn is announced, not staged for the panel they left', async () => {
    const { release } = await startAskingTurn();

    add();
    await waitFor(waitingOnAsk);

    fireEvent.click(screen.getByRole('button', { name: /^Today/ }));
    await screen.findByRole('heading', { name: 'Today' });

    release();

    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith({ title: 'Added. Quill is picking up where it left off.' }),
    );
    expect(streamMock).not.toHaveBeenCalledWith('req-resume', expect.anything());
  });

  it('the person begins a new chat while it finishes: they stay in it', async () => {
    const { release } = await startAskingTurn();

    add();
    await waitFor(waitingOnAsk);

    fireEvent.click(screen.getByRole('button', { name: /New chat/ }));
    await waitFor(() => expect(screen.queryByText(ASK)).toBeNull());
    fireEvent.change(screen.getByPlaceholderText('Message Quill'), { target: { value: 'Something new' } });

    release();

    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({ title: 'Added. Quill is picking up where it left off.' }));
    expect(streamMock).not.toHaveBeenCalledWith('req-resume', expect.anything());
    expect(screen.queryByText(ASK)).toBeNull();
    expect(screen.getByPlaceholderText('Message Quill')).toHaveValue('Something new');
  });
});

/**
 * A connector's card in a page that has been open a while. The connector was
 * added in another tab (or from Slack), where the request was picked up and
 * finished; this page never heard.
 */
describe('a connector card whose connector was added somewhere else', () => {
  async function addOnToday(followed: boolean, thread: ThreadMessage[]) {
    threads['cnv-2'] = thread;
    agentMock.mockImplementation(async (_id: string, conversationId?: string) => ({
      ...detailFor(SCOUT, conversationId ?? 'cnv-2', threads['cnv-2'] ?? []),
      connectorAsks: [{ connectorId: 'help-desk', followed }],
    }));
    vi.mocked(workspaceApi.attachConnector).mockResolvedValue({ attached: true, changed: false });
    grantsMock.mockResolvedValue({
      grants: [
        {
          conversationId: 'cnv-2',
          agentId: 'a-scout',
          request: { kind: 'connector', connectorId: 'help-desk', name: 'Help desk', needs: 'nothing' },
        },
      ],
    });
    renderAt('/workspace');
    const row = await screen.findByTestId('grant-connector:a-scout:help-desk');
    fireEvent.click(within(row).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(getWorkspaceGrantSnapshot().grants).toHaveLength(0));
  }

  it('Add there re-sends nothing once the conversation has moved on', async () => {
    await addOnToday(true, [
      ...stoppedThread(),
      { kind: 'user', id: 't3', text: ASK },
      { kind: 'agent', id: 't4', text: ANSWER, at: '2026-09-17T10:06:00.000Z' },
    ]);
    expect(sendMock).not.toHaveBeenCalled();
    expect(toastSpy).not.toHaveBeenCalled();
    expect(screen.queryByText(`Added. ${GRANT_NOT_RESUMED}`)).toBeNull();
  });

  it('Add there still picks the turn up when the agent is waiting on it', async () => {
    sendMock.mockResolvedValueOnce({ conversationId: 'cnv-2', reqId: 'req-scout' });
    await addOnToday(false, stoppedThread());
    expect(sendMock).toHaveBeenCalledWith({ agentId: 'a-scout', conversationId: 'cnv-2', text: ASK });
  });
});

describe('a grant answered on Today, for an agent nobody is looking at', () => {
  it('starts that agent in ITS OWN conversation, and stays on Today', async () => {
    /*
      The case the thread-only wiring could never serve, and the common one:
      most grants are raised by an agent working unattended. The row is seeded
      through the mount read-back — the shipped producer for a grant raised
      while the workspace was closed — so nothing here is poked into the store.
    */
    grantsMock.mockResolvedValue({
      grants: [
        { conversationId: 'cnv-2', agentId: 'a-scout', request: linear() },
      ],
    });
    sendMock.mockResolvedValueOnce({ conversationId: 'cnv-2', reqId: 'req-scout' });

    renderAt('/workspace');
    await screen.findByTestId('grant-connector:a-scout:linear');

    add();

    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    // Scout's conversation and Scout's own last message — read back from the
    // grant's conversation, not from whatever the open route happens to be.
    expect(sendMock).toHaveBeenCalledWith({
      agentId: 'a-scout',
      conversationId: 'cnv-2',
      text: ASK,
    });
    expect(agentMock).toHaveBeenCalledWith('a-scout', 'cnv-2');

    /*
      AND THE READER IS NOT MOVED. Answering one row in a queue must not cost
      someone their place in it — there may be more rows under this one. The
      turn runs server-side whether or not a panel is streaming it, so there is
      nothing to follow them for.
    */
    expect(window.location.pathname).toBe('/workspace');
    expect(screen.queryByTestId('thread-grants')).toBeNull();
    // No stream was opened either: with no panel on screen there is nobody to
    // stream to, and staging the reqId for a panel that mounts later would
    // re-open a long-dead turn.
    expect(streamMock).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(getWorkspaceGrantSnapshot().grants).toHaveLength(0),
    );

    /*
      SO IT SAYS SO. With no panel streaming and the row gone, the only other
      evidence is the agent's tile eventually turning over on a board read whose
      timing we do not control — which is the same silence this task exists to
      remove, in a smaller size. It names Scout, because Today can hold grants
      from several agents and "your agent" would not say which one started.
    */
    expect(toastSpy).toHaveBeenCalledWith({ title: 'Added. Scout is picking up where it left off.' });
  });

  /*
    TASK-1093 — the send route refuses every conversation that did not start
    here, Slack threads and routine runs alike. Only a Slack thread is
    somewhere the person can go and reply, so only a Slack thread gets the
    "reply to it in Slack" sentence. A routine's grant,
    answered here on Today, keeps the plain could-not-start-it sentence it had
    before the Slack copy existed.
  */
  async function answerTodayGrantOn(origin: string): Promise<void> {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    agentMock.mockImplementation(async (_id: string, conversationId?: string) => ({
      ...detailFor(SCOUT, conversationId ?? 'cnv-2', threads['cnv-2'] ?? []),
      origin,
    }));
    grantsMock.mockResolvedValue({
      grants: [
        { conversationId: 'cnv-2', agentId: 'a-scout', request: linear() },
      ],
    });
    sendMock.mockRejectedValueOnce(new ConversationReadOnlyError('/api/chat/messages'));

    renderAt('/workspace');
    await screen.findByTestId('grant-connector:a-scout:linear');
    add();
  }

  it('says to reply in Slack when the grant was raised in a Slack thread', async () => {
    await answerTodayGrantOn('slack');

    expect(await screen.findByText(`Added. ${GRANT_NOT_RESUMED_ELSEWHERE}`)).toBeInTheDocument();
    expect(screen.queryByText(`Added. ${GRANT_NOT_RESUMED}`)).toBeNull();
    expect(GRANT_NOT_RESUMED_ELSEWHERE).toMatch(/Slack/);
    expect(GRANT_NOT_RESUMED_ELSEWHERE).not.toMatch(/send it a message/);
    expect(getWorkspaceGrantSnapshot().grants).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    await waitFor(() =>
      expect(getWorkspaceGrantSnapshot().grants).toHaveLength(0),
    );
  });

  it('keeps the plain sentence when the grant was raised in a routine run', async () => {
    await answerTodayGrantOn('routine');

    expect(await screen.findByText(`Added. ${GRANT_NOT_RESUMED}`)).toBeInTheDocument();
    expect(screen.queryByText(`Added. ${GRANT_NOT_RESUMED_ELSEWHERE}`)).toBeNull();
    expect(getWorkspaceGrantSnapshot().grants).toHaveLength(1);
  });
});
