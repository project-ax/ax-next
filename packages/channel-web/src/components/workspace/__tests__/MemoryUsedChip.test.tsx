/**
 * The "Used N memories" chip under an answer (TASK-628).
 *
 * Closed by default, a real disclosure (aria-expanded), one row per memory
 * the answer was handed, and Fix goes through the shared dialog — after which
 * the row says what happened to it instead of offering Fix again.
 */
import { freezeClock, thawClock } from '@/test-utils/time';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { isChatKept } from '@/lib/kept-chat';
import { workspaceApi } from '@/lib/workspace-api';
import type { MemoryUsed, MemoryUsedStatement } from '@/lib/workspace-types';
import { MemoryUsedChip } from '../MemoryUsedChip';
import {
  MEMORY_FIX,
  MEMORY_FIX_FIELD_LABEL,
  MEMORY_FIX_HELPER_TEAM,
  MEMORY_FIX_REASON_NEVER_RIGHT,
  MEMORY_FIX_UNDONE,
  MEMORY_UPDATED,
  MEMORY_USED_SINCE,
  memoryFixLabel,
  memoryUndoFixLabel,
  memoryStatementText,
  memoryUsedLabel,
} from '../memory-copy';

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
      rememberMemory: vi.fn(),
      correctMemory: vi.fn(),
      forgetMemory: vi.fn(),
      uncorrectMemory: vi.fn(),
    },
  };
});

const correctMock = vi.mocked(workspaceApi.correctMemory);
const uncorrectMock = vi.mocked(workspaceApi.uncorrectMemory);

const boston: MemoryUsedStatement = {
  id: 'm1',
  about: 'user:alice',
  aboutText: 'you',
  relation: 'lives_in',
  value: 'Boston',
  when: '2026-09-01T12:00:00.000Z',
  savedBy: 'person',
};
const tea: MemoryUsedStatement = {
  id: 'm2',
  about: 'user:alice',
  aboutText: 'you',
  relation: 'likes',
  value: 'tea',
  when: '2026-08-15T12:00:00.000Z',
};

const used = (statements: MemoryUsedStatement[], visibility?: 'personal' | 'team'): MemoryUsed => ({
  statements,
  ...(visibility !== undefined ? { visibility } : {}),
});

function trigger(): HTMLElement {
  const chip = screen.getByTestId('workspace-memory-used');
  return within(chip).getByRole('button', { name: /^Used / });
}

/**
 * Open the chip the way a keyboard does. jsdom does not synthesize a click
 * from Enter/Space (and `user-event` is not a dependency here), so this pins
 * the part that makes the keyboard work in a browser — the trigger is a
 * focusable native `<button>`, which the browser activates on Enter and Space
 * — and then delivers that activation.
 */
function open(): void {
  const t = trigger();
  expect(t.tagName).toBe('BUTTON');
  t.focus();
  expect(document.activeElement).toBe(t);
  fireEvent.click(t);
}

/** The row's date as the chip words it: this year, so no year. */
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

beforeEach(() => {
  freezeClock();
  vi.clearAllMocks();
  correctMock.mockResolvedValue({ id: 'mem-new' });
  uncorrectMock.mockResolvedValue({ undone: true });
});

afterEach(() => thawClock());

describe('MemoryUsedChip', () => {
  it('counts one memory in the singular', () => {
    render(<MemoryUsedChip used={used([boston])} agentId="a1" />);
    expect(trigger().textContent).toContain(memoryUsedLabel(1));
    expect(trigger().textContent).toContain('Used 1 memory');
  });

  it('lists the memories as one named list, a row each, with Fix beside the one it fixes', () => {
    render(<MemoryUsedChip used={used([boston, tea])} agentId="a1" />);
    open();
    const list = screen.getByRole('list', { name: memoryUsedLabel(2) });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText(memoryStatementText(boston))).toBeTruthy();
    expect(within(rows[0]!).getByRole('button', { name: memoryFixLabel('Boston') })).toBeTruthy();
    expect(within(rows[1]!).getByRole('button', { name: memoryFixLabel('tea') })).toBeTruthy();
  });

  it('shows a long memory in full, as wrapping text, not cut to one line', () => {
    const long = { ...boston, value: 'a very long value that a person said '.repeat(6).trim() };
    render(<MemoryUsedChip used={used([long])} agentId="a1" />);
    open();
    const line = screen.getByText(memoryStatementText(long));
    expect(line.textContent).toBe(memoryStatementText(long));
    expect(line.className).not.toContain('truncate');
    expect(line.className).toContain('break-words');
  });

  it('counts several memories in the plural', () => {
    render(<MemoryUsedChip used={used([boston, tea])} agentId="a1" />);
    expect(trigger().textContent).toContain('Used 2 memories');
  });

  it('starts closed, and opens from the keyboard', async () => {
    render(<MemoryUsedChip used={used([boston])} agentId="a1" />);
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(memoryStatementText(boston))).toBeNull();

    open();
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText(memoryStatementText(boston))).toBeInTheDocument();
  });

  it('draws each memory as a list item with its text, source and date', async () => {
    render(<MemoryUsedChip used={used([boston, tea])} agentId="a1" />);
    open();
    const items = await screen.findAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByText(memoryStatementText(boston))).toBeInTheDocument();
    expect(within(items[0]!).getByText(`Saved by a person · ${day(boston.when)}`)).toBeInTheDocument();
    expect(within(items[1]!).getByText(memoryStatementText(tea))).toBeInTheDocument();
    expect(within(items[1]!).getByText(`From a chat · ${day(tea.when)}`)).toBeInTheDocument();
    expect(
      within(items[0]!).getByRole('button', { name: memoryFixLabel('Boston') }).textContent,
    ).toBe(MEMORY_FIX);
  });

  it('an unparseable date leaves just the source', async () => {
    render(<MemoryUsedChip used={used([{ ...tea, when: 'not a date' }])} agentId="a1" />);
    open();
    expect(await screen.findByText('From a chat')).toBeInTheDocument();
  });

  it('a memory closed since the answer says so, and offers no Fix', async () => {
    render(
      <MemoryUsedChip
        used={used([{ ...boston, closedSince: 'replaced' }, { ...tea, closedSince: 'retracted' }])}
        agentId="a1"
      />,
    );
    open();
    expect(await screen.findByText(MEMORY_USED_SINCE.replaced)).toBeInTheDocument();
    expect(screen.getByText(MEMORY_USED_SINCE.retracted)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Fix/ })).toBeNull();
  });

  it('Fix saves through the shared dialog, and the row flips to Updated', async () => {
    render(<MemoryUsedChip used={used([boston], 'team')} agentId="a1" />);
    open();
    fireEvent.click(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(MEMORY_FIX_HELPER_TEAM)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText(MEMORY_FIX_FIELD_LABEL), {
      target: { value: 'Cambridge' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(correctMock).toHaveBeenCalledWith('a1', {
        id: 'm1',
        about: 'user:alice',
        relation: 'lives_in',
        value: 'Cambridge',
        reason: 'changed',
      }),
    );
    expect(await screen.findByText(MEMORY_USED_SINCE.replaced)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('button', { name: memoryFixLabel('Boston') })).toBeNull();
  });

  it('keeps its chat on screen while a memory is being fixed', async () => {
    render(<MemoryUsedChip used={used([boston], 'team')} agentId="a1" />);
    open();
    fireEvent.click(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
    expect(isChatKept()).toBe(true);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(isChatKept()).toBe(false));
  });

  it('"It was never right" flips the row to Fixed', async () => {
    render(<MemoryUsedChip used={used([boston])} agentId="a1" />);
    open();
    fireEvent.click(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: MEMORY_FIX_REASON_NEVER_RIGHT }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(correctMock).toHaveBeenCalledWith('a1', expect.objectContaining({ reason: 'never-right' })),
    );
    expect(await screen.findByText(MEMORY_USED_SINCE.retracted)).toBeInTheDocument();
  });

  it('Undo on the receipt takes the fix back, and the row offers Fix again (TASK-634)', async () => {
    render(<MemoryUsedChip used={used([boston])} agentId="a1" />);
    open();
    fireEvent.click(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(MEMORY_FIX_FIELD_LABEL), {
      target: { value: 'Cambridge' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(MEMORY_UPDATED)).toBeInTheDocument();
    expect(screen.getByText(MEMORY_USED_SINCE.replaced)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: memoryUndoFixLabel('Cambridge') }));
    await waitFor(() =>
      expect(uncorrectMock).toHaveBeenCalledWith('a1', { id: 'mem-new', restore: 'm1' }),
    );
    expect(await screen.findByText(MEMORY_FIX_UNDONE, VISIBLE)).toBeInTheDocument();
    expect(screen.queryByText(MEMORY_USED_SINCE.replaced)).toBeNull();
    expect(screen.getByRole('button', { name: memoryFixLabel('Boston') })).toBeInTheDocument();
  });

  it('renders untrusted memory text literally, never as markup', async () => {
    const { container } = render(
      <MemoryUsedChip used={used([{ ...tea, value: '<b>x</b>' }])} agentId="a1" />,
    );
    open();
    expect(await screen.findByText(/<b>x<\/b>/)).toBeInTheDocument();
    expect(container.querySelector('b')).toBeNull();
  });
});

/** Activate a button the way a keyboard does: it has focus first, then it fires. */
function press(el: HTMLElement): void {
  el.focus();
  expect(document.activeElement).toBe(el);
  fireEvent.click(el);
}

describe('MemoryUsedChip — where focus goes when the dialog closes (TASK-644)', () => {
  it('Save lands on the receipt\'s "Updated." line — not <body> — with Undo the next stop', async () => {
    render(<MemoryUsedChip used={used([boston])} agentId="a1" />);
    open();
    press(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(MEMORY_FIX_FIELD_LABEL), {
      target: { value: 'Cambridge' },
    });
    press(within(dialog).getByRole('button', { name: 'Save' }));

    const outcome = await screen.findByText(MEMORY_UPDATED);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    const undo = screen.getByRole('button', { name: memoryUndoFixLabel('Cambridge') });
    expect(outcome.compareDocumentPosition(undo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('Cancel returns focus to the Fix button it came from', async () => {
    render(<MemoryUsedChip used={used([boston])} agentId="a1" />);
    open();
    const fix = await screen.findByRole('button', { name: memoryFixLabel('Boston') });
    press(fix);
    press(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(fix));
  });

  it('Escape returns focus to the Fix button it came from', async () => {
    render(<MemoryUsedChip used={used([boston])} agentId="a1" />);
    open();
    const fix = await screen.findByRole('button', { name: memoryFixLabel('Boston') });
    press(fix);
    await screen.findByRole('dialog');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(fix));
  });

  it('Cancel goes back to its opener even while an earlier fix\'s receipt is showing', async () => {
    render(<MemoryUsedChip used={used([boston, tea])} agentId="a1" />);
    open();
    press(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
    press(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
    const outcome = await screen.findByText(MEMORY_UPDATED);
    await waitFor(() => expect(document.activeElement).toBe(outcome));

    // Only the close that follows a save lands on the receipt.
    const fixTea = screen.getByRole('button', { name: memoryFixLabel('tea') });
    press(fixTea);
    press(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(fixTea));
    expect(screen.getByText(MEMORY_UPDATED)).toBeInTheDocument();
  });
});

/** Save a fix to Boston from the keyboard and wait for focus on "Updated.". */
async function fixBoston(): Promise<HTMLElement> {
  press(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText(MEMORY_FIX_FIELD_LABEL), {
    target: { value: 'Cambridge' },
  });
  press(within(dialog).getByRole('button', { name: 'Save' }));
  const outcome = await screen.findByText(MEMORY_UPDATED);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(outcome));
  return outcome;
}

describe('MemoryUsedChip — where focus goes after Undo or when the receipt runs out (TASK-651)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('Undo lands on the row it gave back — not <body> — with its Fix button the next stop', async () => {
    render(<MemoryUsedChip used={used([boston])} agentId="a1" />);
    open();
    await fixBoston();
    press(screen.getByRole('button', { name: memoryUndoFixLabel('Cambridge') }));

    const fix = await screen.findByRole('button', { name: memoryFixLabel('Boston') });
    const row = screen.getByText(memoryStatementText(boston));
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(row.compareDocumentPosition(fix) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a memory the answer used twice: Undo lands on its first line', async () => {
    render(<MemoryUsedChip used={used([boston, boston])} agentId="a1" />);
    open();
    press(screen.getAllByRole('button', { name: memoryFixLabel('Boston') })[0]!);
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(MEMORY_FIX_FIELD_LABEL), {
      target: { value: 'Cambridge' },
    });
    press(within(dialog).getByRole('button', { name: 'Save' }));
    const outcome = await screen.findByText(MEMORY_UPDATED);
    await waitFor(() => expect(document.activeElement).toBe(outcome));

    press(screen.getByRole('button', { name: memoryUndoFixLabel('Cambridge') }));
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: memoryFixLabel('Boston') })).toHaveLength(2),
    );
    const lines = screen.getAllByText(memoryStatementText(boston));
    expect(lines).toHaveLength(2);
    await waitFor(() => expect(document.activeElement).toBe(lines[0]));
  });

  it('a receipt that runs out while it has focus hands focus to the fixed row', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MemoryUsedChip used={used([boston])} agentId="a1" />);
    open();
    await fixBoston();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    await waitFor(() => expect(screen.queryByText(MEMORY_UPDATED)).toBeNull());
    expect(document.activeElement).toBe(screen.getByText(memoryStatementText(boston)));
  });

  it("a receipt that runs out after its row is gone hands focus to the chip's summary", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { rerender } = render(<MemoryUsedChip used={used([boston, tea])} agentId="a1" />);
    open();
    await fixBoston();
    // The answer's list is re-drawn without the fixed row: there is no row left to land on.
    rerender(<MemoryUsedChip used={used([tea])} agentId="a1" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    await waitFor(() => expect(screen.queryByText(MEMORY_UPDATED)).toBeNull());
    // The heading is the backstop: focus lands on the summary, never on <body>.
    expect(document.activeElement).toBe(trigger());
  });

  it('a receipt that runs out while focus is elsewhere leaves focus alone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MemoryUsedChip used={used([boston])} agentId="a1" />);
    open();
    await fixBoston();
    const t = trigger();
    t.focus();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    await waitFor(() => expect(screen.queryByText(MEMORY_UPDATED)).toBeNull());
    expect(document.activeElement).toBe(t);
  });

  it('says each outcome once: "Updated." by focus alone, "Fix undone." by the live region', async () => {
    render(<MemoryUsedChip used={used([boston])} agentId="a1" />);
    open();
    // The receipt's announcer: the one screen-reader-only status region in the chip, taken before the action.
    const announcers = within(screen.getByTestId('workspace-memory-used'))
      .getAllByRole('status')
      .filter((el) => el.classList.contains('ax-sr-only'));
    expect(announcers).toHaveLength(1);
    const said = announcers[0]!;
    expect(said.textContent).toBe('');
    const outcome = await fixBoston();
    // The node focus lands on is not itself a live region, so it is not read twice.
    expect(outcome.closest('[role="status"],[role="alert"],[aria-live]')).toBeNull();
    expect(said.textContent).toBe('');

    press(screen.getByRole('button', { name: memoryUndoFixLabel('Cambridge') }));
    await waitFor(() => expect(said.textContent).toBe(MEMORY_FIX_UNDONE));
    expect(said.getAttribute('role')).toBe('status');
    // Focus went to the row, so the visible words are not a second live region.
    const visible = screen
      .getAllByText(MEMORY_FIX_UNDONE)
      .filter((n) => !said.contains(n));
    expect(visible.length).toBeGreaterThan(0);
    for (const n of visible) {
      expect(n.closest('[role="status"],[role="alert"],[aria-live]')).toBeNull();
    }
  });
});
