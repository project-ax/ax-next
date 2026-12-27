import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentDefaultControls } from '../AgentDefaultControls';
import { routineApi, type AgentDefaultState } from '@/lib/routines';

vi.mock('@/lib/routines', async (original) => ({
  ...(await original<typeof import('@/lib/routines')>()),
  routineApi: { listAgentDefaults: vi.fn(), setAgentDefaultEnabled: vi.fn() },
}));

const listAgentDefaults = vi.mocked(routineApi.listAgentDefaults);
const setAgentDefaultEnabled = vi.mocked(routineApi.setAgentDefaultEnabled);
const on = (defaultRoutineId: string, name: string): AgentDefaultState =>
  ({ defaultRoutineId, name, enabled: true, workspaceEnabled: true, available: true });

beforeEach(() => {
  vi.resetAllMocks();
});

describe('AgentDefaultControls', () => {
  it('titles itself with a Section: "Default routines" is a heading with its meta line', async () => {
    listAgentDefaults.mockResolvedValue([]);
    render(<AgentDefaultControls agentId="a1" />);
    expect(screen.getByRole('heading', { level: 2, name: 'Default routines' })).toBeInTheDocument();
    expect(screen.getByText('Existing routines provided by the workspace.')).toBeInTheDocument();
    await waitFor(() => expect(listAgentDefaults).toHaveBeenCalled());
  });

  it('a failed read offers Try again, which re-reads the defaults', async () => {
    listAgentDefaults.mockRejectedValueOnce(new Error('nope'));
    listAgentDefaults.mockResolvedValueOnce([
      on('heartbeat', 'Heartbeat'),
    ]);
    render(<AgentDefaultControls agentId="a1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Default routines are unavailable.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('switch', { name: 'Heartbeat' })).toBeInTheDocument();
    expect(listAgentDefaults).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a failed change is an error Notice, not a loading state, and the list stays', async () => {
    listAgentDefaults.mockResolvedValue([on('heartbeat', 'Heartbeat')]);
    setAgentDefaultEnabled.mockRejectedValue(new Error('x'));
    render(<AgentDefaultControls agentId="a1" />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Heartbeat' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t change this default routine.');
    expect(screen.getByRole('switch', { name: 'Heartbeat' })).toBeInTheDocument();
  });

  it('leaves out the look-back that suggests skills: it has a switch of its own in Advanced', async () => {
    listAgentDefaults.mockResolvedValue([on('default-1', 'skill-reflection'), on('heartbeat', 'Heartbeat')]);
    render(<AgentDefaultControls agentId="a1" />);
    await screen.findByRole('switch', { name: 'Heartbeat' });
    expect(screen.getAllByRole('switch')).toHaveLength(1);
  });

  it('the switch whose change is out is busy, and the others are disabled', async () => {
    listAgentDefaults.mockResolvedValue([
      on('heartbeat', 'Heartbeat'),
      on('digest', 'Digest'),
    ]);
    let finish!: () => void;
    setAgentDefaultEnabled.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }) as never);
    render(<AgentDefaultControls agentId="a1" />);
    const heartbeat = await screen.findByRole('switch', { name: 'Heartbeat' });
    const digest = screen.getByRole('switch', { name: 'Digest' });
    heartbeat.focus();
    fireEvent.click(heartbeat);
    await waitFor(() => expect(heartbeat).toHaveAttribute('aria-disabled', 'true'));
    expect(document.activeElement).toBe(heartbeat);
    expect(heartbeat).not.toBeDisabled();
    expect(digest).toBeDisabled();
    fireEvent.click(heartbeat);
    expect(setAgentDefaultEnabled).toHaveBeenCalledTimes(1);
    finish();
    await waitFor(() => expect(heartbeat).not.toHaveAttribute('aria-disabled', 'true'));
    expect(digest).not.toBeDisabled();
  });

  it('after a rejected change the switch is no longer busy and the error shows', async () => {
    listAgentDefaults.mockResolvedValue([on('heartbeat', 'Heartbeat')]);
    let fail!: (e: Error) => void;
    setAgentDefaultEnabled.mockReturnValueOnce(new Promise<void>((_r, reject) => { fail = reject; }) as never);
    render(<AgentDefaultControls agentId="a1" />);
    const sw = await screen.findByRole('switch', { name: 'Heartbeat' });
    fireEvent.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute('aria-disabled', 'true'));
    fail(new Error('x'));
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t change this default routine.');
    expect(sw).not.toHaveAttribute('aria-disabled', 'true');
  });
});

