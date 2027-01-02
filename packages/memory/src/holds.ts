import { randomUUID } from 'node:crypto';

import { faultLogFields, type AgentContext, type HookBus } from '@ax/core';

import {
  canKeepNotes,
  heldPrefix,
  hideFor,
  keyForNotes,
  NO_KEY_MESSAGE,
  storedUnder,
  strings,
  unreadableKey,
  UNREADABLE_NOTE_EVENT,
} from './forgotten-notes.js';
import { hideNames, saysOneOf, type HeldName, type HiddenNames } from './held-names.js';
import { STORAGE_SET_HOOK } from './incremental.js';
import { STORAGE_DELETE_HOOK } from './snapshots.js';
import type { Hide, TwinCandidate } from './twins.js';

/**
 * What "Forget all of" leaves, so that nothing new that names the thing is noted until the person asks for it.
 *
 * One document per press: the ids it forgot, and the thing's names as keyed hashes. Never a name itself, because this
 * stays when the memories are erased. An Undo takes it back, and so does a yes to the agent's question.
 *
 * Nothing here logs a name, a hash or a memory's text.
 */

export const LIFT_FAILED_EVENT = 'memory_held_lift_failed';

const STORED_VERSION = 1;

interface StoredHold extends HiddenNames {
  ids: string[];
}

function toHold(bytes: Uint8Array): StoredHold | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
  const kept = (raw ?? {}) as Record<string, unknown>;
  const [ids, capital, any] = [strings(kept.ids), strings(kept.capital), strings(kept.any)];
  const most = Number.isSafeInteger(kept.most) ? (kept.most as number) : 0;
  if (kept.v !== STORED_VERSION || ids === undefined || capital === undefined || any === undefined || most < 1) return undefined;
  return { ids, capital, any, most };
}

/** What is kept for this agent, by key. One that can't be read is left out, so that it doesn't take the others along. */
async function storedHolds(bus: HookBus, ctx: AgentContext): Promise<Map<string, StoredHold>> {
  const holds = new Map<string, StoredHold>();
  if (!canKeepNotes(bus)) return holds;
  const stored = await storedUnder(bus, ctx, heldPrefix(ctx.agentId));
  for (const { key, value } of stored) {
    const one = toHold(value);
    if (one !== undefined) holds.set(key, one);
  }
  const unreadable = stored.length - holds.size;
  if (unreadable > 0) ctx.logger.warn(UNREADABLE_NOTE_EVENT, { agentId: ctx.agentId, unreadable });
  return holds;
}

async function remove(bus: HookBus, ctx: AgentContext, keys: readonly string[]): Promise<void> {
  for (const key of keys) await bus.call(STORAGE_DELETE_HOOK, ctx, { key });
}

/** For when the rest is decided already. It never rejects: the name stays held, and the log says so. */
async function liftIfPossible(bus: HookBus, ctx: AgentContext, find: () => Promise<readonly string[]>): Promise<void> {
  try {
    await remove(bus, ctx, await find());
  } catch (error) {
    ctx.logger.warn(LIFT_FAILED_EVENT, { agentId: ctx.agentId, ...faultLogFields(error) });
  }
}

/**
 * From now on nothing new that says one of these names is noted. Call it before the memories `ids` are forgotten: when
 * it throws, nothing may be forgotten either. Answers how to take it back, which never rejects.
 */
export async function hold(
  bus: HookBus,
  ctx: AgentContext,
  ids: readonly string[],
  names: readonly HeldName[],
): Promise<() => Promise<void>> {
  if (names.length === 0 || !canKeepNotes(bus)) return async () => {};
  const key = `${heldPrefix(ctx.agentId)}${randomUUID()}`;
  const kept = { v: STORED_VERSION, ids, ...hideNames(names, await keyForNotes(bus, ctx)) };
  const takeBack = (): Promise<void> => liftIfPossible(bus, ctx, async () => [key]);
  try {
    await bus.call(STORAGE_SET_HOOK, ctx, { key, value: new TextEncoder().encode(JSON.stringify(kept)) });
  } catch (error) {
    // A write that failed can be there all the same, and nobody would know of it.
    await takeBack();
    throw error;
  }
  return takeBack;
}

/** One of these memories comes back on purpose, and so does what it was forgotten with. Needs no key. */
export async function liftForRows(bus: HookBus, ctx: AgentContext, ids: ReadonlySet<string>): Promise<void> {
  const holds = await storedHolds(bus, ctx);
  await remove(bus, ctx, [...holds].filter(([, one]) => one.ids.some((id) => ids.has(id))).map(([key]) => key));
}

export interface Holds {
  /** What is held and named in this memory. Empty: it may be noted. */
  over(memory: TwinCandidate): string[];
}

/** `undefined` when nothing is held. Throws when nobody can tell. */
export async function readHolds(bus: HookBus, ctx: AgentContext): Promise<Holds | undefined> {
  const holds = await storedHolds(bus, ctx);
  if (holds.size === 0) return undefined;
  const hide = await hideFor(bus, ctx, { create: false });
  if (hide === undefined) throw unreadableKey(NO_KEY_MESSAGE);
  return {
    over: (memory) => {
      // Each piece of the text is hidden once, however many names are held.
      const hidden = new Map<string, string>();
      const once: Hide = (kind, text) => {
        const piece = `${kind}\0${text}`;
        const known = hidden.get(piece) ?? hide(kind, text);
        hidden.set(piece, known);
        return known;
      };
      return [...holds].filter(([, names]) => saysOneOf(memory, names, once)).map(([key]) => key);
    },
  };
}

/**
 * They were asked about the memories in `answered`, and wrote back. What `memory` and one of those both name isn't held
 * any more, all of it. What only `memory` names stays.
 */
export async function liftAsked(
  bus: HookBus,
  ctx: AgentContext,
  memory: TwinCandidate,
  answered: readonly TwinCandidate[],
): Promise<void> {
  if (answered.length === 0) return;
  await liftIfPossible(bus, ctx, async () => {
    const held = await readHolds(bus, ctx);
    const asked = new Set(answered.flatMap((one) => held?.over(one) ?? []));
    return (held?.over(memory) ?? []).filter((key) => asked.has(key));
  });
}
