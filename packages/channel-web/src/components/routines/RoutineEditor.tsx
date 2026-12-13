import { useEffect, useId, useState } from 'react';
import {
  RoutineDefinitionSchema,
  activeHoursWriteIssue,
  editableDefinition,
  isTaskKind,
  ROUTINE_GOOD_WHEN_MAX_CHARS,
  type RoutineDefinition,
  type RoutineView,
  type RoutineUpsertDefaultInput,
} from '@ax/routines-contract';
import { routineApi } from '@/lib/routines';
import { useLeaveGuard } from '@/lib/leave-guard';
import { describeCron } from '@/lib/cron-describe';
import { TASK_KIND_LABELS } from '@/lib/task-kinds';
import { browserTimeZone } from '@/lib/task-finish-by';
import { TaskForm, type TaskAgentChoice } from '@/components/workspace/TaskForm';
import { ActiveHoursDaySelector } from './ActiveHoursDaySelector';
import { WebhookAddressFields } from './WebhookAddressFields';
import { changed, useRoutineDraft } from './use-routine-draft';
import {
  AsyncState,
  Button as AxButton,
  Checkbox,
  Disclosure,
  Fieldset,
  Form,
  FormActions,
  Grid,
  Inline,
  Notice,
  RadioGroup,
  SaveBar,
  Stack,
  Switch,
  Text,
  TextArea,
  TextField,
} from '@project-ax/ui';

interface Props {
  mode: 'create' | 'edit';
  agentId: string;
  agentName: string;
  routine?: Pick<RoutineView, 'routineId'> | undefined;
  taskMode?: boolean;
  /** Tasks only: the agents a new task may go to, drawn as the form's agent chip. */
  agentChoices?: TaskAgentChoice | undefined;
  onSaved: (routine: RoutineView) => void;
  onCancel: () => void;
  onPendingChange?: ((pending: boolean) => void) | undefined;
}
interface DefaultProps {
  initial?: RoutineDefinition | RoutineUpsertDefaultInput;
  onSave: (definition: RoutineUpsertDefaultInput) => Promise<unknown>;
  onSaved: () => void;
  onCancel: () => void;
  onPendingChange?: ((pending: boolean) => void) | undefined;
}
const empty = (taskMode = false): RoutineDefinition => ({
  name: '',
  description: '',
  promptBody: '',
  enabled: true,
  schedule: taskMode ? { kind: 'interval', every: '1h' } : {
    kind: 'cron',
    expr: '0 8 * * 1-5',
    tz: browserTimeZone() ?? 'UTC',
  },
  webhook: null,
  activeHours: null,
  silenceToken: null,
  silenceMaxChars: 300,
  conversation: 'per-fire',
  kind: taskMode ? 'stay-on-top' : 'repeat',
  goodWhen: taskMode ? '' : null,
});
export function RoutineEditor(props: Props) {
  const [loadedState, setLoaded] = useState<RoutineView | null>(null);
  const loaded = props.mode === 'edit' && loadedState?.agentId === props.agentId && loadedState.routineId === props.routine?.routineId ? loadedState : null;
  const [loadError, setLoadError] = useState(false);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (props.mode !== 'edit' || !props.routine) return;
    let active = true;
    setLoaded(null);
    setLoadError(false);
    void routineApi
      .get({ agentId: props.agentId, routineId: props.routine.routineId })
      .then((r) => {
        if (active) setLoaded(r);
      })
      .catch(() => {
        if (active) setLoadError(true);
      });
    return () => {
      active = false;
    };
  }, [props.agentId, props.mode, props.routine?.routineId, generation]);
  if (props.mode === 'edit' && loaded === null)
    return (
      <AsyncState
        status={loadError ? 'error' : 'loading'}
        skeleton="block"
        loadingLabel="Loading routine"
        error={{ message: 'We couldn’t load this routine.', onRetry: () => setGeneration((v) => v + 1) }}
      />
    );
  const shared = {
    initial: loaded ? editableDefinition(loaded) : empty(props.taskMode),
    agentId: props.agentId,
    routineId: loaded?.routineId,
    agentName: props.agentName,
    canEdit: loaded?.permissions.edit ?? true,
    mode: props.mode,
    onCancel: props.onCancel,
    onSaved: (result: unknown) => props.onSaved(result as RoutineView),
    onReload: () => setGeneration((v) => v + 1),
    onPendingChange: props.onPendingChange,
    save: async (definition: RoutineDefinition, requestId: string) =>
      loaded
        ? routineApi.update({
            agentId: props.agentId,
            routineId: loaded.routineId,
            requestId,
            expectedRevision: loaded.revision,
            patch: changed(definition, editableDefinition(loaded)),
          })
        : routineApi.create({ agentId: props.agentId, requestId, definition }),
  };
  // A task gets the minimal Tasks form; both send the same definition through `save`.
  return props.taskMode
    ? <TaskForm key={loaded?.revision ?? 'create'} {...shared} agentChoices={props.agentChoices} />
    : <RoutineForm key={loaded?.revision ?? 'create'} {...shared} />;
}
/** Defaults share the fields; their existing catalog remains interval-only. */
export function DefaultRoutineEditor(props: DefaultProps) {
  return (
    <RoutineForm
      initial={props.initial ? RoutineDefinitionSchema.parse(props.initial) : {
        ...empty(), schedule: { kind: 'interval', every: '1h' }, webhook: null,
      }}
      agentName="The agent"
      mode={props.initial ? 'edit' : 'create'}
      defaults
      onCancel={props.onCancel}
      onSaved={props.onSaved}
      onPendingChange={props.onPendingChange}
      save={async (definition) => {
        if (definition.schedule?.kind !== 'interval') return;
        const { schedule, webhook: _webhook, ...fields } = definition;
        await props.onSave({ ...fields, kind: 'repeat', goodWhen: null, trigger: schedule });
      }}
    />
  );
}
function RoutineForm({
  initial,
  agentId,
  routineId,
  agentName,
  mode,
  defaults = false,
  canEdit = true,
  save,
  onSaved,
  onCancel,
  onReload,
  onPendingChange,
}: {
  initial: RoutineDefinition;
  agentId?: string | undefined;
  routineId?: string | undefined;
  agentName: string;
  mode: 'create' | 'edit';
  defaults?: boolean;
  canEdit?: boolean;
  save: (definition: RoutineDefinition, requestId: string) => Promise<unknown>;
  onSaved: (result: unknown) => void;
  onCancel: () => void;
  onReload?: () => void;
  onPendingChange?: ((pending: boolean) => void) | undefined;
}) {
  const id = useId();
  const [optional, setOptional] = useState(false);
  const {
    form, eventsDraft, draftDefinition, validation, dirty, disabled, error, invalidField,
    conflict, busy, uncertain, addressBusy, setAddressBusy, update, editEvents,
    toggleSchedule, toggleWebhook, submit, reset, cancelsWaitingUpdates,
  } = useRoutineDraft({ initial, mode, canEdit, save, onSaved, onPendingChange });
  // On a page (S6b-3a) leaving with edits, or while a save is in flight or unconfirmed, asks first. The defaults
  // dialog (Task 7) keeps its own Cancel and blocks while pending, so it takes no part.
  useLeaveGuard(!defaults && (dirty || busy || uncertain || addressBusy));
  // A saved routine saves through the save bar, whose warning says what Save cancels; the other footers keep the notice.
  const barWarning = mode === 'edit' && !defaults;
  const invalid = addressBusy || !canEdit || (!uncertain && !validation.success);
  // Neither the host (core's TOOL_FIELDS) nor RoutineApiError can name
  // goodWhen, so its invalid state is the contract's own check here, which
  // already keeps Save off (TASK-953, row 10).
  const firstIssue =
    !validation.success && (dirty || activeHoursWriteIssue(draftDefinition.activeHours) !== null) ? validation.error.issues[0] : undefined;
  const goodWhenInvalid = firstIssue?.path[0] === 'goodWhen';
  const activeDaysInvalid = (firstIssue?.path[0] === 'activeHours' && firstIssue?.path[1] === 'days') || invalidField === 'activeHours.days';
  // The form-level issue line below names what's wrong; a field it's about is invalid and points at it.
  const issueShown = !validation.success && firstIssue !== undefined && !activeDaysInvalid;
  function textField(
    label: string,
    value: string | number,
    field: string,
    onChange: (value: string) => void,
    options: { type?: 'number'; maxLength?: number; disabled?: boolean } = {},
  ) {
    const issue = firstIssue?.path.join('.') === field || firstIssue?.path.join('.').startsWith(`${field}.`) === true;
    const invalid = invalidField === field || invalidField?.startsWith(`${field}.`) === true || issue;
    return (
      <TextField
        id={`${id}-${field}`}
        label={label}
        value={String(value)}
        onChange={onChange}
        invalid={invalid}
        aria-describedby={issue && issueShown ? `${id}-issue` : undefined}
        {...(options.type ? { type: options.type } : {})}
        {...(options.maxLength !== undefined ? { maxLength: options.maxLength } : {})}
        disabled={disabled || options.disabled === true}
      />
    );
  }
  const savedWebhook =
    initial.webhook !== null &&
    initial.webhook.path === form.webhook?.path &&
    mode === 'edit';
  const scheduleFields = (form.schedule !== null && (
          <>
            <RadioGroup
              label="Schedule"
              appearance="segmented"
              value={form.schedule.kind}
              disabled={disabled}
              onChange={value => {
                if (value === 'interval') update('schedule', { kind: 'interval', every: '1h' });
                if (value === 'cron' && !defaults) update('schedule', { kind: 'cron', expr: '0 8 * * 1-5', tz: browserTimeZone() ?? 'UTC' });
              }}
              options={[
                { value: 'interval', label: 'Interval' },
                ...(defaults ? [] : [{ value: 'cron' as const, label: 'Custom schedule' }]),
              ]}
            />
            {form.schedule.kind === 'interval' && textField('Interval', form.schedule.every, 'schedule.every', value => update('schedule', { kind: 'interval', every: value }))}
            {form.schedule.kind === 'cron' && (
              <>
                <Grid columns={{ base: 1, md: 2 }} gap="md">
                  {textField('Cron expression', form.schedule.expr, 'schedule.expr', value => { if (form.schedule?.kind === 'cron') update('schedule', { ...form.schedule, expr: value }); })}
                  {textField('Time zone', form.schedule.tz, 'schedule.tz', value => { if (form.schedule?.kind === 'cron') update('schedule', { ...form.schedule, tz: value }); })}
                </Grid>
                <Text role="caption">{describeCron(form.schedule.expr).kind === 'described' ? (describeCron(form.schedule.expr) as { text: string }).text : 'Custom schedule'} · {form.schedule.tz}</Text>
              </>
            )}
          </>
        ));
  const conversationFields = (
          <RadioGroup
            label="Conversation"
            appearance="segmented"
            value={form.conversation}
            disabled={disabled}
            onChange={(v) => update('conversation', v)}
            options={[
              { value: 'per-fire', label: 'New each run' },
              { value: 'shared', label: 'One ongoing thread' },
            ]}
            description={
              form.conversation === 'per-fire'
                ? 'Each run starts in a fresh conversation.'
                : 'Runs continue in one ongoing conversation.'
            }
          />);
  const hoursFields = (<>
              <Switch
                id={`${id}-hours`}
                label="Active hours"
                checked={form.activeHours !== null}
                disabled={disabled || form.schedule === null}
                description={form.webhook !== null ? (isTaskKind(form.kind) ? 'Updates received outside active hours wait for the next active window.' : 'App updates run when received. Active hours apply to the schedule.') : undefined}
                onChange={(v) =>
                  update(
                    'activeHours',
                    v
                      ? {
                          start: '09:00',
                          end: '17:00',
                          tz: browserTimeZone() ?? 'UTC',
                        }
                      : null,
                  )
                }
              />
              {form.activeHours && (
                <>
                {/* The Fieldset names the day buttons and carries their help and error. */}
                <Fieldset
                  legend="Active days"
                  description="Selected days name when the window starts. Overnight hours continue into the next morning."
                  error={activeDaysInvalid ? 'Choose at least one active day.' : undefined}
                >
                  <ActiveHoursDaySelector value={form.activeHours.days} disabled={disabled}
                    invalid={activeDaysInvalid}
                    inFieldset
                    onChange={days => { if (form.activeHours) update('activeHours', { ...form.activeHours, days }); }} />
                </Fieldset>
                <Grid columns={{ base: 1, md: 3 }} gap="md">
                  {textField(
                    'Start',
                    form.activeHours.start,
                    'activeHours.start',
                    (v) => {
                      if (form.activeHours)
                        update('activeHours', {
                          ...form.activeHours,
                          start: v,
                        });
                    },
                  )}
                  {textField(
                    'End',
                    form.activeHours.end,
                    'activeHours.end',
                    (v) => {
                      if (form.activeHours)
                        update('activeHours', { ...form.activeHours, end: v });
                    },
                  )}
                  {textField(
                    'Active hours time zone',
                    form.activeHours.tz,
                    'activeHours.tz',
                    (v) => {
                      if (form.activeHours)
                        update('activeHours', { ...form.activeHours, tz: v });
                    },
                  )}
                </Grid>
                </>
              )}</>);
  return (
    <Form onSubmit={() => void submit()}>
      {isTaskKind(form.kind) && (
        <Text role="meta">
          {TASK_KIND_LABELS[form.kind]}
        </Text>
      )}
      <Text role="meta">
        {isTaskKind(form.kind) ? `${agentName} checks in on schedule and batches updates from connected apps.` : `${agentName} runs this work on its schedule or when an app sends an update.`}
      </Text>
      <Stack>
        <Grid columns={{ base: 1, md: 2 }} gap="md">
          {textField('Name', form.name, 'name', (v) => update('name', v), {
            maxLength: 128,
            disabled: defaults && mode === 'edit',
          })}
          {textField(
            'Description',
            form.description,
            'description',
            (v) => update('description', v),
            { maxLength: 2048 },
          )}
        </Grid>
        <TextArea
          id={`${id}-promptBody`}
          label={`What should ${agentName} do?`}
          rows={3}
          value={form.promptBody}
          onChange={(v) => update('promptBody', v)}
          disabled={disabled}
          invalid={invalidField === 'promptBody'}
        />
        {isTaskKind(form.kind) && (
          <TextArea
            id={`${id}-goodWhen`}
            label="Going well when"
            rows={2}
            maxLength={ROUTINE_GOOD_WHEN_MAX_CHARS}
            value={form.goodWhen ?? ''}
            onChange={(v) => update('goodWhen', v)}
            disabled={disabled}
            invalid={goodWhenInvalid}
            aria-describedby={goodWhenInvalid && issueShown ? `${id}-issue` : undefined}
          />
        )}
        {!defaults && (
          <Fieldset legend="When to run">
            <Checkbox
              id={`${id}-scheduled`}
              label="On a schedule"
              checked={form.schedule !== null}
              disabled={disabled || isTaskKind(form.kind)}
              description={isTaskKind(form.kind) ? 'The schedule stays on for full check-ins, even if an app misses an update.' : undefined}
              onChange={toggleSchedule}
            />
            <Checkbox
              id={`${id}-updates`}
              label="When another app sends an update"
              checked={form.webhook !== null}
              disabled={disabled}
              onChange={toggleWebhook}
            />
          </Fieldset>
        )}
        {scheduleFields}
        {form.webhook !== null && (
          <>
            {isTaskKind(form.kind) && <>
              {textField('Respond within', form.webhook.respondWithin ?? '5m', 'webhook.respondWithin', value => {
                if (form.webhook !== null) update('webhook', { ...form.webhook, respondWithin: value });
              }, { maxLength: 32 })}
              <Text role="caption">Batch app updates into one check-in. Use 1m to 24h; 5m means fewer check-ins on a busy day. Extra waiting batches follow after the current check-in.</Text>
            </>}
            <Grid columns={{ base: 1, md: 2 }} gap="md">
              {textField(
                'Webhook path',
                form.webhook.path,
                'webhook.path',
                (v) => {
                  if (form.webhook !== null)
                    update('webhook', { ...form.webhook, path: v });
                },
                { maxLength: 128 },
              )}
              {textField(
                'Events (comma-separated)',
                eventsDraft,
                'webhook.events',
                editEvents,
              )}
            </Grid>
            {/* The secret row lives on the saved routine in the list (RoutinesList), shown once it's opened there, not in this form. */}
            <Text role="caption">If the app signs its updates, open the routine in the list after saving and paste its signing secret there.</Text>
            {agentId && canEdit && <WebhookAddressFields key={`${agentId}/${routineId ?? 'create'}`} agentId={agentId} routineId={initial.webhook === null ? undefined : routineId}
              path={form.webhook.path} saved={savedWebhook} disabled={disabled} onPendingChange={setAddressBusy} />}
          </>
        )}
        {conversationFields}
        <Disclosure summary="Optional settings" open={optional} onOpenChange={setOptional}>
          <Stack>
            {hoursFields}
            {textField(
              'Silence token',
              form.silenceToken ?? '',
              'silenceToken',
              (v) => update('silenceToken', v === '' ? null : v),
              { maxLength: 128 },
            )}
            {textField(
              'Maximum quiet response characters',
              form.silenceMaxChars,
              'silenceMaxChars',
              (v) => update('silenceMaxChars', Number(v)),
              { type: 'number' },
            )}
          </Stack>
        </Disclosure>
        <Switch
          id={`${id}-enabled`}
          label="Enabled"
          checked={form.enabled}
          disabled={disabled}
          onChange={(v) => update('enabled', v)}
        />
      </Stack>
      {/* TASK-1037. This form makes the same save as the Tasks form, so the same changes cancel a saved
          Repeat's waiting app updates, and it says so by Save too. It has no kind control. */}
      {cancelsWaitingUpdates && !barWarning && (
        <Stack id={`${id}-save-waiting`}>
          <Notice tone="warning">Saving these changes cancels any app updates still waiting to run.</Notice>
        </Stack>
      )}
      {error && (
        <Notice
          tone="danger"
          {...(conflict && onReload ? { action: { label: 'Reload and discard my changes', onClick: onReload } } : {})}
        >
          {error}
          {uncertain && (
            <p>
              {mode === 'edit' && !defaults
                ? 'We couldn’t confirm the result. Save sends the same change again.'
                : 'We couldn’t confirm the result. Try again sends the same change.'}
            </p>
          )}
        </Notice>
      )}
      {!validation.success && issueShown && (
        <p id={`${id}-issue`} className="text-sm text-destructive" role="status">
          {validation.error.issues[0]?.message}
        </p>
      )}
      {!canEdit && (
        <Notice tone="info">You don’t have permission to edit this task.</Notice>
      )}
      {defaults ? (
        /* The defaults dialog (Task 7) keeps its own two buttons until it moves onto a page too. */
        <Inline justify="end">
          <AxButton disabled={busy || uncertain || addressBusy} onClick={onCancel}>
            Cancel
          </AxButton>
          <AxButton
            intent="primary"
            type="submit"
            busy={busy}
            disabled={addressBusy || !canEdit || (!uncertain && (!validation.success || (mode === 'edit' && !dirty)))}
          >
            {uncertain ? 'Try again' : mode === 'create' ? 'Create routine' : 'Save'}
          </AxButton>
        </Inline>
      ) : mode === 'create' ? (
        <FormActions submitLabel={uncertain ? 'Try again' : 'Create'} busy={busy} disabled={invalid} onCancel={onCancel} />
      ) : (
        <SaveBar
          dirty={dirty}
          busy={busy}
          disabled={invalid}
          warning={cancelsWaitingUpdates ? 'Saving these changes cancels any app updates still waiting to run.' : undefined}
          onDiscard={reset}
        />
      )}
    </Form>
  );
}
