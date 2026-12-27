/**
 * The skills your agents have offered you and that wait for an answer: one list, which the chat, Today and an offer's
 * own page all read. So an answer in one place settles it in the others.
 *
 * The server's list (`GET /api/skill-offers`) is the only source. What a stream says is just a reason to read it again.
 */
import { useState } from 'react';
import type { Offer } from '@ax/skills';
import { readSkillOffers } from './skills-api';
import { createWaitingList, useWaitingListReads, type Waiting } from './waiting-list';

export type SkillOffers = Waiting<Offer>;

const list = createWaitingList<Offer>({
  name: 'skill-offers',
  load: readSkillOffers,
  idOf: (o) => o.offerId,
  compare: (a, b) => (a.createdAt < b.createdAt ? 1 : -1),
});

export const {
  refresh: refreshSkillOffers,
  settle: settleSkillOffer,
  hold: holdSkillOffer,
  letGo: letGoOfSkillOffer,
  reset: resetSkillOffers,
  use: useSkillOffers,
} = list;

/**
 * The newest offer that came into this chat since it was opened and still waits: news for someone who can't see its card
 * come in. Null for the ones that were there already, and for one that was news before: each is told once, while
 * `quiet`, which is when nothing else is being said.
 */
export function useNewSkillOffer(conversationId: string | null, quiet: boolean): Offer | null {
  const { waiting, read } = useSkillOffers();
  const [opened, setOpened] = useState<{ chat: string | null; had: ReadonlySet<string> } | null>(null);
  // A new chat gets its id with its first reply, and is still the same chat.
  const isSame = opened !== null && (opened.chat === conversationId || opened.chat === null);
  if (!isSame && read === 'ready') setOpened({ chat: conversationId, had: new Set(waiting.map((o) => o.offerId)) });
  else if (isSame && opened.chat !== conversationId) setOpened({ ...opened, chat: conversationId });
  const newest =
    !isSame || conversationId === null
      ? undefined
      : waiting.find((o) => o.conversationId === conversationId && !opened.had.has(o.offerId));
  const [{ now, told }, setTold] = useState<{ now: string | null; told: readonly string[] }>({ now: null, told: [] });
  const news = newest !== undefined && quiet && (newest.offerId === now || !told.includes(newest.offerId)) ? newest : null;
  const next = news?.offerId ?? null;
  if (next !== now) setTold({ now: next, told: next === null ? told : [...told, next] });
  return news;
}

/** A chat also asks when its stream says so and when a reply ends. */
export function useSkillOfferReads(when: { place: string; inChat: boolean; visible: boolean }): void {
  useWaitingListReads(list, when);
}
