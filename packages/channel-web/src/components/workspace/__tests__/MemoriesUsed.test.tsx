/**
 * The memories a reply used, behind the icon under it (TASK-628, SKILLS-12C).
 *
 * Closed by default, one row per memory the answer was handed, and Fix goes
 * through the shared dialog — after which the row says what happened to it
 * instead of offering Fix again. Nothing half done goes when the list closes.
 */
import { useState } from 'react';
import { freezeClock, NOON, thawClock } from '@/test-utils/time';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast, ToastRegion } from '@project-ax/ui';
import { isChatKept } from '@/lib/kept-chat';
import { workspaceApi } from '@/lib/workspace-api';
import type { AgentAccess, MemoryUsed, MemoryUsedStatement } from '@/lib/workspace-types';
import { PageCovered } from '@/lib/page-covered';
import { MemoriesUsed } from '../MemoriesUsed';
import {
  MEMORIES_USED,
  MEMORY_FIX,
  MEMORY_FIX_FIELD_LABEL,
  MEMORY_FIX_HELPER_TEAM,
  MEMORY_FIX_REASON_NEVER_RIGHT,
  MEMORY_FIX_TITLE,
  MEMORY_FIX_UNDO_FAILED,
  MEMORY_FIX_UNDONE,
  MEMORY_UNDO_RETRY,
  MEMORY_UPDATED,
  MEMORY_USED_SINCE,
  memoryFixLabel,
  memoryUndoFixLabel,
  memoryStatementText,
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

/** As a reply has it, which keeps whether the list is open. */
function Memories({ used: of, access = 'creator' }: { used: MemoryUsed; access?: AgentAccess }) {
  const [isOpen, setIsOpen] = useState(false);
  return <MemoriesUsed used={of} changes={[]} agent={{ id: 'a1', name: 'Quill', access }} isOpen={isOpen} onOpenChange={setIsOpen} />;
}

const trigger = (): HTMLElement => screen.getByRole('button', { name: 'Memories used' });
const popover = (): HTMLElement => screen.getByRole('dialog', { name: 'Memories used' });
const queryPopover = (): HTMLElement | null => screen.queryByRole('dialog', { name: 'Memories used' });
/** The Fix dialog. The list is a dialog too, and hidden while this one is open. */
const fixDialog = (): Promise<HTMLElement> => screen.findByRole('dialog', { name: MEMORY_FIX_TITLE });
const queryFixDialog = (): HTMLElement | null => screen.queryByRole('dialog', { name: MEMORY_FIX_TITLE });

/**
 * Open the list the way a keyboard does. jsdom does not synthesize a click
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

/** The row's date as the list words it: this year, so no year. */
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

beforeEach(() => {
  freezeClock();
  vi.clearAllMocks();
  correctMock.mockResolvedValue({ id: 'mem-new' });
  uncorrectMock.mockResolvedValue({ undone: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  thawClock();
});

describe('MemoriesUsed', () => {
  it('lists the memories as one named list, a row each, with Fix beside the one it fixes', () => {
    render(<Memories used={used([boston, tea])} />);
    open();
    const list = within(popover()).getByRole('list', { name: MEMORIES_USED });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText(memoryStatementText(boston))).toBeTruthy();
    expect(within(rows[0]!).getByRole('button', { name: memoryFixLabel('Boston') })).toBeTruthy();
    expect(within(rows[1]!).getByRole('button', { name: memoryFixLabel('tea') })).toBeTruthy();
  });

  it('offers no Fix to someone the agent is only shared with, and still lists the memories', () => {
    render(<Memories used={used([boston, { ...tea, closedSince: 'replaced' }], 'team')} access="audience" />);
    open();
    expect(within(popover()).getAllByRole('listitem')).toHaveLength(2);
    expect(within(popover()).getByText(memoryStatementText(boston))).toBeInTheDocument();
    // What became of a memory since is for everyone to see.
    expect(within(popover()).getByText(MEMORY_USED_SINCE.replaced)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Fix|Forget)/ })).toBeNull();
  });

  it.each(['creator', 'co-owner', 'team'] as const)('offers Fix to someone who may change it: %s', (access) => {
    render(<Memories used={used([boston], 'team')} access={access} />);
    open();
    expect(within(popover()).getByRole('button', { name: memoryFixLabel('Boston') })).toBeInTheDocument();
  });

  it('shows a long memory in full, as wrapping text, not cut to one line', () => {
    const long = { ...boston, value: 'a very long value that a person said '.repeat(6).trim() };
    render(<Memories used={used([long])} />);
    open();
    const line = screen.getByText(memoryStatementText(long));
    expect(line.textContent).toBe(memoryStatementText(long));
    expect(line.className).not.toContain('truncate');
    expect(line.className).toContain('break-words');
  });

  it('starts closed, and opens from the keyboard', async () => {
    render(<Memories used={used([boston])} />);
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(memoryStatementText(boston))).toBeNull();

    open();
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(await within(popover()).findByText(memoryStatementText(boston))).toBeInTheDocument();
    // Its title says what the icon says, and no number.
    expect(within(popover()).getByText('Memories used')).toBeVisible();
    expect(popover()).toContainElement(document.activeElement as HTMLElement);
  });

  it('draws each memory as a list item with its text, source and date', async () => {
    render(<Memories used={used([boston, tea])} />);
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
    render(<Memories used={used([{ ...tea, when: 'not a date' }])} />);
    open();
    expect(await screen.findByText('From a chat')).toBeInTheDocument();
  });

  it('a memory closed since the answer says so, and offers no Fix', async () => {
    render(
      <Memories used={used([{ ...boston, closedSince: 'replaced' }, { ...tea, closedSince: 'retracted' }])} />,
    );
    open();
    expect(await screen.findByText(MEMORY_USED_SINCE.replaced)).toBeInTheDocument();
    expect(screen.getByText(MEMORY_USED_SINCE.retracted)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Fix/ })).toBeNull();
  });

  it('Fix saves through the shared dialog, and the row flips to Updated', async () => {
    render(<Memories used={used([boston], 'team')} />);
    open();
    fireEvent.click(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
    const dialog = await fixDialog();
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
    expect(await screen.findByText(MEMORY_UPDATED)).toBeInTheDocument();
    await waitFor(() => expect(queryFixDialog()).toBeNull());
    expect(screen.queryByRole('button', { name: memoryFixLabel('Boston') })).toBeNull();
  });

  it('keeps its chat on screen while a memory is being fixed', async () => {
    render(<Memories used={used([boston], 'team')} />);
    open();
    fireEvent.click(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
    expect(isChatKept()).toBe(true);
    fireEvent.click(within(await fixDialog()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(isChatKept()).toBe(false));
  });

  it('"It was never right" flips the row to Fixed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Memories used={used([boston])} />);
    open();
    fireEvent.click(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
    const dialog = await fixDialog();
    fireEvent.click(within(dialog).getByRole('radio', { name: MEMORY_FIX_REASON_NEVER_RIGHT }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(correctMock).toHaveBeenCalledWith('a1', expect.objectContaining({ reason: 'never-right' })),
    );
    await screen.findByText(MEMORY_UPDATED);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    expect(screen.getByText(MEMORY_USED_SINCE.retracted)).toBeInTheDocument();
  });

  it('Undo on the receipt takes the fix back, and the row offers Fix again (TASK-634)', async () => {
    render(<Memories used={used([boston])} />);
    open();
    fireEvent.click(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
    const dialog = await fixDialog();
    fireEvent.change(within(dialog).getByLabelText(MEMORY_FIX_FIELD_LABEL), {
      target: { value: 'Cambridge' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(MEMORY_UPDATED)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: memoryUndoFixLabel('Cambridge') }));
    await waitFor(() =>
      expect(uncorrectMock).toHaveBeenCalledWith('a1', { id: 'mem-new', restore: 'm1' }),
    );
    expect(await screen.findByText(MEMORY_FIX_UNDONE, VISIBLE)).toBeInTheDocument();
    expect(screen.queryByText(MEMORY_USED_SINCE.replaced)).toBeNull();
    expect(screen.getByRole('button', { name: memoryFixLabel('Boston') })).toBeInTheDocument();
  });

  it('says once that a row changed: its own mark comes when the receipt under it has gone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Memories used={used([boston, { ...tea, closedSince: 'forgotten' }])} />);
    open();
    await fixBoston();
    const [row, other] = within(popover()).getAllByRole('listitem');
    expect(within(row!).getByText(MEMORY_UPDATED)).toBeVisible();
    expect(within(row!).queryByText(MEMORY_USED_SINCE.replaced)).toBeNull();
    // Neither its mark nor the Fix it no longer has.
    expect(within(row!).getAllByRole('button')).toEqual([screen.getByRole('button', { name: memoryUndoFixLabel('Cambridge') })]);
    expect(within(other!).getByText(MEMORY_USED_SINCE.forgotten)).toBeVisible();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    expect(within(row!).queryByText(MEMORY_UPDATED)).toBeNull();
    expect(within(row!).getByText(MEMORY_USED_SINCE.replaced)).toBeVisible();
  });

  it('nor beside an undo that failed, which says that the new version is still in place', async () => {
    uncorrectMock.mockRejectedValue(new Error('no'));
    render(<Memories used={used([boston])} />);
    open();
    await fixBoston();
    press(screen.getByRole('button', { name: memoryUndoFixLabel('Cambridge') }));
    expect(await screen.findByText(MEMORY_FIX_UNDO_FAILED)).toBeVisible();
    expect(screen.queryByText(MEMORY_USED_SINCE.replaced)).toBeNull();
  });

  it('renders untrusted memory text literally, never as markup', async () => {
    render(<Memories used={used([{ ...tea, value: '<b>x</b> [y](https://example.com)' }])} />);
    open();
    expect(await screen.findByText(/<b>x<\/b> \[y\]/)).toBeInTheDocument();
    expect(document.querySelector('b, a')).toBeNull();
  });
});

/** Activate a button the way a keyboard does: it has focus first, then it fires. */
function press(el: HTMLElement): void {
  el.focus();
  expect(document.activeElement).toBe(el);
  fireEvent.click(el);
}

describe('MemoriesUsed — where focus goes when the dialog closes (TASK-644)', () => {
  it('Save lands on the receipt\'s "Updated." line — not <body> — with Undo the next stop', async () => {
    render(<Memories used={used([boston])} />);
    open();
    press(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
    const dialog = await fixDialog();
    fireEvent.change(within(dialog).getByLabelText(MEMORY_FIX_FIELD_LABEL), {
      target: { value: 'Cambridge' },
    });
    press(within(dialog).getByRole('button', { name: 'Save' }));

    const outcome = await screen.findByText(MEMORY_UPDATED);
    await waitFor(() => expect(queryFixDialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    const undo = screen.getByRole('button', { name: memoryUndoFixLabel('Cambridge') });
    expect(outcome.compareDocumentPosition(undo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('Cancel returns focus to the Fix button it came from', async () => {
    render(<Memories used={used([boston])} />);
    open();
    const fix = await screen.findByRole('button', { name: memoryFixLabel('Boston') });
    press(fix);
    press(within(await fixDialog()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(queryFixDialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(fix));
  });

  it('Escape returns focus to the Fix button it came from', async () => {
    render(<Memories used={used([boston])} />);
    open();
    const fix = await screen.findByRole('button', { name: memoryFixLabel('Boston') });
    press(fix);
    await fixDialog();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(queryFixDialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(fix));
  });

  it('Cancel goes back to its opener even while an earlier fix\'s receipt is showing', async () => {
    render(<Memories used={used([boston, tea])} />);
    open();
    press(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
    press(within(await fixDialog()).getByRole('button', { name: 'Save' }));
    const outcome = await screen.findByText(MEMORY_UPDATED);
    await waitFor(() => expect(document.activeElement).toBe(outcome));

    // Only the close that follows a save lands on the receipt.
    const fixTea = screen.getByRole('button', { name: memoryFixLabel('tea') });
    press(fixTea);
    press(within(await fixDialog()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(queryFixDialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(fixTea));
    expect(screen.getByText(MEMORY_UPDATED)).toBeInTheDocument();
  });
});

/** Save a fix to Boston from the keyboard and wait for focus on "Updated.". */
async function fixBoston(): Promise<HTMLElement> {
  press(await screen.findByRole('button', { name: memoryFixLabel('Boston') }));
  const dialog = await fixDialog();
  fireEvent.change(within(dialog).getByLabelText(MEMORY_FIX_FIELD_LABEL), {
    target: { value: 'Cambridge' },
  });
  press(within(dialog).getByRole('button', { name: 'Save' }));
  const outcome = await screen.findByText(MEMORY_UPDATED);
  await waitFor(() => expect(queryFixDialog()).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(outcome));
  return outcome;
}

describe('MemoriesUsed — where focus goes after Undo or when the receipt runs out (TASK-651)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('Undo lands on the row it gave back — not <body> — with its Fix button the next stop', async () => {
    render(<Memories used={used([boston])} />);
    open();
    await fixBoston();
    press(screen.getByRole('button', { name: memoryUndoFixLabel('Cambridge') }));

    const fix = await screen.findByRole('button', { name: memoryFixLabel('Boston') });
    const row = screen.getByText(memoryStatementText(boston));
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(row.compareDocumentPosition(fix) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a memory the answer used twice: Undo lands on its first line', async () => {
    render(<Memories used={used([boston, boston])} />);
    open();
    press(screen.getAllByRole('button', { name: memoryFixLabel('Boston') })[0]!);
    const dialog = await fixDialog();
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
    render(<Memories used={used([boston])} />);
    open();
    await fixBoston();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    await waitFor(() => expect(screen.queryByText(MEMORY_UPDATED)).toBeNull());
    expect(document.activeElement).toBe(screen.getByText(memoryStatementText(boston)));
  });

  it("a receipt that runs out after its row is gone hands focus to the list's title", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { rerender } = render(<Memories used={used([boston, tea])} />);
    open();
    await fixBoston();
    // The answer's list is re-drawn without the fixed row: there is no row left to land on.
    rerender(<Memories used={used([tea])} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    await waitFor(() => expect(screen.queryByText(MEMORY_UPDATED)).toBeNull());
    // The title is the backstop: focus lands there, never on <body>.
    expect(document.activeElement).toBe(within(popover()).getByText('Memories used'));
  });

  it('a receipt keeps the keyboard when its row goes and comes back, and takes it from nothing else', async () => {
    const { rerender } = render(<Memories used={used([tea, boston])} />);
    open();
    await fixBoston();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText(MEMORY_UPDATED)));
    rerender(<Memories used={used([tea])} />);
    expect(document.activeElement).toBe(screen.getByText(MEMORY_UPDATED));
    rerender(<Memories used={used([tea, boston])} />);
    expect(document.activeElement).toBe(screen.getByText(MEMORY_UPDATED));

    const other = screen.getByRole('button', { name: memoryFixLabel('tea') });
    other.focus();
    rerender(<Memories used={used([tea])} />);
    expect(screen.getByText(MEMORY_UPDATED)).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: memoryFixLabel('tea') }));
  });

  it('a receipt that runs out while focus is elsewhere leaves focus alone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Memories used={used([boston])} />);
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
    render(<Memories used={used([boston])} />);
    open();
    // The receipt's announcer: the one screen-reader-only status region, taken before the action.
    const announcers = screen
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

/** A press outside: Radix listens from the next tick after the list opened. */
async function pressOutside(): Promise<void> {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  fireEvent.pointerDown(document.body, { button: 0 });
}
const pressEscape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

describe('MemoriesUsed — what closes the list, and what keeps it open', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('Escape closes it and gives the icon its focus back; a press outside closes it too', async () => {
    render(<Memories used={used([boston])} />);
    open();
    pressEscape();
    expect(queryPopover()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
    open();
    await pressOutside();
    expect(queryPopover()).toBeNull();
  });

  it('stays while a memory is being fixed, and Escape closes one layer at a time', async () => {
    render(<Memories used={used([boston])} />);
    open();
    const fix = await screen.findByRole('button', { name: memoryFixLabel('Boston') });
    press(fix);
    await fixDialog();
    pressEscape();
    await waitFor(() => expect(queryFixDialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(fix));
    expect(popover()).toBeVisible();
    pressEscape();
    expect(queryPopover()).toBeNull();
  });

  it('stays when a Save closes the dialog in front of it', async () => {
    render(<Memories used={used([boston])} />);
    open();
    const list = popover();
    const outcome = await fixBoston();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(popover()).toBe(list);
    expect(document.activeElement).toBe(outcome);
  });

  it.each([
    ['Escape', () => pressEscape()],
    ['a press outside', () => pressOutside()],
    ['its own icon', () => open()],
  ])('%s closes it also while a fix can be undone, and the undo is there on reopening with the seconds left', async (_what, close) => {
    // The clock stands since `beforeEach`, and goes on only here.
    render(<Memories used={used([tea, boston])} />);
    open();
    await fixBoston();
    await close();
    expect(queryPopover()).toBeNull();
    // Escape gives the icon its focus back a moment later.
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vi.setSystemTime(NOON.getTime() + 4_000);
    open();
    expect(await screen.findByText('6s')).toBeVisible();
    // It opens at the receipt, which may be far down, and not at the first Fix: the time is running.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText(MEMORY_UPDATED)));
    press(screen.getByRole('button', { name: memoryUndoFixLabel('Cambridge') }));
    await waitFor(() => expect(uncorrectMock).toHaveBeenCalledWith('a1', { id: 'mem-new', restore: 'm1' }));
    expect(await screen.findByRole('button', { name: memoryFixLabel('Boston') })).toBeVisible();
  });

  it('closed with the undo still running, the icon has the focus and keeps it when the time runs out', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Memories used={used([boston])} />);
    open();
    await fixBoston();
    pressEscape();
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    expect(document.activeElement).toBe(trigger());
    open();
    expect(screen.queryByText(MEMORY_UPDATED)).toBeNull();
    expect(screen.getByText(MEMORY_USED_SINCE.replaced)).toBeVisible();
  });

  it('an undo that failed is still there on reopening', async () => {
    uncorrectMock.mockRejectedValue(new Error('no'));
    render(<Memories used={used([boston])} />);
    open();
    await fixBoston();
    press(screen.getByRole('button', { name: memoryUndoFixLabel('Cambridge') }));
    expect(await screen.findByText(MEMORY_FIX_UNDO_FAILED)).toBeVisible();
    pressEscape();
    expect(queryPopover()).toBeNull();
    open();
    expect(screen.getByRole('button', { name: MEMORY_UNDO_RETRY })).toBeVisible();
  });

  describe('an undo that fails', () => {
    const said = () => within(screen.getByRole('region', { name: 'Notifications' })).queryAllByText(MEMORY_FIX_UNDO_FAILED);
    /** Undoes a fix whose undo hasn't been answered yet. */
    async function undo() {
      let refuse!: (e: Error) => void;
      uncorrectMock.mockReturnValueOnce(new Promise((_answer, reject) => { refuse = reject; }));
      press(await screen.findByRole('button', { name: new RegExp(`^(${memoryUndoFixLabel('Cambridge')}|${MEMORY_UNDO_RETRY})$`) }));
      return () => act(async () => refuse(new Error('no')));
    }
    /** Escape, and the icon has the keyboard back. */
    async function close() {
      pressEscape();
      expect(queryPopover()).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(trigger()));
    }
    afterEach(() => act(() => toast.dismissAll()));

    it('is said on the page when the list is closed by then, once, until the list says it', async () => {
      const { rerender } = render(<><ToastRegion /><Memories used={used([boston])} /></>);
      open();
      await fixBoston();
      const fail = await undo();
      await close();
      expect(said()).toEqual([]);
      await fail();
      expect(said()).toHaveLength(1);
      expect(within(screen.getByRole('alert')).getByText(MEMORY_FIX_UNDO_FAILED)).toBeVisible();
      rerender(<><ToastRegion /><Memories used={used([tea, boston])} /></>);
      expect(said()).toHaveLength(1);

      open();
      expect(within(popover()).getByText(MEMORY_FIX_UNDO_FAILED)).toBeVisible();
      await waitFor(() => expect(said()).toEqual([]));
      await close();
      open();
      expect(said()).toEqual([]);

      // Another try is another failure.
      const failAgain = await undo();
      await close();
      await failAgain();
      expect(said()).toHaveLength(1);
    });

    it('is said in the list alone when that is open, also once it closes', async () => {
      render(<><ToastRegion /><Memories used={used([boston])} /></>);
      open();
      await fixBoston();
      await (await undo())();
      expect(within(popover()).getByText(MEMORY_FIX_UNDO_FAILED)).toBeVisible();
      expect(said()).toEqual([]);
      await close();
      expect(said()).toEqual([]);
    });

    it('is said on the page when the chat has gone by then', async () => {
      const { rerender } = render(<><ToastRegion /><Memories used={used([boston])} /></>);
      open();
      await fixBoston();
      const fail = await undo();
      rerender(<ToastRegion />);
      await fail();
      expect(said()).toHaveLength(1);
    });
  });

  it('closes when another page covers the chat, also while a fix can be undone', async () => {
    const page = (isCovered: boolean) => (
      <PageCovered value={isCovered}>
        <Memories used={used([boston])} />
      </PageCovered>
    );
    const { rerender } = render(page(false));
    open();
    await fixBoston();
    rerender(page(true));
    expect(queryPopover()).toBeNull();
    rerender(page(false));
    expect(queryPopover()).toBeNull();
  });
});

describe('MemoriesUsed — a long list', () => {
  const many = Array.from({ length: 40 }, (_, i): MemoryUsedStatement => ({ ...tea, id: `m${i}`, value: `tea number ${i}` }));

  it('has a row for each, and says what a fix did right under the row it fixed, in sight', async () => {
    const scrolled = vi.fn();
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element, how) { scrolled(this, how); });
    render(<Memories used={used(many)} />);
    open();
    const rows = within(popover()).getAllByRole('listitem');
    expect(rows).toHaveLength(40);
    press(within(rows[20]!).getByRole('button', { name: memoryFixLabel('tea number 20') }));
    press(within(await fixDialog()).getByRole('button', { name: 'Save' }));
    const outcome = await within(rows[20]!).findByText(MEMORY_UPDATED);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled.mock.calls[0]![0]).toContainElement(outcome);
    expect(scrolled.mock.calls[0]![1]).toEqual({ block: 'nearest' });

    // Opened again, it is brought into sight again.
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    pressEscape();
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
    scrolled.mockClear();
    open();
    await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(1));
    expect(scrolled.mock.calls[0]![0]).toContainElement(screen.getByText(MEMORY_UPDATED));
  });

  it('stays at its top when it opens with nothing to undo', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    render(<Memories used={used(many)} />);
    open();
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)); });
    expect(scrolled).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: memoryFixLabel('tea number 0') }));
  });

  it('nor when it opens on an undo that failed: that has no clock, and the keyboard starts at the top', async () => {
    uncorrectMock.mockRejectedValue(new Error('no'));
    render(<Memories used={used([...many, boston])} />);
    open();
    await fixBoston();
    press(screen.getByRole('button', { name: memoryUndoFixLabel('Cambridge') }));
    expect(await screen.findByText(MEMORY_FIX_UNDO_FAILED)).toBeVisible();
    pressEscape();
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    open();
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)); });
    expect(screen.getByText(MEMORY_FIX_UNDO_FAILED)).toBeVisible();
    expect(scrolled).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: memoryFixLabel('tea number 0') }));
  });

  it('a memory listed twice says it once, under the first', async () => {
    render(<Memories used={used([boston, tea, boston])} />);
    open();
    await act(async () => press(screen.getAllByRole('button', { name: memoryFixLabel('Boston') })[1]!));
    press(within(await fixDialog()).getByRole('button', { name: 'Save' }));
    await screen.findByText(MEMORY_UPDATED);
    const rows = within(popover()).getAllByRole('listitem');
    expect(within(rows[0]!).getByText(MEMORY_UPDATED)).toBeVisible();
    expect(screen.getAllByText(MEMORY_UPDATED)).toHaveLength(1);
    // The other one has no receipt under it, so it has its mark.
    expect(within(rows[2]!).getByText(MEMORY_USED_SINCE.replaced)).toBeVisible();
    expect(screen.getAllByText(MEMORY_USED_SINCE.replaced)).toHaveLength(1);
  });
});
