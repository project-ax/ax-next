import type { HookBus } from '@ax/core';

const writeQueues = new WeakMap<HookBus, Map<string, Promise<unknown>>>();

/**
 * Run `action` after every earlier write of `key` on this bus, so two
 * read-modify-writes never read the same old value. One queue per bus, so two
 * hosts in one process never wait on each other.
 */
export async function inWriteOrder<T>(
  bus: HookBus,
  key: string,
  action: () => Promise<T>,
): Promise<T> {
  let tails = writeQueues.get(bus);
  if (tails === undefined) {
    tails = new Map();
    writeQueues.set(bus, tails);
  }
  const previous = tails.get(key) ?? Promise.resolve();
  const work = previous.catch(() => {}).then(action);
  tails.set(key, work);
  try { return await work; } finally {
    if (tails.get(key) === work) tails.delete(key);
  }
}

/**
 * Run a correction after every earlier one of this agent's memory, made on the
 * page or by the agent, so a second one of the same memory sees that the first
 * has closed it.
 */
export function inCorrectionOrder<T>(bus: HookBus, agentId: string, action: () => Promise<T>): Promise<T> {
  return inWriteOrder(bus, `memory:correct:${agentId}`, action);
}
