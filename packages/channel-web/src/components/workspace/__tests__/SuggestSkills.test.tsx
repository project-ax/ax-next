import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentAdvancedLimits } from '../AgentAdvancedLimits';
import { getAdminAgent } from '@/lib/admin';
import { routineApi, type AgentDefaultState } from '@/lib/routines';

// `Suggest skills`: the one place where a person meets the weekly look-back's own switch.

vi.mock('@/lib/admin', () => ({ getAdminAgent: vi.fn(), patchAgent: vi.fn() }));
vi.mock('@/lib/routines', async (original) => ({
  ...(await original<typeof import('@/lib/routines')>()),
  routineApi: { listAgentDefaults: vi.fn(), setAgentDefaultEnabled: vi.fn() },
}));

const lookBack: AgentDefaultState = { defaultRoutineId: 'default-1', name: 'skill-reflection', enabled: true, workspaceEnabled: true, available: true };
const heartbeat: AgentDefaultState = { ...lookBack, defaultRoutineId: 'heartbeat', name: 'heartbeat' };
const defaults = (state: Partial<AgentDefaultState> = {}) =>
  vi.mocked(routineApi.listAgentDefaults).mockResolvedValue([heartbeat, { ...lookBack, ...state }]);

function open() {
  render(<AgentAdvancedLimits agentId="a1" agentName="Quill" />);
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
}
const theSwitch = () => screen.findByRole('switch', { name: 'Suggest skills' });
/** The rest of Advanced has loaded, and so has what this file is about. */
const settled = async () => {
  await screen.findByLabelText('Longest one reply can run (minutes)');
  await waitFor(() => expect(screen.queryByText('Loading Suggest skills')).toBeNull());
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getAdminAgent).mockResolvedValue({ turnLimitMinutes: null, idleMinutes: null, runnerSize: null } as never);
  vi.mocked(routineApi.setAgentDefaultEnabled).mockResolvedValue(undefined);
});

describe('Suggest skills', () => {
  it('is in Advanced, with one line that says what it does, and asks for nothing until that is opened', async () => {
    defaults();
    render(<AgentAdvancedLimits agentId="a1" agentName="Quill" />);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(routineApi.listAgentDefaults).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    const sw = await theSwitch();
    expect(sw).toBeChecked();
    expect(sw).toHaveAccessibleDescription('Once a week, Quill looks for work you repeat and may suggest a skill for it on Today.');
    expect(routineApi.listAgentDefaults).toHaveBeenCalledExactlyOnceWith('a1');
  });

  it('turns off and on for this agent alone', async () => {
    defaults();
    open();
    const sw = await theSwitch();
    fireEvent.click(sw);
    await waitFor(() => expect(sw).not.toBeChecked());
    expect(routineApi.setAgentDefaultEnabled).toHaveBeenLastCalledWith({ agentId: 'a1', defaultRoutineId: 'default-1', enabled: false });
    await waitFor(() => expect(sw).not.toHaveAttribute('aria-disabled', 'true'));
    fireEvent.click(sw);
    await waitFor(() => expect(sw).toBeChecked());
    expect(routineApi.setAgentDefaultEnabled).toHaveBeenLastCalledWith({ agentId: 'a1', defaultRoutineId: 'default-1', enabled: true });
  });

  it('shows off for an agent somebody switched it off for', async () => {
    defaults({ enabled: false });
    open();
    expect(await theSwitch()).not.toBeChecked();
  });

  it.each([true, false])('is off, can’t be turned on, and says who did it when an admin turned it off (this agent’s own: %s)', async (enabled) => {
    defaults({ enabled, workspaceEnabled: false });
    open();
    const sw = await theSwitch();
    expect(sw).not.toBeChecked();
    expect(sw).toBeDisabled();
    expect(sw).toHaveAccessibleDescription('An admin turned this off for the whole workspace.');
    fireEvent.click(sw);
    expect(routineApi.setAgentDefaultEnabled).not.toHaveBeenCalled();
  });

  it.each<[string, () => unknown]>([
    ['other people can use the agent', () => defaults({ available: false })],
    ['other people can use it and an admin turned it off', () => defaults({ available: false, workspaceEnabled: false })],
    ['the workspace has no such thing', () => vi.mocked(routineApi.listAgentDefaults).mockResolvedValue([heartbeat])],
  ])('isn’t there when %s', async (_when, given) => {
    given();
    open();
    await settled();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByText(/suggest/i)).toBeNull();
  });

  it('is busy while a change is out, keeps the focus, and takes no second click', async () => {
    defaults();
    let finish!: () => void;
    vi.mocked(routineApi.setAgentDefaultEnabled).mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    open();
    const sw = await theSwitch();
    sw.focus();
    fireEvent.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute('aria-disabled', 'true'));
    expect(document.activeElement).toBe(sw);
    fireEvent.click(sw);
    expect(routineApi.setAgentDefaultEnabled).toHaveBeenCalledTimes(1);
    finish();
    await waitFor(() => expect(sw).not.toHaveAttribute('aria-disabled', 'true'));
  });

  it('goes back to what it was when a change doesn’t arrive, and says so', async () => {
    defaults();
    vi.mocked(routineApi.setAgentDefaultEnabled).mockRejectedValueOnce(new Error('E_INTERNAL 500'));
    open();
    const sw = await theSwitch();
    fireEvent.click(sw);
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t save that, so it’s still on. Try again.');
    expect(sw).toBeChecked();
    expect(sw).not.toHaveAttribute('aria-disabled', 'true');
    // The next one that does arrive takes the message away.
    fireEvent.click(sw);
    await waitFor(() => expect(sw).not.toBeChecked());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a setting that doesn’t load can be asked for again, and doesn’t hide the rest of Advanced', async () => {
    vi.mocked(routineApi.listAgentDefaults).mockRejectedValueOnce(new Error('nope')).mockResolvedValueOnce([lookBack]);
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t load “Suggest skills”.');
    expect(await screen.findByLabelText('Longest one reply can run (minutes)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await theSwitch()).toBeChecked();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
