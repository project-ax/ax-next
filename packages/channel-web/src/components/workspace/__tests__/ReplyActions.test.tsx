/** The row under a finished reply: copy its words, the memories it used, and its time. */
import { freezeClock, NOON, thawClock } from '@/test-utils/time';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as parser from 'mdast-util-from-markdown';
import { Thread, toast, ToastRegion } from '@project-ax/ui';
import { groupReplies, type ReplyGroup } from '@/lib/reply-groups';
import type { MemoryUsed, ThreadMessage } from '@/lib/workspace-types';
import { ReplyActions } from '../ReplyActions';

vi.mock('mdast-util-from-markdown', async (original) => {
  const actual = await original<typeof parser>();
  return { ...actual, fromMarkdown: vi.fn(actual.fromMarkdown) };
});

const memoryUsed: MemoryUsed = {
  statements: [{ id: 'm1', about: 'user:alice', aboutText: 'you', relation: 'lives_in', value: 'Boston', when: '2026-09-01T12:00:00.000Z' }],
};

/** A reply of three stretches of words, with work between them. */
function reply(over: { words?: string[]; at?: string; memoryUsed?: MemoryUsed } = {}): ReplyGroup {
  const { words = ['Let me look.', '**Done.**'], at = NOON.toISOString() } = over;
  const run = words.map((text, i): ThreadMessage => ({ kind: 'steps', id: `t${i}`, text, at, stepsLabel: '', steps: [{ text: 'Ran a command', status: 'done', kind: 'command' }] }));
  return { ...(groupReplies(run)[0] as ReplyGroup), at, ...(over.memoryUsed !== undefined ? { memoryUsed: over.memoryUsed } : {}) };
}

const writeText = vi.fn<(text: string) => Promise<void>>();
let warn: MockInstance;

function show(of: ReplyGroup, { isFinished = true, onCopied = vi.fn() } = {}) {
  const row = (r: ReplyGroup, finished: boolean) => (
    <>
      <ToastRegion />
      <Thread label="Conversation with Quill" conversationKey="c1" contentKey="1">
        <ReplyActions reply={r} agent={{ id: 'a1', name: 'Quill' }} isFinished={finished} onCopied={onCopied} />
      </Thread>
      <input />
    </>
  );
  const { rerender } = render(row(of, isFinished));
  return { onCopied, again: (r: ReplyGroup, finished = true) => rerender(row(r, finished)) };
}
const copy = () => screen.getByRole('button', { name: /^Cop(y|ied)$/ });
const brain = () => screen.getByRole('button', { name: 'Memories used' });
const list = () => screen.queryByRole('dialog', { name: 'Memories used' });
const press = (el: HTMLElement) => act(async () => { fireEvent.click(el); });
const REFUSED = 'We couldn’t copy that. Select the text and copy it instead.';
const refusals = () => within(screen.getByRole('region', { name: 'Notifications' })).queryAllByText(REFUSED);

beforeEach(() => {
  freezeClock();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
afterEach(() => {
  act(() => toast.dismissAll());
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  warn.mockRestore();
  thawClock();
});

describe('the row', () => {
  it('has Copy, the memories and the time, in that order', () => {
    show(reply({ memoryUsed }));
    const row = screen.getByTestId('reply-actions');
    expect(within(row).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Copy', 'Memories used']);
    const time = row.querySelector('time')!;
    expect(time).toHaveTextContent('12:00 PM');
    expect(screen.getByRole('button', { name: 'Memories used' }).compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('has the memories only when the reply used some', () => {
    const { again } = show(reply());
    expect(screen.getAllByRole('button')).toEqual([copy()]);
    again(reply({ memoryUsed: { statements: [] } }));
    expect(screen.getAllByRole('button')).toEqual([copy()]);
  });

  it('has no Copy when there are no words to copy', () => {
    const { again } = show(reply({ words: [''], memoryUsed }));
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Memories used']);
    again(reply({ words: [' \n\n'] }));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByTestId('reply-actions')).toHaveTextContent(/^12:00 PM$/);
  });

  it('has no Copy when all the words are a link that the chat hides', () => {
    show(reply({ words: ['📎 [Download poem.pdf](ax://artifact/abc123)'] }));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByTestId('reply-actions')).toHaveTextContent(/^12:00 PM$/);
  });

  it('isn’t there while the reply is being written', () => {
    show(reply({ at: '', memoryUsed }), { isFinished: false });
    expect(screen.queryByTestId('reply-actions')).toBeNull();
  });

  it('has no time when the reply has none, and is gone when that leaves it empty', () => {
    const { again } = show(reply({ at: '' }));
    expect(screen.getByTestId('reply-actions').querySelector('time')).toBeNull();
    expect(copy()).toBeVisible();
    again(reply({ words: [''], at: 'not a time' }));
    expect(screen.queryByTestId('reply-actions')).toBeNull();
  });

  it('keeps only its memories, while they are open, when the reply goes on', async () => {
    const { again } = show(reply({ memoryUsed }));
    await press(brain());
    again(reply({ at: '', memoryUsed }), false);
    expect(list()).toBeVisible();
    // Copy would take half a reply.
    expect(within(screen.getByTestId('reply-actions')).getAllByRole('button')).toEqual([brain()]);
    await press(brain());
    expect(screen.queryByTestId('reply-actions')).toBeNull();
    again(reply({ memoryUsed }));
    expect(copy()).toBeVisible();
    expect(list()).toBeNull();
  });

  it.each([
    ['Escape in the list', () => list()!.querySelector<HTMLElement>('button')!, (at: HTMLElement) => fireEvent.keyDown(at, { key: 'Escape' })],
    ['a press on its icon', () => brain(), (at: HTMLElement) => fireEvent.click(at)],
  ])('hands the keyboard to the chat when %s closes the memories of a reply that goes on', async (_what, at, close) => {
    const { again } = show(reply({ memoryUsed }));
    await press(brain());
    again(reply({ at: '', memoryUsed }), false);
    act(() => at().focus());
    close(document.activeElement as HTMLElement);
    expect(screen.queryByTestId('reply-actions')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Conversation with Quill' }));
    // What the list does as it goes doesn't take it away again.
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Conversation with Quill' }));
  });

  it.each([
    ['the message field', () => screen.getByRole('textbox')],
    ['nowhere', () => document.body],
  ])('leaves the keyboard where it is when it goes, in %s', (_what, at) => {
    const { again } = show(reply({ memoryUsed }));
    act(() => at().focus());
    again(reply({ at: '', memoryUsed }), false);
    expect(screen.queryByTestId('reply-actions')).toBeNull();
    expect(document.activeElement).toBe(at());
  });

  it('has its list closed when the memories come back after a read without them', async () => {
    const { again } = show(reply({ memoryUsed }));
    await press(brain());
    again(reply());
    expect(list()).toBeNull();
    const field = screen.getByRole('textbox');
    act(() => field.focus());
    again(reply({ memoryUsed }));
    expect(brain()).toBeVisible();
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(field);
  });
});

describe('Copy', () => {
  afterEach(() => vi.useRealTimers());
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it('copies every stretch of the reply as it was written, and says so once', async () => {
    const { onCopied } = show(reply());
    await press(copy());
    expect(writeText).toHaveBeenCalledExactlyOnceWith('Let me look.\n\n**Done.**');
    expect(copy()).toHaveAccessibleName('Copied');
    expect(onCopied).toHaveBeenCalledTimes(1);
    expect(refusals()).toEqual([]);
  });

  it('leaves out what the chat hides', async () => {
    show(reply({ words: ['Your poem is ready. [Download poem.pdf](ax://artifact/abc123) Enjoy it.'] }));
    await press(copy());
    expect(writeText).toHaveBeenCalledExactlyOnceWith('Your poem is ready. Enjoy it.');
  });

  it('looks for what the chat hides once, and not with each letter typed under the reply', async () => {
    const parse = vi.mocked(parser.fromMarkdown).mockClear();
    const link = '[Download poem.pdf](ax://artifact/abc123)';
    const { again } = show(reply());
    // Nothing to look for.
    expect(parse).not.toHaveBeenCalled();
    again(reply({ words: ['Let me write it.', `Ready. ${link}`] }));
    again(reply({ words: ['Let me write it.', `Ready. ${link}`] }));
    expect(parse).toHaveBeenCalledTimes(1);
    // When the reply says more, the copy does too.
    again(reply({ words: ['Let me write it.', `Ready. ${link} Enjoy it.`] }));
    await press(copy());
    expect(writeText).toHaveBeenCalledExactlyOnceWith('Let me write it.\n\nReady. Enjoy it.');
  });

  it('is Copy again two seconds after the last press', async () => {
    vi.useFakeTimers();
    const { onCopied } = show(reply());
    await press(copy());
    await wait(1500);
    await press(copy());
    expect(onCopied).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenCalledTimes(2);
    await wait(1900);
    expect(copy()).toHaveAccessibleName('Copied');
    await wait(100);
    expect(copy()).toHaveAccessibleName('Copy');
  });

  it('keeps the keyboard through both', async () => {
    vi.useFakeTimers();
    show(reply());
    const button = copy();
    button.focus();
    await press(button);
    expect(document.activeElement).toBe(button);
    await wait(2000);
    expect(copy()).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it.each([
    ['the browser refuses', () => writeText.mockRejectedValue(new DOMException('Write permission denied.', 'NotAllowedError'))],
    ['there is no clipboard, as on plain http', () => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })],
  ])('says what to do when %s, once however often it is pressed', async (_what, refuse) => {
    refuse();
    const { onCopied } = show(reply());
    await press(copy());
    expect(refusals()).toHaveLength(1);
    expect(within(screen.getByRole('alert')).getByText(REFUSED)).toBeInTheDocument();
    expect(copy()).toHaveAccessibleName('Copy');
    await press(copy());
    expect(refusals()).toHaveLength(1);
    expect(onCopied).not.toHaveBeenCalled();
    // The reply is the person's own. It goes nowhere but the clipboard.
    expect(JSON.stringify(warn.mock.calls)).not.toContain('Done.');
  });

  it('a refusal takes the tick back, and a copy that works takes the refusal back', async () => {
    show(reply());
    await press(copy());
    expect(copy()).toHaveAccessibleName('Copied');
    writeText.mockRejectedValueOnce(new Error('no'));
    await press(copy());
    expect(copy()).toHaveAccessibleName('Copy');
    expect(refusals()).toHaveLength(1);
    await press(copy());
    expect(copy()).toHaveAccessibleName('Copied');
    await waitFor(() => expect(refusals()).toEqual([]));
  });

  it('is refused once on screen, whichever reply it was, and not once it has worked for any', async () => {
    const row = (id: string) => <ReplyActions reply={{ ...reply(), id }} agent={{ id: 'a1', name: 'Quill' }} isFinished onCopied={() => {}} />;
    render(<><ToastRegion />{row('one')}{row('two')}</>);
    const [one, two] = screen.getAllByRole('button', { name: 'Copy' }) as [HTMLElement, HTMLElement];
    writeText.mockRejectedValue(new Error('no'));
    await press(one);
    await press(two);
    expect(refusals()).toHaveLength(1);
    writeText.mockResolvedValue(undefined);
    await press(one);
    expect(refusals()).toEqual([]);
  });
});
