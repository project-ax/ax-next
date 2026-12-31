/**
 * "What I learned in this chat" as `AgentView` wires it (TASK-627): where the
 * block sits in the rail, and the parts that only exist because the rail is a
 * sheet aside below `lg` — the count on the toggle, the announcement while the
 * sheet is shut, and "from your message" closing the sheet before it jumps.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast, ToastRegion } from '@project-ax/ui';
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
import type { MemoryChanged, MemoryUsedStatement } from '@/lib/workspace-types';
import { HIGHLIGHT_ATTR, TURN_ID_ATTR } from '@/lib/thread-jump';
import { savedAs } from '@/test-utils/memory';
import { AgentView } from '../AgentView';
import {
  MEMORIES_USED,
  MEMORY_DIALOG_TITLE,
  MEMORY_FIX_SAVE,
  MEMORY_FORGET_THIS,
  MEMORY_FORGOTTEN,
  MEMORY_UPDATED,
  MEMORY_USED_SINCE,
  memoryFixLabel,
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
import { memoryText } from '../memory-text';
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
      forgetMemory: vi.fn(),
      artifact: vi.fn(),
      artifacts: vi.fn(async () => []),
      artifactsDownloadAllUrl: vi.fn(() => ''),
      artifactToken: vi.fn(async () => ({ url: 'http://127.0.0.1:9091/v/t', expiresAt: '2027-01-01T00:00:00Z' })),
    },
  };
});

const agentMock = vi.mocked(workspaceApi.agent);
const recall = vi.mocked(workspaceApi.recallMemory);
const events = vi.mocked(workspaceApi.memoryEvents);
const correct = vi.mocked(workspaceApi.correctMemory);
const uncorrect = vi.mocked(workspaceApi.uncorrectMemory);
const unforget = vi.mocked(workspaceApi.unforgetMemory);
const forget = vi.mocked(workspaceApi.forgetMemory);
const send = vi.mocked(workspaceApi.sendMessage);
const stream = vi.mocked(workspaceApi.streamReply);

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
  const view = ({ settingsSection = null, version = 0, chatCommand = null }: { settingsSection?: AgentSettingsSection | null; version?: number; chatCommand?: ComponentProps<typeof AgentView>['chatCommand'] } = {}) => (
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
        chatCommand={chatCommand}
        onChatCommandConsumed={() => {}}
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
    expect(screen.getByText('What Quill picked up in this chat. Something off? Fix it.')).toBeTruthy();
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

  it('has "See all memory" for someone the agent is only shared with too', async () => {
    agentMock.mockResolvedValue(detail({ agent: { ...quill, access: 'audience' } }));
    recall.mockResolvedValue({ statements: [st('a')], degraded: [] });
    const { onSettingsSection } = renderView();
    await expandLearned();
    fireEvent.click(await screen.findByRole('button', { name: LEARNED_SEE_ALL }));
    expect(onSettingsSection).toHaveBeenCalledWith('memory');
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
  const bostonText = memoryText(boston);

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
    correct.mockImplementation(savedAs('m1-fixed'));
    uncorrect.mockResolvedValue({ undone: true });
    forget.mockResolvedValue({ forgotten: true });
    unforget.mockResolvedValue({ restored: ['m1'] });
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

  const dialog = () => screen.findByRole('dialog', { name: MEMORY_DIALOG_TITLE });
  const dialogGoes = () => waitFor(() => expect(screen.queryByRole('dialog', { name: MEMORY_DIALOG_TITLE })).toBeNull());
  async function saveFix(value: string) {
    fireEvent.change(within(await dialog()).getByRole('textbox'), { target: { value } });
    fireEvent.click(within(await dialog()).getByRole('button', { name: MEMORY_FIX_SAVE }));
    await dialogGoes();
  }
  async function forgetIt() {
    fireEvent.click(within(await dialog()).getByRole('button', { name: MEMORY_FORGET_THIS }));
    await dialogGoes();
  }
  /** The row to press in a list under an answer. */
  const pressable = (list: HTMLElement) => within(list).queryByRole('button', { name: bostonText });

  it('someone the agent is only shared with sees both lists, and can press nothing in them', async () => {
    withAnswers();
    agentMock.mockResolvedValue({ ...(await agentMock('a-quill')), agent: { ...quill, access: 'audience' } });
    renderView();
    const railEl = await rail();
    expect(await within(railEl).findByText(bostonText)).toBeTruthy();
    expect(within(railEl).queryByRole('button', { name: /^(Fix|Forget)/ })).toBeNull();

    const answer = await usedIn();
    expect(within(answer).getByText(bostonText)).toBeTruthy();
    expect(within(answer).queryByRole('button')).toBeNull();
  });

  it('a fix saved under an answer shows in the rail at once, and its Undo puts the rail row back', async () => {
    withAnswers();
    renderView();
    const railEl = await rail();
    await within(railEl).findByText(bostonText);

    const answer = await usedIn();
    fireEvent.click(pressable(answer)!);
    await saveFix('Denver');

    const fixedText = memoryText({ ...boston, value: 'Denver' });
    expect(await within(railEl).findByText(fixedText)).toBeTruthy();
    expect(within(railEl).queryByText(bostonText)).toBeNull();
    // No re-read did it: the rail changed from the shared ledger alone.
    expect(recall.mock.calls.filter(([, asked]) => 'conversationId' in asked && asked.conversationId === 'c-now')).toHaveLength(1);
    expect(pressable(answer)).toBeNull();

    fireEvent.click(within(answer).getByRole('button', { name: memoryUndoFixLabel('Denver') }));
    await waitFor(() =>
      expect(uncorrect).toHaveBeenCalledWith('a-quill', {
        saved: [{ id: 'm1-fixed', value: 'Denver', replaced: ['m1'] }],
      }),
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
    expect(pressable(answer)).toBeNull();
  });

  it('what somebody wrote over the label is what the rail shows, and the dialog there', async () => {
    withAnswers();
    renderView();
    const railEl = await rail();
    fireEvent.click(await within(railEl).findByRole('button', { name: memoryFixLabel(bostonText) }));
    await saveFix('Moved away from: Boston');
    fireEvent.click(await within(railEl).findByRole('button', { name: memoryFixLabel('Moved away from: Boston') }));
    expect(within(await dialog()).getByRole('textbox')).toHaveValue('Moved away from: Boston');
    expect(await dialog()).toHaveTextContent('Saved by a person');
  });

  it('a memory forgotten under an answer leaves the rail at once, and its Undo brings it back there', async () => {
    withAnswers();
    renderView();
    const railEl = await rail();
    await within(railEl).findByText(bostonText);
    const answer = await usedIn();
    fireEvent.click(pressable(answer)!);
    await forgetIt();
    expect(forget.mock.calls).toEqual([['a-quill', ['m1'], { correctedToo: true }]]);
    expect(within(answer).getByText(MEMORY_FORGOTTEN)).toBeTruthy();
    expect(within(railEl).queryByText(bostonText)).toBeNull();
    // Its receipt is under the answer, and only there.
    expect(screen.getAllByText(MEMORY_FORGOTTEN)).toHaveLength(1);

    fireEvent.click(within(answer).getByRole('button', { name: memoryUndoLabel('Boston') }));
    expect(await within(railEl).findByText(bostonText)).toBeTruthy();
    expect(pressable(answer)).toBeTruthy();
    expect(recall.mock.calls.filter(([, asked]) => 'conversationId' in asked && asked.conversationId === 'c-now')).toHaveLength(1);
  });

  it('a memory forgotten in the rail says so under the answer at once, and its Undo there too', async () => {
    withAnswers();
    renderView();
    const railEl = await rail();
    const fixIt = () => within(railEl).findByRole('button', { name: memoryFixLabel(bostonText) });
    fireEvent.click(await fixIt());
    await forgetIt();
    // The receipt is where the row was, and stays there.
    expect(within(railEl).getByText(MEMORY_FORGOTTEN)).toBeTruthy();
    expect(within(railEl).queryByText(bostonText)).toBeNull();
    const answer = await usedIn();
    expect(within(answer).getByText(MEMORY_USED_SINCE.forgotten)).toBeTruthy();
    expect(pressable(answer)).toBeNull();

    fireEvent.click(within(railEl).getByRole('button', { name: memoryUndoLabel('Boston') }));
    await fixIt();
    expect(within(answer).queryByText(MEMORY_USED_SINCE.forgotten)).toBeNull();
    // It can be forgotten again, now from the other side: that takes it out of the rail, where it has no receipt.
    fireEvent.click(pressable(answer)!);
    await forgetIt();
    expect(within(railEl).queryByText(bostonText)).toBeNull();
  });

  it('a fix saved under one answer shows under another that used the same memory, and its Undo there too', async () => {
    withAnswers(
      { kind: 'user', id: 't3', text: 'And my brother?' },
      { kind: 'agent', id: 't4', text: 'Also Boston.', at: '2026-09-28T06:39:00.000Z', memoryUsed: { statements: [boston] } },
    );
    renderView();
    fireEvent.click(pressable(await usedIn(0))!);
    await saveFix('Denver');
    // Its own icon closes it at any time, and the undo waits in it.
    fireEvent.click(screen.getAllByRole('button', { name: MEMORIES_USED })[0]!);
    const second = await usedIn(1);
    expect(within(second).getByText(MEMORY_USED_SINCE.replaced)).toBeTruthy();
    expect(within(second).queryByRole('button')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: MEMORIES_USED })[1]!);
    fireEvent.click(within(await usedIn(0)).getByRole('button', { name: memoryUndoFixLabel('Denver') }));
    await waitFor(() => expect(uncorrect).toHaveBeenCalledTimes(1));
    await screen.findByRole('button', { name: bostonText });
    fireEvent.click(screen.getAllByRole('button', { name: MEMORIES_USED })[0]!);
    expect(pressable(await usedIn(1))).toBeTruthy();
  });

  it('the list stays open, with its undo, while the chat is read again and another reply comes in', async () => {
    withAnswers();
    const { again } = renderView();
    const answer = await usedIn();
    fireEvent.click(pressable(answer)!);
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

/*
  The words somebody types live nowhere but in the dialog, and what it is about can go while they type: the chat is read
  again after each reply, and the panel's list with it.
*/
describe('AgentView — the dialog stays, with its words, whatever goes behind it', () => {
  const ask: ThreadMessage = { kind: 'user', id: 't1', text: 'I just moved to Denver' };
  const answer = (over: Partial<Extract<ThreadMessage, { kind: 'agent' }>> = {}): ThreadMessage => ({
    kind: 'agent', id: 'r1', text: 'Done.', at: '2026-11-01T00:00:00.000Z', ...over,
  });
  const boston = st('m1', { aboutText: 'you', value: 'Boston', sourceTurnId: 't1' });
  const WORDS = 'Lives in: Denver, since the first of March';

  const field = () => screen.queryByRole('textbox', { name: 'What Quill should remember' });
  const inDialog = (name: string) => within(screen.getByRole('dialog', { name: MEMORY_DIALOG_TITLE })).getByRole('button', { name });
  const press = (el: HTMLElement) => act(async () => void fireEvent.click(el));
  /** Whatever that did has been done. */
  const settled = (ms = 50) => act(async () => void (await new Promise((done) => setTimeout(done, ms))));
  const checked = async (panel: string) =>
    within(await screen.findByRole('group', { name: 'Side panel' })).getByRole('radio', { name: panel }).getAttribute('aria-checked');

  async function typeInPanel() {
    recall.mockResolvedValue({ statements: [boston], degraded: [] });
    const view = renderView();
    await expandLearned();
    await press(await screen.findByRole('button', { name: memoryFixLabel(memoryText(boston)) }));
    fireEvent.change(field()!, { target: { value: WORDS } });
    return view;
  }

  beforeEach(() => {
    setViewport(false);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    correct.mockImplementation(savedAs('m1-fixed'));
    agentMock.mockResolvedValue(detail({ thread: [ask] }));
  });

  it('a reply comes in', async () => {
    const { again } = await typeInPanel();
    agentMock.mockResolvedValue(detail({ thread: [ask, answer()] }));
    again({ version: 1 });
    expect(await screen.findByText('Done.')).toBeTruthy();
    await settled();
    expect(field()).toHaveValue(WORDS);
  });

  describe('that reply made an artifact', () => {
    const plan = { artifactId: 'art-1', version: 1, title: 'Plan', kind: 'web', extension: 'HTML' } as const;
    const arrives = async (again: ReturnType<typeof renderView>['again'], version = 1) => {
      agentMock.mockResolvedValue(detail({ thread: [ask, answer({ artifacts: [{ ...plan, version }] })] }));
      again({ version });
      expect(await screen.findByText('Done.')).toBeTruthy();
      await settled();
    };
    beforeEach(() => {
      vi.mocked(workspaceApi.artifact).mockReturnValue(new Promise(() => {}));
      forget.mockResolvedValue({ forgotten: true });
    });

    it.each([
      ['Save', MEMORY_FIX_SAVE, MEMORY_UPDATED, memoryUndoFixLabel(WORDS)],
      ['Forget', MEMORY_FORGET_THIS, MEMORY_FORGOTTEN, memoryUndoLabel('Boston')],
    ])('the panel stays as it is, and after %s the receipt is there, with its Undo and the keyboard', async (_what, button, said, undo) => {
      const { again } = await typeInPanel();
      await arrives(again);
      expect(field()).toHaveValue(WORDS);

      await press(inDialog(button));
      await settled();
      expect(field()).toBeNull();
      // Nor does the next read of the chat open it.
      again({ version: 2 });
      await settled();
      expect(await checked('Memory')).toBe('true');
      expect(screen.getByRole('button', { name: undo })).toBeVisible();
      expect(document.activeElement).toHaveTextContent(said);
      expect(workspaceApi.artifact).not.toHaveBeenCalled();
    });

    it('after Cancel too, and the next one opens by itself again', async () => {
      const { again } = await typeInPanel();
      await arrives(again);
      await press(inDialog('Cancel'));
      await settled();
      expect(await checked('Memory')).toBe('true');
      expect(workspaceApi.artifact).not.toHaveBeenCalled();

      await arrives(again, 2);
      expect(await checked('Artifacts')).toBe('true');
      expect(workspaceApi.artifact).toHaveBeenCalledWith('art-1');
    });

    it('on a phone it never does: Artifacts still starts with the list', async () => {
      setViewport(true);
      const { again } = renderView();
      await screen.findByRole('group', { name: 'Side panel' });
      await arrives(again);
      expect(await checked('Artifacts')).toBe('false');
      await press(screen.getByRole('radio', { name: 'Artifacts' }));
      await settled();
      expect(workspaceApi.artifacts).toHaveBeenCalled();
      expect(workspaceApi.artifact).not.toHaveBeenCalled();
    });

    it('with no dialog open, it opens by itself', async () => {
      recall.mockResolvedValue({ statements: [boston], degraded: [] });
      const { again } = renderView();
      await expandLearned();
      expect(await checked('Memory')).toBe('true');
      await arrives(again);
      expect(await checked('Artifacts')).toBe('true');
      expect(workspaceApi.artifact).toHaveBeenCalledWith('art-1');
    });
  });

  it('it was the only memory in the panel, and the next read is without it', async () => {
    await typeInPanel();
    await streamOpen();
    await batch([]);
    await settled();
    expect(screen.getByText(LEARNED_NOTHING_NEW)).toBeTruthy();
    expect(field()).toHaveValue(WORDS);

    await press(inDialog(MEMORY_FIX_SAVE));
    expect(correct).toHaveBeenCalledWith('a-quill', { ids: ['m1'], value: WORDS });
    expect(field()).toBeNull();
  });

  it('the host restarts, and something before it says for a moment that there is no memory', async () => {
    let end: (how: 'ended') => void = () => {};
    events.mockImplementationOnce((_c, onFrame) => {
      push = onFrame;
      return new Promise((done) => { end = done; });
    });
    events.mockResolvedValueOnce('unavailable');
    await typeInPanel();
    await streamOpen();
    await act(async () => end('ended'));
    // It asks again after two seconds.
    await waitFor(() => expect(events).toHaveBeenCalledTimes(2), { timeout: 4_000 });
    await waitFor(() => expect(screen.queryByRole('region', { name: LEARNED_TITLE, hidden: true })).toBeNull());
    expect(field()).toHaveValue(WORDS);
  });

  describe('under a reply, when the chat comes without what the reply used', () => {
    const read = (...statements: MemoryUsedStatement[]) =>
      agentMock.mockResolvedValue(detail({ thread: [ask, answer(statements.length > 0 ? { memoryUsed: { statements } } : {})] }));
    const used = () => screen.queryByRole('dialog', { name: MEMORIES_USED, hidden: true });

    async function typeUnderReply() {
      read(boston);
      const { again } = renderView();
      await press(await screen.findByRole('button', { name: MEMORIES_USED }));
      await press(await screen.findByRole('button', { name: memoryText(boston) }));
      fireEvent.change(field()!, { target: { value: WORDS } });
      read();
      again({ version: 1 });
      await settled();
      expect(field()).toHaveValue(WORDS);
      return again;
    }

    it('what is saved then can still be undone, until the list is closed', async () => {
      await typeUnderReply();
      await press(inDialog(MEMORY_FIX_SAVE));
      await waitFor(() => expect(field()).toBeNull());
      const undo = within(used()!).getByRole('button', { name: memoryUndoFixLabel(WORDS) });
      await waitFor(() => expect(used()!.contains(document.activeElement)).toBe(true));
      fireEvent.keyDown(undo, { key: 'Escape' });
      await waitFor(() => expect(used()).toBeNull());
      expect(screen.queryByRole('button', { name: MEMORIES_USED })).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Conversation with Quill' }));
    });

    it('and Cancel goes back to the list, which is what the chat says once it has that again', async () => {
      const again = await typeUnderReply();
      await press(inDialog('Cancel'));
      expect(field()).toBeNull();
      expect(within(used()!).getByRole('button', { name: memoryText(boston) })).toBeTruthy();

      read({ ...boston, closedSince: 'replaced' });
      again({ version: 2 });
      expect(await within(used()!).findByText(MEMORY_USED_SINCE.replaced)).toBeTruthy();
    });
  });
});

/*
  What became of a change isn't the page's to work out: somebody can have fixed or forgotten that memory since. The chat
  is read again, and says it.
*/
describe('AgentView — after Undo, a reply says what the chat says', () => {
  const boston = st('m1', { value: 'Boston', sourceTurnId: 't1' });
  const denver = st('m2', { value: 'Denver', sourceTurnId: 't3' });
  const forgot: MemoryChanged = { id: 'c1', kind: 'forgot', before: [boston] };
  const fixed: MemoryChanged = { id: 'c2', kind: 'fixed', before: [boston], after: denver };
  const FORGET = memoryUndoLabel('Boston');
  const FIX = memoryUndoFixLabel('Denver');
  const SINCE = 'This changed again since, so we left it as it is.';
  const UNCHECKED = 'We couldn’t check whether that worked.';

  let ids = 0;
  const said = (text: string, over: Partial<Extract<ThreadMessage, { kind: 'agent' }>> = {}): ThreadMessage[] => {
    const n = ++ids;
    return [
      { kind: 'user', id: `u${n}`, text: `Question ${n}` },
      { kind: 'agent', id: `r${n}`, text, at: '2026-09-28T06:38:00.000Z', ...over },
    ];
  };
  /** The next reads of the chat. */
  const reads = (...messages: ThreadMessage[]) => agentMock.mockResolvedValue(detail({ thread: messages }));
  /** One read of it that takes until `land`. */
  const readsLater = (...messages: ThreadMessage[]) => {
    let land = () => {};
    agentMock.mockReturnValueOnce(new Promise((done) => { land = () => done(detail({ thread: messages })); }));
    return () => act(async () => land());
  };
  const open = async (name: string, at = 0) => {
    const icon = (await screen.findAllByRole('button', { name }))[at]!;
    fireEvent.click(icon);
    return screen.getByRole('dialog', { name });
  };
  const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
  const words = () => screen.getAllByRole('button', { name: /^Memor(y|ies) / }).map((b) => b.getAttribute('aria-label'));

  beforeEach(() => {
    ids = 0;
    setViewport(false);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    unforget.mockResolvedValue({ restored: ['m1'] });
    uncorrect.mockResolvedValue({ undone: true });
    forget.mockResolvedValue({ forgotten: true });
  });
  afterEach(() => act(() => toast.dismissAll()));

  it('the memory was forgotten in the rail since: it isn’t changed back, and nobody says so', async () => {
    recall.mockResolvedValue({ statements: [denver], degraded: [] });
    reads(...said('Got it.', { memoryChanged: [fixed] }));
    renderView();
    await expandLearned();
    const rail = await screen.findByRole('region', { name: LEARNED_TITLE });
    fireEvent.click(await within(rail).findByRole('button', { name: memoryFixLabel(memoryText(denver)) }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: MEMORY_DIALOG_TITLE })).getByRole('button', { name: MEMORY_FORGET_THIS }));
    await waitFor(() => expect(forget).toHaveBeenCalledWith('a-quill', ['m2'], { correctedToo: true }));

    await open('Memory updated');
    uncorrect.mockResolvedValue({ undone: false });
    ids = 0;
    reads(...said('Got it.', { memoryChanged: [{ ...fixed, final: true }] }));
    await press(FIX);
    const popover = screen.getByRole('dialog', { name: 'Memory updated' });
    expect(within(popover).getByText(SINCE)).toBeTruthy();
    expect(popover).not.toHaveTextContent('Changed back');
    expect(within(popover).queryByRole('button')).toBeNull();
  });

  it('a memory that was brought back and is replaced since is so under the reply that used it', async () => {
    const thread = (closedSince: 'forgotten' | 'replaced' | undefined, change: MemoryChanged) => {
      ids = 0;
      return [
        ...said('Boston.', { memoryUsed: { statements: [{ ...boston, ...(closedSince !== undefined ? { closedSince } : {}) }] } }),
        ...said('Forgotten.', { memoryChanged: [change] }),
      ];
    };
    reads(...thread('forgotten', forgot));
    const { again } = renderView();
    await open('Memory forgotten');
    reads(...thread(undefined, { ...forgot, undone: true }));
    await press(FORGET);
    expect(words()).toEqual([MEMORIES_USED, 'Memory undone']);
    expect(within(await open(MEMORIES_USED)).getByRole('button', { name: memoryText(boston) })).toBeTruthy();

    reads(...thread('replaced', { ...forgot, undone: true }), ...said('Got it.', { memoryChanged: [{ id: 'c3', kind: 'saved', before: [], after: denver }] }));
    again({ version: 1 });
    await screen.findByText('Got it.');
    const used = screen.getByRole('dialog', { name: MEMORIES_USED });
    expect(within(used).getByText(MEMORY_USED_SINCE.replaced)).toBeTruthy();
    expect(within(used).queryByRole('button', { name: memoryText(boston) })).toBeNull();
  });

  it('two replies forgot the same: the Undo of the first is so under both', async () => {
    const thread = (over: Partial<MemoryChanged>) => {
      ids = 0;
      return [...said('Forgotten.', { memoryChanged: [{ ...forgot, ...over }] }), ...said('It was gone already.', { memoryChanged: [{ ...forgot, id: 'c9', ...over }] })];
    };
    reads(...thread({}));
    renderView();
    await open('Memory forgotten');
    reads(...thread({ undone: true }));
    await press(FORGET);
    expect(words()).toEqual(['Memory undone', 'Memory undone']);
  });

  it('a read from before the Undo doesn’t land over it', async () => {
    const thread = (over: Partial<MemoryChanged> = {}) => { ids = 0; return said('Forgotten.', { memoryChanged: [{ ...forgot, ...over }] }); };
    reads(...thread());
    const { again } = renderView();
    await open('Memory forgotten');
    const landOld = readsLater(...thread(), ...said('Old news.'));
    again({ version: 1 });
    reads(...thread({ undone: true }));
    await press(FORGET);
    expect(words()).toEqual(['Memory undone']);
    await landOld();
    expect(words()).toEqual(['Memory undone']);
    expect(screen.queryByText('Old news.')).toBeNull();
  });

  it('a newer read is as good as its own', async () => {
    const thread = (over: Partial<MemoryChanged> = {}) => { ids = 0; return said('Forgotten.', { memoryChanged: [{ ...forgot, ...over }] }); };
    reads(...thread());
    const { again } = renderView();
    const popover = await open('Memory forgotten');
    const landOwn = readsLater(...thread({ undone: true }));
    await press(FORGET);
    const landNewer = readsLater(...thread({ undone: true }));
    again({ version: 1 });
    await landOwn();
    expect(within(popover).getByRole('button', { name: FORGET })).toHaveAttribute('aria-busy', 'true');
    await landNewer();
    expect(popover).toHaveTextContent('Quill remembers this again.');
    // Its own, the newer one, and the first. Nobody asked a fourth time.
    expect(agentMock).toHaveBeenCalledTimes(3);
  });

  it('two Undos at once both find out', async () => {
    const thread = (over: Partial<MemoryChanged> = {}) => { ids = 0; return said('Done, both.', { memoryChanged: [{ ...forgot, ...over }, { ...fixed, id: 'c3', kind: 'saved', before: [], ...over }] }); };
    reads(...thread());
    renderView();
    const popover = await open('Memory updated');
    const landOne = readsLater(...thread());
    const landTwo = readsLater(...thread({ undone: true }));
    await press(FORGET);
    await press('Undo saving: Denver');
    await landOne();
    await landTwo();
    expect(popover).toHaveTextContent('Quill remembers this again.');
    expect(popover).toHaveTextContent('Changed back.');
    expect(agentMock).toHaveBeenCalledTimes(3);
  });

  it('the chat can’t be read after it: it says that, and pressing again finds out', async () => {
    const thread = (over: Partial<MemoryChanged> = {}) => { ids = 0; return said('Forgotten.', { memoryChanged: [{ ...forgot, ...over }] }); };
    reads(...thread());
    renderView();
    const popover = await open('Memory forgotten');
    agentMock.mockRejectedValueOnce(new Error('offline'));
    await press(FORGET);
    expect(within(popover).getByRole('alert')).toHaveTextContent(UNCHECKED);
    expect(words()).toEqual(['Memory forgotten']);
    unforget.mockResolvedValue({ restored: [] });
    reads(...thread({ undone: true }));
    await act(async () => void fireEvent.click(within(popover).getByRole('button', { name: 'Try again' })));
    expect(popover).toHaveTextContent('Quill remembers this again.');
  });

  it('the chat comes without its memories after it: that is said on the page, because the reply can’t', async () => {
    reads(...said('Forgotten.', { memoryChanged: [forgot] }));
    render(<ToastRegion />);
    renderView();
    await open('Memory forgotten');
    ids = 0;
    reads(...said('Forgotten.'));
    await press(FORGET);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await within(screen.getByRole('region', { name: 'Notifications' })).findByText(UNCHECKED)).toBeTruthy();
  });

  it('nothing is said to somebody who has gone to another chat', async () => {
    reads(...said('Forgotten.', { memoryChanged: [forgot] }));
    render(<ToastRegion />);
    const { again } = renderView();
    await open('Memory forgotten');
    let answer = () => {};
    unforget.mockReturnValueOnce(new Promise((done) => { answer = () => done({ restored: ['m1'] }); }));
    await press(FORGET);
    agentMock.mockResolvedValue(detail({ conversationId: 'c-other', thread: said('Another chat.') }));
    again({ chatCommand: { kind: 'open', agentId: 'a-quill', conversationId: 'c-other', nonce: 1 } });
    await screen.findByText('Another chat.');
    const soFar = agentMock.mock.calls.length;
    await act(async () => answer());
    await act(async () => void (await new Promise((later) => setTimeout(later, 20))));
    expect(within(screen.getByRole('region', { name: 'Notifications' })).queryByText(UNCHECKED)).toBeNull();
    expect(agentMock).toHaveBeenCalledTimes(soFar);
  });

  it('an answer that is being written goes on', async () => {
    const before = said('Forgotten.', { memoryChanged: [forgot] });
    const after = (() => { ids = 0; return said('Forgotten.', { memoryChanged: [{ ...forgot, undone: true }] }); })();
    reads(...before);
    renderView();
    let live: Parameters<typeof workspaceApi.streamReply>[1] | null = null;
    let signal: AbortSignal | undefined;
    send.mockResolvedValue({ conversationId: 'c-now', reqId: 'req-1' } as never);
    stream.mockImplementation((_id, handlers) => { live = handlers; signal = handlers.signal; return new Promise(() => {}); });
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'And what is new?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(live).not.toBeNull());
    await act(async () => live!.onText('Two things'));

    await open('Memory forgotten');
    agentMock.mockResolvedValue(detail({ thread: [...after, { kind: 'user', id: 'u2', text: 'And what is new?' }], liveReqId: 'req-1' }));
    await press(FORGET);
    expect(words()).toEqual(['Memory undone']);
    expect(screen.getAllByText('And what is new?')).toHaveLength(1);
    expect(screen.getByText('Two things')).toBeTruthy();
    expect(signal?.aborted).not.toBe(true);
    expect(stream).toHaveBeenCalledTimes(1);
    await act(async () => live!.onText(' happened.'));
    expect(screen.getByText('Two things happened.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it('the rail follows, as nothing new', async () => {
    const thread = (over: Partial<MemoryChanged> = {}) => { ids = 0; return said('Got it.', { memoryChanged: [{ ...fixed, ...over }] }); };
    reads(...thread());
    recall.mockResolvedValue({ statements: [denver], degraded: [] });
    renderView();
    await expandLearned();
    const rail = await screen.findByRole('region', { name: LEARNED_TITLE });
    await within(rail).findByText(memoryText(denver));
    await open('Memory updated');
    reads(...thread({ undone: true }));
    recall.mockResolvedValue({ statements: [boston], degraded: [] });
    await press(FIX);
    expect(await within(rail).findByText(memoryText(boston))).toBeTruthy();
    expect(within(rail).queryByText(memoryText(denver))).toBeNull();
    expect(screen.queryByText(learnedAnnouncement(1))).toBeNull();
    expect(screen.queryByRole('radio', { name: learnedToggleLabel(1) })).toBeNull();
  });
});

/*
  The agent changed a memory because it was asked to. The stream doesn't say so, and the panel went on listing what the
  reply beside it said was forgotten.
*/
describe('AgentView — the panel beside the chat follows what a reply changed', () => {
  const boston = st('m1', { value: 'Boston', sourceTurnId: 't1' });
  const denver = st('m2', { value: 'Denver', sourceTurnId: 't3' });
  const forgot: MemoryChanged = { id: 'c1', kind: 'forgot', before: [boston] };
  const fixed: MemoryChanged = { id: 'c2', kind: 'fixed', before: [boston], after: denver };
  const noted: ThreadMessage[] = [
    { kind: 'user', id: 'u1', text: 'I live in Boston.' },
    { kind: 'agent', id: 'r1', text: 'Noted.', at: '2026-09-28T06:38:00.000Z' },
  ];
  const answered = (...memoryChanged: MemoryChanged[]): ThreadMessage[] => [
    ...noted,
    { kind: 'user', id: 'u2', text: 'That is not right.' },
    { kind: 'agent', id: 'r2', text: 'Done.', at: '2026-09-28T06:40:00.000Z', memoryChanged },
  ];
  const lists = (...statements: FactMemoryStatement[]) => recall.mockResolvedValue({ statements, degraded: [] });
  const chatIs = (thread: ThreadMessage[], over: Partial<AgentDetail> = {}) => agentMock.mockResolvedValue(detail({ thread, ...over }));
  const settled = () => act(async () => void (await new Promise((later) => setTimeout(later, 20))));
  const panel = () => screen.findByRole('region', { name: LEARNED_TITLE });
  const isListed = (rail: HTMLElement, row: FactMemoryStatement) => within(rail).queryByText(memoryText(row)) !== null;
  const expectNothingNew = () => {
    expect(screen.queryByText(learnedAnnouncement(1))).toBeNull();
    expect(screen.queryByRole('radio', { name: learnedToggleLabel(1) })).toBeNull();
  };

  /** The chat has learned Boston, and the panel lists it. */
  async function learnedBoston() {
    setViewport(false);
    lists(boston);
    chatIs(noted);
    const { again } = renderView();
    await streamOpen();
    await expandLearned();
    const rail = await panel();
    expect(await within(rail).findByText(memoryText(boston))).toBeTruthy();
    expect(recall).toHaveBeenCalledTimes(1);
    return { rail, again };
  }

  const CASES: [string, MemoryChanged, FactMemoryStatement[]][] = [
    ['forgot', forgot, []],
    ['fixed', fixed, [denver]],
  ];

  it.each(CASES)('%s, in a turn that ends here', async (_kind, change, left) => {
    const { rail } = await learnedBoston();
    let live: Parameters<typeof workspaceApi.streamReply>[1] | null = null;
    send.mockResolvedValue({ conversationId: 'c-now', reqId: 'req-1' } as never);
    stream.mockImplementation((_id, handlers) => { live = handlers; return new Promise(() => {}); });
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'That is not right.' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(live).not.toBeNull());
    await act(async () => live!.onText('Done.'));
    expect(recall).toHaveBeenCalledTimes(1);

    lists(...left);
    chatIs(answered(change));
    await act(async () => live!.onDone());
    await waitFor(() => expect(isListed(rail, boston)).toBe(false));
    expect(left.every((row) => isListed(rail, row))).toBe(true);
    await settled();
    expect(recall).toHaveBeenCalledTimes(2);
    expectNothingNew();
  });

  it.each(CASES)('%s, when the chat is read again, once for each change', async (_kind, change, left) => {
    const { rail, again } = await learnedBoston();
    lists(...left);
    chatIs(answered(change));
    again({ version: 1 });
    await waitFor(() => expect(isListed(rail, boston)).toBe(false));
    expect(left.every((row) => isListed(rail, row))).toBe(true);
    expectNothingNew();
    expect(recall).toHaveBeenCalledTimes(2);

    // The same change again is no news.
    again({ version: 2 });
    await waitFor(() => expect(agentMock).toHaveBeenCalledTimes(3));
    await settled();
    expect(recall).toHaveBeenCalledTimes(2);
  });

  it('a chat opened with changes in it reads its list once', async () => {
    setViewport(false);
    lists(denver);
    chatIs(answered(fixed));
    renderView();
    await streamOpen();
    await expandLearned();
    expect(await within(await panel()).findByText(memoryText(denver))).toBeTruthy();
    await settled();
    expect(recall).toHaveBeenCalledTimes(1);
  });

  it('and so does each chat somebody goes to, there and back', async () => {
    const { again } = await learnedBoston();
    const other = (nonce: number, conversationId: string) => again({ chatCommand: { kind: 'open', agentId: 'a-quill', conversationId, nonce } });

    lists();
    chatIs([{ kind: 'agent', id: 'r9', text: 'Another chat.', at: '2026-09-28T06:41:00.000Z', memoryChanged: [{ ...forgot, id: 'c9' }] }], { conversationId: 'c-other' });
    other(1, 'c-other');
    await screen.findByText('Another chat.');
    await settled();
    expect(recall.mock.calls.map(([, q]) => q)).toEqual([{ conversationId: 'c-now' }, { conversationId: 'c-other' }]);

    // It has changed since, elsewhere. Going back reads the list anyway.
    chatIs(answered(forgot));
    other(2, 'c-now');
    await screen.findByText('Done.');
    await settled();
    expect(recall.mock.calls.map(([, q]) => q)).toEqual([{ conversationId: 'c-now' }, { conversationId: 'c-other' }, { conversationId: 'c-now' }]);
  });

  it('also when what was in between was a new chat with nothing in it', async () => {
    const { again } = await learnedBoston();
    again({ chatCommand: { kind: 'new', agentId: 'a-quill', nonce: 1 } });
    await waitFor(() => expect(screen.queryByText('Noted.')).toBeNull());

    lists();
    chatIs(answered(forgot));
    again({ chatCommand: { kind: 'open', agentId: 'a-quill', conversationId: 'c-now', nonce: 2 } });
    await screen.findByText('Done.');
    await settled();
    expect(recall).toHaveBeenCalledTimes(2);
  });

  it('in a chat that began here, the first reply counts', async () => {
    setViewport(false);
    lists();
    chatIs([], { conversationId: null });
    renderView();
    await openMemory();
    const box = await screen.findByPlaceholderText('Message Quill');
    let live: Parameters<typeof workspaceApi.streamReply>[1] | null = null;
    send.mockResolvedValue({ conversationId: 'c-new', reqId: 'req-1' } as never);
    stream.mockImplementation((_id, handlers) => { live = handlers; return new Promise(() => {}); });
    chatIs([{ kind: 'user', id: 'u1', text: 'I live in Denver now.' }], { conversationId: 'c-new' });
    fireEvent.change(box, { target: { value: 'I live in Denver now.' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(live).not.toBeNull());
    await streamOpen();
    expect(recall).toHaveBeenCalledTimes(1);

    lists(denver);
    chatIs([
      { kind: 'user', id: 'u1', text: 'I live in Denver now.' },
      { kind: 'agent', id: 'r1', text: 'Done.', at: '2026-09-28T06:38:00.000Z', memoryChanged: [fixed] },
    ], { conversationId: 'c-new' });
    await act(async () => live!.onDone());
    await expandLearned();
    expect(await within(await panel()).findByText(memoryText(denver))).toBeTruthy();
    expectNothingNew();
    expect(recall).toHaveBeenCalledTimes(2);
  });

  it('its Undo is one more read, not two', async () => {
    const { rail, again } = await learnedBoston();
    lists();
    chatIs(answered(forgot));
    again({ version: 1 });
    await waitFor(() => expect(isListed(rail, boston)).toBe(false));

    lists(boston);
    chatIs(answered({ ...forgot, undone: true }));
    unforget.mockResolvedValue({ restored: ['m1'] });
    fireEvent.click(await screen.findByRole('button', { name: 'Memory forgotten' }));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: memoryUndoLabel('Boston') })));
    await waitFor(() => expect(isListed(rail, boston)).toBe(true));
    await settled();
    expect(recall).toHaveBeenCalledTimes(3);
    expectNothingNew();
  });
});
