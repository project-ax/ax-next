import { freezeClock, thawClock, visibleText } from '@/test-utils/time';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  workspaceApi,
  type AgentMemoryRead,
  type FactMemoryStatement,
} from '@/lib/workspace-api';
import type { FactMemoryPage } from '@/lib/workspace-types';
import { MemorySurface } from '../FactsMemory';
import { CompactSurfaceContext } from '@/lib/use-compact';
import { MemoryFixesContext, useFixLedger } from '@/lib/use-conversation-memory';
import { MEMORY_FIX_SAVE_FAILED, memoryForgetLabel } from '../memory-copy';

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      recallMemory: vi.fn(),
      rememberMemory: vi.fn(),
      correctMemory: vi.fn(),
      forgetMemory: vi.fn(),
      unforgetMemory: vi.fn(),
      uncorrectMemory: vi.fn(),
    },
  };
});

const recallMock = vi.mocked(workspaceApi.recallMemory);
const rememberMock = vi.mocked(workspaceApi.rememberMemory);
const correctMock = vi.mocked(workspaceApi.correctMemory);
const forgetMock = vi.mocked(workspaceApi.forgetMemory);
const unforgetMock = vi.mocked(workspaceApi.unforgetMemory);

const fact = (over: Partial<FactMemoryStatement> & { id: string }): FactMemoryStatement => ({
  about: 'user:alice',
  aboutText: 'you',
  relation: 'lives_in',
  value: 'Boston',
  when: '2026-09-01T00:00:00.000Z',
  ...over,
});

const read = (
  factsAvailable: boolean,
  factsVisibility?: 'personal' | 'team',
): AgentMemoryRead => ({
  rules: {
    status: 'ok',
    doc: { name: 'Your rules', scope: 'rules', body: '- Always cc Priya' },
  },
  ...(factsAvailable ? { factsAvailable: true } : {}),
  ...(factsVisibility !== undefined ? { factsVisibility } : {}),
});

// Every test runs at the same frozen "now": a noted date reads with its year once it is not this year.
beforeEach(() => {
  freezeClock();
  vi.clearAllMocks();
  recallMock.mockResolvedValue({ statements: [], degraded: [] });
  rememberMock.mockResolvedValue({ id: 'mem-new' });
  correctMock.mockResolvedValue({ id: 'mem-new' });
  forgetMock.mockResolvedValue({ forgotten: true });
});

/** Open the real row menu before choosing its correction action. The menu's group is named by the memory; its items by the verb. */
async function memoryAction(label: string): Promise<HTMLElement> {
  const value = label.slice(label.indexOf(': ') + 2);
  const verb = label.slice(0, label.indexOf(': '));
  const trigger = await screen.findByRole('button', { name: `Memory actions: ${value}` });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const group = await screen.findByRole('group', { name: value });
  return within(group).getByRole('menuitem', { name: verb });
}

afterEach(() => thawClock());

describe('MemorySurface', () => {
  it.each([false, true])('renders valid DOM: React reports no nesting error (compact=%s)', async (compact) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    recallMock.mockResolvedValue({ statements: [fact({ id: 'a' }), fact({ id: 'b', kind: 'opinion' })], degraded: [] });
    render(<CompactSurfaceContext.Provider value={compact}>
      <MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />
    </CompactSurfaceContext.Provider>);
    await screen.findByText('Preference');
    const calls = error.mock.calls.map((c) => String(c[0]));
    error.mockRestore();
    expect(calls).toEqual([]);
  });

  it.each([false, true])('uses Preference and Fact chips with saved-by fallbacks (compact=%s)', async (compact) => {
    recallMock.mockResolvedValue({ statements: [
      fact({ id: 'opinion', kind: 'opinion', savedBy: 'person' }),
      fact({ id: 'observation', kind: 'observation' }),
      fact({ id: 'world', kind: 'world' }),
      fact({ id: 'experience', kind: 'experience' }),
      fact({ id: 'person', savedBy: 'person' }),
      fact({ id: 'agent', savedBy: 'agent' }),
      fact({ id: 'older' }),
    ], degraded: [] });
    render(<CompactSurfaceContext.Provider value={compact}>
      <MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />
    </CompactSurfaceContext.Provider>);
    // The word alone tells the kinds apart: neither needs anybody, so both badges are muted words with no fill.
    await screen.findByText('Preference');
    expect(screen.getAllByText('Fact')).toHaveLength(3);
    for (const kind of [screen.getByText('Preference'), ...screen.getAllByText('Fact')]) {
      expect(kind.parentElement).toHaveClass('ax-text-fg-muted');
      expect(kind.parentElement!.className).not.toMatch(/ax-bg-/);
    }
    expect(screen.getByText('Saved by a person')).toBeInTheDocument();
    expect(screen.getByText('Agent note')).toBeInTheDocument();
    expect(screen.getByText('Older memory')).toBeInTheDocument();
    expect(screen.queryByText('Person')).toBeNull();
    expect(screen.queryByText('Project')).toBeNull();
  });

  it.each([false, true])('a shared memory shows the Shared badge beside its kind; a private one does not (compact=%s)', async (compact) => {
    recallMock.mockResolvedValue({ statements: [
      fact({ id: 'shared', value: 'Boston', kind: 'world', audience: 'shared' }),
      fact({ id: 'private', value: 'Paris', kind: 'world' }),
    ], degraded: [] });
    render(<CompactSurfaceContext.Provider value={compact}>
      <MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />
    </CompactSurfaceContext.Provider>);
    const badge = await screen.findByText('Shared');
    expect(screen.getAllByText('Shared')).toHaveLength(1);
    // The hint is always in the accessibility tree (no hover needed), as the old `title` was.
    const hint = screen.getByText('Learned in a shared conversation. Anyone there could see it.');
    expect(hint).toHaveClass('ax-sr-only');
    // Beside its kind: the same container as the shared row's Fact badge.
    const badges = badge.parentElement!.parentElement!;
    expect(badges).toContainElement(hint);
    expect(badges).toContainElement(within(badges).getByText('Fact'));
  });

  it.each([0, 1, 3])('shows the current-memory footer for %s memories', async (count) => {
    recallMock.mockResolvedValue({ statements: Array.from({ length: count }, (_, i) => fact({ id: `m${i}` })), degraded: [] });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    expect(await screen.findByText(`${count} ${count === 1 ? 'memory' : 'memories'} · Fix and Forget live in each row's menu.`)).toBeInTheDocument();
  });

  it('keeps the 40-row limit guidance in the list and in search', async () => {
    recallMock.mockResolvedValue({ statements: Array.from({ length: 40 }, (_, i) => fact({ id: `m${i}` })), degraded: [] });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    const cap = 'Showing 40 memories. Use search to find more.';
    await screen.findByText(cap);
    expect(screen.getByText(/40 memories · Fix and Forget/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'Boston' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('Best matches first.');
    expect(screen.getByText(cap)).toBeInTheDocument();
    expect(screen.queryByText(/Fix and Forget live/)).toBeNull();
  });

  it('uses Yesterday across the fall DST change and handles an invalid noted date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 2, 0, 15));
    try {
      recallMock.mockResolvedValue({ statements: [
        fact({ id: 'dst', when: new Date(2026, 10, 1, 0, 1).toISOString() }),
        fact({ id: 'invalid', when: 'unknown' }),
      ], degraded: [] });
      render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
      expect(await screen.findByText('Yesterday 12:01 AM')).toBeInTheDocument();
      expect(screen.getByText('Unknown date')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts only current memories in history and hides the footer while searching', async () => {
    const current = fact({ id: 'current' });
    recallMock.mockImplementation(async (_id, options) => ({ statements: options?.history ? [current,
      fact({ id: 'replaced', until: '2026-10-01T00:00:00Z', closure: 'replaced' }),
      fact({ id: 'overridden', closure: 'overridden' }),
    ] : [current], degraded: [] }));
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    const footer = "1 memory · Fix and Forget live in each row's menu.";
    await screen.findByText(footer);
    fireEvent.click(screen.getByRole('switch', { name: 'Show replaced memories' }));
    await screen.findByText('Replaced');
    expect(screen.getByText(footer)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'Boston' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('Best matches first.');
    expect(screen.queryByText(footer)).toBeNull();
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: '' } });
    expect(await screen.findByText(footer)).toBeInTheDocument();
    recallMock.mockResolvedValue({ statements: [], degraded: [] });
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'nothing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('No memories match that.');
    expect(screen.getByText('Try a different word or phrase.')).toBeInTheDocument();
    expect(screen.queryByText(/Fix and Forget live/)).toBeNull();
  });

  it.each([false, true])('formats noted dates by local calendar day (compact=%s)', async (compact) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 9, 0, 15));
    try {
      const dates = [new Date(2026, 9, 9, 0, 1), new Date(2026, 9, 8, 23, 59), new Date(2026, 8, 29, 12)];
      recallMock.mockResolvedValue({ statements: dates.map((date, i) => fact({ id: `date${i}`, when: date.toISOString() })), degraded: [] });
      const { container } = render(<CompactSurfaceContext.Provider value={compact}>
        <MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />
      </CompactSurfaceContext.Provider>);
      await waitFor(() => expect(visibleText(container.querySelector('time')!)).toBe('14 min ago'));
      const times = Array.from(container.querySelectorAll('time'));
      expect(times.map((time) => visibleText(time))).toEqual(['14 min ago', 'Yesterday 11:59 PM', dates[2]!.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })]);
      expect(times.map((time) => time.dateTime)).toEqual(dates.map((date) => date.toISOString()));
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists memories from earlier chats without a profile or conversation filter', async () => {
    const earlierNote = fact({ id: 'from-earlier-chat', about: 'project:canopy',
      aboutText: 'Canopy project', relation: 'launch_date', value: 'October 15' });
    recallMock.mockImplementation(async (_agentId, options) => ({
      statements: options?.profile || options?.conversationId ? [] : [earlierNote],
      degraded: [],
    }));
    const { rerender } = render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    expect(await screen.findByText('October 15')).toBeInTheDocument();
    expect(recallMock).toHaveBeenCalledWith('a1', { history: false });
    expect(screen.getByText('Canopy project — launch date:')).toBeInTheDocument();
    // Starting a new chat re-renders the same agent's memory surface.
    rerender(<MemorySurface agentId="a1" agentName="Quill" memory={{ ...read(true) }} />);
    expect(screen.getByText('October 15')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'What Quill remembers' })).toBeInTheDocument();
  });

  it('draws nothing when facts are unavailable — the rules editor moved to Instructions (TASK-888)', () => {
    const { container } = render(
      <MemorySurface agentId="a1" agentName="Quill" memory={read(false)} />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText('Memories')).toBeNull();
    expect(screen.queryByText('Search memories')).toBeNull();
    expect(recallMock).not.toHaveBeenCalled();
  });

  it('renders one memory manager and no rules editor when available (TASK-890)', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    expect(screen.queryByText('Rules you gave me')).toBeNull();
    expect(screen.queryByRole('textbox', { name: /Instructions/u })).toBeNull();
    expect(screen.getByRole('region', { name: 'Memories' })).toBeInTheDocument();
    expect(screen.getAllByText('Search memories')).not.toHaveLength(0);
    await waitFor(() =>
      expect(recallMock).toHaveBeenCalledWith('a1', { history: false }),
    );
  });

  it('shows the profile rows the product picked, one row per slot', async () => {
    recallMock.mockResolvedValue({
      statements: [
        fact({ id: 'm1', slot: 'lives_in', value: 'Boston', whenText: '2026-09-01 (Tue)' }),
        fact({ id: 'm2', slot: 'timezone', relation: 'timezone', value: 'UTC-5' }),
      ],
      degraded: [],
    });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    expect(await screen.findByText('Boston')).toBeInTheDocument();
    expect(screen.getByText('UTC-5')).toBeInTheDocument();
    expect(screen.getByText('You — lives in:')).toBeInTheDocument();
    expect(screen.getAllByText(new Date('2026-09-01T00:00:00.000Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })).length).toBeGreaterThan(0);
  });

  it('says the profile is empty only when the read worked', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    expect(
      await screen.findByText(/No memories yet/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/could not read/)).toBeNull();
  });

  it('shows a failed read with retry, never an empty state', async () => {
    recallMock.mockRejectedValueOnce(new Error('down'));
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not read these memories.');
    expect(screen.queryByText(/No memories yet/)).toBeNull();

    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Boston')).toBeInTheDocument();
  });

  it('shows a neutral degraded notice without raw flags or a retry offer', async () => {
    recallMock.mockResolvedValue({
      statements: [fact({ id: 'm1' })],
      degraded: ['semantic', 'ranking'],
    });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    expect(
      await screen.findByText('Some search features are unavailable. Results may be incomplete.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/semantic|ranking/)).toBeNull();
  });

  it('renders hostile statement text literally — no links, images, or markup', async () => {
    recallMock.mockResolvedValue({
      statements: [
        fact({
          id: 'm1',
          value: '[click here](javascript:alert(1)) <img src=x onerror=alert(1)>',
        }),
      ],
      degraded: [],
    });
    const { container } = render(
      <MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />,
    );
    expect(
      await screen.findByText(/click here.*javascript:alert/),
    ).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
  });

  it('fixes a row through the dialog with exact arguments, then refreshes', async () => {
    recallMock.mockResolvedValue({
      statements: [
        fact({ id: 'm1', about: 'user:alice', relation: 'lives_in', value: 'Boston' }),
      ],
      degraded: [],
    });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.click(await memoryAction('Fix: Boston'));
    const input = await screen.findByLabelText('What should I remember?');
    fireEvent.change(input, { target: { value: 'Cambridge' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(correctMock).toHaveBeenCalledWith('a1', {
        id: 'm1',
        about: 'user:alice',
        relation: 'lives_in',
        value: 'Cambridge',
        reason: 'changed',
      }),
    );
    expect(rememberMock).not.toHaveBeenCalled();
    await waitFor(() => expect(recallMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Fix this memory')).toBeNull();
  });

  it('asks what happened, defaulting to "It changed"', async () => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.click(await memoryAction('Fix: Boston'));
    const group = await screen.findByRole('radiogroup');
    expect(group).toBeInTheDocument();
    expect(screen.getByText('What happened?')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'It changed' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'It was never right' })).not.toBeChecked();
    expect(
      screen.getByText(
        "I'll treat the old version as a mistake, not as something that used to be true.",
      ),
    ).toBeInTheDocument();
  });

  it.each([
    ['It changed', 'changed'],
    ['It was never right', 'never-right'],
  ] as const)('choosing "%s" sends reason %s', async (label, reason) => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.click(await memoryAction('Fix: Boston'));
    fireEvent.change(await screen.findByLabelText('What should I remember?'), {
      target: { value: 'Denver' },
    });
    // Pick the other option first, so each case proves its click lands.
    fireEvent.click(
      screen.getByRole('radio', {
        name: reason === 'changed' ? 'It was never right' : 'It changed',
      }),
    );
    fireEvent.click(screen.getByRole('radio', { name: label }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(correctMock).toHaveBeenCalledWith('a1', {
        id: 'm1',
        about: 'user:alice',
        relation: 'lives_in',
        value: 'Denver',
        reason,
      }),
    );
  });

  it('resets the answer to "It changed" when Fix opens on another memory', async () => {
    recallMock.mockResolvedValue({
      statements: [
        fact({ id: 'm1', value: 'Boston' }),
        fact({ id: 'm2', relation: 'works_at', value: 'Acme' }),
      ],
      degraded: [],
    });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.click(await memoryAction('Fix: Boston'));
    fireEvent.click(await screen.findByRole('radio', { name: 'It was never right' }));
    expect(screen.getByRole('radio', { name: 'It was never right' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Fix this memory')).toBeNull());

    fireEvent.click(await memoryAction('Fix: Acme'));
    expect(await screen.findByRole('radio', { name: 'It changed' })).toBeChecked();
  });

  it('keeps the dialog and the draft when the save fails', async () => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
    correctMock.mockRejectedValueOnce(new Error('down'));
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.click(await memoryAction('Fix: Boston'));
    const input = await screen.findByLabelText('What should I remember?');
    fireEvent.change(input, { target: { value: 'Cambridge' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('We could not save this fix. Your changes are still here.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Fix this memory')).toBeInTheDocument();
    expect((input as HTMLInputElement).value).toBe('Cambridge');
    expect(recallMock).toHaveBeenCalledTimes(1);
  });

  it('Fix: Save is disabled while the value is blank, and a failed save says why inside the open dialog', async () => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
    correctMock.mockRejectedValueOnce(new Error('down'));
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.click(await memoryAction('Fix: Boston'));
    const input = await screen.findByLabelText('What should I remember?');
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.change(input, { target: { value: '  ' } });
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: 'Cambridge' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    const message = await screen.findByText(MEMORY_FIX_SAVE_FAILED);
    expect(screen.getByRole('dialog')).toContainElement(message);
  });

  it('forgets only after confirmation, then refreshes', async () => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.click(await memoryAction('Forget: Boston'));
    expect(await screen.findByText('Forget this memory?')).toBeInTheDocument();
    expect(forgetMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Forget this memory?')).toBeNull());
    expect(forgetMock).not.toHaveBeenCalled();

    fireEvent.click(await memoryAction('Forget: Boston'));
    fireEvent.click(await screen.findByRole('button', { name: 'Forget' }));
    await waitFor(() => expect(forgetMock).toHaveBeenCalledWith('a1', ['m1']));
    await waitFor(() => expect(recallMock).toHaveBeenCalledTimes(2));
  });

  it('keeps the row and reports the failure when forget fails', async () => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
    forgetMock.mockRejectedValueOnce(new Error('down'));
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.click(await memoryAction('Forget: Boston'));
    fireEvent.click(await screen.findByRole('button', { name: 'Forget' }));
    expect(
      await screen.findByText('We could not forget this memory. Try again.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Boston')).toBeInTheDocument();
  });

  it('shows closed rows in history with their closure, and no fix or forget on them', async () => {
    recallMock.mockImplementation(async (_id, input) => {
      if (input?.history === true) {
        return {
          statements: [
            fact({ id: 'm1', value: 'Cambridge' }),
            fact({
              id: 'm0',
              value: 'Boston',
              until: '2026-09-10T00:00:00.000Z',
              closure: 'replaced',
              closedBy: 'm1',
            }),
            fact({
              id: 'm-1',
              value: 'Worcester',
              until: '2026-08-01T00:00:00.000Z',
              closure: 'forgotten',
            }),
          ],
          degraded: [],
        };
      }
      return { statements: [fact({ id: 'm1', value: 'Cambridge' })], degraded: [] };
    });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    expect(await screen.findByText('Cambridge')).toBeInTheDocument();
    expect(screen.queryByText('Boston')).toBeNull();

    fireEvent.click(screen.getAllByRole('switch', { name: 'Show replaced memories' })[0]!);
    await waitFor(() =>
      expect(recallMock).toHaveBeenCalledWith('a1', { history: true }),
    );
    expect(await screen.findByText(/Boston/)).toBeInTheDocument();
    expect(screen.getByText('Replaced')).toBeInTheDocument();
    expect(screen.getByText(/Replaced by: Cambridge/)).toBeInTheDocument();
    expect(screen.getByText('Forgotten')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Memory actions: Worcester' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Memory actions: Worcester' })).toBeNull();
  });

  it('strikes through a retracted value and badges it Retracted; a replaced row stays Replaced', async () => {
    recallMock.mockImplementation(async (_id, input) => {
      if (input?.history === true) {
        return {
          statements: [
            fact({ id: 'm2', value: 'Denver' }),
            fact({
              id: 'm0',
              value: 'Boston',
              until: '2026-09-20T00:00:00.000Z',
              closure: 'replaced',
              closedBy: 'm2',
            }),
            fact({
              id: 'm1',
              value: 'Seattle',
              until: '2026-09-27T00:00:00.000Z',
              closure: 'retracted',
            }),
          ],
          degraded: [],
        };
      }
      return { statements: [fact({ id: 'm2', value: 'Denver' })], degraded: [] };
    });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    expect(await screen.findByText('Denver')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('switch', { name: 'Show replaced memories' })[0]!);

    const seattle = await screen.findByText('Seattle');
    expect(seattle.tagName).toBe('S');
    const seattleRow = seattle.closest('tr, li')!;
    expect(seattleRow.textContent).toContain('Retracted');
    expect(seattleRow.textContent).toContain('2026-09-27');
    expect(seattleRow.textContent).not.toContain('Replaced');
    expect(screen.queryByRole('button', { name: 'Memory actions: Seattle' })).toBeNull();

    const boston = screen.getByText('Boston');
    expect(boston.closest('s')).toBeNull();
    expect(boston.closest('tr, li')!.textContent).toContain('Replaced by: Denver');
    expect(screen.getByText('Denver').closest('s')).toBeNull();
  });

  it('shows an overridden row as closed history with a badge, even though it has no until', async () => {
    recallMock.mockImplementation(async (_id, input) => {
      if (input?.history === true) {
        return {
          statements: [
            fact({ id: 'm1', value: 'Cambridge' }),
            fact({ id: 'm0', value: 'Outranked', closure: 'overridden' }),
          ],
          degraded: [],
        };
      }
      return { statements: [fact({ id: 'm1', value: 'Cambridge' })], degraded: [] };
    });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    expect(await screen.findByText('Cambridge')).toBeInTheDocument();
    expect(screen.queryByText('Outranked')).toBeNull();

    fireEvent.click(screen.getAllByRole('switch', { name: 'Show replaced memories' })[0]!);
    expect(await screen.findByText('Outranked')).toBeInTheDocument();
    expect(screen.getByText('Overridden')).toBeInTheDocument();
    expect(screen.getByText(/another memory is used instead/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Memory actions: Outranked' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Memory actions: Outranked' })).toBeNull();
  });

  it('never shows Forget on an overridden row in search results', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    await screen.findByText(/No memories yet/);
    recallMock.mockResolvedValue({
      statements: [fact({ id: 'm1', value: 'Outranked', closure: 'overridden' })],
      degraded: [],
    });
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText(/Outranked/)).toBeInTheDocument();
    expect(screen.getByText('Overridden')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Memory actions:/ })).toBeNull();
  });

  it('searches on submit and maps kinds to friendly type labels', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    expect(
      await screen.findByText(/No memories yet/),
    ).toBeInTheDocument();

    recallMock.mockResolvedValue({
      statements: [
        fact({ id: 'm1', kind: 'world', value: 'Tea', relation: 'likes' }),
        fact({ id: 'm2', kind: 'observation', value: 'Quiet', relation: 'prefers' }),
        fact({ id: 'm3', kind: 'opinion', value: 'Bold', relation: 'thinks' }),
        fact({ id: 'm4', value: 'Plain', relation: 'notes' }),
      ],
      degraded: [],
    });
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'tea' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(recallMock).toHaveBeenCalledWith('a1', { query: 'tea', history: false }),
    );
    expect(await screen.findByText(/Tea/)).toBeInTheDocument();
    expect(screen.getAllByText('Fact')).not.toHaveLength(0);
    expect(screen.getAllByText('Fact')).toHaveLength(2);
    expect(screen.getByText('Preference')).toBeInTheDocument();
    expect(screen.queryByText('Observation')).toBeNull();
    expect(screen.queryByText('Opinion')).toBeNull();
    // No kind, no savedBy: the honest gap is "Older memory", not "Unclassified"
    // (which read as a claim about the row rather than about our own metadata).
    expect(screen.getByText('Older memory')).toBeInTheDocument();
    expect(screen.getByText('Noted')).toBeInTheDocument();
  });

  it('labels a kindless row by who saved it, not by a raw provenance token', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    await screen.findByText(/No memories yet/);
    recallMock.mockResolvedValue({
      statements: [
        fact({ id: 'm1', value: 'Human-saved', savedBy: 'person' }),
        fact({ id: 'm2', value: 'Agent-saved', savedBy: 'agent' }),
      ],
      degraded: [],
    });
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Saved by a person')).toBeInTheDocument();
    expect(screen.getByText('Agent note')).toBeInTheDocument();
  });

  it('says no matches only after a real search came back empty', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'zzz' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('No memories match that.')).toBeInTheDocument();
    expect(screen.getByText('Try a different word or phrase.')).toBeInTheDocument();
  });

  it('never paints an older search over a newer one', async () => {
    const pending: {
      resolve: (v: { statements: FactMemoryStatement[]; degraded: string[] }) => void;
    }[] = [];
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    await screen.findByText(/No memories yet/);

    recallMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push({ resolve });
        }),
    );
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'old' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(recallMock).toHaveBeenCalledWith('a1', { query: 'old', history: false }));

    recallMock.mockResolvedValue({
      statements: [fact({ id: 'new1', value: 'Newest' })],
      degraded: [],
    });
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText(/Newest/)).toBeInTheDocument();

    pending[0]?.resolve({ statements: [fact({ id: 'old1', value: 'Stale' })], degraded: [] });
    await waitFor(() => expect(screen.queryByText(/Stale/)).toBeNull());
    expect(screen.getByText(/Newest/)).toBeInTheDocument();
  });

  it('never paints the previous agent\'s rows under a new agent', async () => {
    recallMock.mockResolvedValue({
      statements: [fact({ id: 'm1', value: 'AliceSecret' })],
      degraded: [],
    });
    const { rerender } = render(
      <MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />,
    );
    expect(await screen.findByText('AliceSecret')).toBeInTheDocument();

    recallMock.mockResolvedValue({ statements: [], degraded: [] });
    rerender(<MemorySurface agentId="a2" agentName="Quill" memory={read(true)} />);
    await waitFor(() => expect(screen.queryByText(/AliceSecret/)).toBeNull());
    await waitFor(() =>
      expect(recallMock).toHaveBeenCalledWith('a2', { history: false }),
    );
    expect(await screen.findByText(/No memories yet/)).toBeInTheDocument();
  });

  it('renders the owner\'s speaker as "You" and never the raw user id', async () => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Boston')).toBeInTheDocument();
    expect(screen.getByText('Boston').closest('[tabindex="-1"]')?.textContent).toBe('You — lives in: Boston');
    expect(screen.queryByText(/user:alice|alice lives/)).toBeNull();
  });

  it('keeps a foreign subject literal — not relabelled as you', async () => {
    recallMock.mockResolvedValue({
      statements: [fact({ id: 'm1', about: 'priya', aboutText: 'priya', relation: 'likes', value: 'tea' })],
      degraded: [],
    });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('tea')).toBeInTheDocument();
    expect(screen.getByText('tea').closest('[tabindex="-1"]')?.textContent).toBe('Priya — likes: tea');
    expect(screen.queryByText(/You — likes/)).toBeNull();
  });

  it('renders the engine\'s own order — best match first, never re-sorted by date', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    await screen.findByText(/No memories yet/);
    recallMock.mockResolvedValue({
      statements: [
        // Deliberately NOT date order: the engine's rank puts the oldest row
        // first and the newest last. If the UI re-sorted by date this would
        // come back Jan, Feb, Mar — the bug T3 removes.
        fact({ id: 'a', value: 'Jan', when: '2026-01-01T00:00:00Z' }),
        fact({ id: 'c', value: 'Mar', when: '2026-03-01T00:00:00Z' }),
        fact({ id: 'b', value: 'Feb', when: '2026-02-01T00:00:00Z' }),
      ],
      degraded: [],
    });
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Jan')).toBeInTheDocument();
    const cells = screen.getAllByRole('cell').map((c) => c.textContent ?? '');
    const flat = cells.join('');
    expect(flat.indexOf('Jan')).toBeLessThan(flat.indexOf('Mar'));
    expect(flat.indexOf('Mar')).toBeLessThan(flat.indexOf('Feb'));
    expect(screen.getByText('Best matches first.')).toBeInTheDocument();
  });

  it('submitting the same query twice makes a second request', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    await screen.findByText(/No memories yet/);
    const input = screen.getByLabelText('Search memories');
    fireEvent.change(input, { target: { value: 'tea' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(recallMock).toHaveBeenCalledWith('a1', { query: 'tea', history: false }),
    );
    const searches = () =>
      recallMock.mock.calls.filter(([, i]) => i.query === 'tea').length;
    expect(searches()).toBe(1);

    recallMock.mockResolvedValue({
      statements: [fact({ id: 'm2', value: 'Green tea' })],
      degraded: [],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(searches()).toBe(2));
    expect(await screen.findByText(/Green tea/)).toBeInTheDocument();
  });

  it('cannot be dismissed or double-fired while a save is pending', async () => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
    let release: (() => void) | undefined;
    correctMock.mockImplementation(
      () => new Promise<{ id: string }>((resolve) => { release = () => resolve({ id: 'x' }); }),
    );
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.click(await memoryAction('Fix: Boston'));
    const input = await screen.findByLabelText('What should I remember?');
    fireEvent.change(input, { target: { value: 'Cambridge' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(correctMock).toHaveBeenCalledTimes(1));

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.getByText('Fix this memory')).toBeInTheDocument();
    for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(correctMock).toHaveBeenCalledTimes(1);

    release?.();
    await waitFor(() => expect(screen.queryByText('Fix this memory')).toBeNull());
    await waitFor(() => expect(recallMock.mock.calls.length).toBeGreaterThan(1));
  });

  it('cannot dismiss a pending forget on Escape', async () => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
    let release: (() => void) | undefined;
    forgetMock.mockImplementation(
      () => new Promise<{ forgotten: true }>((resolve) => { release = () => resolve({ forgotten: true }); }),
    );
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.click(await memoryAction('Forget: Boston'));
    fireEvent.click(await screen.findByRole('button', { name: 'Forget' }));
    await waitFor(() => expect(forgetMock).toHaveBeenCalledTimes(1));

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.getByText('Forget this memory?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Forget' }));
    expect(forgetMock).toHaveBeenCalledTimes(1);

    release?.();
    await waitFor(() => expect(screen.queryByText('Forget this memory?')).toBeNull());
  });

  it('discloses a shared agent\'s team visibility before any write', async () => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
    render(
      <MemorySurface
        agentId="a1"
        agentName="Quill"
        memory={read(true, 'team')}
      />,
    );
    expect(
      screen.getByText(
        /Memories saved with this shared agent can come up for anyone who talks to it\. Team members can fix or forget them\./,
      ),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('columnheader', { name: 'What Quill remembers' }),
    ).toBeInTheDocument();

    fireEvent.click(await memoryAction('Fix: Boston'));
    expect(
      await screen.findByText(
        'Saving replaces it for the team. The earlier version stays in History.',
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.click(await memoryAction('Forget: Boston'));
    expect(
      // The dialog now names the memory first ("“Boston” — …"), so the disclosure is a substring of its description.
      await screen.findByText(
        /This memory will be removed from active results for the team\. It stays in History for 30 days, then it's erased for good\. Past conversations do not change\./,
      ),
    ).toBeInTheDocument();
  });

  it('discloses a personal agent\'s private scope and keeps personal wording', async () => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
    render(
      <MemorySurface
        agentId="a1"
        agentName="Quill"
        memory={read(true, 'personal')}
      />,
    );
    expect(
      screen.getByText('Memories saved with this personal agent are private to you.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/anyone who talks to it|visible to the team/),
    ).toBeNull();

    fireEvent.click(await memoryAction('Forget: Boston'));
    expect(
      await screen.findByText(
        /This memory will be removed from active results\. It stays in History for 30 days, then it's erased for good\. Past conversations do not change\./,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/for the team/)).toBeNull();
  });

  it('labels no scope when the deployment does not report one', async () => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    expect(await screen.findByText('Boston')).toBeInTheDocument();
    expect(
      screen.queryByText(/private to you|anyone who talks to it/),
    ).toBeNull();
    fireEvent.click(await memoryAction('Forget: Boston'));
    expect(
      await screen.findByText(
        /This memory will be removed from active results\. It stays in History for 30 days, then it's erased for good\. Past conversations do not change\./,
      ),
    ).toBeInTheDocument();
  });
});

describe('MemorySurface — extraction paused', () => {
  const paused = (factsAvailable: boolean): AgentMemoryRead => ({
    ...read(factsAvailable),
    factsExtraction: 'paused',
  });

  it('says memory is paused, points at the admin fix, and drops the empty-state promise', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={paused(true)} />);
    expect(screen.getByText('Memory is paused')).toBeInTheDocument();
    expect(screen.getByText(/Admin → AI model keys/)).toBeInTheDocument();
    expect(screen.getByText(/doesn't have an OpenRouter key yet/)).toBeInTheDocument();
    // One notice for the whole surface, not one per card.
    expect(screen.getAllByText('Memory is paused')).toHaveLength(1);

    expect(await screen.findByText('No memories yet.')).toBeInTheDocument();
    expect(screen.queryByText(/will appear here/)).toBeNull();
  });

  it('shows no notice and keeps the full empty-state sentence when not paused', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    expect(await screen.findByText('No memories yet.')).toBeInTheDocument();
    expect(
      screen.getByText('Notes we remember from your conversations will appear here.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Memory is paused')).toBeNull();
    expect(screen.queryByText(/AI model keys/)).toBeNull();
  });

  it('renders no notice without facts memory (only the facts surface reads the flag)', () => {
    const { container } = render(
      <MemorySurface agentId="a1" agentName="Quill" memory={paused(false)} />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText('Memory is paused')).toBeNull();
  });
});

/** Activate a button the way a keyboard does: it has focus first, then it fires. */
function press(el: HTMLElement): void {
  el.focus();
  expect(document.activeElement).toBe(el);
  fireEvent.click(el);
}

describe('MemorySurface — where focus goes when a dialog closes (TASK-644)', () => {
  beforeEach(() => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1' })], degraded: [] });
  });

  it('Fix → Save lands on the receipt\'s "Updated." line, with Undo the next stop', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    press(await memoryAction('Fix: Boston'));
    fireEvent.change(await screen.findByLabelText('What should I remember?'), {
      target: { value: 'Cambridge' },
    });
    press(screen.getByRole('button', { name: 'Save' }));

    const outcome = await screen.findByText('Updated.');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    const undo = screen.getByRole('button', { name: /^Undo/ });
    expect(outcome.compareDocumentPosition(undo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('Forget lands on the receipt\'s "Forgotten" line, with Undo the next stop', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    press(await memoryAction('Forget: Boston'));
    press(await screen.findByRole('button', { name: 'Forget' }));

    const outcome = await screen.findByText('Forgotten');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    const undo = screen.getByRole('button', { name: /^Undo/ });
    expect(outcome.compareDocumentPosition(undo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('Cancel returns focus to the button that opened the dialog', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    const fix = await screen.findByRole('button', { name: 'Memory actions: Boston' });
    press(await memoryAction('Fix: Boston'));
    press(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(fix));

    const forgetBtn = screen.getByRole('button', { name: 'Memory actions: Boston' });
    press(await memoryAction('Forget: Boston'));
    press(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(forgetBtn));
  });
});

describe('MemorySurface — where focus goes after Undo or when the receipt runs out (TASK-651)', () => {
  let current: FactMemoryStatement[] = [];

  beforeEach(() => {
    current = [fact({ id: 'm1' })];
    recallMock.mockImplementation(() => Promise.resolve({ statements: current, degraded: [] }));
    forgetMock.mockImplementation(() => {
      current = [];
      return Promise.resolve({ forgotten: true });
    });
    correctMock.mockImplementation(() => {
      current = [fact({ id: 'm2', value: 'Cambridge' })];
      return Promise.resolve({ id: 'm2' });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The row's own line — what focus should land on — inside the row that has `fixLabel`. */
  function rowLine(fixLabel: string): Element {
    const value = fixLabel.slice('Fix: '.length);
    const line = screen.getByText(value).closest('[tabindex="-1"]');
    expect(line).not.toBeNull();
    return line!;
  }

  async function forgetBoston(): Promise<void> {
    press(await memoryAction('Forget: Boston'));
    press(await screen.findByRole('button', { name: 'Forget' }));
    const outcome = await screen.findByText('Forgotten');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(outcome));
  }

  it('Forget → Undo waits on the Memories heading while the list re-reads, then lands on the row', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    await forgetBoston();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Memory actions: Boston' })).toBeNull());

    /*
      The re-read is held open by a promise built HERE, not inside the mock
      (TASK-845). Focus lands on the heading in the commit's layout effect,
      but the list asks for its re-read from a passive effect, which React may
      run a macrotask later — after the `waitFor` below has already returned.
      A resolver assigned inside the mock was then still the no-op default
      when `finish()` ran, so the list never finished loading (seen twice in
      CI on 2026-10-04). So: wait for the re-read to actually go out, and
      check the list really is mid-read, before letting it finish.
    */
    let finish: () => void = () => {
      throw new Error('the deferred re-read was never built');
    };
    const reRead = new Promise<FactMemoryPage>((resolve) => {
      finish = () => resolve({ statements: [fact({ id: 'm1' })], degraded: [] });
    });
    recallMock.mockImplementationOnce(() => reRead);
    unforgetMock.mockImplementation(() => {
      current = [fact({ id: 'm1' })];
      return Promise.resolve({ restored: ['m1'] });
    });
    const readsBeforeUndo = recallMock.mock.calls.length;
    press(screen.getByRole('button', { name: /^Undo/ }));

    const heading = screen.getByRole('heading', { name: 'Memories' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    await waitFor(() => expect(recallMock).toHaveBeenCalledTimes(readsBeforeUndo + 1));
    expect(screen.getByText('Loading memories').closest('[role="status"]')).not.toBeNull();
    expect(document.activeElement).toBe(heading);
    await act(async () => {
      finish();
    });
    await screen.findByRole('button', { name: 'Memory actions: Boston' });
    await waitFor(() => expect(document.activeElement).toBe(rowLine('Fix: Boston')));
    expect(document.activeElement?.textContent).toBe('You — lives in: Boston');
  });

  it('Forget → Undo on the phone list lands on the memory row\'s own title', async () => {
    render(<CompactSurfaceContext.Provider value={true}><MemorySurface agentId="a1" agentName="Quill" memory={read(true)} /></CompactSurfaceContext.Provider>);
    await forgetBoston();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Memory actions: Boston' })).toBeNull());
    unforgetMock.mockImplementation(() => {
      current = [fact({ id: 'm1' })];
      return Promise.resolve({ restored: ['m1'] });
    });
    press(screen.getByRole('button', { name: /^Undo/ }));
    await screen.findByRole('button', { name: 'Memory actions: Boston' });
    const title = screen.getByText('You — lives in: Boston');
    expect(screen.queryByRole('table')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(title));
  });

  /** Forget Boston, then press Undo with the re-read held open: focus waits on the heading. Returns the release. */
  async function undoWhileReReadIsHeld(): Promise<{ heading: HTMLElement; finish: () => void }> {
    await forgetBoston();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Memory actions: Boston' })).toBeNull());
    let finish: () => void = () => {
      throw new Error('the deferred re-read was never built');
    };
    const reRead = new Promise<FactMemoryPage>((resolve) => {
      finish = () => resolve({ statements: [fact({ id: 'm1' })], degraded: [] });
    });
    recallMock.mockImplementationOnce(() => reRead);
    unforgetMock.mockImplementation(() => {
      current = [fact({ id: 'm1' })];
      return Promise.resolve({ restored: ['m1'] });
    });
    const readsBeforeUndo = recallMock.mock.calls.length;
    press(screen.getByRole('button', { name: /^Undo/ }));
    const heading = screen.getByRole('heading', { name: 'Memories' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    await waitFor(() => expect(recallMock).toHaveBeenCalledTimes(readsBeforeUndo + 1));
    return { heading, finish: () => finish() };
  }

  it('Forget → Undo: a person who leaves the heading while the list re-reads keeps their place when the row arrives', async () => {
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    const { finish } = await undoWhileReReadIsHeld();
    const search = screen.getByLabelText('Search memories');
    search.focus();
    await act(async () => {
      finish();
    });
    await screen.findByRole('button', { name: 'Memory actions: Boston' });
    expect(document.activeElement).toBe(search);
  });

  it('Forget → Undo: a row drawn after the five-second wait leaves focus on the heading', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    const { heading, finish } = await undoWhileReReadIsHeld();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    await act(async () => {
      finish();
    });
    await screen.findByRole('button', { name: 'Memory actions: Boston' });
    expect(document.activeElement).toBe(heading);
  });

  it('Fix → Undo lands on the row the Undo put back', async () => {
    const uncorrectMock = vi.mocked(workspaceApi.uncorrectMemory);
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    press(await memoryAction('Fix: Boston'));
    fireEvent.change(await screen.findByLabelText('What should I remember?'), {
      target: { value: 'Cambridge' },
    });
    press(screen.getByRole('button', { name: 'Save' }));
    const outcome = await screen.findByText('Updated.');
    await waitFor(() => expect(document.activeElement).toBe(outcome));

    uncorrectMock.mockImplementation(() => {
      current = [fact({ id: 'm1' })];
      return Promise.resolve({ undone: true });
    });
    press(screen.getByRole('button', { name: /^Undo/ }));
    await screen.findByRole('button', { name: 'Memory actions: Boston' });
    await waitFor(() => expect(document.activeElement).toBe(rowLine('Fix: Boston')));
  });

  it('a Forgotten receipt from Search that runs out with focus hands focus to the Memories heading', async () => {
    const SEARCH_FORGET = memoryForgetLabel('Boston');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    fireEvent.change(await screen.findByLabelText('Search memories'), {
      target: { value: 'Boston' },
    });
    press(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Memory actions: Boston' }).length).toBe(1),
    );
    press(await memoryAction(SEARCH_FORGET));
    press(await screen.findByRole('button', { name: 'Forget' }));
    const outcome = await screen.findByText('Forgotten');
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    await waitFor(() => expect(screen.queryByText('Forgotten')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Memories' })));
  });

  it('a Forgotten receipt that runs out while it has focus hands focus to the Memories heading', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    await forgetBoston();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    await waitFor(() => expect(screen.queryByText('Forgotten')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Memories' })));
  });

  it('an Updated receipt that runs out while it has focus hands focus to the fixed row', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    press(await memoryAction('Fix: Boston'));
    fireEvent.change(await screen.findByLabelText('What should I remember?'), {
      target: { value: 'Cambridge' },
    });
    press(screen.getByRole('button', { name: 'Save' }));
    const outcome = await screen.findByText('Updated.');
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    await screen.findByRole('button', { name: 'Memory actions: Cambridge' });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    await waitFor(() => expect(screen.queryByText('Updated.')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(rowLine('Fix: Cambridge')));
  });
});


function SharedMemoryManager() {
  const ledger = useFixLedger('a1');
  return <MemoryFixesContext.Provider value={ledger}>
    <output aria-label="Shared corrections">{Array.from(ledger.fixes).map(([id, fix]) => `${id}: ${fix.value}`).join(', ')}</output>
    <output aria-label="Shared forgotten memories">{Array.from(ledger.forgotten ?? []).join(', ')}</output>
    <MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />
  </MemoryFixesContext.Provider>;
}

describe('MemorySurface — settings manager (TASK-890)', () => {
  it('uses one toolbar and a desktop table with Kind, agent memory, and local Noted date', async () => {
    const when = '2026-09-01T00:30:00.000Z';
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1', kind: 'world', when, whenText: 'UTC engine date' })], degraded: [] });
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    const table = await screen.findByRole('table', { name: 'Facts' });
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'Kind', 'What Quill remembers', 'Noted', 'Actions',
    ]);
    expect(screen.getAllByRole('searchbox', { name: 'Search memories' })).toHaveLength(1);
    expect(screen.getAllByRole('switch', { name: 'Show replaced memories' })).toHaveLength(1);
    const date = table.querySelector('time')!;
    expect(date.dateTime).toBe(when);
    expect(visibleText(date)).toBe(new Date(when).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
    expect(screen.queryByText('UTC engine date')).toBeNull();
    expect(screen.getByRole('button', { name: 'Memory actions: Boston' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Fix: Boston' })).toBeNull();
  });

  it('renders mobile memories as a list of rows with the same correction menu', async () => {
    recallMock.mockResolvedValue({ statements: [fact({ id: 'm1', kind: 'opinion' })], degraded: [] });
    render(<CompactSurfaceContext.Provider value={true}><MemorySurface agentId="a1" agentName="Quill" memory={read(true)} /></CompactSurfaceContext.Provider>);
    expect(await screen.findByText('You — lives in: Boston')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('list', { name: 'Memories' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Memory actions: Boston' }), { key: 'ArrowDown' });
    fireEvent.click(within(await screen.findByRole('group', { name: 'Boston' })).getByRole('menuitem', { name: 'Fix' }));
    expect(await screen.findByRole('dialog', { name: 'Fix this memory' })).toBeInTheDocument();
  });

  it('shares history with search and restores the full list when search is cleared', async () => {
    recallMock.mockImplementation(async (_agentId, options) => ({ statements: [fact({ id: 'm1', value: options.query ? 'Tea' : 'Boston' })], degraded: [] }));
    render(<MemorySurface agentId="a1" agentName="Quill" memory={read(true)} />);
    await screen.findByText('Boston');
    fireEvent.click(screen.getByRole('switch', { name: 'Show replaced memories' }));
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'tea' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(recallMock).toHaveBeenCalledWith('a1', { query: 'tea', history: true }));
    expect(await screen.findByText(/Tea/)).toBeInTheDocument();
    expect(screen.queryByText('Boston')).toBeNull();
    fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: '' } });
    await waitFor(() => expect(recallMock).toHaveBeenLastCalledWith('a1', { history: true }));
    expect(await screen.findByText('Boston')).toBeInTheDocument();
  });

  it('publishes a settings Fix and its Undo through the shared ledger', async () => {
    let current = fact({ id: 'm1' });
    recallMock.mockImplementation(async () => ({ statements: [current], degraded: [] }));
    correctMock.mockImplementation(async () => {
      current = fact({ id: 'm2', value: 'Cambridge' });
      return { id: 'm2' };
    });
    vi.mocked(workspaceApi.uncorrectMemory).mockImplementation(async () => {
      current = fact({ id: 'm1' });
      return { undone: true };
    });
    render(<SharedMemoryManager />);
    fireEvent.click(await memoryAction('Fix: Boston'));
    fireEvent.change(await screen.findByLabelText('What should I remember?'), { target: { value: 'Cambridge' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByLabelText('Shared corrections')).toHaveTextContent('m1: Cambridge'));
    expect(await screen.findByText('Cambridge')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Undo fix/ }));
    await waitFor(() => expect(screen.getByLabelText('Shared corrections')).toBeEmptyDOMElement());
    expect(await screen.findByText('Boston')).toBeInTheDocument();
  });

  it('publishes a settings Forget and its Undo through the shared ledger', async () => {
    let statements = [fact({ id: 'm1' })];
    recallMock.mockImplementation(async () => ({ statements, degraded: [] }));
    forgetMock.mockImplementation(async () => {
      statements = [];
      return { forgotten: true };
    });
    unforgetMock.mockImplementation(async () => {
      statements = [fact({ id: 'm1' })];
      return { restored: ['m1'] };
    });
    render(<SharedMemoryManager />);
    fireEvent.click(await memoryAction('Forget: Boston'));
    fireEvent.click(await screen.findByRole('button', { name: 'Forget' }));
    await waitFor(() => expect(screen.getByLabelText('Shared forgotten memories')).toHaveTextContent('m1'));
    expect(screen.queryByRole('button', { name: 'Memory actions: Boston' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Undo forgetting/ }));
    await waitFor(() => expect(screen.getByLabelText('Shared forgotten memories')).toBeEmptyDOMElement());
    expect(await screen.findByText('Boston')).toBeInTheDocument();
  });

});
