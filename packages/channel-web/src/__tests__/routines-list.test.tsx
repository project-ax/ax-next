import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { RoutinesList } from '../components/routines/RoutinesList';
import { readReturnTo } from '@/lib/app-history';
import { knownAppPath } from '@/lib/settings-route';
import { routineApi, RoutineApiError } from '@/lib/routines';
import { routineFixture as row } from '../components/routines/__tests__/routine-fixture';
vi.mock('@/lib/routines', async (original) => ({
  ...(await original<typeof import('@/lib/routines')>()),
  routineApi: {
    list: vi.fn(),
    get: vi.fn(),
    recentFires: vi.fn(),
    remove: vi.fn(),
    update: vi.fn(),
    fireNow: vi.fn(),
  },
}));
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(routineApi.list).mockResolvedValue({ routines: [row], unreadable: [] });
  vi.mocked(routineApi.recentFires).mockResolvedValue([]);
  vi.mocked(routineApi.get).mockResolvedValue(row);
});
function show() {
  render(<RoutinesList agentId="a" agentName="Caveman" onFired={vi.fn()} />);
}
describe('routine list', () => {
  it('shows the admitted waiting count without payload content', async () => {
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [{ ...row, delivery: { active: 3, waiting: 2 } }], unreadable: [] });
    show();
    expect(await screen.findByText('2 app updates waiting.')).toBeVisible();
  });
  it('opens its run panel inside the same list item as the routine, with its toggle expanded', async () => {
    show();await screen.findByText(row.name);
    const toggle = screen.getByRole('button',{name:`Recent runs for ${row.name}`});
    const item = toggle.closest('li') as HTMLElement;
    expect(toggle).toHaveAttribute('aria-expanded','false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded','true');
    expect(within(item).getByRole('button',{name:'Fire now'})).toBeVisible();
    expect(screen.getAllByRole('listitem').filter((li) => li.parentElement === item.parentElement)).toHaveLength(1);
  });
  it('keeps a definitive busy response visible when the fire control releases its pending lock', async () => {
    vi.mocked(routineApi.fireNow).mockRejectedValue(new RoutineApiError(409,'busy','routineId'));
    show();await screen.findByText(row.name);
    fireEvent.click(screen.getByRole('button',{name:`Recent runs for ${row.name}`}));
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Fire now'}));});
    expect(routineApi.list).toHaveBeenCalledTimes(1);
    expect(screen.getByText('This task is already at its run limit. Try again when a run finishes.')).toBeVisible();
    expect(screen.getByRole('button',{name:'Fire now'})).toBeEnabled();
  });
  it('reloads the original agent when a different agent read is still pending', async () => {
    const props={agentName:'Caveman',onFired:vi.fn()};
    const view=render(<RoutinesList {...props} agentId="a"/>);await screen.findByText(row.name);
    vi.mocked(routineApi.list).mockImplementation(async id=>id==='b'?new Promise(()=>{}):{ routines: [row], unreadable: [] });
    view.rerender(<RoutinesList {...props} agentId="b"/>);
    view.rerender(<RoutinesList {...props} agentId="a"/>);
    expect(routineApi.list).toHaveBeenCalledTimes(3);
    expect(await screen.findByText(row.name)).toBeVisible();
  });
  it('shows the scheduled-run repair warning before opening history (TASK-924)', async () => {
    const warning = 'Scheduled runs need repair. Choose different start and end times for active hours.';
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [{ ...row, activeHours: { start: '09:00', end: '09:00', tz: 'UTC' }, lastWarning: warning, nextRunAt: null }], unreadable: [] });
    show();
    expect(await screen.findByText(warning)).toBeVisible();
    expect(screen.getByRole('switch', { name: `Enabled for ${row.name}` })).toBeEnabled();
  });
  it('shows only authored routines, and loads fires by opaque ID on disclosure', async () => {
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [
      row,
      {
        ...row,
        routineId: 'default:heartbeat',
        origin: 'default',
        name: 'Heartbeat',
      },
    ], unreadable: [] });
    show();
    await screen.findByText(row.name);
    expect(screen.queryByText('Heartbeat')).not.toBeInTheDocument();
    expect(routineApi.recentFires).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: `Recent runs for ${row.name}` }),
    );
    expect(await screen.findByText('No runs yet.')).toBeVisible();
    expect(routineApi.recentFires).toHaveBeenCalledWith({
      agentId: 'a',
      routineId: row.routineId,
      limit: 20,
    });
  });
  it('a failed recent-runs read offers Try again, which reads the runs again', async () => {
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [row], unreadable: [] });
    vi.mocked(routineApi.recentFires).mockRejectedValueOnce(new Error('down'));
    show();
    await screen.findByText(row.name);
    fireEvent.click(screen.getByRole('button', { name: `Recent runs for ${row.name}` }));
    await screen.findByText('Recent runs are unavailable.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No runs yet.')).toBeVisible();
    expect(routineApi.recentFires).toHaveBeenCalledTimes(2);
  });
  it('keeps focus on the unconfirmed-change Try again while it is busy, and swallows a second click', async () => {
    vi.mocked(routineApi.update)
      .mockRejectedValueOnce(new RoutineApiError(0))
      .mockReturnValue(new Promise(() => {}));
    show();
    await screen.findByText(row.name);
    fireEvent.click(screen.getByRole('switch'));
    const unconfirmed = (await screen.findByText(/We couldn’t confirm this change/)).closest('[role="status"]') as HTMLElement;
    const retry = within(unconfirmed).getByRole('button', { name: 'Try again' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'));
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    expect(routineApi.update).toHaveBeenCalledTimes(2);
  });
  it('routines: the enable switch keeps focus and is busy while its change is out, and other routines\u2019 switches are off', async () => {
    const other = { ...row, routineId: 'other-routine', name: 'Other routine' };
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [row, other], unreadable: [] });
    let finish!: (r: typeof row) => void;
    vi.mocked(routineApi.update).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    show();
    await screen.findByText(row.name);
    const mine = screen.getByRole('switch', { name: `Enabled for ${row.name}` });
    const theirs = screen.getByRole('switch', { name: 'Enabled for Other routine' });
    mine.focus();
    fireEvent.click(mine);
    await waitFor(() => expect(mine).toHaveAttribute('aria-disabled', 'true'));
    expect(document.activeElement).toBe(mine);
    expect(mine).not.toBeDisabled();
    expect(theirs).toBeDisabled();
    fireEvent.click(mine);
    expect(routineApi.update).toHaveBeenCalledTimes(1);
    finish(row);
    await waitFor(() => expect(mine).not.toHaveAttribute('aria-disabled', 'true'));
  });
  it('routines: after a rejected enable change the switch is no longer busy and the error shows', async () => {
    let fail!: (e: Error) => void;
    vi.mocked(routineApi.update).mockReturnValueOnce(new Promise((_r, reject) => { fail = reject; }));
    show();
    await screen.findByText(row.name);
    const sw = screen.getByRole('switch', { name: `Enabled for ${row.name}` });
    fireEvent.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute('aria-disabled', 'true'));
    fail(new RoutineApiError(0));
    await screen.findByText('Routine management is temporarily unavailable.');
    expect(sw).not.toHaveAttribute('aria-disabled', 'true');
  });
  it('renders a stay-on-top task like any authored routine', async () => {
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [
      { ...row, kind: 'stay-on-top', goodWhen: 'Inbox at zero.' },
    ], unreadable: [] });
    show();
    await screen.findByText(row.name);
    expect(
      screen.getByRole('button', { name: `Edit ${row.name}` }),
    ).toBeVisible();
  });
  it('uses read permissions for edit, stop, fire and secret controls', async () => {
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [
      {
        ...row,
        permissions: {
          edit: false,
          stop: false,
          fire: false,
          manageSecret: false,
        },
      },
    ], unreadable: [] });
    show();
    await screen.findByText(row.name);
    expect(
      screen.queryByRole('button', { name: `Edit ${row.name}` }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('switch')).toBeDisabled();
    fireEvent.click(
      screen.getByRole('button', { name: `Recent runs for ${row.name}` }),
    );
    expect(
      screen.queryByRole('button', { name: 'Fire now' }),
    ).not.toBeInTheDocument();
  });
  it('lets a stop-only team manager disable and delete, but never enable, edit or fire', async () => {
    const managed = { ...row, permissions: { edit: false, stop: true, fire: false, manageSecret: false } };
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [managed], unreadable: [] });
    vi.mocked(routineApi.update).mockImplementation(async () => { const disabled = { ...managed, enabled: false, revision: 'disabled-v' }; vi.mocked(routineApi.list).mockResolvedValue({ routines: [disabled], unreadable: [] }); return disabled; });
    show();
    await screen.findByText(row.name);
    expect(screen.queryByRole('button', { name: `Edit ${row.name}` })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(screen.getByRole('switch')).not.toBeChecked());
    expect(routineApi.update).toHaveBeenCalledWith({ agentId: 'a', routineId: row.routineId, expectedRevision: row.revision, requestId: expect.any(String), patch: { enabled: false } });
    expect(screen.getByRole('switch')).toBeDisabled();
    fireEvent.click(screen.getByRole('switch'));
    expect(routineApi.update).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: `Recent runs for ${row.name}` }));
    expect(screen.queryByRole('button', { name: 'Fire now' })).not.toBeInTheDocument();
    vi.mocked(routineApi.remove).mockResolvedValue({ deleted: true, cleanupPending: false });
    fireEvent.click(screen.getByRole('button', { name: 'Delete routine' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(routineApi.remove).toHaveBeenCalledWith({ agentId: 'a', routineId: row.routineId, expectedRevision: 'disabled-v', requestId: expect.any(String) }));
  });
  it('shows the signing secret row to a member owner with secret-management permission', async () => {
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [{ ...row, schedule: null, webhook: { kind: 'webhook', path: '/member' } }], unreadable: [] });
    show(); // isAdmin=false, while the real owner shape has manageSecret=true
    await screen.findByText(row.name);
    fireEvent.click(screen.getByRole('button', { name: `Recent runs for ${row.name}` }));
    expect(await screen.findByText('Signing secret')).toBeInTheDocument();
  });
  it('says next to the signing secret that saving one turns checks on', async () => {
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [{ ...row, schedule: null, webhook: { kind: 'webhook', path: '/member' } }], unreadable: [] });
    show(); await screen.findByText(row.name);
    fireEvent.click(screen.getByRole('button', { name: `Recent runs for ${row.name}` }));
    await screen.findByText('Signing secret');
    expect(screen.getByText(/Paste the signing secret from the other app’s webhook settings/)).toHaveTextContent('Without a secret, updates aren’t checked.');
    expect(screen.queryByText(/set up to always check signatures/)).not.toBeInTheDocument();
  });
  // A setting saved before TASK-1026 is ignored (TASK-1027): only a saved secret turns checks on.
  const legacyScheduled = { ...row, schedule: { kind: 'interval' as const, every: '1h' }, webhook: { kind: 'webhook' as const, path: '/member', hmac: { app: 'stripe' as const } } };
  it.each([
    ['scheduled', legacyScheduled],
    ['app-only', { ...legacyScheduled, schedule: null }],
  ])('shows a %s routine saved with a signature setting the same help as any routine (TASK-1027)', async (_name, legacy) => {
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [legacy], unreadable: [] });
    show(); await screen.findByText(row.name);
    fireEvent.click(screen.getByRole('button', { name: `Recent runs for ${row.name}` }));
    await screen.findByText('Signing secret');
    expect(screen.getByText(/Without a secret, updates aren’t checked/)).toBeVisible();
    expect(screen.queryByText(/always check signatures/)).not.toBeInTheDocument();
    expect(screen.queryByText(/To stop checking/)).not.toBeInTheDocument();
  });
  it('sends enable/delete revision checks with retry-stable IDs', async () => {
    vi.mocked(routineApi.remove)
      .mockRejectedValueOnce(new RoutineApiError(0))
      .mockResolvedValue({ deleted: true, cleanupPending: false });
    show();
    await screen.findByText(row.name);
    fireEvent.click(
      screen.getByRole('button', { name: `Recent runs for ${row.name}` }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete routine' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await screen.findByText('Routine management is temporarily unavailable.');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(routineApi.remove).toHaveBeenCalledTimes(2));
    expect(vi.mocked(routineApi.remove).mock.calls[0]).toEqual(
      vi.mocked(routineApi.remove).mock.calls[1],
    );
    expect(routineApi.remove).toHaveBeenCalledWith({
      agentId: 'a',
      routineId: row.routineId,
      expectedRevision: row.revision,
      requestId: expect.any(String),
    });
  });
  it('retries an unconfirmed enable change with its original revision even after refresh', async () => {
    vi.mocked(routineApi.update)
      .mockRejectedValueOnce(new RoutineApiError(0))
      .mockResolvedValue(row);
    show();
    await screen.findByText(row.name);
    fireEvent.click(screen.getByRole('switch'));
    await screen.findByText('Routine management is temporarily unavailable.');
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [
      { ...row, revision: 'new-revision', enabled: !row.enabled },
    ], unreadable: [] });
    const readError = screen.getByText('Routine management is temporarily unavailable.').closest('[role="alert"]') as HTMLElement;
    fireEvent.click(within(readError).getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(routineApi.list).toHaveBeenCalledTimes(2));
    const unconfirmed = screen.getByText(/We couldn’t confirm this change/).closest('[role="status"]') as HTMLElement;
    fireEvent.click(within(unconfirmed).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(routineApi.update).toHaveBeenCalledTimes(2));
    expect(vi.mocked(routineApi.update).mock.calls[1]).toEqual(
      vi.mocked(routineApi.update).mock.calls[0],
    );
  });
  it('preserves a pending/lost fire across attempted collapse and deferred refresh until exact retry reconciles', async () => {
    let lose!: (error: Error) => void;
    let reconcile!: (value: { status: 'ok' }) => void;
    vi.mocked(routineApi.fireNow)
      .mockImplementationOnce(() => new Promise((_resolve, reject) => {
        lose = reject;
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        reconcile = resolve;
      }));
    const fired = vi.fn();
    const view = render(
      <RoutinesList agentId="a" agentName="Caveman" onFired={fired} />,
    );
    await screen.findByText(row.name);
    const disclosure = () =>
      screen.getByRole('button', { name: `Recent runs for ${row.name}` });
    fireEvent.click(disclosure());
    fireEvent.click(screen.getByRole('button', { name: 'Fire now' }));
    fireEvent.click(disclosure());
    fireEvent.click(disclosure());
    expect(disclosure()).toBeDisabled();
    expect(disclosure()).toHaveAttribute('aria-expanded', 'true');
    // Fire now keeps its name while it starts the run, and swallows presses.
    expect(screen.getByRole('button', { name: 'Fire now' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: 'Fire now' })).toHaveAttribute('aria-disabled', 'true');
    expect(routineApi.fireNow).toHaveBeenCalledTimes(1);
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [{ ...row, revision: 'new-revision' }], unreadable: [] });
    view.rerender(<RoutinesList agentId="a" agentName="Caveman" refreshKey={1} onFired={fired} />);
    expect(routineApi.list).toHaveBeenCalledTimes(1);
    await act(async () => lose(new RoutineApiError(0)));
    await screen.findByText('Routine management is temporarily unavailable.');
    fireEvent.click(disclosure());
    fireEvent.click(disclosure());
    view.rerender(<RoutinesList agentId="a" agentName="Caveman" refreshKey={2} onFired={fired} />);
    expect(routineApi.list).toHaveBeenCalledTimes(1);
    expect(disclosure()).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Fire now' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fire now' }));
    expect(routineApi.fireNow).toHaveBeenCalledTimes(2);
    expect(vi.mocked(routineApi.fireNow).mock.calls[1]).toEqual(
      vi.mocked(routineApi.fireNow).mock.calls[0],
    );
    expect(routineApi.fireNow).toHaveBeenLastCalledWith({
      agentId: 'a',
      routineId: row.routineId,
      expectedRevision: row.revision,
      requestId: expect.any(String),
    });
    await act(async () => reconcile({ status: 'ok' }));
    await waitFor(() => expect(routineApi.list).toHaveBeenCalledTimes(2));
    await screen.findByText(row.name);
    expect(fired).toHaveBeenCalledTimes(1);
    expect(disclosure()).toBeEnabled();
    fireEvent.click(disclosure());
    expect(disclosure()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(disclosure());
    expect(disclosure()).toHaveAttribute('aria-expanded', 'true');
  });
  it('does not show failed list reads as an empty list', async () => {
    vi.mocked(routineApi.list).mockRejectedValue(new Error('private'));
    show();
    expect(await screen.findByText('We couldn’t load routines.')).toBeVisible();
    expect(screen.queryByText('No routines yet')).not.toBeInTheDocument();
  });
  it('renders model-authored names as text', async () => {
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [
      { ...row, name: '<img src=x onerror=evil()>' },
    ], unreadable: [] });
    show();
    expect(await screen.findByText('<img src=x onerror=evil()>')).toBeVisible();
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('a routine that can’t be read (TASK-913)', () => {
  const broken = { agentId: 'a', routineId: 'rtn_broken', revision: 'rev_broken', name: 'Broken one', origin: 'authored' as const, canDelete: true };
  const oneSentence = 'We can’t read this routine anymore, so it isn’t running.';
  it('shows a routine that can’t be read, and deletes it with its own revision (TASK-913)', async () => {
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [row], unreadable: [broken] });
    vi.mocked(routineApi.remove).mockResolvedValue({ deleted: true, cleanupPending: false });
    show();
    expect(await screen.findByText('Broken one')).toBeVisible();
    expect(screen.getByText(`${oneSentence} Delete it and set it up again.`)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Delete routine Broken one' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(routineApi.remove).toHaveBeenCalledWith({ agentId: 'a', routineId: 'rtn_broken', expectedRevision: 'rev_broken', requestId: expect.any(String) }));
  });
  it('shows a routine that can’t be read without Delete when the person can’t stop it, and names an untitled one', async () => {
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [], unreadable: [{ ...broken, name: '', canDelete: false }] });
    show();
    expect(await screen.findByText('Untitled routine')).toBeVisible();
    expect(screen.getByText(oneSentence)).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Delete routine/ })).not.toBeInTheDocument();
    expect(screen.queryByText('No routines yet')).not.toBeInTheDocument();
  });
  it('keeps a routine that can’t be read to its own list', async () => {
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [row], unreadable: [{ ...broken, routineId: 'default:x', name: 'Default one', origin: 'default' }] });
    show();
    await screen.findByText(row.name);
    expect(screen.queryByText('Default one')).not.toBeInTheDocument();
  });
});
describe('the editors are pages (S6b-3a)', () => {
  beforeEach(() => window.history.replaceState(null, '', '/workspace/settings/routines'));
  // The row's Delete routine goes with the row, so focus parks on the list's New routine.
  it('after a delete, focus lands on New routine', async () => {
    vi.mocked(routineApi.remove).mockResolvedValue({ deleted: true, cleanupPending: false });
    show();
    await screen.findByText(row.name);
    fireEvent.click(screen.getByRole('button', { name: `Recent runs for ${row.name}` }));
    const trigger = await screen.findByRole('button', { name: 'Delete routine' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog');
    vi.mocked(routineApi.list).mockResolvedValue({ routines: [], unreadable: [] });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText(row.name)).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', { name: 'New routine' })).toHaveFocus());
  });
  // focusFirst skips a New routine that cannot take focus, so the page's own intro line is the fallback.
  it('deleting the last routine while New routine is disabled lands focus on the intro line', async () => {
    vi.mocked(routineApi.remove).mockResolvedValue({ deleted: true, cleanupPending: false });
    show();
    await screen.findByText(row.name);
    fireEvent.click(screen.getByRole('button', { name: `Recent runs for ${row.name}` }));
    const trigger = await screen.findByRole('button', { name: 'Delete routine' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog');
    // The re-read after the delete runs once the page has settled; disable New routine in the DOM there. React keeps
    // its own prop (enabled), so nothing re-enables it before focus is parked.
    vi.mocked(routineApi.list).mockImplementation(async () => {
      (screen.getByRole('button', { name: 'New routine', hidden: true }) as HTMLButtonElement).disabled = true;
      return { routines: [], unreadable: [] };
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText(row.name)).toBeNull());
    await waitFor(() => expect(screen.getByText('Work that runs when its trigger fires.')).toHaveFocus());
  });
  it('the pencil opens the routine’s edit page, remembering the list', async () => {
    show();
    await screen.findByText(row.name);
    fireEvent.click(screen.getByRole('button', { name: `Edit ${row.name}` }));
    expect(window.location.pathname).toBe('/workspace/settings/routines/agents/a/opaque-r1/edit');
    expect(readReturnTo(knownAppPath)).toBe('/workspace/settings/routines');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('New routine opens the agent’s new page, remembering the list', async () => {
    show();
    await screen.findByText(row.name);
    fireEvent.click(screen.getByRole('button', { name: 'New routine' }));
    expect(window.location.pathname).toBe('/workspace/settings/routines/agents/a/new');
    expect(readReturnTo(knownAppPath)).toBe('/workspace/settings/routines');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
