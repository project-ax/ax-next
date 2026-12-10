import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { DefaultRoutinesSection } from '../DefaultRoutinesSection';
import type { DefaultRoutineSummary } from '@/lib/default-routines';

// Mock the wire client
vi.mock('@/lib/default-routines', () => ({
  listDefaultRoutines: vi.fn(),
  deleteDefaultRoutine: vi.fn(),
  getDefaultRoutine: vi.fn(),
  upsertDefaultRoutine: vi.fn(),
  updateDefaultRoutine: vi.fn(),
}));

// Mock the shared RoutineEditor so these tests stay focused on the section's
// table / dialog / delete behaviour, not the editor internals.
vi.mock('@/components/routines/RoutineEditor', () => ({
  DefaultRoutineEditor: ({ onCancel, onSaved, onPendingChange }: { onCancel: () => void; onSaved: () => void; onPendingChange?: (pending: boolean) => void }) => (
    <div data-testid="routine-editor">
      <button onClick={onCancel}>Cancel editor</button>
      <button onClick={() => onPendingChange?.(true)}>Start submission</button>
      <button onClick={onSaved}>Finish submission</button>
    </div>
  ),
}));

import {
  listDefaultRoutines,
  deleteDefaultRoutine,
  getDefaultRoutine,
} from '@/lib/default-routines';

const mockList = vi.mocked(listDefaultRoutines);
const mockDelete = vi.mocked(deleteDefaultRoutine);
const mockGet = vi.mocked(getDefaultRoutine);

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

  it('a failed edit read offers Try again, which reads the routine again', async () => {
    mockList.mockResolvedValueOnce([HEARTBEAT]);
    mockGet.mockRejectedValueOnce(new Error('edit-read-failed'));
    mockGet.mockResolvedValueOnce({
      ...HEARTBEAT,
      silenceToken: null,
      silenceMaxChars: 300,
      conversation: 'shared',
      kind: 'repeat',
      goodWhen: null,
      activeHours: null,
      promptBody: 'check in',
    });
    render(<DefaultRoutinesSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit heartbeat' }));
    await screen.findByText('edit-read-failed');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('routine-editor')).toBeTruthy();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('clicking "New default routine" opens the editor dialog', async () => {
    mockList.mockResolvedValueOnce([]);
    render(<DefaultRoutinesSection />);

    await waitFor(() => {
      expect(screen.getByText(/No default routines yet/)).toBeTruthy();
    });

    fireEvent.click(
      screen.getByRole('button', { name: /new default routine/i }),
    );

    await waitFor(() => {
      expect(screen.getByText('Create a default routine')).toBeTruthy();
    });
    expect(screen.getByTestId('routine-editor')).toBeTruthy();
  });

  it('can open a second editor after a pending submit succeeds', async () => {
    mockList.mockResolvedValue([]);
    render(<DefaultRoutinesSection />);
    fireEvent.click(screen.getByRole('button',{name:/new default routine/i}));
    fireEvent.click(await screen.findByRole('button',{name:'Start submission'}));
    fireEvent.click(screen.getByRole('button',{name:'Finish submission'}));
    await waitFor(() => expect(screen.queryByTestId('routine-editor')).toBeNull());
    fireEvent.click(screen.getByRole('button',{name:/new default routine/i}));
    expect(await screen.findByTestId('routine-editor')).toBeVisible();
  });

  it('clicking edit fetches the routine and opens the editor populated', async () => {
    mockList.mockResolvedValueOnce([HEARTBEAT]);
    mockGet.mockResolvedValueOnce({
      ...HEARTBEAT,
      silenceToken: null,
      silenceMaxChars: 300,
      conversation: 'shared',
      kind: 'repeat',
      goodWhen: null,
      activeHours: null,
      promptBody: 'check in',
    });
    render(<DefaultRoutinesSection />);

    await waitFor(() => {
      expect(screen.getByText('heartbeat')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Edit heartbeat' }));

    await waitFor(() => {
      expect(
        screen.getByText('Edit default routine: heartbeat'),
      ).toBeTruthy();
    });
    // The editor renders once getDefaultRoutine resolves and fields load.
    expect(await screen.findByTestId('routine-editor')).toBeTruthy();
    expect(mockGet).toHaveBeenCalledWith('heartbeat');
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
