import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { RoutineEditor, DefaultRoutineEditor } from '../RoutineEditor';
import { routineApi, RoutineApiError } from '@/lib/routines';
import { routineFixture as row } from './routine-fixture';
import { editableDefinition, type RoutineView } from '@ax/routines-contract';
vi.mock('@/lib/routines', async (original) => ({
  ...(await original<typeof import('@/lib/routines')>()),
  routineApi: {
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    getReceiver: vi.fn(),
    getTaskReceiver: vi.fn(),
    replaceTaskReceiver: vi.fn(),
    getReceiverAccess: vi.fn(),
  },
}));
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(routineApi.get).mockResolvedValue(row);
  vi.mocked(routineApi.getTaskReceiver).mockResolvedValue({ url: '/webhooks/test-receiver', version: 'a'.repeat(64), legacyActive: false });
  vi.mocked(routineApi.create).mockResolvedValue(row);
  vi.mocked(routineApi.update).mockResolvedValue(row);
  vi.mocked(routineApi.getReceiverAccess).mockResolvedValue({ allowed: true });
  vi.mocked(routineApi.getReceiver).mockResolvedValue({
    url: '/webhooks/test-receiver',
  });
});
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
// "Interval" also names a Schedule radio; the text box is the one to type in.
function fillInterval(value: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Interval' }), { target: { value } });
}
function edit() {
  render(
    <RoutineEditor
      mode="edit"
      agentId="a"
      agentName="Caveman"
      routine={row}
      onSaved={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
}

it('uses UTC when the browser reports an unusable default time zone', async () => {
  const options = new Intl.DateTimeFormat().resolvedOptions();
  const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...options, timeZone: 'Etc/Unknown' });
  try {
    render(<RoutineEditor mode="create" agentId="a" agentName="Caveman" onSaved={vi.fn()} onCancel={vi.fn()} />);
    fill('Name', 'Weekly report');
    fill('What should Caveman do?', 'Prepare the weekly report.');
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(routineApi.create).toHaveBeenCalledOnce());
    expect(vi.mocked(routineApi.create).mock.calls[0]![0].definition.schedule).toMatchObject({ kind: 'cron', tz: 'UTC' });
  } finally { zone.mockRestore(); cleanup(); }
});
it('while it saves, Save keeps its name and says it is busy, and Cancel waits', async () => {
  let finish!: (value: RoutineView) => void;
  vi.mocked(routineApi.create).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const saved = vi.fn();
  render(<RoutineEditor mode="create" agentId="a" agentName="Caveman" onSaved={saved} onCancel={vi.fn()} />);
  fill('Name', 'Weekly report');
  fill('What should Caveman do?', 'Prepare the weekly report.');
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Create' })).toHaveAttribute('aria-busy', 'true'));
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  finish(row);
  await waitFor(() => expect(saved).toHaveBeenCalledWith(row));
});
describe('structured routine form', () => {
  describe('shared Tasks form (PR4)', () => {
    const KIND_NAMES = { 'stay-on-top': 'Stay on top', 'get-done': 'Get done', repeat: 'Repeat' } as const;
    it.each(['stay-on-top', 'get-done', 'repeat'] as const)('creates %s through the same human form and returns the saved ID', async kind => {
      const saved = vi.fn();
      render(<RoutineEditor taskMode mode="create" agentId="a" agentName="Caveman" onSaved={saved} onCancel={vi.fn()} />);
      fireEvent.click(screen.getByRole('radio', { name: KIND_NAMES[kind] }));
      fill('Name', 'Useful work'); fill('What should Caveman do?', 'Do the useful work.');
      if (kind !== 'repeat') {
        fill('Going well when', 'The work is in good shape.');
        expect(screen.getByRole('button', { name: 'App updates: Off' })).toBeVisible();
      }
      fireEvent.click(screen.getByRole('button', { name: 'Start task' }));
      await waitFor(() => expect(routineApi.create).toHaveBeenCalledTimes(1));
      expect(vi.mocked(routineApi.create).mock.calls[0]![0].definition).toMatchObject({ kind, name: 'Useful work' });
      expect(saved).toHaveBeenCalledWith(row);
    });
    it('keeps cron and time zones under More options and refuses the kind-specific interval floor', async () => {
      render(<RoutineEditor taskMode mode="create" agentId="a" agentName="Caveman" onSaved={vi.fn()} onCancel={vi.fn()} />);
      fill('Name', 'Useful work'); fill('What should Caveman do?', 'Do it.'); fill('Going well when', 'All done.');
      expect(screen.queryByRole('radio', { name: 'Custom schedule' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'More options' }));
      expect(screen.getByRole('radio', { name: 'Custom schedule' })).toBeVisible();
      fillInterval('14m');
      const start = screen.getByRole('button', { name: 'Start task' });
      expect(start).toBeEnabled();
      fireEvent.click(start);
      expect(await screen.findByText('Check-ins need to be at least 15 minutes apart.')).toBeVisible();
      expect(routineApi.create).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('radio', { name: 'Repeat' }));
      fillInterval('59s');
      fireEvent.click(start);
      expect(await screen.findByText(/at least a minute apart/)).toBeVisible();
      expect(routineApi.create).not.toHaveBeenCalled();
      fillInterval('60s');
      fireEvent.click(start);
      await waitFor(() => expect(routineApi.create).toHaveBeenCalledTimes(1));
      expect(vi.mocked(routineApi.create).mock.calls[0]![0].definition.schedule).toStrictEqual({ kind: 'interval', every: '60s' });
    });
    it('warns about changing a Done task kind without accidentally enabling it', async () => {
      const done = { ...row, kind: 'get-done' as const, goodWhen: 'All done.', enabled: false, done: { at: '2026-10-26T12:00:00Z' } };
      vi.mocked(routineApi.get).mockResolvedValue(done);
      render(<RoutineEditor taskMode mode="edit" agentId="a" agentName="Caveman" routine={done} onSaved={vi.fn()} onCancel={vi.fn()} />);
      await screen.findByDisplayValue(row.name);
      fireEvent.click(screen.getByRole('radio', { name: 'Repeat' }));
      // R9: by the kind radio as a warning Notice, and Save's description.
      expect(screen.getAllByRole('status').filter((n) => /Switching kinds starts this task over/.test(n.textContent ?? ''))).toHaveLength(1);
      expect(screen.getByRole('button', { name: 'Save' })).toHaveAccessibleDescription(/Switching kinds starts this task over/);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(routineApi.update).toHaveBeenCalledTimes(1));
      expect(vi.mocked(routineApi.update).mock.calls[0]![0].patch).toMatchObject({ kind: 'repeat' });
      expect(vi.mocked(routineApi.update).mock.calls[0]![0].patch).not.toHaveProperty('enabled');
    });
  });
  describe('selected active days (TASK-924)', () => {
    async function hours(start = '09:00', end = '17:00') {
      vi.mocked(routineApi.get).mockResolvedValue({ ...row, activeHours: { start, end, tz: 'UTC' } });
      edit();
      await screen.findByDisplayValue(row.name);
      fireEvent.click(screen.getByRole('button', { name: 'Optional settings' }));
    }
    it('shows omitted days as seven selected days while preserving omission on a time-only save', async () => {
      await hours();
      for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']) {
        expect(screen.getByRole('button', { name: day })).toHaveAttribute('aria-pressed', 'true');
      }
      fill('Start', '10:00');
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(routineApi.update).toHaveBeenCalledTimes(1));
      expect(vi.mocked(routineApi.update).mock.calls[0]![0].patch.activeHours).toStrictEqual({ start: '10:00', end: '17:00', tz: 'UTC' });
    });
    it('preserves legacy omitted days in the shared Tasks editor on an unrelated Save', async () => {
      vi.mocked(routineApi.get).mockResolvedValue({...row,activeHours:{start:'09:00',end:'17:00',tz:'UTC'}});
      render(<RoutineEditor taskMode mode="edit" agentId="a" agentName="Caveman" routine={row} onSaved={vi.fn()} onCancel={vi.fn()}/>);
      await screen.findByDisplayValue(row.name);
      fill('Name','Renamed task');
      fireEvent.click(screen.getByRole('button',{name:/^Active hours: Every day 9am–5pm$/}));
      for(const day of ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday']) expect(screen.getByRole('button',{name:day})).toHaveAttribute('aria-pressed','true');
      fireEvent.click(screen.getByRole('button',{name:'Save'}));
      await waitFor(()=>expect(routineApi.update).toHaveBeenCalledOnce());
      expect(vi.mocked(routineApi.update).mock.calls[0]![0].patch).not.toHaveProperty('activeHours');
    });
    it('saves weekdays in canonical order', async () => {
      await hours();
      fireEvent.click(screen.getByRole('button', { name: 'Sunday' }));
      fireEvent.click(screen.getByRole('button', { name: 'Saturday' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(routineApi.update).toHaveBeenCalledTimes(1));
      expect(vi.mocked(routineApi.update).mock.calls[0]![0].patch.activeHours).toStrictEqual({ start: '09:00', end: '17:00', tz: 'UTC', days: ['mon', 'tue', 'wed', 'thu', 'fri'] });
    });
    it('keeps an empty selection editable but refuses its real submit with an accessible error', async () => {
      await hours();
      for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']) fireEvent.click(screen.getByRole('button', { name: day }));
      // The Fieldset names the days, and its error describes them; the day buttons' own group is invalid.
      // The Fieldset comes first; the day buttons' own group (inside it) carries the same name.
      const days = screen.getAllByRole('group', { name: 'Active days' })[0]!;
      expect(days).toHaveAccessibleDescription(expect.stringContaining('Choose at least one active day.'));
      expect(within(days).getByRole('group')).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByRole('alert')).toHaveTextContent('Choose at least one active day.');
      const save = screen.getByRole('button', { name: 'Save' });
      expect(save).toBeDisabled();
      fireEvent.submit(save.closest('form')!);
      expect(routineApi.update).not.toHaveBeenCalled();
    });
    it('refuses equal times on the real submit rather than saving a window that never runs', async () => {
      await hours();
      fill('End', '09:00');
      const save = screen.getByRole('button', { name: 'Save' });
      expect(save).toBeDisabled();
      expect(screen.getByText('Choose different start and end times for active hours.')).toBeVisible();
      fireEvent.submit(save.closest('form')!);
      expect(routineApi.update).not.toHaveBeenCalled();
    });
    it('explains overnight start-day selection and preserves independent methods when clearing hours', async () => {
      vi.mocked(routineApi.get).mockResolvedValue({ ...row, webhook: { kind: 'webhook', path: '/updates' }, activeHours: { start: '22:00', end: '06:00', tz: 'UTC', days: ['mon'] } });
      edit();
      await screen.findByDisplayValue(row.name);
      fireEvent.click(screen.getByRole('button', { name: 'Optional settings' }));
      expect(screen.getByText(/Selected days name when the window starts/)).toBeVisible();
      expect(screen.getByText(/Overnight hours continue into the next morning/)).toBeVisible();
      fireEvent.click(screen.getByRole('switch', { name: 'Active hours' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(routineApi.update).toHaveBeenCalledTimes(1));
      expect(vi.mocked(routineApi.update).mock.calls[0]![0].patch).toStrictEqual({ activeHours: null });
    });
  });
  it('creates canonical definitions with Enabled and multiline prompts, without filename or markdown controls', async () => {
    const saved = vi.fn();
    render(
      <RoutineEditor
        mode="create"
        agentId="a"
        agentName="Caveman"
        onSaved={saved}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Create' }),
    ).toBeDisabled();
    fill('Name', 'Human readable name');
    fill('Description', 'Description');
    fill('What should Caveman do?', 'line one\nline two');
    fireEvent.click(screen.getByRole('switch', { name: 'Enabled' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(routineApi.create).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'a',
          requestId: expect.any(String),
          definition: expect.objectContaining({
            name: 'Human readable name',
            enabled: false,
            promptBody: 'line one\nline two',
          }),
        }),
      ),
    );
    expect(
      screen.queryByLabelText(/filename|raw routine|markdown/i),
    ).not.toBeInTheDocument();
    expect(saved).toHaveBeenCalledTimes(1);
  });
  describe('a stay-on-top task (TASK-906)', () => {
    const task = {
      ...row,
      kind: 'stay-on-top' as const,
      goodWhen: 'Inbox at zero.',
      schedule: { kind: 'interval' as const, every: '1h' },
    };
    beforeEach(() => {
      vi.mocked(routineApi.get).mockResolvedValue(task);
    });
    it("keeps a task's kind and goodWhen when Settings edits its instructions (TASK-906)", async () => {
      edit();
      await screen.findByDisplayValue(row.name);
      fill('What should Caveman do?', 'Answer the easy ones.');
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(routineApi.update).toHaveBeenCalledWith({
          agentId: 'a',
          routineId: task.routineId,
          requestId: expect.any(String),
          expectedRevision: task.revision,
          patch: { promptBody: 'Answer the easy ones.' },
        }),
      );
    });
    it('explains the check-in floor and blocks Save for a task under 15 minutes', async () => {
      edit();
      await screen.findByDisplayValue(row.name);
      fillInterval('5m');
      expect(
        screen.getByText('Check-ins need to be at least 15 minutes apart.'),
      ).toBeVisible();
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });
    it('keeps the safety schedule enabled while offering app updates', async () => {
      edit();
      await screen.findByDisplayValue(row.name);
      expect(screen.getByRole('checkbox', { name: 'On a schedule' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'On a schedule' })).toBeDisabled();
      expect(screen.getByRole('checkbox', { name: 'When another app sends an update' })).not.toBeChecked();
    });
  });
  describe("a task's Going well when (TASK-953)", () => {
    const task = {
      ...row,
      kind: 'get-done' as const,
      goodWhen: 'Every article is on the new site.',
    };
    async function editTask(view: RoutineView = task) {
      vi.mocked(routineApi.get).mockResolvedValue(view);
      render(
        <RoutineEditor
          mode="edit"
          agentId="a"
          agentName="Caveman"
          routine={view}
          onSaved={vi.fn()}
          onCancel={vi.fn()}
        />,
      );
      await screen.findByDisplayValue(view.goodWhen ?? '');
    }
    it('shows Going well when for a task, filled in, after what the agent should do, and names its kind', async () => {
      await editTask();
      const field = screen.getByLabelText('Going well when');
      expect(field.tagName).toBe('TEXTAREA');
      expect(field).toHaveAttribute('rows', '2');
      const prompt = screen.getByLabelText('What should Caveman do?');
      expect(
        prompt.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(screen.getByText('Get something done')).toBeVisible();
      cleanup();
      await editTask({ ...task, kind: 'stay-on-top' });
      expect(screen.getByText('Stay on top of something')).toBeVisible();
    });
    it('shows neither for a repeat routine, or when creating one', () => {
      edit();
      expect(screen.queryByLabelText('Going well when')).not.toBeInTheDocument();
      expect(screen.queryByText('Get something done')).not.toBeInTheDocument();
      expect(screen.queryByText('Stay on top of something')).not.toBeInTheDocument();
      cleanup();
      render(
        <RoutineEditor
          mode="create"
          agentId="a"
          agentName="Caveman"
          onSaved={vi.fn()}
          onCancel={vi.fn()}
        />,
      );
      expect(screen.queryByLabelText('Going well when')).not.toBeInTheDocument();
      expect(screen.queryByText('Get something done')).not.toBeInTheDocument();
      expect(screen.queryByText('Stay on top of something')).not.toBeInTheDocument();
    });
    it('saves Going well when only when it changed', async () => {
      await editTask();
      // Nothing changed, so there is no save bar yet.
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
      fill('Going well when', 'Every article is live.');
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(routineApi.update).toHaveBeenCalledTimes(1));
      expect(vi.mocked(routineApi.update).mock.calls[0]?.[0].patch).toStrictEqual({
        goodWhen: 'Every article is live.',
      });
    });
    it('an emptied Going well when shows the contract’s own message, marks the field, and keeps Save off', async () => {
      await editTask();
      fill('Going well when', '');
      expect(screen.getByRole('status')).toHaveTextContent(
        'Say how we’ll know this task is going well.',
      );
      expect(screen.getByLabelText('Going well when')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(routineApi.update).not.toHaveBeenCalled();
    });
  });
  it('fresh-reads edits and sends only changed fields, including nullable clears and complete nested replacements', async () => {
    vi.mocked(routineApi.get).mockResolvedValue({
      ...row,
      silenceToken: 'quiet',
      activeHours: { start: '09:00', end: '17:00', tz: 'UTC' },
    });
    edit();
    await screen.findByDisplayValue(row.name);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Optional settings' }));
    fill('Silence token', '');
    fireEvent.click(screen.getByRole('switch', { name: 'Active hours' }));
    fillInterval('2h');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(routineApi.update).toHaveBeenCalledWith({
        agentId: 'a',
        routineId: row.routineId,
        expectedRevision: row.revision,
        requestId: expect.any(String),
        patch: {
          silenceToken: null,
          activeHours: null,
          schedule: { kind: 'interval', every: '2h' },
        },
      }),
    );
  });
  it('keeps conflict input and offers explicit reload', async () => {
    vi.mocked(routineApi.update).mockRejectedValue(
      new RoutineApiError(409, 'revision-conflict'),
    );
    edit();
    await screen.findByDisplayValue(row.name);
    fill('Name', 'My draft');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText(
        'This routine changed. Refresh it before saving.',
      ),
    ).toBeVisible();
    expect(screen.getByLabelText('Name')).toHaveValue('My draft');
    expect(
      screen.getByRole('button', { name: 'Reload and discard my changes' }),
    ).toBeVisible();
  });
  // R8: Discard after a save we couldn't confirm reads the routine again instead of putting back the old values.
  it('Discard after an unconfirmed save reads the routine again and shows what it fetched', async () => {
    vi.mocked(routineApi.update).mockRejectedValueOnce(new RoutineApiError(0));
    edit();
    await screen.findByDisplayValue(row.name);
    fill('Name', 'Retry draft');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('We couldn’t confirm the result. Save sends the same change again.');
    vi.mocked(routineApi.get).mockResolvedValue({ ...row, name: 'Retry draft', revision: 'opaque-v2' });
    const reads = vi.mocked(routineApi.get).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(routineApi.get).toHaveBeenCalledTimes(reads + 1));
    expect(await screen.findByDisplayValue('Retry draft')).toBeVisible();
    expect(screen.getByLabelText('Name')).not.toBeDisabled();
    expect(screen.queryByText('We couldn’t confirm the result. Save sends the same change again.')).toBeNull();
  });
  it('retains one exact logical operation for transport retries and guards double-clicks', async () => {
    vi.mocked(routineApi.update)
      .mockRejectedValueOnce(new RoutineApiError(0))
      .mockResolvedValue(row);
    edit();
    await screen.findByDisplayValue(row.name);
    fill('Name', 'Retry draft');
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    // The save bar's Save is the retry: its notice says Save sends the same change again.
    await screen.findByText('We couldn’t confirm the result. Save sends the same change again.');
    expect(routineApi.update).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Name')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(routineApi.update).toHaveBeenCalledTimes(2));
    expect(vi.mocked(routineApi.update).mock.calls[0]).toEqual(
      vi.mocked(routineApi.update).mock.calls[1],
    );
  });
  // TASK-1035. Settings marks the field a refusal names. A retry is a new save, so while it is in
  // flight no refusal is current and the mark goes with the message (TaskForm's #1115 twin).
  it('drops a refused field’s mark while the retry is saving', async () => {
    vi.mocked(routineApi.update)
      .mockRejectedValueOnce(new RoutineApiError(400, 'validation', 'name'))
      .mockReturnValueOnce(new Promise(() => {}));
    edit();
    await screen.findByDisplayValue(row.name);
    fill('Name', 'Renamed');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const name = screen.getByLabelText('Name');
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(routineApi.update).toHaveBeenCalledTimes(2));
    expect(name).not.toHaveAttribute('aria-invalid');
  });
  it('edits webhook events, HMAC, quiet fields and conversation; disables active hours and derives an inactive absolute URL', async () => {
    render(
      <RoutineEditor
        mode="create"
        agentId="a"
        agentName="Caveman"
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fill('Name', 'Webhook');
    fireEvent.click(screen.getByRole('checkbox', { name: 'When another app sends an update' }));
    expect(screen.getByRole('checkbox', { name: 'When another app sends an update' })).toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'On a schedule' }));
    expect(screen.getByRole('checkbox', { name: 'On a schedule' })).not.toBeChecked();
    fill('Webhook path', '/changed');
    expect(screen.queryByLabelText('Webhook URL')).not.toBeInTheDocument();
    expect(screen.getByText('Save this task to get its own webhook address.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Optional settings' }));
    expect(screen.getByRole('switch', { name: 'Active hours' })).toBeDisabled();
    fill('Events (comma-separated)', 'push, update');
    fill('Silence token', 'quiet');
    fill('Maximum quiet response characters', '100');
    fireEvent.click(screen.getByRole('radio', { name: 'One ongoing thread' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(routineApi.create).toHaveBeenCalledWith(
        expect.objectContaining({
          definition: expect.objectContaining({
            schedule: null,
            webhook: {
              kind: 'webhook',
              path: '/changed',
              events: ['push', 'update'],
            },
            activeHours: null,
            conversation: 'shared',
            silenceToken: 'quiet',
            silenceMaxChars: 100,
          }),
        }),
      ),
    );
  });
  it('retains event separators during typing, deleting and editing before canonical submit', async () => {
    render(<RoutineEditor mode="create" agentId="a" agentName="Caveman" onSaved={vi.fn()} onCancel={vi.fn()} />);
    fill('Name', 'Events');
    fill('What should Caveman do?', 'Handle events');
    fireEvent.click(screen.getByRole('checkbox', { name: 'When another app sends an update' }));
    const input = screen.getByLabelText('Events (comma-separated)') as HTMLInputElement;
    for (const character of 'push, update') {
      fireEvent.change(input, { target: { value: input.value + character } });
    }
    expect(input).toHaveValue('push, update');
    fireEvent.change(input, { target: { value: input.value.replace(',', '') } });
    expect(input).toHaveValue('push update');
    fireEvent.change(input, { target: { value: input.value.replace(' ', ', ') } });
    expect(input).toHaveValue('push, update');
    for (const character of ', ') {
      fireEvent.change(input, { target: { value: input.value + character } });
    }
    expect(input).toHaveValue('push, update, ');
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(routineApi.create).toHaveBeenCalledWith(
      expect.objectContaining({ definition: expect.objectContaining({
        webhook: { kind: 'webhook', path: '/project-updates', events: ['push', 'update'] },
      }) }),
    ));
  });
  it('says where the signing secret goes once app updates are on', async () => {
    render(<RoutineEditor mode="create" agentId="a" agentName="Caveman" onSaved={vi.fn()} onCancel={vi.fn()} />);
    // Optional ("if"), and points at the list, where the row shows once the routine is opened.
    const hint = 'If the app signs its updates, open the routine in the list after saving and paste its signing secret there.';
    expect(screen.queryByText(hint)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'When another app sends an update' }));
    expect(screen.getByText(hint)).toBeVisible();
  });
  it('keeps a new task address inactive until it is saved', async () => {
    vi.mocked(routineApi.getReceiver).mockRejectedValue(
      new RoutineApiError(404),
    );
    render(
      <RoutineEditor
        mode="create"
        agentId="a"
        agentName="Caveman"
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'When another app sends an update' }));
    expect(
      await screen.findByText(
        'Save this task to get its own webhook address.',
      ),
    ).toBeVisible();
    expect(screen.queryByLabelText('Webhook URL')).not.toBeInTheDocument();
  });
  it('default mode remains interval-only and keeps an existing disabled catalog entry disabled', async () => {
    const save = vi.fn().mockResolvedValue({});
    render(
      <DefaultRoutineEditor
        initial={{ ...editableDefinition(row), enabled: false }}
        onSave={save}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole('radio', { name: 'Schedule' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('radio', { name: 'Webhook' }),
    ).not.toBeInTheDocument();
    fill('Description', 'Updated');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: false, description: 'Updated' }),
      ),
    );
  });
  it('shows unavailable edit read without silently falling back to the stale list row', async () => {
    vi.mocked(routineApi.get).mockRejectedValue(new RoutineApiError(503));
    edit();
    expect(
      await screen.findByText(/We couldn’t load this routine/),
    ).toBeVisible();
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
  });
});

// TASK-1037. Settings saves the same draft through the same write as the Tasks form, so the same changes
// cancel a saved routine's waiting app updates, and it says so by Save too. It has no kind control.
describe('waiting app updates (TASK-1037)', () => {
  const NOTICE = 'Saving these changes cancels any app updates still waiting to run.';
  const withUpdates: RoutineView = { ...row, webhook: { kind: 'webhook', path: '/updates' } };
  async function editRoutine(view: RoutineView) {
    vi.mocked(routineApi.get).mockResolvedValue(view);
    edit();
    await screen.findByDisplayValue(row.name);
  }
  it.each<[string, () => unknown]>([
    ['what it should do', () => fill('What should Caveman do?', 'Review updates differently.')],
    ['its conversation', () => fireEvent.click(screen.getByRole('radio', { name: 'One ongoing thread' }))],
    ['its app updates, turned off', () => fireEvent.click(screen.getByRole('checkbox', { name: 'When another app sends an update' }))],
  ])('says by Save that changing %s cancels a saved routine’s waiting app updates', async (_label, change) => {
    await editRoutine(withUpdates);
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    change();
    expect(screen.getByText(NOTICE)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAccessibleDescription(NOTICE);
  });
  it.each<[string, RoutineView, () => unknown]>([
    ['a name change', withUpdates, () => fill('Name', 'Renamed')],
    ['a pause', withUpdates, () => fireEvent.click(screen.getByRole('switch', { name: 'Enabled' }))],
    ['a prompt change on a routine without app updates', row, () => fill('What should Caveman do?', 'Review updates differently.')],
  ])('gives no save notice for %s', async (_label, view, change) => {
    await editRoutine(view);
    change();
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).not.toHaveAccessibleDescription(/still waiting/);
  });
});
