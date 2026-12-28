/**
 * "What I learned in this chat" as `AgentView` wires it (TASK-627): where the
 * block sits in the rail, and the parts that only exist because the rail is a
 * sheet aside below `lg` — the count on the toggle, the announcement while the
 * sheet is shut, and "from your message" closing the sheet before it jumps.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  workspaceApi,
  type AgentDetail,
  type FactMemoryStatement,
  type MemoryEventFrame,
  type ThreadMessage,
  type WorkspaceAgent,
} from '@/lib/workspace-api';
import { UserProvider } from '@/lib/user-context';
import type { AgentSettingsSection, AgentTab } from '@/lib/workspace-route';
import { HIGHLIGHT_ATTR, TURN_ID_ATTR } from '@/lib/thread-jump';
import { AgentView } from '../AgentView';
import {
  MEMORIES_USED,
  MEMORY_FIX_FIELD_LABEL,
  MEMORY_FIX_SAVE,
  MEMORY_FIX_TITLE,
  MEMORY_USED_SINCE,
  memoryFixLabel,
  memoryStatementText,
  memoryUndoFixLabel,
  memoryUndoLabel,
  LEARNED_FROM_MY_REPLY,
  LEARNED_FROM_YOUR_MESSAGE,
  learnedSourceLabel,
  LEARNED_NOTHING_NEW,
  LEARNED_PAUSED,
  LEARNED_PAUSED_ACTION,
  LEARNED_SEE_ALL,
  LEARNED_TITLE,
  learnedAnnouncement,
  learnedToggleLabel,
} from '../memory-copy';
import { rail as railFixture } from './rail-fixture';
import { clearViewport, setViewport } from './viewport';

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      agent: vi.fn(),
      rail: vi.fn(async () => railFixture()),
      revokeGrant: vi.fn(),
      sendMessage: vi.fn(),
      streamReply: vi.fn(),
      recallMemory: vi.fn(),
      memoryEvents: vi.fn(),
      correctMemory: vi.fn(),
      uncorrectMemory: vi.fn(),
      unforgetMemory: vi.fn(),
    },
  };
});

const agentMock = vi.mocked(workspaceApi.agent);
const recall = vi.mocked(workspaceApi.recallMemory);
const events = vi.mocked(workspaceApi.memoryEvents);
const correct = vi.mocked(workspaceApi.correctMemory);
const uncorrect = vi.mocked(workspaceApi.uncorrectMemory);
const unforget = vi.mocked(workspaceApi.unforgetMemory);

const quill: WorkspaceAgent = {
  id: 'a-quill',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

function detail(over: Partial<AgentDetail> = {}): AgentDetail {
  return {
    agent: quill,
    conversationId: 'c-now',
    thread: [{ kind: 'user', id: 't1', text: 'I just moved to Denver' }],
    decisions: { status: 'ok' },
    past: [],
    memory: { rules: { status: 'unavailable', doc: null }, factsAvailable: true },
    ...over,
  };
}

function st(id: string, over: Partial<FactMemoryStatement> = {}): FactMemoryStatement {
  return {
    id,
    about: 'user',
    relation: 'lives_in',
    value: `v-${id}`,
    when: '2026-09-01T00:00:00.000Z',
    ...over,
  };
}

let push: (f: MemoryEventFrame) => void = () => {};

function renderView({
  role = 'user' as 'user' | 'admin',
  onTab = vi.fn<(t: AgentTab) => void>(),
  onOpenModelKeys = vi.fn(),
  onSettingsSection = vi.fn(),
} = {}) {
  const view = ({ settingsSection = null, version = 0 }: { settingsSection?: AgentSettingsSection | null; version?: number } = {}) => (
    <UserProvider value={{ id: 'u1', email: 'u@example.com', name: 'Uma', role }}>
      <AgentView
        agentId="a-quill"
        tab="chat"
        settingsSection={settingsSection}
        onTab={onTab}
        onSettingsSection={onSettingsSection}
        decisions={[]}
        threadGrants={[]}
        onGrantResolved={() => {}}
        onGranted={async () => true}
        onApprove={async () => {}}
        onDismiss={async () => {}}
        onUndo={async () => {}}
        busyIds={new Set<string>()}
        notices={new Map<string, string>()}
        decisionsError={null}
        onDecisionRaised={() => {}}
        onBack={() => {}}
        onOpenModelKeys={onOpenModelKeys}
        version={version}
        pendingReply={null}
        onPendingReplyConsumed={() => {}}
        onChanged={async () => {}}
      />
    </UserProvider>
  );
  const { rerender } = render(view());
  return { onTab, onOpenModelKeys, onSettingsSection, again: (over: Parameters<typeof view>[0]) => rerender(view(over)) };
}

async function streamOpen() {
  await waitFor(() => expect(events).toHaveBeenCalled());
}

async function batch(all: FactMemoryStatement[]) {
  recall.mockResolvedValueOnce({ statements: all, degraded: [] });
  act(() => push({ kind: 'activity', state: 'recorded', statementIds: all.map((s) => s.id) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  agentMock.mockResolvedValue(detail());
  recall.mockResolvedValue({ statements: [], degraded: [] });
  events.mockImplementation((_c, onFrame) => {
    push = onFrame;
    return new Promise(() => {});
  });
});

afterEach(() => {
  clearViewport();
  localStorage.clear();
});

/**
 * The chat header's Memory toggle (its name grows "N new" while unseen).
 * `hidden: true` because below `lg` the open Memory sheet is modal, and Radix
 * hides everything behind it — the header included — from the a11y tree.
 */
async function memoryToggle(name: string | RegExp = /^Memory/): Promise<HTMLElement> {
  const group = await screen.findByRole('group', { name: 'Side panel', hidden: true });
  return within(group).findByRole('radio', { name, hidden: true });
}

/** Open the Memory panel from the chat header, unless it is already open. */
async function openMemory() {
  const toggle = await memoryToggle();
  if (toggle.getAttribute('aria-checked') !== 'true') fireEvent.click(toggle);
}

/** The panel starts open; this only re-opens it if a test collapsed it. */
async function expandLearned() {
  await openMemory();
  const toggle = await screen.findByRole('button', { name: /^Learned in this chat/ });
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
}

describe('AgentView — "What I learned in this chat"', () => {
  it('lives behind the Memory toggle and follows this conversation', async () => {
    recall.mockResolvedValue({ statements: [st('a')], degraded: [] });
    renderView();
    // Closed by default: nothing on screen until the person asks for it.
    await memoryToggle();
    expect(screen.queryByText(LEARNED_TITLE)).toBeNull();
    await openMemory();
    const panel = await screen.findByRole('complementary', { name: 'Memory' });
    expect(await within(panel).findByRole('region', { name: LEARNED_TITLE })).toBeTruthy();
    await streamOpen();
    expect(recall).toHaveBeenCalledWith('a-quill', { conversationId: 'c-now' });
    expect(events.mock.calls[0]?.[0]).toBe('c-now');
  });

  it('reads nothing when this workspace has no facts memory', async () => {
    agentMock.mockResolvedValue(
      detail({ memory: { rules: { status: 'unavailable', doc: null } } }),
    );
    renderView();
    // A brain icon with nothing behind it is not offered at all.
    const group = await screen.findByRole('group', { name: 'Side panel' });
    expect(within(group).getByRole('radio', { name: 'Files' })).toBeTruthy();
    expect(within(group).queryByRole('radio', { name: /^Memory/ })).toBeNull();
    expect(screen.queryByText(LEARNED_TITLE)).toBeNull();
    expect(recall).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
  });

  it('says nothing new until the open conversation has learned facts, then lists them', async () => {
    renderView();
    await streamOpen();
    await openMemory();
    expect(await screen.findByText(LEARNED_NOTHING_NEW)).toBeTruthy();
    await batch([st('new')]);
    expect(await screen.findByRole('button', { name: /^Learned in this chat · 1/ })).toBeTruthy();
    expect(screen.queryByText(LEARNED_NOTHING_NEW)).toBeNull();
    await expandLearned();
    expect(screen.getByText("What Quill picked up in this chat. Fix or forget anything that's off.")).toBeTruthy();
  });

  it('shows paused and failed summaries even when this conversation has no facts', async () => {
    renderView();
    await streamOpen();
    await openMemory();
    act(() => push({ kind: 'status', extraction: 'paused', conversation: 'idle' }));
    expect(await screen.findByText('Memory is paused')).toBeTruthy();
    // The panel opens the disclosure; the full sentence lives inside it, and
    // folding it away leaves the one-line summary standing on its own.
    expect(screen.getByText(LEARNED_PAUSED)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Learned in this chat/ }));
    expect(screen.queryByText(LEARNED_PAUSED)).toBeNull();
    expect(screen.getByText('Memory is paused')).toBeTruthy();
    act(() => push({ kind: 'status', extraction: 'ok', conversation: 'idle' }));
    act(() => push({ kind: 'activity', state: 'failed', statementIds: [] }));
    expect(await screen.findByText("Couldn't save memory")).toBeTruthy();
  });

  it('See all memory opens settings Memory directly', async () => {
    recall.mockResolvedValue({ statements: [st('a')], degraded: [] });
    const { onSettingsSection } = renderView();
    await expandLearned();
    fireEvent.click(await screen.findByRole('button', { name: LEARNED_SEE_ALL }));
    expect(onSettingsSection).toHaveBeenCalledWith('memory');
  });

  it('leaves "See all memory" out for someone the agent is only shared with (TASK-1247)', async () => {
    agentMock.mockResolvedValue(detail({ agent: { ...quill, access: 'audience' } }));
    recall.mockResolvedValue({ statements: [st('a')], degraded: [] });
    renderView();
    await expandLearned();
    // The facts are there (a settings page they can't open is the only thing missing).
    expect(await screen.findByText('v-a', { exact: false })).toBeTruthy();
    expect(screen.queryByRole('button', { name: LEARNED_SEE_ALL })).toBeNull();
  });

  it('offers "Fix this" on paused memory with learned facts to an admin only', async () => {
    recall.mockResolvedValue({ statements: [st('a')], degraded: [] });
    const { onOpenModelKeys } = renderView({ role: 'admin' });
    await streamOpen();
    act(() => push({ kind: 'status', extraction: 'paused', conversation: 'idle' }));
    await expandLearned();
    fireEvent.click(screen.getByRole('button', { name: LEARNED_PAUSED_ACTION }));
    expect(onOpenModelKeys).toHaveBeenCalledTimes(1);
  });

  it('does not offer "Fix this" to someone who cannot', async () => {
    recall.mockResolvedValue({ statements: [st('a')], degraded: [] });
    renderView({ role: 'user' });
    await streamOpen();
    act(() => push({ kind: 'status', extraction: 'paused', conversation: 'idle' }));
    await expandLearned();
    expect(screen.getByText(LEARNED_PAUSED)).toBeTruthy();
    expect(screen.queryByRole('button', { name: LEARNED_PAUSED_ACTION })).toBeNull();
  });
});

describe('AgentView — the block below md', () => {
  it('names new memories on the Memory toggle and announces them while the sheet is shut', async () => {
    setViewport(true);
    renderView();
    await streamOpen();
    await batch([st('a'), st('b')]);

    const toggle = await memoryToggle(learnedToggleLabel(2));
    // The count is in the name; the eye gets a dot.
    expect(toggle.querySelector('[data-dot]')).not.toBeNull();
    await waitFor(() =>
      expect(screen.getByText(learnedAnnouncement(2), { selector: '.ax-sr-only[role="status"]' })).toBeTruthy(),
    );

    // Opening the sheet is what counts as seeing it.
    fireEvent.click(toggle);
    await screen.findByRole('dialog');
    await waitFor(() =>
      // `hidden: true`, or the modal sheet would hide it and this would pass vacuously.
      expect(screen.queryByRole('radio', { name: learnedToggleLabel(2), hidden: true })).toBeNull(),
    );
    expect(await memoryToggle('Memory')).toHaveAttribute('aria-checked', 'true');
  });

  it('"from your message" closes the sheet, then highlights the message', async () => {
    setViewport(true);
    recall.mockResolvedValue({ statements: [st('a', { sourceTurnId: 't1' })], degraded: [] });
    renderView();
    await openMemory();
    const sheet = await screen.findByRole('dialog', { name: 'Memory panel' });
    await expandLearned();
    fireEvent.click(await within(sheet).findByRole('button', { name: learnedSourceLabel('person', 'I just moved to Denver') }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const message = screen.getByTestId('workspace-user-message');
    await waitFor(() => expect(message.getAttribute(HIGHLIGHT_ATTR)).toBe('flash'));
  });

  /*
    TASK-642, measured on kind: a fact taken from the AGENT's reply read "from
    your message", and clicking it did nothing — only the person's bubble
    carried a turn id to jump to.
  */
  it('a fact from the agent’s reply says so, and its link lands on that reply', async () => {
    setViewport(false);
    agentMock.mockResolvedValue(
      detail({
        thread: [
          { kind: 'user', id: 't1', text: 'Our go-live moved to Oct 14' },
          { kind: 'agent', id: 't2', text: 'Got it — **Oct 14**.', at: '2026-09-28T06:38:00.000Z' },
        ],
      }),
    );
    recall.mockResolvedValue({
      statements: [st('echoed', { sourceTurnId: 't2' })],
      degraded: [],
    });
    renderView();
    await expandLearned();
    const link = await screen.findByRole('button', {
      name: learnedSourceLabel('agent', 'Got it — Oct 14.'),
    });
    expect(link).toHaveTextContent(LEARNED_FROM_MY_REPLY);
    expect(screen.queryByRole('button', { name: new RegExp(`^${LEARNED_FROM_YOUR_MESSAGE}`) })).toBeNull();

    fireEvent.click(link);
    const reply = [...document.querySelectorAll(`[${TURN_ID_ATTR}]`)].find(
      (el) => el.getAttribute(TURN_ID_ATTR) === 't2',
    );
    expect(reply).toBeDefined();
    expect(reply).toHaveTextContent('Got it');
    await waitFor(() => expect(reply!.getAttribute(HIGHLIGHT_ATTR)).toBe('flash'));
  });
});

/*
  TASK-643, measured on kind (walk TASK-629): a Fix saved from the memories
  under an answer updated them, but the rail kept the old row until a reload —
  the two surfaces each kept their own overlay. They now share one ledger,
  owned by `AgentView`.
*/
describe('AgentView — the memories under an answer and the rail share one set of fixes', () => {
  const boston = st('m1', { value: 'Boston', sourceTurnId: 't1' });
  const bostonText = memoryStatementText(boston);

  /** One answer that used it, or one more. */
  function withAnswers(...more: ThreadMessage[]) {
    setViewport(false);
    agentMock.mockResolvedValue(
      detail({
        thread: [
          { kind: 'user', id: 't1', text: 'Where do I live?' },
          {
            kind: 'agent',
            id: 't2',
            text: 'Boston.',
            at: '2026-09-28T06:38:00.000Z',
            memoryUsed: { statements: [boston] },
          },
          ...more,
        ],
      }),
    );
    recall.mockResolvedValue({ statements: [boston], degraded: [] });
    correct.mockResolvedValue({ id: 'm1-fixed' });
    uncorrect.mockResolvedValue({ undone: true });
  }

  async function rail(): Promise<HTMLElement> {
    await expandLearned();
    return await screen.findByRole('region', { name: LEARNED_TITLE });
  }

  /** The memories under an answer, open. */
  async function usedIn(answer = 0): Promise<HTMLElement> {
    const trigger = (await screen.findAllByRole('button', { name: MEMORIES_USED }))[answer]!;
    if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
    return screen.getByRole('dialog', { name: MEMORIES_USED });
  }

  async function saveFix(value: string) {
    const dialog = await screen.findByRole('dialog', { name: MEMORY_FIX_TITLE });
    fireEvent.change(within(dialog).getByLabelText(MEMORY_FIX_FIELD_LABEL), {
      target: { value },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: MEMORY_FIX_SAVE }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: MEMORY_FIX_TITLE })).toBeNull());
  }

  it('a fix saved under an answer shows in the rail at once, and its Undo puts the rail row back', async () => {
    withAnswers();
    renderView();
    const railEl = await rail();
    await within(railEl).findByText(bostonText);

    const answer = await usedIn();
    fireEvent.click(within(answer).getByRole('button', { name: memoryFixLabel('Boston') }));
    await saveFix('Denver');

    const fixedText = memoryStatementText({ ...boston, value: 'Denver' });
    expect(await within(railEl).findByText(fixedText)).toBeTruthy();
    expect(within(railEl).queryByText(bostonText)).toBeNull();
    // No re-read did it: the rail changed from the shared ledger alone.
    expect(recall.mock.calls.filter(([, options]) => options?.conversationId === 'c-now')).toHaveLength(1);
    expect(within(answer).queryByRole('button', { name: memoryFixLabel('Boston') })).toBeNull();

    fireEvent.click(within(answer).getByRole('button', { name: memoryUndoFixLabel('Denver') }));
    await waitFor(() =>
      expect(uncorrect).toHaveBeenCalledWith('a-quill', { id: 'm1-fixed', restore: 'm1' }),
    );
    expect(await within(railEl).findByText(bostonText)).toBeTruthy();
    expect(within(railEl).queryByText(fixedText)).toBeNull();
    expect(within(answer).queryByText(MEMORY_USED_SINCE.replaced)).toBeNull();
  });

  it('a fix saved from the rail shows under the answer at once', async () => {
    withAnswers();
    renderView();
    const railEl = await rail();
    fireEvent.click(
      await within(railEl).findByRole('button', { name: memoryFixLabel(bostonText) }),
    );
    await saveFix('Denver');

    const answer = await usedIn();
    expect(within(answer).getByText(MEMORY_USED_SINCE.replaced)).toBeTruthy();
    expect(within(answer).queryByRole('button', { name: memoryFixLabel('Boston') })).toBeNull();
  });

  it('a fix saved under one answer shows under another that used the same memory, and its Undo there too', async () => {
    withAnswers(
      { kind: 'user', id: 't3', text: 'And my brother?' },
      { kind: 'agent', id: 't4', text: 'Also Boston.', at: '2026-09-28T06:39:00.000Z', memoryUsed: { statements: [boston] } },
    );
    renderView();
    fireEvent.click(within(await usedIn(0)).getByRole('button', { name: memoryFixLabel('Boston') }));
    await saveFix('Denver');
    // Its own icon closes it at any time, and the undo waits in it.
    fireEvent.click(screen.getAllByRole('button', { name: MEMORIES_USED })[0]!);
    const second = await usedIn(1);
    expect(within(second).getByText(MEMORY_USED_SINCE.replaced)).toBeTruthy();
    expect(within(second).queryByRole('button')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: MEMORIES_USED })[1]!);
    fireEvent.click(within(await usedIn(0)).getByRole('button', { name: memoryUndoFixLabel('Denver') }));
    await waitFor(() => expect(uncorrect).toHaveBeenCalledTimes(1));
    await screen.findByRole('button', { name: memoryFixLabel('Boston') });
    fireEvent.click(screen.getAllByRole('button', { name: MEMORIES_USED })[0]!);
    expect(within(await usedIn(1)).getByRole('button', { name: memoryFixLabel('Boston') })).toBeTruthy();
  });

  it('what a reply changed and is undone there is so in the rail, and in the lists of the other replies', async () => {
    const denver = st('m2', { value: 'Denver', sourceTurnId: 't3' });
    withAnswers(
      { kind: 'user', id: 't3', text: 'No, I moved to Denver' },
      { kind: 'agent', id: 't4', text: 'Got it.', at: '2026-09-28T06:39:00.000Z', memoryChanged: [{ kind: 'fixed', before: [boston], after: denver }] },
    );
    recall.mockResolvedValue({ statements: [denver], degraded: [] });
    renderView();
    const railEl = await rail();
    await within(railEl).findByText(memoryStatementText(denver));

    recall.mockResolvedValue({ statements: [boston], degraded: [] });
    fireEvent.click(await screen.findByRole('button', { name: 'Memory updated' }));
    fireEvent.click(screen.getByRole('button', { name: memoryUndoFixLabel('Denver') }));
    await screen.findByRole('button', { name: 'Memory undone' });
    expect(uncorrect).toHaveBeenCalledWith('a-quill', { id: 'm2', restore: 'm1' });
    expect(await within(railEl).findByText(bostonText)).toBeTruthy();
    expect(within(railEl).queryByText(memoryStatementText(denver))).toBeNull();
    // Old news: it is not announced as learned, nor counted.
    expect(screen.queryByText(learnedAnnouncement(1))).toBeNull();
  });

  it('a memory that a reply saved and that is fixed in the rail since then has no Undo under that reply', async () => {
    const denver = st('m2', { value: 'Denver', sourceTurnId: 't3' });
    withAnswers({ kind: 'agent', id: 't4', text: 'Got it.', at: '2026-09-28T06:39:00.000Z', memoryChanged: [{ kind: 'fixed', before: [boston], after: denver }] });
    recall.mockResolvedValue({ statements: [denver], degraded: [] });
    renderView();
    const railEl = await rail();
    fireEvent.click(await within(railEl).findByRole('button', { name: memoryFixLabel(memoryStatementText(denver)) }));
    await saveFix('Reno');
    fireEvent.click(screen.getByRole('button', { name: 'Memory updated' }));
    expect(screen.getByRole('dialog', { name: 'Memory updated' })).toHaveTextContent('Denver');
    expect(screen.queryByRole('button', { name: memoryUndoFixLabel('Denver') })).toBeNull();
  });

  it('what was undone stays undone when a read that was on its way still says it isn’t', async () => {
    const forgot: ThreadMessage = { kind: 'agent', id: 't2', text: 'Forgotten.', at: '2026-09-28T06:38:00.000Z', memoryChanged: [{ kind: 'forgot', before: [boston] }] };
    const thread = (...more: ThreadMessage[]) => detail({ thread: [{ kind: 'user', id: 't1', text: 'Forget where I live' }, forgot, ...more] });
    setViewport(false);
    recall.mockResolvedValue({ statements: [], degraded: [] });
    unforget.mockResolvedValue({ restored: ['m1'] });
    agentMock.mockResolvedValue(thread());
    const { again } = renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Memory forgotten' }));
    let land = () => {};
    agentMock.mockReturnValue(new Promise((done) => { land = () => done(thread({ kind: 'user', id: 't3', text: 'Thanks' })); }));
    again({ version: 1 });
    fireEvent.click(screen.getByRole('button', { name: memoryUndoLabel('Boston') }));
    await screen.findByRole('button', { name: 'Memory undone' });
    await act(async () => land());
    expect(await screen.findByText('Thanks')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Memory undone' })).toBeTruthy();
  });

  it('the list stays open, with its undo, while the chat is read again and another reply comes in', async () => {
    withAnswers();
    const { again } = renderView();
    const answer = await usedIn();
    fireEvent.click(within(answer).getByRole('button', { name: memoryFixLabel('Boston') }));
    await saveFix('Denver');
    withAnswers(
      { kind: 'user', id: 't3', text: 'And my brother?' },
      { kind: 'agent', id: 't4', text: 'Also Boston.', at: '2026-09-28T06:39:00.000Z', memoryUsed: { statements: [boston] } },
    );
    again({ version: 1 });
    expect(await screen.findByText('Also Boston.')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: MEMORIES_USED })).toBe(answer);
    expect(within(answer).getByRole('button', { name: memoryUndoFixLabel('Denver') })).toBeTruthy();
  });

  it('the list goes when settings cover the chat, and doesn’t come back with it', async () => {
    withAnswers();
    const { again } = renderView();
    await usedIn();
    again({ settingsSection: 'instructions' });
    expect(screen.queryByRole('dialog', { name: MEMORIES_USED })).toBeNull();
    again({});
    expect((await screen.findByRole('button', { name: MEMORIES_USED })).getAttribute('aria-expanded')).toBe('false');
  });
});
