import { useEffect, useMemo, useRef, useState } from 'react';
import {
  REPEAT_CONFIGURATION_FIELDS,
  RoutineDefinitionSchema,
  activeHoursWriteIssue,
  repeatScheduleWriteIssue,
  type RoutineDefinition,
  type RoutinePatch,
  type RoutineSchedule,
  type WebhookTrigger,
} from '@ax/routines-contract';
import { RoutineApiError, type RoutineErrorCode } from '@/lib/routines';

const editableKeys = [
  'name',
  'description',
  'promptBody',
  'enabled',
  'schedule',
  'webhook',
  'activeHours',
  'silenceToken',
  'silenceMaxChars',
  'conversation',
  'kind',
  'goodWhen',
] as const;
export function changed(
  form: RoutineDefinition,
  loaded: RoutineDefinition,
): RoutinePatch {
  const patch: RoutinePatch = {};
  for (const key of editableKeys)
    if (JSON.stringify(form[key]) !== JSON.stringify(loaded[key]))
      Object.assign(patch, { [key]: form[key] });
  return patch;
}

/**
 * One routine draft: its state, its validation and its single logical save.
 * The Settings routine form and the Tasks form draw it differently, but both
 * edit and send exactly this, so a task saves the same definition through the
 * same calls whichever form wrote it. It also says whether that save cancels a
 * saved Repeat's waiting app updates (`cancelsWaitingUpdates`).
 */
export function useRoutineDraft({
  initial,
  mode,
  canEdit,
  save,
  onSaved,
  onPendingChange,
}: {
  initial: RoutineDefinition;
  mode: 'create' | 'edit';
  canEdit: boolean;
  save: (definition: RoutineDefinition, requestId: string) => Promise<unknown>;
  onSaved: (result: unknown) => void;
  onPendingChange?: ((pending: boolean) => void) | undefined;
}) {
  const [form, setForm] = useState(initial);
  const [eventsDraft, setEventsDraft] = useState(
    (initial.webhook?.events ?? []).join(', '),
  );
  const [error, setError] = useState<string | null>(null);
  // Which refusal `error` words, so a form can say it its own way; null when it wasn't the host's.
  const [errorCode, setErrorCode] = useState<RoutineErrorCode | null>(null);
  const [invalidField, setInvalidField] = useState<string | undefined>();
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [addressBusy, setAddressBusy] = useState(false);
  const scheduleDraft = useRef<RoutineSchedule>(initial.schedule ?? { kind: 'interval', every: '1h' });
  const webhookDraft = useRef<WebhookTrigger>(initial.webhook ?? { kind: 'webhook', path: '/project-updates' });
  const hoursDraft = useRef(initial.activeHours);
  // TASK-1037. What the last switch from Repeat to a task kind changed, so a switch back can undo it.
  const leftRepeat = useRef<{ conversation: RoutineDefinition['conversation']; filledSchedule: RoutineSchedule | null } | null>(null);
  // TASK-1040. What the last switch from a task kind to Repeat cleared, so a switch back can put it back:
  // the going-well line, and the webhook draft before its response time was taken off (`cleared` is the
  // copy without it, so a switch back can tell whether the webhook was edited while it was a Repeat).
  const leftTask = useRef<{ goodWhen: RoutineDefinition['goodWhen']; webhook: WebhookTrigger; cleared: WebhookTrigger } | null>(null);
  const flight = useRef(false);
  // Exact payload and request ID survive a response-loss retry. Draft controls freeze meanwhile.
  const operation = useRef<{
    requestId: string;
    definition: RoutineDefinition;
  } | null>(null);
  // Keep separators in the input; normalize only the definition being validated/saved.
  const draftDefinition = useMemo(() => {
    if (form.webhook === null) return form;
    const { events: loaded, ...webhook } = form.webhook;
    const events = eventsDraft
      .split(',')
      .map((event) => event.trim())
      .filter(Boolean);
    // TASK-1037. A filter that still says what was loaded leaves the webhook as loaded: its key order and
    // a stored empty list included. A rewritten one would read as a change: an untouched form would be
    // dirty (Save would send an empty patch, which the host refuses) and show a false cancel notice while
    // invalid, and for a stored empty list a name edit would send the webhook too, cancelling a Repeat's
    // waiting app updates.
    if (JSON.stringify(loaded ?? []) === JSON.stringify(events)) return form;
    return { ...form, webhook: events.length ? { ...form.webhook, events } : webhook };
  }, [form, eventsDraft]);
  const validation = useMemo(() => {
    const parsed = RoutineDefinitionSchema.safeParse(draftDefinition);
    if (parsed.success) {
      const issue = activeHoursWriteIssue(parsed.data.activeHours);
      if (issue !== null) return { success: false as const, error: { issues: [{ path: ['activeHours', 'end'], message: issue }] } };
    }
    if (parsed.success && parsed.data.kind === 'repeat') {
      const issue = repeatScheduleWriteIssue(parsed.data.schedule, mode === 'edit' ? initial.schedule : undefined);
      if (issue !== null) return { success: false as const, error: { issues: [{ path: ['schedule', 'expr'], message: issue }] } };
    }
    return parsed;
  }, [draftDefinition, initial.schedule, mode]);
  const dirty = Object.keys(changed(draftDefinition, initial)).length > 0;
  // TASK-1037. A saved Repeat with app updates queues each update, and the host cancels the ones still
  // waiting when a save changes a field they were accepted under (REPEAT_CONFIGURATION_FIELDS). Read from
  // the definition the save sends (as `submit` builds it and RoutineEditor diffs it). A Repeat saved
  // without app updates, a task (its updates are task events) and a new task have nothing waiting to cancel.
  const sending = changed(validation.success ? validation.data : draftDefinition, initial);
  const cancelsWaitingUpdates = mode === 'edit' && initial.kind === 'repeat' && initial.webhook !== null
    && REPEAT_CONFIGURATION_FIELDS.some(field => field in sending);
  const disabled = busy || uncertain || addressBusy || !canEdit;
  useEffect(() => {
    onPendingChange?.(busy || uncertain || addressBusy);
  }, [busy, uncertain, addressBusy, onPendingChange]);
  function clearErrors() {
    setError(null);
    setErrorCode(null);
    setInvalidField(undefined);
  }
  function update<K extends keyof RoutineDefinition>(
    key: K,
    value: RoutineDefinition[K],
  ) {
    if (key === 'schedule' && value !== null) scheduleDraft.current = value as RoutineSchedule;
    if (key === 'webhook' && value !== null) webhookDraft.current = value as WebhookTrigger;
    if (key === 'activeHours') hoursDraft.current = value as RoutineDefinition['activeHours'];
    setForm((f) => ({ ...f, [key]: value }));
    clearErrors();
  }
  function editEvents(value: string) {
    setEventsDraft(value);
    clearErrors();
  }
  function toggleSchedule(on: boolean) {
    if (!on) {
      if (form.schedule !== null) scheduleDraft.current = form.schedule;
      hoursDraft.current = form.activeHours;
    }
    setForm(f => ({ ...f, schedule: on ? scheduleDraft.current : null, activeHours: on ? hoursDraft.current : null }));
    clearErrors();
  }
  function toggleWebhook(on: boolean) {
    if (!on && form.webhook !== null) webhookDraft.current = form.webhook;
    update('webhook', on ? webhookDraft.current : null);
  }
  /**
   * A task keeps a schedule and a fresh conversation; Repeat has no response timing or going-well line.
   * Leaving Repeat for a task kind forces a fresh conversation and, when the Repeat had no schedule,
   * fills in an hourly one. Leaving a task kind for Repeat clears the going-well line and the response
   * time. Coming back undoes what leaving did: the schedule only while it is still the one filled in and
   * no active hours need it, and the webhook as it was unless it was edited meanwhile (then the edit gets
   * its response time back). So a switch away and back changes nothing: a changed conversation would
   * cancel a saved Repeat's waiting app updates (TASK-1037), and a lost response time would save as the
   * 5-minute default (TASK-1040).
   */
  function changeKind(value: RoutineDefinition['kind']) {
    const toRepeat = value === 'repeat';
    const back = !toRepeat && form.kind === 'repeat' ? leftTask.current : null;
    if (toRepeat) {
      const { respondWithin: _respondWithin, ...cleared } = webhookDraft.current;
      if (form.kind !== 'repeat') leftTask.current = { goodWhen: form.goodWhen, webhook: webhookDraft.current, cleared };
      webhookDraft.current = cleared;
    } else if (back !== null) {
      const { respondWithin } = back.webhook;
      const now = webhookDraft.current;
      webhookDraft.current = now === back.cleared ? back.webhook
        : respondWithin === undefined ? now : { ...now, respondWithin };
      leftTask.current = null;
    }
    const webhook = webhookDraft.current;
    const left = toRepeat ? leftRepeat.current : null;
    const hourly: RoutineSchedule = { kind: 'interval', every: '1h' };
    if (toRepeat) leftRepeat.current = null;
    else if (form.kind === 'repeat') leftRepeat.current = { conversation: form.conversation, filledSchedule: form.schedule === null ? hourly : null };
    setForm(f => ({ ...f, kind: value, goodWhen: toRepeat ? null : (back?.goodWhen ?? f.goodWhen ?? ''),
      schedule: toRepeat
        ? (left !== null && left.filledSchedule !== null && f.schedule === left.filledSchedule && f.activeHours === null ? null : f.schedule)
        : (f.schedule ?? hourly),
      webhook: f.webhook !== null && (toRepeat || back !== null) ? webhook : f.webhook,
      conversation: toRepeat ? (left?.conversation ?? f.conversation) : 'per-fire' }));
    clearErrors();
  }
  /**
   * Discard (S6b-3a): the draft goes back to `initial`, the values it was opened with, as if just opened. Errors and an
   * unconfirmed save's request go with it; a save in flight is left to land.
   */
  function reset() {
    if (flight.current) return;
    scheduleDraft.current = initial.schedule ?? { kind: 'interval', every: '1h' };
    webhookDraft.current = initial.webhook ?? { kind: 'webhook', path: '/project-updates' };
    hoursDraft.current = initial.activeHours;
    leftRepeat.current = null;
    leftTask.current = null;
    operation.current = null;
    setForm(initial);
    setEventsDraft((initial.webhook?.events ?? []).join(', '));
    setUncertain(false);
    setConflict(false);
    clearErrors();
  }
  async function submit() {
    if (
      flight.current ||
      !canEdit ||
      (!operation.current &&
        (!validation.success || (mode === 'edit' && !dirty)))
    )
      return;
    flight.current = true;
    setBusy(true);
    clearErrors();
    setConflict(false);
    operation.current ??= {
      requestId: crypto.randomUUID(),
      definition: validation.success ? validation.data : draftDefinition,
    };
    try {
      const result = await save(operation.current.definition, operation.current.requestId);
      operation.current = null;
      setUncertain(false);
      onSaved(result);
    } catch (e) {
      const safe = e instanceof RoutineApiError;
      setError(safe ? e.message : 'We couldn’t save this routine. Try again.');
      setErrorCode(safe ? e.code : null);
      setInvalidField(safe ? e.field : undefined);
      setConflict(safe && e.code === 'revision-conflict');
      if (!safe || e.status === 0 || e.status >= 500) setUncertain(true);
      else {
        operation.current = null;
        setUncertain(false);
      }
    } finally {
      flight.current = false;
      setBusy(false);
    }
  }
  return {
    form,
    eventsDraft,
    draftDefinition,
    validation,
    dirty,
    cancelsWaitingUpdates,
    disabled,
    error,
    errorCode,
    invalidField,
    conflict,
    busy,
    uncertain,
    addressBusy,
    setAddressBusy,
    update,
    editEvents,
    toggleSchedule,
    toggleWebhook,
    changeKind,
    submit,
    reset,
  };
}

/** TASK-1037. Said by Save (the save bar's warning, or a notice by the button) when a save would cancel a saved Repeat's waiting app updates. */
export const SAVE_CANCELS_WAITING = 'Saving these changes cancels any app updates still waiting to run.';
