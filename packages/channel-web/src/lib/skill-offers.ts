/**
 * The skills your agents have offered you and that wait for an answer: one list, which the chat, Today and an offer's
 * own page all read. So an answer in one place settles it in the others.
 *
 * The server's list (`GET /api/skill-offers`) is the only source. What a stream says is just a reason to read it again.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { Offer } from '@ax/skills';
import { logRequestFailure } from './http';
import { toReadOutcome } from './read-register';
import { readSkillOffers } from './skills-api';

export interface SkillOffers {
  /** The ones that wait, the newest first. What to count. */
  waiting: readonly Offer[];
  /** Those, and the ones a card holds on to ({@link holdSkillOffer}). What to draw. */
  shown: readonly Offer[];
  /** How the last read went. After one that didn't, the list is what we knew before. */
  read: 'loading' | 'ready' | 'expired' | 'failed';
}

const NONE: SkillOffers = { waiting: [], shown: [], read: 'loading' };
/** While a chat is on screen, as often as its approvals are read. */
const IN_CHAT_MS = 10_000;

let state = NONE;
let held: ReadonlyMap<string, Offer> = new Map();
/** Answered here. An offer never waits again, but a read that left before the answer still has it. */
const settled = new Set<string>();
let newestRead = 0;
const listeners = new Set<() => void>();

function update(waiting: readonly Offer[], read: SkillOffers['read']): void {
  const still = waiting.filter((o) => !settled.has(o.offerId));
  const only = [...held.values()].filter((o) => !still.some((w) => w.offerId === o.offerId));
  const shown = only.length === 0 ? still : [...still, ...only].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  state = { waiting: still, shown, read };
  for (const listener of listeners) listener();
}

/** Read the list again. The newest read wins, whichever answers last. */
export async function refreshSkillOffers(): Promise<void> {
  const mine = ++newestRead;
  let read: SkillOffers['read'] = 'ready';
  let offers: readonly Offer[] | null = null;
  try {
    offers = await readSkillOffers();
  } catch (e) {
    logRequestFailure(e, 'skill-offers');
    read = toReadOutcome(e) === 'expired' ? 'expired' : 'failed';
  }
  if (mine === newestRead) update(offers ?? state.waiting, read);
}

/** It has its answer, or it is gone. */
export function settleSkillOffer(offerId: string): void {
  settled.add(offerId);
  update(state.waiting, state.read);
}

/**
 * Keep drawing this one, whatever the list says: its card is being answered or edited, or says how that went. Until
 * {@link letGoOfSkillOffer}, which the card calls when it closes.
 */
export function holdSkillOffer(offer: Offer): void {
  held = new Map(held).set(offer.offerId, offer);
  update(state.waiting, state.read);
}

export function letGoOfSkillOffer(offerId: string): void {
  if (!held.has(offerId)) return;
  held = new Map([...held].filter(([id]) => id !== offerId));
  update(state.waiting, state.read);
}

/** For tests: every one starts with nothing read. */
export function resetSkillOffers(): void {
  newestRead += 1;
  settled.clear();
  held = new Map();
  update([], 'loading');
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSkillOffers(): SkillOffers {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

/**
 * When the list is read: on arriving at each `place`, on coming back to the tab, and every so often while a chat is on
 * screen. A chat also asks when its stream says so and when a reply ends.
 */
export function useSkillOfferReads({ place, inChat, visible }: { place: string; inChat: boolean; visible: boolean }): void {
  useEffect(() => {
    if (visible) void refreshSkillOffers();
  }, [place, visible]);
  useEffect(() => {
    if (!visible || !inChat) return;
    const timer = setInterval(() => void refreshSkillOffers(), IN_CHAT_MS);
    return () => clearInterval(timer);
  }, [inChat, visible]);
}
