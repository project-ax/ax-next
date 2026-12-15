import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { DefaultRoutinesSection } from '../DefaultRoutinesSection';
import { currentPath, readReturnTo } from '@/lib/app-history';
import { knownAppPath } from '@/lib/settings-route';
import type { DefaultRoutineSummary } from '@/lib/default-routines';

// Mock the wire client
vi.mock('@/lib/default-routines', () => ({
  listDefaultRoutines: vi.fn(),
  deleteDefaultRoutine: vi.fn(),
}));

import {
  listDefaultRoutines,
  deleteDefaultRoutine,
} from '@/lib/default-routines';

const mockList = vi.mocked(listDefaultRoutines);
const mockDelete = vi.mocked(deleteDefaultRoutine);

const LIST = '/workspace/settings/routines/defaults';

const HEARTBEAT: DefaultRoutineSummary = {
  defaultRoutineId: 'heartbeat',
  name: 'heartbeat',
  description: 'Daily check-in.',
  trigger: { kind: 'interval', every: '1d' },
  enabled: true,
  updatedAt: '2026-05-19T00:00:00.000Z',
};

const HOURLY: DefaultRoutineSummary = {
  defaultRoutineId: 'hourly-poll',
  name: 'hourly-poll',
  description: 'Hourly poll.',
  trigger: { kind: 'interval', every: '1h' },
  enabled: false,
  updatedAt: '2026-05-18T00:00:00.000Z',
};

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, '', LIST);
  mockDelete.mockResolvedValue(undefined);
});

describe('DefaultRoutinesSection', () => {
  it('renders a list of default routines on mount', async () => {
    mockList.mockResolvedValueOnce([HEARTBEAT, HOURLY]);
    render(<DefaultRoutinesSection />);

    await waitFor(() => {
      expect(screen.getByText('heartbeat')).toBeTruthy();
      expect(screen.getByText('hourly-poll')).toBeTruthy();
    });

    expect(within(screen.getByRole('table', { name: 'Default routines' })).getAllByRole('row').slice(1)).toHaveLength(2);
    expect(screen.getByText('Daily check-in.')).toBeTruthy();
    expect(screen.getByText('Hourly poll.')).toBeTruthy();
    expect(screen.getByText('interval 1d')).toBeTruthy();
    expect(screen.getByText('interval 1h')).toBeTruthy();
  });

  it('renders a "disabled" badge for disabled defaults', async () => {
    mockList.mockResolvedValueOnce([HEARTBEAT, HOURLY]);
    render(<DefaultRoutinesSection />);

    const hourlyCell = await screen.findByText('hourly-poll');
    const hourlyRow = hourlyCell.closest('tr');
    expect(hourlyRow).toBeTruthy();
    expect(hourlyRow!.textContent).toMatch(/disabled/i);

    const heartbeatRow = screen.getByText('heartbeat').closest('tr');
    expect(heartbeatRow!.textContent).not.toMatch(/disabled/i);
  });

  it('shows empty state when no defaults exist', async () => {
    mockList.mockResolvedValueOnce([]);
    render(<DefaultRoutinesSection />);

    await waitFor(() => {
      expect(screen.getByText(/No default routines yet/)).toBeTruthy();
    });
  });

  it('shows loading state before promise resolves', () => {
    // Never resolve so we can observe the loading state
    mockList.mockReturnValueOnce(new Promise(() => {}));
    render(<DefaultRoutinesSection />);

    expect(screen.getByText('Loading default routines…')).toBeTruthy();
  });

  it('shows error alert when fetch fails', async () => {
    mockList.mockRejectedValueOnce(new Error('Network error'));
    render(<DefaultRoutinesSection />);

    await waitFor(() => {
      expect(screen.getByText('Network error')).toBeTruthy();
    });
  });

  it('a failed list read offers Try again (no empty state beside it) and reads again', async () => {
    mockList.mockRejectedValueOnce(new Error('Network error'));
    mockList.mockResolvedValueOnce([HEARTBEAT]);
    render(<DefaultRoutinesSection />);
    await screen.findByText('Network error');
    expect(screen.queryByText(/No default routines yet/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('heartbeat')).toBeTruthy();
    expect(mockList).toHaveBeenCalledTimes(2);
  });

  it('clicking "New default routine" opens its page, remembering this list', async () => {
    mockList.mockResolvedValueOnce([]);
    render(<DefaultRoutinesSection />);
    await screen.findByText(/No default routines yet/);
    fireEvent.click(screen.getByRole('button', { name: /new default routine/i }));
    expect(currentPath()).toBe(`${LIST}/new`);
    expect(readReturnTo(knownAppPath)).toBe(LIST);
  });

  it('clicking edit opens that routine\'s page, remembering this list', async () => {
    mockList.mockResolvedValueOnce([HEARTBEAT]);
    render(<DefaultRoutinesSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit heartbeat' }));
    expect(currentPath()).toBe(`${LIST}/heartbeat/edit`);
    expect(readReturnTo(knownAppPath)).toBe(LIST);
  });

  it('clicking delete shows confirm; clicking Delete calls deleteDefaultRoutine', async () => {
    mockList.mockResolvedValue([HEARTBEAT]);
    render(<DefaultRoutinesSection />);

    await waitFor(() => {
      expect(screen.getByText('heartbeat')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete heartbeat' }));

    await waitFor(() => {
      expect(screen.getByText('Delete default routine?')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith('heartbeat');
    });
  });

  // The row's delete button goes with the row, so focus parks on the section's New default routine.
  it('after a delete, focus lands on New default routine', async () => {
    mockList.mockResolvedValue([HEARTBEAT, HOURLY]);
    render(<DefaultRoutinesSection />);
    const trigger = await screen.findByRole('button', { name: 'Delete heartbeat' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog');
    mockList.mockResolvedValue([HOURLY]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('heartbeat')).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', { name: 'New default routine' })).toHaveFocus());
  });

  it('server-side delete error surfaces in the alert', async () => {
    mockList.mockResolvedValue([HEARTBEAT]);
    mockDelete.mockRejectedValueOnce(new Error('delete-failed'));
    render(<DefaultRoutinesSection />);

    await waitFor(() => {
      expect(screen.getByText('heartbeat')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete heartbeat' }));
    await waitFor(() => {
      expect(screen.getByText('Delete default routine?')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(screen.getByText('delete-failed')).toBeTruthy();
    });
  });
});
