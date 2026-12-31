/**
 * A task's Updates thread (TASK-910): its check-ins, newest first, with a run
 * of quiet "all on track" ones folded behind one line.
 *
 * TASK-931 adds the person's replies to the same thread.
 *
 * The copy is asserted verbatim because it is decided (TASK-910 decisions rows
 * 13 and 14). Its apostrophe is U+2019, not the ASCII one.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { WorkspaceRoute } from '@/lib/workspace-route';
import { formatFullTimestamp, formatTimestamp } from '@project-ax/ui';
import type { TaskReply, TaskUpdate } from '@/lib/workspace-types';
import { TaskUpdates } from '../TaskUpdates';
import { visibleText } from '@/test-utils/time';

const NOW = new Date('2026-10-22T15:00:00.000Z');

// Pinned, so "today" and "this past week" are the same days wherever the suite runs
// (`process.env.TZ` is read live; see workspace-timestamp-parity.test.tsx).
let savedTz: string | undefined;
beforeAll(() => {
  savedTz = process.env.TZ;
  process.env.TZ = 'America/New_York';
});
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

function update(over: Partial<TaskUpdate> = {}): TaskUpdate {
  return {
    firedAt: '2026-10-22T14:00:00.000Z',
    status: 'ok',
    error: null,
    report: { status: 'on-track', update: 'Nothing new.', reading: null },
    conversationId: null,
    ...over,
  };
}

/** Distinct times, newest first, so every entry has its own stamp. */
function onTrack(n: number): TaskUpdate {
  const at = new Date(NOW.getTime() - n * 3_600_000).toISOString();
  return update({ firedAt: at, report: { status: 'on-track', update: `Update ${n}`, reading: null } });
}

/** A row's time as its text reads: the relative form shown, then the whole date, hidden. */
function stampText(iso: string): string {
  return `${formatTimestamp(iso, { now: NOW })} (${formatFullTimestamp(iso)})`;
}

function renderThread(updates: TaskUpdate[], replies: TaskReply[] = []) {
  const onNavigate = vi.fn<(route: WorkspaceRoute) => void>();
  const view = render(
    <TaskUpdates
      updates={updates}
      replies={replies}
      now={NOW}
      agentId="a1"
      routineId="t1"
      onNavigate={onNavigate}
    />,
  );
  return { ...view, onNavigate };
}

describe('TaskUpdates (TASK-910)', () => {
  it('lists check-ins newest first, each with its mark, time and update', () => {
    renderThread([
      update({
        firedAt: '2026-10-22T14:00:00.000Z',
        report: { status: 'needs-you', update: 'Three invoices are overdue.', reading: null },
      }),
      update({
        firedAt: '2026-10-21T14:00:00.000Z',
        report: { status: 'off-track', update: 'The queue is backing up.', reading: null },
      }),
    ]);
    const section = screen.getByRole('region', { name: 'Updates' });
    expect(within(section).getByRole('heading', { level: 2, name: 'Updates' })).toBeInTheDocument();
    const items = within(section).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    // One line each: what it said, then its time (the mark's word is its accessible name, below).
    expect(items[0]!.textContent).toBe(
      `Three invoices are overdue.${stampText('2026-10-22T14:00:00.000Z')}`,
    );
    expect(items[1]!.textContent).toBe(
      `The queue is backing up.${stampText('2026-10-21T14:00:00.000Z')}`,
    );
    // The mark is a shape, so each entry says its state in words too: the mark is an image named by the word.
    expect(within(items[0]!).getByRole('img', { name: 'Needs you' })).toBeInTheDocument();
    expect(within(items[1]!).getByRole('img', { name: 'Off track' })).toBeInTheDocument();
  });

  it('a check-in that left no update says so', () => {
    renderThread([
      update({ report: null }),
      update({
        firedAt: '2026-10-22T13:00:00.000Z',
        report: { status: 'needs-you', update: null, reading: null },
      }),
    ]);
    const items = screen.getAllByRole('listitem');
    expect(within(items[0]!).getByText('Checked in but didn’t leave an update')).toBeInTheDocument();
    expect(within(items[0]!).getByRole('img', { name: 'No recent update' })).toBeInTheDocument();
    expect(within(items[1]!).getByText('It left an update we can’t show.')).toBeInTheDocument();
    expect(within(items[1]!).getByRole('img', { name: 'Needs you' })).toBeInTheDocument();
  });

  it('a failed check-in says it didn’t finish, with the reason it recorded', () => {
    renderThread([
      update({ status: 'error', error: 'The mailbox said no.', report: null }),
      update({ firedAt: '2026-10-22T13:00:00.000Z', status: 'error', error: null, report: null }),
      update({
        firedAt: '2026-10-22T12:00:00.000Z',
        status: 'error',
        error: 'It ran out of time.',
        report: { status: 'off-track', update: 'Got partway through the inbox.', reading: null },
      }),
    ]);
    const items = screen.getAllByRole('listitem');
    expect(within(items[0]!).getByText('This check-in didn’t finish.')).toBeInTheDocument();
    expect(within(items[0]!).getByText('The mailbox said no.')).toHaveClass('ax-text-fg-muted');
    expect(within(items[1]!).getByText('This check-in didn’t finish.')).toBeInTheDocument();
    expect(within(items[0]!).getByRole('img', { name: 'No recent update' })).toBeInTheDocument();
    expect(within(items[1]!).getByText('No reason was recorded.')).toBeInTheDocument();
    // A report that landed before the failure is still shown, with the reason under it.
    expect(within(items[2]!).getByText('Got partway through the inbox.')).toBeInTheDocument();
    expect(within(items[2]!).getByText('It ran out of time.')).toBeInTheDocument();
    expect(within(items[2]!).queryByText('This check-in didn’t finish.')).toBeNull();
  });

  it('folds a run of on-track check-ins behind one line that opens', () => {
    renderThread([onTrack(1), onTrack(2), onTrack(3), onTrack(4), onTrack(5), onTrack(6)]);
    expect(screen.getAllByText(/^Update \d$/)).toHaveLength(1);
    expect(screen.getByText('Update 1')).toBeInTheDocument();
    const fold = screen.getByRole('button', { name: '5 earlier check-ins, all on track' });
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByText(/^Update \d$/).map((e) => e.textContent)).toEqual([
      'Update 1',
      'Update 2',
      'Update 3',
      'Update 4',
      'Update 5',
      'Update 6',
    ]);
  });

  it('the fold is an item of Updates and opens to Earlier check-ins', () => {
    renderThread([onTrack(1), onTrack(2), onTrack(3)]);
    const fold = screen.getByRole('button', { name: '2 earlier check-ins, all on track' });
    expect(fold.closest('li')).not.toBeNull();
    expect(within(screen.getByRole('list', { name: 'Updates' })).getAllByRole('listitem').some((li) => li.contains(fold))).toBe(true);
    fireEvent.click(fold);
    expect(screen.getByRole('list', { name: 'Earlier check-ins' })).toBeInTheDocument();
  });

  it('a quiet fold mounts its check-ins only while open', () => {
    renderThread([onTrack(1), onTrack(2), onTrack(3), onTrack(4), onTrack(5), onTrack(6)]);
    const fold = screen.getByRole('button', { name: '5 earlier check-ins, all on track' });
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    // `hidden: true` counts a list in a hidden box too: closed means not there at all, not just out of sight.
    expect(screen.queryByRole('list', { name: 'Earlier check-ins', hidden: true })).toBeNull();

    fireEvent.click(fold);
    const list = screen.getByRole('list', { name: 'Earlier check-ins' });
    const controls = fold.getAttribute('aria-controls');
    expect(controls).toBeTruthy();
    expect(document.getElementById(controls!)).toContainElement(list);

    fireEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('list', { name: 'Earlier check-ins', hidden: true })).toBeNull();
  });

  it('keeps a failed check-in out of the fold', () => {
    renderThread([
      onTrack(1),
      onTrack(2),
      onTrack(3),
      update({ firedAt: '2026-10-22T10:00:00.000Z', status: 'error', error: 'Boom.', report: null }),
      onTrack(5),
    ]);
    expect(
      screen.getByRole('button', { name: '2 earlier check-ins, all on track' }),
    ).toBeInTheDocument();
    expect(screen.getByText('This check-in didn’t finish.')).toBeInTheDocument();
    expect(screen.getByText('Update 5')).toBeInTheDocument();
  });

  it('says when there are no check-ins yet', () => {
    renderThread([]);
    expect(screen.getByRole('heading', { level: 2, name: 'Updates' })).toBeInTheDocument();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('draws an update as plain text', () => {
    const text =
      '**bold** <b>b</b> <img src="x"> [link](https://x.test) <a href="https://x.test">a</a>';
    const { container } = renderThread([
      update({ report: { status: 'needs-you', update: text, reading: null } }),
      update({
        firedAt: '2026-10-22T13:00:00.000Z',
        status: 'error',
        error: '**boom** <img src="y">',
        report: null,
      }),
    ]);
    expect(screen.getByText(text).textContent).toBe(text);
    expect(screen.getByText('**boom** <img src="y">')).toBeInTheDocument();
    expect(container.querySelector('strong, b, a, img')).toBeNull();
  });

  it('each check-in links to what it did', () => {
    const { onNavigate } = renderThread([update({ conversationId: 'c1' })]);
    const stamp = formatTimestamp('2026-10-22T14:00:00.000Z', { now: NOW });
    // The name carries the entry's time, so a list of these still says which is
    // which. It is the link's own label, so the name is exact (no hidden span to
    // pin around), and the icon-only link has no text of its own to say it twice.
    const link = screen.getByRole('link', { name: `See what it did, ${stamp}` });
    expect(link).toHaveAccessibleName(`See what it did, ${stamp}`);
    expect(link.textContent).toBe('');
    expect(link).toHaveAttribute('href', '/workspace/tasks/a1/t1/checkins/c1');
    // A modified click is the browser's (a new tab), not a route change.
    // jsdom can't navigate, so the click the link leaves to the browser is
    // cancelled once React has seen it (the document listener runs after).
    const cancel = (e: Event) => e.preventDefault();
    document.addEventListener('click', cancel);
    fireEvent.click(link, { ctrlKey: true });
    document.removeEventListener('click', cancel);
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith({
      kind: 'task-checkin',
      agentId: 'a1',
      routineId: 't1',
      conversationId: 'c1',
    });
  });

  it('the head list and the “N earlier” list have different names', () => {
    renderThread([onTrack(1)]);
    expect(screen.getByRole('list', { name: 'Updates' })).toBeInTheDocument();
    cleanup();
    render(
      <TaskUpdates
        updates={[onTrack(1), { ...onTrack(2), report: { status: 'off-track', update: 'Report 2', reading: null } }]}
        replies={[]}
        now={NOW}
        agentId="a1"
        routineId="t1"
        onNavigate={vi.fn()}
        shown={1}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '1 earlier' }));
    expect(screen.getByRole('list', { name: 'Updates' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Earlier updates' })).toBeInTheDocument();
  });

  it('a check-in that recorded no conversation has no link', () => {
    renderThread([update({ conversationId: null })]);
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('check-ins that share one conversation have no link, since the route answers 404 for it', () => {
    // A routine that was once a repeat routine with a shared conversation: its
    // runs all recorded the same id, and no one check-in owns that transcript.
    renderThread([
      { ...onTrack(1), conversationId: 'c1' },
      update({ firedAt: onTrack(2).firedAt, report: { status: 'needs-you', update: 'Shared 2', reading: null }, conversationId: 'shared' }),
      update({ firedAt: onTrack(3).firedAt, report: { status: 'off-track', update: 'Shared 3', reading: null }, conversationId: 'shared' }),
    ]);
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', '/workspace/tasks/a1/t1/checkins/c1');
  });

  it('a folded check-in links too', () => {
    renderThread(
      [1, 2, 3, 4, 5, 6].map((n) => ({ ...onTrack(n), conversationId: `c${n}` })),
    );
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
      '/workspace/tasks/a1/t1/checkins/c1',
    ]);
    fireEvent.click(screen.getByRole('button', { name: '5 earlier check-ins, all on track' }));
    // Each entry links to its own check-in, in the thread's order.
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(6);
    links.forEach((link, i) => {
      const entry = link.closest('li') as HTMLElement;
      expect(within(entry).getByText(`Update ${i + 1}`)).toBeInTheDocument();
      expect(link.getAttribute('href')).toMatch(new RegExp(`/checkins/c${i + 1}$`));
    });
  });

  describe('the person’s replies (TASK-931)', () => {
    function reply(over: Partial<TaskReply> = {}): TaskReply {
      return {
        sentAt: '2026-10-22T14:30:00.000Z',
        text: 'Refunds under $100 are fine.',
        byYou: true,
        ...over,
      };
    }

    it('a reply shows You, the text and its time, with no mark and no link', () => {
      renderThread([update({ firedAt: '2026-10-22T14:00:00.000Z', conversationId: 'c1' })], [reply()]);
      const items = screen.getAllByRole('listitem');
      expect(items).toHaveLength(2);
      const item = items[0]!;
      expect(item.textContent).toBe(
        `YouRefunds under $100 are fine.${stampText('2026-10-22T14:30:00.000Z')}`,
      );
      expect(within(item).queryByRole('link')).toBeNull();
      // Nothing hidden but the time's whole date.
      expect([...item.querySelectorAll('.sr-only, .ax-sr-only')].map((e) => e.parentElement?.tagName)).toEqual(['TIME']);
    });

    it('someone else’s reply says so', () => {
      renderThread([], [reply({ byYou: false })]);
      // A label, not a status: the plain badge, same as "You".
      const badge = screen.getByText('Someone else').parentElement!;
      expect(badge).toHaveClass('ax-text-fg-muted');
      expect(badge.className).not.toMatch(/ax-bg-/);
      expect(screen.queryByText('You')).toBeNull();
    });

    it('a reply that can’t be shown says so', () => {
      renderThread([], [reply({ text: null })]);
      expect(screen.getByRole('listitem').textContent).toBe(
        `YouWe can’t show this reply.${stampText('2026-10-22T14:30:00.000Z')}`,
      );
    });

    it('a reply keeps its line breaks and draws as plain text', () => {
      const text = '**bold** <img src=x onerror=alert(1)>\nsecond line';
      const { container } = renderThread([], [reply({ text })]);
      const p = container.querySelector('li p') as HTMLElement;
      expect(p).toHaveClass('ax-whitespace-pre-wrap');
      expect(p.textContent).toBe(text);
      expect(container.querySelector('img, strong')).toBeNull();
    });

    it('a reply between quiet check-ins breaks the fold', () => {
      renderThread(
        [onTrack(1), onTrack(2), onTrack(4), onTrack(5), onTrack(6)],
        [reply({ sentAt: onTrack(3).firedAt })],
      );
      expect(
        screen.getByRole('button', { name: '2 earlier check-ins, all on track' }),
      ).toBeInTheDocument();
      expect(screen.getByText('Refunds under $100 are fine.', { exact: false })).toBeInTheDocument();
    });
  });

  describe('the agent’s reading (TASK-952)', () => {
    it('an entry ends with the reading its check-in sent, muted', () => {
      renderThread([
        update({
          report: {
            status: 'on-track',
            update: 'Answered two.',
            reading: { label: 'Open tickets', value: 3 },
          },
        }),
      ]);
      const line = screen.getByText('Answered two.');
      expect(line.textContent).toBe('Answered two. · Open tickets: 3');
      expect(within(line).getByText('· Open tickets: 3')).toHaveClass('ax-text-fg-muted');
    });

    it('an entry without a reading adds nothing', () => {
      renderThread([
        update({ report: { status: 'on-track', update: 'Answered two.', reading: null } }),
      ]);
      expect(screen.getByRole('listitem').textContent).not.toContain(' · ');
    });

    it('draws the reading’s label as plain text', () => {
      const label = '<img src=x onerror=alert(1)>';
      const { container } = renderThread([
        update({ report: { status: 'on-track', update: 'Answered two.', reading: { label, value: 3 } } }),
      ]);
      expect(screen.getByText('Answered two.').textContent).toBe(`Answered two. · ${label}: 3`);
      expect(container.querySelector('img')).toBeNull();
    });
  });

  it('a check-in from over a week ago names its time of day in the link, not just the date', () => {
    // NOW is Thu Oct 22 11:00 AM New York; Oct 12 10:00 AM New York is ten days back.
    renderThread([update({ firedAt: '2026-10-12T14:00:00.000Z', conversationId: 'c1' })]);
    const link = screen.getByRole('link', { name: 'See what it did, Mon, Oct 12, 2026, 10:00 AM' });
    expect(link).toHaveAccessibleName('See what it did, Mon, Oct 12, 2026, 10:00 AM');
  });

  describe('on the task page (2026-10-29)', () => {
    function renderPageThread(
      updates: TaskUpdate[],
      over: { latest?: { status: 'needs-you' | 'on-track' | 'off-track'; update: string | null } | null; shown?: number; collapsed?: boolean },
    ) {
      return render(
        <TaskUpdates updates={updates} replies={[]} now={NOW} agentId="a1" routineId="t1" onNavigate={vi.fn()} {...over} />,
      );
    }
    const offTrack = (n: number) =>
      update({
        firedAt: new Date(NOW.getTime() - n * 3_600_000).toISOString(),
        report: { status: 'off-track', update: `Report ${n}`, reading: null },
      });

    it('leaves out the entry the latest card shows, and only that one', () => {
      renderPageThread([offTrack(1), offTrack(2)], { latest: { status: 'off-track', update: 'Report 1' } });
      expect(screen.queryByText('Report 1')).toBeNull();
      expect(screen.getByText('Report 2')).toBeInTheDocument();
    });

    it('keeps the newest entry when it isn’t what the latest card says', () => {
      renderPageThread([offTrack(1), offTrack(2)], { latest: { status: 'off-track', update: 'Something newer' } });
      expect(screen.getByText('Report 1')).toBeInTheDocument();
    });

    it('shows the newest few, and the rest behind N earlier, which opens in place', () => {
      renderPageThread([offTrack(1), offTrack(2), offTrack(3), offTrack(4), offTrack(5)], { shown: 3 });
      expect(screen.getAllByText(/^Report \d$/).map((e) => e.textContent)).toEqual(['Report 1', 'Report 2', 'Report 3']);
      const earlier = screen.getByRole('button', { name: '2 earlier' });
      expect(earlier).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(earlier);
      expect(earlier).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getAllByText(/^Report \d$/)).toHaveLength(5);
    });

    it('"N earlier" mounts its list only while open, inside the box aria-controls names', () => {
      renderPageThread([offTrack(1), offTrack(2), offTrack(3), offTrack(4), offTrack(5)], { shown: 3 });
      const earlier = screen.getByRole('button', { name: '2 earlier' });
      expect(earlier).toHaveAttribute('aria-expanded', 'false');
      // `hidden: true` counts a list in a hidden box too: closed means not there at all, not just out of sight.
      expect(screen.queryByRole('list', { name: 'Earlier updates', hidden: true })).toBeNull();

      fireEvent.click(earlier);
      const list = screen.getByRole('list', { name: 'Earlier updates' });
      const controls = earlier.getAttribute('aria-controls');
      expect(controls).toBeTruthy();
      expect(document.getElementById(controls!)).toContainElement(list);

      fireEvent.click(earlier);
      expect(earlier).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('list', { name: 'Earlier updates', hidden: true })).toBeNull();
    });

    it('N earlier counts each check-in a quiet fold holds, and keeps the fold', () => {
      renderPageThread([offTrack(1), onTrack(2), onTrack(3), onTrack(4), onTrack(5)], { shown: 1 });
      // Report 1, then Update 2 with Updates 3-5 folded: four entries wait.
      fireEvent.click(screen.getByRole('button', { name: '4 earlier' }));
      expect(screen.getByRole('button', { name: '3 earlier check-ins, all on track' })).toBeInTheDocument();
    });

    it('a Done task’s list starts closed behind N check-ins', () => {
      renderPageThread([offTrack(1), offTrack(2)], { collapsed: true });
      expect(screen.queryByText('Report 1')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '2 check-ins' }));
      expect(screen.getByText('Report 1')).toBeInTheDocument();
      expect(screen.getByText('Report 2')).toBeInTheDocument();
    });

    it.each([
      ['The routine run was interrupted by a host restart.', 'Stopped early because we restarted. It tries again next time.'],
      ['The routine run closed before it could start.', 'Something went wrong, so this check-in didn’t finish.'],
      ['The mailbox said no.', 'The mailbox said no.'],
    ])('a failed check-in’s reason reads plainly: %s', (error, said) => {
      renderThread([update({ status: 'error', error, report: null })]);
      expect(screen.getByText(said)).toHaveClass('ax-text-fg-muted');
      expect(screen.queryByText(/routine run/)).toBeNull();
    });
  });

  it('a failed check-in’s reason is on a line of its own, never clipped with the update', () => {
    const reason = 'The mailbox said no. '.repeat(20).trim();
    renderThread([
      update({
        status: 'error',
        error: reason,
        report: { status: 'off-track', update: 'Got partway through the inbox.', reading: null },
      }),
    ]);
    const line = screen.getByText(reason);
    expect(line.closest('[class*="line-clamp"]')).toBeNull();
    expect(line).toHaveClass('ax-whitespace-pre-wrap', 'ax-break-words');
    // The update it came with is still the clamped line.
    expect(screen.getByText('Got partway through the inbox.').closest('[class*="line-clamp"]')).not.toBeNull();
  });

  describe('the row time (2026-10-29)', () => {
    it('is relative on screen, and its whole date is its tooltip and its hidden text', () => {
      const today = '2026-10-22T14:00:00.000Z';
      const lastWeek = new Date(NOW.getTime() - 3 * 86_400_000).toISOString();
      const older = new Date(NOW.getTime() - 20 * 86_400_000).toISOString();
      const { container } = renderThread([
        update({ firedAt: today }),
        update({ firedAt: lastWeek }),
        update({ firedAt: older, report: { status: 'off-track', update: 'Old.', reading: null } }),
      ]);
      const times = [...container.querySelectorAll('time')];
      expect(times.map((t) => t.getAttribute('dateTime'))).toEqual([today, lastWeek, older]);
      // NOW is 11:00 AM on Thu Oct 22 in the pinned New York zone.
      expect(times.map((t) => visibleText(t))).toEqual(['1 hr ago', 'Mon 11:00 AM', 'Oct 2']);
      expect(times.map((t) => t.getAttribute('title'))).toEqual([
        'Thu, Oct 22, 2026, 10:00 AM',
        'Mon, Oct 19, 2026, 11:00 AM',
        'Fri, Oct 2, 2026, 11:00 AM',
      ]);
      for (const t of times) {
        const full = t.getAttribute('title')!;
        expect(within(t).getByText(`(${full})`)).toHaveClass('ax-sr-only');
      }
    });
  });
});
