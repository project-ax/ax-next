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
// wakes up to, the line a sandbox opens with after its conversation's last
// services open failed (TASK-1240), and the per-agent cap.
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

/** The note when the set asked for could not be started with the new sandbox (it went away meanwhile). */
export const SERVICE_SET_UNAVAILABLE_NOTE =
  "You're in a new sandbox, but the service set you asked for is no longer available, so it runs " +
  'without services. Files you did not save before the restart are gone; the conversation is all ' +
  'here. Tell the person the services could not be started, then continue where you left off.';

/**
 * TASK-1234 — the note when the new sandbox has no set because the connectors
 * couldn't be read just now. The conversation keeps the set for one failed
 * read, so the next sandbox tries to start it again. It's a try, not a promise:
 * a second failed read turns the set off, and a busy host or the agent's cap
 * can too.
 */
export const SERVICE_SET_READ_FAILED_NOTE =
  "You're in a new sandbox, but the agent's connectors couldn't be read just now, so it may be " +
  'missing some of them, and it runs without services this time. Files you did not save before the ' +
  "restart are gone; the conversation is all here. The next message's sandbox tries to start the " +
  "services again; if the connectors still can't be read then, the services are turned off. Tell the " +
  'person the services could not be started this time, then continue where you left off.';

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
 * TASK-1240 — a sandbox carrying a conversation's service set failed to open,
 * so the set was turned off (R32). What the conversation's next sandbox is told
 * about it: the set, and the service that failed and why when the backend
 * named both. `service` and `reason` come as a pair or not at all.
 */
export interface ServiceSetFailure {
  set: string;
  service?: string;
  reason?: string;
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
 * The system-prompt line a conversation's next sandbox opens with after its
 * last services open failed. It speaks with AX's voice, so like the services
 * note it is built only from host constants, the set id and service name
 * re-checked against SAFE_NAME_RE (JSON-quoted) and a reason from the closed
 * set. The checks run again here, because the line may be built from any
 * object. Empty when the set id doesn't pass.
 */
export function serviceSetFailurePromptLine(failure: ServiceSetFailure): string {
  if (!isSafeName(failure.set)) return '';
  const s = JSON.stringify(failure.set);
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

/** A restart the tool accepted that hasn't swapped the sandbox yet. */
export interface PendingServiceRestart {
  reqId: string;
  /** The sandbox the request runs in now; only its turn-ends are held. */
  sessionId: string;
  agentId: string;
  set: string;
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
   */
  foldedReqIds: string[];
}

/**
 * The orchestrator's book of restarts and cap slots. Every method is
 * synchronous, so a check and the write it guards can't be interleaved.
 *
 * A slot is held first by a REQUEST (a restart the tool accepted, or a spawn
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

  /** Accept a restart: one per request, and only inside the agent's cap. */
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
