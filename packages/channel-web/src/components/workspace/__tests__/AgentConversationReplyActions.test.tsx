/**
 * The row under a reply, in its conversation: which replies have one, and what the chat's one voice says about a copy.
 * The memories are there only under an answer that used some (TASK-628).
 */
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { AgentConversation } from '../AgentConversation';
import type { ThreadMessage, WorkspaceAgent } from '@/lib/workspace-api';
import type { MemoryUsed } from '@/lib/workspace-types';

const quill: WorkspaceAgent = {
  id: 'a1',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

type Props = ComponentProps<typeof AgentConversation>;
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
  return <AgentConversation {...props} />;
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
