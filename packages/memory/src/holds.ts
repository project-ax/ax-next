import { randomUUID } from 'node:crypto';

import { audienceOf, faultLogFields, isAttendedTurn, type AgentContext, type HookBus } from '@ax/core';

import type { MemoryAccess } from './access.js';
import {
  canKeepNotes,
  heldPrefix,
  hideFor,
  keyForNotes,
  noKey,
  storedUnder,
  strings,
  UNREADABLE_NOTE_EVENT,
} from './forgotten-notes.js';
import { hideNames, MOST_WORDS, piecesOf, saysAName, type HeldName, type HiddenNames } from './held-names.js';
import { STORAGE_SET_HOOK } from './incremental.js';
import { memberKeyId } from './member-names.js';
import { STORAGE_DELETE_HOOK, STORAGE_LIST_PREFIX_HOOK } from './snapshots.js';
import type { TwinCandidate } from './twins.js';

/**
 * What "Forget all of" leaves, so that nothing new that names the thing is noted until the person asks for it.
 *
 * One document per press: the ids it forgot, and keyed hashes of the thing's names and of the people it is. Never a name
 * or an account's id itself, because this stays when the memories are erased. An Undo takes it back, and so does a yes to the agent's question.
 *
 * Nothing here logs a name, a hash or a memory's text.
 */

export const LIFT_FAILED_EVENT = 'memory_held_lift_failed';

const STORED_VERSION = 1;

interface StoredHold extends HiddenNames {
  ids: string[];
  /** Whose own memories are held: what stands in `about` there, hidden. */
  people: string[];
}

function toHold(bytes: Uint8Array): StoredHold | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
  const kept = (raw ?? {}) as Record<string, unknown>;
  const [ids, capital, any, people] = [kept.ids, kept.capital, kept.any, kept.people].map(strings);
  const most = Number.isSafeInteger(kept.most) ? (kept.most as number) : 0;
  if (kept.v !== STORED_VERSION || !ids || !capital || !any || !people) return undefined;
  if (most < 1 || most > MOST_WORDS) return undefined;
  return { ids, capital, any, people, most };
}

/** What is kept for this agent, by key. One that can't be read is left out, so that it doesn't take the others along. */
async function storedHolds(bus: HookBus, ctx: AgentContext): Promise<Map<string, StoredHold>> {
  const holds = new Map<string, StoredHold>();
  // Not `canKeepNotes`: without the hooks for the key, a name that is held still is.
  if (!bus.hasService(STORAGE_LIST_PREFIX_HOOK)) return holds;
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
 * From now on nothing new that says one of these names is noted, nor what is filed under the keys in `people`. Call it
 * before the memories `ids` are forgotten: when it throws, nothing may be forgotten either. Answers how to take it back, which never rejects, or `undefined` when
 * nothing is held.
 */
export async function hold(
  bus: HookBus,
  ctx: AgentContext,
  ids: readonly string[],
  names: readonly HeldName[],
  people: readonly string[],
): Promise<(() => Promise<void>) | undefined> {
  if (names.length + people.length === 0 || !canKeepNotes(bus)) return undefined;
  const key = `${heldPrefix(ctx.agentId)}${randomUUID()}`;
  const hide = await keyForNotes(bus, ctx);
  const kept = { v: STORED_VERSION, ids, ...hideNames(names, hide), people: people.map((about) => hide('person', about)) };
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

/**
 * `undefined` when nothing is held. Throws when nobody can tell. People count only while the agent is shared: where one
 * person uses it alone, it would learn nothing that they say of themselves.
 */
export async function readHolds(
  bus: HookBus,
  ctx: AgentContext,
  { visibility }: Pick<MemoryAccess, 'visibility'>,
): Promise<Holds | undefined> {
  const holds = await storedHolds(bus, ctx);
  if (holds.size === 0) return undefined;
  const hide = await hideFor(bus, ctx, { create: false });
  if (hide === undefined) throw noKey();
  const most = Math.max(...[...holds.values()].map((names) => names.most));
  return {
    over: (memory) => {
      const pieces = piecesOf(memory, most, hide);
      const isTheirs = visibility === 'team' && memberKeyId(memory.about) !== undefined;
      const person = isTheirs ? hide('person', memory.about) : undefined;
      const isOver = (one: StoredHold): boolean => saysAName(pieces, one) || (person !== undefined && one.people.includes(person));
      return [...holds].filter(([, one]) => isOver(one)).map(([key]) => key);
    },
  };
}

/**
 * Whether the answer may reach somebody who shouldn't hear that a thing was forgotten: in a channel, from an outsider's
 * turn, or from a scheduled task, whose text can end up anywhere. Then no question is asked about it and no yes counts:
 * an owner says so in a chat of their own, or on the Memory page.
 */
export function othersMayHear(ctx: Pick<AgentContext, 'audience' | 'source'>): boolean {
  return !isAttendedTurn(ctx) || audienceOf(ctx) !== 'private';
}

/**
 * They were asked about `question`, and wrote back. All that it names isn't held any more. What the agent writes now
 * doesn't count: with another capital it can name one thing more ("in full Bloom"). Nor does what `old` names, the
 * memory that it corrects: that needed no yes, and they may have said no.
 */
export async function liftAsked(
  bus: HookBus,
  ctx: AgentContext,
  access: Pick<MemoryAccess, 'visibility'>,
  question: TwinCandidate,
  old?: TwinCandidate,
): Promise<void> {
  await liftIfPossible(bus, ctx, async () => {
    const held = await readHolds(bus, ctx, access);
    const free = new Set(old === undefined ? [] : held?.over(old));
    return (held?.over(question) ?? []).filter((key) => !free.has(key));
  });
}
