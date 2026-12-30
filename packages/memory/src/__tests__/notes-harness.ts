import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { AgentContext, HookBus } from '@ax/core';

import { hideFor, keepNote } from '../forgotten-notes.js';
import { scanFacts } from '../facts-scan.js';

/**
 * What keeping notes needs from the host, in memory: the five `storage:*`
 * hooks and the two envelope hooks. The cipher is real, so a test can tell
 * what a stored value holds.
 */
export interface NoteStore {
  values: Map<string, Uint8Array>;
  /** Make the key impossible to open, or every listing fail. */
  broken: { decrypt: boolean; list: boolean };
}

export function registerNoteStorage(
  bus: HookBus,
  /** Match a prefix without regard to case, as a store may. */
  opts: { ignoresCase?: boolean } = {},
): NoteStore {
  const under = (key: string, prefix: string): boolean =>
    opts.ignoresCase ? key.toLowerCase().startsWith(prefix.toLowerCase()) : key.startsWith(prefix);
  const values = new Map<string, Uint8Array>();
  const broken = { decrypt: false, list: false };
  const master = randomBytes(32);
  const on = <I, O>(hook: string, run: (input: I) => O): void => {
    bus.registerService<I, O>(hook, 'test-note-store', async (_ctx, input) => run(input));
  };
  on('storage:get', ({ key }: { key: string }) => ({ value: values.get(key) }));
  on('storage:set', ({ key, value }: { key: string; value: Uint8Array }) => {
    values.set(key, value);
  });
  on('storage:list-prefix', ({ prefix }: { prefix: string }) => {
    if (broken.list) throw new Error('storage unavailable');
    return { entries: [...values].filter(([key]) => under(key, prefix)).map(([key, value]) => ({ key, value })) };
  });
  on('storage:delete', ({ key }: { key: string }) => ({ deleted: values.delete(key) ? 1 : 0 }));
  on('storage:delete-prefix', ({ prefix }: { prefix: string }) => {
    let deleted = 0;
    for (const key of [...values.keys()]) if (under(key, prefix) && values.delete(key)) deleted += 1;
    return { deleted };
  });
  on('credentials:envelope-encrypt', ({ plaintext }: { plaintext: string }) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', master, iv, { authTagLength: 16 });
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return { ciphertext: new Uint8Array(Buffer.concat([iv, cipher.getAuthTag(), body])) };
  });
  on('credentials:envelope-decrypt', ({ ciphertext }: { ciphertext: Uint8Array }) => {
    if (broken.decrypt) throw new Error('decrypt failed');
    const sealed = Buffer.from(ciphertext);
    const decipher = createDecipheriv('aes-256-gcm', master, sealed.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(sealed.subarray(12, 28));
    return { plaintext: Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8') };
  });
  return { values, broken };
}

/** What the sweep does to forgotten rows: a note for each, then the row goes. */
export async function eraseForGood(bus: HookBus, ctx: AgentContext, ids: readonly string[]): Promise<void> {
  const rows = (await scanFacts(bus, ctx, {})).filter((row) => ids.includes(row.id));
  if (rows.length !== ids.length) throw new Error('not every row to erase is there');
  const hide = (await hideFor(bus, ctx, { create: true }))!;
  for (const row of rows) await keepNote(bus, ctx, row, hide);
  const { erased } = await bus.call<{ ids: readonly string[] }, { erased: string[] }>('memory:facts:erase', ctx, {
    ids,
  });
  if (erased.length !== ids.length) throw new Error('not every row was erased');
}

/** Every forgotten and never-right row, open to erasing. */
export async function takenBack(bus: HookBus, ctx: AgentContext): Promise<string[]> {
  return (await scanFacts(bus, ctx, {}))
    .filter((row) => row.until !== undefined && row.closedBy === undefined)
    .map((row) => row.id);
}
