/**
 * The row under a reply, in its conversation: which replies have one, and what the chat's one voice says about a copy.
 * The memories are there only under an answer that used some (TASK-628), or that changed some because it was asked to:
 * then the icon says so in one word, and what it opens has the change, with Undo.
 */
import { useCallback, useState, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast, ToastRegion } from '@project-ax/ui';
import { AgentConversation } from '../AgentConversation';
import { PageCovered } from '@/lib/page-covered';
import { ReadChangeContext, type ReadChange } from '@/lib/read-change';
import { workspaceApi, type ThreadMessage, type WorkspaceAgent } from '@/lib/workspace-api';
import type { MemoryChanged, MemoryUsed, MemoryUsedStatement } from '@/lib/workspace-types';

const quill: WorkspaceAgent = {
  id: 'a1',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

/** What the chat says of a change when it is read again after its Undo. Nothing: it stands as it did. */
type Stands = Pick<MemoryChanged, 'undone' | 'final'> | 'unread';
let readAgain: (change: MemoryChanged) => Stands | Promise<Stands> = () => ({ undone: true });

type Props = ComponentProps<typeof AgentConversation>;
/** The conversation in its page, which reads the chat again after an Undo (`AgentView`). */
function Page(props: Props) {
  const [found, setFound] = useState<ReadonlyMap<string, Pick<MemoryChanged, 'undone' | 'final'>>>(new Map());
  const readChange = useCallback<ReadChange>(async (change) => {
    const stands = await readAgain(change);
    if (stands === 'unread') return undefined;
    setFound((all) => new Map(all).set(change.id, stands));
    return { ...change, ...stands };
  }, []);
  const thread = props.thread.map((m) =>
    'memoryChanged' in m && m.memoryChanged !== undefined ? { ...m, memoryChanged: m.memoryChanged.map((c) => ({ ...c, ...found.get(c.id) })) } : m,
  );
  return (
    <ReadChangeContext.Provider value={readChange}>
      <AgentConversation {...props} thread={thread} />
    </ReadChangeContext.Provider>
  );
}
function conversation(thread: ThreadMessage[], over: Partial<Props> = {}) {
  const props: Props = {
    agent: quill,
    thread,
    conversationId: 'c1',
    decisions: [],
    readOnly: false,
    onSend: vi.fn(),
    onApprove: vi.fn(),
    onDismiss: vi.fn(),
    onUndo: vi.fn(),
    approvalRead: 'ok',
    onRetryApprovals: vi.fn(),
    grants: [],
    onGrantResolved: vi.fn(),
    onGranted: vi.fn(async () => true),
    ...over,
  };
  return <Page {...props} />;
}
const renderThread = (thread: ThreadMessage[], over: Partial<Props> = {}) => render(conversation(thread, over));

const memoryUsed: MemoryUsed = {
  statements: [
    {
      id: 'm1',
      about: 'user:alice',
      aboutText: 'you',
      relation: 'lives_in',
      value: 'Boston',
      when: '2026-09-01T12:00:00.000Z',
    },
  ],
};

const agentMsg = (over: Record<string, unknown> = {}): ThreadMessage =>
  ({
    kind: 'agent',
    id: 'r1',
    text: 'You live in Boston.',
    at: '2026-09-17T16:12:00.000Z',
    ...over,
  }) as ThreadMessage;

const stepsMsg = (over: Record<string, unknown> = {}): ThreadMessage =>
  ({
    kind: 'steps',
    id: 't1',
    text: '',
    at: '2026-09-17T16:12:00.000Z',
    stepsLabel: '1 step',
    steps: [{ text: 'memory_recall', status: 'done' }],
    ...over,
  }) as ThreadMessage;

const rows = () => screen.queryAllByTestId('reply-actions');
/** What a row holds: its icons by name, and its time. */
const holds = (row: HTMLElement) => [
  ...within(row).queryAllByRole('button').map((b) => b.getAttribute('aria-label')),
  ...[...row.querySelectorAll('time')].map(() => 'time'),
];
const all = () => rows().map(holds);

const person: ThreadMessage = { kind: 'user', id: 'u1', text: 'Where do I live?' };

describe('which replies have the row', () => {
  it('every finished one, with steps or without, each with what it has', () => {
    renderThread([
      person,
      agentMsg(),
      { ...person, id: 'u2' },
      stepsMsg({ memoryUsed }),
      { ...person, id: 'u3' },
      stepsMsg({ id: 't2', text: 'Let me look.' }),
      agentMsg({ id: 'r2', text: 'Done.' }),
    ]);
    expect(all()).toEqual([['Copy', 'time'], ['Memories used', 'time'], ['Copy', 'time']]);
  });

  it('under everything the reply holds, and its time is said once', () => {
    const { container } = renderThread([
      stepsMsg({ memoryUsed }),
      agentMsg({ id: 'r2', attachments: [{ attachmentId: 'f1', displayName: 'notes.pdf', mediaType: 'application/pdf' }] }),
    ]);
    const row = rows()[0]!;
    for (const part of [screen.getByTestId('workspace-steps'), screen.getByText('You live in Boston.'), screen.getByRole('button', { name: /notes/ })]) {
      expect(part.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(container.querySelectorAll('time')).toHaveLength(1);
  });

  it('no memories when the answer used none', () => {
    renderThread([agentMsg(), { ...person, id: 'u2' }, agentMsg({ id: 'r2', memoryUsed: { statements: [] } })]);
    expect(all()).toEqual([['Copy', 'time'], ['Copy', 'time']]);
  });

  it('the one being written has none, nor for the moment it is being read again; then it has', () => {
    const live = agentMsg({ id: 'pending-agent-0', at: '' });
    const { rerender } = renderThread([person, agentMsg(), { ...person, id: 'u2' }, live], { busy: true, streaming: true });
    expect(all()).toEqual([['Copy', 'time']]);
    rerender(conversation([person, agentMsg(), { ...person, id: 'u2' }, live], { settling: true }));
    expect(all()).toEqual([['Copy', 'time']]);
    rerender(conversation([person, agentMsg(), { ...person, id: 'u2' }, agentMsg({ id: 'r2', memoryUsed })]));
    expect(all()).toEqual([['Copy', 'time'], ['Copy', 'Memories used', 'time']]);
  });

  it('one that broke off keeps what it said, and Copy; its time never came', () => {
    renderThread([person, agentMsg({ id: 'pending-agent-0', at: '', text: 'You live in' })]);
    expect(all()).toEqual([['Copy']]);
  });

  it('one that was stopped, above the note that says so', () => {
    renderThread([person, agentMsg(), { kind: 'stopped', id: 'stopped-notice', text: 'You stopped this.' }]);
    expect(all()).toEqual([['Copy', 'time']]);
    expect(rows()[0]!.compareDocumentPosition(screen.getByRole('note')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('nothing else in the chat: a person’s words, a failure, an approval', () => {
    const { container } = renderThread([
      person,
      { kind: 'error', id: 'e1', reason: 'sandbox-terminated', at: '2026-09-17T16:12:00.000Z' } as ThreadMessage,
      { kind: 'approval', id: 'ap1', decisionId: 'd1' } as ThreadMessage,
      { kind: 'fold', id: 'f1', text: 'Earlier messages' } as ThreadMessage,
    ]);
    expect(rows()).toEqual([]);
    // A failure keeps its own clock.
    expect(container.querySelectorAll('time')).toHaveLength(1);
  });

  it.each([
    ['a Slack thread', { readOnly: true, readOnlyNote: 'Reply in Slack.' }],
    ['a check-in', { readOnly: true }],
  ])('%s too, with everything', (_where, over) => {
    renderThread([person, agentMsg({ memoryUsed })], over);
    expect(all()).toEqual([['Copy', 'Memories used', 'time']]);
  });
});

describe('what the chat says about a copy', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true });
  });
  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    vi.useRealTimers();
  });
  const copy = (n = 0) => act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /^Cop(y|ied)$/ })[n]!); });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  /** The chat's one voice, wherever it is drawn: outside the thread, where each approval and receipt has its own. */
  const voice = () => {
    const found = screen.getAllByRole('status').filter((el) => el.closest('[data-thread]') === null);
    expect(found).toHaveLength(1);
    return found[0]!;
  };

  it.each([
    ['a chat', {}],
    ['a Slack thread', { readOnly: true, readOnlyNote: 'Reply in Slack.' }],
    ['a check-in, which has nothing else to say', { readOnly: true }],
  ])('once for each press, in %s, and then nothing', async (_where, over) => {
    renderThread([person, agentMsg()], over);
    const node = voice();
    expect(node).toHaveTextContent(/^$/);
    await copy();
    expect(voice()).toBe(node);
    expect(node.textContent).toBe('Copied');
    // The same words again are heard only when the text node is a new one.
    const said = node.firstChild;
    await wait(500);
    await copy();
    expect(node.textContent).toBe('Copied');
    expect(node.firstChild).not.toBe(said);
    await wait(2000);
    expect(node.textContent).toBe('');
  });

  it('and not again what it said before, until there is news', async () => {
    const stopped: ThreadMessage = { kind: 'stopped', id: 'stopped-notice', text: 'You stopped this.' };
    const { rerender } = renderThread([person, agentMsg(), stopped], { busy: true, stopping: true });
    rerender(conversation([person, agentMsg(), stopped]));
    expect(voice().textContent).toBe('Stopped.');
    await copy();
    expect(voice().textContent).toBe('Copied');
    await wait(2000);
    expect(voice().textContent).toBe('');
    rerender(conversation([person, agentMsg(), stopped], { busy: true, stopping: true }));
    expect(voice().textContent).toBe('Stopping.');
  });

  it('news in the meantime takes its place', async () => {
    const { rerender } = renderThread([person, agentMsg()], { busy: true });
    await copy();
    rerender(conversation([person, agentMsg()], { busy: true, stopping: true }));
    expect(voice().textContent).toBe('Stopping.');
    await wait(2000);
    expect(voice().textContent).toBe('Stopping.');
  });
});

describe('a reply that changed something in memory because it was asked to', () => {
  const memory = (id: string, value: string, over: Partial<MemoryUsedStatement> = {}): MemoryUsedStatement => ({
    ...memoryUsed.statements[0]!,
    id,
    value,
    ...over,
  });
  const boston = memory('m1', 'Boston');
  const tea = memory('m2', 'tea', { relation: 'likes' });
  const denver = memory('m3', 'Denver');
  const forgot: MemoryChanged = { id: 'c1', kind: 'forgot', before: [boston, tea] };
  const fixed: MemoryChanged = { id: 'c2', kind: 'fixed', before: [boston], after: denver };
  const saved: MemoryChanged = { id: 'c3', kind: 'saved', before: [], after: denver };
  const BOSTON = 'You — lives in: Boston';
  const TEA = 'You — likes: tea';
  const DENVER = 'You — lives in: Denver';

  const unforget = vi.spyOn(workspaceApi, 'unforgetMemory');
  const uncorrect = vi.spyOn(workspaceApi, 'uncorrectMemory');
  const forget = vi.spyOn(workspaceApi, 'forgetMemory');
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    unforget.mockReset().mockImplementation(async (_agent, ids) => ({ restored: ids }));
    uncorrect.mockReset().mockResolvedValue({ undone: true });
    forget.mockReset().mockResolvedValue({ forgotten: true });
    readAgain = () => ({ undone: true });
  });
  afterEach(() => act(() => toast.dismissAll()));

  const reply = (...memoryChanged: MemoryChanged[]) => agentMsg({ memoryChanged });
  const icon = (name = /^Memor(y|ies) /) => screen.getByRole('button', { name });
  /** Pressed as a keyboard does it: the icon has the focus, and then the popover has. */
  const open = (button = icon()) => {
    button.focus();
    fireEvent.click(button);
    return popover();
  };
  const popover = () => screen.getByRole('dialog');
  const press = async (button: HTMLElement) => {
    button.focus();
    await act(async () => void fireEvent.click(button));
  };
  const undo = (name = /^Undo /) => within(popover()).getByRole('button', { name });
  /** A line of the popover, though the agent's name stands in an element of its own. */
  const line = (words: string) =>
    within(popover()).getByText((_t, el) => el!.textContent === words && [...el!.children].every((c) => c.textContent !== words));
  /** Closed as a keyboard does it, which puts the focus back on the icon. */
  const escape = async () => {
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(icon()).toHaveFocus());
  };
  /** The conversation with the page's own notices beside it. */
  const renderWithNotices = (thread: ThreadMessage[]) =>
    render(
      <>
        {conversation(thread)}
        <ToastRegion />
      </>,
    );
  const notices = (words: string) => within(screen.getByRole('region', { name: 'Notifications' })).queryAllByText(words);
  /** What the screen reader's own voices say, in the thread. */
  const heard = () =>
    screen
      .getAllByRole('status', { hidden: true })
      .map((el) => el.textContent)
      .filter((words) => words !== '');

  describe('says one word', () => {
    it.each<[string, MemoryChanged[], string]>([
      ['it forgot some', [forgot], 'Forgotten'],
      ['it fixed one', [fixed], 'Updated'],
      ['it saved one', [saved], 'Updated'],
      ['it forgot one and saved one', [forgot, saved], 'Updated'],
      ['all of it was undone', [{ ...forgot, undone: true }, { ...saved, undone: true }], 'Undone'],
      ['what it saved was undone, not what it forgot', [forgot, { ...saved, undone: true }], 'Forgotten'],
      ['what it forgot was undone, not what it saved', [{ ...forgot, undone: true }, saved], 'Updated'],
      ['it can’t be undone any more', [{ ...forgot, final: true }], 'Forgotten'],
    ])('%s', (_when, changes, word) => {
      renderThread([person, reply(...changes)]);
      const name = `Memory ${word.toLowerCase()}`;
      expect(all()).toEqual([['Copy', name, 'time']]);
      expect(icon()).toHaveTextContent(new RegExp(`^${word}$`));
    });

    it('none for what it used, saved by itself or looked up', () => {
      renderThread([person, stepsMsg({ steps: [{ text: 'Saved a note', status: 'done' }] }), agentMsg({ id: 'r2', memoryUsed })]);
      expect(icon()).toHaveAccessibleName('Memories used');
      expect(icon()).toHaveTextContent(/^$/);
    });

    it('also when the change is all there is to the reply', () => {
      renderThread([person, agentMsg({ text: '', memoryChanged: [forgot] }), { ...person, id: 'u2' }, stepsMsg({ steps: [], memoryChanged: [saved] })]);
      expect(all()).toEqual([['Memory forgotten', 'time'], ['Memory updated', 'time']]);
    });
  });

  describe('opens with what it used first, then what changed', () => {
    it('each under its own words', () => {
      renderThread([person, agentMsg({ memoryUsed: { statements: [tea] }, memoryChanged: [fixed] })]);
      open();
      expect(popover()).toHaveAccessibleName('Memory updated');
      const order = [line('Memories used'), line(TEA), line('Quill now remembers'), line(DENVER), undo()];
      order.slice(1).forEach((el, i) => {
        expect(order[i]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      });
      expect(popover()).not.toHaveTextContent('Boston');
    });

    // As little as it takes, so that what it used stays in sight over it.
    it.each<[string, MemoryChanged, () => HTMLElement]>([
      ['its Undo', fixed, () => undo(/^Undo fix/)],
      ['the line where Undo was', { ...fixed, undone: true }, () => line('Changed back.')],
      ['the memory, when nothing comes after it', { ...fixed, final: true }, () => line(DENVER)],
    ])('and is scrolled no further than the first change needs: to %s', async (_end, change, end) => {
      const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
      renderThread([person, agentMsg({ memoryUsed: { statements: [tea] }, memoryChanged: [change, forgot] })]);
      open();
      expect(line('Quill now remembers')).toHaveFocus();
      await waitFor(() => expect(scrolled).toHaveBeenCalled());
      expect(scrolled.mock.contexts).toEqual([end()]);
      expect(scrolled.mock.calls).toEqual([[{ block: 'nearest' }]]);
      scrolled.mockRestore();
    });

    it('every memory that it forgot', () => {
      renderThread([person, reply(forgot)]);
      open();
      for (const words of ['Quill forgot', BOSTON, TEA]) expect(line(words)).toBeInTheDocument();
      expect(popover()).not.toHaveTextContent('Memories used');
    });

    it('a memory that it changed is not also among the ones it used', () => {
      renderThread([person, agentMsg({ memoryUsed: { statements: [boston, tea, denver] }, memoryChanged: [fixed] })]);
      open();
      expect(within(popover()).getAllByRole('listitem')).toHaveLength(1);
      expect(within(popover()).getByRole('listitem')).toHaveTextContent('tea');
      expect(within(popover()).getAllByText(DENVER)).toHaveLength(1);
    });

    it('and when it used no other, there are none to show', () => {
      renderThread([person, agentMsg({ memoryUsed: { statements: [boston] }, memoryChanged: [forgot] })]);
      open();
      expect(within(popover()).queryByRole('list')).toBeNull();
      expect(popover()).not.toHaveTextContent('Memories used');
      expect(within(popover()).getAllByText(BOSTON)).toHaveLength(1);
    });

    it('a memory and the agent’s name are only ever text', () => {
      const html = '<img src=x onerror=alert(1)> **bold**';
      renderThread([person, reply({ ...saved, after: memory('m9', html) })], { agent: { ...quill, name: '<b>Quill</b>' } });
      open();
      expect(line(`You — lives in: ${html}`)).toBeInTheDocument();
      expect(popover().querySelector('img, b')).toBeNull();
      expect(within(popover()).getByText('<b>Quill</b>').tagName).toBe('BDI');
    });
  });

  describe('Undo puts it back', () => {
    it.each<[string, MemoryChanged, () => void, string]>([
      ['forgot', forgot, () => expect(unforget.mock.calls).toEqual([['a1', ['m1', 'm2']]]), 'Quill remembers this again.'],
      ['fixed', fixed, () => expect(uncorrect.mock.calls).toEqual([['a1', { saved: [{ id: 'm3', replaced: ['m1'] }] }]]), 'Changed back.'],
      ['saved', saved, () => expect(forget.mock.calls).toEqual([['a1', ['m3']]]), 'Changed back.'],
    ])('what it %s, and says so where Undo was, once', async (_kind, change, asked, words) => {
      renderThread([person, reply(change)]);
      open();
      await press(undo());
      asked();
      expect(unforget.mock.calls.length + uncorrect.mock.calls.length + forget.mock.calls.length).toBe(1);
      expect(line(words)).toHaveFocus();
      // The focus says it, so the announcer doesn't.
      expect(heard()).toEqual([]);
      expect(within(popover()).queryByRole('button')).toBeNull();
      expect(all()).toEqual([['Copy', 'Memory undone', 'time']]);
      expect(icon()).toHaveTextContent(/^Undone$/);
    });

    it('is heard when the focus has gone elsewhere, and doesn’t take it', async () => {
      renderThread([person, reply(forgot, saved)]);
      open();
      let answer = () => {};
      unforget.mockImplementation((_agent, ids) => new Promise((done) => { answer = () => done({ restored: ids }); }));
      await press(undo(/^Undo forgetting/));
      undo(/^Undo saving/).focus();
      await act(async () => answer());
      expect(undo(/^Undo saving/)).toHaveFocus();
      expect(heard()).toEqual(['Quill remembers this again.']);
    });

    it('is heard when the popover was closed before the answer came', async () => {
      renderThread([person, reply(saved)]);
      open();
      let answer = () => {};
      forget.mockImplementation(() => new Promise((done) => { answer = () => done({ forgotten: true }); }));
      await press(undo());
      await escape();
      await act(async () => answer());
      expect(icon()).toHaveAccessibleName('Memory undone');
      expect(icon()).toHaveFocus();
      expect(heard()).toEqual(['Changed back.']);
      expect(open()).toHaveTextContent('Changed back.');
    });

    /** Both pressed, and the second has the keyboard. `answer` lets both answers come in one update. */
    const pressBoth = async (first: RegExp, second: RegExp) => {
      renderThread([person, reply(forgot, saved, fixed)]);
      open();
      const land: (() => void)[] = [];
      unforget.mockImplementation((_agent, ids) => new Promise((done) => land.push(() => done({ restored: ids }))));
      forget.mockImplementation(() => new Promise((done) => land.push(() => done({ forgotten: true }))));
      await press(undo(first));
      await press(undo(second));
      return { answer: () => act(async () => land.forEach((one) => one())) };
    };
    const FORGETTING = /^Undo forgetting/;
    const SAVING = /^Undo saving/;

    it.each([
      ['the lower one', FORGETTING, SAVING, 'Changed back.', 'Quill remembers this again.'],
      ['the upper one', SAVING, FORGETTING, 'Quill remembers this again.', 'Changed back.'],
    ])('two answered at once are both said: the keyboard was on %s, and stays there', async (_which, first, second, focused, other) => {
      const { answer } = await pressBoth(first, second);
      await answer();
      expect(line(focused)).toHaveFocus();
      expect(heard()).toEqual([other]);
    });

    it('also when the keyboard went back to the one pressed first', async () => {
      const { answer } = await pressBoth(FORGETTING, SAVING);
      undo(FORGETTING).focus();
      await answer();
      expect(line('Quill remembers this again.')).toHaveFocus();
      expect(heard()).toEqual(['Changed back.']);
    });

    it('and both are heard when the popover was closed', async () => {
      const { answer } = await pressBoth(FORGETTING, SAVING);
      await escape();
      await answer();
      expect(heard()).toEqual(['Quill remembers this again. Changed back.']);

      // Each once: the next one is said by itself.
      open();
      let last = () => {};
      uncorrect.mockImplementation(() => new Promise((done) => { last = () => done({ undone: true }); }));
      await press(undo(/^Undo fix/));
      await escape();
      await act(async () => last());
      expect(heard()).toEqual(['Changed back.']);
    });

    it('one that fails and one that works at once: the keyboard goes where it was, and the other is said', async () => {
      const { answer } = await pressBoth(SAVING, FORGETTING);
      readAgain = (change) => (change.kind === 'forgot' ? {} : { undone: true });
      await answer();
      expect(within(popover()).getByRole('button', { name: 'Try again' })).toHaveFocus();
      expect(heard()).toEqual(['Changed back.']);
    });

    it('is one request for two presses', async () => {
      renderThread([person, reply(forgot)]);
      open();
      const button = undo();
      await act(async () => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      expect(unforget).toHaveBeenCalledTimes(1);
    });

    it('says the same when it arrives undone, with nothing to press', () => {
      renderThread([person, reply({ ...forgot, undone: true, final: true })]);
      open();
      expect(line(BOSTON)).toBeInTheDocument();
      expect(line('Quill remembers this again.')).toBeInTheDocument();
      expect(within(popover()).queryByRole('button')).toBeNull();
    });
  });

  describe('Undo that fails says so and can be pressed again', () => {
    it.each<[string, MemoryChanged, { mockRejectedValueOnce: (e: Error) => unknown }, string, string]>([
      ['forgot', forgot, unforget, 'We could not bring that memory back, so it is still forgotten.', 'Quill remembers this again.'],
      ['fixed', fixed, uncorrect, 'We could not undo that fix, so the new version is still in place.', 'Changed back.'],
      ['saved', saved, forget, 'We could not undo that, so Quill still remembers it.', 'Changed back.'],
    ])('for what it %s', async (_kind, change, api, failure, words) => {
      renderThread([person, reply(change)]);
      const was = icon().textContent;
      open();
      api.mockRejectedValueOnce(new Error('offline'));
      await press(undo());
      expect(within(popover()).getByRole('alert')).toHaveTextContent(failure);
      const again = within(popover()).getByRole('button', { name: 'Try again' });
      expect(again).toHaveFocus();
      expect(icon()).toHaveTextContent(was!);
      expect(heard()).toEqual([]);
      await press(again);
      expect(line(words)).toHaveFocus();
      expect(within(popover()).queryByRole('alert')).toBeNull();
    });

    it.each<[string, MemoryChanged, { mockImplementationOnce: (f: () => Promise<never>) => unknown }, string]>([
      ['forgot', forgot, unforget, 'We could not bring that memory back, so it is still forgotten.'],
      ['saved', saved, forget, 'We could not undo that, so Quill still remembers it.'],
    ])('on the page when the popover is closed by then, until it is opened (%s)', async (_kind, change, api, failure) => {
      renderWithNotices([person, reply(change)]);
      open();
      let fail = () => {};
      api.mockImplementationOnce(() => new Promise<never>((_done, no) => { fail = () => no(new Error('offline')); }));
      await press(undo());
      await escape();
      await act(async () => fail());
      expect(notices(failure)).toHaveLength(1);
      open();
      await waitFor(() => expect(notices(failure)).toEqual([]));
      expect(within(popover()).getByRole('alert')).toHaveTextContent(failure);
      expect(within(popover()).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    });

    it('nothing is said on the page while the popover says it', async () => {
      renderWithNotices([person, reply(forgot)]);
      open();
      unforget.mockRejectedValueOnce(new Error('offline'));
      await press(undo());
      expect(within(popover()).getByRole('alert')).toHaveTextContent('still forgotten');
      expect(notices('We could not bring that memory back, so it is still forgotten.')).toEqual([]);
    });
  });

  describe('what it says then is what the chat says when it is read again', () => {
    const SINCE = 'This changed again since, so we left it as it is.';
    const UNCHECKED = 'We couldn’t check whether that worked.';

    // Somebody fixed or forgot that memory since: there was nothing of ours left to undo.
    it.each<[string, MemoryChanged]>([['forgot', forgot], ['fixed', fixed], ['saved', saved]])('what it %s changed again since', async (_kind, change) => {
      unforget.mockResolvedValue({ restored: [] });
      uncorrect.mockResolvedValue({ undone: false });
      readAgain = () => ({ final: true });
      renderThread([person, reply(change)]);
      const was = icon().textContent;
      open();
      await press(undo());
      expect(line(SINCE)).toHaveFocus();
      expect(heard()).toEqual([]);
      expect(popover()).not.toHaveTextContent(/Changed back|remembers this again/);
      expect(within(popover()).queryByRole('button')).toBeNull();
      expect(icon()).toHaveTextContent(was!);
    });

    it('that is heard too when the focus has gone elsewhere', async () => {
      renderThread([person, reply(forgot, saved)]);
      open();
      let read = (_stands: Stands) => {};
      readAgain = () => new Promise((done) => { read = done; });
      await press(undo(/^Undo saving/));
      undo(/^Undo forgetting/).focus();
      await act(async () => read({ final: true }));
      expect(undo(/^Undo forgetting/)).toHaveFocus();
      expect(heard()).toEqual([SINCE]);
    });

    // The answer to an earlier press got lost, or another tab did it.
    it.each<[string, MemoryChanged, string]>([
      ['none were forgotten any more', forgot, 'Quill remembers this again.'],
      ['the fix was undone already', fixed, 'Changed back.'],
    ])('nothing was left to undo, because %s', async (_why, change, words) => {
      unforget.mockResolvedValue({ restored: [] });
      uncorrect.mockResolvedValue({ undone: false });
      renderThread([person, reply(change)]);
      open();
      await press(undo());
      expect(line(words)).toHaveFocus();
      expect(icon()).toHaveAccessibleName('Memory undone');
    });

    it.each<[string, MemoryChanged, string]>([
      ['forgot', forgot, 'We could not bring that memory back, so it is still forgotten.'],
      ['fixed', fixed, 'We could not undo that fix, so the new version is still in place.'],
    ])('what it %s stands as it did, when nothing was done', async (_kind, change, failure) => {
      unforget.mockResolvedValue({ restored: [] });
      uncorrect.mockResolvedValue({ undone: false });
      readAgain = () => ({});
      renderThread([person, reply(change)]);
      open();
      await press(undo());
      expect(within(popover()).getByRole('alert')).toHaveTextContent(failure);
      expect(within(popover()).getByRole('button', { name: 'Try again' })).toHaveFocus();
    });

    // The server says so when it can't read the memories. The Undo may well have worked, so nobody is told that it didn't.
    it.each<[string, MemoryChanged]>([['forgot', forgot], ['fixed', fixed], ['saved', saved]])(
      'what it %s stands as it did, though the Undo worked: it couldn’t be checked',
      async (_kind, change) => {
        readAgain = () => ({});
        renderThread([person, reply(change)]);
        open();
        await press(undo());
        expect(within(popover()).getByRole('alert')).toHaveTextContent(UNCHECKED);
        expect(popover()).not.toHaveTextContent(/could not/);
        expect(within(popover()).getByRole('button', { name: 'Try again' })).toHaveFocus();
      },
    );

    // To an Undo of what isn't forgotten or fixed any more, the server answers that it did nothing.
    it.each<[string, () => void]>([
      ['does nothing', () => unforget.mockResolvedValue({ restored: [] })],
      ['fails', () => unforget.mockRejectedValue(new Error('offline'))],
    ])('that is still so when pressing again %s', async (_what, next) => {
      readAgain = () => ({});
      renderThread([person, reply(forgot)]);
      open();
      await press(undo());
      next();
      await press(within(popover()).getByRole('button', { name: 'Try again' }));
      expect(unforget).toHaveBeenCalledTimes(2);
      expect(within(popover()).getByRole('alert')).toHaveTextContent(UNCHECKED);
      expect(popover()).not.toHaveTextContent(/still forgotten/);
    });

    it('nor is it known when the rest came back too', async () => {
      readAgain = () => ({});
      renderThread([person, reply(forgot)]);
      open();
      unforget.mockResolvedValueOnce({ restored: ['m1'] });
      await press(undo());
      await press(within(popover()).getByRole('button', { name: 'Try again' }));
      expect(unforget).toHaveBeenLastCalledWith('a1', ['m2']);
      expect(within(popover()).getByRole('alert')).toHaveTextContent(UNCHECKED);
    });

    it('some came back: it says that, and pressing again asks for the rest', async () => {
      renderThread([person, reply(forgot)]);
      open();
      unforget.mockResolvedValueOnce({ restored: ['m1'] });
      readAgain = () => ({});
      await press(undo());
      const PARTLY = 'Quill remembers some of this again, but we could not bring back the rest.';
      expect(within(popover()).getByRole('alert')).toHaveTextContent(PARTLY);
      expect(icon()).toHaveAccessibleName('Memory forgotten');
      const again = () => within(popover()).getByRole('button', { name: 'Try again' });
      unforget.mockResolvedValueOnce({ restored: [] });
      await press(again());
      // It is so still, though nothing came back this time.
      expect(within(popover()).getByRole('alert')).toHaveTextContent(PARTLY);
      unforget.mockResolvedValueOnce({ restored: ['m2'] });
      readAgain = () => ({ undone: true });
      await press(again());
      expect(unforget.mock.calls.map(([, ids]) => ids)).toEqual([['m1', 'm2'], ['m2'], ['m2']]);
      expect(line('Quill remembers this again.')).toHaveFocus();
    });

    it('the chat can’t be read: it says so, and the next press finds out', async () => {
      renderThread([person, reply(saved)]);
      open();
      readAgain = () => 'unread';
      await press(undo());
      expect(within(popover()).getByRole('alert')).toHaveTextContent(UNCHECKED);
      expect(icon()).toHaveAccessibleName('Memory updated');
      readAgain = () => ({ undone: true });
      await press(within(popover()).getByRole('button', { name: 'Try again' }));
      expect(line('Changed back.')).toHaveFocus();
    });

    it('the button is busy until then', async () => {
      let read = (_stands: Stands) => {};
      readAgain = () => new Promise((done) => { read = done; });
      renderThread([person, reply(saved)]);
      open();
      await press(undo());
      expect(undo()).toHaveAttribute('aria-busy', 'true');
      await press(undo());
      expect(forget).toHaveBeenCalledTimes(1);
      await act(async () => read({ undone: true }));
      expect(line('Changed back.')).toHaveFocus();
    });

    it('is not asked when the request failed', async () => {
      const asked = vi.fn(() => ({ undone: true }) as const);
      readAgain = asked;
      forget.mockRejectedValueOnce(new Error('offline'));
      renderThread([person, reply(saved)]);
      open();
      await press(undo());
      expect(asked).not.toHaveBeenCalled();
    });
  });

  it('two changes have an Undo each', async () => {
    renderThread([person, reply(forgot, { ...saved, after: memory('m4', 'Reno') }, { ...fixed, before: [memory('m5', 'Rome')] })]);
    open();
    const undos = within(popover()).getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(undos).toEqual(['Undo forgetting: Boston, tea', 'Undo saving: Reno', 'Undo fix: Denver']);
    await press(undo(/^Undo saving/));
    expect(forget.mock.calls).toEqual([['a1', ['m4']]]);
    expect(within(popover()).getAllByRole('button')).toHaveLength(2);
    expect(icon()).toHaveAccessibleName('Memory updated');
    await press(undo(/^Undo fix/));
    expect(icon()).toHaveAccessibleName('Memory forgotten');
    await press(undo(/^Undo forgetting/));
    expect(icon()).toHaveAccessibleName('Memory undone');
  });

  it('two changes that are the same have an Undo each too', async () => {
    renderThread([person, reply(saved, { ...saved, id: 'c4' })]);
    open();
    await press(within(popover()).getAllByRole('button')[0]!);
    expect(within(popover()).getAllByText('Changed back.')).toHaveLength(1);
    expect(within(popover()).getAllByRole('button')).toHaveLength(1);
    expect(icon()).toHaveAccessibleName('Memory updated');
  });

  describe('a change that is final', () => {
    it('has no Undo, and nothing is said of one', () => {
      renderThread([person, reply({ ...fixed, final: true })]);
      open();
      expect(line('Quill now remembers')).toBeInTheDocument();
      expect(line(DENVER)).toBeInTheDocument();
      expect(within(popover()).queryByRole('button')).toBeNull();
      expect(popover()).not.toHaveTextContent('changed again');
    });

    it('since the last read, while the keyboard is on its Undo: the keyboard goes to its first line', () => {
      const { rerender } = renderThread([person, reply(forgot, saved)]);
      open();
      undo(/^Undo saving/).focus();
      rerender(conversation([person, reply(forgot, { ...saved, final: true })]));
      expect(line('Quill now remembers')).toHaveFocus();
      expect(popover()).not.toHaveTextContent('changed again');
      expect(heard()).toEqual([]);
    });

    it('doesn’t take the keyboard from somewhere else', () => {
      const { rerender } = renderThread([person, reply(forgot, saved)]);
      open();
      undo(/^Undo forgetting/).focus();
      rerender(conversation([person, reply(forgot, { ...saved, final: true })]));
      expect(undo(/^Undo forgetting/)).toHaveFocus();
    });
  });

  describe('the popover does what it did', () => {
    it('Escape closes it, and the icon has the focus', async () => {
      renderThread([person, reply(forgot)]);
      open();
      expect(icon()).toHaveAttribute('aria-expanded', 'true');
      await escape();
      expect(icon()).toHaveAttribute('aria-expanded', 'false');
    });

    it('it closes when another page covers the chat', () => {
      const at = (covered: boolean) => <PageCovered value={covered}>{conversation([person, reply(forgot)])}</PageCovered>;
      const { rerender } = render(at(false));
      open();
      rerender(at(true));
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('the chat gets the focus when the change goes from under it', () => {
      const { rerender } = renderThread([person, reply(forgot)]);
      open();
      undo().focus();
      rerender(conversation([person, agentMsg()]));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toHaveAttribute('data-thread');
      // It doesn't open by itself when the next read has it again.
      rerender(conversation([person, reply(forgot)]));
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});
