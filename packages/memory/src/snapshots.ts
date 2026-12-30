import { PluginError, type AgentContext, type HookBus } from '@ax/core';

import { STORAGE_GET_HOOK, STORAGE_SET_HOOK } from './incremental.js';
import { PLUGIN_NAME } from './plugin-name.js';
import { inWriteOrder } from './write-order.js';

/**
 * Reaching into the snapshots of memories kept per conversation ("memories
 * used", and what a reply changed) once their rows are erased, or their agent
 * is gone.
 */

export const STORAGE_LIST_PREFIX_HOOK = 'storage:list-prefix';
export const STORAGE_DELETE_HOOK = 'storage:delete';

interface Entry {
  key: string;
  value: Uint8Array;
}

/** What one sweep shares: each kind is listed once, and what can't be read is counted once. */
export interface SnapshotSweep {
  listed: Map<string, Entry[]>;
  unreadable: Set<string>;
}

export function newSnapshotSweep(): SnapshotSweep {
  return { listed: new Map(), unreadable: new Set() };
}

export interface Snapshot {
  agentId: string;
  [field: string]: unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A stored snapshot with the versions and the list this kind has, or `undefined`. */
function parse(bytes: Uint8Array, versions: readonly number[], list: string): Snapshot | undefined {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
  if (!isRecord(value) || !versions.includes(value.v as number)) return undefined;
  if (typeof value.agentId !== 'string' || !Array.isArray(value[list])) return undefined;
  return value as Snapshot;
}

async function listed(bus: HookBus, ctx: AgentContext, prefix: string, sweep: SnapshotSweep): Promise<Entry[]> {
  let entries = sweep.listed.get(prefix);
  if (entries === undefined) {
    const out = await bus.call<{ prefix: string }, { entries?: unknown } | null>(STORAGE_LIST_PREFIX_HOOK, ctx, {
      prefix,
    });
    if (!Array.isArray(out?.entries)) {
      throw new PluginError({
        code: 'invalid-return',
        plugin: PLUGIN_NAME,
        message: 'the snapshots of memories could not be listed',
      });
    }
    // A store may match a prefix without regard to case.
    entries = (out.entries as Entry[]).filter(({ key }) => key.startsWith(prefix));
    sweep.listed.set(prefix, entries);
  }
  return entries;
}

/**
 * Change each of one agent's snapshots of a kind. `edit` answers what to store
 * instead, `null` to delete it, or `undefined` to leave it. A snapshot that
 * can't be read is left alone and noted in `sweep`: nothing says whose it is.
 */
export async function eachSnapshot(
  bus: HookBus,
  ctx: AgentContext,
  kind: { prefix: string; versions: readonly number[]; list: string; agentId: string },
  edit: (snapshot: Snapshot) => Snapshot | null | undefined,
  sweep: SnapshotSweep,
): Promise<void> {
  const read = (key: string, value: Uint8Array): Snapshot | undefined => {
    const snapshot = parse(value, kind.versions, kind.list);
    if (snapshot === undefined) sweep.unreadable.add(key);
    return snapshot?.agentId === kind.agentId ? snapshot : undefined;
  };
  for (const { key, value } of await listed(bus, ctx, kind.prefix, sweep)) {
    const first = read(key, value);
    if (first === undefined || edit(first) === undefined) continue;
    // Read again in the writers' own queue: they may have written since.
    await inWriteOrder(bus, key, async () => {
      const now = await bus.call<{ key: string }, { value?: Uint8Array } | null>(STORAGE_GET_HOOK, ctx, { key });
      if (now?.value === undefined || now.value === null) return;
      const snapshot = read(key, now.value);
      const next = snapshot === undefined ? undefined : edit(snapshot);
      if (next === undefined) return;
      if (next === null) {
        await bus.call<{ key: string }, unknown>(STORAGE_DELETE_HOOK, ctx, { key });
        return;
      }
      await bus.call<{ key: string; value: Uint8Array }, unknown>(STORAGE_SET_HOOK, ctx, {
        key,
        value: new TextEncoder().encode(JSON.stringify(next)),
      });
    });
  }
}
