import { PluginError, type AgentContext, type HookBus } from '@ax/core';

import type { MemoryAccess } from './access.js';
import { recordFacts } from './audience.js';
import { invalid, isUsableString, requireEngineResult, requireNonEmptyString } from './checks.js';
import { conversationField } from './conversation.js';
import { PLUGIN_NAME } from './plugin-name.js';
import { deriveSlot } from './slots.js';
import { rewriteSpeaker } from './subject.js';

export const FACTS_RECORD_HOOK = 'memory:facts:record';

interface EngineRecordOutput {
  records: Array<{ id: string }>;
}

/**
 * Statements saved on purpose, in one batch: all of them or none. The caller
 * has checked them and resolved access, and says whose write it is. Answers
 * their ids, in order.
 */
export async function recordAll(
  bus: HookBus,
  ctx: AgentContext,
  access: MemoryAccess,
  statements: ReadonlyArray<{ about: string; relation: string; value: string; when: string; slot?: string }>,
  hookName: string,
  provenance: 'agent' | 'human',
  speakerNames?: readonly string[],
): Promise<string[]> {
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
}

/**
 * One of them, shared by `memory:remember` and `memory_fix`. Validates its own
 * fields; the caller has already refused privilege fields.
 */
export async function recordOne(
  bus: HookBus,
  ctx: AgentContext,
  access: MemoryAccess,
  input: { about?: unknown; relation?: unknown; value?: unknown; when?: unknown },
  hookName: string,
  provenance: 'agent' | 'human',
  speakerNames?: readonly string[],
): Promise<string> {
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
  const [id] = await recordAll(bus, ctx, access, [statement], hookName, provenance, speakerNames);
  return id!;
}
