/**
 * What was undone here, in the chat as it was read.
 *
 * A chat that is read again says by itself what became of a change. It isn't read again for an Undo, and a read that was
 * on its way then still says it wasn't undone. So what was undone here is laid over what was read: the change is undone,
 * and the memories it brought back are not closed any more under the replies that used them. A later reply can have taken
 * them out again, and then what was read holds.
 *
 * So is what a person did here to a memory that a change wrote: that change can't be undone any more. The server would
 * only answer that there was nothing to undo, as it does when it was undone before.
 */
import type { ReplyGroup, ThreadItem } from './reply-groups';
import type { MemoryFixes } from './use-conversation-memory';
import type { MemoryChanged, MemoryUsedStatement } from './workspace-types';

/** A change has no id of its own. Its memories have, and it is in one reply: the same memory can be forgotten again in a later one. */
export interface UndoneChange {
  /** Any turn of that reply. */
  turnId: string;
  change: MemoryChanged;
}

/** The same for a change that was read again. */
export const changeKey = (c: MemoryChanged): string => JSON.stringify([c.kind, c.before.map((row) => row.id).sort(), c.after?.id]);

const idsOf = (rows: readonly (MemoryUsedStatement | undefined)[]): string[] => rows.flatMap((row) => (row === undefined ? [] : [row.id]));

type Told = Pick<ReplyGroup, 'memoryUsed' | 'memoryChanged'>;

/** What an item of the chat says about memory, and the turns it is made of. */
function toldBy(item: ThreadItem): { turnIds: readonly string[]; told: Told } | undefined {
  if (item.kind === 'reply') return { turnIds: item.turnIds, told: item };
  const { message } = item;
  return message.kind === 'agent' || message.kind === 'steps' ? { turnIds: [message.id], told: message } : undefined;
}

function telling(item: ThreadItem, told: Told): ThreadItem {
  if (item.kind === 'reply') return { ...item, ...told };
  return { ...item, message: { ...item.message, ...told } as typeof item.message };
}

/** What was done here, as the ledger has it. */
type Done = Pick<MemoryFixes, 'undone' | 'forgotten'> & { fixes: ReadonlyMap<string, unknown> };

/** A change that wasn't undone here, now that later ones were and `back` is in effect again. */
function asItStands(c: MemoryChanged, back: ReadonlySet<string>, { fixes, forgotten }: Done): MemoryChanged {
  // Fixed since, or forgotten. For a saved memory, forgotten is what its Undo would do.
  if (c.after !== undefined && (fixes.has(c.after.id) || (c.kind === 'fixed' && forgotten?.has(c.after.id) === true))) return { ...c, final: true };
  // What it wrote had been taken out again.
  if (c.after !== undefined && back.has(c.after.id)) return { kind: c.kind, before: c.before, after: c.after };
  if (c.kind === 'forgot' && c.before.every((row) => back.has(row.id))) return { ...c, undone: true };
  return c;
}

export function withUndone(items: ThreadItem[], done: Done): ThreadItem[] {
  const { undone, forgotten, fixes } = done;
  if (undone.length + (forgotten?.size ?? 0) + fixes.size === 0) return items;
  /** In effect again by an Undo here. */
  const back = new Set<string>();
  /** Taken out again after that, by a person or by a later reply. */
  const out = new Set(forgotten);
  const now = [...items];
  // From the last change to the first: what came later decides.
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const at = toldBy(items[i]!);
    if (at?.told.memoryChanged === undefined) continue;
    const here = new Set(undone.filter((u) => at.turnIds.includes(u.turnId)).map((u) => changeKey(u.change)));
    const memoryChanged = [...at.told.memoryChanged]
      .reverse()
      .map((c) => {
        if (here.has(changeKey(c))) {
          for (const id of idsOf(c.before)) if (!out.has(id)) back.add(id);
          return { ...c, undone: true as const };
        }
        const stands = asItStands(c, back, done);
        if (stands.undone !== true) for (const id of idsOf([...c.before, c.after])) out.add(id);
        return stands;
      })
      .reverse();
    now[i] = telling(items[i]!, { memoryChanged });
  }
  return now.map((item) => {
    const used = toldBy(item)?.told.memoryUsed;
    if (used?.statements.some((row) => back.has(row.id)) !== true) return item;
    const statements = used.statements.map((row) => {
      if (!back.has(row.id)) return row;
      const { closedSince: _closed, ...open } = row;
      return open;
    });
    return telling(item, { memoryUsed: { ...used, statements } });
  });
}
