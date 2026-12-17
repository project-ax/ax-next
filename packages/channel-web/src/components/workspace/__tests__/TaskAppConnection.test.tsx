import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoutineWebhookStatus } from '@ax/routines-contract';
import { TaskAppUpdates } from '../TaskAppUpdates';
import { TaskAppConnection } from '../TaskAppConnection';
import { routineApi } from '@/lib/routines';
import { routineFixture } from '@/components/routines/__tests__/routine-fixture';
vi.mock('@/lib/routines', async original => ({ ...(await original<typeof import('@/lib/routines')>()), routineApi: { get: vi.fn(), getWebhookStatus: vi.fn(), getTaskReceiver: vi.fn() } }));
const waiting: RoutineWebhookStatus = { agentId: 'a', routineId: 'opaque-r1', app: 'zendesk', setupReady: true, lastAcceptedAt: null, signatureChecked: false, timestampChecked: false, verifiedAt: null, windowStart: '2031-01-01T11:01:00.000Z', refusals: [] };
beforeEach(() => { vi.resetAllMocks(); vi.mocked(routineApi.getWebhookStatus).mockResolvedValue(waiting); });
// The skeleton is a status too (aria-busy), so "the connection status" means the one that finished loading.
const loaded = () => waitFor(() => { const s = screen.getByRole('status'); expect(s).not.toHaveAttribute('aria-busy'); return s; });
const show = () => render(<TaskAppConnection agentId="a" routineId="opaque-r1" />);
describe('app connection truth and recovery', () => {
  it('waits for a real app test, then explains acceptance separately from execution', async () => {
    show(); expect(await loaded()).toHaveTextContent('Waiting for the first update');
    expect(screen.getByText(/Send a test/)).toHaveTextContent('may start paid work');
    vi.mocked(routineApi.getWebhookStatus).mockResolvedValue({ ...waiting, lastAcceptedAt: '2031-01-01T12:00:00.000Z', signatureChecked: true, timestampChecked: true });
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    expect(await loaded()).toHaveTextContent('Zendesk connected');
    expect(screen.getByRole('status')).toHaveTextContent('signature checked');
    expect(screen.getByRole('status')).toHaveTextContent('Check Updates for the check-in’s result');
  });
  it('names the detected app', async () => {
    vi.mocked(routineApi.getWebhookStatus).mockResolvedValue({ ...waiting, app: 'linear', lastAcceptedAt: '2031-01-01T12:00:00.000Z', signatureChecked: true });
    show(); expect(await loaded()).toHaveTextContent('Linear connected');
    vi.mocked(routineApi.getWebhookStatus).mockResolvedValue({ ...waiting, app: null, lastAcceptedAt: '2031-01-01T12:00:00.000Z' });
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    expect(await loaded()).toHaveTextContent('App connected');
    expect(screen.getByRole('status')).toHaveTextContent('signature not checked');
  });
  it('says when a signature had no timestamp', async () => {
    const at = '2031-01-01T12:00:00.000Z';
    const honesty = /doesn’t sign the time it sent each update/;
    vi.mocked(routineApi.getWebhookStatus).mockResolvedValue({ ...waiting, app: 'github', lastAcceptedAt: at, signatureChecked: true, timestampChecked: false });
    show(); const status = await loaded();
    expect(status).toHaveTextContent('GitHub connected');
    expect(status).toHaveTextContent('signature checked, no timestamp');
    expect(screen.getByText(honesty)).toBeVisible();
    vi.mocked(routineApi.getWebhookStatus).mockResolvedValue({ ...waiting, app: 'stripe', lastAcceptedAt: at, signatureChecked: true, timestampChecked: true });
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    await screen.findByText(/Stripe connected/);
    expect(screen.getByRole('status')).not.toHaveTextContent('no timestamp');
    expect(screen.queryByText(honesty)).not.toBeInTheDocument();
    vi.mocked(routineApi.getWebhookStatus).mockResolvedValue({ ...waiting, app: 'github', lastAcceptedAt: at, signatureChecked: false, timestampChecked: false });
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    await screen.findByText(/GitHub connected/);
    expect(screen.getByRole('status')).toHaveTextContent('signature not checked');
    expect(screen.queryByText(honesty)).not.toBeInTheDocument();
  });
  it('makes no timestamp claim for evidence saved before app detection', async () => {
    // Evidence written before TASK-1026 has a checked signature but no detected app.
    vi.mocked(routineApi.getWebhookStatus).mockResolvedValue({ ...waiting, app: null, lastAcceptedAt: '2031-01-01T12:00:00.000Z', signatureChecked: true, timestampChecked: false });
    show(); const status = await loaded();
    expect(status).toHaveTextContent('App connected');
    expect(status).toHaveTextContent('signature checked');
    expect(status).not.toHaveTextContent('no timestamp');
    expect(screen.queryByText(/doesn’t sign the time/)).not.toBeInTheDocument();
  });
  it('does not call a verified Slack address a connected stream of updates', async () => {
    vi.mocked(routineApi.getWebhookStatus).mockResolvedValue({ ...waiting, app: 'slack', verifiedAt: '2031-01-01T12:00:00.000Z' });
    show(); expect(await loaded()).toHaveTextContent('Slack address verified');
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for the first update');
    expect(screen.queryByText(/connected/)).not.toBeInTheDocument();
  });
  it('shows bounded refusal counts with fixed recovery wording, never provider error details', async () => {
    vi.mocked(routineApi.getWebhookStatus).mockResolvedValue({ ...waiting, refusals: [{ reason: 'signature', count: 4 }, { reason: 'capacity', count: 2 }] });
    show(); expect(await loaded()).toHaveTextContent('4 because the signature didn’t match');
    expect(screen.getByRole('status')).toHaveTextContent('2 because the update queue or storage limit was reached');
    expect(screen.queryByText(/connected/)).not.toBeInTheDocument();
    vi.mocked(routineApi.getWebhookStatus).mockRejectedValueOnce(new Error('PRIVATE-provider-detail'));
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t check the connection.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('PRIVATE-provider-detail');
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    expect(await loaded()).toHaveTextContent('Waiting for the first update');
  });
  it('the refusal reasons are a list inside the status region', async () => {
    vi.mocked(routineApi.getWebhookStatus).mockResolvedValue({ ...waiting, refusals: [{ reason: 'signature', count: 4 }, { reason: 'capacity', count: 2 }] });
    show(); const status = await loaded();
    const items = within(within(status).getByRole('list', { name: 'Why updates were turned away' })).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('4 because the signature didn’t match');
  });
  it('Try again on a failed check reads the status again', async () => {
    vi.mocked(routineApi.getWebhookStatus).mockRejectedValueOnce(new Error('boom'));
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t check the connection.');
    expect(routineApi.getWebhookStatus).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await loaded()).toHaveTextContent('Waiting for the first update');
    expect(routineApi.getWebhookStatus).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it('says an update turned away while the task couldn’t accept it can be retried by the app', async () => {
    // A vault outage or a failed admission: the app retries the 503, so there is nothing to fix in settings.
    vi.mocked(routineApi.getWebhookStatus).mockResolvedValue({ ...waiting, refusals: [{ reason: 'unavailable', count: 3 }] });
    show(); const status = await loaded();
    expect(status).toHaveTextContent('3 because the task couldn’t accept updates just then. The app can retry later.');
    expect(status).not.toHaveTextContent('Check its settings');
  });
  it('drops previous task status before effects run and ignores its late response', async () => {
    let resolve!: (status: RoutineWebhookStatus) => void;
    vi.mocked(routineApi.get).mockResolvedValue({ ...routineFixture, webhook: { kind: 'webhook', path: '/hook' } });
    vi.mocked(routineApi.getTaskReceiver).mockResolvedValue({ url: '/webhooks/test-fixture', version: 'a'.repeat(64), legacyActive: false });
    vi.mocked(routineApi.getWebhookStatus).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const h = render(<TaskAppUpdates agentId="a" routineId="opaque-r1" onEdit={() => {}} />);
    await screen.findByText('Checking app connection');
    h.rerender(<TaskAppUpdates agentId="b" routineId="other" onEdit={() => {}} />);
    await act(async () => resolve({ ...waiting, lastAcceptedAt: '2031-01-01T12:00:00.000Z' }));
    expect(screen.queryByText(/connected/)).not.toBeInTheDocument();
  });
  it('rejects status for another task or a malformed response', async () => {
    vi.mocked(routineApi.getWebhookStatus).mockResolvedValue({ ...waiting, routineId: 'other', lastAcceptedAt: '2031-01-01T12:00:00.000Z' });
    show(); expect(await screen.findByRole('alert')).toHaveTextContent('couldn’t check');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
