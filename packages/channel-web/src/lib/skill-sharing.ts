/**
 * Sharing a skill with everyone, on Today: what people ask an admin to share, and what an admin said no to.
 *
 * Only admins read the requests. Nobody else can learn that there is one, but for whoever asked, who sees it on the
 * skill's own page.
 */
import type { ShareRefusal, ShareRequest } from '@ax/skills';
import { readShareRefusals, readShareRequests } from './skills-api';
import { createWaitingList, useWaitingListReads, type Waiting } from './waiting-list';

export type ShareRequests = Waiting<ShareRequest>;

const requests = createWaitingList<ShareRequest>({
  name: 'skill-share-requests',
  load: readShareRequests,
  idOf: (r) => r.requestId,
  // Whoever has waited longest comes first.
  compare: (a, b) => (a.createdAt < b.createdAt ? -1 : 1),
});

export const {
  refresh: refreshShareRequests,
  hold: holdShareRequest,
  letGo: letGoOfShareRequest,
  use: useShareRequests,
} = requests;

/** The request that was drawn last, by the skill it is about. */
const drawn = new Map<string, string>();
const newer = new Set<string>();

/**
 * Whether this one came in the place of an earlier version that was on screen. Whoever was reading that one, or had read
 * it and only stepped away to ask about it, hasn't read this one.
 */
export function isNewerThanSeen({ aboutSkill, requestId }: ShareRequest): boolean {
  const before = drawn.get(aboutSkill);
  if (before !== undefined && before !== requestId) newer.add(requestId);
  drawn.set(aboutSkill, requestId);
  return newer.has(requestId);
}

/** What everyone had when the admin compared the two, by request, and how often that changed since. */
const compared = new Map<string, { version: string | null; now: string | null; changes: number }>();

/**
 * How often everyone's version changed since the admin compared it with this one: 0 while it is the same. Remembered for
 * as long as it waits, because whoever looks at another page meanwhile hasn't compared the next version either.
 */
export function changesSinceCompared({ requestId, replacesVersion }: ShareRequest): number {
  const last = compared.get(requestId) ?? { version: replacesVersion, now: replacesVersion, changes: 0 };
  const changes = replacesVersion === last.version ? 0 : last.changes + (replacesVersion === last.now ? 0 : 1);
  compared.set(requestId, { version: last.version, now: replacesVersion, changes });
  return changes;
}

/** They answered with this version in front of them. */
export function hasCompared({ requestId, replacesVersion }: ShareRequest): void {
  compared.set(requestId, { version: replacesVersion, now: replacesVersion, changes: 0 });
}

/** It doesn't wait any more: it has its answer, or it was asked again, and then the next version is news. */
export function settleShareRequest({ aboutSkill, requestId }: ShareRequest, askedAgain = false): void {
  if (!askedAgain) drawn.delete(aboutSkill);
  compared.delete(requestId);
  requests.settle(requestId);
}

/** The noes nobody put away yet: news for the person who asked, never a question. */
const refusals = createWaitingList<ShareRefusal>({
  name: 'skill-share-refusals',
  load: readShareRefusals,
  idOf: (r) => r.requestId,
  compare: () => 0,
});

export const { settle: settleShareRefusal, use: useShareRefusals, refresh: refreshShareRefusals } = refusals;

/** The requests are read as the offers are, by admins only. The noes are read on arriving on Today, the one place that says them. */
export function useSharingReads(when: { place: string; inChat: boolean; visible: boolean; isAdmin: boolean; onToday: boolean }): void {
  const { visible, isAdmin, onToday } = when;
  useWaitingListReads(requests, { ...when, visible: visible && isAdmin });
  useWaitingListReads(refusals, { place: 'today', inChat: false, visible: visible && onToday });
}

/** For tests: every one starts with nothing read. */
export function resetSharing(): void {
  drawn.clear();
  newer.clear();
  compared.clear();
  requests.reset();
  refusals.reset();
}
