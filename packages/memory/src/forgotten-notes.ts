import { createHmac, randomBytes } from 'node:crypto';

import { PluginError, type AgentContext, type HookBus } from '@ax/core';

import type { ExportFact } from './export-render.js';
import { STORAGE_GET_HOOK, STORAGE_SET_HOOK } from './incremental.js';
import { PLUGIN_NAME } from './plugin-name.js';
import { inWriteOrder, isString } from './recall-receipts.js';
import { STORAGE_DELETE_HOOK, STORAGE_LIST_PREFIX_HOOK } from './snapshots.js';
import { noteOf, type Forgotten, type ForgottenNote, type Hide } from './twins.js';

/**
 * The notes that keep a forgotten memory forgotten once its row is erased.
 * A note holds keyed hashes and no words (`twins.ts`'s `noteOf`), one document
 * per erased row, under one key per agent. The key is stored sealed. The names
 * that "Forget all of" left are hidden with it too (`holds.ts`), and go along
 * when the agent is deleted.
 *
 * Nothing here logs a note, the key or a memory's text.
 */

const ENCRYPT_HOOK = 'credentials:envelope-encrypt';
const DECRYPT_HOOK = 'credentials:envelope-decrypt';

/** Without any one of these there are no notes, so nothing may be erased. Nor is a new name held. */
export const NOTE_HOOKS = [
  STORAGE_GET_HOOK,
  STORAGE_SET_HOOK,
  STORAGE_LIST_PREFIX_HOOK,
  STORAGE_DELETE_HOOK,
  ENCRYPT_HOOK,
  DECRYPT_HOOK,
] as const;

export const UNREADABLE_NOTE_EVENT = 'memory_forgotten_note_unreadable';

const KEY_BYTES = 32;
const HIDDEN_BYTES = 16;
const STORED_VERSION = 1;

/** Where the row counted, so the note counts in the same places. */
export interface StoredNote extends ForgottenNote {
  ownerUserId?: string;
  shared: boolean;
}

export function canKeepNotes(bus: HookBus): boolean {
  return NOTE_HOOKS.every((hook) => bus.hasService(hook));
}

function keyName(agentId: string): string {
  return `memory:forgotten-key:${encodeURIComponent(agentId)}`;
}

/** Ends in `:`, so one agent's prefix never opens another's. */
function notesPrefix(agentId: string): string {
  return `memory:forgotten:${encodeURIComponent(agentId)}:`;
}

/** What "Forget all of" leaves (`holds.ts`), under the same key. */
export function heldPrefix(agentId: string): string {
  return `memory:held:${encodeURIComponent(agentId)}:`;
}

/** Each has a code of its own, because that is all the log says of an error. */
const fault = (code: string, message: string, hookName?: string): PluginError =>
  new PluginError({ code, plugin: PLUGIN_NAME, message, ...(hookName === undefined ? {} : { hookName }) });

/** For when something is left that was made with a key, and the key is gone. */
export const noKey = (): PluginError =>
  fault('forgotten-key-missing', 'there are notes or names of what was forgotten and no key for them');

async function storedKey(bus: HookBus, ctx: AgentContext): Promise<Uint8Array | undefined> {
  const out = await bus.call<{ key: string }, { value?: Uint8Array } | null | undefined>(STORAGE_GET_HOOK, ctx, {
    key: keyName(ctx.agentId),
  });
  return out?.value ?? undefined;
}

async function openKey(bus: HookBus, ctx: AgentContext, sealed: Uint8Array): Promise<Buffer> {
  const out = await bus.call<{ ciphertext: Uint8Array }, { plaintext?: unknown } | null>(DECRYPT_HOOK, ctx, {
    ciphertext: sealed,
  });
  const key = isString(out?.plaintext) ? Buffer.from(out.plaintext, 'base64') : undefined;
  if (key?.length !== KEY_BYTES) throw fault('forgotten-key-unreadable', 'the stored key for forgotten memories is not a key', DECRYPT_HOOK);
  return key;
}

/**
 * Make this agent's key. What is used is what a read gives back afterwards.
 *
 * This is safe on one host only: two hosts could each make a key, and the notes
 * made with the one that was not kept would match nothing.
 */
async function makeKey(bus: HookBus, ctx: AgentContext): Promise<Uint8Array> {
  return inWriteOrder(bus, keyName(ctx.agentId), async () => {
    const there = await storedKey(bus, ctx);
    if (there !== undefined) return there;
    const out = await bus.call<{ plaintext: string }, { ciphertext?: unknown } | null>(ENCRYPT_HOOK, ctx, {
      plaintext: randomBytes(KEY_BYTES).toString('base64'),
    });
    if (!(out?.ciphertext instanceof Uint8Array)) {
      throw fault('forgotten-key-unsealed', 'the new key could not be sealed', ENCRYPT_HOOK);
    }
    await bus.call<{ key: string; value: Uint8Array }, unknown>(STORAGE_SET_HOOK, ctx, {
      key: keyName(ctx.agentId),
      value: out.ciphertext,
    });
    const stored = await storedKey(bus, ctx);
    if (stored === undefined) throw fault('forgotten-key-unstored', 'the new key was not stored', STORAGE_GET_HOOK);
    return stored;
  });
}

/**
 * This agent's hide, making its key the first time. Only {@link keyForNotes}
 * calls it with `create: true`. A key that can't be opened throws and is never
 * replaced: what was made with it would stop working.
 */
export async function hideFor(
  bus: HookBus,
  ctx: AgentContext,
  opts: { create: boolean },
): Promise<Hide | undefined> {
  const sealed = (await storedKey(bus, ctx)) ?? (opts.create ? await makeKey(bus, ctx) : undefined);
  if (sealed === undefined) return undefined;
  const key = await openKey(bus, ctx, sealed);
  return (kind, text) =>
    createHmac('sha256', key).update(`${kind}\0${text}`).digest().subarray(0, HIDDEN_BYTES).toString('base64url');
}

/** Write down what `row` leaves behind. Call it before the row is erased. */
export async function keepNote(bus: HookBus, ctx: AgentContext, row: ExportFact, hide: Hide): Promise<void> {
  const note: StoredNote = {
    ...noteOf(row, hide),
    ...(row.ownerUserId === undefined ? {} : { ownerUserId: row.ownerUserId }),
    shared: row.audience === 'shared',
  };
  await bus.call<{ key: string; value: Uint8Array }, unknown>(STORAGE_SET_HOOK, ctx, {
    key: `${notesPrefix(ctx.agentId)}${row.id}`,
    value: new TextEncoder().encode(JSON.stringify({ v: STORED_VERSION, ...note })),
  });
}

/** Take back a note whose row was not erased after all. */
export async function removeNote(bus: HookBus, ctx: AgentContext, rowId: string): Promise<void> {
  await bus.call<{ key: string }, unknown>(STORAGE_DELETE_HOOK, ctx, { key: `${notesPrefix(ctx.agentId)}${rowId}` });
}

export function strings(raw: unknown): string[] | undefined {
  return Array.isArray(raw) && raw.every(isString) ? [...(raw as string[])] : undefined;
}

function frontsOf(raw: unknown): ForgottenNote['fronts'] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const fronts: ForgottenNote['fronts'] = [];
  for (const one of raw as unknown[]) {
    const { value, comma } = (one ?? {}) as Record<string, unknown>;
    if (!isString(value) || typeof comma !== 'boolean') return undefined;
    fronts.push({ value, comma });
  }
  return fronts;
}

/** A stored note, field by field, or `undefined` when it can't be used. */
function toNote(bytes: Uint8Array): StoredNote | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
  if (raw === null || typeof raw !== 'object') return undefined;
  const n = raw as Record<string, unknown>;
  const claim = (n.claim ?? {}) as Record<string, unknown>;
  const fronts = frontsOf(n.fronts);
  const words = strings(n.words);
  const label = strings(n.label);
  const claimWords = strings(claim.words);
  const claimAbout = strings(claim.about);
  const valueWords = strings(n.valueWords);
  if (n.v !== STORED_VERSION || typeof n.shared !== 'boolean') return undefined;
  // A part that is there and can't be read makes the whole note unreadable,
  // also an optional one. Left out quietly, a claim would match anybody.
  const isWrong = (value: unknown, read: unknown): boolean => value !== undefined && read === undefined;
  if (isWrong(claim.about, claimAbout) || isWrong(n.valueWords, valueWords)) return undefined;
  if ([n.slot, n.overSlot, n.ownerUserId].some((one) => one !== undefined && !isString(one))) return undefined;
  if (n.neverRight !== undefined && n.neverRight !== true) return undefined;
  if (!isString(n.about) || !isString(n.relation) || !isString(n.value)) return undefined;
  if (fronts === undefined || words === undefined || label === undefined || claimWords === undefined) return undefined;
  return {
    about: n.about,
    relation: n.relation,
    ...(isString(n.slot) ? { slot: n.slot } : {}),
    ...(isString(n.overSlot) ? { overSlot: n.overSlot } : {}),
    value: n.value,
    fronts,
    words,
    label,
    claim: { words: claimWords, ...(claimAbout === undefined ? {} : { about: claimAbout }) },
    ...(n.neverRight === true ? { neverRight: true as const } : {}),
    ...(valueWords === undefined ? {} : { valueWords }),
    ...(isString(n.ownerUserId) ? { ownerUserId: n.ownerUserId } : {}),
    shared: n.shared,
  };
}

/** What is stored under a prefix, readable or not. */
export async function storedUnder(
  bus: HookBus,
  ctx: AgentContext,
  prefix: string,
): Promise<Array<{ key: string; value: Uint8Array }>> {
  const out = await bus.call<{ prefix: string }, { entries?: unknown } | null>(STORAGE_LIST_PREFIX_HOOK, ctx, {
    prefix,
  });
  if (!Array.isArray(out?.entries)) {
    throw fault('forgotten-unlisted', 'what is kept of forgotten memories could not be listed', STORAGE_LIST_PREFIX_HOOK);
  }
  // A store may match a prefix without regard to case.
  return (out.entries as Array<{ key: string; value: Uint8Array }>).filter(({ key }) => key.startsWith(prefix));
}

/** The ids of the rows this agent keeps notes of. */
export async function notedRows(bus: HookBus, ctx: AgentContext): Promise<string[]> {
  const prefix = notesPrefix(ctx.agentId);
  return (await storedUnder(bus, ctx, prefix)).map(({ key }) => key.slice(prefix.length));
}

/** The agent's key for something new. A new one only where nothing is left that was made with one that is gone. */
export async function keyForNotes(bus: HookBus, ctx: AgentContext): Promise<Hide> {
  const there = await hideFor(bus, ctx, { create: false });
  if (there !== undefined) return there;
  let isLeft = false;
  for (const prefix of [notesPrefix(ctx.agentId), heldPrefix(ctx.agentId)]) {
    isLeft ||= (await storedUnder(bus, ctx, prefix)).length > 0;
  }
  // Where something is left, this looks once more: whoever left it may have made the key since.
  const hide = await hideFor(bus, ctx, { create: !isLeft });
  if (hide === undefined) throw noKey();
  return hide;
}

/**
 * The notes that count in this turn: those of rows it would have read.
 * `undefined` when there are none. Throws when they can't be read. One note
 * that can't be parsed is left out, so that it doesn't take the others along.
 */
export async function readNotes(
  bus: HookBus,
  ctx: AgentContext,
  scope: { ownerUserId?: string; sharedOnly: boolean },
): Promise<Forgotten | undefined> {
  if (!canKeepNotes(bus)) return undefined;
  const notes: StoredNote[] = [];
  let unreadable = 0;
  for (const { value } of await storedUnder(bus, ctx, notesPrefix(ctx.agentId))) {
    const note = toNote(value);
    if (note === undefined) unreadable += 1;
    else if (
      (!scope.sharedOnly || note.shared) &&
      (scope.ownerUserId === undefined || note.ownerUserId === scope.ownerUserId)
    ) {
      notes.push(note);
    }
  }
  if (unreadable > 0) ctx.logger.warn(UNREADABLE_NOTE_EVENT, { agentId: ctx.agentId, unreadable });
  if (notes.length === 0) return undefined;
  const hide = await hideFor(bus, ctx, { create: false });
  if (hide === undefined) throw noKey();
  return { hide, notes };
}

/**
 * Everything kept for an agent that is gone: its notes, what "Forget all of"
 * left, and their key. Each by its exact key: a store that ignores case would
 * take another agent's along with a delete by prefix, and they can't be made
 * again.
 */
export async function deleteNotes(bus: HookBus, ctx: AgentContext, agentId: string): Promise<void> {
  for (const prefix of [notesPrefix(agentId), heldPrefix(agentId)]) {
    for (const { key } of await storedUnder(bus, ctx, prefix)) {
      await bus.call<{ key: string }, unknown>(STORAGE_DELETE_HOOK, ctx, { key });
    }
  }
  await bus.call<{ key: string }, unknown>(STORAGE_DELETE_HOOK, ctx, { key: keyName(agentId) });
}
