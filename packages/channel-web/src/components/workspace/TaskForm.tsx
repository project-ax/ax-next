/**
 * The New / Edit task form (the minimal redesign, 2026-10-29).
 *
 * Only the brief stays as words: the kind, the name, what the agent should do
 * and how we'll know it's going well. Every other setting is a chip that opens
 * a small popover, or sits one click down under More options.
 *
 * SAME DRAFT, SAME WRITE. The draft, its validation and its one logical save
 * (request ID kept across an uncertain retry) are `useRoutineDraft`, shared
 * with the Settings routine form, and `RoutineEditor` supplies the very same
 * create/update calls. This form only draws them; a preset is a view of the
 * schedule, never a rewrite of it (see `task-form-helpers.ts`).
 *
 * VALIDATE ON SUBMIT. Start task is never disabled for a missing field. The
 * press shows each problem as a plain sentence under its control (a chip's
 * under the chip row), links it with aria-invalid and aria-describedby, and
 * focuses the first one, opening More options when that's where it is.
 *
 * ON A PAGE (S6b-3a). The form sits on `TaskEditorPage`. A new task ends with
 * Cancel and Start task (`FormActions`); a saved one saves through the
 * `SaveBar`, whose Discard puts the loaded values back. While there are edits,
 * or a save is in flight or unconfirmed, leaving asks first (the leave guard).
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { CalendarDays, ChevronDown, Clock, Plug, type LucideIcon } from 'lucide-react';
import {
  durationToSeconds,
  isTaskKind,
  ROUTINE_GOOD_WHEN_MAX_CHARS,
  ROUTINE_NAME_MAX_CHARS,
  type RoutineDefinition,
} from '@ax/routines-contract';
import {
  Avatar,
  Button as AxButton,
  Disclosure,
  Fieldset,
  Form,
  FormActions,
  Grid,
  Inline,
  Notice,
  RadioGroup,
  SaveBar,
  Select,
  Stack,
  Switch,
  Text,
  TextArea,
  TextField,
} from '@project-ax/ui';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { describeCron } from '@/lib/cron-describe';
import { useLeaveGuard } from '@/lib/leave-guard';
import { browserTimeZone } from '@/lib/task-finish-by';
import { cn } from '@/lib/utils';
import { ActiveHoursDaySelector } from '@/components/routines/ActiveHoursDaySelector';
import { WebhookAddressFields } from '@/components/routines/WebhookAddressFields';
import { SAVE_CANCELS_WAITING, useRoutineDraft } from '@/components/routines/use-routine-draft';
import { TASK_KIND_ICONS, TASK_KIND_SHORT } from './task-bits';
import {
  durationWords,
  hoursChip,
  intervalPresets,
  MORE_OPTIONS_FIELDS,
  plainIssue,
  RESPOND_PRESETS,
  respondPreset,
  scheduleChip,
  schedulePreset,
  fieldHasControl,
  TASK_FIELDS,
  taskField,
  taskSaveError,
  type TaskField,
} from './task-form-helpers';

export interface TaskAgentChoice {
  agents: ReadonlyArray<{ agentId: string; agentName: string }>;
  selected: string;
  onSelect: (agentId: string) => void;
}

type Kind = RoutineDefinition['kind'];
const KINDS = ['stay-on-top', 'get-done', 'repeat'] as const;
const KIND_HELP: Record<Kind, string> = {
  'stay-on-top': 'Keeps checking and fixing. Never finishes.',
  'get-done': 'Works through steps until you say it’s done.',
  repeat: 'Does the same job on a schedule.',
};
// The Every select's stand-in for a cron or another custom schedule: shown, never picked (More options edits it).
const CUSTOM = '__custom';
const KIND_SWITCH = 'Switching kinds starts this task over. Its steps, latest update, notes and finish date will be cleared.';
const KIND_SWITCH_CANCELS_WAITING = ' Any app updates still waiting to run will be cancelled.';
type Chip = 'agent' | 'schedule' | 'hours' | 'updates';

/** A pill that opens a small popover. Its name carries its current value. */
function SettingChip({ icon: Icon, leading, label, name, open, onOpenChange, invalid, describedBy, disabled, buttonRef, scroll, children }: {
  icon?: LucideIcon;
  leading?: ReactNode;
  label: string;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invalid?: boolean;
  describedBy?: string | undefined;
  disabled?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  /** A popover whose content can run long (one radio per agent): capped, and it scrolls. */
  scroll?: boolean;
  children: ReactNode;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button ref={buttonRef} type="button" variant="outline" size="sm" disabled={disabled}
          aria-label={name} aria-describedby={describedBy}
          className={cn('h-8 rounded-full px-3 text-[13px] font-normal', invalid && 'border-destructive')}>
          {leading ?? (Icon && <Icon aria-hidden="true" data-icon="inline-start" />)}
          {label}
          <ChevronDown aria-hidden="true" data-icon="inline-end" className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className={cn('flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-4', scroll && 'max-h-80 overflow-y-auto')}>
        {children}
      </PopoverContent>
    </Popover>
  );
}

export function TaskForm({
  initial,
  agentId,
  routineId,
  agentName,
  mode,
  canEdit = true,
  agentChoices,
  save,
  onSaved,
  onCancel,
  onReload,
}: {
  initial: RoutineDefinition;
  agentId: string;
  routineId?: string | undefined;
  agentName: string;
  mode: 'create' | 'edit';
  canEdit?: boolean;
  agentChoices?: TaskAgentChoice | undefined;
  save: (definition: RoutineDefinition, requestId: string) => Promise<unknown>;
  onSaved: (result: unknown) => void;
  /** A new task's Cancel: leaves the page (through the leave guard). */
  onCancel: () => void;
  onReload?: () => void;
}) {
  const id = useId();
  const {
    form, eventsDraft, draftDefinition, validation, dirty, disabled, error, errorCode, invalidField,
    conflict, busy, uncertain, addressBusy, setAddressBusy, update, editEvents,
    toggleSchedule, toggleWebhook, changeKind, submit, reset, cancelsWaitingUpdates,
  } = useRoutineDraft({ initial, mode, canEdit, save, onSaved });
  // Edits, a save in flight, or one whose result we couldn't confirm: leaving asks first.
  useLeaveGuard(dirty || busy || uncertain || addressBusy);
  const [attempted, setAttempted] = useState(false);
  const [more, setMore] = useState(false);
  const [chip, setChip] = useState<Chip | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const focusNext = useRef<TaskField | null>(null);
  const controls = useRef(new Map<TaskField, HTMLElement | null>());
  const register = (field: TaskField) => (element: HTMLElement | null) => { controls.current.set(field, element); };
  const task = isTaskKind(form.kind);
  const preset = schedulePreset(form.schedule, form.kind);
  // Any cron, and an interval that isn't a preset, is edited under More options, so a
  // problem with its values shows there; the chip's popover holds only the presets.
  const scheduleInMore = form.schedule !== null && (form.schedule.kind === 'cron' || preset === null);

  const issues = useMemo(() => {
    const found = new Map<TaskField, string>();
    if (draftDefinition.promptBody.trim() === '') found.set('promptBody', `Tell ${agentName} what to do.`);
    if (!validation.success) {
      for (const issue of validation.error.issues) {
        const field = taskField(issue.path.join('.'), scheduleInMore);
        // A problem with nothing on screen to fix is said at the form, never dropped.
        const at = fieldHasControl(field, draftDefinition) ? field : 'form';
        if (!found.has(at)) found.set(at, plainIssue(field, issue, agentName));
      }
    }
    return found;
  }, [validation, draftDefinition, scheduleInMore, agentName]);
  // The field the host named when it refused a save, if we draw one.
  const refusedField = invalidField === undefined ? null : taskField(invalidField, scheduleInMore);
  // Shown after the first press, then kept current as the person fixes them.
  const shown = useMemo(() => {
    const visible = new Map(attempted ? issues : []);
    // The host named a field it refused; say so there, in our words. Only a validation refusal
    // gets the field's own hint; any other code (an address another task holds, an old signing
    // secret still being removed) says why the host refused, which the hint would not.
    // A refusal is current only while its code is set; the draft clears the code and the field together.
    if (errorCode !== null && refusedField !== null && refusedField !== 'form' && !visible.has(refusedField)) {
      visible.set(refusedField, errorCode === 'validation'
        ? plainIssue(refusedField, {}, agentName) : taskSaveError(errorCode, true));
    }
    return visible;
  }, [attempted, issues, refusedField, errorCode, agentName]);
  // A refused save goes to the field it names, under More options too.
  useEffect(() => {
    if (error === null || refusedField === null || refusedField === 'form') return;
    if (MORE_OPTIONS_FIELDS.has(refusedField)) setMore(true);
    focusNext.current = refusedField;
    setFocusTick(tick => tick + 1);
  }, [error, refusedField]);

  useEffect(() => {
    const field = focusNext.current;
    if (field === null) return;
    focusNext.current = null;
    const scheduleInput = controls.current.get('customSchedule');
    const element = field === 'schedule' && more && scheduleInput ? scheduleInput : controls.current.get(field);
    if (!element) return;
    const target = element.matches('input, textarea, button, [tabindex]') ? element
      : element.querySelector<HTMLElement>('[aria-invalid="true"], input, textarea, button, [tabindex]');
    target?.focus();
  }, [focusTick, more]);

  function onSubmit() {
    // An uncertain save retries the very same request, whatever the draft says now.
    if (uncertain) { void submit(); return; }
    setAttempted(true);
    const first = TASK_FIELDS.find(field => issues.has(field));
    if (first !== undefined) {
      if (MORE_OPTIONS_FIELDS.has(first)) setMore(true);
      setChip(null);
      focusNext.current = first;
      setFocusTick(tick => tick + 1);
      return;
    }
    // Nothing changed: there's nothing to send (Enter in a field; the save bar shows only with changes).
    if (mode === 'edit' && !dirty) return;
    void submit();
  }

  const errorId = (field: TaskField) => `${id}-${field}-error`;
  const invalid = (field: TaskField) => shown.has(field);
  // A field that says its own problem takes it as its `error`; these are for a problem said once
  // elsewhere (under the chip row, or under a custom schedule's two inputs) and pointed at.
  const describedBy = (field: TaskField) => invalid(field) ? errorId(field) : undefined;
  const fieldError = (field: TaskField) => shown.get(field);
  // A problem said once, for a chip or for more than one input: a danger notice the controls point at. The form's
  // own one takes focus (focus-the-first-problem).
  const errorLine = (field: TaskField) => shown.has(field)
    ? <Notice key={field} tone="danger" id={errorId(field)}
      {...(field === 'form' ? { ref: register('form'), tabIndex: -1 as const } : {})}>{shown.get(field)}</Notice>
    : null;
  // A popover's own copy of its chip's problem, so it reads there too. Not announced: the chip row's copy is.
  const popoverErrorId = (field: TaskField) => `${errorId(field)}-popover`;
  const popoverError = (field: TaskField) => shown.has(field)
    ? <Notice tone="danger" announce={false} id={popoverErrorId(field)}>{shown.get(field)}</Notice> : null;
  const openChip = (name: Chip) => (open: boolean) => setChip(open ? name : null);

  function textInput(label: string, field: TaskField, value: string | number, onChange: (value: string) => void,
    options: { type?: 'number'; maxLength?: number; placeholder?: string; help?: string; key?: string; focus?: boolean; error?: boolean } = {}) {
    // `error: false`: the problem is said once, under the inputs that share it.
    const own = options.error !== false;
    return (
      <TextField key={options.key} label={label} value={String(value)} onChange={onChange} disabled={disabled}
        {...(options.focus === false ? {} : { ref: register(field) })}
        error={own ? fieldError(field) : undefined}
        invalid={invalid(field)}
        aria-describedby={own ? undefined : describedBy(field)}
        description={options.help}
        {...(options.type ? { type: options.type } : {})}
        {...(options.maxLength ? { maxLength: options.maxLength } : {})}
        {...(options.placeholder ? { placeholder: options.placeholder } : {})} />
    );
  }

  const intervals = intervalPresets(form.kind);
  // Only a real duration gets its own option: a half-typed Interval ('', '4') shows the placeholder instead.
  const extraInterval = form.schedule?.kind === 'interval' && preset === null && durationToSeconds(form.schedule.every) !== null
    ? form.schedule.every : null;
  const scheduleValue = form.schedule === null ? '' : preset ?? extraInterval ?? (form.schedule.kind === 'cron' ? CUSTOM : '');
  const respondExtra = form.webhook !== null && respondPreset(form.webhook.respondWithin) === null
    && durationToSeconds(form.webhook.respondWithin ?? '') !== null ? form.webhook.respondWithin : undefined;
  const respondValue = form.webhook === null ? '' : respondPreset(form.webhook.respondWithin) ?? respondExtra ?? '';
  const hoursLabel = hoursChip(form.activeHours);
  const scheduleLabel = scheduleChip(form.schedule, form.kind);
  const updatesOn = form.webhook !== null;
  const chosenAgent = agentChoices?.agents.find(agent => agent.agentId === agentChoices.selected);
  // The task already has an address; a changed name is only a preview until saved.
  const hasAddress = mode === 'edit' && initial.webhook !== null;
  const savedWebhook = hasAddress && initial.webhook?.path === form.webhook?.path;
  // A saved repeat task queues each update; saving it as a repeat without them cancels the ones still
  // waiting. A saved task has no such queue (its updates are task events). A repeat saved as a task
  // cancels its queue whatever this switch says, so "saving with this off" would mislead there.
  const dropsWaiting = hasAddress && initial.kind === 'repeat' && !task;
  // Saving a saved repeat as a task cancels its queue (`kind` is in its hash), so the kind-switch notice says so.
  const kindDropsWaiting = hasAddress && initial.kind === 'repeat' && task;
  // TASK-1037. Every other save that changes what a saved repeat's waiting app updates were accepted
  // under cancels them too: its instructions, app-update settings, memory or quiet reply. The kind-switch
  // notice says so for a switch to a task kind; this one, by Save, speaks for every other change. That
  // includes turning app updates off, since the switch's own help is only read while its popover is open.
  const editDropsWaiting = cancelsWaitingUpdates && !task;
  // A switch of kind on a saved task starts it over (and, from a saved repeat with app updates, cancels them). Said by
  // the kind radio, where the switch happened (R9), and by Save.
  const kindSwitchWarning = mode === 'edit' && form.kind !== initial.kind
    ? KIND_SWITCH + (kindDropsWaiting ? KIND_SWITCH_CANCELS_WAITING : '')
    : undefined;
  // What Save does beyond saving, said on the save bar and read as Save's description: the kind switch, or else what
  // the edit cancels. Never both, as a switch to a task kind leaves `editDropsWaiting` off.
  const saveWarning = kindSwitchWarning ?? (editDropsWaiting ? SAVE_CANCELS_WAITING : undefined);
  const respondLabel = RESPOND_PRESETS.find(item => item.value === respondPreset(form.webhook?.respondWithin))?.label
    ?? durationWords(form.webhook?.respondWithin ?? '5m');
  const showQuiet = form.kind === 'repeat' || form.silenceToken !== null || shown.has('quietWord');
  const showQuietLength = (showQuiet && form.silenceToken !== null) || shown.has('quietLength');

  return (
    <Form noValidate onSubmit={onSubmit}>
      <RadioGroup label="Kind of task" hideLabel appearance="segmented" value={form.kind} disabled={disabled}
        description={KIND_HELP[form.kind]}
        onChange={changeKind}
        options={KINDS.map(kind => ({ value: kind, label: TASK_KIND_SHORT[kind], icon: TASK_KIND_ICONS[kind] }))} />
      {kindSwitchWarning !== undefined && <Notice tone="warning">{kindSwitchWarning}</Notice>}

      <Stack gap="sm">
        <TextField label="Name" hideLabel ref={register('name')} placeholder="Name" value={form.name}
          maxLength={ROUTINE_NAME_MAX_CHARS} disabled={disabled}
          onChange={value => update('name', value)} error={fieldError('name')} />
        <TextArea label={`What should ${agentName} do?`} hideLabel ref={register('promptBody')} rows={3}
          placeholder={`What should ${agentName} do?`} value={form.promptBody} disabled={disabled}
          onChange={value => update('promptBody', value)} error={fieldError('promptBody')} />
        {task && (
          // A textarea, not an input: a saved line break would be stripped by an input.
          <TextArea label="Going well when" hideLabel ref={register('goodWhen')} rows={1}
            placeholder="Going well when…" maxLength={ROUTINE_GOOD_WHEN_MAX_CHARS} value={form.goodWhen ?? ''}
            disabled={disabled} onChange={value => update('goodWhen', value)} error={fieldError('goodWhen')} />
        )}
      </Stack>

      <Stack gap="sm">
        <Inline gap="sm" wrap>
          {mode === 'create' && agentChoices !== undefined && agentChoices.agents.length > 1 && chosenAgent && (
            <SettingChip leading={<Avatar name={chosenAgent.agentName} size="xs" />}
              label={chosenAgent.agentName} name={`Agent: ${chosenAgent.agentName}`}
              open={chip === 'agent'} onOpenChange={openChip('agent')} disabled={disabled} scroll>
              {/* Arrow keys check as they move, so a change alone never closes the picker; Enter does. */}
              <RadioGroup label="Agent" hideLabel value={agentChoices.selected} disabled={disabled}
                onChange={agentChoices.onSelect}
                onKeyDown={event => { if (event.key === 'Enter') setChip(null); }}
                options={agentChoices.agents.map(agent => ({ value: agent.agentId, label: agent.agentName }))} />
              <Button type="button" variant="ghost" size="sm" className="self-end" onClick={() => setChip(null)}>Done</Button>
            </SettingChip>
          )}
          <SettingChip icon={Clock} label={scheduleLabel} name={`How often: ${scheduleLabel}`}
            open={chip === 'schedule'} onOpenChange={openChip('schedule')}
            invalid={invalid('schedule')} describedBy={describedBy('schedule')} buttonRef={register('schedule')}>
            {form.kind === 'repeat' && (
              <Switch label="On a schedule" checked={form.schedule !== null} disabled={disabled} onChange={toggleSchedule} />
            )}
            {form.schedule !== null && <>
              <Select label="Every" value={scheduleValue} disabled={disabled} placeholder="Choose how often"
                onChange={value => { if (value !== extraInterval && value !== CUSTOM) update('schedule', { kind: 'interval', every: value }); }}
                options={[
                  ...intervals,
                  ...(extraInterval !== null ? [{ value: extraInterval, label: durationWords(extraInterval) }] : []),
                  // A native select changes as arrow keys move through it, so its options only set the schedule;
                  // a custom one is shown here and opened by the button below.
                  ...(scheduleValue === CUSTOM ? [{ value: CUSTOM, label: 'Custom schedule', disabled: true }] : []),
                ]} />
              <Inline justify="start">
                <AxButton intent="quiet" size="sm" disabled={disabled} onClick={() => { setChip(null); setMore(true); }}>
                  Custom schedule…
                </AxButton>
              </Inline>
            </>}
            {task && <Text role="caption">The schedule stays on as a safety check, even when apps send updates.</Text>}
            {popoverError('schedule')}
          </SettingChip>
          <SettingChip icon={CalendarDays} label={hoursLabel} name={`Active hours: ${hoursLabel}`}
            open={chip === 'hours'} onOpenChange={openChip('hours')}
            invalid={invalid('hours')} describedBy={describedBy('hours')} buttonRef={register('hours')}>
            <Switch label="Only at certain hours" checked={form.activeHours !== null} disabled={disabled || form.schedule === null}
              description={[
                form.schedule === null ? 'Turn on a schedule first.' : null,
                form.webhook !== null && form.activeHours !== null
                  ? (task ? 'Updates received outside these hours wait for the next active window.' : 'App updates run when received. Active hours apply to the schedule.')
                  : null,
              ].filter(Boolean).join(' ') || undefined}
              onChange={on => update('activeHours', on ? { start: '09:00', end: '17:00', tz: browserTimeZone() ?? 'UTC' } : null)} />
            {form.activeHours && <>
              {/* The Fieldset names the day buttons and carries their help; their own group says what's wrong. */}
              <Fieldset legend="Active days" description="Days name when the window starts. Overnight hours continue into the next morning.">
                <ActiveHoursDaySelector value={form.activeHours.days} disabled={disabled} inFieldset
                  invalid={invalid('hours') && form.activeHours.days?.length === 0}
                  {...(invalid('hours') && form.activeHours.days?.length === 0 ? { describedBy: popoverErrorId('hours') } : {})}
                  onChange={days => { if (form.activeHours) update('activeHours', { ...form.activeHours, days }); }} />
              </Fieldset>
              <Grid columns={2} gap="md">
                {(['start', 'end'] as const).map(edge => (
                  <TextField key={edge} label={edge === 'start' ? 'Start' : 'End'} value={form.activeHours?.[edge] ?? ''}
                    placeholder={edge === 'start' ? '09:00' : '17:00'} disabled={disabled} invalid={invalid('hours')}
                    aria-describedby={invalid('hours') ? popoverErrorId('hours') : undefined}
                    onChange={value => { if (form.activeHours) update('activeHours', { ...form.activeHours, [edge]: value }); }} />
                ))}
              </Grid>
            </>}
            {popoverError('hours')}
          </SettingChip>
          <SettingChip icon={Plug} label={updatesOn ? 'App updates on' : 'App updates'}
            name={`App updates: ${updatesOn ? `On${task ? `, react within ${respondLabel}` : ''}` : 'Off'}`}
            open={chip === 'updates'} onOpenChange={openChip('updates')}
            invalid={invalid('updates')} describedBy={describedBy('updates')} buttonRef={register('updates')}>
            <Switch label="When another app sends an update" checked={updatesOn} disabled={disabled} onChange={toggleWebhook}
              description={dropsWaiting ? 'Saving with this off cancels any updates still waiting to run.' : undefined} />
            {form.webhook !== null && task && (
              <Select label="React within" value={respondValue} disabled={disabled} placeholder="Choose a time"
                description="Updates that arrive close together are handled in one check-in."
                onChange={value => {
                  if (form.webhook !== null && value !== respondExtra) update('webhook', { ...form.webhook, respondWithin: value });
                }}
                options={[
                  ...RESPOND_PRESETS,
                  ...(respondExtra !== undefined ? [{ value: respondExtra, label: durationWords(respondExtra) }] : []),
                ]} />
            )}
            {form.webhook !== null && <Text role="caption">
              {hasAddress ? 'Its address is under More options. Save the app’s signing secret on the task page.'
                : mode === 'create' ? 'You’ll connect the app after you start the task.' : 'You’ll connect the app after you save.'}
            </Text>}
            {popoverError('updates')}
          </SettingChip>
        </Inline>
        {(['schedule', 'hours', 'updates'] as const).map(errorLine)}
      </Stack>

      <Disclosure summary="More options" open={more} onOpenChange={setMore}>
        <Stack>
          {form.schedule !== null && <>
            <RadioGroup label="Schedule" appearance="segmented" value={form.schedule.kind} disabled={disabled}
              onChange={value => {
                if (value === 'interval' && form.schedule?.kind !== 'interval') update('schedule', { kind: 'interval', every: '1h' });
                if (value === 'cron' && form.schedule?.kind !== 'cron') update('schedule', { kind: 'cron', expr: '0 8 * * 1-5', tz: browserTimeZone() ?? 'UTC' });
              }}
              options={[{ value: 'interval', label: 'Interval' }, { value: 'cron', label: 'Custom schedule' }]} />
            {form.schedule.kind === 'interval'
              ? textInput('Interval', 'customSchedule', form.schedule.every, value => update('schedule', { kind: 'interval', every: value }),
                { key: 'every', placeholder: '45m', help: 'A number and a unit: m for minutes, h for hours, d for days.' })
              : <Grid columns={{ base: 1, md: 2 }} gap="md">
                {textInput('Cron expression', 'customSchedule', form.schedule.expr, value => {
                  if (form.schedule?.kind === 'cron') update('schedule', { ...form.schedule, expr: value });
                }, { key: 'expr', error: false })}
                {textInput('Time zone', 'customSchedule', form.schedule.tz, value => {
                  if (form.schedule?.kind === 'cron') update('schedule', { ...form.schedule, tz: value });
                }, { key: 'tz', focus: false, error: false })}
              </Grid>}
            {form.schedule.kind === 'cron' && errorLine('customSchedule')}
            {form.schedule.kind === 'cron' && <Text role="caption">
              {(() => { const words = describeCron(form.schedule.expr); return words.kind === 'described' ? words.text : 'Custom schedule'; })()} · {form.schedule.tz}
            </Text>}
          </>}
          {form.activeHours && textInput('Active hours time zone', 'hoursZone', form.activeHours.tz,
            value => { if (form.activeHours) update('activeHours', { ...form.activeHours, tz: value }); })}
          {form.webhook !== null && <>
            {textInput('Address name', 'address', form.webhook.path, value => {
              if (form.webhook !== null) update('webhook', { ...form.webhook, path: value });
            }, { maxLength: 128, help: 'The end of the web address the other app sends updates to.' })}
            {textInput('Only these kinds of updates', 'events', eventsDraft, editEvents,
              { placeholder: 'push, issue_comment', help: 'Event names, separated by commas. Leave it empty for every update.' })}
            {hasAddress && canEdit && routineId !== undefined && (
              <WebhookAddressFields key={`${agentId}/${routineId}`} agentId={agentId} routineId={routineId}
                path={form.webhook.path} saved={savedWebhook} disabled={disabled} onPendingChange={setAddressBusy} />
            )}
          </>}
          {(form.kind === 'repeat' || shown.has('conversation')) && (
            <RadioGroup label="Memory between runs" appearance="segmented" value={form.conversation} disabled={disabled}
              ref={register('conversation')} error={fieldError('conversation')}
              onChange={value => update('conversation', value)}
              options={[{ value: 'per-fire', label: 'Start fresh each time' }, { value: 'shared', label: 'Keep one running conversation' }]} />
          )}
          {showQuiet && textInput('Quiet word (optional)', 'quietWord', form.silenceToken ?? '',
            value => update('silenceToken', value === '' ? null : value),
            { maxLength: 128, help: `When ${agentName}’s reply starts or ends with this word, we drop the reply and mark the run as finished quietly. Leave it empty to keep every reply.` })}
          {showQuietLength && textInput('Treat replies this short as quiet', 'quietLength', form.silenceMaxChars,
            value => update('silenceMaxChars', Number(value)),
            { type: 'number', help: 'In characters, not counting the quiet word. A longer reply is kept even when it has the quiet word.' })}
          <TextArea label="Note for you (optional)" ref={register('description')} rows={2} maxLength={2048}
            value={form.description} disabled={disabled} onChange={value => update('description', value)}
            error={fieldError('description')} />
          {mode === 'create' && (
            <Switch label="Start right away" checked={form.enabled} disabled={disabled} onChange={on => update('enabled', on)} />
          )}
        </Stack>
      </Disclosure>

      {errorLine('form')}
      {error && (
        <Notice
          tone="danger"
          {...(conflict && onReload ? { action: { label: 'Reload and discard my changes', onClick: onReload } } : {})}
        >
          {taskSaveError(errorCode, refusedField !== null && refusedField !== 'form')}
          {uncertain && <Text>{mode === 'edit' ? 'We couldn’t confirm the result. Save sends the same change again.'
            : 'We couldn’t confirm the result. Try again sends the same change.'}</Text>}
        </Notice>
      )}
      {!canEdit && <Notice tone="info">You don’t have permission to edit this task.</Notice>}

      {/* Busy keeps the submit's name and its focus, and swallows presses: one save at a time. */}
      {mode === 'create' ? (
        <FormActions submitLabel={uncertain ? 'Try again' : 'Start task'} busy={busy} disabled={addressBusy || !canEdit}
          onCancel={onCancel} />
      ) : (
        // After a save we couldn't confirm, the old values may not be what's saved: Discard reads it again (R8).
        <SaveBar dirty={dirty} busy={busy} disabled={addressBusy || !canEdit} warning={saveWarning}
          onDiscard={uncertain && onReload ? onReload : () => { reset(); setAttempted(false); setChip(null); }} />
      )}
    </Form>
  );
}
