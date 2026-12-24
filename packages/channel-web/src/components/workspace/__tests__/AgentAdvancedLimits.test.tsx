import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentAdvancedLimits } from '../AgentAdvancedLimits';
import { toast } from '@project-ax/ui';
import { getAdminAgent, patchAgent } from '@/lib/admin';

vi.mock('@/lib/admin', () => ({ getAdminAgent: vi.fn(), patchAgent: vi.fn() }));
// The switch above the limits has tests of its own (SuggestSkills.test.tsx).
vi.mock('../SuggestSkills', () => ({ SuggestSkills: () => null }));

const loaded = { turnLimitMinutes: 30, idleMinutes: null, runnerSize: null };

function open() {
  render(<AgentAdvancedLimits agentId="a1" agentName="Quill" />);
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('AgentAdvancedLimits — loading and failing to load', () => {
  it('shows a busy status while the limits load, then the form', async () => {
    vi.mocked(getAdminAgent).mockResolvedValue(loaded as never);
    open();
    expect(screen.getByText('Loading limits').closest('[role="status"]')).toHaveAttribute('aria-busy', 'true');
    expect(await screen.findByLabelText('Longest one reply can run (minutes)')).toHaveValue(30);
  });

  it('offers Try again when the limits fail to load, and reads them again on click', async () => {
    vi.mocked(getAdminAgent).mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(loaded as never);
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't load these limits.");
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Longest one reply can run (minutes)')).toHaveValue(30);
    expect(getAdminAgent).toHaveBeenCalledTimes(2);
  });

  it('says a failed save as an alert, and keeps what was typed', async () => {
    vi.mocked(getAdminAgent).mockResolvedValue(loaded as never);
    vi.mocked(patchAgent).mockRejectedValue(new Error('nope'));
    open();
    const turn = await screen.findByLabelText('Longest one reply can run (minutes)');
    fireEvent.change(turn, { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't save that.");
    await waitFor(() => expect(turn).toHaveValue(45));
  });
});

describe('AgentAdvancedLimits — the Advanced disclosure and its save bar', () => {
  const turnLabel = 'Longest one reply can run (minutes)';

  async function openLoaded() {
    vi.mocked(getAdminAgent).mockResolvedValue(loaded as never);
    open();
    return screen.findByLabelText(turnLabel);
  }

  it('"Advanced" opens the limits, and nothing loads before it is opened', async () => {
    vi.mocked(getAdminAgent).mockResolvedValue(loaded as never);
    render(<AgentAdvancedLimits agentId="a1" agentName="Quill" />);
    const summary = screen.getByRole('button', { name: 'Advanced' });
    expect(summary).toHaveAttribute('aria-expanded', 'false');
    expect(getAdminAgent).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(turnLabel)).toBeNull();
    fireEvent.click(summary);
    expect(summary).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByLabelText(turnLabel)).toHaveValue(30);
    expect(getAdminAgent).toHaveBeenCalledTimes(1);
    // The Disclosure adds no heading of its own: the section's heading is still the only one.
    expect(screen.getAllByRole('heading')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Workspace size' })).toBeInTheDocument();
  });

  it('no save bar until a box differs from its saved value (typed back, it goes); Discard puts the loaded values back', async () => {
    const turn = await openLoaded();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.change(turn, { target: { value: '45' } });
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    fireEvent.change(turn, { target: { value: '30' } });
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

    const cpu = screen.getByLabelText('Processor (cores)');
    fireEvent.change(turn, { target: { value: '45' } });
    fireEvent.change(cpu, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(turn).toHaveValue(30);
    expect(cpu).toHaveValue(null);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('Save sends only the edited values (as today), toasts "Advanced settings saved" and the bar goes', async () => {
    const show = vi.spyOn(toast, 'show').mockReturnValue(undefined as never);
    vi.mocked(patchAgent).mockResolvedValue(undefined as never);
    const turn = await openLoaded();
    fireEvent.change(turn, { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchAgent).toHaveBeenCalledWith('a1', { turnLimitMinutes: 45 }));
    await waitFor(() => expect(show).toHaveBeenLastCalledWith({ title: 'Advanced settings saved' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
    expect(screen.queryByText('Saved.')).toBeNull();
    // The saved value is the new baseline: Discard after another edit goes back to 45, not 30.
    fireEvent.change(turn, { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(turn).toHaveValue(45);
    show.mockRestore();
  });

  it('a value that fails validation keeps the bar and shows the Notice', async () => {
    const turn = await openLoaded();
    fireEvent.change(turn, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Reply time needs a whole number of minutes, from 1 to 1440.');
    expect(patchAgent).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('a value typed while the save runs keeps the bar up, and the saved one does not come back', async () => {
    let release!: () => void;
    vi.mocked(patchAgent).mockReturnValue(new Promise<void>((r) => { release = r; }) as never);
    const turn = await openLoaded();
    fireEvent.change(turn, { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchAgent).toHaveBeenCalledWith('a1', { turnLimitMinutes: 45 }));
    fireEvent.change(turn, { target: { value: '50' } });
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(turn).toHaveValue(50);
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    // Discard goes back to what was saved (45), not the first load.
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(turn).toHaveValue(45);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
