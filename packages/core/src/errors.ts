import { clampCodeUnits } from './clamp.js';

// Core-emitted codes are the documented set; plugins may extend with their
// own domain codes (e.g. 'duplicate-session', 'unknown-session'). The
// `(string & {})` branch preserves autocomplete on the known literals while
// keeping the union open — see TS FAQ "string literal union with autocomplete."
// Plugins should still prefer reusing an existing code when it fits (e.g.
// 'invalid-payload' for malformed input).
export type PluginErrorCode =
  | 'no-service'
  | 'duplicate-service'
  | 'duplicate-plugin'
  | 'timeout'
  | 'invalid-payload'
  | 'invalid-return'
  | 'invalid-manifest'
  | 'cycle'
  | 'missing-service'
  | 'init-failed'
  | 'subscriber-failed'
  | 'unknown'
  | (string & {});

export interface PluginErrorOptions {
  code: PluginErrorCode;
  plugin: string;
  message: string;
  hookName?: string;
  cause?: unknown;
  /**
   * Optional structured, AUTHOR-FACING diagnosis carried alongside the error.
   * Generic on purpose so `@ax/core` stays dependency-free: a plugin attaches a
   * small, neutral object (e.g. the dev-service-sidecar diagnosis from TASK-160
   * — `{ service, path?, reason }`) that a downstream catch surfaces to the
   * user. It MUST be a plain, already-bounded/sanitized, transport-neutral
   * value (no backend vocab, no secrets, no unbounded text) — the consumer
   * renders it as untrusted text. Omitted for ordinary errors.
   */
  diagnosis?: Record<string, unknown>;
  /**
   * The machine-readable code a veto carried, when this error IS a veto
   * (`code: 'rejected'`) — see {@link Rejection.code}. A separate field, not a
   * new `code` value, on purpose: `code` says WHAT KIND of failure this is
   * (a policy subscriber said no), `reasonCode` says WHICH policy said it, and
   * every existing `code === 'rejected'` check keeps working unchanged.
   * Omitted when the veto carried no code.
   */
  reasonCode?: string;
}

export class PluginError extends Error {
  readonly code: PluginErrorCode;
  readonly plugin: string;
  readonly hookName?: string;
  /** See {@link PluginErrorOptions.diagnosis}. */
  readonly diagnosis?: Record<string, unknown>;
  /**
   * See {@link PluginErrorOptions.reasonCode}. Present only when set.
   *
   * `declare` matters here: at this repo's target (ES2023) a plain class-field
   * declaration is emitted as an own property initialised to `undefined`, so
   * `'reasonCode' in err` would be true for EVERY error. `declare` types the
   * field without emitting it, so the constructor's conditional assignment is
   * the only thing that can make the key exist.
   */
  declare readonly reasonCode?: string;

  constructor(opts: PluginErrorOptions) {
    super(opts.message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'PluginError';
    this.code = opts.code;
    this.plugin = opts.plugin;
    if (opts.hookName !== undefined) this.hookName = opts.hookName;
    if (opts.diagnosis !== undefined) this.diagnosis = opts.diagnosis;
    if (opts.reasonCode !== undefined) this.reasonCode = opts.reasonCode;
  }

  // `cause` is intentionally omitted from toJSON() (the shape a nested
  // PluginError serializes to). Callers that need the cause can still read
  // err.cause. A PluginError logged as a top-level field goes through the core
  // logger's serializeError instead, which writes one level of cause as
  // name/code/stack frames and never its message (TASK-1028).
  toJSON(): Record<string, unknown> {
    const out: Record<string, unknown> = {
      name: this.name,
      code: this.code,
      plugin: this.plugin,
      message: this.message,
    };
    if (this.hookName !== undefined) out.hookName = this.hookName;
    if (this.reasonCode !== undefined) out.reasonCode = this.reasonCode;
    return out;
  }
}

export interface Rejection {
  readonly rejected: true;
  readonly reason: string;
  readonly source?: string;
  /**
   * A short, stable, machine-readable name for WHY this was refused (e.g.
   * `'storage-full'`), so a caller that must react differently to one kind of
   * veto — say, turn it into a specific HTTP status — can key on the code
   * instead of matching `reason` prose or the name of the plugin that vetoed.
   *
   * Purely a label. It grants nothing and relaxes nothing; the veto is exactly
   * as strict with or without it, and a consumer that does not know a code
   * treats the veto as the ordinary refusal it always was. `reason` stays the
   * human-facing sentence. The bus spreads a rejection through `fire()` (see
   * `HookBus.fire`), so this reaches the facades with no bus change; they lift
   * it onto the thrown error as {@link PluginErrorOptions.reasonCode}.
   *
   * Optional, and non-empty when present: an empty string names nothing.
   */
  readonly code?: string;
}

/**
 * The `code` of a refusal that decided nothing: the check itself could not be
 * made, so the same call may go through another time. A refusal without it is
 * passed on as a rule, and whoever asked is told that trying again is no use.
 * Some of those are failed checks too (`@ax/decisions` refuses that way when it
 * can't reach a verdict): a gate has to say it to be understood.
 */
export const COULD_NOT_CHECK = 'could-not-check';

export function reject(opts: {
  reason: string;
  source?: string;
  code?: string;
}): Rejection {
  // Build only the keys that are actually present. An explicit `undefined`
  // property is NOT the same as an absent one once this crosses a zod parse or
  // a `toEqual`, and every existing caller passes none of the optional fields.
  // (TASK-995 removed `offendingPaths`, the scoped veto TASK-287 added for the
  // workspace save: its one reader went with the git tier.)
  const r: {
    rejected: true;
    reason: string;
    source?: string;
    code?: string;
  } = { rejected: true, reason: opts.reason };
  if (opts.source !== undefined) r.source = opts.source;
  // An empty code carries no information, so absent and empty are the same
  // thing.
  if (opts.code !== undefined && opts.code.length > 0) r.code = opts.code;
  return r;
}

export function isRejection(value: unknown): value is Rejection {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { rejected?: unknown }).rejected === true &&
    typeof (value as { reason?: unknown }).reason === 'string'
  );
}

/**
 * A `hold` is a rejection that carries a durable decision id — "a human must
 * see this first", not "no". Deliberately a SUBTYPE of `Rejection` rather than
 * a third `FireResult` arm: `FireResult` has 67 consumers and the correct
 * behaviour for every one of them that does not know about holds is to treat
 * it as a veto. Fail-closed by construction. Only the `tool.pre-call` handler
 * looks for `.hold` and upgrades it to the wire's `hold` verdict.
 */
export interface Hold extends Rejection {
  readonly hold: { readonly decisionId: string; readonly note: string };
}

/**
 * The wire schemas (`ToolPreCallResponseSchema`'s hold arm and the
 * `decision-resolved` inbox entry) cap `note` at this many UTF-16 code units —
 * they import this constant rather than repeating the number.
 * We clamp HERE, at the producer, rather than letting an over-long note fail
 * `safeParse` in the host handler — that failure path returns a 500, which the
 * runner's fail-closed catch turns into a generic deny, and a deny is exactly
 * the outcome `hold` exists to avoid. A truncated sentence is a far better
 * failure than a hold that quietly becomes "no".
 */
export const HOLD_NOTE_MAX = 2000;

export function hold(opts: {
  decisionId: string;
  note: string;
  source?: string;
}): Hold {
  const note = clampCodeUnits(opts.note, HOLD_NOTE_MAX);
  const base = { rejected: true as const, reason: note };
  const withSource = opts.source !== undefined ? { ...base, source: opts.source } : base;
  return { ...withSource, hold: { decisionId: opts.decisionId, note } };
}

/**
 * Deliberately requires NON-EMPTY `decisionId` and `note`, matching the wire
 * schema's `.min(1)`. A structurally-broken hold therefore reads as a plain
 * `Rejection` and degrades to a deny carrying its own reason — instead of
 * being recognised as a hold, failing the response-schema parse, and coming
 * back as an opaque 500. Both outcomes are fail-closed; only one tells the
 * model anything useful.
 */
export function isHold(value: unknown): value is Hold {
  if (!isRejection(value)) return false;
  const h = (value as { hold?: unknown }).hold;
  if (typeof h !== 'object' || h === null) return false;
  const { decisionId, note } = h as { decisionId?: unknown; note?: unknown };
  return (
    typeof decisionId === 'string' &&
    decisionId.length > 0 &&
    typeof note === 'string' &&
    note.length > 0 &&
    note.length <= HOLD_NOTE_MAX
  );
}
