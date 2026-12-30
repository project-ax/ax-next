import {
  MEMORY_PRE_CAPTURE_SUBSCRIBER_TIMEOUT_MS as CORE_MEMORY_PRE_CAPTURE_SUBSCRIBER_TIMEOUT_MS,
  PluginError,
  parseModelRef,
  type AgentContext,
  type AgentContextSource,
  type HookBus,
  type LlmCallInput,
  type LlmCallOutput,
  type Plugin,
} from '@ax/core';

import { PLUGIN_NAME } from './plugin-name.js';
import {
  AGENTS_RESOLVE_HOOK,
  assertMayChangeMemory,
  memoryReadScope,
  resolveMemoryAccess,
  type MemoryAccess,
} from './access.js';
import { recallAudienceScope, recallFacts, recordFacts, speakerScope, type SpeakerScope } from './audience.js';
import { CAPTURE_REFUSED_EVENT, captureCheck } from './capture.js';
import { deriveSlot, SLOTS } from './slots.js';
import { rewriteSpeaker, SPEAKER_SUBJECT } from './subject.js';
import {
  CHANGE_FAILED_EVENT,
  NO_CREDENTIAL_EVENT,
  OBSERVER_FAILED_EVENT,
  OBSERVER_RUN_EVENT,
  isMissingCredential,
  memoryFailureEvent,
  noCredentialFields,
} from './failure.js';
import { conversationField, conversationOf } from './conversation.js';
import {
  activityTarget,
  createConversationActivityTracker,
  fireConversationActivity,
  type ConversationActivityTracker,
  type ConversationPassTerminal,
} from './activity.js';
import { createAskFirst } from './ask-first.js';
import {
  runObserver,
  runTurnObserver,
  type ObserverRecordInput,
  type ObserverResult,
  type PriorRowsFn,
  type AllRowsFn,
  type ForgottenNotesFn,
  type RetractedRowsFn,
  type RetractedValueFn,
  type SavableFn,
} from './observer.js';
import { isCopyOf, replacedCopiesOfForgotten, type Forgotten, type PriorRow } from './twins.js';
import {
  canExtractIncrementally,
  CHAT_TURN_END_HOOK,
  CONVERSATIONS_GET_HOOK,
  createIncrementalScheduler,
  DEFAULT_EVERY_USER_TURNS,
  DEFAULT_IDLE_MS,
  readCursor,
  STORAGE_GET_HOOK,
  STORAGE_SET_HOOK,
  writeCursor,
  type IncrementalConfig,
  type IncrementalScheduler,
  type PassTrigger,
} from './incremental.js';
import {
  dropRementionedSlotRows,
  isForgotten,
  isRetractedValue,
  needsSlotHistory,
  rementionedSlotRows,
  retractedRementionRows,
  selectProfileRows,
} from './profile.js';
import { formatEvidenceWhen } from './evidence.js';
import { AUTH_GET_USER_HOOK, subjectTexts, TEAMS_IS_MEMBER_HOOK } from './member-names.js';
import { MEMORY_RECALL_TOOL_HOOK, registerMemoryRecall, registerMemoryUse } from './recall-tool.js';
import { MEMORY_NOTE_TOOL_HOOK, registerMemoryNote } from './note-tool.js';
import {
  isStorable,
  MEMORY_FIX_TOOL_HOOK,
  MEMORY_FORGET_TOOL_HOOK,
  registerMemoryFix,
  registerMemoryForget,
  withoutLabel,
  type CorrectFn,
} from './change-tools.js';
import {
  MAX_CONVERSATION_ID_CHARS,
  MEMORY_RECALL_RECEIPTS_HOOK,
  readRecallReceipts,
} from './recall-receipts.js';
import { forgottenHere, heedForgets, readMemoryChanges } from './changes.js';
import {
  AGENTS_LIST_IDS_HOOK,
  eraseForgotten,
  FACTS_ERASE_HOOK,
  forgetDeletedAgent,
} from './erase.js';
import { OUTSIDE_TEXT_NOTE, outsideTextNote } from './outside-text.js';
import { filterDialogue, filterTranscriptTurns, type DialogueTurn, type UntrustedMessage } from './transcript.js';
import type { ExportFact } from './export-render.js';
import { FACTS_SCAN_HOOK, scanFacts } from './facts-scan.js';
import { NOTE_HOOKS, readNotes } from './forgotten-notes.js';
import { statesNegation } from './negation.js';
import { inWriteOrder } from './write-order.js';
import {
  createMemoryExporter,
  MEMORY_EXPORT_FLUSH_HOOK,
  type MemoryExportConfig,
} from './exporter.js';
import {
  memoryMountSpec,
  validateVolumeConfig,
} from './export-volume.js';
import type {
  ResolveMountsInput,
  ResolveMountsOutput,
} from '@ax/sandbox-mount-protocol';
import {
  registerSystemPromptAugment,
  SYSTEM_PROMPT_AUGMENT_HOOK,
  type MemoryBlockConfig,
} from './augment.js';
import {
  DEFAULT_RECALL_LIMIT,
  type MemoryForgetInput,
  type MemoryForgetOutput,
  type MemoryUnforgetInput,
  type MemoryUnforgetOutput,
  type MemoryUncorrectInput,
  type MemoryUncorrectOutput,
  type MemoryCorrectInput,
  type MemoryCorrectOutput,
  type MemoryRecallInput,
  type MemoryRecallOutput,
  type MemoryRecallReceiptsInput,
  type MemoryRecallReceiptsOutput,
  type MemoryRememberInput,
  type MemoryRememberOutput,
  type MemoryStatement,
  type MemoryStatementKind,
  type MemoryStatusInput,
  type MemoryStatusOutput,
} from './types.js';

const PLUGIN_VERSION = '0.0.0';

/** The engine hooks this plugin orchestrates. It reimplements none of them. */
export const FACTS_RECALL_HOOK = 'memory:facts:recall';
export const FACTS_RECORD_HOOK = 'memory:facts:record';
export const FACTS_SUPERSEDE_HOOK = 'memory:facts:supersede';
export const FACTS_REINSTATE_HOOK = 'memory:facts:reinstate';
export const FACTS_REVERT_HOOK = 'memory:facts:revert';

/** The hooks this plugin registers — the caller-facing memory surface. */
export const MEMORY_RECALL_HOOK = 'memory:recall';
export const MEMORY_REMEMBER_HOOK = 'memory:remember';
export const MEMORY_FORGET_HOOK = 'memory:forget';
/**
 * Undo for a Forget (TASK-630) — puts the forgotten row back with the
 * provenance it had, rather than re-saving it as a person. See
 * `MemoryUnforgetInput`.
 */
export const MEMORY_UNFORGET_HOOK = 'memory:unforget';
/**
 * Undo for a correction: takes the new rows back and puts the ones they
 * replaced back exactly as they were. See `MemoryUncorrectInput`.
 */
export const MEMORY_UNCORRECT_HOOK = 'memory:uncorrect';
/**
 * What a person says instead of one or more memories. See `MemoryCorrectInput`.
 * Provenance: human, by hook.
 */
export const MEMORY_CORRECT_HOOK = 'memory:correct';
/**
 * Whether extraction is paused for the CALLER — see `MemoryStatusOutput`.
 *
 * Backed by in-process state in the plugin instance. That is honest only
 * because the host is single-replica (the chart's
 * `ax-next.validateHostReplicas` refuses more), and it is per user because
 * credential resolution is per user: the caller's own key, then the global
 * one, then env — so one person can be paused while another is not.
 */
export const MEMORY_STATUS_HOOK = 'memory:status';

/** The hook the observer observes. */
export const CHAT_END_HOOK = 'chat:end';

/** A new message, before the agent sees it. Heard only for `ask-first.ts`, and never refused. */
const CHAT_START_HOOK = 'chat:start';

/**
 * How long each `memory:pre-capture` subscriber may take to answer (TASK-908).
 *
 * Memory asks before every extraction pass that has a conversation (see
 * `observe()`). A subscriber still deciding at the bound is skipped by the
 * bus, and its answer, a veto included, no longer counts: the pass goes on
 * and is captured. That fails open, on purpose. Passes for one conversation
 * run one after another (`incremental.ts`), so an unbounded ask would hold
 * every later pass, the final `chat:end` one included, behind one hung
 * subscriber. A subscriber that must refuse when it can't decide has to
 * answer inside the bound, and a throw is skipped like a timeout, so it
 * refuses instead of throwing, as @ax/routines does when its lookup fails.
 * Ten seconds is far longer than one read of the host's own database should
 * take, and no person waits on it: every pass is detached from the turn.
 * Defined in `@ax/core`, which subscribers read too; re-exported here.
 */
export const MEMORY_PRE_CAPTURE_SUBSCRIBER_TIMEOUT_MS = CORE_MEMORY_PRE_CAPTURE_SUBSCRIBER_TIMEOUT_MS;

/**
 * Logged at `info` when a `memory:pre-capture` subscriber refuses a pass, or
 * (TASK-1094) a note. Defined with the ask itself in `capture.ts`, which
 * `memory_note` shares; re-exported here, where it has always been.
 */
export { CAPTURE_REFUSED_EVENT };

/**
 * Logged at `info` when `sandbox:memory-mounts` gives a session no `/memory`
 * view because its recall reads shared rows only (TASK-1091): a personal
 * agent's session that isn't private or is an outsider's, whatever its
 * audience stamp, and a session from a source this build doesn't know on any
 * agent. A team agent's session from a source this build knows, an
 * outsider's included, keeps its view in every audience (TASK-1209), so this
 * never fires for one. Bindings: `agentId` and `reason: 'shared-audience'`
 * (an outsider's session is one, whatever it is stamped).
 */
export const MEMORY_MOUNT_WITHHELD_EVENT = 'memory_mount_withheld';

/**
 * The model every memory operation runs on — design §3.0's extractor, pinned.
 *
 * A `provider/model-id` REF: `parseModelRef` splits on the FIRST slash, so the
 * provider is `openrouter` and the model id is `meta/muse-ember-1.1:nitro`. A
 * two-slash value is expected here.
 *
 * **Pinned, not inherited from the calling agent.** The extractor is worth
 * ~57 points (gpt-4.1-nano 26.0% vs glm-5.3-flash 83-88% on identical
 * questions and answerer), so letting it follow whatever model a user picked
 * for chat would make memory quality unstatable — and would silently move it
 * every time somebody changed their chat model.
 *
 * Muse Ember since 2026-12-28, for glm-5.3-flash, which every older number in
 * the design was measured on. Over 300 LongMemEval chats the answer was still
 * in memory for 290 of them, 294 with GLM's saved facts, and 283 with Haiku
 * 5.5. `extraction-prompt.ts`'s `EXTRACTION_MODEL_ID` stays GLM: it names
 * those saved facts, not this.
 */
export const DEFAULT_MEMORY_OPS_MODEL = 'openrouter/meta/muse-ember-1.1:nitro';

/**
 * Hard deadline for the extraction round trip, retry included.
 *
 * The observer is detached from `chat:end`, so nothing else would ever stop
 * it. `LlmCallInput` carries no `AbortSignal`, so this bounds the WAIT rather
 * than the round trip — see `raceTimeout` in `observer.ts`.
 */
export const DEFAULT_OBSERVER_TIMEOUT_MS = 30_000;

/**
 * Deliberation level for the extraction call.
 *
 * `minimal` because this is a schema-constrained extraction job with a hard
 * deadline, and Muse Ember reasons at its HIGHEST setting when the field is
 * absent. With it: p50 1.9s, p95 2.8s, slowest 8.7s over 300 chats. Blowing the
 * deadline degrades silently (a dropped batch), which is precisely the failure
 * mode that hides a slow model.
 */
const MEMORY_OPS_REASONING = 'minimal' as const;

/**
 * Field names a caller may NOT set, on any caller-facing payload.
 *
 * Every one is a privilege field and every one is taken from `ctx` — and for
 * the sharing fields, from `agents:resolve` — instead:
 *
 * - `provenance` decides whether a statement can be overwritten by the next
 *   chat mention. Design §3.4's immunity ordering is `human > agent >
 *   extracted`, and it is the only thing making a person's correction
 *   survive. A caller that could write `provenance: 'human'` could make its
 *   own note immune to correction — so provenance is a property of WHICH HOOK
 *   was called, full stop.
 * - `ownerUserId` decides who a row is attributed to and, on a personal
 *   agent, who can read and retract it.
 * - `scope`, `visibility`, `ownerType`, `teamId` and `agentId` are the
 *   authority fields a caller would reach for to widen a personal agent into
 *   a shared one, borrow another owner, or point at another agent. Sharing
 *   is a property of the RESOLVED agent — `resolveMemoryAccess` asks
 *   `agents:resolve` on every operation — and never of the request, so the
 *   payload cannot carry it. The same goes for `shared` and `isOwner`, the
 *   facts `agents:resolve` answers about an agent and the person asking
 *   (TASK-1246), and for `memberCheck`, how memory proves who may be named
 *   where an agent's memory is shared (TASK-1248).
 * - `audience` decides which rows a turn may recall (TASK-1091). The host
 *   stamps it on `ctx`, and a payload that could set it could widen a shared
 *   turn's read back to every row.
 *
 * We REFUSE rather than ignore. Ignoring is the shape that reads as working:
 * a caller (or an injected tool argument) sets the field, gets a `200`, and
 * believes it took effect — and the test that "asserts the default" passes
 * identically whether the field was stripped or never supported. A refusal is
 * the assertion.
 */
const FORBIDDEN_PAYLOAD_FIELDS = [
  'provenance',
  // The read-only display coarsening of provenance (TASK-526). Refused like
  // provenance so a caller setting it learns it did nothing.
  'savedBy',
  'ownerUserId',
  'scope',
  'visibility',
  'ownerType',
  'teamId',
  'agentId',
  // TASK-1248: sharing facts only `agents:resolve` answers, and memory's own
  // proof of who may be named.
  'shared',
  'isOwner',
  'memberCheck',
  // Also the read-only display field on `MemoryStatement`, refused like
  // `savedBy` so a caller echoing it back learns it did nothing.
  'audience',
] as const;

/**
 * The subset of the engine's `FactRecord` this plugin reads back.
 *
 * Declared locally and structurally rather than imported from
 * `@ax/memory-facts-contract`: that package depends on `vitest` at runtime
 * (it ships the shared contract suite), so it is a devDependency and only
 * `import type` is allowed from it here anyway — and a structural local
 * declaration keeps the production graph honest about what actually crosses
 * the bus. `provenance` and `closedBy` reach a caller only through the bounded
 * paths in the recall handler: `provenance` feeds profile selection and
 * reaches a caller only as the two-value `savedBy` display coarsening, and
 * `closedBy` is forwarded only when it names a row already in the same
 * returned page — never verbatim.
 */
interface EngineFactRecord {
  id: string;
  about: string;
  relation: string;
  value: string;
  when: string;
  until?: string;
  kind?: MemoryStatementKind;
  slot?: string;
  closedBy?: string;
  provenance?: string;
  /**
   * Engine-side only, and only ever `true`: the row was closed by a person's
   * "it was never right". Consumed by the recall handler to derive
   * `closure: 'retracted'`, and by `profile.ts`'s re-mention rule (a
   * retracted value said again is not news, TASK-633); never forwarded
   * verbatim.
   */
  neverTrue?: boolean;
  /**
   * Engine-side only. Never forwarded verbatim to a caller — the recall
   * handler consumes it to derive the per-answer {@link MemoryStatement.conversation}
   * ordinal and drops the raw id. A non-string value here is treated as
   * absent, not thrown on: this is a hint the product layer derives from,
   * not a contract field it validates.
   */
  conversationId?: string;
  /**
   * The display-log turn a row was extracted from (TASK-625). Forwarded as
   * {@link MemoryStatement.sourceTurnId} when it is a non-empty string, and
   * treated as absent otherwise — a display hint, like `conversationId`,
   * not a contract field this layer validates.
   */
  sourceTurnId?: string;
  /**
   * Engine-side only, never forwarded: who spoke the source turn (TASK-648).
   * Read by `profile.ts` — a person's own chat restatement of a value they
   * retracted resurfaces it. Anything but `'user'` counts as not the person.
   */
  sourceRole?: string;
  /**
   * Who could see the turn this row was learned in (TASK-1091): `'shared'`,
   * `'private'`, or absent on a row stored before audiences existed, which
   * reads as private. No exception (TASK-1209, `recordFacts`). `recallFacts`
   * refuses a non-shared row in a shared read; `toMemoryStatement` refuses
   * any other value and forwards only `'shared'`.
   */
  audience?: string;
}

interface EngineRecallOutput {
  statements: EngineFactRecord[];
  degraded: string[];
}

interface EngineRecordOutput {
  records: Array<{ id: string }>;
}

export interface MemoryPluginConfig {
  /**
   * Ceiling applied to `memory:recall`'s `limit` before it reaches the
   * engine. The engine clamps again with its own maximum; this one exists so
   * the product layer has an answer of its own rather than deferring a
   * resource question to whichever backend happens to be loaded.
   */
  maxRecallLimit?: number;
  /**
   * `provider/model-id` ref the observer's extraction call routes to.
   * Defaults to {@link DEFAULT_MEMORY_OPS_MODEL}. Always a REF — a bare id
   * has no provider to route by and is refused at construction.
   */
  memoryOpsModel?: string;
  /** Defaults to {@link DEFAULT_OBSERVER_TIMEOUT_MS}. */
  observerTimeoutMs?: number;
  /**
   * Test-only seam. The plugin hands every DETACHED observer promise here,
   * already `.catch()`-ed, so a test can await the extraction chain
   * deterministically instead of sleeping. Never read by production code, and
   * never a way to make `chat:end` wait: the subscriber has already returned
   * by the time this is called.
   */
  onObserverDetached?: (work: Promise<void>) => void;
  /**
   * Extraction DURING a conversation (TASK-625): a pass after an idle pause
   * (`idleMs`, default 2 min) or every `everyUserTurns` completed user turns
   * (default 4), whichever comes first, and a final pass at `chat:end`.
   * Active only when the host also has `conversations:get` and `storage:*`
   * (see `incremental.ts`); otherwise, and with `false`, memory is extracted
   * at `chat:end` only, as before.
   */
  incremental?: IncrementalConfig | false;
  /**
   * Sizing for the always-injected block (design §4.1). Every field defaults;
   * see `augment.ts`'s `DEFAULTS`.
   */
  block?: MemoryBlockConfig;
  /**
   * Writes each agent's facts as files to the memory volume (`/memory` in
   * runners) — the only file view of facts — and registers
   * `memory:export:flush` and `sandbox:memory-mounts`. Without it there is no
   * file view; recall is unaffected. A session whose recall reads shared rows
   * only never gets the view: `sandbox:memory-mounts` answers a personal
   * agent's shared or outsider's session no mount (TASK-1091), nor one from a
   * source this build doesn't know on any agent. A team agent's session gets
   * it in every audience, an outsider's included (TASK-1209).
   */
  exports?: MemoryExportConfig;
  /**
   * When the sweep that erases forgotten memories for good runs (`erase.ts`):
   * first after `initialDelayMs` (default 10 min), then every `intervalMs`
   * (default 24 h). `intervalMs: 0` turns it off.
   */
  erase?: { initialDelayMs?: number; intervalMs?: number };
}

const DEFAULT_MAX_RECALL_LIMIT = 100;

const DEFAULT_ERASE_DELAY_MS = 10 * 60_000;
const DEFAULT_ERASE_INTERVAL_MS = 24 * 60 * 60_000;
/** The longest a Node timer waits; a longer one fires at once. */
const MAX_TIMER_MS = 2_147_483_647;

function resolveEraseConfig(value: MemoryPluginConfig['erase']): { initialDelayMs: number; intervalMs: number } {
  const initialDelayMs = value?.initialDelayMs ?? DEFAULT_ERASE_DELAY_MS;
  const intervalMs = value?.intervalMs ?? DEFAULT_ERASE_INTERVAL_MS;
  const isWait = (ms: number): boolean => Number.isFinite(ms) && ms >= 0 && ms <= MAX_TIMER_MS;
  if ((value !== undefined && (value === null || typeof value !== 'object')) || !isWait(initialDelayMs) || !isWait(intervalMs)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: `erase must hold delays of 0 to ${MAX_TIMER_MS} milliseconds`,
    });
  }
  return { initialDelayMs, intervalMs };
}

/**
 * The most rows the history read asks the engine for while refilling a page
 * it hid rows from (TASK-665) — the engines' own ceiling on `limit`, so
 * asking for more would be clamped anyway.
 */
const ENGINE_READ_CAP = 200;

const NO_RECEIPTS_DEGRADATION =
  'no recall receipts are kept, so an answer shows no "used memories" and memory:recall-receipts reads empty, and the agent cannot forget or correct a memory when asked; memory_recall itself is unaffected';

const NO_NOTES_DEGRADATION =
  'forgotten memories stay hidden in the database instead of being erased after 30 days';

function resolveIncrementalConfig(
  value: MemoryPluginConfig['incremental'],
): { idleMs: number; everyUserTurns: number } | undefined {
  if (value === false) return undefined;
  if (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value))) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'incremental must be an object or false when set',
    });
  }
  const idleMs = value?.idleMs ?? DEFAULT_IDLE_MS;
  if (!Number.isFinite(idleMs) || idleMs < 1) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: `incremental.idleMs must be a positive number (got ${String(value?.idleMs)})`,
    });
  }
  const everyUserTurns = value?.everyUserTurns ?? DEFAULT_EVERY_USER_TURNS;
  if (!Number.isInteger(everyUserTurns) || everyUserTurns < 1) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: `incremental.everyUserTurns must be a positive integer (got ${String(value?.everyUserTurns)})`,
    });
  }
  return { idleMs, everyUserTurns };
}

function invalid(message: string, hookName: string): PluginError {
  return new PluginError({ code: 'invalid-payload', plugin: PLUGIN_NAME, hookName, message });
}

function requireNonEmptyString(value: unknown, field: string, hookName: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw invalid(`${field} must be a non-empty string`, hookName);
  }
  return value;
}

/** How many memories one correction takes, and its Undo. */
const MAX_CORRECTED = 20;

/** Exactly these fields. An older caller is refused, not half understood. */
function requireFields(input: unknown, fields: readonly string[], hookName: string): Record<string, unknown> {
  if (
    input === null ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !fields.includes(key))
  ) {
    throw invalid(`pass ${fields.join(' and ')}, and nothing else`, hookName);
  }
  return input as Record<string, unknown>;
}

function requireSome(value: unknown, field: string, hookName: string): unknown[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_CORRECTED) {
    throw invalid(`${field} must be a list of 1 to ${MAX_CORRECTED}`, hookName);
  }
  // `Array.from` fills a hole, which a check of each would skip.
  return Array.from(value as unknown[]);
}

/** Each id once. */
function requireIds(value: unknown, field: string, hookName: string): string[] {
  const ids = requireSome(value, field, hookName);
  return [...new Set(ids.map((id, i) => requireNonEmptyString(id, `${field}[${i}]`, hookName)))];
}

/**
 * Reject a payload carrying a field only `ctx` may decide.
 *
 * Runs on the raw input before anything else, so a refused call has written
 * nothing and read nothing.
 */
function rejectPrivilegeFields(input: unknown, hookName: string): void {
  if (input === null || typeof input !== 'object') return;
  for (const field of FORBIDDEN_PAYLOAD_FIELDS) {
    if (field in (input as Record<string, unknown>)) {
      throw invalid(
        `${field} is not a caller-settable field: it is determined by which hook was called and by ctx, never by a payload`,
        hookName,
      );
    }
  }
}

/**
 * Guard for a service-hook response that crossed the bus.
 *
 * `HookBus.call` returns a handler's RAW value when the hook declares no
 * `returns` schema — and none of the `memory:facts:*` hooks declare one — so
 * a handler resolving to `null` arrives here intact and a `=== undefined`
 * check is FALSE for it. Hence `== null`, deliberately, covering both.
 *
 * And it throws rather than substituting an empty answer. "No facts" and
 * "could not read the facts" render identically to a model and to a person,
 * and one of them is a lie (design §4.4: an empty table is a valid answer; a
 * failed store is not). A degradation we can name goes in `degraded`; one we
 * cannot is an error.
 */
function requireEngineResult<T>(result: T | null | undefined, hookName: string, calledHook: string): T {
  if (result == null) {
    throw new PluginError({
      code: 'invalid-return',
      plugin: PLUGIN_NAME,
      hookName,
      message: `${calledHook} returned no result; memory cannot report an empty answer for a store it could not read`,
    });
  }
  return result;
}

/**
 * `@ax/memory` — the product layer over the memory-facts engine.
 *
 * It orchestrates; it does not reimplement the store. Everything below is a
 * `bus.call` into whichever `memory:facts:*` engine the preset loaded
 * (sqlite or postgres today), reached through the hook bus only — there is no
 * cross-plugin import here and no engine vocabulary in any payload
 * (CLAUDE.md invariants 1 and 2).
 *
 * Wired by `presets/memory` (design §10.4: its OWN preset with its own
 * canary). §10.4 also kept `presets/k8s` on `@ax/memory-strata` — one memory
 * plugin per preset, so invariant 4 held trivially — until TASK-576 made this
 * the default and TASK-608 deleted Strata. It is now the only memory plugin.
 */
export function createMemoryPlugin(config: MemoryPluginConfig = {}): Plugin {
  const maxRecallLimit = config.maxRecallLimit ?? DEFAULT_MAX_RECALL_LIMIT;
  if (!Number.isFinite(maxRecallLimit) || maxRecallLimit < 1) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: `maxRecallLimit must be a positive number (got ${String(config.maxRecallLimit)})`,
    });
  }

  const observerTimeoutMs = config.observerTimeoutMs ?? DEFAULT_OBSERVER_TIMEOUT_MS;
  if (!Number.isFinite(observerTimeoutMs) || observerTimeoutMs < 1) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: `observerTimeoutMs must be a positive number (got ${String(config.observerTimeoutMs)})`,
    });
  }

  const incrementalCfg = resolveIncrementalConfig(config.incremental);
  const eraseCfg = resolveEraseConfig(config.erase);
  let eraseStart: ReturnType<typeof setTimeout> | undefined;
  let eraseTimer: ReturnType<typeof setInterval> | undefined;
  let erasing: Promise<unknown> | undefined;
  let shuttingDown = false;

  // Resolved ONCE, at construction, so a malformed ref throws HERE rather than
  // degrading on every turn: an unparseable model ref is a static
  // misconfiguration and there is no turn at which it starts working. It also
  // has to be resolved before the manifest is built, because the provider hook
  // it derives is what the manifest declares.
  const memoryOpsModel = config.memoryOpsModel ?? DEFAULT_MEMORY_OPS_MODEL;
  const parsedMemoryOps = parseModelRef(memoryOpsModel);
  const memoryOpsHook = `llm:call:${parsedMemoryOps.provider}`;

  const exportsCfg = config.exports;
  if (
    exportsCfg !== undefined &&
    (exportsCfg === null || typeof exportsCfg !== 'object' || Array.isArray(exportsCfg))
  ) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'exports must be an object when set',
    });
  }
  if (exportsCfg !== undefined && (exportsCfg.volume === undefined || exportsCfg.volume === null)) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: 'exports.volume is required: the facts export is written only to the memory volume',
    });
  }
  if (exportsCfg !== undefined) validateVolumeConfig(exportsCfg.volume);
  let exporterRef: ReturnType<typeof createMemoryExporter> | undefined;
  let schedulerRef: IncrementalScheduler | undefined;
  // userIds whose last observer LLM call failed for want of a credential.
  // Per plugin INSTANCE (not module-global) so two instances never share it.
  // Set by the observer's missing-credential catch; cleared only by an
  // observer LLM call that resolves — a skipped run proves nothing, and a
  // 504 says nothing about the credential either way.
  const pausedUsers = new Set<string>();
  // Per-conversation extraction state (TASK-626) — the ONE source behind both
  // `memory:conversation-activity` and `memory:status({ conversationId })`.
  // Per instance and single-replica, like `pausedUsers`; see `activity.ts`.
  const activity = createConversationActivityTracker();
  // What the agent has to ask about before it comes back. Per instance and
  // single-replica too.
  const askFirst = createAskFirst();

  return {
    manifest: {
      name: PLUGIN_NAME,
      version: PLUGIN_VERSION,
      registers: [
        MEMORY_RECALL_HOOK,
        MEMORY_REMEMBER_HOOK,
        MEMORY_CORRECT_HOOK,
        MEMORY_FORGET_HOOK,
        MEMORY_UNFORGET_HOOK,
        MEMORY_UNCORRECT_HOOK,
        MEMORY_STATUS_HOOK,
        // Selected memory evidence behind answer chips, per conversation.
        MEMORY_RECALL_RECEIPTS_HOOK,
        SYSTEM_PROMPT_AUGMENT_HOOK,
        MEMORY_RECALL_TOOL_HOOK,
        'tool:execute:memory_use',
        MEMORY_NOTE_TOOL_HOOK,
        MEMORY_FORGET_TOOL_HOOK,
        MEMORY_FIX_TOOL_HOOK,
        ...(exportsCfg !== undefined ? [MEMORY_EXPORT_FLUSH_HOOK, 'sandbox:memory-mounts'] : []),
      ],
      // Hard dependencies, all eight: this plugin has nothing to fall back
      // on. A memory surface with no store behind it cannot degrade into
      // anything honest — it can only answer "no memories" to a question it
      // never asked anyone. Failing at boot with `missing-service` is the
      // outcome that gets noticed.
      calls: [
        FACTS_RECALL_HOOK,
        FACTS_RECORD_HOOK,
        FACTS_SCAN_HOOK,
        FACTS_SUPERSEDE_HOOK,
        FACTS_REINSTATE_HOOK,
        FACTS_REVERT_HOOK,
        'tool:register',
        AGENTS_RESOLVE_HOOK,
      ],
      // The extraction provider is OPTIONAL, and that asymmetry with the
      // three engine hooks above is deliberate. A memory surface with no
      // STORE behind it cannot degrade into anything honest — it can only
      // answer "no memories" to a question it never asked anyone, so that
      // fails the boot. A memory surface with no extraction PROVIDER degrades
      // into something perfectly honest: everything a person or an agent
      // writes explicitly still works, and the turn-boundary observer is
      // skipped with a loud, greppable event on every turn.
      //
      // Failing the boot instead would mean a CI host, a canary or an
      // air-gapped install with no LLM provider could not load `@ax/memory`
      // at all.
      //
      optionalCalls: [
        {
          hook: memoryOpsHook,
          degradation:
            'no memory is extracted from conversations at chat:end; memory:remember and memory:forget are unaffected, and every skipped turn emits memory_observer_failed',
        },
        // TASK-625. All three are needed together; without any one of them
        // the plugin keeps the chat:end-only path it always had.
        //
        // TASK-628: `storage:*` also holds the recall receipts, so those two
        // are declared whether or not incremental extraction is on.
        ...(incrementalCfg !== undefined
          ? [CONVERSATIONS_GET_HOOK, STORAGE_GET_HOOK, STORAGE_SET_HOOK].map((hook) => ({
              hook,
              degradation:
                'memory is extracted only at chat:end, from that session\'s own messages, with no source turn on the stored statements; nothing is extracted during a conversation' +
                (hook === CONVERSATIONS_GET_HOOK ? '' : `; ${NO_RECEIPTS_DEGRADATION}; ${NO_NOTES_DEGRADATION}`),
            }))
          : [STORAGE_GET_HOOK, STORAGE_SET_HOOK].map((hook) => ({
              hook,
              degradation: `${NO_RECEIPTS_DEGRADATION}; ${NO_NOTES_DEGRADATION}`,
            }))),
        // TASK-1209: on a team agent another member's memories read by their
        // display name (`member-names.ts`), asked only about a proven current
        // member of the agent's team. Every name comes from `auth:get-user`,
        // so without it nobody is named on any agent whose memory is shared,
        // a personal agent shared with other people included (TASK-1248).
        // `teams:is-member` is the proof for a team agent only. Only labels
        // depend on either, so without one of them they read "a teammate"
        // and every read still answers.
        {
          hook: AUTH_GET_USER_HOOK,
          degradation:
            'on an agent whose memory is shared (a team agent, or a personal agent shared with other people), another person\'s memories read "a teammate" instead of their name',
        },
        {
          hook: TEAMS_IS_MEMBER_HOOK,
          degradation:
            'on a team agent, another member\'s memories read "a teammate" instead of their name: nobody is proven a current member of the team, so nobody is named',
        },
        // The notes that keep an erased memory forgotten (`forgotten-notes.ts`).
        // `storage:get` and `storage:set` are declared above.
        // And what else the sweep needs (`erase.ts`).
        ...[
          ...NOTE_HOOKS.filter((hook) => hook !== STORAGE_GET_HOOK && hook !== STORAGE_SET_HOOK),
          FACTS_ERASE_HOOK,
          AGENTS_LIST_IDS_HOOK,
        ].map((hook) => ({
          hook,
          degradation: NO_NOTES_DEGRADATION,
        })),
      ],
      subscribes: [
        CHAT_END_HOOK,
        CHAT_START_HOOK,
        CHAT_TURN_END_HOOK,
        'agents:deleted',
      ],
    },

    async init({ bus }: { bus: HookBus }) {
      const exporter =
        exportsCfg === undefined ? undefined : createMemoryExporter(bus, exportsCfg);
      exporterRef = exporter;
      const onFactsChanged = (ctx: AgentContext): void => {
        exporter?.schedule(ctx);
      };

      if (exportsCfg !== undefined && exporter !== undefined) {
        bus.registerService<Record<string, never>, { changed: boolean }>(
          MEMORY_EXPORT_FLUSH_HOOK,
          PLUGIN_NAME,
          async (ctx) => exporter.flush(ctx),
        );
        const volume = exportsCfg.volume;
        bus.registerService<ResolveMountsInput, ResolveMountsOutput>(
          'sandbox:memory-mounts',
          PLUGIN_NAME,
          async (ctx, input) => {
            const owner = input?.owner;
            if (
              owner === null ||
              typeof owner !== 'object' ||
              typeof owner.agentId !== 'string' ||
              owner.agentId.trim() === '' ||
              typeof owner.userId !== 'string' ||
              owner.userId.trim() === ''
            ) {
              throw invalid('owner must carry an agentId and userId', 'sandbox:memory-mounts');
            }
            const ownerCtx: AgentContext = {
              ...ctx,
              agentId: owner.agentId,
              userId: owner.userId,
            };
            // Whose memory this is decides the view (TASK-1204), so it is
            // read first. A caller the agent refuses is refused here, never
            // answered with an empty list that reads like a withheld view.
            const access = await resolveMemoryAccess(bus, ownerCtx);
            // TASK-1091, TASK-1209. The export holds every fact the agent
            // has, scoped by owner but not by audience, so a session gets no
            // file view wherever its recall reads shared rows only: mounting
            // it would hand the room every row recall withholds. So the view
            // follows `recallAudienceScope`, the rule recall itself uses, and
            // the two can't drift apart:
            //
            // - on a personal agent, a session that isn't private, and an
            //   outsider's session whatever its audience stamp (review F3:
            //   someone without access reads its replies, so a private stamp
            //   or none fails closed);
            // - on any agent, a session from a source this build doesn't know
            //   (on a team agent too: TASK-1209's security review): a value
            //   outside `AgentContextSource`, which only a host-built context
            //   can carry, or `'unrecognized'` (TASK-1213), which a session
            //   store and IPC read back for a stored source they couldn't
            //   place. `'unrecognized'` has no live path here today: the
            //   owner comes from `sandbox:open-session`, whose schema refuses
            //   it, and the opening turn's ctx is host-built, never read back
            //   from a session record. It is withheld anyway, because this
            //   follows recall's rule.
            //
            // A team agent's session from a source this build knows keeps the
            // view in every audience, an outsider's included (TASK-1209,
            // design §4c), as its recall reads everything.
            //
            // The owner's audience and source are the session's own:
            // host-stamped, and out of the runner's reach. The turn opening
            // the session has a source too (the orchestrator copies one from
            // the other), and either one whose recall is scoped is enough, as
            // an outsider's is for the k8s provider's read-only home. Both
            // are asked with the session's audience. Decided before the
            // flush: nothing is granted, so there is nothing to write.
            const sessionAudience = owner.audience === undefined ? {} : { audience: owner.audience };
            const readsScoped = (source: AgentContextSource | undefined): boolean =>
              recallAudienceScope({ ...sessionAudience, ...(source === undefined ? {} : { source }) }, access)
                .audience === 'shared';
            if (readsScoped(owner.source) || readsScoped(ctx.source)) {
              ctx.logger.info(MEMORY_MOUNT_WITHHELD_EVENT, {
                agentId: owner.agentId,
                reason: 'shared-audience',
              });
              return { mounts: [] };
            }
            await exporter.flush(ownerCtx);
            return { mounts: [memoryMountSpec(owner.agentId, volume)] };
          },
        );
      }

      // ---------------------------------------------------------------
      // system-prompt:augment:optional:memory — the always-injected block (design §4.1).
      // A `call`, not a `fire`: see `registerSystemPromptAugment`.
      // ---------------------------------------------------------------
      registerSystemPromptAugment(bus, FACTS_RECALL_HOOK, config.block ?? {});

      // ---------------------------------------------------------------
      // memory:recall — the read path. Provenance: read.
      // ---------------------------------------------------------------
      bus.registerService<MemoryRecallInput, MemoryRecallOutput>(
        MEMORY_RECALL_HOOK,
        PLUGIN_NAME,
        async (ctx: AgentContext, rawInput: MemoryRecallInput) => {
          rejectPrivilegeFields(rawInput, MEMORY_RECALL_HOOK);
          const access = await resolveMemoryAccess(bus, ctx);
          const ownerUserId = access.userId;

          // Every field on this payload is optional, so `{}` is the ordinary
          // call and a caller that sends nothing at all means the same thing.
          // Normalized rather than dereferenced: `rawInput.query` on an absent
          // payload is a raw `TypeError` carrying no plugin, no hook name and
          // no `code` — a different error shape from the `PluginError` the
          // other two hooks raise for the identical mistake, on the one hook
          // where the mistake is harmless. `HookBus` types `input` as
          // required, so only a caller crossing a boundary that erases types
          // (an IPC action, a tool argument) reaches this, which is exactly
          // the caller least able to do anything with a `TypeError`.
          const input: MemoryRecallInput = rawInput ?? {};

          if (input.query !== undefined && !isUsableString(input.query)) {
            throw invalid('query must be a non-empty string when set', MEMORY_RECALL_HOOK);
          }
          if (input.about !== undefined && !isUsableString(input.about)) {
            throw invalid('about must be a non-empty string when set', MEMORY_RECALL_HOOK);
          }
          if (input.activeOnly !== undefined && typeof input.activeOnly !== 'boolean') {
            throw invalid('activeOnly must be a boolean when set', MEMORY_RECALL_HOOK);
          }
          if (input.profile !== undefined && typeof input.profile !== 'boolean') {
            throw invalid('profile must be a boolean when set', MEMORY_RECALL_HOOK);
          }
          if (
            input.profile === true &&
            (input.query !== undefined || input.about !== undefined)
          ) {
            throw invalid('profile scopes itself and cannot combine with query or about', MEMORY_RECALL_HOOK);
          }
          if (
            input.limit !== undefined &&
            (typeof input.limit !== 'number' || !Number.isFinite(input.limit) || input.limit < 1)
          ) {
            throw invalid('limit must be a positive number when set', MEMORY_RECALL_HOOK);
          }
          if (input.conversationId !== undefined && !isUsableString(input.conversationId)) {
            throw invalid('conversationId must be a non-empty string when set', MEMORY_RECALL_HOOK);
          }
          // The conversation feed (TASK-626) is a listing of one chat's rows.
          // Ranked retrieval over it has no consumer, and the profile picks
          // its own subject and slots across every conversation — combining
          // either would be a question with two scopes and one answer.
          if (
            input.conversationId !== undefined &&
            (input.query !== undefined || input.profile === true)
          ) {
            throw invalid('conversationId cannot combine with query or profile', MEMORY_RECALL_HOOK);
          }

          const limit = Math.min(
            Math.floor(input.limit ?? DEFAULT_RECALL_LIMIT),
            maxRecallLimit,
          );

          const asOf = new Date().toISOString();
          // The primary read, validated. A function because the history read
          // may re-ask for a longer list: it hides retracted re-mentions
          // (TASK-665), and a page is filled to `limit` after hiding, not
          // before.
          const readPrimary = async (engineLimit: number): Promise<EngineRecallOutput> => {
            // `recallFacts`, like every engine read here: it adds the turn's
            // audience scope (TASK-1091), last, and refuses a row a shared
            // turn may not see. On a team agent neither a member's turn, in
            // any audience (TASK-1204), nor an outsider's (TASK-1209) has
            // that scope; one from a source this build doesn't know does.
            const raw = await recallFacts<EngineRecallOutput>(
              bus,
              ctx,
              access,
              FACTS_RECALL_HOOK,
              {
                limit: engineLimit,
                // Owner scope, pushed DOWN into the engine's query rather than
                // applied to the rows that come back. A post-filter under a
                // `limit` silently returns fewer rows than asked for — ask for
                // 20 and get 3 because 17 belonged to somebody else — which is
                // design §6.1's "never post-filter a widened pool". It is also
                // the only version that works at all: the engine's `FactRecord`
                // does not carry an owner, so there is nothing here to filter
                // ON. An agent whose memory is shared (a team agent, or a
                // personal agent shared with other people, TASK-1248) widens
                // the same push-down deliberately: `memoryReadScope` omits the
                // owner filter only after `agents:resolve` let this caller use
                // that agent, and the rows are that agent's shared knowledge —
                // never another agent's, never another person's under a
                // Just-me agent.
                //
                // The conversation feed (TASK-626) is the one read that does NOT
                // widen on a team agent: a conversation belongs to one person,
                // so the owner is ALWAYS pushed down with it. Without that, a
                // teammate who learned (or guessed) another member's
                // conversation id would read what that person said in it. With
                // it, a foreign id answers nothing.
                ...(input.conversationId !== undefined
                  ? { ownerUserId: access.userId, conversationId: input.conversationId }
                  : memoryReadScope(access)),
                // `about: 'user'` means "the person talking", and what a write
                // stored under that is `user:<userId>`. Same rewrite, both
                // directions — see `subject.ts`.
                ...(input.profile === true
                  ? { about: rewriteSpeaker('user', ownerUserId), slots: [...SLOTS] }
                  : input.about !== undefined
                    ? { about: rewriteSpeaker(input.about, ownerUserId) }
                    : {}),
                ...(input.query !== undefined ? { query: input.query } : {}),
                ...(input.query !== undefined
                  ? { poolSize: Math.min(200, Math.max(40, Math.ceil(limit * 40 / 15))) }
                  : {}),
                ...(input.activeOnly !== undefined ? { activeOnly: input.activeOnly } : {}),
              },
            );

            const result = requireEngineResult(raw, MEMORY_RECALL_HOOK, FACTS_RECALL_HOOK);

            // A malformed `statements` is an ERROR, not an empty memory — the
            // same call `requireEngineResult` just made one line up, and for the
            // same reason. Coercing a non-array to `[]` here would render "the
            // engine answered nonsense" and "you have no memories" identically
            // to a person and to a model, and one of them is a lie. Only
            // reachable through an engine contract violation, which is exactly
            // when a loud failure is worth more than a plausible one.
            //
            // `undefined` is NOT tolerated: `statements` is the answer. That is
            // the asymmetry with `degraded` below, which is a signal ABOUT the
            // answer and whose absence honestly means "nothing was degraded".
            if (!Array.isArray(result.statements)) {
              throw new PluginError({
                code: 'invalid-return',
                plugin: PLUGIN_NAME,
                hookName: MEMORY_RECALL_HOOK,
                message: `${FACTS_RECALL_HOOK} returned a non-array statements; memory cannot report an empty answer for a store whose response it could not read`,
              });
            }
            // A `degraded` that is present but not an array is malformed for the
            // same reason. Absent is fine and means "nothing was degraded".
            if (result.degraded !== undefined && !Array.isArray(result.degraded)) {
              throw new PluginError({
                code: 'invalid-return',
                plugin: PLUGIN_NAME,
                hookName: MEMORY_RECALL_HOOK,
                message: `${FACTS_RECALL_HOOK} returned a non-array degraded; a degradation signal we cannot read is not the same as no degradation`,
              });
            }
            // And its ELEMENTS, the same step `toMemoryStatement` takes for
            // `statements` rows: validating the array but not what is in it
            // would hand a caller `[42]` or `[null]` on a payload typed
            // `string[]`. An unreadable element is thrown on, not dropped (a
            // dropped element is a silently discarded degradation signal) and
            // not coerced (`String(null)` is a flag the engine never raised).
            // The message is a static literal: the element is engine-supplied
            // and never interpolated. Only the TYPE is checked — the vocabulary
            // is deliberately open, so a flag a newer engine learned to raise
            // still passes through verbatim below. `for...of`, not `every`:
            // `every` skips a hole, and the spread below would then hand the
            // caller that hole as a real `undefined`.
            for (const flag of result.degraded ?? []) {
              if (typeof flag !== 'string') {
                throw new PluginError({
                  code: 'invalid-return',
                  plugin: PLUGIN_NAME,
                  hookName: MEMORY_RECALL_HOOK,
                  message: `${FACTS_RECALL_HOOK} returned a non-string degraded flag; a degradation signal we cannot read is not one we may hand a caller`,
                });
              }
            }

            for (const row of result.statements) {
              toMemoryStatement(row);
            }
            return result;
          };
          let engineLimit = input.profile === true ? Math.max(32, limit) : limit;
          let result = await readPrimary(engineLimit);
          const activeOnly = input.activeOnly !== false;
          // Each subject's slot chains read whole (closed rows included): the
          // replaced row and the correction may sit outside the retrieved
          // pool while the stale re-mention ranks inside it.
          const readSlotGroup = async (
            seed: readonly EngineFactRecord[] = result.statements,
          ): Promise<EngineFactRecord[]> => {
            const abouts = [
              ...new Set(
                seed
                  .filter((row) => typeof row.slot === 'string' && row.slot !== '')
                  .map((row) => row.about),
              ),
            ];
            const group: EngineFactRecord[] = [];
            for (const about of abouts) {
              const slotRows = requireEngineResult(
                await recallFacts<EngineRecallOutput>(bus, ctx, access, FACTS_RECALL_HOOK, {
                  limit: 200,
                  ...memoryReadScope(access),
                  about,
                  slots: [...SLOTS],
                  activeOnly: false,
                }),
                MEMORY_RECALL_HOOK,
                FACTS_RECALL_HOOK,
              );
              if (Array.isArray(slotRows.statements)) group.push(...slotRows.statements);
            }
            return group;
          };
          let page: EngineFactRecord[];
          // History only: active rows the equivalent active read would hide.
          let overridden = new Set<EngineFactRecord>();
          if (input.profile === true && activeOnly) {
            // The chains (closed rows included) let the pick recognise a
            // re-mention of a replaced value (TASK-602).
            page = selectProfileRows(
              result.statements,
              limit,
              needsSlotHistory(result.statements) ? await readSlotGroup() : [],
            );
          } else if (activeOnly) {
            // §3.4 on the read path: a correction survives the next chat
            // mention. A lower-provenance row that merely restates a value the
            // person replaced is the stale value coming back, not news — see
            // `dropRementionedSlotRows`.
            page = dropRementionedSlotRows(result.statements, await readSlotGroup()).slice(0, limit);
          } else {
            // History shows every row, but says which active ones the active
            // read hides — otherwise an outranked row looks current and a
            // person edits the one the agent never uses. The same selection
            // functions as the active branches decide, so the mark and the
            // hide cannot drift.
            //
            // One exception: a re-mention of a value the person marked never
            // right is hidden here too, active or closed, unless the person
            // restated it (TASK-665 ruling, Vinay 2026-09-28 — history is a
            // surface, "hide it everywhere"). The export's predicate, so the
            // two cannot drift. A replaced value's re-mention stays: it was
            // once true. The limit applies AFTER hiding: while the engine
            // answered a full list and the page is still short, ask for more.
            let group = await readSlotGroup();
            let hidden = retractedRementionRows(result.statements, group);
            while (
              result.statements.length - hidden.size < limit &&
              result.statements.length >= engineLimit &&
              engineLimit < ENGINE_READ_CAP
            ) {
              engineLimit = Math.min(ENGINE_READ_CAP, engineLimit + Math.max(hidden.size, limit));
              result = await readPrimary(engineLimit);
              group = await readSlotGroup();
              hidden = retractedRementionRows(result.statements, group);
            }
            page = result.statements.filter((row) => !hidden.has(row)).slice(0, limit);
            if (input.profile === true) {
              // The winners come from the ACTIVE slot rows read on their own,
              // not from this page: the page is recency-ordered and capped,
              // and an old human correction (never closed) is exactly the row
              // that falls off it — which would crown a newer outranked row.
              const activeRows = requireEngineResult(
                await recallFacts<EngineRecallOutput>(bus, ctx, access, FACTS_RECALL_HOOK, {
                  limit: 200,
                  ...memoryReadScope(access),
                  about: rewriteSpeaker(SPEAKER_SUBJECT, ownerUserId),
                  slots: [...SLOTS],
                  activeOnly: true,
                }),
                MEMORY_RECALL_HOOK,
                FACTS_RECALL_HOOK,
              );
              // Refused, not coerced: an empty winner set would mark every
              // active row overridden — nonsense rendered as an answer, the
              // same lie the primary read's array check refuses.
              if (!Array.isArray(activeRows.statements)) {
                throw new PluginError({
                  code: 'invalid-return',
                  plugin: PLUGIN_NAME,
                  hookName: MEMORY_RECALL_HOOK,
                  message: `${FACTS_RECALL_HOOK} returned a non-array statements; memory cannot say which profile rows are in effect`,
                });
              }
              // Same chains the active profile read passes, so the mark and
              // the pick cannot drift.
              const chain = needsSlotHistory(activeRows.statements)
                ? await readSlotGroup(activeRows.statements)
                : [];
              const winners = new Set(
                selectProfileRows(activeRows.statements, Number.MAX_SAFE_INTEGER, chain).map(
                  (row) => row.id,
                ),
              );
              overridden = new Set(
                result.statements.filter(
                  (row) =>
                    row.until === undefined &&
                    typeof row.slot === 'string' &&
                    row.slot !== '' &&
                    !winners.has(row.id),
                ),
              );
            } else {
              overridden = rementionedSlotRows(result.statements, group);
            }
          }
          const visibleIds = new Set(page.map((row) => row.id));
          // How each subject reads. (`about: 'user'` and `profile: true` above
          // still mean the caller's own key: only owner routes send them.)
          const aboutText = await subjectTexts(bus, ctx, access, page.map((row) => row.about));

          // Per-answer conversation ordinals (design doc "Signal" section,
          // TASK-611): a copy of `page` sorted chronologically the same way
          // `renderEvidenceTable` orders rows (`when` asc, then `id` asc), so
          // the numbers read #1, #2, ... top to bottom in the rendered
          // evidence table. One ordinal per DISTINCT non-empty string
          // `conversationId`, assigned in first-appearance order over that
          // chronological pass — not over `page`'s own (recency) order. A
          // non-string `conversationId` is treated as absent, never thrown
          // on: this is a derived display hint, not a validated contract
          // field. The raw id is never put on the ordinal map's values or on
          // any output payload.
          const conversationOrdinals = new Map<string, number>();
          for (const row of [...page].sort(
            (a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id),
          )) {
            if (typeof row.conversationId === 'string' && row.conversationId !== '') {
              if (!conversationOrdinals.has(row.conversationId)) {
                conversationOrdinals.set(row.conversationId, conversationOrdinals.size + 1);
              }
            }
          }

          return {
            statements: page.map((row) => {
              const mapped = toMemoryStatement(row);
              const conversation =
                typeof row.conversationId === 'string'
                  ? conversationOrdinals.get(row.conversationId)
                  : undefined;
              const savedBy =
                row.provenance === 'human'
                  ? ('person' as const)
                  : row.provenance === 'agent'
                    ? ('agent' as const)
                    : undefined;
              return {
                ...mapped,
                aboutText: aboutText(row.about),
                // No until suffix: `closure` owns closure, and a "→ superseded"
                // beside a Forgotten badge is the contradiction TASK-526 fixed.
                whenText: formatEvidenceWhen({ when: mapped.when }, asOf),
                ...(savedBy !== undefined ? { savedBy } : {}),
                ...(conversation !== undefined ? { conversation } : {}),
                ...(row.until !== undefined
                  ? {
                      // A never-true row is a retraction too (no `closedBy`),
                      // so the bit is tested FIRST or it would read Forgotten.
                      closure:
                        row.neverTrue === true
                          ? ('retracted' as const)
                          : row.closedBy === undefined
                            ? ('forgotten' as const)
                            : ('replaced' as const),
                    }
                  : overridden.has(row)
                    ? { closure: 'overridden' as const }
                    : {}),
                ...(typeof row.closedBy === 'string' && visibleIds.has(row.closedBy)
                  ? { closedBy: row.closedBy }
                  : {}),
              };
            }),
            // Verbatim. Not re-derived, not re-ordered, not filtered, not
            // "corrected" — including the asymmetry where an empty store with
            // no providers raises `'semantic'` but not `'ranking'` (embedding
            // is store-independent, reranking is pool-dependent). That
            // asymmetry is pinned by an engine contract case; a product layer
            // that normalized it would be overwriting a measurement with an
            // assumption.
            degraded: result.degraded === undefined ? [] : [...result.degraded],
            visibility: access.visibility,
          };
        },
      );

      // ---------------------------------------------------------------
      // Statements saved on purpose, in one batch: all of them or none. The
      // caller has checked them and resolved access, and says whose write it
      // is. Answers their ids, in order.
      // ---------------------------------------------------------------
      const recordAll = async (
        ctx: AgentContext,
        access: MemoryAccess,
        statements: ReadonlyArray<{ about: string; relation: string; value: string; when: string; slot?: string }>,
        hookName: string,
        provenance: 'agent' | 'human',
        speakerNames?: readonly string[],
      ): Promise<string[]> => {
        // `recordFacts`, like every engine write here: it stamps the turn's
        // audience on the statement (TASK-1091). In a turn that isn't
        // private it refuses, before anything is written, a statement the
        // speaker rule doesn't file as written: in a turn that keeps the
        // rule, the rewritten speaker below included. Handed the access
        // already resolved, so it knows whose memory this is (TASK-1204).
        const raw = await recordFacts<EngineRecordOutput>(
          bus,
          ctx,
          access,
          FACTS_RECORD_HOOK,
          {
            // No `batchKey`. Idempotency keys exist because `chat:end` can
            // fire twice on the same dialogue; a person pressing "remember"
            // twice means it twice, and dedup here would silently discard
            // the second one.
            statements: statements.map(({ about, slot, ...said }) => ({
              ...said,
              about: rewriteSpeaker(about, access.userId),
              // The supersession key. OMITTED, not nulled, when there is none:
              // `FactStatementInput.slot` is optional and absent means "no
              // slot" — stored, retrievable, inert. Sending `slot: null` would
              // be a different (and unsupported) claim.
              //
              // Most relations land here with no slot and that is the
              // measured baseline, not a gap: a false positive
              // (`visited` -> `lives_in`) CLOSES a true fact and no read
              // path recovers it, while a false negative merely leaves two
              // rows. See `slots.ts` for the rung-0 numbers that killed the
              // embedding half.
              //
              // Never `PENDING_SLOT` either — and here it is unreachable
              // rather than merely declined, because `deriveSlot` is a
              // synchronous table lookup with no producer to be unavailable.
              ...(slot !== undefined ? { slot } : {}),
              // The provenance rule: `human` from the hooks a person's own
              // write comes through (`memory:remember`, `memory:correct`),
              // which hardcode it. `memory_fix` picks its own. Nothing
              // reachable from a payload can change it.
              provenance,
              ownerUserId: access.userId,
              // Provenance only, never a retrieval key — and absent
              // rather than faked when the turn has no conversation
              // (a canary, an admin probe) or is a routine run
              // (`conversationOf`, TASK-616).
              ...conversationField(ctx),
            })),
          },
          speakerNames,
        );

        const result = requireEngineResult(raw, hookName, FACTS_RECORD_HOOK);
        return statements.map((_, i) => {
          const id = result.records?.[i]?.id;
          if (typeof id !== 'string' || id === '') {
            throw new PluginError({
              code: 'invalid-return',
              plugin: PLUGIN_NAME,
              hookName,
              message: `${FACTS_RECORD_HOOK} recorded no statement for one it was sent`,
            });
          }
          return id;
        });
      };

      // ---------------------------------------------------------------
      // One of them, shared by memory:remember and memory_fix. Validates its
      // own fields; the caller has already refused privilege fields.
      // ---------------------------------------------------------------
      const recordOne = async (
        ctx: AgentContext,
        access: MemoryAccess,
        input: { about?: unknown; relation?: unknown; value?: unknown; when?: unknown },
        hookName: string,
        provenance: 'agent' | 'human',
        speakerNames?: readonly string[],
      ): Promise<string> => {
        const about = requireNonEmptyString(input?.about, 'about', hookName);
        const relation = requireNonEmptyString(input?.relation, 'relation', hookName);
        const value = requireNonEmptyString(input?.value, 'value', hookName);
        if (input.when !== undefined && !isUsableString(input.when)) {
          throw invalid('when must be a non-empty string when set', hookName);
        }
        // The engine is the authority on what a valid instant is (it
        // rejects an offsetless local time rather than guess a timezone),
        // so we do not re-validate the format here — two validators for one
        // rule is exactly the drift invariant 4 is about. We only supply a
        // default, and the default is unambiguous by construction.
        const when = (input.when as string | undefined) ?? new Date().toISOString();

        // Derived here, in the product layer, not in the engine: the engine
        // takes a slot it is given (design §3.3/§3.5) and has no vocabulary
        // of its own. Cannot throw and cannot reach a network — see
        // `deriveSlot`.
        const slot = deriveSlot(relation) ?? undefined;
        const statement = { about, relation, value, when, ...(slot !== undefined ? { slot } : {}) };
        const [id] = await recordAll(ctx, access, [statement], hookName, provenance, speakerNames);
        return id!;
      };

      // ---------------------------------------------------------------
      // memory:remember — the human write. Provenance: human.
      // ---------------------------------------------------------------
      bus.registerService<MemoryRememberInput, MemoryRememberOutput>(
        MEMORY_REMEMBER_HOOK,
        PLUGIN_NAME,
        async (ctx: AgentContext, input: MemoryRememberInput) => {
          rejectPrivilegeFields(input, MEMORY_REMEMBER_HOOK);
          const access = await resolveMemoryAccess(bus, ctx);
          assertMayChangeMemory(ctx, access, MEMORY_REMEMBER_HOOK);
          const id = await recordOne(ctx, access, input, MEMORY_REMEMBER_HOOK, 'human');
          onFactsChanged(ctx);
          return { id };
        },
      );

      // ---------------------------------------------------------------
      // The agent's fix of one memory, with WHY it was wrong: what
      // `memory_fix` is handed. `trusted` is this plugin's own word and never
      // comes from a payload.
      // ---------------------------------------------------------------
      const correct: CorrectFn = async (ctx, access, input, trusted) => {
        // Everything is validated BEFORE the retract, so a refused call
        // has written nothing.
        const id = requireNonEmptyString(input?.id, 'id', MEMORY_CORRECT_HOOK);
        requireNonEmptyString(input?.about, 'about', MEMORY_CORRECT_HOOK);
        requireNonEmptyString(input?.relation, 'relation', MEMORY_CORRECT_HOOK);
        requireNonEmptyString(input?.value, 'value', MEMORY_CORRECT_HOOK);
        const reason: unknown = input?.reason;
        if (reason !== 'changed' && reason !== 'never-right') {
          throw invalid("reason must be 'changed' or 'never-right'", MEMORY_CORRECT_HOOK);
        }

        try {
          if (reason === 'never-right') {
            // Retract FIRST. `supersede` acts only on ACTIVE rows, and the
            // write below closes the old row by slot — so recording first
            // would leave nothing for the retract to mark and the mistake
            // would read "Replaced". Retracting first re-opens whatever the
            // mistake had closed, and the write then closes THAT row.
            //
            // Scoped exactly like `memory:forget`: on a personal agent an id
            // owned by somebody else is refused by not taking effect (no
            // oracle), and on a team agent a member may retract any row of
            // the agent's shared memory.
            await bus.call<unknown, unknown>(FACTS_SUPERSEDE_HOOK, ctx, {
              ids: [id],
              neverTrue: true,
              ...memoryReadScope(access),
            });
          }
          // Failure window: if this write fails after a never-right retract,
          // the retract stands and the error propagates. A retry converges —
          // the second retract is a no-op on a row no longer active. The one
          // refusal a retry can't clear is `recordFacts` refusing a person in
          // a shared turn (TASK-1091), and `memory_fix` checks for it before
          // it calls this.
          const newId = await recordOne(
            ctx,
            access,
            {
              about: input.about,
              relation: input.relation,
              value: input.value,
              ...(trusted.when !== undefined ? { when: trusted.when } : {}),
            },
            MEMORY_CORRECT_HOOK,
            trusted.provenance,
            trusted.speakerNames,
          );
          if (reason === 'changed') {
            // The write above closes a SLOTTED old row through the slot rule.
            // A slot-less old row is in no chain, so nothing closed it — we
            // close it here, BY the new row, so it reads "Replaced" rather
            // than staying active beside it (TASK-632).
            //
            // Sent unconditionally, because the engine decides and this layer
            // does not know the old row's slot: `by` closes only a row that is
            // still active AND slot-less. A slotted row the slot rule already
            // closed is not active; one in a different chain is refused (its
            // closure belongs to that chain). Either way it is left exactly as
            // the write left it — slot-ful rows behave as before.
            //
            // Same scope as the never-right retract and `memory:forget`: a
            // foreign id on a personal agent is refused by not taking effect.
            //
            // ⚠ The two closures differ on undo. Forgetting the new row later
            // re-opens a SLOTTED old row (the chain re-settles, TASK-448) but
            // NOT a slot-less one closed here — the person said it changed.
            // And `memory:facts:reinstate` re-opens neither (both have a
            // successor). Undo for a Fix is `memory:uncorrect` (TASK-634),
            // over `memory:facts:revert`, which re-opens either.
            //
            // Failure window: if this call fails, the new row stands and the
            // old one stays active (the pre-TASK-632 state) and the error
            // propagates.
            await bus.call<unknown, unknown>(FACTS_SUPERSEDE_HOOK, ctx, {
              ids: [id],
              by: newId,
              ...memoryReadScope(access),
            });
          }
          return { id: newId };
        } finally {
          // Even when a later step failed: the old memory may be closed
          // already, and the files must not keep it.
          onFactsChanged(ctx);
        }
      };

      // ---------------------------------------------------------------
      // Take a correction back: each new row is retracted, and what it
      // replaced opens again as the SAME row, in one transaction per new row.
      // Nothing is recorded. Unforget cannot do this: a replaced row is not a
      // retraction, and forgetting the new row alone re-opens an old row in a
      // slot but never one without. Answers whether any was taken back.
      //
      // The SAME scope `memory:forget` sends: whoever could forget the new
      // rows can take them back; a foreign id is refused by not taking effect.
      // ---------------------------------------------------------------
      const takeBack = async (
        ctx: AgentContext,
        access: MemoryAccess,
        saved: MemoryUncorrectInput['saved'],
        hookName: string,
      ): Promise<boolean> => {
        let undone = false;
        try {
          for (const { id, replaced } of saved) {
            const raw = await bus.call<unknown, { reverted?: unknown; restored?: unknown } | null>(
              FACTS_REVERT_HOOK,
              ctx,
              { id, restore: replaced, ...memoryReadScope(access) },
            );
            const result = requireEngineResult(raw, hookName, FACTS_REVERT_HOOK);
            if (
              !Array.isArray(result.reverted) ||
              result.reverted.some((v) => typeof v !== 'string') ||
              !Array.isArray(result.restored) ||
              result.restored.some((v) => typeof v !== 'string')
            ) {
              throw new PluginError({
                code: 'invalid-return',
                plugin: PLUGIN_NAME,
                hookName,
                message: `${FACTS_REVERT_HOOK} returned no reverted/restored lists`,
              });
            }
            if (result.reverted.length > 0) undone = true;
          }
        } finally {
          // Even when a later one failed: the files must not keep the others.
          if (undone) onFactsChanged(ctx);
        }
        return undone;
      };

      // ---------------------------------------------------------------
      // memory:correct — what a person says instead of these memories.
      // Provenance: human.
      // ---------------------------------------------------------------
      const correctAll = async (
        ctx: AgentContext,
        access: MemoryAccess,
        ids: readonly string[],
        value: string,
      ): Promise<MemoryCorrectOutput> => {
        const live = (await readAllRows(bus, ctx, access)).filter((row) => row.until === undefined);
        const olds = ids.flatMap((id) => live.find((row) => row.id === id) ?? []);
        if (olds.length < ids.length) {
          // The same words for a closed, an unknown and another person's id.
          throw invalid('every id must be a memory that is in use', MEMORY_CORRECT_HOOK);
        }

        const inSlot = new Map<string, ExportFact[]>();
        for (const row of olds) {
          if (row.slot === undefined) continue;
          const key = JSON.stringify([row.about, row.slot]);
          inSlot.set(key, [...(inSlot.get(key) ?? []), row]);
        }
        const loose = olds.filter((row) => row.slot === undefined);
        const groups = inSlot.size > 0 ? [...inSlot.values()] : [loose];

        const aboutText = await subjectTexts(bus, ctx, access, olds.map((row) => row.about));
        const now = Date.now();
        const news = groups.map((group, i) => {
          const model = newestOf(group);
          const { about, relation } = model;
          const said = withoutLabel(value, { about, aboutText: aboutText(about), relation, value: model.value });
          // In the slot of the old one. One without a slot can still have a
          // label that has one, and then the new one is in it: not when it only
          // says what is over, which must not end what is true now.
          const slot = model.slot ?? (statesNegation(said) ? undefined : (deriveSlot(relation) ?? undefined));
          const closes = i === 0 && inSlot.size > 0 ? [...group, ...loose] : group;
          // Later than all that is live in that slot, named or not: one dated
          // ahead would end the new one as it arrives.
          const there = live.filter((row) => slot !== undefined && row.about === about && row.slot === slot);
          const after = Date.parse(newestOf([...closes, ...there]).when) + 1;
          return {
            statement: {
              about,
              relation,
              value: said,
              when: new Date(Math.max(now, after)).toISOString(),
              ...(slot !== undefined ? { slot } : {}),
            },
            replaced: ids.filter((id) => closes.some((row) => row.id === id)),
          };
        });

        try {
          const statements = news.map(({ statement }) => statement);
          const newIds = await recordAll(ctx, access, statements, MEMORY_CORRECT_HOOK, 'human');
          const saved = news.map(({ statement, replaced }, i) => ({ id: newIds[i]!, value: statement.value, replaced }));
          if (loose.length > 0) {
            try {
              // The slot rule closed the ones in a slot. These are in no chain,
              // so the first new one closes them.
              await bus.call<unknown, unknown>(FACTS_SUPERSEDE_HOOK, ctx, {
                ids: loose.map((row) => row.id),
                by: saved[0]!.id,
                ...memoryReadScope(access),
              });
            } catch (err) {
              // Both would be in use now. Better none of it, so that trying
              // again works. Should that fail too, both are: what they said is
              // never lost.
              await takeBack(ctx, access, saved, MEMORY_CORRECT_HOOK).catch((failure: unknown) => {
                ctx.logger.warn(CHANGE_FAILED_EVENT, {
                  agentId: ctx.agentId,
                  path: 'correct',
                  errorName: failure instanceof Error ? failure.name : typeof failure,
                });
              });
              throw err;
            }
          }
          return { saved };
        } finally {
          // Even when it failed: some of it may be saved, and the files must
          // not keep the old ones.
          onFactsChanged(ctx);
        }
      };

      bus.registerService<MemoryCorrectInput, MemoryCorrectOutput>(
        MEMORY_CORRECT_HOOK,
        PLUGIN_NAME,
        async (ctx: AgentContext, input: MemoryCorrectInput) => {
          rejectPrivilegeFields(input, MEMORY_CORRECT_HOOK);
          const access = await resolveMemoryAccess(bus, ctx);
          assertMayChangeMemory(ctx, access, MEMORY_CORRECT_HOOK);
          const fields = requireFields(input, ['ids', 'value'], MEMORY_CORRECT_HOOK);
          const ids = requireIds(fields.ids, 'ids', MEMORY_CORRECT_HOOK);
          const value = requireNonEmptyString(fields.value, 'value', MEMORY_CORRECT_HOOK).trim();
          if (!isStorable(value)) {
            throw invalid('value is too long, or has a control character', MEMORY_CORRECT_HOOK);
          }
          // One after the other, so a second correction of the same memory
          // sees that the first has closed it.
          return inWriteOrder(bus, `memory:correct:${ctx.agentId}`, () => correctAll(ctx, access, ids, value));
        },
      );

      // ---------------------------------------------------------------
      // memory:forget — the explicit retraction. Provenance: human.
      // ---------------------------------------------------------------
      bus.registerService<MemoryForgetInput, MemoryForgetOutput>(
        MEMORY_FORGET_HOOK,
        PLUGIN_NAME,
        async (ctx: AgentContext, input: MemoryForgetInput) => {
          rejectPrivilegeFields(input, MEMORY_FORGET_HOOK);
          const access = await resolveMemoryAccess(bus, ctx);
          assertMayChangeMemory(ctx, access, MEMORY_FORGET_HOOK);

          if (!Array.isArray(input?.ids)) {
            throw invalid('ids must be an array', MEMORY_FORGET_HOOK);
          }
          if (input.ids.length === 0) {
            throw invalid('ids must not be empty', MEMORY_FORGET_HOOK);
          }
          input.ids.forEach((id, i) => {
            requireNonEmptyString(id, `ids[${i}]`, MEMORY_FORGET_HOOK);
          });

          // Both scopes go down with the call, and BOTH are refusals rather
          // than filters: the engine closes an id only when it belongs to
          // this tenant AND this owner, so a foreign id has no effect. On a
          // team agent the owner scope is omitted ON PURPOSE — a member may
          // retract any row of the agent's shared memory — while the tenant
          // check still refuses ids from another agent. We do not report
          // which ids were refused — see `MemoryForgetOutput`; reporting it
          // would hand a hostile caller an existence oracle.
          const close = async (ids: string[]): Promise<{ closed: string[]; resettled: string[] }> => {
            const out = await bus.call<unknown, { closed?: unknown; resettled?: unknown } | null>(
              FACTS_SUPERSEDE_HOOK,
              ctx,
              { ids, ...memoryReadScope(access) },
            );
            // An answer without the lists means nothing more to do, not an
            // error: the close itself is done, and a Forget must not fail
            // over what the engine says about it.
            return { closed: stringsIn(out?.closed), resettled: stringsIn(out?.resettled) };
          };

          // A fact can have several rows: another chat saved it too, or the
          // agent and the observer both did. The person asked for the fact to
          // go, so every active row saying the same thing (`isCopyOf`) goes
          // with the ones they named. Closing a slot's current row also
          // re-opens the one it had closed (TASK-448). That is right for a
          // different value, and wrong for the same one or for one they
          // forgot before, so those go too, until what comes back is neither.
          //
          // Rows are compared with the ones NAMED, never with a copy of them:
          // "Portland, Maine" takes "Portland" with it, and that must not go
          // on to take "Portland, Oregon".
          //
          // One read, before anything is written: a store that can't be read
          // refuses the Forget whole. It holds the named rows whether they
          // are open or closed by now, so pressing Forget again after a
          // failure, or on a page a moment old, still finds what is left.
          const rows = await readAllRows(bus, ctx, access);
          const named = rows.filter((row) => input.ids.includes(row.id));
          const copies = rows.filter((row) => named.some((n) => isCopyOf(row, n)));
          const mustGo = new Set([...copies, ...replacedCopiesOfForgotten(rows)].map((row) => row.id));
          try {
            const current = copies.filter((row) => row.until === undefined).map((row) => row.id);
            let next = [...new Set([...input.ids, ...current])];
            while (next.length > 0) {
              const { closed, resettled } = await close(next);
              // Closed now, so nothing re-opens it: every round leaves fewer,
              // and one that closed none is the last.
              if (closed.filter((id) => mustGo.delete(id)).length === 0) break;
              next = resettled.filter((id) => mustGo.has(id));
            }
          } finally {
            // Even when a later step failed: something may be forgotten
            // already, and the files must not keep it.
            onFactsChanged(ctx);
          }
          return {};
        },
      );

      // ---------------------------------------------------------------
      // memory:unforget — Undo for a Forget. Provenance: UNCHANGED.
      // ---------------------------------------------------------------
      //
      // The row comes back as the same row: nothing is recorded, so an
      // agent-saved memory stays agent-saved. Re-saving it as the person
      // (what Undo did before TASK-630) raised its provenance to `human`, and
      // a human row outranks newer non-human values — so one Undo silently
      // changed which fact the profile picks.
      bus.registerService<MemoryUnforgetInput, MemoryUnforgetOutput>(
        MEMORY_UNFORGET_HOOK,
        PLUGIN_NAME,
        async (ctx: AgentContext, input: MemoryUnforgetInput) => {
          rejectPrivilegeFields(input, MEMORY_UNFORGET_HOOK);
          const access = await resolveMemoryAccess(bus, ctx);
          assertMayChangeMemory(ctx, access, MEMORY_UNFORGET_HOOK);

          if (!Array.isArray(input?.ids)) {
            throw invalid('ids must be an array', MEMORY_UNFORGET_HOOK);
          }
          if (input.ids.length === 0) {
            throw invalid('ids must not be empty', MEMORY_UNFORGET_HOOK);
          }
          input.ids.forEach((id, i) => {
            requireNonEmptyString(id, `ids[${i}]`, MEMORY_UNFORGET_HOOK);
          });

          // The copies that Forget closed come back with it. Left forgotten,
          // they would show as such in History and keep the value from being
          // learned again. A copy forgotten BEFORE this one, or saved after it,
          // was its own Forget, and stays.
          const rows = (await readAllRows(bus, ctx, access)).filter(isForgotten);
          const named = rows.filter((row) => input.ids.includes(row.id));
          const copies = rows.filter((row) =>
            named.some(
              (n) =>
                isCopyOf(row, n) &&
                Date.parse(row.until!) >= Date.parse(n.until!) &&
                Date.parse(row.recordedAt) <= Date.parse(n.until!),
            ),
          );

          // The SAME scope `memory:forget` sends, for the same reasons: owner
          // scope on a personal agent, tenant-only on a team agent. Whoever
          // could forget a row can bring it back; a foreign id is refused by
          // not taking effect.
          const raw = await bus.call<unknown, { reinstated?: unknown } | null>(
            FACTS_REINSTATE_HOOK,
            ctx,
            {
              ids: [...new Set([...input.ids, ...copies.map((row) => row.id)])],
              ...memoryReadScope(access),
            },
          );
          const result = requireEngineResult(raw, MEMORY_UNFORGET_HOOK, FACTS_REINSTATE_HOOK);
          if (
            !Array.isArray(result.reinstated) ||
            result.reinstated.some((id) => typeof id !== 'string')
          ) {
            throw new PluginError({
              code: 'invalid-return',
              plugin: PLUGIN_NAME,
              hookName: MEMORY_UNFORGET_HOOK,
              message: `${FACTS_REINSTATE_HOOK} returned no reinstated list`,
            });
          }
          const reinstated = result.reinstated as string[];

          if (reinstated.length > 0) onFactsChanged(ctx);
          // Only what was asked about: the copies are bookkeeping.
          return { restored: reinstated.filter((id) => input.ids.includes(id)) };
        },
      );

      // ---------------------------------------------------------------
      // memory:uncorrect — Undo for a correction (TASK-634), and for a fix
      // the agent made. Provenance: UNCHANGED.
      // ---------------------------------------------------------------
      bus.registerService<MemoryUncorrectInput, MemoryUncorrectOutput>(
        MEMORY_UNCORRECT_HOOK,
        PLUGIN_NAME,
        async (ctx: AgentContext, input: MemoryUncorrectInput) => {
          rejectPrivilegeFields(input, MEMORY_UNCORRECT_HOOK);
          const access = await resolveMemoryAccess(bus, ctx);
          assertMayChangeMemory(ctx, access, MEMORY_UNCORRECT_HOOK);
          const fields = requireFields(input, ['saved'], MEMORY_UNCORRECT_HOOK);
          const saved = requireSome(fields.saved, 'saved', MEMORY_UNCORRECT_HOOK).map((one, i) => {
            const { id, replaced } = requireFields(one, ['id', 'replaced'], MEMORY_UNCORRECT_HOOK);
            return {
              id: requireNonEmptyString(id, `saved[${i}].id`, MEMORY_UNCORRECT_HOOK),
              replaced: requireIds(replaced, `saved[${i}].replaced`, MEMORY_UNCORRECT_HOOK),
            };
          });
          return { undone: await takeBack(ctx, access, saved, MEMORY_UNCORRECT_HOOK) };
        },
      );

      // ---------------------------------------------------------------
      // chat:end — the observer. Provenance: extracted.
      // ---------------------------------------------------------------
      //
      // ## Why this subscriber returns before its work finishes
      //
      // Design §3.0: `chat:end` must not block on a ~30s call. That is not
      // only a latency preference — `HookBus.fire` puts NO CLOCK on a
      // subscriber (documented in `hook-bus.ts`: "`fire` has no timeout —
      // deliberately, since a subscriber's slowness must not fail the thing
      // it is observing"), so a subscriber that awaited an extraction would
      // hold the turn open for as long as the provider took, with nothing
      // outside it able to end the wait. Detaching is what makes the
      // observer's slowness cost nothing. (Since TASK-551 the orchestrator's
      // SYNTHESIZED `chat:end` fires bound each subscriber at 30 s, and since
      // TASK-555 so does the runner-reported one @ax/ipc-core fires. Neither
      // changes this: an awaited extraction would either hold the turn open
      // or be cut off mid-flight and skipped.)
      //
      // ## Why it also never throws
      //
      // `fire`'s failure log is NOT guarded: `ctx.logger.error(...)` in the
      // catch block raises a `TypeError` under a ctx with no logger, and that
      // `TypeError` escapes `fire()` — skipping every REMAINING subscriber on
      // `chat:end` and reaching the caller wearing the wrong error's name.
      // (That is a real, filed defect, and this card deliberately does not
      // fix it.) A handler that cannot throw cannot reach that path, so
      // everything below is inside a try/catch and the detached promise
      // carries its own `.catch`.
      //
      // The net posture: this subscriber can neither stall `chat:end` nor
      // break it, at the cost of every failure being invisible unless it
      // emits an event — which is why `failure.ts` exists and why the tests
      // assert an event on every failure path, not only on the happy one.
      // `async` with nothing awaited inside, deliberately: `SubscriberHandler`
      // is typed as returning a promise, and the whole point of this handler
      // is that it awaits nothing.
      const observeCfg: ObserveConfig = {
        memoryOpsHook,
        model: parsedMemoryOps.modelId,
        observerTimeoutMs,
        onFactsChanged,
        pausedUsers,
        pendingCursors: new Map<string, number>(),
        activity,
      };
      const scheduler =
        incrementalCfg === undefined
          ? undefined
          : createIncrementalScheduler({
              ...incrementalCfg,
              runPass: (ctx, trigger, chatEndPayload) =>
                runConversationPass(bus, ctx, trigger, observeCfg, chatEndPayload),
              ...(config.onObserverDetached !== undefined
                ? { onDetached: config.onObserverDetached }
                : {}),
            });
      schedulerRef = scheduler;

      bus.subscribe<{ outcome?: unknown }>(CHAT_END_HOOK, PLUGIN_NAME, async (ctx, payload) => {
        // Fire-and-forget. `void` rather than `await`, and the whole body is
        // already non-throwing, so there is nothing here for `fire` to log.
        //
        // NOTE memory still does NOT skip `ctx.source === 'routine'` as a
        // class, the way `@ax/memory-strata`'s observer did (deleted in
        // TASK-608). Strata's memory was the agent's own episodic tree, which
        // a scheduled fire would have polluted with its own internal work.
        // This store is owner-scoped statements, and design §3.2 settles the
        // case explicitly: "Conversations with no live person — a routine run
        // — carry the routine owner's id", which is a rule for how a
        // routine's statements are STORED, not a reason not to store them.
        // `owner.ts` says the same in as many words and does not branch on
        // `source`.
        //
        // What memory DOES skip is a pass a `memory:pre-capture` subscriber
        // refuses (TASK-908, see `observe()`), and @ax/routines refuses a
        // task check-in's conversation. A repeat routine's runs are captured
        // as before. A refusal leaves the cursor where it is, so a later pass
        // that isn't refused reads those turns too.
        //
        // What `source` DOES change is attribution (TASK-616): a routine
        // turn's rows are stored with no conversation, because a routine's
        // hidden per-fire conversation is not one the person had, and
        // counting it let skill-reflection's own passes inflate the
        // distinct-conversation gate. See `conversation.ts`.
        //
        // Nor does memory skip `'external'` (TASK-1091), a turn where someone
        // without access to the agent is present. It runs as a real user who
        // answers for it, in a real thread, so it is captured and attributed
        // like any other. What governs its capture is `ctx.audience` and the
        // speaker scope (`speakerScope`, TASK-1204), not `source` alone: a
        // shared turn's statements are stamped shared, and an outsider's turn
        // stores nothing under a person subject: `user`, `user:<id>`, or a
        // speaker's name from `memory:pre-capture` (`breaksSpeakerRule`,
        // TASK-1146). There `ctx.userId` is the requester, never the person
        // talking. A team agent's MEMBER turn runs as the member who wrote it,
        // so it files what they say about themself under their own key,
        // stamped with the turn like the rest (TASK-1209).
        // (From Slack no outsider's turn is captured: channel-slack's
        // `memory:pre-capture` veto refuses every thread an outsider talks
        // in, TASK-1094.)
        //
        // TASK-625: when this host extracts incrementally, `chat:end` is the
        // FINAL pass over the canonical transcript's remaining turns — queued
        // behind any pass still running for the conversation, and whatever
        // the outcome kind, because the turns a crashed session persisted are
        // real. Otherwise it is the one extraction, over its own messages.
        const conversationId = ctx.conversationId;
        if (
          scheduler !== undefined &&
          typeof conversationId === 'string' &&
          conversationId !== '' &&
          canExtractIncrementally(bus)
        ) {
          try {
            scheduler.onChatEnd(ctx as AgentContext & { conversationId: string }, payload);
          } catch {
            // Non-throwing today (maps and a timer); guarded like the
            // turn-end handler so a future change cannot reach `fire`'s
            // unguarded logger path described above.
          }
          return undefined;
        }
        const work = observeChatEnd(bus, ctx, payload, observeCfg).catch(() => {
          // Unreachable: `observeChatEnd` catches everything and logs it.
          // Present because a detached promise that CAN reject is an
          // unhandled rejection, and "unreachable" is a claim about today's
          // code rather than tomorrow's.
        });
        config.onObserverDetached?.(work);
        return undefined;
      });

      // ---------------------------------------------------------------
      // chat:start and chat:turn-end — whether a person answered what the
      // agent asked them (`ask-first.ts`). Heard with the extraction off too:
      // the agent can still note and fix. In-memory state only, so there is
      // nothing to wait for, and the answer leaves the event as it is.
      // ---------------------------------------------------------------
      bus.subscribe<unknown>(CHAT_START_HOOK, PLUGIN_NAME, async (ctx) => {
        askFirst.message(ctx);
        return undefined;
      });
      bus.subscribe<{ role?: unknown } | undefined>(CHAT_TURN_END_HOOK, PLUGIN_NAME, async (ctx, payload) => {
        if (payload?.role === 'assistant') askFirst.replied(ctx);
        return undefined;
      });

      // ---------------------------------------------------------------
      // chat:turn-end — incremental extraction triggers (TASK-625).
      // ---------------------------------------------------------------
      //
      // Same posture as `chat:end`: returns at once, never throws, and every
      // pass is detached (see `incremental.ts`). A turn never waits on memory.
      if (scheduler !== undefined) {
        const sched = scheduler;
        bus.subscribe<{ role?: unknown; reqId?: unknown }>(
          CHAT_TURN_END_HOOK,
          PLUGIN_NAME,
          async (ctx, payload) => {
            try {
              if (canExtractIncrementally(bus)) sched.onTurnEnd(ctx, payload);
            } catch {
              // `onTurnEnd` only touches in-memory state and a timer; there is
              // nothing to report and no turn to fail.
            }
            return undefined;
          },
        );
      }

      // ---------------------------------------------------------------
      // memory:status — the caller's own "extraction paused" state, and
      // optionally one conversation's extraction state (TASK-626). Answers
      // for ctx.userId and nobody else; the input names no user.
      // ---------------------------------------------------------------
      bus.registerService<MemoryStatusInput | undefined, MemoryStatusOutput>(
        MEMORY_STATUS_HOOK,
        PLUGIN_NAME,
        async (ctx, rawInput) => {
          // `{}` and no input at all both mean "just the pause", as before.
          const conversationId =
            rawInput !== null && typeof rawInput === 'object'
              ? (rawInput as { conversationId?: unknown }).conversationId
              : undefined;
          if (conversationId !== undefined && !isUsableString(conversationId)) {
            throw invalid('conversationId must be a non-empty string when set', MEMORY_STATUS_HOOK);
          }
          const userId = ctx.userId;
          const hasUser = typeof userId === 'string' && userId !== '';
          const base: MemoryStatusOutput =
            hasUser && pausedUsers.has(userId)
              ? { extraction: 'paused', reason: 'missing-credential' }
              : { extraction: 'ok' };
          if (conversationId === undefined) return base;
          // Keyed by ctx.userId: a caller asking about someone else's
          // conversation reads their OWN (absent, so `idle`) state for it.
          return {
            ...base,
            conversation: {
              state: hasUser ? activity.state({ userId, conversationId }) : 'idle',
            },
          };
        },
      );

      // ---------------------------------------------------------------
      // memory:recall-receipts (TASK-628) — explicitly selected recalled evidence
      // in one conversation, each row with its since-state, and what replies
      // there changed. Answers only the caller's own receipts and changes
      // (stored agent AND user must match ctx); the conversation id is a
      // filter, never an authority.
      // ---------------------------------------------------------------
      bus.registerService<MemoryRecallReceiptsInput, MemoryRecallReceiptsOutput>(
        MEMORY_RECALL_RECEIPTS_HOOK,
        PLUGIN_NAME,
        async (ctx, rawInput) => {
          rejectPrivilegeFields(rawInput, MEMORY_RECALL_RECEIPTS_HOOK);
          const conversationId =
            rawInput !== null && typeof rawInput === 'object'
              ? (rawInput as { conversationId?: unknown }).conversationId
              : undefined;
          if (!isUsableString(conversationId) || conversationId.length > MAX_CONVERSATION_ID_CHARS) {
            throw invalid(
              `conversationId must be a non-empty string of at most ${MAX_CONVERSATION_ID_CHARS} characters`,
              MEMORY_RECALL_RECEIPTS_HOOK,
            );
          }
          // Same gate as every other read: a caller who may not read this
          // agent's memory reads no snapshot of it either.
          const access = await resolveMemoryAccess(bus, ctx);
          const receipts = await readRecallReceipts(bus, ctx, conversationId, maxRecallLimit);
          const changes = await readMemoryChanges(bus, ctx, conversationId, () =>
            readAllRows(bus, ctx, access),
          );
          return {
            receipts,
            ...(changes.length > 0 ? { changes } : {}),
            visibility: access.visibility,
          };
        },
      );

      await registerMemoryRecall(bus);
      await registerMemoryUse(bus);
      const allRows = (ctx: AgentContext, access: MemoryAccess): Promise<ExportFact[]> =>
        readAllRows(bus, ctx, access);
      const notes = (ctx: AgentContext, access: MemoryAccess): Promise<Forgotten | undefined> =>
        readForgottenNotes(bus, ctx, access);
      await registerMemoryNote(
        bus,
        onFactsChanged,
        (ctx, access, query) => readPriorRows(bus, ctx, access, query),
        allRows,
        notes,
        askFirst,
      );
      await registerMemoryForget(bus, allRows);
      await registerMemoryFix(bus, allRows, correct, notes, askFirst);

      bus.subscribe<unknown>('agents:deleted', PLUGIN_NAME, async (ctx, payload) => {
        await forgetDeletedAgent(bus, ctx, payload, exporter);
        return undefined;
      });

      if (eraseCfg.intervalMs > 0) {
        const sweep = (): void => {
          if (shuttingDown || erasing !== undefined) return;
          erasing = eraseForgotten(bus, {
            now: () => new Date(),
            stopped: () => shuttingDown,
            ...(exporter === undefined ? {} : { files: exporter }),
          })
            // It never throws; a logger that does must not become a crash.
            .catch(() => {})
            .finally(() => {
              erasing = undefined;
            });
        };
        eraseStart = setTimeout(() => {
          if (shuttingDown) return;
          sweep();
          eraseTimer = setInterval(sweep, eraseCfg.intervalMs);
          eraseTimer.unref?.();
        }, eraseCfg.initialDelayMs);
        eraseStart.unref?.();
      }
    },

    async shutdown() {
      shuttingDown = true;
      clearTimeout(eraseStart);
      clearInterval(eraseTimer);
      // All three at once: the kernel gives a plugin only so long, and a sweep
      // finishing its agent must not use up the time the exports need. Only that
      // agent's own export waits, while the sweep clears its files and erases.
      const done = await Promise.allSettled([
        erasing,
        (async () => schedulerRef?.shutdown())(),
        (async () => exporterRef?.shutdown())(),
      ]);
      const broke = done.find((one) => one.status === 'rejected');
      if (broke !== undefined) throw broke.reason;
    },
  };
}

interface ObserveConfig {
  memoryOpsHook: string;
  model: string;
  observerTimeoutMs: number;
  onFactsChanged?: (ctx: AgentContext) => void;
  pausedUsers: Set<string>;
  /**
   * Cursors whose durable write FAILED, kept in-process until a write
   * succeeds (TASK-625). Without it, the next pass would start from the
   * stale stored cursor and, if the conversation had moved on, cover a
   * LONGER range under a new batch key — re-recording the turns the lost
   * write had already covered. Holds only conversations with a failed
   * write, so it stays small; single-replica host, as for `pausedUsers`.
   */
  pendingCursors: Map<string, number>;
  /** Per-conversation extraction state (TASK-626); see `activity.ts`. */
  activity: ConversationActivityTracker;
}

/** What a producer gets: the wired extraction call, the wired write, the owner. */
interface ObserveDeps {
  llmCall: (input: LlmCallInput) => Promise<LlmCallOutput>;
  record: (input: ObserverRecordInput) => Promise<{ records?: Array<{ id?: unknown }> } | null>;
  /** The twin check's read (TASK-641) — see {@link readPriorRows}. */
  priorRows: PriorRowsFn;
  /** The twin check's chain read (TASK-649) — see {@link readRetractedValue}. */
  retractedValue: RetractedValueFn;
  /** The retracted-twin check's read (TASK-654) — see {@link readAllRows}. */
  retractedRows: RetractedRowsFn;
  /** The same check's notes of erased rows — see {@link readForgottenNotes}. */
  forgottenNotes: ForgottenNotesFn;
  /** Every row, for what a statement says is over. */
  allRows: AllRowsFn;
  /**
   * The turns this pass may read: those from after the newest Forget in the
   * conversation, whoever's it is. Throws when it can't tell, so the pass
   * waits. Ask it before the model reads anything: {@link savable} goes by it.
   */
  readable: <T extends DialogueTurn & { createdAt?: string }>(turns: readonly T[]) => Promise<T[]>;
  savable: SavableFn;
  ownerUserId: string;
  /**
   * Whose memory this is and who is talking (TASK-1204): `speakerScope(ctx,
   * access)`, from `ctx` and the resolved access like the owner, never a
   * payload. It decides where a fact about a person is filed, if anywhere.
   */
  speakerScope: SpeakerScope;
  /**
   * The speakers this pass's `memory:pre-capture` answer named (TASK-1146):
   * in a turn that keeps the speaker rule, no fact is stored under them; in a
   * team agent's member turn, one is filed under the member's own key.
   */
  speakerNames: readonly string[];
  userId: string | undefined;
}

/**
 * Run one observation. **Never throws** — see the subscriber's comment for
 * why that is load-bearing rather than tidy.
 *
 * Shared by the legacy `chat:end` path and the incremental passes
 * (TASK-625): the capture ask (TASK-908), access, the provider check, the
 * wrapped provider and engine calls, the paused-state bookkeeping and the
 * failure events live here once. `produce` supplies only WHAT is extracted.
 * Resolves `true` when the producer returned (whatever it reported) and
 * `false` when anything threw — the incremental pass keeps its cursor on
 * `false`, so the turns are tried again. A refused pass resolves `true`
 * without running the producer: a refusal is a decision, not a failure, and
 * the cursor never moved.
 */
async function observe(
  bus: HookBus,
  ctx: AgentContext,
  cfg: ObserveConfig,
  trigger: PassTrigger | undefined,
  produce: (deps: ObserveDeps) => Promise<ObserverResult | undefined>,
): Promise<boolean> {
  const userId = typeof ctx.userId === 'string' && ctx.userId !== '' ? ctx.userId : undefined;
  try {
    // Ask first (TASK-908). Any plugin may refuse to let memory learn from a
    // conversation, and @ax/routines refuses a task check-in's. The ask comes
    // before access, the transcript, the cursor, the model and the store, so
    // a refused pass reads nothing, writes nothing and leaves its cursor
    // where it was. If the fire itself throws, the catch below records
    // nothing either. A subscriber that throws, or misses the bound, is
    // skipped by the bus and the pass goes on (see
    // MEMORY_PRE_CAPTURE_SUBSCRIBER_TIMEOUT_MS). With no conversation there
    // is nothing to refuse, and memory doesn't ask. `memory_note` asks the
    // same question before it writes (TASK-1094), through the same
    // `captureCheck`, so a refusal stops the agent's own notes too.
    //
    // The answer also names the people speaking in the conversation
    // (TASK-1146). The producer below drops a fact filed under them in a
    // turn that keeps the speaker rule, and files it under the member's own
    // key in a team agent's member turn (`speakerSubject`, TASK-1204). An
    // answer memory can't read throws, so the catch below records nothing
    // and an incremental pass keeps its cursor: the turns are tried again,
    // never captured without the names.
    const check = await captureCheck(bus, ctx);
    if (check.refusal !== undefined) {
      // `info`: a refusal is a decision, not a fault. Ids and the
      // subscriber's own reason only, never conversation text.
      ctx.logger.info(CAPTURE_REFUSED_EVENT, {
        agentId: ctx.agentId,
        refusedBy: check.refusal.source,
        reason: check.refusal.reason,
        ...(trigger !== undefined ? { trigger } : {}),
      });
      return true;
    }

    // Access from `ctx`, resolved through `agents:resolve` BEFORE any
    // provider or engine call. This THROWS for a context with no owner (an
    // owner-less canary session) and for a caller whose membership was
    // revoked between turns — both correct, and both inside the try: a
    // statement stored under an owner-less id could never be read back by
    // anyone, and a revoked member's statement must never land at all, so
    // the honest outcome is to record nothing and say so.
    const access = await resolveMemoryAccess(bus, ctx);
    const ownerUserId = access.userId;

    if (!bus.hasService(cfg.memoryOpsHook)) {
      // The `optionalCalls` degradation, realized. `warn` rather than
      // `error`: unlike a missing credential this is a preset-shape fact, not
      // a per-turn surprise, and it is the same on every turn of the host's
      // life.
      ctx.logger.warn(OBSERVER_FAILED_EVENT, {
        agentId: ctx.agentId,
        reason: 'llm-provider-unregistered',
        hook: cfg.memoryOpsHook,
        ...(trigger !== undefined ? { trigger } : {}),
      });
      return false;
    }

    const { conversationId } = ctx;
    const { readable, savable } = heedForgets(
      async () => (conversationId ? forgottenHere(bus, ctx, conversationId) : []),
      () => readAllRows(bus, ctx, access),
    );

    const result = await produce({
      llmCall: async (input: LlmCallInput) => {
        const out = await bus.call<LlmCallInput, LlmCallOutput>(cfg.memoryOpsHook, ctx, {
          ...input,
          // Applied HERE rather than at the call site, so a future memory
          // operation cannot forget it.
          reasoningEffort: MEMORY_OPS_REASONING,
        });
        // The provider answered, so a credential resolved for this user:
        // whatever paused them is fixed. Only a RESOLVED call may clear it.
        if (userId !== undefined) cfg.pausedUsers.delete(userId);
        return out;
      },
      record: async (input: ObserverRecordInput) => {
        // Re-resolved before each write, as always: a member revoked
        // mid-pass writes nothing. The write door is handed this fresh
        // answer, to know whose memory it writes (TASK-1204).
        const fresh = await resolveMemoryAccess(bus, ctx);
        // `recordFacts`: the batch is stamped with this turn's audience (on a
        // team agent, a member's own key private), and the person-subject
        // backstop runs, from the same `ctx` and the same names as the
        // `audience` and `speakerNames` below that already dropped those
        // facts. Handed the names, it doesn't ask again.
        const out = await recordFacts<{ records?: Array<{ id?: unknown }> }>(
          bus,
          ctx,
          fresh,
          FACTS_RECORD_HOOK,
          input,
          check.speakerNames,
        );
        cfg.onFactsChanged?.(ctx);
        return out;
      },
      priorRows: (query) => readPriorRows(bus, ctx, access, query),
      retractedValue: (query) => readRetractedValue(bus, ctx, access, query),
      retractedRows: () => readAllRows(bus, ctx, access, { retracted: true }),
      forgottenNotes: () => readForgottenNotes(bus, ctx, access),
      allRows: () => readAllRows(bus, ctx, access),
      readable,
      savable,
      ownerUserId,
      // From `ctx` and the access resolved above, never a payload, like the
      // owner: where the producer's statements about a person are filed, if
      // anywhere (TASK-1091, TASK-1204). The write door re-resolves access
      // and asks the same rule, so a member who stopped being one mid-pass
      // writes nothing.
      speakerScope: speakerScope(ctx, access),
      // From the answer above, never the extraction: whose names a subject
      // made of them is (TASK-1146).
      speakerNames: check.speakerNames,
      userId,
    });

    if (result !== undefined) logObserverResult(ctx, result, trigger);
    return true;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    // A missing credential will not fix itself and costs every turn until
    // somebody stores a key, so it gets its own event at `error` volume —
    // the "memory paused" state. Everything else keeps the path's `warn`.
    if (isMissingCredential(err)) {
      // An incremental pass retries a paused user (TASK-645), so without this
      // every quiet spell would log a fresh `error` for a pause already
      // reported. The line on the way INTO the pause, and `chat:end`'s own
      // (at most one per session), stay at `error`.
      const repeat =
        trigger !== undefined && trigger !== 'chat-end' && userId !== undefined && cfg.pausedUsers.has(userId);
      if (userId !== undefined) cfg.pausedUsers.add(userId);
      const bindings = {
        err: error,
        agentId: ctx.agentId,
        path: 'observer',
        ...(trigger !== undefined ? { trigger } : {}),
        ...noCredentialFields(),
      };
      if (repeat) ctx.logger.debug(NO_CREDENTIAL_EVENT, bindings);
      else ctx.logger.error(NO_CREDENTIAL_EVENT, bindings);
      return false;
    }
    ctx.logger.warn(memoryFailureEvent(err, OBSERVER_FAILED_EVENT), {
      err: error,
      agentId: ctx.agentId,
      reason: 'observer-threw',
      ...(trigger !== undefined ? { trigger } : {}),
    });
    return false;
  }
}

/** The legacy path: one extraction over `chat:end`'s own messages. */
async function observeChatEnd(
  bus: HookBus,
  ctx: AgentContext,
  payload: { outcome?: unknown } | undefined,
  cfg: ObserveConfig,
): Promise<void> {
  const messages = chatEndMessages(payload);
  if (messages === undefined) return;
  await observe(bus, ctx, cfg, undefined, (deps) => observeMessages(ctx, cfg, messages, deps));
}

/**
 * `chat:end`'s own messages, or `undefined` when there are none to read.
 *
 * A terminated outcome (a `chat:start` veto, a runner crash, a timeout)
 * carries no transcript, and a malformed payload carries nothing we can
 * read. Both skip silently: neither is a failure of the memory path.
 */
function chatEndMessages(payload: { outcome?: unknown } | undefined): UntrustedMessage[] | undefined {
  const outcome = payload?.outcome;
  if (outcome === null || typeof outcome !== 'object') return undefined;
  const { kind, messages } = outcome as { kind?: unknown; messages?: unknown };
  if (kind !== 'complete' || !Array.isArray(messages) || messages.length === 0) return undefined;
  return messages as UntrustedMessage[];
}

/**
 * One extraction over a list of `chat:end` messages — the legacy shape.
 *
 * These have no times, so nothing says which of them came after a Forget. Once
 * something was forgotten in the conversation, none is read.
 */
async function observeMessages(
  ctx: AgentContext,
  cfg: ObserveConfig,
  messages: UntrustedMessage[],
  deps: ObserveDeps,
): Promise<ObserverResult> {
  const { llmCall, record, priorRows, retractedValue, retractedRows, forgottenNotes, allRows, ownerUserId, speakerScope, speakerNames } = deps;
  return runObserver({
    messages: await deps.readable(filterDialogue(messages)),
    // The runner sends the text of these and not which tools ran.
    note: OUTSIDE_TEXT_NOTE,
    llmCall,
    record,
    priorRows,
    retractedValue,
    retractedRows,
    forgottenNotes,
    allRows,
    savable: deps.savable,
    ownerUserId,
    speakerScope,
    speakerNames,
    // The batch identity keeps the real conversation; the rows are
    // attributed per `conversationOf` (a routine run is not a
    // conversation the person had — TASK-616).
    conversationId: ctx.conversationId,
    statementConversationId: conversationOf(ctx),
    model: cfg.model,
    now: new Date(),
    timeoutMs: cfg.observerTimeoutMs,
  });
}

/** How many dialogue turns before a pass's first new turn it may see. */
const CONTEXT_TURNS = 2;

/**
 * One incremental pass over a conversation's canonical transcript (TASK-625).
 *
 * 1. A paused user is NOT skipped (TASK-645): every pass tries, because only
 *    a resolved call may clear the pause, and the first one that resolves
 *    after a key is stored clears it mid-conversation. A pass that starts
 *    paused fires no `extracting`, and a repeat miss logs at `debug`.
 * 2. Read the cursor and the transcript. The new turns are those at or after
 *    the cursor, up to and including the LAST assistant turn: a user message
 *    with no reply yet is not a completed turn, and taking it now would split
 *    it from its answer. `chat:end` takes everything — the session is over.
 * 3. Extract with up to {@link CONTEXT_TURNS} earlier dialogue turns in view,
 *    record under the range key, then move the cursor past every turn the
 *    range spans (tool turns included). Once something was forgotten in the
 *    conversation, both start after the newest Forget, and what came before
 *    it is passed over for good.
 *
 * The cursor moves on every outcome the producer RETURNS — recorded,
 * skipped, and also a timeout or schema failure, which drop the batch exactly
 * as the `chat:end` path always has. It stays put when anything throws (the
 * transcript read, the provider, the engine), so those turns are retried by
 * the next pass under the same key. A failed cursor WRITE is reported on its
 * own reason (`cursor-write-failed`, logged just before the pass's result)
 * and the position is carried in-process until a write succeeds.
 */
async function runConversationPass(
  bus: HookBus,
  ctx: AgentContext & { conversationId: string },
  trigger: PassTrigger,
  cfg: ObserveConfig,
  chatEndPayload: { outcome?: unknown } | undefined,
): Promise<void> {
  const conversationId = ctx.conversationId;
  // The activity signal (TASK-626). `undefined` for a routine run or a
  // context with no user: then nothing below fires or tracks anything.
  const target = activityTarget(ctx);
  // Set only once the pass has fresh turns and is about to extract. A pass
  // that never gets there (nothing new, paused, an early throw) fires
  // nothing — "extracting… nothing" every idle tick would be noise.
  let started = false;
  // A pass that starts while its user is paused is a retry that most likely
  // hits the same missing key. It still fires its terminal — that ending is
  // how the rail learns the pause is over — but it neither announces nor
  // tracks `extracting`: the push and the pull stay in step (activity.ts),
  // and every quiet spell would otherwise flash "noting…".
  const startedPaused = target !== undefined && cfg.pausedUsers.has(target.userId);
  // Ids the engine reported writing during this pass, from the record
  // wrapper below — the ids actually stored, not the facts extracted.
  const writtenIds = new Set<string>();
  const beginExtracting = async (): Promise<void> => {
    started = true;
    if (target === undefined || startedPaused) return;
    cfg.activity.begin(target);
    await fireConversationActivity(bus, ctx, { ...target, state: 'extracting' });
  };

  const produced = await observe(bus, ctx, cfg, trigger, async (deps) => {
    const { llmCall, priorRows, retractedValue, retractedRows, forgottenNotes, allRows, ownerUserId, speakerScope, speakerNames, userId } = deps;
    const record: ObserveDeps['record'] = async (input) => {
      const out = await deps.record(input);
      for (const row of out?.records ?? []) {
        if (typeof row?.id === 'string' && row.id !== '') writtenIds.add(row.id);
      }
      return out;
    };
    // No paused gate here (TASK-645): a paused user's pass still tries,
    // because only a resolved call clears the pause, and skipping would leave
    // a restored key unnoticed until `chat:end`. The retry costs a cursor
    // read and a transcript read per pass (passes are activity-driven, never
    // a loop), then fails at the provider's credential lookup, before any
    // network call. `observe()` logs a repeat of a known pause at `debug`.
    if (userId === undefined) {
      throw new Error('an incremental pass needs the caller userId to read the transcript');
    }

    // The durable cursor, unless a write this process could not persist got
    // further — see `pendingCursors`.
    const cursor = Math.max(
      await readCursor(bus, ctx, conversationId),
      cfg.pendingCursors.get(conversationId) ?? 0,
    );
    let rawTurns: unknown[];
    let origin: unknown;
    try {
      const read = await bus.call<{ conversationId: string; userId: string }, { conversation?: { origin?: unknown }; turns?: unknown } | null>(
        CONVERSATIONS_GET_HOOK,
        ctx,
        { conversationId, userId },
      );
      rawTurns = Array.isArray(read?.turns) ? (read.turns as unknown[]) : [];
      origin = read?.conversation?.origin;
    } catch (err) {
      if (!(trigger === 'chat-end' && err instanceof PluginError && err.code === 'not-found')) throw err;
      rawTurns = [];
    }

    // A conversation with NO canonical transcript — the store has never
    // heard of it, or it has no turns — at `chat:end`, with nothing ever
    // covered: fall back to `chat:end`'s own messages, exactly as before.
    // Safe from double-recording by construction: every pass reads the same
    // transcript, so if it is empty no pass has recorded anything for this
    // conversation. Without this, a session whose turns were never
    // persisted (a host with the store loaded but a producer that does not
    // write to it) would silently stop being remembered at all.
    if (trigger === 'chat-end' && cursor === 0 && rawTurns.length === 0) {
      const messages = chatEndMessages(chatEndPayload);
      if (messages === undefined) return { kind: 'skipped', reason: 'no-new-turns' };
      await beginExtracting();
      return observeMessages(ctx, cfg, messages, { ...deps, record });
    }
    const dialogue = filterTranscriptTurns(rawTurns);

    let fresh = dialogue.filter((turn) => turn.turnIndex >= cursor);
    if (trigger !== 'chat-end') {
      let lastAssistant = -1;
      fresh.forEach((turn, i) => {
        if (turn.role === 'assistant') lastAssistant = i;
      });
      fresh = fresh.slice(0, lastAssistant + 1);
    }
    const last = fresh[fresh.length - 1];
    if (last === undefined) {
      // Nothing new, but a carried cursor is still owed to storage: retry
      // it here, so the durable copy catches up without waiting for a turn.
      const pending = cfg.pendingCursors.get(conversationId);
      if (pending !== undefined) await persistCursor(bus, ctx, cfg, trigger, pending);
      return { kind: 'skipped', reason: 'no-new-turns' };
    }
    // Asked after the transcript was read, so every Forget a reply in it made is
    // known, and about the whole of it: a Forget may be from before the cursor.
    const readable = await deps.readable(dialogue);
    const context = readable.filter((turn) => turn.turnIndex < cursor).slice(-CONTEXT_TURNS);
    fresh = readable.filter((turn) => turn.turnIndex >= cursor && turn.turnIndex <= last.turnIndex);
    if (fresh.length > 0) await beginExtracting();

    const result = await runTurnObserver({
      context,
      fresh,
      // Of the whole chat: a later reply can still repeat what a tool said.
      note: outsideTextNote(rawTurns, origin),
      llmCall,
      record,
      priorRows,
      retractedValue,
      retractedRows,
      forgottenNotes,
      allRows,
      savable: deps.savable,
      ownerUserId,
      speakerScope,
      speakerNames,
      // Batch identity: the real conversation. Stored attribution: per
      // `conversationOf`, so a routine turn's rows carry none (TASK-616).
      conversationId,
      statementConversationId: conversationOf(ctx),
      model: cfg.model,
      now: new Date(),
      timeoutMs: cfg.observerTimeoutMs,
    });
    // Also when a Forget came while the model was reading and nothing was saved:
    // these turns came before it, so no later pass would read them either.
    await persistCursor(bus, ctx, cfg, trigger, last.turnIndex + 1);
    return result;
  });

  if (!started || target === undefined) return;
  // EXACTLY ONE terminal per started pass.
  //
  // - The producer returned (`produced`): the cursor moved, so these turns
  //   are done — `recorded` if the engine wrote anything, else `idle`
  //   (nothing durable, a timeout, an unreadable answer, all unusable).
  // - Something threw: the cursor held and the next pass retries the turns.
  //   `paused` when the throw was a missing credential (observe() has just
  //   put the user in `pausedUsers`), otherwise `failed`.
  const terminal: ConversationPassTerminal = produced
    ? writtenIds.size > 0
      ? 'recorded'
      : 'idle'
    : cfg.pausedUsers.has(target.userId)
      ? 'paused'
      : 'failed';
  cfg.activity.end(target, terminal);
  await fireConversationActivity(bus, ctx, {
    ...target,
    state: terminal,
    ...(terminal === 'recorded' ? { statementIds: [...writtenIds] } : {}),
  });
}

/**
 * Rows at most this many per subject are read for the twin check — the
 * engines' own listing cap. A conversation with more rows than this about one
 * subject is checked against its most recent ones only; an older twin is then
 * missed, which leaves the pre-TASK-641 duplicate rather than losing a fact.
 */
const PRIOR_ROWS_PER_ABOUT = 200;

/**
 * The twin check's read (TASK-641, `twins.ts`): every row — active AND closed
 * — about each subject, in this conversation, owned by this owner.
 *
 * Owner-scoped ALWAYS, even on a team agent, for the same reason the
 * conversation feed is: a conversation belongs to one person. Access was
 * resolved by `observe()` before this runs. Throws on an unreadable answer;
 * the caller fails open (see `TwinCheck`).
 *
 * Audience-scoped too, like every engine read (`recallFacts`, handed the
 * resolved `access`): a turn with the shared scope (a personal agent's shared
 * or outsider's turn, and one from a source this build doesn't know on any
 * agent) checks its statements against shared rows only, as if no private
 * row existed, and a member's or an outsider's turn on a team agent against
 * every row, in any audience (TASK-1204, TASK-1209). The same holds for the
 * two reads below.
 */
async function readPriorRows(
  bus: HookBus,
  ctx: AgentContext,
  access: MemoryAccess,
  query: { abouts: string[]; ownerUserId: string; conversationId: string },
): Promise<PriorRow[]> {
  const rows: PriorRow[] = [];
  for (const about of query.abouts) {
    const raw = await recallFacts<EngineRecallOutput>(bus, ctx, access, FACTS_RECALL_HOOK, {
      about,
      ownerUserId: query.ownerUserId,
      conversationId: query.conversationId,
      activeOnly: false,
      limit: PRIOR_ROWS_PER_ABOUT,
    });
    if (raw == null || !Array.isArray(raw.statements)) {
      throw new Error(`${FACTS_RECALL_HOOK} returned no statements array for the twin check`);
    }
    for (const row of raw.statements as unknown[]) {
      if (row === null || typeof row !== 'object') continue;
      const { about: a, relation, value, provenance, until } = row as Record<string, unknown>;
      if (typeof a !== 'string' || typeof relation !== 'string' || typeof value !== 'string') continue;
      rows.push({
        about: a,
        relation,
        value,
        ...(typeof provenance === 'string' ? { provenance } : {}),
        ...(typeof until === 'string' ? { until } : {}),
      });
    }
  }
  return rows;
}

/**
 * The twin check's chain read (TASK-649): is `value` retracted in the owner's
 * `(about, slot)` chain? Every conversation, closed rows included — the Fix
 * that retracted it may have been made anywhere. Owner-scoped for the same
 * reason {@link readPriorRows} is. Throws on an unreadable answer; the caller
 * fails open.
 */
async function readRetractedValue(
  bus: HookBus,
  ctx: AgentContext,
  access: MemoryAccess,
  query: { about: string; slot: string; value: string; ownerUserId: string },
): Promise<boolean> {
  const raw = await recallFacts<EngineRecallOutput>(bus, ctx, access, FACTS_RECALL_HOOK, {
    about: query.about,
    ownerUserId: query.ownerUserId,
    slots: [query.slot],
    activeOnly: false,
    limit: PRIOR_ROWS_PER_ABOUT,
  });
  if (raw == null || !Array.isArray(raw.statements)) {
    throw new Error(`${FACTS_RECALL_HOOK} returned no statements array for the twin check's chain read`);
  }
  return isRetractedValue(raw.statements, query.about, query.slot, query.value);
}

/**
 * Every row this caller may change, open and closed: what `memory:forget` and
 * its Undo compare to find the copies of a fact. With `retracted`, only those
 * somebody took back, which is what the observer checks before it learns
 * something again. Else the whole store, because the row that
 * matters can sit under any number of newer ones, and the export reads as much
 * after every change. The scope is the one the Forget itself is sent with: where
 * one memory serves everyone who uses the agent, what one of them forgot must
 * not be learned again in another's chat.
 *
 * Audience-scoped like every other read (`recallFacts`), here by filtering,
 * since a scan has no audience of its own: a shared turn compares shared rows
 * only. A row whose text can't be read matches nothing.
 */
async function readAllRows(
  bus: HookBus,
  ctx: AgentContext,
  access: MemoryAccess,
  only: { retracted?: true } = {},
): Promise<ExportFact[]> {
  const sharedOnly = recallAudienceScope(ctx, access).audience === 'shared';
  return (await scanFacts(bus, ctx, { ...memoryReadScope(access), ...only })).filter((row: unknown) => {
    if (row === null || typeof row !== 'object') return false;
    const { id, about, relation, value, audience } = row as Record<string, unknown>;
    if ([id, about, relation, value].some((field) => typeof field !== 'string')) return false;
    return !sharedOnly || audience === 'shared';
  });
}

/** The one dated last, and of two dated the same, the one saved last. */
function newestOf(rows: readonly ExportFact[]): ExportFact {
  const age = (a: ExportFact, b: ExportFact): number =>
    Date.parse(a.when) - Date.parse(b.when) || Date.parse(a.recordedAt) - Date.parse(b.recordedAt);
  return rows.reduce((newest, row) => (age(row, newest) > 0 ? row : newest));
}

/** The notes of erased rows that count where {@link readAllRows} would have read the row. */
function readForgottenNotes(bus: HookBus, ctx: AgentContext, access: MemoryAccess): Promise<Forgotten | undefined> {
  return readNotes(bus, ctx, {
    ...memoryReadScope(access),
    sharedOnly: recallAudienceScope(ctx, access).audience === 'shared',
  });
}

function stringsIn(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
}

/**
 * Write the cursor durably; on failure, carry it in-process and say so.
 *
 * Carried so the next pass starts AFTER these turns even though storage
 * still has the old cursor. Only a host restart before a later write succeeds
 * loses it; then the next pass re-covers from the stored cursor — the same
 * range if nothing was said since (same key, an engine no-op), a longer one
 * if the conversation moved on (a new key: those turns are recorded again).
 * Stated, not hidden.
 *
 * Reported on its OWN reason, and the pass's result is still returned and
 * logged (this line first, then the `recorded` line): the batch is stored,
 * and folding this into `observer-threw` would show a recorded batch as a
 * pure failure. Never throws.
 */
async function persistCursor(
  bus: HookBus,
  ctx: AgentContext & { conversationId: string },
  cfg: ObserveConfig,
  trigger: PassTrigger,
  next: number,
): Promise<void> {
  try {
    await writeCursor(bus, ctx, ctx.conversationId, next);
    cfg.pendingCursors.delete(ctx.conversationId);
  } catch (err) {
    cfg.pendingCursors.set(ctx.conversationId, next);
    ctx.logger.warn(OBSERVER_FAILED_EVENT, {
      err: err instanceof Error ? err : new Error(String(err)),
      agentId: ctx.agentId,
      reason: 'cursor-write-failed',
      trigger,
    });
  }
}

/**
 * The observer's audit line. COUNTS AND KINDS ONLY — never a statement, never
 * a fragment of dialogue, never the model's reply. The whole input to this
 * path is untrusted content, and a log is a sink like any other.
 *
 * Every non-`recorded` outcome is reported, because the whole path is
 * detached: a batch that was dropped is otherwise indistinguishable from a
 * conversation that had nothing worth remembering.
 */
function logObserverResult(
  ctx: AgentContext,
  result: ObserverResult,
  trigger?: PassTrigger,
): void {
  // `trigger` names which incremental pass ran (TASK-625); absent on the
  // legacy `chat:end` path, so its lines are unchanged.
  const base = {
    agentId: ctx.agentId,
    sessionId: ctx.sessionId,
    ...(trigger !== undefined ? { trigger } : {}),
  };
  switch (result.kind) {
    case 'skipped':
      // A failed twin read can end here too (TASK-654): the conversation
      // read fails open, then the retracted check drops every kept statement.
      // The failure is reported exactly as on the `recorded` path.
      if ('twinCheck' in result && result.twinCheck === 'failed') {
        logTwinCheckFailed(ctx, base, result.twinCheckError);
      }
      // `debug`: an ordinary turn with nothing durable in it is the common
      // case, not a problem.
      ctx.logger.debug(OBSERVER_RUN_EVENT, {
        ...base,
        outcome: 'skipped',
        reason: result.reason,
        ...('selfReports' in result ? { selfReports: result.selfReports } : {}),
        ...('speakerFacts' in result ? { speakerFacts: result.speakerFacts } : {}),
        ...('negated' in result ? { negated: result.negated } : {}),
        ...('contextOnly' in result ? { contextOnly: result.contextOnly } : {}),
        ...('twins' in result ? { twins: result.twins } : {}),
        ...('retracted' in result ? { retracted: result.retracted } : {}),
      });
      return;
    case 'all-unusable':
      // `warn`, not `debug`: the extractor produced facts and every one was
      // unreadable. A partial version of this shows up as `recorded` with a
      // non-zero `unusable`; the total version is the systematic one, and it
      // must not be the quietest line in the system.
      ctx.logger.warn(OBSERVER_FAILED_EVENT, {
        ...base,
        reason: 'all-facts-unusable',
        unusable: result.unusable,
      });
      return;
    case 'timeout':
      ctx.logger.warn(OBSERVER_FAILED_EVENT, {
        ...base,
        reason: 'extraction-timeout',
        timeoutMs: result.timeoutMs,
      });
      return;
    case 'schema-failure':
      // `detail` is the SHAPE description built by `parseFacts` — field names
      // and types, never a value out of the model. See `describeShape`.
      ctx.logger.warn(OBSERVER_FAILED_EVENT, {
        ...base,
        reason: 'extraction-schema-failure',
        detail: result.detail,
      });
      return;
    case 'recorded':
      if (result.twinCheck === 'failed') logTwinCheckFailed(ctx, base, result.twinCheckError);
      ctx.logger.info(OBSERVER_RUN_EVENT, {
        ...base,
        outcome: 'recorded',
        recorded: result.recorded,
        // A persistent non-zero here means the extractor is emitting dates
        // nothing can read — never silent, because the facts are lost.
        unusable: result.unusable,
        // The agent's statements about its own context, its memory
        // operations and its tool failures ("I have no rules", "I couldn't
        // save that"), dropped (TASK-612, TASK-1136). Informational; not a
        // failure.
        selfReports: result.selfReports,
        // Facts the speaker scope filed nowhere: a person subject (`user`,
        // `user:<id>`, a speaker's name) in a turn that keeps the speaker
        // rule, another person's key in a team agent's member turn
        // (TASK-1091, TASK-1146, TASK-1204). 0 in a private turn.
        // Informational: the rule working, not a failure.
        speakerFacts: result.speakerFacts,
        // Positive readings of a negated statement, dropped (TASK-652).
        // Informational; not a failure.
        negated: result.negated,
        // Facts only a context turn supported, dropped (TASK-625). Only an
        // incremental pass has context turns.
        ...(trigger !== undefined ? { contextOnly: result.contextOnly } : {}),
        // Restatements of an agent- or human-saved row in this conversation,
        // not stored (TASK-641). Informational; not a failure.
        twins: result.twins,
        // Restatements of a value the person marked never right, from anyone
        // but the person, not stored (TASK-654). Informational; not a failure.
        retracted: result.retracted,
        // A persistent `true` means the prompt and the model have drifted
        // apart; one retry is the budget, and it is being spent every turn.
        retried: result.retried,
      });
      return;
  }
}

/**
 * The twin read threw and the batch was recorded unfiltered (TASK-641). Its
 * own `warn` line, because a fail-open that nobody hears about is a silent
 * return of the duplicates this check exists to stop. Carries the cause
 * (TASK-649): the facts read's own error, as the cursor-write warning does.
 */
function logTwinCheckFailed(
  ctx: AgentContext,
  base: Record<string, unknown>,
  err: Error | undefined,
): void {
  ctx.logger.warn(OBSERVER_FAILED_EVENT, {
    ...base,
    reason: 'twin-check-failed',
    ...(err !== undefined ? { err } : {}),
  });
}

function isUsableString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

/** The fields every engine row must carry, per `FactRecord`. */
const REQUIRED_ROW_FIELDS = ['id', 'about', 'relation', 'value', 'when'] as const;

const MEMORY_STATEMENT_KINDS: readonly MemoryStatementKind[] = [
  'world',
  'experience',
  'observation',
  'opinion',
];

/**
 * Engine row -> caller statement.
 *
 * An explicit field list, not a spread. Two reasons, and the second is the
 * load-bearing one:
 *
 * 1. `provenance` and `closedBy` are engine-side columns. `closedBy` reaches a
 *    caller only through the recall handler's bounded visibility check — it
 *    names a row only when that row is already in the same returned page, never
 *    verbatim — and `provenance` feeds profile selection without being handed
 *    out, which would start the argument about whether it can be handed back
 *    IN. The recall handler derives the read-only `savedBy` display field from
 *    it; the column itself never leaves.
 * 2. A spread would silently widen this surface every time the engine's
 *    `FactRecord` grows a column — which is how a storage detail ends up in a
 *    transport-agnostic payload without anybody deciding to put it there
 *    (invariant 1).
 *
 * `kind` is optional passthrough: copied when the engine row carries one,
 * absent when it does not. A human `memory:remember` write deliberately
 * invents no classification, so its rows stay kind-less; see
 * `MemoryStatementKind`.
 *
 * ## Why this validates instead of copying
 *
 * Proving `statements` is an array is not proving its ELEMENTS are rows, and a
 * bare field-copy over an unchecked element reproduces one level down the exact
 * defect the array guard was added to kill:
 *
 * - A non-object element (`'nope'`, `42`) copies to a statement-shaped object
 *   full of `undefined`s. That is WORSE than the `[]` it replaced — a caller or
 *   a UI renders it as a real-but-blank memory instead of failing visibly.
 * - A partial row (`{ id }`, the shape schema drift actually produces) does the
 *   same thing while looking even more plausible.
 * - A `null` element threw a bare `TypeError` carrying no `plugin`, no
 *   `hookName` and no `code` — precisely the error shape this plugin says at
 *   length that it does not emit.
 *
 * The check lives HERE, at the single choke point every row passes through,
 * rather than in the recall handler: a future call site that maps rows without
 * remembering to validate them cannot exist if the mapper IS the validator.
 * Same reachability bar as the array guard — only an engine contract violation
 * gets here — and the same answer for the same reason: this file is the
 * template the rest of the epic copies, so the version they copy should be the
 * one that fails loudly.
 */
function toMemoryStatement(row: EngineFactRecord): MemoryStatement {
  const malformed = (why: string): never => {
    throw new PluginError({
      code: 'invalid-return',
      plugin: PLUGIN_NAME,
      hookName: MEMORY_RECALL_HOOK,
      message: `${FACTS_RECALL_HOOK} returned a malformed statement (${why}); a statement we cannot read is not a statement we may hand a caller`,
    });
  };

  // `typeof null === 'object'`, so the null check is not redundant — and null
  // is the element that used to produce the raw `TypeError`.
  if (row === null || typeof row !== 'object' || Array.isArray(row)) {
    malformed('not an object');
  }
  for (const field of REQUIRED_ROW_FIELDS) {
    if (typeof row[field] !== 'string') {
      malformed(`${field} is not a string`);
    }
  }
  // Optional, but if present it must be readable. Passing a non-string `until`
  // through would put a wrong-typed value on the caller-facing payload while
  // every other field had been checked.
  if (row.until !== undefined && typeof row.until !== 'string') {
    malformed('until is present but not a string');
  }
  if (row.slot !== undefined && typeof row.slot !== 'string') {
    malformed('slot is present but not a string');
  }
  if (row.closedBy !== undefined && typeof row.closedBy !== 'string') {
    malformed('closedBy is present but not a string');
  }
  if (row.neverTrue !== undefined && row.neverTrue !== true) {
    malformed('neverTrue is present but not true');
  }
  if (
    row.kind !== undefined &&
    !MEMORY_STATEMENT_KINDS.includes(row.kind as MemoryStatementKind)
  ) {
    malformed('kind is present but not a supported knowledge kind');
  }
  // TASK-1091. Absent is a row stored before audiences existed, which reads as
  // private. Any other value is a row nobody can say who saw.
  if (row.audience !== undefined && row.audience !== 'private' && row.audience !== 'shared') {
    malformed('audience is present but not a known audience');
  }

  return {
    id: row.id,
    about: row.about,
    relation: row.relation,
    value: row.value,
    when: row.when,
    ...(row.until !== undefined ? { until: row.until } : {}),
    ...(row.kind !== undefined ? { kind: row.kind } : {}),
    ...(row.slot !== undefined ? { slot: row.slot } : {}),
    // A display hint, not a validated column: anything but a non-empty
    // string is absent, and absent is no key at all (never `undefined`).
    ...(typeof row.sourceTurnId === 'string' && row.sourceTurnId !== ''
      ? { sourceTurnId: row.sourceTurnId }
      : {}),
    // Only `shared` is a label; a private or unstamped row carries no key.
    ...(row.audience === 'shared' ? { audience: 'shared' as const } : {}),
  };
}
