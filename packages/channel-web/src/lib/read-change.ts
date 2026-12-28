/**
 * What became of a change once its Undo was pressed. The page doesn't work that out, and the answer to the press doesn't
 * say it either: somebody may have fixed or forgotten that memory since. Each read of a chat does, from the memories as
 * they are then (`MemoryChanged`). So the chat is read again. `AgentView` does it.
 */
import { createContext } from 'react';
import type { MemoryChanged, ThreadMessage } from './workspace-types';

/** `undefined`: the chat couldn't be read, or came without this change. `'left'`: it isn't on screen any more. */
export type ReadChange = (change: MemoryChanged) => Promise<MemoryChanged | 'left' | undefined>;

export const ReadChangeContext = createContext<ReadChange>(async () => undefined);

export function changeIn(thread: readonly ThreadMessage[], id: string): MemoryChanged | undefined {
  return changesIn(thread).find((c) => c.id === id);
}

/** What the replies of a chat changed in memory. */
export function changesIn(thread: readonly ThreadMessage[]): MemoryChanged[] {
  return thread.flatMap((m) => (m.kind === 'agent' || m.kind === 'steps' ? (m.memoryChanged ?? []) : []));
}
