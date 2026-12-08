/**
 * TaskReplyBox: the reply box on a task's own page (TASK-931).
 *
 * Driven through the real component with only `sendTaskReply` mocked, so each
 * case is what the person would see. The copy is asserted verbatim because it
 * is decided (TASK-931 plan, Task 7), and its apostrophes are U+2019.
 */
import { createRef, type Ref } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HTTP_SESSION_ENDED } from '@/lib/http';
import { WorkspaceApiError, WorkspaceShapeError, workspaceApi } from '@/lib/workspace-api';
import type { TaskReplyCheckIn } from '@/lib/workspace-types';
import { TaskReplyBox, type TaskReplyMode } from '../TaskReplyBox';

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return { ...actual, workspaceApi: { sendTaskReply: vi.fn(), reopenTask: vi.fn() } };
});

const sendMock = vi.mocked(workspaceApi.sendTaskReply);
const reopenMock = vi.mocked(workspaceApi.reopenTask);

const UNCONFIRMED =
  'We couldn’t confirm your reply was sent. Try again, and it won’t be sent twice.';
const NOT_FOUND = 'We couldn’t find this task any more. It may have been deleted.';
const AS_WRITTEN = 'We couldn’t send that reply as written. Change it and try again.';

function renderBox(
  over: Partial<{
    enabled: boolean;
    canStart: boolean;
    mode: TaskReplyMode;
    onSent: (c: TaskReplyCheckIn) => void;
    onSendStart: () => void;
    inputRef: Ref<HTMLTextAreaElement>;
  }> = {},
) {
  const onSent = over.onSent ?? vi.fn();
  render(
    <>
      <button type="button">Elsewhere</button>
      <TaskReplyBox
        agentId="a1"
        routineId="t1"
        agentName="Quill"
        enabled={over.enabled ?? true}
        canStart={over.canStart ?? true}
        {...(over.mode === undefined ? {} : { mode: over.mode })}
        onSent={onSent}
        {...(over.onSendStart === undefined ? {} : { onSendStart: over.onSendStart })}
        {...(over.inputRef === undefined ? {} : { inputRef: over.inputRef })}
      />
    </>,
  );
  return { onSent };
}

// By role, not by label text: in the compact box the label names both the group and the textarea.
const box = () => screen.getByRole('textbox', { name: 'Reply to Quill about this task' }) as HTMLTextAreaElement;
const sendButton = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });

/** Types, presses Send, and lets the answer land. */
async function send(text: string) {
  type(text);
  fireEvent.click(sendButton());
  await waitFor(() => expect(box().readOnly).toBe(false));
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  sendMock.mockReset();
  reopenMock.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('TaskReplyBox — what it says', () => {
  it('labels the box with the agent and the task', () => {
    renderBox();
    expect(screen.getByLabelText('Reply to Quill about this task')).toBe(box());
  });

  it.each<[string, { enabled: boolean; canStart: boolean }, string]>([
    [
      'enabled and can start',
      { enabled: true, canStart: true },
      'Quill reads your replies every time it checks in. Sending one starts a check-in, or queues it if one is running.',
    ],
    [
      'enabled, cannot start',
      { enabled: true, canStart: false },
      'Quill reads your replies every time it checks in.',
    ],
    [
      'paused, can start',
      { enabled: false, canStart: true },
      'It’s paused, so Quill will read this once you resume it.',
    ],
    [
      'paused, cannot start',
      { enabled: false, canStart: false },
      'It’s paused, so Quill will read this once it’s resumed.',
    ],
  ])('helper line when %s', (_label, props, line) => {
    renderBox(props);
    const helper = screen.getByText(line);
    expect(box().getAttribute('aria-describedby')).toContain(helper.id);
  });
});

describe('TaskReplyBox — sending', () => {
  it('waits for something to send', () => {
    renderBox();
    expect(sendButton().disabled).toBe(true);
    type('   ');
    expect(sendButton().disabled).toBe(true);
    type('Hi');
    expect(sendButton().disabled).toBe(false);
  });

  it('sends the text, clears the box and says the check-in started', async () => {
    sendMock.mockResolvedValue({ checkIn: 'started' });
    const { onSent } = renderBox();
    expect(screen.getByRole('status').textContent).toBe('');
    await send('Refunds under $100 are fine.');
    expect(sendMock).toHaveBeenCalledWith('a1', 't1', {
      text: 'Refunds under $100 are fine.',
      requestId: expect.any(String),
    });
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(onSent).toHaveBeenCalledWith('started');
    expect(box().value).toBe('');
    expect(screen.getByRole('status').textContent).toBe('Sent. Quill started checking in.');
  });

  it.each<[TaskReplyCheckIn, string]>([
    ['replayed', 'Sent. Quill started checking in.'],
    ['queued', 'Sent. Quill’s next check-in is queued. It will read your reply then.'],
    ['paused', 'Sent. Quill will read it when you resume the task.'],
    ['queued', 'Sent. Quill’s next check-in is queued. It will read your reply then.'],
    ['not-allowed', 'Sent. Quill will read it at its next check-in.'],
  ])('says what %s means', async (checkIn, line) => {
    sendMock.mockResolvedValue({ checkIn });
    const { onSent } = renderBox();
    await send('Hi');
    expect(onSent).toHaveBeenCalledWith(checkIn);
    expect(screen.getByRole('status').textContent).toBe(line);
  });

  it('not-allowed on a paused task says it will be read once the task is resumed', async () => {
    sendMock.mockResolvedValue({ checkIn: 'not-allowed' });
    renderBox({ enabled: false, canStart: false });
    await send('Hi');
    expect(screen.getByRole('status').textContent).toBe(
      'Sent. Quill will read it once the task is resumed.',
    );
  });

  it('a resume while the sent line shows does not rewrite it', async () => {
    sendMock.mockResolvedValue({ checkIn: 'not-allowed' });
    const boxWith = (enabled: boolean) => (
      <TaskReplyBox agentId="a1" routineId="t1" agentName="Quill" enabled={enabled} canStart={false} onSent={vi.fn()} />
    );
    const { rerender } = render(boxWith(false));
    await send('Hi');
    rerender(boxWith(true));
    expect(screen.getByRole('status').textContent).toBe(
      'Sent. Quill will read it once the task is resumed.',
    );
  });

  it('typing again clears the sent line', async () => {
    sendMock.mockResolvedValue({ checkIn: 'started' });
    renderBox();
    await send('Hi');
    type('Another');
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('Ctrl+Enter and Cmd+Enter send; Enter alone does not, nor while composing', async () => {
    sendMock.mockResolvedValue({ checkIn: 'started' });
    renderBox();
    type('One');
    fireEvent.keyDown(box(), { key: 'Enter' });
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(sendMock).not.toHaveBeenCalled();
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(box().value).toBe(''));
    type('Two');
    fireEvent.keyDown(box(), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
  });

  it('Ctrl+Enter with nothing to send sends nothing', () => {
    renderBox();
    type('  ');
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('the text can’t change while it sends', async () => {
    const d = deferred<{ checkIn: TaskReplyCheckIn }>();
    sendMock.mockReturnValue(d.promise);
    renderBox();
    type('Hi');
    fireEvent.click(sendButton());
    await waitFor(() => expect(box().readOnly).toBe(true));
    expect(sendButton().getAttribute('aria-busy')).toBe('true');
    expect(sendButton().textContent).toBe('Send');
    await act(async () => d.resolve({ checkIn: 'started' }));
    expect(box().readOnly).toBe(false);
  });

  it('sends once when pressed twice before the answer', async () => {
    const d = deferred<{ checkIn: TaskReplyCheckIn }>();
    sendMock.mockReturnValue(d.promise);
    renderBox();
    type('Hi');
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    await act(async () => d.resolve({ checkIn: 'started' }));
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});

describe('TaskReplyBox — the request id', () => {
  it.each<[string, () => unknown]>([
    ['a 503', () => new WorkspaceApiError('/x', 503)],
    ['a 408', () => new WorkspaceApiError('/x', 408)],
    ['a 429', () => new WorkspaceApiError('/x', 429)],
    ['a network failure', () => new TypeError('Failed to fetch')],
    ['an answer it couldn’t read', () => new WorkspaceShapeError('/x')],
  ])('an unconfirmed send (%s) keeps its id for the same text, so a retry can’t store it twice', async (_l, fail) => {
    sendMock.mockRejectedValueOnce(fail()).mockResolvedValueOnce({ checkIn: 'started' });
    const observe = vi.fn();
    const onSendStart = vi.fn(() => observe);
    const { onSent } = renderBox({ onSendStart });
    await send('Hi');
    expect(screen.getByRole('alert').textContent).toBe(UNCONFIRMED);
    expect(box().value).toBe('Hi');
    expect(onSent).not.toHaveBeenCalled();
    expect(observe).not.toHaveBeenCalled();
    fireEvent.click(sendButton());
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(sendMock.mock.calls[1]![2].requestId).toBe(sendMock.mock.calls[0]![2].requestId);
    expect(onSendStart).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledExactlyOnceWith('started');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('an edited text after an unconfirmed send is a new reply', async () => {
    sendMock
      .mockRejectedValueOnce(new WorkspaceApiError('/x', 503))
      .mockResolvedValueOnce({ checkIn: 'started' });
    renderBox();
    await send('Refunds under $100 are fine');
    type('Refunds under $100 are fine.');
    fireEvent.click(sendButton());
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    expect(sendMock.mock.calls[1]![2].requestId).not.toBe(sendMock.mock.calls[0]![2].requestId);
    expect(sendMock.mock.calls[1]![2].text).toBe('Refunds under $100 are fine.');
  });

  it('a refusal drops the id, and says so in its own words', async () => {
    sendMock
      .mockRejectedValueOnce(new WorkspaceApiError('/x', 400))
      .mockResolvedValueOnce({ checkIn: 'started' });
    renderBox();
    await send('Hi');
    expect(screen.getByRole('alert').textContent).toBe(AS_WRITTEN);
    fireEvent.click(sendButton());
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    expect(sendMock.mock.calls[1]![2].requestId).not.toBe(sendMock.mock.calls[0]![2].requestId);
  });

  it('a success drops the id, so the next reply is a new one', async () => {
    sendMock.mockResolvedValue({ checkIn: 'started' });
    renderBox();
    await send('Same words');
    await send('Same words');
    expect(sendMock.mock.calls[1]![2].requestId).not.toBe(sendMock.mock.calls[0]![2].requestId);
  });
});

describe('TaskReplyBox — when it can’t send', () => {
  it.each<[number, string]>([
    [404, NOT_FOUND],
    [403, NOT_FOUND],
    [401, HTTP_SESSION_ENDED],
    [400, AS_WRITTEN],
    [422, AS_WRITTEN],
  ])('a %s reads in its own words', async (status, line) => {
    sendMock.mockRejectedValue(new WorkspaceApiError('/x', status));
    renderBox();
    await send('Hi');
    expect(screen.getByRole('alert').textContent).toBe(line);
    expect(box().value).toBe('Hi');
    // A send that failed isn't the text's fault: the box is described by it, not marked invalid.
    expect(box()).toHaveAccessibleDescription(expect.stringContaining(line));
    expect(box().getAttribute('aria-invalid')).toBeNull();
  });

  it('typing clears the error', async () => {
    sendMock.mockRejectedValue(new WorkspaceApiError('/x', 404));
    renderBox();
    await send('Hi');
    type('Hi!');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('checks the text the way the host does before sending', () => {
    renderBox();
    type('x'.repeat(2001));
    fireEvent.click(sendButton());
    expect(screen.getByRole('alert').textContent).toBe('A reply can be up to 2,000 characters.');
    expect(box().getAttribute('aria-invalid')).toBe('true');
    expect(sendMock).not.toHaveBeenCalled();

    type(`ab${String.fromCodePoint(0x200b)}cd`);
    fireEvent.click(sendButton());
    expect(screen.getByRole('alert').textContent).toBe(
      'A reply can’t contain invisible characters (U+200B at character 3).',
    );
    expect(sendMock).not.toHaveBeenCalled();

    type('fine');
    expect(box().getAttribute('aria-invalid')).toBeNull();
  });
});

describe('TaskReplyBox — focus', () => {
  it.each<[string, () => void]>([
    ['success', () => sendMock.mockResolvedValue({ checkIn: 'started' })],
    ['failure', () => sendMock.mockRejectedValue(new WorkspaceApiError('/x', 503))],
  ])('after a clicked Send settles (%s), focus is back in the box', async (_l, arrange) => {
    arrange();
    renderBox();
    type('Hi');
    sendButton().focus();
    fireEvent.click(sendButton());
    await waitFor(() => expect(box().readOnly).toBe(false));
    expect(document.activeElement).toBe(box());
  });

  it('focus someone moved elsewhere meanwhile stays there', async () => {
    const d = deferred<{ checkIn: TaskReplyCheckIn }>();
    sendMock.mockReturnValue(d.promise);
    renderBox();
    type('Hi');
    sendButton().focus();
    fireEvent.click(sendButton());
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    elsewhere.focus();
    await act(async () => d.resolve({ checkIn: 'started' }));
    expect(document.activeElement).toBe(elsewhere);
  });

  it('inputRef reaches the textarea', () => {
    const ref = createRef<HTMLTextAreaElement>();
    renderBox({ inputRef: ref });
    expect(ref.current).toBe(box());
  });
});

describe('TaskReplyBox — Not yet and Reopen (TASK-950)', () => {
  const notYetBox = () =>
    screen.getByLabelText('What’s left for Quill to do?') as HTMLTextAreaElement;

  it.each<[string, { mode: TaskReplyMode; enabled: boolean; canStart: boolean }, string]>([
    [
      'not-yet, running, may start',
      { mode: 'not-yet', enabled: true, canStart: true },
      'Quill reads this, and sending it starts a check-in, or queues it if one is running.',
    ],
    [
      'not-yet, running, may not start',
      { mode: 'not-yet', enabled: true, canStart: false },
      'Quill reads this at its next check-in.',
    ],
    [
      'not-yet, paused, may start',
      { mode: 'not-yet', enabled: false, canStart: true },
      'It’s paused, so Quill will read this once you resume it.',
    ],
    [
      'not-yet, paused, may not start',
      { mode: 'not-yet', enabled: false, canStart: false },
      'It’s paused, so Quill will read this once it’s resumed.',
    ],
    [
      'reopen, may start',
      { mode: 'reopen', enabled: false, canStart: true },
      'Sending this reopens the task, and Quill starts checking in again.',
    ],
    [
      'reopen, may not start',
      { mode: 'reopen', enabled: false, canStart: false },
      'Sending this reopens the task, and Quill starts checking in again.',
    ],
  ])('label and helper line: %s', (_l, props, line) => {
    renderBox(props);
    const helper = screen.getByText(line);
    expect(notYetBox().getAttribute('aria-describedby')).toContain(helper.id);
    expect(screen.queryByLabelText('Reply to Quill about this task')).toBeNull();
  });

  it('sends through reopenTask and never sendTaskReply', async () => {
    reopenMock.mockResolvedValue({ checkIn: 'started' });
    const { onSent } = renderBox({ mode: 'not-yet' });
    fireEvent.change(notYetBox(), { target: { value: 'The totals are missing.' } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(onSent).toHaveBeenCalledWith('started'));
    expect(reopenMock).toHaveBeenCalledWith('a1', 't1', {
      text: 'The totals are missing.',
      requestId: expect.any(String),
    });
    expect(sendMock).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe('Sent. Quill is checking in now.');
  });

  it.each<[TaskReplyCheckIn, boolean, string]>([
    ['queued', true, 'Sent. Quill’s next check-in is queued. It will read your reply then.'],
    ['started', true, 'Sent. Quill is checking in now.'],
    ['replayed', true, 'Sent. Quill is checking in now.'],
    ['paused', false, 'Sent. Quill will read it when you resume the task.'],
    ['not-allowed', true, 'Sent. Quill will read it at its next check-in.'],
    ['not-allowed', false, 'Sent. Quill will read it once the task is resumed.'],
  ])('not-yet sent line for %s (enabled %s)', async (checkIn, enabled, line) => {
    reopenMock.mockResolvedValue({ checkIn });
    renderBox({ mode: 'not-yet', enabled });
    fireEvent.change(notYetBox(), { target: { value: 'Hi' } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(line));
  });

  it('reopen mode shares not-yet’s sent line', async () => {
    reopenMock.mockResolvedValue({ checkIn: 'started' });
    renderBox({ mode: 'reopen', enabled: false });
    fireEvent.change(notYetBox(), { target: { value: 'Hi' } });
    fireEvent.click(sendButton());
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('Sent. Quill is checking in now.'),
    );
  });

  // A Reopen switches the task on, so the box's `enabled` (false: it was Done) no longer says
  // whether it runs. `paused` there means it was paused again before the check-in could start.
  it.each<[TaskReplyCheckIn, string]>([
    ['queued', 'Sent. Quill’s next check-in is queued. It will read your reply then.'],
    ['not-allowed', 'Sent. Quill will read it at its next check-in.'],
    ['paused', 'Sent. Quill will read it when you resume the task.'],
  ])('reopen sent line for %s treats the reopened task as running', async (checkIn, line) => {
    reopenMock.mockResolvedValue({ checkIn });
    renderBox({ mode: 'reopen', enabled: false });
    fireEvent.change(notYetBox(), { target: { value: 'Hi' } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(line));
  });

  it('a 403 says the person can no longer reopen the task', async () => {
    reopenMock.mockRejectedValue(new WorkspaceApiError('/x', 403));
    renderBox({ mode: 'reopen', enabled: false });
    fireEvent.change(notYetBox(), { target: { value: 'Hi' } });
    fireEvent.click(sendButton());
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'You can’t reopen this task, because you no longer manage this agent’s tasks.',
      ),
    );
  });

  it.each<TaskReplyMode>(['not-yet', 'reopen'])(
    '%s: an unconfirmed send keeps its id for the same text, and an edited text gets a new one',
    async (mode) => {
      reopenMock
        .mockRejectedValueOnce(new WorkspaceApiError('/x', 503))
        .mockRejectedValueOnce(new WorkspaceApiError('/x', 503))
        .mockRejectedValueOnce(new WorkspaceApiError('/x', 503))
        .mockResolvedValueOnce({ checkIn: 'started' });
      renderBox({ mode, enabled: false });
      const sendAndWait = async () => {
        fireEvent.click(sendButton());
        await waitFor(() => expect(notYetBox().readOnly).toBe(false));
      };
      fireEvent.change(notYetBox(), { target: { value: 'The totals are missing' } });
      await sendAndWait();
      expect(screen.getByRole('alert').textContent).toBe(
        'We couldn’t confirm your reply was sent. Try again, and it won’t be sent twice.',
      );
      await sendAndWait();
      expect(reopenMock).toHaveBeenCalledTimes(2);
      const ids = () => reopenMock.mock.calls.map((c) => c[2].requestId);
      expect(ids()[1]).toBe(ids()[0]);

      fireEvent.change(notYetBox(), { target: { value: 'The totals are missing.' } });
      await sendAndWait();
      expect(reopenMock).toHaveBeenCalledTimes(3);
      expect(ids()[2]).not.toBe(ids()[1]);

      // The edited text, failed unconfirmed in its turn, keeps its own id on a retry.
      await sendAndWait();
      expect(ids()[3]).toBe(ids()[2]);
      expect(sendMock).not.toHaveBeenCalled();
    },
  );

  it('reply mode keeps its own words and endpoint', async () => {
    sendMock.mockResolvedValue({ checkIn: 'started' });
    renderBox();
    await send('Hi');
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(reopenMock).not.toHaveBeenCalled();
  });
});


describe('completed reply receipts (TASK-940)', () => {
  function receiptBox(completedCheckIn: string | null) {
    return <TaskReplyBox agentId="a1" routineId="t1" agentName="Quill" enabled canStart
      completedCheckIn={completedCheckIn} onSent={vi.fn()} />;
  }

  it('clears only a new completion, preserves focus, and does not clear the next Send on the old completion', async () => {
    sendMock.mockResolvedValue({ checkIn: 'started' });
    const view = render(receiptBox('previous'));
    await send('First reply');
    expect(screen.getByText('Sent. Quill started checking in.')).toBeInTheDocument();
    box().focus();
    view.rerender(receiptBox('first'));
    expect(screen.queryByText('Sent. Quill started checking in.')).toBeNull();
    expect(document.activeElement).toBe(box());
    await send('Second reply');
    expect(screen.getByText('Sent. Quill started checking in.')).toBeInTheDocument();
    view.rerender(receiptBox('first'));
    expect(screen.getByText('Sent. Quill started checking in.')).toBeInTheDocument();
    view.rerender(receiptBox(null));
    expect(screen.getByText('Sent. Quill started checking in.')).toBeInTheDocument();
    view.rerender(receiptBox('second'));
    expect(screen.queryByText('Sent. Quill started checking in.')).toBeNull();
    type('Draft for later');
    view.rerender(receiptBox('third'));
    expect(box()).toHaveValue('Draft for later');
  });

  it('does not leave a running receipt when completion was already read while the send answer was delayed', async () => {
    let land!: (answer: { checkIn: 'started' }) => void;
    sendMock.mockReturnValue(new Promise((res) => (land = res)));
    const view = render(receiptBox(null));
    type('Please draft it.');
    fireEvent.click(sendButton());
    view.rerender(receiptBox('finished'));
    await act(async () => land({ checkIn: 'started' }));
    expect(screen.queryByText('Sent. Quill started checking in.')).toBeNull();
  });

  it.each(['paused', 'not-allowed'] as const)('keeps a %s receipt through unrelated completions', async (checkIn) => {
    sendMock.mockResolvedValue({ checkIn });
    const view = render(receiptBox(null));
    await send('Read this later');
    const receipt = screen.getByRole('status').textContent;
    view.rerender(receiptBox('unrelated'));
    expect(screen.getByRole('status')).toHaveTextContent(receipt!);
  });
});

describe('TaskReplyBox — compact, on the task page (2026-10-29)', () => {
  const HELPER =
    'Quill reads your replies every time it checks in. Sending one starts a check-in, or queues it if one is running.';
  const PAUSED = 'It’s paused, so Quill will read this once you resume it.';

  function renderCompact(enabled = true, inputRef?: Ref<HTMLTextAreaElement>) {
    const onSent = vi.fn();
    render(
      <>
        <button type="button">Elsewhere</button>
        <TaskReplyBox
          compact
          agentId="a1"
          routineId="t1"
          agentName="Quill"
          enabled={enabled}
          canStart
          onSent={onSent}
          {...(inputRef === undefined ? {} : { inputRef })}
        />
      </>,
    );
    return { onSent };
  }

  it('is one line with a hidden label and an icon Send, its helper its hidden description', () => {
    renderCompact();
    expect(box()).toHaveAttribute('rows', '1');
    expect(box()).toHaveAttribute('placeholder', 'Reply…');
    expect(document.querySelector(`label[for="${box().id}"]`)).toHaveClass('ax-sr-only');
    expect(sendButton()).toHaveAttribute('aria-label', 'Send');
    // With nothing typed, Send stays focusable, says why once, and doesn't send.
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    expect(sendButton()).toHaveAccessibleDescription('Write a reply first.');
    const helper = screen.getByText(HELPER);
    expect(helper).toHaveClass('ax-sr-only');
    expect(box()).toHaveAccessibleDescription(HELPER);
  });

  it('an empty box’s Send says why it can’t send, in a tooltip', async () => {
    renderCompact();
    act(() => sendButton().focus());
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Write a reply first.');
  });

  it('shows the paused line, since a reply then waits for Resume', () => {
    renderCompact(false);
    expect(screen.getByText(PAUSED)).not.toHaveClass('sr-only');
    expect(screen.getByText(PAUSED)).not.toHaveClass('ax-sr-only');
    expect(box()).toHaveAccessibleDescription(PAUSED);
  });

  it('waits for something to send: an empty or blank box sends nothing, by click or Enter', () => {
    renderCompact();
    type('   ');
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(sendButton());
    // Enter is still the send key: it adds no line.
    expect(fireEvent.keyDown(box(), { key: 'Enter' })).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();
    type('Hi');
    expect(sendButton()).not.toHaveAttribute('aria-disabled');
    expect(sendButton().disabled).toBe(false);
  });

  it('Enter sends; Shift+Enter doesn’t; the sent line and the request id work as the full box’s', async () => {
    sendMock.mockRejectedValueOnce(new WorkspaceApiError('/r', 503)).mockResolvedValueOnce({ checkIn: 'queued' });
    const { onSent } = renderCompact();
    type('Hold refunds.');
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true });
    expect(sendMock).not.toHaveBeenCalled();
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(await screen.findByText(UNCONFIRMED)).toBeInTheDocument();
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(onSent).toHaveBeenCalledWith('queued'));
    expect(sendMock.mock.calls[1]![2].requestId).toBe(sendMock.mock.calls[0]![2].requestId);
    expect(screen.getByRole('status')).toHaveTextContent('Sent. Quill’s next check-in is queued. It will read your reply then.');
    expect(box().value).toBe('');
  });

  it('Ctrl or Cmd+Enter sends too; the Enter that commits an input-method composition never does', async () => {
    sendMock.mockResolvedValue({ checkIn: 'started' });
    renderCompact();
    type('にほんご');
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true });
    // Safari: the committing Enter has keyCode 229 and no isComposing. The old compact box sent on it.
    fireEvent.keyDown(box(), { key: 'Enter', keyCode: 229 });
    expect(sendMock).not.toHaveBeenCalled();
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(box().value).toBe(''));
    type('Two');
    fireEvent.keyDown(box(), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
  });

  it('a clicked Send sends, and when it settles focus is back in the box', async () => {
    sendMock.mockResolvedValue({ checkIn: 'started' });
    const { onSent } = renderCompact();
    type('Hi');
    act(() => sendButton().focus());
    fireEvent.click(sendButton());
    await waitFor(() => expect(onSent).toHaveBeenCalledWith('started'));
    expect(sendMock).toHaveBeenCalledWith('a1', 't1', { text: 'Hi', requestId: expect.any(String) });
    expect(document.activeElement).toBe(box());
  });

  it('while it sends the text is read-only and Send is busy, keeps focus, and sends once (Review Focus 5)', async () => {
    const d = deferred<{ checkIn: TaskReplyCheckIn }>();
    sendMock.mockReturnValue(d.promise);
    renderCompact();
    type('Hi');
    act(() => sendButton().focus());
    fireEvent.click(sendButton());
    await waitFor(() => expect(box().readOnly).toBe(true));
    expect(sendButton()).toHaveAttribute('aria-busy', 'true');
    // Busy, not disabled: the keyboard stays on Send instead of dropping to <body>.
    expect(sendButton().disabled).toBe(false);
    expect(document.activeElement).toBe(sendButton());
    fireEvent.click(sendButton());
    fireEvent.keyDown(box(), { key: 'Enter' });
    await act(async () => d.resolve({ checkIn: 'started' }));
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(box().readOnly).toBe(false);
    expect(document.activeElement).toBe(box());
  });

  it('focus someone moved elsewhere meanwhile stays there', async () => {
    const d = deferred<{ checkIn: TaskReplyCheckIn }>();
    sendMock.mockReturnValue(d.promise);
    renderCompact();
    type('Hi');
    act(() => sendButton().focus());
    fireEvent.click(sendButton());
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    act(() => elsewhere.focus());
    await act(async () => d.resolve({ checkIn: 'started' }));
    expect(document.activeElement).toBe(elsewhere);
  });

  it('a failed send is said and described, error first, and isn’t marked invalid; typing clears it', async () => {
    sendMock.mockRejectedValue(new WorkspaceApiError('/x', 503));
    renderCompact();
    await send('Hi');
    expect(screen.getByRole('alert').textContent).toBe(UNCONFIRMED);
    expect(box().value).toBe('Hi');
    // The error, then the hidden helper.
    expect(box()).toHaveAccessibleDescription(`${UNCONFIRMED} ${HELPER}`);
    expect(box().getAttribute('aria-invalid')).toBeNull();
    type('Hi!');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(box()).toHaveAccessibleDescription(HELPER);
  });

  it('on a paused task the visible line comes first, then the error', async () => {
    sendMock.mockRejectedValue(new WorkspaceApiError('/x', 404));
    renderCompact(false);
    await send('Hi');
    expect(box()).toHaveAccessibleDescription(`${PAUSED} ${NOT_FOUND}`);
  });

  it('checks the text the way the host does: a refused text is marked invalid', () => {
    renderCompact();
    type('x'.repeat(2001));
    fireEvent.click(sendButton());
    expect(screen.getByRole('alert').textContent).toBe('A reply can be up to 2,000 characters.');
    expect(box().getAttribute('aria-invalid')).toBe('true');
    expect(sendMock).not.toHaveBeenCalled();
    type('fine');
    expect(box().getAttribute('aria-invalid')).toBeNull();
  });

  it('inputRef reaches the textarea', () => {
    const ref = createRef<HTMLTextAreaElement>();
    renderCompact(true, ref);
    expect(ref.current).toBe(box());
  });
});
