/**
 * A dialog open on something in a chat, such as Edit on a card, holds words that live nowhere else, and it goes when
 * the chat goes. The page can be about to show another chat by itself. While such a dialog is open, that waits.
 */
import { useLayoutEffect } from 'react';

const open = new Set<object>();
let waiting: Array<() => void> = [];

/** For a dialog drawn by something in the chat: the chat stays for as long as it is open. */
export function useKeepsChat(isOpen: boolean): void {
  useLayoutEffect(() => {
    if (!isOpen) return;
    const me = {};
    open.add(me);
    return () => {
      open.delete(me);
      if (open.size > 0) return;
      const ready = waiting;
      waiting = [];
      for (const go of ready) go();
    };
  }, [isOpen]);
}

export const isChatKept = (): boolean => open.size > 0;

/** Resolves once nothing keeps the chat any more. */
export async function untilChatMayGo(): Promise<void> {
  while (isChatKept()) await new Promise<void>((resolve) => waiting.push(resolve));
}
