import { PluginError, type AgentContext, type HookBus } from '@ax/core';

import { assertMayChangeMemory, memoryReadScope, resolveMemoryAccess, type MemoryAccess } from './access.js';
import { isStorable, MEMORY_FIX_TOOL_HOOK, withoutLabel, type CorrectFn } from './change-tools.js';
import { invalid, notInUse, rejectPrivilegeFields, requireEngineResult, requireNonEmptyString } from './checks.js';
import type { ExportFact } from './export-render.js';
import { CHANGE_FAILED_EVENT } from './failure.js';
import { subjectTexts } from './member-names.js';
import type { PagesChanges } from './pages-hooks.js';
import { PLUGIN_NAME } from './plugin-name.js';
import { rementionedSlotRows } from './profile.js';
import { recordAll, recordOne } from './record.js';
import {
  MEMORIES_IN_A_SENTENCE_MAX,
  type MemoryCorrectInput,
  type MemoryCorrectOutput,
  type MemoryUncorrectInput,
  type MemoryUncorrectOutput,
} from './types.js';
import { inCorrectionOrder } from './write-order.js';

export const FACTS_SUPERSEDE_HOOK = 'memory:facts:supersede';
export const FACTS_REVERT_HOOK = 'memory:facts:revert';

/**
 * What a person says instead of one or more memories. See `MemoryCorrectInput`.
 * Provenance: human, by hook.
 */
export const MEMORY_CORRECT_HOOK = 'memory:correct';
/**
 * Undo for a correction: takes the new rows back and puts the ones they
 * replaced back exactly as they were. See `MemoryUncorrectInput`.
 */
export const MEMORY_UNCORRECT_HOOK = 'memory:uncorrect';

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
  if (!Array.isArray(value) || value.length < 1 || value.length > MEMORIES_IN_A_SENTENCE_MAX) {
    throw invalid(`${field} must be a list of 1 to ${MEMORIES_IN_A_SENTENCE_MAX}`, hookName);
  }
  // `Array.from` fills a hole, which a check of each would skip.
  return Array.from(value as unknown[]);
}

/** Each id once. */
function requireIds(value: unknown, field: string, hookName: string): string[] {
  const ids = requireSome(value, field, hookName);
  return [...new Set(ids.map((id, i) => requireNonEmptyString(id, `${field}[${i}]`, hookName)))];
}

/** The one dated last, and of two dated the same, the one saved last. */
function newestOf(rows: readonly ExportFact[]): ExportFact {
  const age = (a: ExportFact, b: ExportFact): number =>
    Date.parse(a.when) - Date.parse(b.when) || Date.parse(a.recordedAt) - Date.parse(b.recordedAt);
  return rows.reduce((newest, row) => (age(row, newest) > 0 ? row : newest));
}

/**
 * The agent's fix of one memory, with WHY it was wrong: what `memory_fix` is
 * handed. `trusted` is this plugin's own word and never comes from a payload.
 *
 * The caller runs it in the order of corrections (`inCorrectionOrder`).
 */
export function agentFix(
  bus: HookBus,
  onFactsChanged: (ctx: AgentContext) => void,
  pages: Pick<PagesChanges, 'fixed'>,
): CorrectFn {
  return async (ctx, access, input, trusted) => {
    // Everything is validated BEFORE the retract, so a refused call
    // has written nothing.
    const id = requireNonEmptyString(input?.id, 'id', MEMORY_FIX_TOOL_HOOK);
    requireNonEmptyString(input?.about, 'about', MEMORY_FIX_TOOL_HOOK);
    requireNonEmptyString(input?.relation, 'relation', MEMORY_FIX_TOOL_HOOK);
    requireNonEmptyString(input?.value, 'value', MEMORY_FIX_TOOL_HOOK);
    const reason: unknown = input?.reason;
    if (reason !== 'changed' && reason !== 'never-right') {
      throw invalid("reason must be 'changed' or 'never-right'", MEMORY_FIX_TOOL_HOOK);
    }

    let newId: string | undefined;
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
      newId = await recordOne(
        bus,
        ctx,
        access,
        {
          about: input.about,
          relation: input.relation,
          value: input.value,
          ...(trusted.when !== undefined ? { when: trusted.when } : {}),
        },
        MEMORY_FIX_TOOL_HOOK,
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
      // already, and neither the pages nor the files may keep it.
      if (newId !== undefined) await pages.fixed(ctx, access, id, newId);
      onFactsChanged(ctx);
    }
  };
}

/**
 * `memory:correct` and `memory:uncorrect`, a person's own. `allRows` reads
 * every row the caller may change, open and closed.
 */
export function registerMemoryCorrection(
  bus: HookBus,
  onFactsChanged: (ctx: AgentContext) => void,
  allRows: (ctx: AgentContext, access: MemoryAccess) => Promise<readonly ExportFact[]>,
  pages: Pick<PagesChanges, 'corrected' | 'takenBack'>,
): void {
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
    /** Each with what is open again instead. */
    const reverted = new Map<string, readonly string[]>();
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
        for (const one of result.reverted as string[]) reverted.set(one, result.restored as string[]);
      }
    } finally {
      // Even when a later one failed: neither the files nor the pages may keep the others.
      if (reverted.size > 0) {
        onFactsChanged(ctx);
        await pages.takenBack(ctx, access, reverted);
      }
    }
    return reverted.size > 0;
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
    const rows = await allRows(ctx, access);
    const open = rows.filter((row) => row.until === undefined);
    const hidden = rementionedSlotRows(open, rows);
    const olds = ids.flatMap((id) => open.find((row) => row.id === id && !hidden.has(row)) ?? []);
    if (olds.length < ids.length) {
      throw notInUse(MEMORY_CORRECT_HOOK);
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
    // The page shows one label for all of them, so it may be that of any.
    const said =
      olds
        .map((old) => withoutLabel(value, { ...old, aboutText: aboutText(old.about) }))
        .find((rest) => rest !== value) ?? value;
    const now = Date.now();
    const news = groups.map((group, i) => {
      // In the slot of the old one, or in none, whatever its relation would
      // give it. "No longer at Acme" has none, so that it can't end the
      // job someone has now, and a new wording must not either.
      const { about, relation, slot } = newestOf(group);
      const closes = i === 0 && inSlot.size > 0 ? [...group, ...loose] : group;
      // In a slot it is later than all that is open there, hidden or not named
      // too: one dated ahead would end the new one as it arrives. In no slot it is
      // from now. The old date is often of what the memory said ("due February 26").
      const there = open.filter((row) => slot !== undefined && row.about === about && row.slot === slot);
      const after = there.length === 0 ? now : Date.parse(newestOf(there).when) + 1;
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
      const newIds = await recordAll(bus, ctx, access, statements, MEMORY_CORRECT_HOOK, 'human');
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
      return inCorrectionOrder(bus, ctx.agentId, async () => {
        const out = await correctAll(ctx, access, ids, value);
        await pages.corrected(ctx, ids, out.saved.map(({ id }) => id), value);
        return out;
      });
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
}
