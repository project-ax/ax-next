/**
 * Re-check, at the moment of a yes, what a held call was checked against.
 *
 * A decision drafted at 7am and approved at 1pm may be approving a world that
 * no longer exists. Replaying the recorded call is byte-faithful to what the
 * human read and blind to everything that changed since. So a row can carry a
 * predicate; it is re-read before anything runs, and if it moved, NOTHING
 * executes. The decision re-opens carrying what changed, with the predicate
 * re-recorded so a second approval (now an informed one) proceeds.
 *
 * WHAT IS LEFT, AND WHY. A tool used to be asked for a predicate when its call
 * was held. The only one that had one asked to install a skill, and skills are
 * no longer installed, so nothing writes a predicate any more and nothing
 * registers a check. This half stays because a row stored before that still
 * carries its predicate. It comes back as "we could not re-check": the person is
 * told once, and their second yes proceeds. A tool that needs the guard again
 * needs both halves: something that records what the call was checked against,
 * and the check hook below.
 *
 * THE CHECK FAILS CLOSED. An unreadable world is a changed world. A check hook
 * that is gone, that throws, or that answers with a shape we cannot read all
 * resolve to "changed", which re-opens the decision and executes nothing. That
 * is the honest reading: we were asked to confirm the world still matches and
 * we could not, so we must not act.
 *
 * The hook name is DYNAMIC: `tool-freshness:check:<toolName>`, built from
 * `call.name`, which is MODEL-AUTHORED. That is the same documented
 * dynamic-service-hook exception `tool:execute:<name>` takes in `replay.ts` and
 * in `ipc-core`'s `tool-execute-host.ts`, and it is safe for the same one
 * narrow reason: `hasService` is an exact-match lookup in a map the HOST
 * populated at boot, so the worst a hostile name can do is MISS. It cannot
 * traverse, glob or escalate, and a miss means "changed", never "run it".
 */
import type { AgentContext, HookBus } from '@ax/core';
import { replaceSurfaceRewriters } from '@ax/core/surface-text';
import type { FreshnessPredicate } from './types.js';

/** The plugin name on this module's log lines. */
const FRESHNESS_LOG_PLUGIN = '@ax/decisions';

export const FRESHNESS_CHECK_PREFIX = 'tool-freshness:check:';

export function freshnessCheckHook(toolName: string): string {
  return `${FRESHNESS_CHECK_PREFIX}${toolName}`;
}

/** `tool-freshness:check:<tool>` input. */
export interface FreshnessCheckInput {
  /** What was recorded when the call was held, exactly as it was stored. */
  predicate: FreshnessPredicate;
}

/** `tool-freshness:check:<tool>` output. */
export interface FreshnessCheckOutput {
  /** The predicate's value RIGHT NOW. Compared against the stored one. */
  value: string;
  /** One human-readable sentence naming what moved. Optional. */
  changed?: string | undefined;
}

/**
 * The value recorded when the world could not be read at all.
 *
 * It is a value like any other, and that is what makes the second approval
 * work: the first approval stales the row and records THIS token, so a
 * second approval — with the check still broken — observes the same token,
 * matches, and proceeds. The human was told once that we could not confirm
 * anything; after that it is their call. Bouncing forever is the alternative,
 * and the acceptance criteria rule it out by name.
 */
export const UNREADABLE_VALUE = 'ax:freshness-unreadable';

/** What a human is told when the guard could not read the world. */
export const UNREADABLE_SENTENCE =
  'We could not re-check whether this is still current, so it is being treated ' +
  'as changed. Nothing was done.';

/**
 * How long a check gets, enforced HERE rather than left to the bus: a service's
 * timeout is set by whoever REGISTERED it, 120 s by default, and a caller cannot
 * cap it. It runs on an approval request, where the deadline is a human watching
 * a button.
 */
const CHECK_BUDGET_MS = 10_000;

const TIMED_OUT = Symbol('freshness-budget-exceeded');

/**
 * Run `work`, but never wait longer than `ms`.
 *
 * The settle-then-race shape is deliberate: racing the raw promise leaves an
 * UNHANDLED REJECTION behind whenever the loser rejects after the budget has
 * already won, and an unhandled rejection in a host process is a crash on some
 * Node configurations. Folding the outcome into a value first means the loser
 * can never reject at all.
 */
async function withBudget<T>(
  work: Promise<T>,
  ms: number,
): Promise<{ ok: true; value: T } | { ok: false; err: unknown } | typeof TIMED_OUT> {
  const settled = work.then(
    (value) => ({ ok: true as const, value }),
    (err: unknown) => ({ ok: false as const, err }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
    // Never hold the process open for a check that is not coming back.
    timer.unref?.();
  });
  try {
    return await Promise.race([settled, budget]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const VALUE_MAX_CHARS = 512;
const CHANGED_MAX_CHARS = 200;

/**
 * One line, plain text, bounded — or `null` when nothing legible survives.
 *
 * Everything that can make rendered text say something other than what is on
 * the wire — C0/C1 controls (a newline forges a separate line in a log or a
 * hold note), the zero-width family, and the bidi overrides/isolates behind
 * Trojan Source (CVE-2021-42574) — becomes a space. That class is the one in
 * `@ax/core/surface-text`, shared with every bidi-aware fence (TASK-562); the
 * function around it is a local twin of `@ax/channel-web`'s `fenceLine`,
 * because plugins do not import each other (invariant 2).
 *
 * The cap counts CODE POINTS, not UTF-16 units, so truncation can never split a
 * surrogate pair and leave a lone half behind.
 */
function fenceLine(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string') return null;
  const flattened = replaceSurfaceRewriters(value).replace(/\s+/g, ' ').trim();
  if (flattened.length === 0) return null;
  const points = [...flattened];
  if (points.length <= maxChars) return flattened;
  return `${points.slice(0, maxChars - 1).join('').trimEnd()}…`;
}

/**
 * A value token, made safe to store.
 *
 * `value` is never rendered — it is compared, and only ever against another
 * value from the same producer — so it is stripped and clamped rather than
 * fenced for legibility. Stripping rather than replacing with a space matters
 * here: the token has to survive a round trip unchanged or the guard trips on
 * its own normalisation.
 */
function normalizeValue(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const stripped = replaceSurfaceRewriters(raw, '').trim();
  if (stripped.length === 0) return null;
  const points = [...stripped];
  return points.length <= VALUE_MAX_CHARS ? stripped : points.slice(0, VALUE_MAX_CHARS).join('');
}

/**
 * Re-read the predicate. Fails CLOSED: anything we cannot read comes back as
 * `UNREADABLE_VALUE`, which will not match what was stored, which re-opens
 * the decision without executing.
 *
 * TOTAL — it never throws. The caller is mid-approval with a durable row to
 * update either way.
 */
export async function checkFreshness(
  bus: HookBus,
  ctx: AgentContext,
  toolName: string,
  predicate: FreshnessPredicate,
): Promise<FreshnessCheckOutput> {
  const hook = freshnessCheckHook(toolName);
  const unreadable = (): FreshnessCheckOutput => ({
    value: UNREADABLE_VALUE,
    changed: UNREADABLE_SENTENCE,
  });

  if (!bus.hasService(hook)) {
    // The row says what it was checked against, and nobody here can re-read it.
    // We are holding a promise we cannot keep, so we keep the safe half of it.
    ctx.logger.error('decision_freshness_check_missing', {
      plugin: FRESHNESS_LOG_PLUGIN,
      tool: toolName,
      hook,
    });
    return unreadable();
  }

  const outcome = await withBudget(
    bus.call<FreshnessCheckInput, FreshnessCheckOutput>(hook, ctx, { predicate }),
    CHECK_BUDGET_MS,
  );

  if (outcome === TIMED_OUT) {
    // A world we ran out of time to read is a world we did not read.
    ctx.logger.error('decision_freshness_check_timeout', {
      plugin: FRESHNESS_LOG_PLUGIN,
      tool: toolName,
      budgetMs: CHECK_BUDGET_MS,
    });
    return unreadable();
  }

  if (!outcome.ok) {
    ctx.logger.error('decision_freshness_check_failed', {
      plugin: FRESHNESS_LOG_PLUGIN,
      tool: toolName,
      err: outcome.err instanceof Error ? outcome.err : new Error(String(outcome.err)),
    });
    return unreadable();
  }

  const value = normalizeValue(outcome.value?.value);
  if (value === null) {
    ctx.logger.error('decision_freshness_check_unreadable', {
      plugin: FRESHNESS_LOG_PLUGIN,
      tool: toolName,
    });
    return unreadable();
  }
  const changed = fenceLine(outcome.value?.changed, CHANGED_MAX_CHARS);
  return changed === null ? { value } : { value, changed };
}
