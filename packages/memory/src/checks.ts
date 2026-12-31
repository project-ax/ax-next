import { PluginError } from '@ax/core';

import { PLUGIN_NAME } from './plugin-name.js';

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

export function invalid(message: string, hookName: string): PluginError {
  return new PluginError({ code: 'invalid-payload', plugin: PLUGIN_NAME, hookName, message });
}

/**
 * Refuses a call that names a memory it can do nothing with. The same code and
 * words for a closed, a hidden, an unknown and another person's id. The same
 * code, too, for a thing that isn't on the pages any more.
 */
export function notInUse(hookName: string, message = 'every id must be a memory that is in use'): PluginError {
  return new PluginError({ code: 'not-in-use', plugin: PLUGIN_NAME, hookName, message });
}

export function isUsableString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

export function requireNonEmptyString(value: unknown, field: string, hookName: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw invalid(`${field} must be a non-empty string`, hookName);
  }
  return value;
}

/**
 * Reject a payload carrying a field only `ctx` may decide.
 *
 * Runs on the raw input before anything else, so a refused call has written
 * nothing and read nothing.
 */
export function rejectPrivilegeFields(input: unknown, hookName: string): void {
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
export function requireEngineResult<T>(result: T | null | undefined, hookName: string, calledHook: string): T {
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
