import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RoutinesTab } from '../components/routines/RoutinesTab';
import { routineApi, type UnreadableRoutine } from '@/lib/routines';
import { routineFixture } from '../components/routines/__tests__/routine-fixture';

vi.mock('@/lib/routines', async original => ({
  ...(await original<typeof import('@/lib/routines')>()),
  routineApi: { list: vi.fn(), recentFires: vi.fn(), fireNow: vi.fn(), listAgentDefaults: vi.fn(), setAgentDefaultEnabled: vi.fn(), getConsent: vi.fn() },
}));
// Exact materialized-default permission shape from routines' routinePermissions:
// owner may fire; authored edit, stop/delete, and credential management are false.
const heartbeat = { ...routineFixture, routineId: 'default:default-heartbeat-2026-05-19', defaultRoutineId: 'default-heartbeat-2026-05-19', name: 'Heartbeat', origin: 'default' as const, permissions: { edit: false, stop: false, fire: true, manageSecret: false } };
const lookBack = { ...heartbeat, routineId: 'default:default-1', defaultRoutineId: 'default-1', name: 'skill-reflection' };
const unreadable = (name: string): UnreadableRoutine =>
  ({ agentId: 'a', routineId: `default:${name}`, revision: 'v1', origin: 'default', name, canDelete: false });
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(routineApi.list).mockResolvedValue({ routines: [heartbeat, lookBack], unreadable: [unreadable('Unreadable heartbeat'), unreadable('skill-reflection')] });
  vi.mocked(routineApi.listAgentDefaults).mockResolvedValue([
    { defaultRoutineId: heartbeat.defaultRoutineId, name: 'Heartbeat', enabled: true, workspaceEnabled: true, available: true },
    { defaultRoutineId: 'skill-reflection', name: 'skill-reflection', enabled: true, workspaceEnabled: true, available: true },
  ]);
  vi.mocked(routineApi.getConsent).mockResolvedValue({ enabled: false, revision: 'none' });
  vi.mocked(routineApi.recentFires).mockResolvedValue([{ agentId: 'a', routineId: heartbeat.routineId, firedAt: '2031-01-01T00:00:00Z', triggerSource: 'manual', status: 'ok', conversationId: 'preserved-default-conversation', error: null, renderedPrompt: 'Preserved default history', warning: null, report: null }]);
  vi.mocked(routineApi.fireNow).mockResolvedValue({ status: 'ok' });
  vi.mocked(routineApi.setAgentDefaultEnabled).mockResolvedValue(undefined);
});
it('keeps default toggles, manual fire and actual history reachable in Housekeeping without authored controls', async () => {
  render(<RoutinesTab isAdmin={false} agentId="a" agentName="Caveman" />);
  const heartbeatToggle = await screen.findByRole('switch', { name: 'Heartbeat' });
  fireEvent.click(await screen.findByRole('button', { name: 'Recent runs for Heartbeat' }));
  expect(await screen.findByText('Preserved default history')).toBeVisible();
  expect(routineApi.recentFires).toHaveBeenCalledWith({ agentId: 'a', routineId: heartbeat.routineId, limit: 20 });
  expect(screen.queryByRole('button', { name: 'New routine' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Edit Heartbeat' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Delete routine' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Fire now' }));
  await waitFor(() => expect(routineApi.fireNow).toHaveBeenCalledWith({ agentId: 'a', routineId: heartbeat.routineId, expectedRevision: heartbeat.revision, requestId: expect.any(String) }));
  fireEvent.click(heartbeatToggle);
  await waitFor(() => expect(routineApi.setAgentDefaultEnabled).toHaveBeenCalledWith({ agentId: 'a', defaultRoutineId: heartbeat.defaultRoutineId, enabled: false }));
});
it('says nothing of the look-back that suggests skills: not among the switches, nor its runs', async () => {
  render(<RoutinesTab isAdmin agentId="a" agentName="Caveman" />);
  await screen.findByRole('switch', { name: 'Heartbeat' });
  await screen.findByRole('button', { name: 'Recent runs for Heartbeat' });
  expect(screen.getByText('Unreadable heartbeat')).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/skill|reflection|improvement/i);
});
