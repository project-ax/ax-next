/**
 * RepeatTaskBody's status line: a live region, unless the page's own live line is already watching a run (`quiet`),
 * where it is shown but not said, so each outcome is heard once.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { TaskDetail } from '@/lib/workspace-types';
import { RepeatTaskBody } from '../RepeatTaskBody';

afterEach(cleanup);

const detail = {
  kind: 'repeat',
  enabled: true,
  updates: [],
  repeat: { lastRunAt: null, status: null, error: null, warning: null, active: 0, waiting: 2, sharedThread: true, appUpdates: true },
} as unknown as TaskDetail;

const show = (quiet: boolean) =>
  render(<RepeatTaskBody detail={detail} agentId="a1" routineId="t1" onNavigate={() => {}} quiet={quiet} />);

describe('RepeatTaskBody status line', () => {
  it('is a polite live region', () => {
    show(false);
    const line = screen.getByRole('status');
    expect(line).toHaveTextContent('2 app updates waiting');
    expect(line).not.toHaveAttribute('aria-live', 'off');
  });

  it('is shown but not said while the page is watching a run (quiet)', () => {
    show(true);
    const line = screen.getByRole('status');
    expect(line).toHaveTextContent('2 app updates waiting');
    expect(line).toHaveAttribute('aria-live', 'off');
  });
});
