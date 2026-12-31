import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { RoutineView } from '@ax/routines-contract';
import { RoutineEditor } from '@/components/routines/RoutineEditor';
import { routineApi, RoutineApiError } from '@/lib/routines';
import { routineFixture } from '@/components/routines/__tests__/routine-fixture';
import { schedulePreset, scheduleChip, hoursChip } from '../task-form-helpers';

vi.mock('@/lib/routines', async original => ({
  ...(await original<typeof import('@/lib/routines')>()),
  routineApi: { get: vi.fn(), create: vi.fn(), update: vi.fn(), getTaskReceiver: vi.fn(), replaceTaskReceiver: vi.fn(), getReceiver: vi.fn(), getReceiverAccess: vi.fn() },
}));
const task: RoutineView = { ...routineFixture, kind: 'stay-on-top', goodWhen: 'Nothing waits.' };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(routineApi.create).mockResolvedValue(task);
  vi.mocked(routineApi.update).mockResolvedValue(task);
  vi.mocked(routineApi.getTaskReceiver).mockResolvedValue({ url: '/webhooks/r', version: 'a'.repeat(64), legacyActive: false });
});
function create() {
  const onCancel = vi.fn();
  render(<RoutineEditor taskMode mode="create" agentId="a" agentName="Caveman" onSaved={vi.fn()} onCancel={onCancel} />);
  return { onCancel };
}
async function edit(view: RoutineView) {
  vi.mocked(routineApi.get).mockResolvedValue(view);
  const onCancel = vi.fn();
  render(<RoutineEditor taskMode mode="edit" agentId="a" agentName="Caveman" routine={view} onSaved={vi.fn()} onCancel={onCancel} />);
  await screen.findByDisplayValue(view.name);
  return { onCancel };
}
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
// The Interval input, not the Schedule radio of the same name.
const intervalInput = () => screen.getByRole('textbox', { name: 'Interval' });
const start = () => fireEvent.click(screen.getByRole('button', { name: 'Start task' }));
// A native select: pick an option by its words, as a person does.
function choose(name: string, option: string) {
  const select = screen.getByRole('combobox', { name });
  fireEvent.change(select, { target: { value: (within(select).getByRole('option', { name: option }) as HTMLOptionElement).value } });
}
// The options a person can pick (the Select's disabled stand-in for "no choice" is not one).
const choices = (name: string) => (within(screen.getByRole('combobox', { name })).getAllByRole('option') as HTMLOptionElement[])
  .filter(option => !option.disabled).map(option => option.textContent);
// zod's built-ins and the contract's terse checks; none may reach the page.
const RAW = /String must contain|Expected|Required|Invalid|too_small|at least 1 character/;
// TASK-1037. The save notice: the save would change what a saved Repeat's waiting app updates were accepted under.
const SAVE_NOTICE = 'Saving these changes cancels any app updates still waiting to run.';

describe('task form validation', () => {
  it('shows a plain error under each missing field on submit, links it, and focuses the first', async () => {
    create();
    expect(screen.queryByText('Give it a name.')).not.toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Start task' });
    expect(button).toBeEnabled();
    start();
    const name = screen.getByLabelText('Name');
    expect(await screen.findByText('Give it a name.')).toBeVisible();
    expect(screen.getByText('Tell Caveman what to do.')).toBeVisible();
    expect(screen.getByText('Say how we’ll know this task is going well.')).toBeVisible();
    expect(name).toHaveAccessibleDescription('Give it a name.');
    // Both draw the danger outline from aria-invalid, as every package field does.
    for (const control of [name, screen.getByLabelText('What should Caveman do?')]) {
      expect(control).toHaveAttribute('aria-invalid', 'true');
    }
    expect(screen.getByLabelText('What should Caveman do?')).toHaveAccessibleDescription('Tell Caveman what to do.');
    await waitFor(() => expect(name).toHaveFocus());
    expect(document.body.textContent).not.toMatch(RAW);
    expect(routineApi.create).not.toHaveBeenCalled();

    fill('Name', 'Queue');
    expect(screen.queryByText('Give it a name.')).not.toBeInTheDocument();
    start();
    await waitFor(() => expect(screen.getByLabelText('What should Caveman do?')).toHaveFocus());
    fill('What should Caveman do?', 'Answer easy questions.');
    fill('Going well when', 'Nothing waits a day.');
    start();
    await waitFor(() => expect(routineApi.create).toHaveBeenCalledOnce());
  });

  it('opens More options and focuses a problem hidden there, in plain words', async () => {
    create();
    fill('Name', 'Queue'); fill('What should Caveman do?', 'Answer.'); fill('Going well when', 'Calm.');
    fireEvent.click(screen.getByRole('button', { name: 'App updates: Off' }));
    fireEvent.click(screen.getByRole('switch', { name: 'When another app sends an update' }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    // Closing hands focus back to the chip a tick later.
    await waitFor(() => expect(screen.getByRole('button', { name: /^App updates: On/ })).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fill('Address name', 'not a path');
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    expect(screen.queryByLabelText('Address name')).not.toBeInTheDocument();
    start();
    const address = await screen.findByLabelText('Address name');
    await waitFor(() => expect(address).toHaveFocus());
    expect(address).toHaveAccessibleDescription(expect.stringContaining('Use letters, numbers, dots, dashes and slashes'));
    expect(screen.getByRole('button', { name: 'More options' })).toHaveAttribute('aria-expanded', 'true');
    expect(document.body.textContent).not.toMatch(RAW);
    expect(routineApi.create).not.toHaveBeenCalled();
  });

  it('puts a chip’s problem under the chip row and focuses the chip', async () => {
    await edit({ ...task, activeHours: { start: '09:00', end: '17:00', tz: 'UTC' } });
    fireEvent.click(screen.getByRole('button', { name: 'Active hours: Every day 9am–5pm' }));
    fill('End', '09:00');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const chip = await screen.findByRole('button', { name: /^Active hours:/ });
    await waitFor(() => expect(chip).toHaveFocus());
    // aria-invalid isn't supported on buttons; the chip says it through its description.
    expect(chip).not.toHaveAttribute('aria-invalid');
    expect(chip).toHaveAccessibleDescription('Choose different start and end times for active hours.');
    fireEvent.click(chip);
    for (const edge of ['Start', 'End']) {
      expect(screen.getByLabelText(edge)).toHaveAccessibleDescription('Choose different start and end times for active hours.');
    }
    expect(routineApi.update).not.toHaveBeenCalled();
  });

  it('keeps focus on the first problem when a submit closes an open popover', async () => {
    create();
    fireEvent.click(screen.getByRole('button', { name: 'Active hours: Any time' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Only at certain hours' }));
    fireEvent.submit(screen.getByRole('button', { name: 'Start task' }).closest('form')!);
    const name = screen.getByLabelText('Name');
    await waitFor(() => expect(name).toHaveFocus());
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(name).toHaveFocus();
    expect(screen.queryByRole('switch', { name: 'Only at certain hours' })).not.toBeInTheDocument();
  });

  it('keeps a problem’s field on screen after the setting that showed it is cleared', async () => {
    create();
    fireEvent.click(screen.getByRole('radio', { name: 'Repeat' }));
    fill('Name', 'Digest'); fill('What should Caveman do?', 'Send it.');
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fill('Quiet word (optional)', 'QUIET');
    fill('Treat replies this short as quiet', '-5');
    fill('Quiet word (optional)', '');
    expect(screen.queryByLabelText('Treat replies this short as quiet')).not.toBeInTheDocument();
    start();
    const length = await screen.findByLabelText('Treat replies this short as quiet');
    await waitFor(() => expect(length).toHaveFocus());
    expect(length).toHaveAttribute('aria-invalid', 'true');
    expect(length).toHaveAccessibleDescription(expect.stringContaining('Use a whole number from 0 to 65,536.'));
    expect(routineApi.create).not.toHaveBeenCalled();
  });

  it('shows a task’s shared conversation where it can be fixed', async () => {
    await edit({ ...task, conversation: 'shared' });
    fill('What should Caveman do?', 'Changed.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const memory = await screen.findByRole('radiogroup', { name: 'Memory between runs' });
    expect(memory).toHaveAccessibleDescription('A task starts a fresh conversation for each check-in.');
    expect(memory).toHaveAttribute('aria-invalid', 'true');
    // A radio group's focus lands on its checked radio.
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Keep one running conversation' })).toHaveFocus());
    fireEvent.click(screen.getByRole('radio', { name: 'Start fresh each time' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(routineApi.update).toHaveBeenCalledOnce());
    expect(vi.mocked(routineApi.update).mock.calls[0]![0].patch).toStrictEqual({ promptBody: 'Changed.', conversation: 'per-fire' });
  });

  it('says a problem with no control of its own at the form, and focuses it', async () => {
    await edit({ ...routineFixture, goodWhen: 'Left over.' });
    fill('What should Caveman do?', 'Changed.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    // A danger notice: the alert itself takes focus.
    const problem = (await screen.findByText('Only a task can say when it’s going well.')).closest('[role="alert"]');
    expect(problem).not.toBeNull();
    await waitFor(() => expect(problem).toHaveFocus());
    expect(routineApi.update).not.toHaveBeenCalled();
  });

  it('links an empty day selection to its problem inside the hours popover', async () => {
    await edit({ ...task, activeHours: { start: '09:00', end: '17:00', tz: 'UTC' } });
    fireEvent.click(screen.getByRole('button', { name: 'Active hours: Every day 9am–5pm' }));
    for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']) fireEvent.click(screen.getByRole('button', { name: day }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Active hours:/ }));
    // The Fieldset names the days once and carries their help; the buttons' own group is unnamed and says what's wrong.
    const days = screen.getByRole('group', { name: 'Active days' });
    expect(days).toHaveAccessibleDescription('Days name when the window starts. Overnight hours continue into the next morning.');
    const buttons = within(days).getByRole('group');
    expect(buttons).toHaveAttribute('aria-invalid', 'true');
    expect(buttons).toHaveAccessibleDescription(expect.stringContaining('Choose at least one day.'));
  });

  it('says a custom schedule’s problem once, linked from both its inputs', async () => {
    await edit({ ...task, schedule: { kind: 'cron', expr: '0 9 * * 1-5', tz: 'UTC' } });
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fill('Cron expression', 'not a cron');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const words = /We couldn’t read that schedule/;
    await waitFor(() => expect(screen.getAllByText(words)).toHaveLength(1));
    expect(screen.getByLabelText('Cron expression')).toHaveAccessibleDescription(words);
    expect(screen.getByLabelText('Time zone')).toHaveAccessibleDescription(words);
  });

  it('shows a cron expression in the code font, where its spaces are as wide as its stars', async () => {
    await edit({ ...task, schedule: { kind: 'cron', expr: '0 8 * * 1-5', tz: 'UTC' } });
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    expect(screen.getByLabelText('Cron expression')).toHaveClass('ax-font-mono');
    expect(screen.getByLabelText('Time zone')).not.toHaveClass('ax-font-mono');
  });

  it('gives the Interval input and its help their own ids', () => {
    create();
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    const interval = intervalInput();
    expect(document.querySelectorAll(`[id="${interval.id}"]`)).toHaveLength(1);
    expect(interval).toHaveAccessibleDescription('A number and a unit: m for minutes, h for hours, d for days.');
  });

  it('names each kind by its word, shown beside its icon', () => {
    create();
    for (const word of ['Stay on top', 'Get done', 'Repeat']) {
      const item = screen.getByRole('radio', { name: word });
      expect(item.closest('label')).toHaveTextContent(word);
    }
  });

  it('names the kind radios by one hidden legend, with one tab stop', () => {
    create();
    const kinds = screen.getByRole('radiogroup', { name: 'Kind of task' });
    expect(kinds).toHaveAccessibleDescription('Keeps checking and fixing. Never finishes.');
    // The legend is the only copy of the words: it names the group.
    expect(screen.getAllByText('Kind of task')).toHaveLength(1);
    const names = within(kinds).getAllByRole('radio').map(radio => (radio as HTMLInputElement).name);
    expect(names).toHaveLength(3);
    expect(names[0]).not.toBe('');
    expect(new Set(names).size).toBe(1);
    expect(screen.getByRole('radio', { name: 'Stay on top' })).toBeChecked();
  });

  it('keeps Enter in a kind radio from submitting the form', () => {
    create();
    expect(fireEvent.keyDown(screen.getByRole('radio', { name: 'Get done' }), { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' })).toBe(true);
  });

  it('keeps Start task’s name while it saves, says it is busy, and sends once however often it is pressed', async () => {
    vi.mocked(routineApi.create).mockReturnValue(new Promise(() => {}));
    create();
    fill('Name', 'Queue'); fill('What should Caveman do?', 'Answer.'); fill('Going well when', 'Calm.');
    start();
    const button = await screen.findByRole('button', { name: 'Start task' });
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
    start();
    fireEvent.submit(button.closest('form')!);
    expect(routineApi.create).toHaveBeenCalledOnce();
  });

  it('keeps Save’s name while it saves, says it is busy, and sends once', async () => {
    vi.mocked(routineApi.update).mockReturnValue(new Promise(() => {}));
    await edit(task);
    fill('What should Caveman do?', 'Changed.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const button = screen.getByRole('button', { name: 'Save' });
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
    fireEvent.click(button);
    expect(routineApi.update).toHaveBeenCalledOnce();
  });

  // S6b-3a: on a page, Save is on the save bar, which shows only with changes; Enter in a field sends nothing either.
  it('has no Save while nothing has changed, and Enter in a field sends nothing and stays', async () => {
    const { onCancel } = await edit(task);
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
    expect(onCancel).not.toHaveBeenCalled();
    expect(routineApi.update).not.toHaveBeenCalled();
  });
});

describe('task form chips and presets', () => {
  it('names each chip with its current value', async () => {
    create();
    expect(screen.getByRole('button', { name: 'How often: Every hour' })).toHaveTextContent('Every hour');
    expect(screen.getByRole('button', { name: 'App updates: Off' })).toBeVisible();
    const hours = screen.getByRole('button', { name: 'Active hours: Any time' });
    fireEvent.click(hours);
    fireEvent.click(screen.getByRole('switch', { name: 'Only at certain hours' }));
    expect(screen.getByRole('button', { name: 'Active hours: Every day 9am–5pm' })).toBeVisible();
    for (const day of ['Saturday', 'Sunday']) fireEvent.click(screen.getByRole('button', { name: day }));
    expect(screen.getByRole('button', { name: 'Active hours: Weekdays 9am–5pm' })).toBeVisible();
  });

  it('describes the selected kind in one line and offers Repeat its faster presets only', async () => {
    create();
    expect(screen.getByText('Keeps checking and fixing. Never finishes.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'How often: Every hour' }));
    expect(screen.queryByRole('option', { name: '5 min' })).not.toBeInTheDocument();
    choose('Every', '15 min');
    expect(screen.getByRole('button', { name: 'How often: Every 15 min' })).toBeVisible();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    fireEvent.click(screen.getByRole('radio', { name: 'Repeat' }));
    expect(screen.getByText('Does the same job on a schedule.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'How often: Every 15 min' }));
    choose('Every', '1 min');
    expect(screen.getByRole('button', { name: 'How often: Every minute' })).toBeVisible();
    fill('Name', 'Ping'); fill('What should Caveman do?', 'Ping.');
    start();
    await waitFor(() => expect(routineApi.create).toHaveBeenCalledOnce());
    expect(vi.mocked(routineApi.create).mock.calls[0]![0].definition.schedule).toStrictEqual({ kind: 'interval', every: '1m' });
  });

  it('shows a saved cron that equals a preset as that preset, and leaves it untouched on save', async () => {
    await edit({ ...task, schedule: { kind: 'cron', expr: '*/15 * * * *', tz: 'UTC' } });
    expect(screen.getByRole('button', { name: 'How often: Every 15 min' })).toBeVisible();
    fill('What should Caveman do?', 'Only the brief changed.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(routineApi.update).toHaveBeenCalledOnce());
    expect(vi.mocked(routineApi.update).mock.calls[0]![0].patch).toStrictEqual({ promptBody: 'Only the brief changed.' });
  });

  it('shows another cron as a custom schedule and replaces it only when a preset is picked', async () => {
    await edit({ ...task, schedule: { kind: 'cron', expr: '0 9 * * 1-5', tz: 'UTC' } });
    fireEvent.click(screen.getByRole('button', { name: 'How often: Custom schedule' }));
    const every = screen.getByRole('combobox', { name: 'Every' });
    expect(every).toHaveDisplayValue('Custom schedule');
    // Shown, never picked: picking it would only open More options.
    expect(within(every).getByRole('option', { name: 'Custom schedule' })).toBeDisabled();
    choose('Every', '30 min');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(routineApi.update).toHaveBeenCalledOnce());
    expect(vi.mocked(routineApi.update).mock.calls[0]![0].patch).toStrictEqual({ schedule: { kind: 'interval', every: '30m' } });
  });

  it('survives a cleared Interval: How often shows no choice instead of an empty option', () => {
    create();
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.change(intervalInput(), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /^How often:/ }));
    const every = screen.getByRole('combobox', { name: 'Every' });
    expect(every).toHaveDisplayValue('Choose how often');
    expect(choices('Every')).toEqual(['15 min', '30 min', '1 hour', '2 hours', '1 day', '1 week']);
    choose('Every', '30 min');
    expect(intervalInput()).toHaveValue('30m');
  });

  it('shows a preset-equal cron’s time zone problem under More options, where the time zone is', async () => {
    await edit({ ...task, schedule: { kind: 'cron', expr: '*/15 * * * *', tz: 'Mars/Olympus' } });
    fill('What should Caveman do?', 'Changed.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const zone = await screen.findByLabelText('Time zone');
    expect(zone).toHaveAccessibleDescription(expect.stringContaining('Use a time zone name, like America/New_York.'));
    expect(screen.getByRole('button', { name: 'How often: Every 15 min' })).not.toHaveAccessibleDescription();
    expect(routineApi.update).not.toHaveBeenCalled();
  });

  it('words an hour’s response time the way its Select does', async () => {
    await edit({ ...task, webhook: { kind: 'webhook', path: '/updates', respondWithin: '1h' } });
    fireEvent.click(screen.getByRole('button', { name: 'App updates: On, react within 60 min' }));
    expect(screen.getByRole('combobox', { name: 'React within' })).toHaveDisplayValue('60 min');
  });

  // A native select changes as arrow keys move through it (Chrome on Windows and Linux, Firefox), so its
  // options only set the schedule; opening More options is a button of its own.
  it('opens a custom schedule from a button under Every, never from arrowing through it', async () => {
    create();
    fireEvent.click(screen.getByRole('button', { name: 'How often: Every hour' }));
    expect(choices('Every')).not.toContain('Custom schedule…');
    expect(screen.getByRole('button', { name: 'More options' })).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Custom schedule…' }));
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Every' })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'More options' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('radio', { name: 'Custom schedule' })).toBeVisible();
  });

  it('maps equal presets both ways', () => {
    expect(schedulePreset({ kind: 'interval', every: '60m' }, 'stay-on-top')).toBe('1h');
    expect(schedulePreset({ kind: 'interval', every: '45m' }, 'stay-on-top')).toBeNull();
    expect(schedulePreset({ kind: 'cron', expr: '0 */2 * * *', tz: 'UTC' }, 'get-done')).toBe('2h');
    expect(schedulePreset({ kind: 'cron', expr: '0 */5 * * * *', tz: 'UTC' }, 'repeat')).toBe('5m');
    // A task never runs every 5 minutes, so that cron stays custom there.
    expect(schedulePreset({ kind: 'cron', expr: '*/5 * * * *', tz: 'UTC' }, 'stay-on-top')).toBeNull();
    expect(schedulePreset({ kind: 'cron', expr: '*/15 * * 1 *', tz: 'UTC' }, 'stay-on-top')).toBeNull();
    expect(scheduleChip({ kind: 'interval', every: '45m' }, 'stay-on-top')).toBe('Every 45 min');
    expect(scheduleChip(null, 'repeat')).toBe('No schedule');
    expect(hoursChip({ start: '22:00', end: '06:30', tz: 'UTC', days: ['sat', 'sun'] })).toBe('Weekends 10pm–6:30am');
    expect(hoursChip({ start: '09:00', end: '17:00', tz: 'UTC', days: [] })).toBe('No days 9am–5pm');
  });
});

describe('task form More options', () => {
  it('holds the schedule, note and Start right away for a task, and no quiet settings', () => {
    create();
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    expect(screen.getByRole('radio', { name: 'Custom schedule' })).toBeVisible();
    expect(screen.getByLabelText('Note for you (optional)')).toBeVisible();
    expect(screen.getByRole('switch', { name: 'Start right away' })).toBeChecked();
    expect(screen.queryByLabelText('Quiet word (optional)')).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Memory between runs' })).not.toBeInTheDocument();
  });

  it('holds Repeat’s memory, quiet reply and app settings, and saves them in the same shape', async () => {
    create();
    fireEvent.click(screen.getByRole('radio', { name: 'Repeat' }));
    fill('Name', 'Digest'); fill('What should Caveman do?', 'Send the digest.');
    fireEvent.click(screen.getByRole('button', { name: 'App updates: Off' }));
    fireEvent.click(screen.getByRole('switch', { name: 'When another app sends an update' }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Keep one running conversation' }));
    expect(screen.queryByLabelText('Treat replies this short as quiet')).not.toBeInTheDocument();
    fill('Quiet word (optional)', 'NOTHING_NEW');
    expect(screen.getByLabelText('Quiet word (optional)')).toHaveAccessibleDescription(/starts or ends with this word/);
    fill('Treat replies this short as quiet', '40');
    fill('Address name', '/digest');
    fill('Only these kinds of updates', 'push, release');
    fill('Note for you (optional)', 'Mine.');
    fireEvent.click(screen.getByRole('switch', { name: 'Start right away' }));
    start();
    await waitFor(() => expect(routineApi.create).toHaveBeenCalledOnce());
    expect(vi.mocked(routineApi.create).mock.calls[0]![0].definition).toStrictEqual({
      name: 'Digest', description: 'Mine.', promptBody: 'Send the digest.', enabled: false,
      schedule: { kind: 'interval', every: '1h' },
      webhook: { kind: 'webhook', path: '/digest', events: ['push', 'release'] },
      activeHours: null, silenceToken: 'NOTHING_NEW', silenceMaxChars: 40, conversation: 'shared', kind: 'repeat', goodWhen: null,
    });
  });

  // TASK-1033. Saving a repeat task without its app updates cancels any still waiting to run
  // (the host invalidates them as `job-changed`), so the switch says so before anyone flips it.
  it('warns that turning off a repeat task’s app updates cancels the ones still waiting', async () => {
    const warning = 'Saving with this off cancels any updates still waiting to run.';
    await edit({ ...routineFixture, webhook: { kind: 'webhook', path: '/updates' } });
    fireEvent.click(screen.getByRole('button', { name: 'App updates: On' }));
    expect(await screen.findByText(warning)).toBeVisible();
    const toggle = screen.getByRole('switch', { name: 'When another app sends an update' });
    expect(toggle).toHaveAccessibleDescription(warning);
    fireEvent.click(toggle);
    // Still said once it's off: nothing is cancelled until the save.
    expect(screen.getByText(warning)).toBeVisible();
  });
  it.each([
    ['a task', { ...task, webhook: { kind: 'webhook' as const, path: '/updates' } }, null],
    ['a repeat task saved without app updates', routineFixture, null],
    // Its waiting updates are task events, which a switch to Repeat doesn't cancel.
    ['a task switched to Repeat', { ...task, webhook: { kind: 'webhook' as const, path: '/updates' } }, 'Repeat'],
    // Saving a repeat as a task cancels its queue whether or not updates stay on, so the switch's
    // "saving with this off" would wrongly suggest leaving it on keeps them.
    ['a repeat task switched to a task kind', { ...routineFixture, webhook: { kind: 'webhook' as const, path: '/updates' } }, 'Stay on top'],
  ])('the App updates switch gives no waiting-updates warning for %s', async (_label, view, kind) => {
    await edit(view);
    if (kind !== null) fireEvent.click(screen.getByRole('radio', { name: kind }));
    fireEvent.click(screen.getByRole('button', { name: /^App updates: / }));
    expect(await screen.findByRole('switch', { name: 'When another app sends an update' })).not.toHaveAccessibleDescription(/still waiting/);
    expect(screen.queryByText('Saving with this off cancels any updates still waiting to run.')).not.toBeInTheDocument();
  });

  // R9: the kind-switch warning is a Notice by the kind radio and, in the same words, Save's description. This finds
  // the Notice and checks the two say the same thing.
  function kindSwitchNotice(): HTMLElement {
    const notices = screen.getAllByRole('status').filter((n) => /Switching kinds starts this task over/.test(n.textContent ?? ''));
    expect(notices).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAccessibleDescription(notices[0]!.textContent!);
    return notices[0]!;
  }

  // TASK-1035. `kind` is part of a repeat's queue hash (`repeatConfigurationHash`), so saving a saved
  // Repeat that has app updates as a task cancels every update still waiting, whatever the switch says.
  it('says on the kind-switch notice that saving a repeat as a task cancels its waiting app updates', async () => {
    await edit({ ...routineFixture, webhook: { kind: 'webhook', path: '/updates' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Stay on top' }));
    expect(kindSwitchNotice()).toHaveTextContent('Any app updates still waiting to run will be cancelled.');
  });
  it.each([
    ['a repeat saved without app updates', routineFixture, 'Stay on top'],
    ['a task with app updates switched to Repeat', { ...task, webhook: { kind: 'webhook' as const, path: '/updates' } }, 'Repeat'],
    ['a task with app updates switched to another task kind', { ...task, webhook: { kind: 'webhook' as const, path: '/updates' } }, 'Get done'],
  ])('says nothing about waiting app updates on the kind-switch notice for %s', async (_label, view, kind) => {
    await edit(view);
    fireEvent.click(screen.getByRole('radio', { name: kind }));
    expect(kindSwitchNotice()).not.toHaveTextContent(/waiting/);
  });

  // TASK-1037. A switch from Repeat to a task kind forces a fresh conversation and, with no schedule,
  // fills in an hourly one. Switching back puts both back, so the round trip cancels no waiting app
  // update (a changed conversation would) and Save has nothing to send.
  it.each([
    ['a scheduled Repeat', { ...routineFixture, conversation: 'shared' as const, webhook: { kind: 'webhook' as const, path: '/updates' } }],
    ['a Repeat that runs only on app updates', { ...routineFixture, conversation: 'shared' as const, schedule: null, webhook: { kind: 'webhook' as const, path: '/updates' } }],
  ])('leaves %s with nothing to save after a switch to a task kind and back', async (_label, view) => {
    const { onCancel } = await edit(view);
    fireEvent.click(screen.getByRole('radio', { name: 'Stay on top' }));
    expect(kindSwitchNotice()).toBeVisible();
    fireEvent.click(screen.getByRole('radio', { name: 'Repeat' }));
    expect(screen.queryByText(/Switching kinds starts this task over/)).not.toBeInTheDocument();
    expect(screen.queryByText(SAVE_NOTICE)).not.toBeInTheDocument();
    // Nothing to save: no save bar, and a submit sends nothing.
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
    expect(onCancel).not.toHaveBeenCalled();
    expect(routineApi.update).not.toHaveBeenCalled();
  });

  // TASK-1040. The task side: a switch from a task kind to Repeat clears "Going well when" and the
  // response time, which a Repeat can't have. Switching back puts both back, so Save has nothing to send.
  it('leaves a task with nothing to save after a switch to Repeat and back', async () => {
    const { onCancel } = await edit({ ...task, webhook: { kind: 'webhook', path: '/updates', respondWithin: '1h' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Repeat' }));
    expect(screen.queryByLabelText('Going well when')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'App updates: On' })).toBeVisible();
    fireEvent.click(screen.getByRole('radio', { name: 'Stay on top' }));
    expect(screen.queryByText(/Switching kinds starts this task over/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Going well when')).toHaveValue('Nothing waits.');
    expect(screen.getByRole('button', { name: 'App updates: On, react within 60 min' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
    expect(onCancel).not.toHaveBeenCalled();
    expect(routineApi.update).not.toHaveBeenCalled();
  });

  const repeatWithUpdates: RoutineView = { ...routineFixture, silenceToken: 'QUIET', webhook: { kind: 'webhook', path: '/updates' } };
  // The saved address loads its receiver once More options opens; wait for it before editing there.
  async function openMoreOptions() {
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    expect(await screen.findByText('This address belongs only to this task.')).toBeVisible();
  }
  // TASK-1037. Every field a saved Repeat's waiting app updates were accepted under cancels them when a
  // save changes it, so the form says so by Save, and Save's description says it too.
  it.each<[string, () => unknown]>([
    ['what it should do', () => fill('What should Caveman do?', 'Review updates differently.')],
    ['its quiet word', async () => { await openMoreOptions(); fill('Quiet word (optional)', 'HUSH'); }],
    ['its quiet length', async () => { await openMoreOptions(); fill('Treat replies this short as quiet', '40'); }],
    ['its memory between runs', async () => { await openMoreOptions(); fireEvent.click(screen.getByRole('radio', { name: 'Keep one running conversation' })); }],
    ['its address name', async () => { await openMoreOptions(); fill('Address name', '/renamed'); }],
    ['which updates it takes', async () => { await openMoreOptions(); fill('Only these kinds of updates', 'push'); }],
    ['its app updates, turned off', async () => {
      fireEvent.click(screen.getByRole('button', { name: 'App updates: On' }));
      fireEvent.click(await screen.findByRole('switch', { name: 'When another app sends an update' }));
    }],
  ])('says by Save that changing %s cancels a saved Repeat’s waiting app updates', async (_label, change) => {
    await edit(repeatWithUpdates);
    expect(screen.queryByText(SAVE_NOTICE)).not.toBeInTheDocument();
    await change();
    expect(screen.getByText(SAVE_NOTICE)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAccessibleDescription(SAVE_NOTICE);
  });
  it.each<[string, RoutineView, () => unknown]>([
    ['a name change', repeatWithUpdates, () => fill('Name', 'Renamed')],
    ['a note change', repeatWithUpdates, async () => { await openMoreOptions(); fill('Note for you (optional)', 'Mine.'); }],
    ['a schedule change', repeatWithUpdates, async () => { await openMoreOptions(); fireEvent.change(intervalInput(), { target: { value: '2h' } }); }],
    ['a prompt change on a Repeat saved without app updates', routineFixture, () => fill('What should Caveman do?', 'Review updates differently.')],
    ['a prompt change on a task with app updates', { ...task, webhook: { kind: 'webhook', path: '/updates' } }, () => fill('What should Caveman do?', 'Review updates differently.')],
  ])('gives no save notice for %s', async (_label, view, change) => {
    await edit(view);
    await change();
    expect(screen.queryByText(SAVE_NOTICE)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).not.toHaveAccessibleDescription(/still waiting/);
  });
  // The kind-switch notice already says a switch to a task kind cancels them; the save notice doesn't
  // repeat it, and Save is described by the kind-switch notice instead.
  it('leaves a switch to a task kind to the kind-switch notice', async () => {
    await edit(repeatWithUpdates);
    fill('What should Caveman do?', 'Review updates differently.');
    fireEvent.click(screen.getByRole('radio', { name: 'Stay on top' }));
    expect(kindSwitchNotice()).toHaveTextContent('Any app updates still waiting to run will be cancelled.');
    expect(screen.queryByText(SAVE_NOTICE)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAccessibleDescription(/Any app updates still waiting to run will be cancelled\./);
  });
  // A notice that appears mid-typing doesn't interrupt (no role="alert"): it is the save bar's warning (S6b-3a),
  // said once, and Save's description carries it.
  it('says the save notice once, on the save bar, never as an alert', async () => {
    await edit(repeatWithUpdates);
    fill('What should Caveman do?', 'Review updates differently.');
    expect(screen.getAllByText(SAVE_NOTICE)).toHaveLength(1);
    expect(screen.getByText(SAVE_NOTICE).closest('[data-part="save-bar"]')).not.toBeNull();
    expect(screen.getByText(SAVE_NOTICE).closest('[role="alert"]')).toBeNull();
  });

  it('has no signature controls', async () => {
    await edit({ ...task, webhook: { kind: 'webhook', path: '/updates' } });
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    await screen.findByLabelText('Address name');
    expect(screen.queryByRole('switch', { name: 'Verify signature' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'App' })).not.toBeInTheDocument();
    for (const label of ['Signature header', 'Signature algorithm', 'Signature prefix']) expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
  });
  it('saves a legacy signature setting back unchanged', async () => {
    const webhook = { kind: 'webhook' as const, path: '/original', events: ['push'], hmac: { header: 'X-Signature', algorithm: 'sha256' as const, prefix: 'sha256=' } };
    await edit({ ...task, webhook });
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    await screen.findByLabelText('Address name');
    fill('Address name', '/renamed');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(routineApi.update).toHaveBeenCalledOnce());
    expect(vi.mocked(routineApi.update).mock.calls[0]![0].patch.webhook).toStrictEqual({ ...webhook, path: '/renamed' });
  });
  it('previews a saved address under More options and says when a new name is only a preview', async () => {
    await edit({ ...task, webhook: { kind: 'webhook', path: '/updates' } });
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    expect(await screen.findByText('This address belongs only to this task.')).toBeVisible();
    fill('Address name', '/renamed');
    expect(screen.getByText('Preview only — save to apply path changes.')).toBeVisible();
    expect(screen.getByLabelText('Webhook URL')).toHaveValue(`${window.location.origin}/webhooks/r/renamed`);
  });

  it('hides Start right away on edit, where Pause and Resume live on the task page', async () => {
    await edit(task);
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    expect(screen.getByLabelText('Note for you (optional)')).toHaveValue(task.description);
    expect(screen.queryByRole('switch', { name: 'Start right away' })).not.toBeInTheDocument();
  });
});

describe('task form save refusals', () => {
  // Every code the host can refuse a save with, in a task's words, never Settings' "routine" copy.
  it.each([
    ['validation', 'We couldn’t save these settings. Check them and try again.'],
    ['revision-conflict', 'This task changed while you had it open. Reload it to get the latest, then make your change again.'],
    ['webhook-path-conflict', 'Another task already uses that address name. Choose a different one.'],
    ['request-conflict', 'We couldn’t match this save to your earlier try. Close this and make the change again.'],
    ['approval-required', 'This change needs someone’s approval before it takes effect.'],
    ['not-found', 'This task isn’t available anymore. It may have been deleted.'],
    ['forbidden', 'You don’t have permission to change this task.'],
    ['busy', 'This task is busy with a run. Try again when it finishes.'],
    ['disabled', 'This task is paused. Resume it, then try again.'],
    ['cleanup-pending', 'We’re still removing this task’s old signing secret. Try again in a moment.'],
    ['unavailable', 'We couldn’t reach tasks just now. Try again in a moment.'],
  ])('says %s in task words', async (code, words) => {
    vi.mocked(routineApi.update).mockRejectedValue(new RoutineApiError(409, code));
    await edit(task);
    fill('What should Caveman do?', 'Changed.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(words)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/routine/i);
  });

  it('opens More options and focuses the field the host refused', async () => {
    vi.mocked(routineApi.update).mockRejectedValue(new RoutineApiError(400, 'validation', 'webhook.path'));
    await edit({ ...task, webhook: { kind: 'webhook', path: '/updates' } });
    fill('What should Caveman do?', 'Changed.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('We couldn’t save one of these settings. Check the marked one and try again.')).toBeVisible();
    const address = await screen.findByLabelText('Address name');
    await waitFor(() => expect(address).toHaveFocus());
    expect(address).toHaveAttribute('aria-invalid', 'true');
  });

  it('promises no mark when the host names no field we show', async () => {
    vi.mocked(routineApi.update).mockRejectedValue(new RoutineApiError(400, 'validation', 'input'));
    await edit(task);
    fill('What should Caveman do?', 'Changed.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('We couldn’t save these settings. Check them and try again.')).toBeVisible();
    expect(screen.queryByText(/marked/)).not.toBeInTheDocument();
  });

  it('keeps the reload offer on a conflict', async () => {
    vi.mocked(routineApi.update).mockRejectedValue(new RoutineApiError(409, 'revision-conflict'));
    await edit(task);
    fill('What should Caveman do?', 'Changed.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Reload and discard my changes' })).toBeVisible();
  });

  it('marks the address name when another task already uses it', async () => {
    vi.mocked(routineApi.update).mockRejectedValue(new RoutineApiError(409, 'webhook-path-conflict', 'webhook.path'));
    await edit({ ...task, webhook: { kind: 'webhook', path: '/taken' } });
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fill('Address name', '/also-taken');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const address = screen.getByLabelText('Address name');
    await waitFor(() => expect(address).toHaveAttribute('aria-invalid', 'true'));
    expect(address).toHaveAccessibleDescription(expect.stringContaining('Another task already uses that address name. Choose a different one.'));
  });

  // TASK-1033. The host refuses turning app updates back on while the old signing secret is
  // still being removed, naming `webhook.hmac`. That marks the App updates chip, and the chip
  // said the response-time sentence, which is a validation hint that has nothing to do with it.
  it('says why on the App updates chip when the old signing secret is still being removed', async () => {
    const words = 'We’re still removing this task’s old signing secret. Try again in a moment.';
    vi.mocked(routineApi.update).mockRejectedValue(new RoutineApiError(409, 'cleanup-pending', 'webhook.hmac'));
    await edit(task);
    fireEvent.click(screen.getByRole('button', { name: 'App updates: Off' }));
    fireEvent.click(screen.getByRole('switch', { name: 'When another app sends an update' }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const chip = await screen.findByRole('button', { name: /^App updates: On/ });
    await waitFor(() => expect(chip).toHaveAccessibleDescription(words));
    // The chip's problem is its description, above (S6b-4 dropped the red border, a look only).
    expect(screen.queryByText(/response time/)).not.toBeInTheDocument();
  });
  // The refusal says "Try again in a moment", so the retry is the expected next press. While it
  // is in flight no refusal is current: the chip says nothing rather than a validation hint.
  it('drops the refusal from the chip while the retry is saving', async () => {
    vi.mocked(routineApi.update)
      .mockRejectedValueOnce(new RoutineApiError(409, 'cleanup-pending', 'webhook.hmac'))
      .mockReturnValueOnce(new Promise(() => {}));
    await edit(task);
    fireEvent.click(screen.getByRole('button', { name: 'App updates: Off' }));
    fireEvent.click(screen.getByRole('switch', { name: 'When another app sends an update' }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const chip = await screen.findByRole('button', { name: /^App updates: On/ });
    await waitFor(() => expect(chip).toHaveAccessibleDescription(/old signing secret/));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(routineApi.update).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/response time/)).not.toBeInTheDocument();
    // The chip is no longer marked: it says nothing (S6b-4 dropped the red border, a look only).
    expect(chip).not.toHaveAttribute('aria-describedby');
    expect(chip).toHaveAccessibleDescription('');
  });

  it('says a failure that wasn’t the host’s answer plainly, without its text', async () => {
    vi.mocked(routineApi.update).mockRejectedValue(new Error('socket hang up at 10.0.0.4'));
    await edit(task);
    fill('What should Caveman do?', 'Changed.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('We couldn’t save this task. Try again.')).toBeVisible();
    // On an edit page the retry is the save bar's Save (S6b-3a): the words are fixed.
    expect(screen.getByText('We couldn’t confirm the result. Save sends the same change again.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/socket|routine/i);
  });
});
