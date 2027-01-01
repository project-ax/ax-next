/**
 * The rail's "What I learned in this chat" block (TASK-627), driven through
 * the real `useConversationMemory` with the network mocked — so a Fix or a
 * Forget is checked against the list the person actually sees, not against a
 * stub that cannot change.
 */
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  workspaceApi,
  type FactMemoryStatement,
  type MemoryEventFrame,
} from '@/lib/workspace-api';
import { useConversationMemory } from '@/lib/use-conversation-memory';
import {
  jumpToSource,
  HIGHLIGHT_ATTR,
  TURN_ID_ATTR,
  type TurnSource,
} from '@/lib/thread-jump';
import { isChatKept } from '@/lib/kept-chat';
import type { AgentAccess } from '@/lib/workspace-types';
import { expectDocumentOrder } from '@/test-utils/document-order';
import { savedAs } from '@/test-utils/memory';
import { toast, ToastRegion } from '@project-ax/ui';
import { LearnedAnnouncer, LearnedInChat, LEARNED_ROW_CAP } from '../LearnedInChat';
import {
  LEARNED_EARLIER,
  LEARNED_EXTRACTING,
  LEARNED_FROM_MY_REPLY,
  LEARNED_FROM_YOUR_MESSAGE,
  LEARNED_NOTHING_NEW,
  LEARNED_NOT_ENABLED,
  LEARNED_PAUSED,
  LEARNED_PAUSED_ACTION,
  LEARNED_READ_FAILED,
  LEARNED_READ_FAILED_ACTION,
  LEARNED_SAVE_FAILED,
  LEARNED_SEE_ALL,
  LEARNED_TITLE,
  MEMORY_DIALOG_TITLE,
  MEMORY_FIX_SAVE,
  MEMORY_FIX_UNDO_FAILED,
  MEMORY_FIX_UNDONE,
  MEMORY_FORGET_THIS,
  MEMORY_FORGOTTEN,
  MEMORY_RESTORED,
  MEMORY_UPDATED,
  learnedAnnouncement,
  learnedMore,
  learnedNewBadge,
  learnedSourceLabel,
  memoryFixLabel,
  MEMORY_UNDO_FAILED,
  memoryUndoFixLabel,
  memoryUndoLabel,
} from '../memory-copy';
import { memoryText } from '../memory-text';

/**
 * Text a person can SEE: leaves out the receipt's screen-reader announcer
 * (TASK-651), which says "Remembered again." / "Fix undone." a second time.
 */
const VISIBLE = { ignore: 'script, style, .ax-sr-only' };

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      recallMemory: vi.fn(),
      memoryEvents: vi.fn(),
      correctMemory: vi.fn(),
      forgetMemory: vi.fn(),
      unforgetMemory: vi.fn(),
      uncorrectMemory: vi.fn(),
    },
  };
});

const recall = vi.mocked(workspaceApi.recallMemory);
const events = vi.mocked(workspaceApi.memoryEvents);
const correct = vi.mocked(workspaceApi.correctMemory);
const forget = vi.mocked(workspaceApi.forgetMemory);
const unforget = vi.mocked(workspaceApi.unforgetMemory);
const uncorrect = vi.mocked(workspaceApi.uncorrectMemory);

function st(id: string, over: Partial<FactMemoryStatement> = {}): FactMemoryStatement {
  return {
    id,
    about: 'user',
    relation: 'likes',
    value: `value ${id}`,
    when: '2026-09-01T00:00:00.000Z',
    ...over,
  };
}

let push: (f: MemoryEventFrame) => void = () => {};

function Harness({
  enabled = true,
  conversationId = 'c1',
  onJump = vi.fn(),
  onSeeAll = vi.fn(),
  onOpenModelKeys,
  sources = new Map(),
  panel = false,
  access = 'creator',
}: {
  enabled?: boolean;
  conversationId?: string | null;
  onJump?: (id: string) => void;
  onSeeAll?: () => void;
  onOpenModelKeys?: () => void;
  sources?: ReadonlyMap<string, TurnSource>;
  panel?: boolean;
  access?: AgentAccess;
}) {
  const memory = useConversationMemory({
    agentId: 'a1',
    conversationId,
    enabled,
    announce: learnedAnnouncement,
  });
  return (
    <>
      <LearnedInChat
        memory={memory}
        agentId="a1"
        access={access}
        onOpenModelKeys={onOpenModelKeys}
        onJumpToSource={onJump}
        sourceOf={(turnId) => sources.get(turnId)}
        onSeeAll={onSeeAll}
        panel={panel}
      />
      <LearnedAnnouncer announcement={memory.announcement} />
    </>
  );
}

/** The panel in a sheet: its memory outlives it. */
function Shut() {
  const [isShown, setIsShown] = useState(true);
  const memory = useConversationMemory({ agentId: 'a1', conversationId: 'c1', enabled: true, announce: learnedAnnouncement });
  return (
    <>
      <button onClick={() => setIsShown(!isShown)}>Panel</button>
      {isShown && <LearnedInChat memory={memory} agentId="a1" access="creator" onJumpToSource={vi.fn()} sourceOf={() => undefined} onSeeAll={vi.fn()} panel />}
    </>
  );
}

/** Rows recorded by a live pass: re-read returns them, then a `recorded` frame. */
async function recordBatch(all: FactMemoryStatement[], ids: string[]) {
  recall.mockResolvedValueOnce({ statements: all, degraded: [] });
  act(() => push({ kind: 'activity', state: 'recorded', statementIds: ids }));
}

let observers: { cb: IntersectionObserverCallback; el: Element | null }[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  events.mockImplementation((_c, onFrame) => {
    push = onFrame;
    return new Promise(() => {});
  });
  recall.mockResolvedValue({ statements: [], degraded: [] });
  observers = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private readonly entry: { cb: IntersectionObserverCallback; el: Element | null };
      constructor(cb: IntersectionObserverCallback) {
        this.entry = { cb, el: null };
        observers.push(this.entry);
      }
      observe(el: Element) {
        this.entry.el = el;
      }
      disconnect() {
        observers = observers.filter((o) => o !== this.entry);
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function scrollIntoView() {
  act(() => {
    for (const o of observers) {
      o.cb(
        [{ isIntersecting: true, target: o.el } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    }
  });
}

describe('LearnedInChat — compact disclosure', () => {
  it('hides a successful empty read and disabled memory', async () => {
    const { unmount } = render(<Harness />);
    await waitFor(() => expect(events).toHaveBeenCalled());
    expect(screen.queryByText(LEARNED_TITLE)).toBeNull();
    expect(screen.queryByText(LEARNED_NOTHING_NEW)).toBeNull();
    unmount();
    render(<Harness enabled={false} />);
    expect(screen.queryByText(LEARNED_TITLE)).toBeNull();
  });

  it('starts collapsed, shows the total, and retains rows/actions across toggles', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a'), st('b')], degraded: [] });
    render(<Harness />);
    const toggle = await screen.findByRole('button', { name: /Learned in this chat · 2/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(memoryText(st('a')))).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: memoryFixLabel(memoryText(st('a'))) })).toBeTruthy();
    expect(screen.getByRole('button', { name: LEARNED_SEE_ALL })).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByRole('button', { name: LEARNED_SEE_ALL })).toBeNull();
    await recordBatch([st('a'), st('b'), st('c')], ['c']);
    await screen.findByRole('button', { name: /Learned in this chat · 3/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByText(memoryText(st('c')))).toBeTruthy();
    expect(recall).toHaveBeenCalledTimes(2);
  });

  it('shows compact paused and failed states without facts, with recovery behind the disclosure', async () => {
    render(<Harness onOpenModelKeys={vi.fn()} />);
    await waitFor(() => expect(events).toHaveBeenCalled());
    act(() => push({ kind: 'status', extraction: 'paused', conversation: 'idle' }));
    expect(screen.getByText('Memory is paused')).toBeTruthy();
    expect(screen.queryByText(LEARNED_PAUSED)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Learned in this chat/ }));
    expect(screen.getByRole('button', { name: LEARNED_PAUSED_ACTION })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Learned in this chat/ }));
    act(() => push({ kind: 'status', extraction: 'ok', conversation: 'idle' }));
    act(() => push({ kind: 'activity', state: 'failed', statementIds: [] }));
    expect(screen.getByText("Couldn't save memory")).toBeTruthy();
    expect(screen.queryByText(LEARNED_SAVE_FAILED)).toBeNull();
  });

  it('is a region named by its title alone, open or closed', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a'), st('b')], degraded: [] });
    render(<Harness />);
    const toggle = await screen.findByRole('button', { name: /Learned in this chat · 2/ });
    // aria-labelledby points at the title's words, not the whole toggle: a landmark list reads "Learned in this
    // chat", without the count.
    const region = screen.getByRole('region', { name: LEARNED_TITLE });
    expect(region).toContainElement(toggle);
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('region', { name: LEARNED_TITLE })).toBe(region);
  });

  it('the status line shows while closed, outside the toggle, and sits between it and the content when open', async () => {
    render(<Harness onOpenModelKeys={vi.fn()} />);
    await waitFor(() => expect(events).toHaveBeenCalled());
    act(() => push({ kind: 'status', extraction: 'paused', conversation: 'idle' }));

    const toggle = screen.getByRole('button', { name: /^Learned in this chat/ });
    const status = screen.getByText('Memory is paused');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // Inside the button it would become part of the toggle's name.
    expect(toggle).not.toContainElement(status);
    // The line itself is the live region, so a change of state is announced, not only drawn. A region around it would
    // pass a closest() check and speak the toggle's words as well.
    expect(status).toHaveAttribute('role', 'status');

    fireEvent.click(toggle);
    expectDocumentOrder([
      toggle,
      screen.getByText('Memory is paused'),
      screen.getByRole('button', { name: LEARNED_PAUSED_ACTION }),
    ]);
    // The same node, open and closed: a live region put back in the document can be read out again or miss its next
    // change. The order check above finds the line again on purpose, so it can't see this.
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Memory is paused')).toBe(status);
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Memory is paused')).toBe(status);
  });

  it('stays open while an empty read hides it, and comes back open with a batch', async () => {
    // Opened while the first read is still loading: the toggle is there, over the loading line.
    render(<Harness />);
    const toggle = screen.getByRole('button', { name: /^Learned in this chat/ });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    // The read comes back empty, and the block draws nothing at all, toggle included.
    await waitFor(() => expect(events).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Learned in this chat/ })).toBeNull());

    // A live pass records two rows. The block comes back with a new toggle, still open: the person's choice is held
    // here (`open`, `onOpenChange`), not in the Disclosure, which left with the block and would come back closed.
    await recordBatch([st('a'), st('b')], ['a', 'b']);
    const back = await screen.findByRole('button', { name: /^Learned in this chat · 2/ });
    expect(back).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(memoryText(st('a')))).toBeInTheDocument();
  });

  it('keeps an active Undo available after collapsing and reopening', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a')], degraded: [] });
    forget.mockResolvedValue({ forgotten: true });
    unforget.mockResolvedValue({ restored: ['a'] });
    render(<Harness />);
    const toggle = await screen.findByRole('button', { name: /Learned in this chat · 1/ });
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: memoryFixLabel(memoryText(st('a'))) }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: MEMORY_FORGET_THIS }));
    await screen.findByRole('button', { name: memoryUndoLabel(st('a').value) });
    fireEvent.click(toggle);
    expect(screen.queryByRole('button', { name: memoryUndoLabel(st('a').value) })).toBeNull();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: memoryUndoLabel(st('a').value) }));
    expect(await screen.findByText(memoryText(st('a')))).toBeTruthy();
    expect(unforget).toHaveBeenCalledWith('a1', ['a']);
  });
});

/*
  The side panel's Memory view. Someone pressed the brain icon to see this, so
  it starts open and never renders as nothing.
*/
describe('LearnedInChat — as the Memory panel', () => {
  it('starts open, with the rows and See all memory showing', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a'), st('b')], degraded: [] });
    render(<Harness panel />);
    const toggle = await screen.findByRole('button', { name: /Learned in this chat · 2/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(memoryText(st('a')))).toBeTruthy();
    expect(screen.getByRole('button', { name: LEARNED_SEE_ALL })).toBeTruthy();
  });

  it('says nothing new — rather than vanishing — after a successful empty read', async () => {
    const onSeeAll = vi.fn();
    render(<Harness panel onSeeAll={onSeeAll} />);
    await waitFor(() => expect(events).toHaveBeenCalled());
    expect(await screen.findByText(LEARNED_NOTHING_NEW)).toBeTruthy();
    expect(screen.getByRole('heading', { name: LEARNED_TITLE })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: LEARNED_SEE_ALL }));
    expect(onSeeAll).toHaveBeenCalledTimes(1);
  });

  it('still draws nothing where facts memory is off — the toggle is withheld there', () => {
    render(<Harness panel enabled={false} />);
    expect(screen.queryByText(LEARNED_TITLE)).toBeNull();
    expect(screen.queryByText(LEARNED_NOTHING_NEW)).toBeNull();
  });
});

function renderExpanded(ui: Parameters<typeof render>[0]) {
  const result = render(ui);
  const toggle = screen.queryByRole('button', { name: /^Learned in this chat/ });
  if (toggle) fireEvent.click(toggle);
  return result;
}

describe('LearnedInChat — the six states', () => {
  it('nothing new: hides the disclosure after a successful read', async () => {
    renderExpanded(<Harness />);
    await waitFor(() => expect(events).toHaveBeenCalled());
    expect(screen.queryByText(LEARNED_NOTHING_NEW)).toBeNull();
    expect(screen.queryByRole('button', { name: LEARNED_SEE_ALL })).toBeNull();
  });

  it('extracting: a working sentence, no progress bar', async () => {
    renderExpanded(<Harness />);
    await waitFor(() => expect(events).toHaveBeenCalled());
    act(() => push({ kind: 'activity', state: 'extracting', statementIds: [] }));
    expect(screen.getByText(LEARNED_EXTRACTING)).toBeTruthy();
    expect(screen.queryByText(LEARNED_NOTHING_NEW)).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('paused: explains, and offers "Fix this" only to someone who can', async () => {
    const onOpenModelKeys = vi.fn();
    const { unmount } = renderExpanded(<Harness onOpenModelKeys={onOpenModelKeys} />);
    await waitFor(() => expect(events).toHaveBeenCalled());
    act(() => push({ kind: 'status', extraction: 'paused', conversation: 'idle' }));
    expect(screen.getByText(LEARNED_PAUSED)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: LEARNED_PAUSED_ACTION }));
    expect(onOpenModelKeys).toHaveBeenCalledTimes(1);
    unmount();

    renderExpanded(<Harness />);
    await waitFor(() => expect(events).toHaveBeenCalledTimes(2));
    act(() => push({ kind: 'status', extraction: 'paused', conversation: 'idle' }));
    expect(screen.getByText(LEARNED_PAUSED)).toBeTruthy();
    expect(screen.queryByRole('button', { name: LEARNED_PAUSED_ACTION })).toBeNull();
  });

  it('save failed: says nothing is lost, and offers no button nothing backs', async () => {
    renderExpanded(<Harness />);
    await waitFor(() => expect(events).toHaveBeenCalled());
    act(() => push({ kind: 'activity', state: 'failed', statementIds: [] }));
    expect(screen.getByText(LEARNED_SAVE_FAILED)).toBeTruthy();
    expect(screen.queryByRole('button', { name: LEARNED_READ_FAILED_ACTION })).toBeNull();
  });

  it('read failed: unknown, not empty — and Try again reads again', async () => {
    recall.mockRejectedValueOnce(new Error('down'));
    renderExpanded(<Harness />);
    expect(await screen.findByText(LEARNED_READ_FAILED)).toBeTruthy();
    expect(screen.queryByText(LEARNED_NOTHING_NEW)).toBeNull();
    recall.mockResolvedValueOnce({ statements: [st('a')], degraded: [] });
    fireEvent.click(screen.getByRole('button', { name: LEARNED_READ_FAILED_ACTION }));
    expect(await screen.findByText(memoryText(st('a')))).toBeTruthy();
  });

  it('not enabled: says the workspace has no memory, with no action and no link', () => {
    renderExpanded(<Harness enabled={false} />);
    expect(screen.queryByText(LEARNED_NOT_ENABLED)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(recall).not.toHaveBeenCalled();
  });
});

describe('LearnedInChat — rows', () => {
  it('shows a live batch on top with its time, the first read under "Earlier in this chat"', async () => {
    recall.mockResolvedValueOnce({ statements: [st('old')], degraded: [] });
    renderExpanded(<Harness />);
    await screen.findByText(memoryText(st('old')));
    // Nothing to be earlier than yet.
    expect(screen.queryByText(LEARNED_EARLIER)).toBeNull();

    await recordBatch([st('old'), st('new')], ['new']);
    await screen.findByText(memoryText(st('new')));
    const newRow = screen.getByText(memoryText(st('new')));
    const label = screen.getByText(LEARNED_EARLIER);
    const oldRow = screen.getByText(memoryText(st('old')));
    const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(newRow.compareDocumentPosition(label) & FOLLOWING).toBeTruthy();
    expect(label.compareDocumentPosition(oldRow) & FOLLOWING).toBeTruthy();
    // A group label, not a memory: it does not count as a list item.
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).not.toContain(
      LEARNED_EARLIER,
    );
    expect(screen.getByText('just now')).toBeTruthy();
  });

  it(`caps the list at ${LEARNED_ROW_CAP} and offers the rest`, async () => {
    const seven = Array.from({ length: 7 }, (_, i) =>
      st(`r${i}`, { when: `2026-09-0${i + 1}T00:00:00.000Z` }),
    );
    recall.mockResolvedValueOnce({ statements: seven, degraded: [] });
    renderExpanded(<Harness />);
    await screen.findByText(memoryText(seven[6]!));
    expect(screen.getAllByRole('button', { name: /^Fix: / })).toHaveLength(LEARNED_ROW_CAP);
    fireEvent.click(screen.getByRole('button', { name: learnedMore(2) }));
    expect(screen.getAllByRole('button', { name: /^Fix: / })).toHaveLength(7);
    expect(screen.queryByRole('button', { name: learnedMore(2) })).toBeNull();
  });

  it('offers no Fix to someone the agent is only shared with, nor talks of it, and still lists the memories', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a')], degraded: [] });
    renderExpanded(<Harness access="audience" />);
    expect(await screen.findByText(memoryText(st('a')))).toBeTruthy();
    expect(screen.getByText('What this agent picked up in this chat.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(Fix|Forget)/ })).toBeNull();
  });

  it.each(['creator', 'co-owner', 'team'] as const)('offers Fix, and nothing else, to someone who may change it: %s', async (access) => {
    recall.mockResolvedValueOnce({ statements: [st('a')], degraded: [] });
    renderExpanded(<Harness access={access} />);
    const row = (await screen.findByText(memoryText(st('a')))).closest('li')!;
    expect(within(row).getAllByRole('button')).toEqual([screen.getByRole('button', { name: memoryFixLabel(memoryText(st('a'))) })]);
    expect(screen.getByText('What this agent picked up in this chat. Something off? Fix it.')).toBeTruthy();
  });

  it('See all memory opens the Memory page', async () => {
    const onSeeAll = vi.fn();
    recall.mockResolvedValueOnce({ statements: [st('a')], degraded: [] });
    renderExpanded(<Harness onSeeAll={onSeeAll} />);
    fireEvent.click(await screen.findByRole('button', { name: LEARNED_SEE_ALL }));
    expect(onSeeAll).toHaveBeenCalledTimes(1);
  });
});

describe('LearnedInChat — "N new"', () => {
  it('counts a batch as new, and clears only once the block has been on screen', async () => {
    renderExpanded(<Harness />);
    await waitFor(() => expect(events).toHaveBeenCalled());
    await recordBatch([st('a'), st('b')], ['a', 'b']);
    expect(await screen.findByText(learnedNewBadge(2))).toBeTruthy();
    // Rendering is not seeing: nothing has intersected yet.
    await act(async () => {});
    expect(screen.getByText(learnedNewBadge(2))).toBeTruthy();

    scrollIntoView();
    expect(screen.queryByText(learnedNewBadge(2))).toBeNull();
  });

  it('announces each batch once, politely', async () => {
    renderExpanded(<Harness />);
    await waitFor(() => expect(events).toHaveBeenCalled());
    // The batch announcer: the screen-reader-only status region outside the block, taken before the batch.
    const learned = screen.queryByRole('region', { name: LEARNED_TITLE });
    const regions = screen
      .getAllByRole('status')
      .filter((el) => el.classList.contains('ax-sr-only') && !learned?.contains(el));
    expect(regions).toHaveLength(1);
    const region = regions[0]!;
    expect(region.getAttribute('role')).toBe('status');
    expect(region.getAttribute('aria-live')).toBe('polite');
    // Mounted before it has anything to say.
    expect(region.textContent).toBe('');

    await recordBatch([st('a'), st('b'), st('c')], ['a', 'b', 'c']);
    await waitFor(() => expect(region.textContent).toBe(learnedAnnouncement(3)));
  });

  it('keys each announcement by batch, so the same sentence twice is still said twice', () => {
    const { rerender } = render(<LearnedAnnouncer announcement={{ text: 'Learned 1.', seq: 1 }} />);
    const region = screen.getByRole('status');
    const first = region.firstChild;
    rerender(<LearnedAnnouncer announcement={{ text: 'Learned 1.', seq: 2 }} />);
    expect(region.firstChild).not.toBe(first);
    expect(region).toHaveTextContent('Learned 1.');
  });
});

describe('LearnedInChat — Fix, Forget, Undo', () => {
  it('Fix opens the dialog on the memory, keeps the row in its fixed form and says "Updated."', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a', { value: 'Boston' })], degraded: [] });
    correct.mockImplementation(savedAs('a2'));
    renderExpanded(<Harness />);
    const text = memoryText(st('a', { value: 'Boston' }));
    fireEvent.click(await screen.findByRole('button', { name: memoryFixLabel(text) }));
    const dialog = await screen.findByRole('dialog', { name: MEMORY_DIALOG_TITLE });
    expect(within(dialog).getByRole('textbox', { name: 'What this agent should remember' })).toHaveValue('Likes: Boston');
    expect(dialog).toHaveTextContent('From a chat · ');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Denver' } });
    fireEvent.click(within(dialog).getByRole('button', { name: MEMORY_FIX_SAVE }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(correct).toHaveBeenCalledWith('a1', { ids: ['a'], value: 'Denver' });
    expect(screen.getByText(memoryText(st('a2', { value: 'Denver' })))).toBeTruthy();
    expect(screen.getByText(MEMORY_UPDATED)).toBeTruthy();

    // The fixed row is not in the feed any more; it stays listed anyway.
    await recordBatch([], []);
    await waitFor(() => expect(recall).toHaveBeenCalledTimes(2));
    expect(screen.getByText(memoryText(st('a2', { value: 'Denver' })))).toBeTruthy();
  });

  it('keeps the chat it is beside on screen while a memory is being fixed', async () => {
    const boston = st('a', { value: 'Boston' });
    recall.mockResolvedValueOnce({ statements: [boston], degraded: [] });
    renderExpanded(<Harness />);
    fireEvent.click(await screen.findByRole('button', { name: memoryFixLabel(memoryText(boston)) }));
    const dialog = await screen.findByRole('dialog');
    expect(isChatKept()).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(isChatKept()).toBe(false));
  });

  it('Undo on a Fix puts the original row back in place of the fixed one (TASK-634)', async () => {
    const original = st('a', { value: 'Boston' });
    recall.mockResolvedValueOnce({ statements: [original], degraded: [] });
    correct.mockImplementation(savedAs('a2'));
    uncorrect.mockResolvedValue({ undone: true });
    renderExpanded(<Harness />);
    fireEvent.click(
      await screen.findByRole('button', { name: memoryFixLabel(memoryText(original)) }),
    );
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Denver' } });
    fireEvent.click(within(dialog).getByRole('button', { name: MEMORY_FIX_SAVE }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const fixedText = memoryText(st('a2', { value: 'Denver' }));
    expect(screen.getByText(fixedText)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: memoryUndoFixLabel('Denver') }));
    await waitFor(() =>
      expect(uncorrect).toHaveBeenCalledWith('a1', {
        saved: [{ id: 'a2', value: 'Denver', replaced: ['a'] }],
      }),
    );
    expect(await screen.findByText(memoryText(original))).toBeTruthy();
    expect(screen.queryByText(fixedText)).toBeNull();
    // The receipt follows the row back: it sits on the original, which offers Fix again.
    const row = screen.getByText(memoryText(original)).closest('li');
    expect(row).not.toBeNull();
    // Not in the line under its words: that one is cut where the row ends.
    expect(within(row!).getByText(MEMORY_FIX_UNDONE, VISIBLE).closest('[data-part="meta"]')).toBeNull();
    expect(
      within(row!).getByRole('button', { name: memoryFixLabel(memoryText(original)) }),
    ).toBeTruthy();

    // The original is not a new row in the feed; it stays listed anyway.
    await recordBatch([], []);
    await waitFor(() => expect(recall).toHaveBeenCalledTimes(2));
    expect(screen.getByText(memoryText(original))).toBeTruthy();
  });

  it('Forget collapses the row into its receipt, focuses what happened, and Undo brings it back', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a')], degraded: [] });
    forget.mockResolvedValue({ forgotten: true });
    unforget.mockResolvedValue({ restored: ['a'] });
    renderExpanded(<Harness />);
    const text = memoryText(st('a'));
    const forgetBtn = await screen.findByRole('button', { name: memoryFixLabel(text) });
    forgetBtn.focus();
    fireEvent.click(forgetBtn);
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: MEMORY_FORGET_THIS });
    confirm.focus();
    fireEvent.click(confirm);

    const undo = await screen.findByRole('button', { name: memoryUndoLabel(st('a').value) });
    expect(forget).toHaveBeenCalledWith('a1', ['a'], { correctedToo: true });
    const outcome = screen.getByText(MEMORY_FORGOTTEN);
    expect(undo.textContent).toBe('Undo');
    expect(undo.nextElementSibling!.textContent).toMatch(/^\d+s\d+ seconds left$/);
    expect(screen.queryByText(text)).toBeNull();
    // Onto the outcome line, NOT onto Undo: the key that just confirmed the
    // Forget must not be one repeat away from taking it back (TASK-427, TASK-644).
    // Undo is the very next stop.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    expect(outcome.compareDocumentPosition(undo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(undo);
    const back = await screen.findByText(MEMORY_RESTORED, VISIBLE);
    expect(back.closest('li')).toBe(screen.getByText(text).closest('li'));
    expect(back.closest('[data-part="meta"]')).toBeNull();
    // The same memory comes back (TASK-630's un-forget), so the row keeps its id.
    expect(unforget).toHaveBeenCalledWith('a1', ['a']);
    expect(screen.getByText(text)).toBeTruthy();
  });

  it('a forgotten row stays gone when a second Forget replaces its receipt', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a'), st('b'), st('c')], degraded: [] });
    forget.mockResolvedValue({ forgotten: true });
    renderExpanded(<Harness />);
    const forgetRow = async (id: string) => {
      fireEvent.click(
        await screen.findByRole('button', {
          name: memoryFixLabel(memoryText(st(id))),
        }),
      );
      fireEvent.click(
        within(await screen.findByRole('dialog')).getByRole('button', { name: MEMORY_FORGET_THIS }),
      );
      await screen.findByRole('button', { name: memoryUndoLabel(st(id).value) });
    };
    await forgetRow('a');
    await forgetRow('b');
    // "a" was forgotten; losing its receipt must not bring it back as a live row.
    expect(screen.queryByText(memoryText(st('a')))).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Fix: / })).toHaveLength(1);
  });

  it('a forgotten row leaves the list when the Undo offer runs out', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    recall.mockResolvedValueOnce({ statements: [st('a'), st('b')], degraded: [] });
    forget.mockResolvedValue({ forgotten: true });
    renderExpanded(<Harness />);
    fireEvent.click(
      await screen.findByRole('button', { name: memoryFixLabel(memoryText(st('a'))) }),
    );
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: MEMORY_FORGET_THIS }));
    await screen.findByText(MEMORY_FORGOTTEN);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    await waitFor(() => expect(screen.queryByText(MEMORY_FORGOTTEN)).toBeNull());
    expect(screen.getAllByRole('button', { name: /^Fix: / })).toHaveLength(1);
  });
});

describe('LearnedInChat — a memory forgotten here', () => {
  it('its receipt stands where the row was, between the ones around it', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a'), st('b'), st('c')], degraded: [] });
    forget.mockResolvedValue({ forgotten: true });
    renderExpanded(<Harness />);
    press(await screen.findByRole('button', { name: memoryFixLabel(memoryText(st('b'))) }));
    press(within(await screen.findByRole('dialog')).getByRole('button', { name: MEMORY_FORGET_THIS }));
    const receipt = await screen.findByText(MEMORY_FORGOTTEN);
    expect(forget.mock.calls).toEqual([['a1', ['b'], { correctedToo: true }]]);
    expectDocumentOrder([screen.getByText(memoryText(st('a'))), receipt, screen.getByText(memoryText(st('c')))]);
    expect(screen.queryByText(memoryText(st('b')))).toBeNull();
  });

  it('when it can’t be forgotten, the row stays and the dialog says so', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a')], degraded: [] });
    forget.mockRejectedValueOnce(new Error('down'));
    renderExpanded(<Harness />);
    press(await screen.findByRole('button', { name: memoryFixLabel(memoryText(st('a'))) }));
    const dialog = await screen.findByRole('dialog');
    press(within(dialog).getByRole('button', { name: MEMORY_FORGET_THIS }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    press(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(memoryText(st('a')))).toBeTruthy();
    expect(screen.queryByText(MEMORY_FORGOTTEN)).toBeNull();
  });

  // On a phone the panel is a sheet, and what it draws goes when that is shut.
  it('it isn’t back when the panel was closed over its receipt', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a'), st('b')], degraded: [] });
    forget.mockResolvedValue({ forgotten: true });
    render(<Shut />);
    press(await screen.findByRole('button', { name: memoryFixLabel(memoryText(st('a'))) }));
    press(within(await screen.findByRole('dialog')).getByRole('button', { name: MEMORY_FORGET_THIS }));
    await screen.findByText(MEMORY_FORGOTTEN);
    fireEvent.click(screen.getByRole('button', { name: 'Panel' }));
    expect(screen.queryByText(memoryText(st('b')))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Panel' }));
    expect(screen.getByText(memoryText(st('b')))).toBeTruthy();
    expect(screen.queryByText(memoryText(st('a')))).toBeNull();
  });
});

describe('LearnedInChat — "from your message"', () => {
  it('hover highlights the source message without scrolling; click jumps to it', async () => {
    const onJump = vi.fn();
    const msg = document.createElement('div');
    msg.setAttribute(TURN_ID_ATTR, 't-7');
    document.body.appendChild(msg);
    recall.mockResolvedValueOnce({
      statements: [st('a', { sourceTurnId: 't-7' }), st('b')],
      degraded: [],
    });
    const sources = new Map([['t-7', { speaker: 'person' as const, excerpt: 'Moving to Denver' }]]);
    renderExpanded(<Harness onJump={onJump} sources={sources} />);
    const links = await screen.findAllByRole('button', {
      name: learnedSourceLabel('person', 'Moving to Denver'),
    });
    expect(links[0]).toHaveTextContent(LEARNED_FROM_YOUR_MESSAGE);
    // Only the row that came from a message points at one.
    expect(links).toHaveLength(1);

    fireEvent.mouseEnter(links[0]!);
    expect(msg.getAttribute(HIGHLIGHT_ATTR)).toBe('preview');
    fireEvent.mouseLeave(links[0]!);
    expect(msg.hasAttribute(HIGHLIGHT_ATTR)).toBe(false);
    // Keyboard focus previews it too.
    act(() => links[0]!.focus());
    expect(msg.getAttribute(HIGHLIGHT_ATTR)).toBe('preview');
    act(() => links[0]!.blur());
    expect(msg.hasAttribute(HIGHLIGHT_ATTR)).toBe(false);

    fireEvent.click(links[0]!);
    expect(onJump).toHaveBeenCalledWith('t-7');
    msg.remove();
  });

  it('labels a row by who said its source turn, not by who the fact is about', async () => {
    // Both facts are ABOUT the person; one was said back in the agent's reply.
    recall.mockResolvedValueOnce({
      statements: [
        st('mine', { sourceTurnId: 't-user' }),
        st('echoed', { sourceTurnId: 't-agent' }),
      ],
      degraded: [],
    });
    const sources = new Map<string, TurnSource>([
      ['t-user', { speaker: 'person', excerpt: 'Our go-live moved to Oct 14' }],
      ['t-agent', { speaker: 'agent', excerpt: 'Got it — Oct 14 for the go-live' }],
    ]);
    renderExpanded(<Harness sources={sources} />);
    const yours = await screen.findByRole('button', {
      name: learnedSourceLabel('person', 'Our go-live moved to Oct 14'),
    });
    const reply = screen.getByRole('button', {
      name: learnedSourceLabel('agent', 'Got it — Oct 14 for the go-live'),
    });
    expect(yours).toHaveTextContent(LEARNED_FROM_YOUR_MESSAGE);
    expect(reply).toHaveTextContent(LEARNED_FROM_MY_REPLY);
    // Each link says WHICH message — no two read the same.
    expect(yours.getAttribute('aria-label')).not.toBe(reply.getAttribute('aria-label'));
  });

  it('draws no link for a turn that is not in the thread on screen — nothing to jump to', async () => {
    recall.mockResolvedValueOnce({
      statements: [st('a', { sourceTurnId: 't-gone' })],
      degraded: [],
    });
    renderExpanded(<Harness />);
    await screen.findByText(memoryText(st('a')));
    expect(screen.queryByText(LEARNED_FROM_YOUR_MESSAGE)).toBeNull();
    expect(screen.queryByText(LEARNED_FROM_MY_REPLY)).toBeNull();
  });

  it('jumpToSource scrolls the message into view and highlights it briefly', () => {
    vi.useFakeTimers();
    const msg = document.createElement('div');
    msg.setAttribute(TURN_ID_ATTR, 'weird "id"]');
    const scroll = vi.fn();
    msg.scrollIntoView = scroll;
    document.body.appendChild(msg);

    expect(jumpToSource('weird "id"]')).toBe(true);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(msg.getAttribute(HIGHLIGHT_ATTR)).toBe('flash');
    vi.advanceTimersByTime(2_000);
    expect(msg.hasAttribute(HIGHLIGHT_ATTR)).toBe(false);
    expect(jumpToSource('not-on-screen')).toBe(false);
    msg.remove();
  });
});

/** Activate a button the way a keyboard does: it has focus first, then it fires. */
function press(el: HTMLElement): void {
  el.focus();
  expect(document.activeElement).toBe(el);
  fireEvent.click(el);
}

describe('LearnedInChat — where focus goes when a dialog closes (TASK-644)', () => {
  it('Fix → Save lands on the "Updated." line under the fixed row, with Undo the next stop', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a', { value: 'Boston' })], degraded: [] });
    correct.mockImplementation(savedAs('a2'));
    renderExpanded(<Harness />);
    const text = memoryText(st('a', { value: 'Boston' }));
    press(await screen.findByRole('button', { name: memoryFixLabel(text) }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Denver' } });
    press(within(dialog).getByRole('button', { name: MEMORY_FIX_SAVE }));

    const outcome = await screen.findByText(MEMORY_UPDATED);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    const row = outcome.closest('li');
    expect(row).not.toBeNull();
    expect(within(row!).getByText(memoryText(st('a2', { value: 'Denver' })))).toBeTruthy();
    const undo = screen.getByRole('button', { name: memoryUndoFixLabel('Denver') });
    expect(outcome.compareDocumentPosition(undo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('Fix → Cancel returns focus to the Fix button', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a')], degraded: [] });
    renderExpanded(<Harness />);
    const fix = await screen.findByRole('button', {
      name: memoryFixLabel(memoryText(st('a'))),
    });
    press(fix);
    press(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(fix));
  });

  it('a receipt in the middle of a batch splits it into two lists with distinct names', async () => {
    recall.mockResolvedValueOnce({ statements: [st('a'), st('b', { value: 'Boston' }), st('c')], degraded: [] });
    forget.mockResolvedValue({ forgotten: true });
    renderExpanded(<Harness />);
    press(await screen.findByRole('button', { name: memoryFixLabel(memoryText(st('b', { value: 'Boston' }))) }));
    press(within(await screen.findByRole('dialog')).getByRole('button', { name: MEMORY_FORGET_THIS }));
    await screen.findByText(MEMORY_FORGOTTEN);
    const names = screen.getAllByRole('list').map((l) => l.getAttribute('aria-label'));
    expect(names).toEqual([LEARNED_TITLE, `${LEARNED_TITLE}, continued`]);
  });

  it('shows a long memory in full, as wrapping text, not cut to one line', async () => {
    const value = 'x'.repeat(40) + ' ' + 'a very long value that a person said '.repeat(4).trim();
    recall.mockResolvedValueOnce({ statements: [st('a', { value })], degraded: [] });
    renderExpanded(<Harness />);
    const line = await screen.findByText(memoryText(st('a', { value })));
    expect(line.textContent).toBe(memoryText(st('a', { value })));
    expect(line.className).not.toContain('truncate');
    expect(line.className).toContain('break-words');
  });
});

describe('LearnedInChat — where focus goes after Undo or when the receipt runs out (TASK-651)', () => {
  const boston = st('a', { value: 'Boston' });
  const text = memoryText(boston);

  async function forgetBoston(): Promise<HTMLElement> {
    press(await screen.findByRole('button', { name: memoryFixLabel(text) }));
    press(within(await screen.findByRole('dialog')).getByRole('button', { name: MEMORY_FORGET_THIS }));
    const outcome = await screen.findByText(MEMORY_FORGOTTEN);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    return outcome;
  }

  async function fixBoston(): Promise<HTMLElement> {
    press(await screen.findByRole('button', { name: memoryFixLabel(text) }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Denver' } });
    press(within(dialog).getByRole('button', { name: MEMORY_FIX_SAVE }));
    const outcome = await screen.findByText(MEMORY_UPDATED);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    return outcome;
  }

  it('Forget → Undo lands on the row that came back, with Fix the next stop', async () => {
    recall.mockResolvedValueOnce({ statements: [boston, st('b')], degraded: [] });
    forget.mockResolvedValue({ forgotten: true });
    unforget.mockResolvedValue({ restored: ['a'] });
    renderExpanded(<Harness />);
    await forgetBoston();
    press(screen.getByRole('button', { name: memoryUndoLabel('Boston') }));

    const fix = await screen.findByRole('button', { name: memoryFixLabel(text) });
    // The landing is the memory's own words (the row's title).
    const row = screen.getByText(text);
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(row.compareDocumentPosition(fix) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('Fix → Undo lands on the earlier version the Undo put back', async () => {
    recall.mockResolvedValueOnce({ statements: [boston], degraded: [] });
    correct.mockImplementation(savedAs('a2'));
    uncorrect.mockResolvedValue({ undone: true });
    renderExpanded(<Harness />);
    await fixBoston();
    press(screen.getByRole('button', { name: memoryUndoFixLabel('Denver') }));

    await screen.findByRole('button', { name: memoryFixLabel(text) });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText(text)));
  });

  it('an Undo that fails lands on "Try again"', async () => {
    recall.mockResolvedValueOnce({ statements: [boston], degraded: [] });
    forget.mockResolvedValue({ forgotten: true });
    unforget.mockRejectedValue(new Error('down'));
    renderExpanded(<Harness />);
    await forgetBoston();
    press(screen.getByRole('button', { name: memoryUndoLabel('Boston') }));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    await waitFor(() => expect(document.activeElement).toBe(retry));
  });

  it('a Forgotten receipt that runs out while it has focus hands focus to the block heading', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    recall.mockResolvedValueOnce({ statements: [boston, st('b')], degraded: [] });
    forget.mockResolvedValue({ forgotten: true });
    renderExpanded(<Harness />);
    await forgetBoston();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    await waitFor(() => expect(screen.queryByText(MEMORY_FORGOTTEN)).toBeNull());
    // The row is gone for good, so the block's own heading is where focus waits.
    expect(screen.queryByText(text)).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Learned in this chat/ })));
  });

  it('keeps the disclosure as a focus landing after the final Forget, then hides on close', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    recall.mockResolvedValueOnce({ statements: [boston], degraded: [] });
    forget.mockResolvedValue({ forgotten: true });
    renderExpanded(<Harness />);
    await forgetBoston();
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    const toggle = await screen.findByRole('button', { name: /^Learned in this chat · 0/ });
    await waitFor(() => expect(document.activeElement).toBe(toggle));
    expect(screen.getByText(LEARNED_NOTHING_NEW)).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByText(LEARNED_TITLE)).toBeNull();
  });

  it('an Updated receipt that runs out while it has focus hands focus to the fixed row', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    recall.mockResolvedValueOnce({ statements: [boston], degraded: [] });
    correct.mockImplementation(savedAs('a2'));
    renderExpanded(<Harness />);
    await fixBoston();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    await waitFor(() => expect(screen.queryByText(MEMORY_UPDATED)).toBeNull());
    const fixed = screen.getByText(memoryText(st('a2', { value: 'Denver' })));
    await waitFor(() => expect(document.activeElement).toBe(fixed));
  });

  it('says "Forgotten" by focus alone and "Remembered again." by the live region', async () => {
    recall.mockResolvedValueOnce({ statements: [boston], degraded: [] });
    forget.mockResolvedValue({ forgotten: true });
    unforget.mockResolvedValue({ restored: ['a'] });
    renderExpanded(<Harness />);
    // The receipt's announcer: the one screen-reader-only status region in the block, taken before the action.
    const announcers = within(screen.getByRole('region', { name: LEARNED_TITLE }))
      .getAllByRole('status')
      .filter((el) => el.classList.contains('ax-sr-only'));
    expect(announcers).toHaveLength(1);
    const said = announcers[0]!;
    expect(said.textContent).toBe('');
    const outcome = await forgetBoston();
    expect(outcome.closest('[role="status"],[role="alert"],[aria-live]')).toBeNull();
    expect(said.textContent).toBe('');

    press(screen.getByRole('button', { name: memoryUndoLabel('Boston') }));
    await waitFor(() => expect(said.textContent).toBe(MEMORY_RESTORED));
    const visible = screen
      .getAllByText(MEMORY_RESTORED)
      .filter((n) => !said.contains(n));
    expect(visible.length).toBeGreaterThan(0);
    for (const n of visible) {
      expect(n.closest('[role="status"],[role="alert"],[aria-live]')).toBeNull();
    }
  });
});

describe('LearnedInChat — an undo that fails', () => {
  const boston = st('a', { value: 'Boston' });
  const page = () => within(screen.getByRole('region', { name: 'Notifications' }));
  const press = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
  /** Presses Undo, and answers it, with a no, after `meanwhile`. */
  async function undoFails(undo: typeof unforget | typeof uncorrect, name: string, meanwhile: () => Promise<void>) {
    let fail = () => {};
    undo.mockReturnValueOnce(new Promise<never>((_done, no) => { fail = () => no(new Error('down')); }));
    await press(name);
    await meanwhile();
    await act(async () => fail());
  }
  beforeEach(() => {
    recall.mockResolvedValue({ statements: [boston], degraded: [] });
    forget.mockResolvedValue({ forgotten: true });
    correct.mockImplementation(savedAs('a-fixed'));
  });
  afterEach(() => act(() => toast.dismissAll()));

  it('is said on the page when the panel has gone by then', async () => {
    render(<><ToastRegion /><Shut /></>);
    await screen.findByText(memoryText(boston));
    await press(memoryFixLabel(memoryText(boston)));
    await press(MEMORY_FORGET_THIS);
    await undoFails(unforget, memoryUndoLabel('Boston'), () => press('Panel'));
    expect(page().getAllByText(MEMORY_UNDO_FAILED)).toHaveLength(1);
  });

  it('and when its list is closed, until that is opened again', async () => {
    render(<><ToastRegion /><Harness panel /></>);
    await screen.findByText(memoryText(boston));
    await press(memoryFixLabel(memoryText(boston)));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Likes: Denver' } });
    await press(MEMORY_FIX_SAVE);
    await undoFails(uncorrect, memoryUndoFixLabel('Likes: Denver'), () => press(/^Learned in this chat/));
    expect(page().getAllByText(MEMORY_FIX_UNDO_FAILED)).toHaveLength(1);
    await press(/^Learned in this chat/);
    expect(page().queryByText(MEMORY_FIX_UNDO_FAILED)).toBeNull();
    expect(screen.getByText(MEMORY_FIX_UNDO_FAILED)).toBeVisible();
  });

  it('not on the page while the list says it', async () => {
    render(<><ToastRegion /><Harness panel /></>);
    await screen.findByText(memoryText(boston));
    await press(memoryFixLabel(memoryText(boston)));
    await press(MEMORY_FORGET_THIS);
    await undoFails(unforget, memoryUndoLabel('Boston'), async () => {});
    expect(screen.getByText(MEMORY_UNDO_FAILED)).toBeVisible();
    expect(page().queryByText(MEMORY_UNDO_FAILED)).toBeNull();
  });
});

describe('LearnedInChat — when a live batch landed (Timestamp)', () => {
  it('reads "just now" on arrival and keeps counting on a tab left open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Local noon: "4 min ago" is the same local day in any time zone.
    vi.setSystemTime(new Date(2026, 10, 26, 12, 0));
    renderExpanded(<Harness />);
    await waitFor(() => expect(events).toHaveBeenCalled());
    await recordBatch([st('a'), st('b')], ['b']);
    // The pass's rows land together, so each wears the same arrival time.
    const landed = await screen.findAllByText('just now');
    expect(landed.length).toBeGreaterThan(0);
    for (const when of landed) expect(when.tagName).toBe('TIME');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60_000);
    });
    expect((await screen.findAllByText('4 min ago')).length).toBe(landed.length);
    expect(screen.queryByText('just now')).toBeNull();
  });
});
