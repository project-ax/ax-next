/**
 * What a card that waits for an answer does, whatever it asks: the list keeps it while it is busy, the keyboard goes to
 * what the answer says, and stays where the card was when the card goes.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { returnFocusToConsentRegion, useResolutionFocus } from './consent-focus';
import type { WaitingList } from './waiting-list';

interface Options<T> {
  item: T;
  id: string;
  list: Pick<WaitingList<T>, 'hold' | 'letGo'>;
  /** It is being answered, or it says how that went. */
  busy: boolean;
  /** What it says back right now, or null. */
  answer: string | null;
}

export function useAskingCard<T>({ item, id, list: { hold, letGo }, busy, answer }: Options<T>) {
  const { answerRef, armForResolution } = useResolutionFocus(answer);
  const row = useRef<HTMLElement | null>(null);
  const landing = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!busy) return;
    hold(item);
    return () => letGo(id);
  }, [busy, item, id, hold, letGo]);

  // Whatever takes the card away, the keyboard stays where the card was. React runs this while it is still there.
  useLayoutEffect(
    () => () => {
      if (row.current?.closest('li')?.contains(document.activeElement)) returnFocusToConsentRegion(row.current);
    },
    [],
  );

  return {
    /** The row's title. */
    row,
    /** What was last put in {@link land}. */
    landing,
    /** A ref for what the card says back. */
    land: (node: HTMLElement | null) => {
      landing.current = node;
      answerRef(node);
    },
    /** The next thing the card says back is because of what they pressed. */
    armForResolution,
  };
}
