import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { isLeaveGuarded } from '@/lib/leave-guard';
import { Profiler, useLayoutEffect } from 'react';
import { RoutineEditor } from '../RoutineEditor';
import { routineFixture } from './routine-fixture';

const mocks = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn(), create: vi.fn(), access: vi.fn(), receiver: vi.fn(), replace: vi.fn(), shared: vi.fn() }));
vi.mock('@/lib/routines', async original => ({
  ...(await original<typeof import('@/lib/routines')>()),
  routineApi: { get: mocks.get, update: mocks.update, create: mocks.create, getReceiverAccess: mocks.access, getReceiver: mocks.shared, getTaskReceiver: mocks.receiver, replaceTaskReceiver: mocks.replace },
}));
const schedule = { kind: 'interval' as const, every: '1h' };
const webhook = { kind: 'webhook' as const, path: '/original', events: ['push'], hmac: { header: 'X-Signature', algorithm: 'sha256' as const, prefix: 'sha256=' } };
function view() {
  const value = { ...routineFixture, schedule, webhook };
  Reflect.deleteProperty(value, 'trigger');
  return value;
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.get.mockResolvedValue(view());
  mocks.update.mockResolvedValue(view());
  mocks.create.mockResolvedValue(view());
  mocks.access.mockResolvedValue({ allowed: true });
  mocks.receiver.mockResolvedValue({ url: '/webhooks/original-bearer', version: 'a'.repeat(64), legacyActive: true });
});

describe('app signature settings', () => {
  it('has no signature controls', async () => {
    await edit();
    fireEvent.click(screen.getByRole('button', { name: 'Optional settings' }));
    expect(screen.getByLabelText('Webhook path')).toBeVisible();
    expect(screen.queryByRole('switch', { name: 'Verify signature' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'App' })).not.toBeInTheDocument();
    for (const label of ['Signature header', 'Signature algorithm', 'Signature prefix']) expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
  });
  it.each([{ app: 'stripe' as const }, webhook.hmac])('saves a legacy signature setting back unchanged: %j', async hmac => {
    const stored = { ...webhook, hmac };
    const value = { ...view(), webhook: stored };
    mocks.get.mockResolvedValue(value);
    render(<RoutineEditor mode="edit" agentId="a" agentName="Caveman" routine={value} onSaved={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByDisplayValue(routineFixture.name);
    fireEvent.click(screen.getByRole('button', { name: 'Optional settings' }));
    fireEvent.change(screen.getByLabelText('Webhook path'), { target: { value: '/renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledOnce());
    expect(mocks.update.mock.calls[0]![0].patch.webhook).toStrictEqual({ ...stored, path: '/renamed' });
  });
});
async function edit() {
  const result = render(<RoutineEditor mode="edit" agentId="a" agentName="Caveman" routine={view()} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await screen.findByDisplayValue(routineFixture.name);
  return result;
}

describe('independent routine methods in the existing editor', () => {
  it('loads both methods and changes only the schedule without losing webhook configuration', async () => {
    await edit();
    expect(screen.getByRole('checkbox', { name: 'On a schedule' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'When another app sends an update' })).toBeChecked();
    fireEvent.change(screen.getByRole('textbox', { name: 'Interval' }), { target: { value: '2h' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ patch: { schedule: { kind: 'interval', every: '2h' } } })));
  });

  it('removes a schedule while preserving the configured webhook and its signature settings', async () => {
    await edit();
    fireEvent.click(screen.getByRole('checkbox', { name: 'On a schedule' }));
    expect(screen.getByRole('checkbox', { name: 'When another app sends an update' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ patch: { schedule: null } })));
  });

  it('retains webhook drafts across off and on without changing the schedule', async () => {
    await edit();
    const updates = screen.getByRole('checkbox', { name: 'When another app sends an update' });
    fireEvent.click(updates);
    fireEvent.click(updates);
    expect(screen.getByLabelText('Webhook path')).toHaveValue('/original');
    expect(screen.getByLabelText('Events (comma-separated)')).toHaveValue('push');
    fireEvent.click(screen.getByRole('button', { name: 'Optional settings' }));
    fireEvent.change(screen.getByLabelText('What should Caveman do?'), { target: { value: 'Updated instructions.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ patch: { promptBody: 'Updated instructions.' } })));
  });

  it('prevents saving a repeat job with neither wake method', async () => {
    await edit();
    fireEvent.click(screen.getByRole('checkbox', { name: 'On a schedule' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'When another app sends an update' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('keeps task safety schedules on and offers batched app updates', async () => {
    const task = { ...view(), kind: 'stay-on-top' as const, goodWhen: 'Nothing waits.', webhook: null };
    mocks.get.mockResolvedValue(task);
    render(<RoutineEditor mode="edit" agentId="a" agentName="Caveman" routine={task} onSaved={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByDisplayValue('Nothing waits.');
    expect(screen.getByRole('checkbox', { name: 'On a schedule' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'On a schedule' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'When another app sends an update' })).not.toBeChecked();
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.receiver).not.toHaveBeenCalled();
  });

  it('marks a newly authored fast cron invalid while allowing an unchanged legacy cron edit', async () => {
    mocks.get.mockResolvedValue({ ...view(), schedule: { kind: 'cron', expr: '*/10 * * * * *', tz: 'UTC' } });
    await edit();
    fireEvent.change(screen.getByLabelText('What should Caveman do?'), { target: { value: 'Only the brief changed.' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Cron expression'), { target: { value: '*/20 * * * * *' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByLabelText('Cron expression')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/60 seconds/)).toBeVisible();
  });

  it('marks a “?” cron invalid while allowing an unchanged saved one (TASK-913)', async () => {
    mocks.get.mockResolvedValue({ ...view(), schedule: { kind: 'cron', expr: '? 9 * * *', tz: 'UTC' } });
    await edit();
    fireEvent.change(screen.getByLabelText('What should Caveman do?'), { target: { value: 'Only the brief changed.' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Cron expression'), { target: { value: '? 10 * * *' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByLabelText('Cron expression')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/Use “\*” for any value/)).toBeVisible();
  });

  it('shows a cron expression in the code font, where its spaces are as wide as its stars', async () => {
    mocks.get.mockResolvedValue({ ...view(), schedule: { kind: 'cron', expr: '0 8 * * 1-5', tz: 'UTC' } });
    await edit();
    expect(screen.getByLabelText('Cron expression')).toHaveClass('ax-font-mono');
    expect(screen.getByLabelText('Time zone')).not.toHaveClass('ax-font-mono');
  });
});

describe('private task address controls', () => {
  it('labels an unchanged address as saved when event filters and a signature are configured', async () => {
    await edit();
    await screen.findByLabelText('Webhook URL');
    expect(screen.getByText('This address belongs only to this task.')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Webhook path'), { target: { value: '/draft-path' } });
    expect(screen.getByText('Preview only — save to apply path changes.')).toBeVisible();
  });
  it('waits for Save when adding app updates to an existing scheduled job', async () => {
    mocks.get.mockResolvedValue({ ...view(), webhook: null });
    await edit();
    fireEvent.click(screen.getByRole('checkbox', { name: 'When another app sends an update' }));
    expect(screen.getByText('Save this task to get its own webhook address.')).toBeVisible();
    expect(mocks.receiver).not.toHaveBeenCalled();
  });
  it('waits for task creation before obtaining any address', async () => {
    render(<RoutineEditor mode="create" agentId="a" agentName="Caveman" onSaved={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'When another app sends an update' }));
    expect(screen.getByText('Save this task to get its own webhook address.')).toBeVisible();
    expect(mocks.receiver).not.toHaveBeenCalled();
    expect(mocks.shared).not.toHaveBeenCalled();
    expect(mocks.access).not.toHaveBeenCalled();
  });
  it('lets a task owner obtain their task address without shared agent-token authority', async () => {
    mocks.access.mockResolvedValue({ allowed: false });
    await edit();
    expect((await screen.findByLabelText('Webhook URL') as HTMLInputElement).value).toContain('original-bearer');
    expect(mocks.receiver).toHaveBeenCalledWith({ agentId: 'a', routineId: routineFixture.routineId });
    expect(mocks.shared).not.toHaveBeenCalled();
    expect(mocks.access).not.toHaveBeenCalled();
    expect(screen.getByText(/Existing app addresses still work/)).toBeVisible();
  });
  it('does not obtain another owner’s address even when their task can be stopped', async () => {
    mocks.get.mockResolvedValue({ ...view(), ownedByCaller: false, permissions: { edit: false, stop: true, fire: false, manageSecret: false } });
    await edit();
    expect(mocks.receiver).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Webhook URL')).not.toBeInTheDocument();
  });
  it('keeps the draft on read failure and retries without exposing backend details', async () => {
    mocks.receiver.mockRejectedValueOnce(new Error('private backend details'));
    await edit();
    fireEvent.change(screen.getByLabelText('Webhook path'), { target: { value: '/draft' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect((await screen.findByLabelText('Webhook URL') as HTMLInputElement).value).toContain('/draft');
    expect(screen.queryByText(/private backend/)).not.toBeInTheDocument();
    expect(mocks.receiver).toHaveBeenCalledTimes(2);
  });
  it('confirms replacement, scopes it to the task and presents the new address', async () => {
    mocks.replace.mockResolvedValue({ url: '/webhooks/new-bearer', version: 'b'.repeat(64), legacyActive: false });
    await edit();
    fireEvent.click(await screen.findByRole('button', { name: 'Replace address' }));
    expect(mocks.replace).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Replace this task’s address?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Replace address' }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith({ agentId: 'a', routineId: routineFixture.routineId }, 'a'.repeat(64)));
    await waitFor(() => expect(screen.getByLabelText('Webhook URL')).toHaveValue(`${window.location.origin}/webhooks/new-bearer/original`));
    expect(screen.queryByText(/Existing app addresses still work/)).not.toBeInTheDocument();
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Address replaced. Update the address in the other app.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('Replace address: Cancel keeps the address', async () => {
    await edit();
    fireEvent.click(await screen.findByRole('button', { name: 'Replace address' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Webhook URL') as HTMLInputElement).value).toContain('original-bearer');
  });
  it('while the address is being replaced, leaving asks; once it lands, it does not', async () => {
    let land!: (value: { url: string; version: string; legacyActive: boolean }) => void;
    mocks.replace.mockReturnValue(new Promise((resolve) => { land = resolve; }));
    await edit();
    expect(isLeaveGuarded()).toBe(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Replace address' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Replace address' }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalled());
    await waitFor(() => expect(isLeaveGuarded()).toBe(true));
    await act(async () => land({ url: '/webhooks/new-bearer', version: 'b'.repeat(64), legacyActive: false }));
    await waitFor(() => expect(isLeaveGuarded()).toBe(false));
  });
  it('Escape while replacing does nothing', async () => {
    mocks.replace.mockReturnValue(new Promise(() => {}));
    await edit();
    fireEvent.click(await screen.findByRole('button', { name: 'Replace address' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Replace address' }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Replace address' })).toHaveAttribute('aria-busy', 'true'));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
  it('while the address is being replaced, the confirm button keeps its name and says it is busy', async () => {
    let finish!: (value: { url: string; version: string; legacyActive: boolean }) => void;
    mocks.replace.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await edit();
    fireEvent.click(await screen.findByRole('button', { name: 'Replace address' }));
    const dialog = screen.getByRole('dialog', { name: 'Replace this task’s address?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Replace address' }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Replace address' })).toHaveAttribute('aria-busy', 'true'));
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    finish({ url: '/webhooks/new-bearer', version: 'b'.repeat(64), legacyActive: false });
    await waitFor(() => expect(screen.getByLabelText('Webhook URL')).toHaveValue(`${window.location.origin}/webhooks/new-bearer/original`));
  });
  it('hides a possibly replaced address after a lost response and reads current state before another replacement', async () => {
    mocks.replace.mockRejectedValue(new Error('response lost'));
    await edit();
    fireEvent.click(await screen.findByRole('button', { name: 'Replace address' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Replace address' }));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByLabelText('Webhook URL')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    mocks.receiver.mockResolvedValue({ url: '/webhooks/landed-bearer', version: 'b'.repeat(64), legacyActive: false });
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByLabelText('Webhook URL')).toHaveValue(`${window.location.origin}/webhooks/landed-bearer/original`));
    expect(mocks.replace).toHaveBeenCalledTimes(1);
  });
  it('never commits an earlier task’s bearer after changing the selected task on the same agent', async () => {
    const commits: Array<{ task: string; url: string }> = [];
    let selected = routineFixture.routineId;
    function Probe() {
      useLayoutEffect(() => { commits.push({ task: selected, url: (screen.queryByLabelText('Webhook URL') as HTMLInputElement | null)?.value ?? '' }); });
      return null;
    }
    const props = { mode: 'edit' as const, agentId: 'a', agentName: 'Caveman', onSaved: vi.fn(), onCancel: vi.fn() };
    const form = () => <Profiler id="addresses" onRender={() => {}}><RoutineEditor {...props} routine={{ routineId: selected }} /><Probe /></Profiler>;
    const result = render(form());
    await screen.findByLabelText('Webhook URL');
    selected = 'different-task';
    mocks.get.mockResolvedValue({ ...view(), routineId: selected });
    mocks.receiver.mockResolvedValue({ url: '/webhooks/different-bearer', version: 'c'.repeat(64), legacyActive: false });
    result.rerender(form());
    await waitFor(() => expect(screen.getByLabelText('Webhook URL')).toHaveValue(`${window.location.origin}/webhooks/different-bearer/original`));
    for (const commit of commits.filter(x => x.task === selected)) expect(commit.url).not.toContain('original-bearer');
  });
});


describe('batched task app updates (TASK-983)', () => {
  function openUpdates() {
    fireEvent.click(screen.getByRole('button', { name: /^App updates:/ }));
  }
  function chooseRespond(label: string) {
    const select = screen.getByRole('combobox', { name: 'React within' });
    fireEvent.change(select, { target: { value: (within(select).getByRole('option', { name: label }) as HTMLOptionElement).value } });
  }
  it.each(['Stay on top', 'Get done'])('creates %s with a response time and waits for saved setup', async kind => {
    render(<RoutineEditor taskMode mode="create" agentId="a" agentName="Caveman" onSaved={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('radio', { name: kind }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Handle updates' } });
    fireEvent.change(screen.getByLabelText('What should Caveman do?'), { target: { value: 'Review the queue.' } });
    fireEvent.change(screen.getByLabelText('Going well when'), { target: { value: 'No update waits.' } });
    openUpdates();
    fireEvent.click(screen.getByRole('switch', { name: 'When another app sends an update' }));
    expect(screen.getByText('You’ll connect the app after you start the task.')).toBeVisible();
    chooseRespond('15 min');
    expect(mocks.receiver).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Start task' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ definition: expect.objectContaining({ schedule, webhook: { kind: 'webhook', path: '/project-updates', respondWithin: '15m' } }) })));
  });
  const task = (kind: 'stay-on-top' | 'get-done' = 'stay-on-top') => ({ ...view(), kind, goodWhen: 'Nothing waits.', webhook: null });
  it.each(['stay-on-top', 'get-done'] as const)('saves %s updates, response time and required safety schedule', async kind => {
    const value = task(kind); mocks.get.mockResolvedValue(value);
    render(<RoutineEditor taskMode mode="edit" agentId="a" agentName="Caveman" routine={value} onSaved={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByDisplayValue('Nothing waits.');
    openUpdates();
    fireEvent.click(screen.getByRole('switch', { name: 'When another app sends an update' }));
    expect(screen.getByRole('combobox', { name: 'React within' })).toHaveDisplayValue('5 min');
    expect(screen.getByText('You’ll connect the app after you save.')).toBeVisible();
    chooseRespond('15 min');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    // A task's schedule is its safety check, so How often has no switch to turn it off.
    fireEvent.click(screen.getByRole('button', { name: 'How often: Every hour' }));
    expect(screen.getByRole('combobox', { name: 'Every' })).toBeVisible();
    expect(screen.queryByRole('switch', { name: 'On a schedule' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ patch: { webhook: { kind: 'webhook', path: '/project-updates', respondWithin: '15m' } } })));
  });
  it('lets Repeat, and only Repeat, turn its schedule off under How often', async () => {
    mocks.get.mockResolvedValue(view());
    render(<RoutineEditor taskMode mode="edit" agentId="a" agentName="Caveman" routine={view()} onSaved={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByDisplayValue(routineFixture.name);
    fireEvent.click(screen.getByRole('button', { name: 'How often: Every hour' }));
    fireEvent.click(screen.getByRole('switch', { name: 'On a schedule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ patch: { schedule: null } })));
  });
  it('offers response times from 1 to 60 minutes and keeps an unlisted saved one as it is', async () => {
    const value = { ...task(), webhook: { kind: 'webhook' as const, path: '/updates', respondWithin: '10m' } }; mocks.get.mockResolvedValue(value);
    render(<RoutineEditor taskMode mode="edit" agentId="a" agentName="Caveman" routine={value} onSaved={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByDisplayValue('Nothing waits.');
    expect(screen.getByRole('button', { name: 'App updates: On, react within 10 min' })).toBeVisible();
    openUpdates();
    const respond = screen.getByRole('combobox', { name: 'React within' });
    expect(respond).toHaveDisplayValue('10 min');
    expect(within(respond).getAllByRole('option').map(option => option.textContent)).toEqual(['1 min', '5 min', '15 min', '60 min', '10 min']);
    chooseRespond('10 min');
    fireEvent.change(screen.getByLabelText('What should Caveman do?'), { target: { value: 'Check the queue.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ patch: { promptBody: 'Check the queue.' } })));
  });
  it('reloads saved updates and preserves absent response timing on a brief-only edit', async () => {
    const value = { ...task(), webhook }; mocks.get.mockResolvedValue(value);
    render(<RoutineEditor taskMode mode="edit" agentId="a" agentName="Caveman" routine={value} onSaved={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByDisplayValue('Nothing waits.');
    openUpdates();
    expect(screen.getByRole('combobox', { name: 'React within' })).toHaveDisplayValue('5 min');
    expect(screen.getByText('Its address is under More options. Save the app’s signing secret on the task page.')).toBeVisible();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    await screen.findByLabelText('Webhook URL');
    expect(screen.getByLabelText('Address name')).toHaveValue('/original');
    expect(screen.getByLabelText('Only these kinds of updates')).toHaveValue('push');
    fireEvent.change(screen.getByLabelText('What should Caveman do?'), { target: { value: 'Check the queue.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ patch: { promptBody: 'Check the queue.' } })));
  });
  it('keeps the app configuration when switching task kinds and removes task timing for Repeat', async () => {
    const value = { ...task(), webhook: { ...webhook, respondWithin: '10m' } }; mocks.get.mockResolvedValue(value);
    render(<RoutineEditor taskMode mode="edit" agentId="a" agentName="Caveman" routine={value} onSaved={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByDisplayValue('Nothing waits.');
    fireEvent.click(screen.getByRole('radio', { name: 'Get done' }));
    expect(screen.getByRole('button', { name: 'App updates: On, react within 10 min' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    expect(screen.getByLabelText('Address name')).toHaveValue('/original');
    fireEvent.click(screen.getByRole('radio', { name: 'Repeat' }));
    expect(screen.getByRole('button', { name: 'App updates: On' })).toBeVisible();
    openUpdates();
    expect(screen.queryByRole('combobox', { name: 'React within' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ patch: expect.objectContaining({ kind: 'repeat', webhook }) })));
  });
});
