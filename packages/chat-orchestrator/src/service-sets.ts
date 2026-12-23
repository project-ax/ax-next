import { SERVICE_DIAGNOSIS_REASONS } from '@ax/sandbox-protocol';
import { connectorLabel, type ResolvedConnectorForOrch } from './connector-union.js';
import {
  SAFE_NAME_RE,
  serviceAddressList,
  toServiceSetService,
  type ServiceSetService,
} from './service-addresses.js';

// The names and ports below are re-checked in service-addresses.ts, a leaf the
// connector SKILL.md's services line shares. Re-exported so importers stay put.
export { SAFE_NAME_RE };
export type { ServiceSetService };

// ---------------------------------------------------------------------------
// Dev services on demand (spec §3): service sets, the note a restarted runner
// wakes up to, the line a sandbox opens with when its conversation's set is
// off or kept for a turn, and why (TASK-1240, TASK-1267), and the per-agent
// cap.
//
// A SERVICE SET is an on-demand connector's services, named by the
// connector's id. A conversation turns one on with `restart_with_services`
// (service-tools.ts); the orchestrator then folds that set into the
// conversation's sandboxes (connector-union.ts, `foldConnectorCaps`'
// `serviceSet`) until `stop_services` turns it off.
//
// The note (`buildServicesNote`) speaks with AX's voice, and quoting doesn't
// lower that authority, so it is built ONLY from host constants, set ids and
// service names re-checked against SAFE_NAME_RE (service-addresses.ts), and numeric ports. It
// never carries a connector's name or description, env values, commands or
// images (spec §8).
// ---------------------------------------------------------------------------

export interface ServiceSet {
  /** The set's id (the on-demand connector's id). What the tool takes. */
  set: string;
  /** The connector's display name, one sanitized line (`connectorLabel`). Prompt list only; never in the note. */
  label: string;
  services: ServiceSetService[];
}

/**
 * The service sets these connectors offer: every on-demand connector with at
 * least one service, in connector order, first id wins. A set id or a service
 * name outside SAFE_NAME_RE is left out (the schemas already limit both; this
 * is the second check at the point they reach the agent), and so is a port
 * that isn't one.
 */
export function listServiceSets(connectors: readonly ResolvedConnectorForOrch[]): ServiceSet[] {
  const out: ServiceSet[] = [];
  const seen = new Set<string>();
  for (const c of connectors) {
    if (c.capabilities.servicesMode !== 'on-demand') continue;
    if (!SAFE_NAME_RE.test(c.id) || seen.has(c.id)) continue;
    const services: ServiceSetService[] = [];
    for (const d of c.capabilities.services ?? []) {
      const svc = toServiceSetService(d);
      if (svc !== null) services.push(svc);
    }
    if (services.length === 0) continue;
    seen.add(c.id);
    out.push({ set: c.id, label: connectorLabel(c), services });
  }
  return out;
}

/** The set named `requested` among `sets`, or null. */
export function selectServiceSet(sets: readonly ServiceSet[], requested: string | null): ServiceSet | null {
  if (requested === null) return null;
  return sets.find((s) => s.set === requested) ?? null;
}

/** The host-note wire limit (@ax/ipc-protocol `HOST_NOTE_MAX`, mirrored: no import, I2). */
const HOST_NOTE_MAX = 4000;

/**
 * The host-written note a restarted runner opens its turn with (spec §3.2
 * step 3). One line (the runner flattens notes to one line anyway), under the
 * host-note limit; services past the budget are counted, not listed.
 */
export function buildServicesNote(set: Pick<ServiceSet, 'set' | 'services'>): string {
  const setName = SAFE_NAME_RE.test(set.set) ? set.set : 'requested';
  const list = serviceAddressList(set.services);
  const note =
    `You're now running with the ${setName} services, in a new sandbox: ${list}. ` +
    'Files you did not save before the restart are gone; the conversation is all here. ' +
    'Continue where you left off.';
  return note.length > HOST_NOTE_MAX ? note.slice(0, HOST_NOTE_MAX) : note;
}

/**
 * The restart note when no kept connector offers the set any more (deleted,
 * switched to always-on, or skipped this turn), so it was turned off. Its
 * services may still run, always-on, so the note claims nothing about them:
 * it points at the connectors' skills, whose services line says which dev
 * services this sandbox runs (TASK-1243).
 */
export const SERVICE_SET_UNAVAILABLE_NOTE =
  "You're in a new sandbox, but the service set you asked for is no longer available, so it was " +
  "turned off. Your connectors' skills say which dev services this sandbox runs. Files you did not " +
  'save before the restart are gone; the conversation is all here. If the services the person needs ' +
  "aren't there, tell them they could not be started, then continue where you left off.";

/**
 * TASK-1234 — the note when the new sandbox has no set because the connectors
 * couldn't be read just now. The conversation keeps the set for one failed
 * read, so the next sandbox tries to start it again. It's a try, not a promise:
 * a second failed read turns the set off, and a busy host or the agent's cap
 * can too. It says only that the set isn't on in this sandbox, nothing about
 * which services it runs: the connectors a skill references are resolved
 * apart from the failed list read, so one of them (a copy of the set's
 * connector switched to always-on, say) may still fold, with its services
 * (TASK-1267).
 */
export const SERVICE_SET_READ_FAILED_NOTE =
  "You're in a new sandbox, but the agent's connectors couldn't be read just now, so it may be " +
  "missing some of them, and the service set you asked for isn't on in this sandbox this time. Files " +
  "you did not save before the restart are gone; the conversation is all here. The next message's " +
  "sandbox tries to start the services again; if the connectors still can't be read then, the " +
  'services are turned off. Tell the person the services could not be started this time, then ' +
  'continue where you left off.';

/**
 * TASK-1267 — the note when the new sandbox has no set because the connectors
 * couldn't be read for the second time in a row, so the set was turned off
 * (TASK-1234's bound). No retry is promised: the set is off now. Like the
 * note above, it claims nothing about which services this sandbox runs.
 */
export const SERVICE_SET_READ_FAILED_AGAIN_NOTE =
  "You're in a new sandbox, but the agent's connectors couldn't be read again, so it may be missing " +
  'some of them, and the service set you asked for was turned off. Files you did not save before the ' +
  'restart are gone; the conversation is all here. Tell the person the services could not be started ' +
  "because the connectors couldn't be read, then continue where you left off.";

/** TASK-1267 — the note when the new sandbox found no free slot under the agent's cap, so the set was turned off. */
export const SERVICE_SET_AT_CAP_NOTE =
  "You're in a new sandbox, but this agent already has as many conversations running services as " +
  "it's allowed, so the services you asked for were turned off. Files you did not save before the " +
  'restart are gone; the conversation is all here. Tell the person the services could not be started, ' +
  'then continue where you left off.';

/**
 * TASK-1267 — the note a restart's new sandbox wakes up to when it didn't fold
 * the set it was started for: one per drop reason, each true for its reason.
 * A restart is told by this note only, never again by the prompt line.
 * `at-cap` is unreachable today: a restart's spawn reuses the slot its claim
 * took (`ServiceRestartBook.reserveForSpawn`). Its note is worded true anyway,
 * in case that changes.
 */
export function serviceSetRestartNote(reason: ServiceSetDropReason): string {
  switch (reason) {
    case 'set-unavailable':
      return SERVICE_SET_UNAVAILABLE_NOTE;
    case 'at-cap':
      return SERVICE_SET_AT_CAP_NOTE;
    case 'connectors-read-failed':
      return SERVICE_SET_READ_FAILED_NOTE;
    case 'connectors-read-failed-again':
      return SERVICE_SET_READ_FAILED_AGAIN_NOTE;
  }
}

/**
 * The system-prompt line telling the agent which sets it can start (spec §3.2:
 * "its description lists the agent's service sets"). The tool's description is
 * the same for every agent, so the per-agent list rides the prompt instead.
 * Empty when there are none. Labels are JSON-quoted, like the skipped
 * connectors line: they are admin-authored data. An outsider's turn gets no
 * labels.
 */
export function serviceSetsPromptLine(
  sets: readonly ServiceSet[],
  opts: { outsider?: boolean } = {},
): string {
  if (sets.length === 0) return '';
  // An outsider's turn (TASK-1091) hears no connector names: the set ids and
  // service names only.
  const listed = sets
    .map((s) =>
      opts.outsider === true
        ? `${JSON.stringify(s.set)} (${s.services.map((v) => v.name).join(', ')})`
        : `${JSON.stringify(s.set)} (${JSON.stringify(s.label)}: ${s.services.map((v) => v.name).join(', ')})`,
    )
    .join('; ');
  return (
    `Service sets you can start with restart_with_services: ${listed}. ` +
    'Starting one restarts your sandbox inside this turn, so save your work first (push your branch, ' +
    'or write to /files). Turn them off with stop_services.'
  );
}

/**
 * TASK-1267 — why a spawn didn't fold the conversation's set (its
 * `service_set_dropped` reason): no kept connector offers it any more,
 * no cap slot was free, or the connectors couldn't be read, once (the set
 * is kept) or twice in a row (it is turned off).
 */
export type ServiceSetDropReason =
  | 'set-unavailable'
  | 'at-cap'
  | 'connectors-read-failed'
  | 'connectors-read-failed-again';

/**
 * Why a conversation's service set isn't in its sandbox, as a sandbox is told
 * it (`serviceSetFailurePromptLine`); the orchestrator keeps the newest one per
 * conversation.
 * - TASK-1240: a sandbox carrying the set failed to open, so the set was turned
 *   off (R32). The conversation's next sandbox is told the set, and the
 *   service that failed and why when the backend named both. `service` and
 *   `reason` come as a pair or not at all.
 * - TASK-1267: a sandbox carrying the set couldn't fold its services, so the
 *   set was turned off (C2): the next sandbox is told. Or a spawn didn't fold
 *   the set (turned off, or kept over one failed read): that same sandbox is
 *   told.
 */
export interface ServiceSetFailure {
  set: string;
  service?: string;
  reason?: string;
  /**
   * Absent: a failed open (TASK-1240), the only case `service` and `reason`
   * describe. `'fold-failed'`: the sandbox carrying the set couldn't fold its
   * services (C2). A drop reason: this spawn didn't fold the set.
   */
  cause?: ServiceSetDropReason | 'fold-failed';
  /**
   * TASK-1267 — the request whose spawn dropped or kept the set (set only for
   * a drop reason). A notice that sandbox doesn't hear and spend (an outsider's
   * turn, first-run setup, a sandbox that fails to open) is heard by a later
   * one, whose own connector read may have worked: the read-failed lines speak
   * of "this sandbox" only to the spawn that found the failure
   * (`serviceSetFailurePromptLine`). Never part of the text.
   */
  reqId?: string;
}

/**
 * TASK-1267 — whether a notice's cause is a drop reason: one that describes
 * the conversation's set as it stood (turned off, or kept for a turn). A
 * later write of the set can change that, so the orchestrator retires such a
 * notice on a write that lands: a kept one on any write, a turned-off one only
 * when a set is turned on again. A failed open or fold (absent, or
 * `'fold-failed'`) describes a past failure, which stays true.
 */
export function isServiceSetDropReason(cause: ServiceSetFailure['cause']): cause is ServiceSetDropReason {
  switch (cause) {
    case 'set-unavailable':
    case 'at-cap':
    case 'connectors-read-failed':
    case 'connectors-read-failed-again':
      return true;
    case 'fold-failed':
    case undefined:
      return false;
    default: {
      // A new cause must be sorted here: a compile error, not a silent "no".
      const unsorted: never = cause;
      void unsorted;
      return false;
    }
  }
}

/** The curated reasons a backend's diagnosis may carry (@ax/sandbox-protocol). */
const KNOWN_FAILURE_REASONS: ReadonlySet<string> = new Set(Object.values(SERVICE_DIAGNOSIS_REASONS));

function isSafeName(v: unknown): v is string {
  return typeof v === 'string' && SAFE_NAME_RE.test(v);
}

function isKnownFailureReason(v: unknown): v is string {
  return typeof v === 'string' && KNOWN_FAILURE_REASONS.has(v);
}

/**
 * The failure to remember from a failed open's diagnosis. The diagnosis is
 * built from an untrusted sidecar's output (its log, for `path`), so only two
 * of its fields are read, and kept only when they check out: a service name in
 * SAFE_NAME_RE and a reason from the closed set. Never `path`, never any other
 * key.
 */
export function serviceSetFailureFrom(
  set: string,
  diagnosis: Readonly<Record<string, unknown>> | undefined,
): ServiceSetFailure {
  const service = diagnosis?.service;
  const reason = diagnosis?.reason;
  return isSafeName(service) && isKnownFailureReason(reason) ? { set, service, reason } : { set };
}

/**
 * The system-prompt line a sandbox opens with when its conversation's set is
 * off, or kept for this turn, and why: a failed open (no `cause`, TASK-1240),
 * a failed fold (`'fold-failed'`, C2) or this spawn's drop or keep (a drop
 * reason, TASK-1267), each in its own words. It speaks with AX's voice, so
 * like the services note it is built only from host constants, the set id and
 * (for a failed open) the service name re-checked against SAFE_NAME_RE
 * (JSON-quoted) and a reason from the closed set. The checks run again here,
 * because the line may be built from any object. Empty when the set id doesn't
 * pass, and for a cause this build doesn't know: a `switch`, not an object
 * lookup, since a lookup answers for `toString` (see `turnErrorLabel` in
 * @ax/core).
 *
 * `set-unavailable` claims nothing about this sandbox's services: the set's
 * connector may run them always-on now. It points at the connectors' skills,
 * whose services line says which run here (TASK-1243).
 *
 * `spawn.reqId` is the request of the spawn hearing the line (none for a
 * restart's spawn, which reuses its request's reqId). The read-failed
 * lines say "when this sandbox opened, so it may be missing some of them" only
 * when it is the request whose spawn found the failure (`failure.reqId`); any
 * later sandbox, whose own read may have worked, hears them in the past tense.
 * The reqId only picks the wording; it is never in the text.
 */
export function serviceSetFailurePromptLine(
  failure: ServiceSetFailure,
  spawn: { reqId?: string } = {},
): string {
  if (!isSafeName(failure.set)) return '';
  const s = JSON.stringify(failure.set);
  // Whether the sandbox hearing this is the one whose spawn found the cause:
  // only then is "when this sandbox opened, so it may be missing some of them"
  // true. A notice that names no request never matches.
  const thisSpawn = failure.reqId !== undefined && failure.reqId === spawn.reqId;
  switch (failure.cause) {
    case undefined: {
      const { service, reason } = failure;
      if (isSafeName(service) && isKnownFailureReason(reason)) {
        const v = JSON.stringify(service);
        return (
          `The last sandbox this conversation opened with the ${s} service set didn't start: ` +
          `dev service ${v} failed (${reason}). The set was turned off, so this sandbox has none of its services. ` +
          'Tell the person which service failed and why before calling restart_with_services again: ' +
          'it may fail the same way until its connector is fixed.'
        );
      }
      return (
        `The last sandbox this conversation opened with the ${s} service set didn't start, so the set was ` +
        'turned off and this sandbox has none of its services. Tell the person before calling ' +
        'restart_with_services again.'
      );
    }
    case 'fold-failed':
      return (
        `The last sandbox this conversation tried to open with the ${s} service set didn't start: ` +
        "its dev services couldn't be set up. The set was turned off, so this sandbox has none of its " +
        'services. Tell the person before calling restart_with_services again: it will likely fail the ' +
        'same way until an admin looks into it.'
      );
    case 'set-unavailable':
      return (
        `This conversation had the ${s} service set on, but the agent's connectors don't offer it any ` +
        "more (its connector was removed or changed, or isn't signed in), so it was turned off. Your " +
        "connectors' skills say which dev services this sandbox runs; if the person needs ones that " +
        "aren't there, tell them."
      );
    case 'at-cap':
      return (
        `This conversation's ${s} service set was turned off: this agent already has as many ` +
        "conversations running services as it's allowed, so this sandbox has none of its services. If the " +
        'person needs them, tell them; they can ask you to start them again later.'
      );
    case 'connectors-read-failed':
      return thisSpawn
        ? "The agent's connectors couldn't be read when this sandbox opened, so it may be missing some of " +
            `them, and the ${s} service set isn't on in this sandbox this time. The set is still on for this ` +
            "conversation: the next message's sandbox tries to start it again, and if the connectors still " +
            "can't be read then, the set is turned off. If the person needs those services now, tell them " +
            "they couldn't be started this time."
        : "The agent's connectors couldn't be read for an earlier sandbox in this conversation, so the " +
            `${s} service set isn't on in this sandbox. The set is still on for this conversation: the ` +
            "next message's sandbox tries to start it again. If the person needs those services now, tell " +
            "them they couldn't be started this time.";
    case 'connectors-read-failed-again':
      return thisSpawn
        ? "The agent's connectors couldn't be read again when this sandbox opened, so it may be missing " +
            `some of them, and this conversation's ${s} service set was turned off: it isn't on in this ` +
            'sandbox. If the person needs those services, tell them they were turned off because the ' +
            "connectors couldn't be read; they can ask you to start them again later."
        : `The agent's connectors couldn't be read twice in a row, so this conversation's ${s} service ` +
            "set was turned off and isn't on in this sandbox. If the person needs those services, tell them " +
            "they were turned off because the connectors couldn't be read; they can ask you to start them " +
            'again later.';
    default:
      return '';
  }
}

/** How many conversations' failures the host remembers (in memory: the host is single-replica). */
const SERVICE_SET_FAILURES_MAX = 1_000;

/**
 * Remember `failure` as the conversation's newest. Re-recording a conversation
 * makes it the newest entry; past the cap, the oldest one is dropped (its agent
 * just isn't told).
 */
export function recordServiceSetFailure(
  failures: Map<string, ServiceSetFailure>,
  conversationId: string,
  failure: ServiceSetFailure,
): void {
  failures.delete(conversationId);
  failures.set(conversationId, failure);
  while (failures.size > SERVICE_SET_FAILURES_MAX) {
    const oldest = failures.keys().next();
    if (oldest.done === true) break;
    failures.delete(oldest.value);
  }
}

/**
 * TASK-1234 — remember that a conversation's set was kept over a failed connector
 * read. Same cap and eviction as `recordServiceSetFailure`: past it the oldest
 * mark is dropped, so that conversation's next failed read is kept once more.
 */
export function markServiceSetKept(kept: Set<string>, conversationId: string): void {
  kept.delete(conversationId);
  kept.add(conversationId);
  while (kept.size > SERVICE_SET_FAILURES_MAX) {
    const oldest = kept.values().next();
    if (oldest.done === true) break;
    kept.delete(oldest.value);
  }
}

/**
 * Live sandboxes with services plus pending restarts, per agent (spec §3.4).
 * In-memory and exact because the host is single-replica (the chart refuses
 * more: `ax-next.validateHostReplicas`). `tryReserve` checks and counts in one
 * synchronous step, so two restarts racing for the last slot can't both win.
 */
export class ServiceSandboxCounter {
  private readonly counts = new Map<string, number>();

  tryReserve(agentId: string, max: number): boolean {
    const n = this.counts.get(agentId) ?? 0;
    if (n >= max) return false;
    this.counts.set(agentId, n + 1);
    return true;
  }

  release(agentId: string): void {
    const n = this.counts.get(agentId) ?? 0;
    if (n <= 1) this.counts.delete(agentId);
    else this.counts.set(agentId, n - 1);
  }

  count(agentId: string): number {
    return this.counts.get(agentId) ?? 0;
  }
}

/** A restart the tool claimed (and, once `accepted`, answered ok) that hasn't swapped the sandbox yet. */
export interface PendingServiceRestart {
  reqId: string;
  /** The sandbox the request runs in now; only its turn-ends are held. */
  sessionId: string;
  agentId: string;
  set: string;
  /**
   * True once the tool answered ok (`accept`). From then until `segmentEnded`,
   * that sandbox runs no tools (TASK-1384).
   */
  accepted: boolean;
  /** True once that sandbox's runner segment has ended (the held turn-end arrived). */
  segmentEnded: boolean;
  /**
   * Other requests the runner folded into that segment (its closing
   * turn-end's `foldedReqIds`): the continuing turn answers them, so they
   * settle with this request, never as a moved message (R30). The held
   * segment's turn-ends reach no caller, so the continuation's turn-end names
   * them instead, and their callers end with it (TASK-1224). If the
   * continuation fails, the waits among them end with its failure instead, and
   * so do the continuations the host resumed (TASK-1257).
   * A restart called off after the segment ended (the turn failed while it
   * was ending) has no continuation: it ends them with the turn's failure
   * (TASK-1263).
   */
  foldedReqIds: string[];
}

/**
 * The orchestrator's book of restarts and cap slots. Every method is
 * synchronous, so a check and the write it guards can't be interleaved.
 *
 * A slot is held first by a REQUEST (a restart the tool claimed, or a spawn
 * of a conversation whose set is on), then by the live SANDBOX that request
 * opened (`transfer`), until that sandbox is reaped, terminated or exits
 * (`releaseSession`). A request's slot that never reached a sandbox is
 * released when the request ends (`endInvoke`), whatever ended it.
 */
export class ServiceRestartBook {
  private readonly pending = new Map<string, PendingServiceRestart>();
  /** Requests that claimed their one restart (spec §3.2: no second restart in a turn). */
  private readonly restarted = new Set<string>();
  private readonly slotByReqId = new Map<string, string>();
  private readonly slotBySession = new Map<string, string>();

  constructor(private readonly counter: ServiceSandboxCounter) {}

  /** Claim a restart: one per request, and only inside the agent's cap. */
  claim(input: {
    reqId: string;
    sessionId: string;
    agentId: string;
    set: string;
    max: number;
  }): 'ok' | 'already-restarted' | 'at-cap' {
    if (this.restarted.has(input.reqId) || this.slotByReqId.has(input.reqId)) return 'already-restarted';
    if (!this.counter.tryReserve(input.agentId, input.max)) return 'at-cap';
    this.restarted.add(input.reqId);
    this.slotByReqId.set(input.reqId, input.agentId);
    this.pending.set(input.reqId, {
      reqId: input.reqId,
      sessionId: input.sessionId,
      agentId: input.agentId,
      set: input.set,
      accepted: false,
      segmentEnded: false,
      foldedReqIds: [],
    });
    return 'ok';
  }

  /** The claim never took effect (the tool refused after claiming): forget it entirely. */
  unclaim(reqId: string): void {
    if (!this.pending.has(reqId)) return;
    this.pending.delete(reqId);
    this.restarted.delete(reqId);
    this.releaseRequestSlot(reqId);
  }

  /** A pending restart that won't happen (Stop, stop_services, a segment that wasn't held). Still counts as this request's one restart. */
  cancel(reqId: string): PendingServiceRestart | undefined {
    const p = this.pending.get(reqId);
    if (p === undefined) return undefined;
    this.pending.delete(reqId);
    this.releaseRequestSlot(reqId);
    return p;
  }

  pendingFor(reqId: string): PendingServiceRestart | undefined {
    return this.pending.get(reqId);
  }

  /**
   * The tool answers ok: mark the pending restart accepted (TASK-1384). False
   * when nothing is pending for `reqId`, because a Stop or stop_services
   * called it off during the write.
   */
  accept(reqId: string): boolean {
    const p = this.pending.get(reqId);
    if (p === undefined) return false;
    p.accepted = true;
    return true;
  }

  /**
   * True while a restart accepted in this sandbox waits for its segment to
   * end: that sandbox runs no more tools (TASK-1384). Every way out of the
   * book (`unclaim`, `cancel`, `take`, `endInvoke`) deletes the entry, so the
   * refusal lifts with the restart. Only a few restarts are ever pending.
   */
  refusesToolsIn(sessionId: string): boolean {
    for (const p of this.pending.values()) {
      if (p.sessionId === sessionId && p.accepted && !p.segmentEnded) return true;
    }
    return false;
  }

  /** True only for a pending restart of exactly this request, in exactly this sandbox. */
  isHeld(sessionId: string, reqId: string): boolean {
    const p = this.pending.get(reqId);
    return p !== undefined && p.sessionId === sessionId;
  }

  /** The held segment ended, answering `foldedReqIds` too. False when nothing is held for this sandbox and request. */
  endSegment(sessionId: string, reqId: string, foldedReqIds: readonly string[] = []): boolean {
    const p = this.pending.get(reqId);
    if (p === undefined || p.sessionId !== sessionId) return false;
    p.segmentEnded = true;
    p.foldedReqIds = foldedReqIds.filter((id) => id !== reqId);
    return true;
  }

  /** The swap starts: the hold is consumed. The request keeps its slot for the new sandbox. */
  take(reqId: string): PendingServiceRestart | undefined {
    const p = this.pending.get(reqId);
    if (p !== undefined) this.pending.delete(reqId);
    return p;
  }

  /** A spawn that folds a set needs a slot: the request's own (a restart's), or a new one inside the cap. */
  reserveForSpawn(reqId: string, agentId: string, max: number): boolean {
    if (this.slotByReqId.has(reqId)) return true;
    if (!this.counter.tryReserve(agentId, max)) return false;
    this.slotByReqId.set(reqId, agentId);
    return true;
  }

  /** The request's spawn didn't fold its set after all (it went away): give the slot back now. */
  releaseRequestSlot(reqId: string): void {
    const agentId = this.slotByReqId.get(reqId);
    if (agentId === undefined) return;
    this.slotByReqId.delete(reqId);
    this.counter.release(agentId);
  }

  /** The request's sandbox opened with its set: the sandbox holds the slot from now on. */
  transfer(reqId: string, sessionId: string): void {
    const agentId = this.slotByReqId.get(reqId);
    if (agentId === undefined) return;
    this.slotByReqId.delete(reqId);
    this.slotBySession.set(sessionId, agentId);
  }

  /** A sandbox with a set is gone (reaped, terminated, retired, exited). Idempotent. */
  releaseSession(sessionId: string): void {
    const agentId = this.slotBySession.get(sessionId);
    if (agentId === undefined) return;
    this.slotBySession.delete(sessionId);
    this.counter.release(agentId);
  }

  /** The request ended, however it ended: release a slot no sandbox took, forget the rest. */
  endInvoke(reqId: string): void {
    this.pending.delete(reqId);
    this.restarted.delete(reqId);
    this.releaseRequestSlot(reqId);
  }
}
