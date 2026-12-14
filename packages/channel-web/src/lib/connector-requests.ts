/**
 * Connector requests grouped by the connector they ask for (slice 2c). Admin › Connectors shows one row per group, and
 * a request's "Set it up" page (S6b-3c) starts from the same group's newest request, so both read them one way.
 */
import type { AuthoredProposal } from './connectors';

/**
 * One shelf row per requested connector id. Several people may ask for the
 * same one; the row shows (and "Set it up" starts from) the newest request,
 * and its caption says whose that is. Dismiss clears them all (the server
 * clears every request with that id).
 */
export interface RequestGroup {
  connectorId: string;
  newest: AuthoredProposal;
  /** Who asked, de-duplicated, in list order. */
  people: string[];
}

export function groupRequests(requests: readonly AuthoredProposal[]): RequestGroup[] {
  const groups = new Map<string, RequestGroup>();
  for (const r of requests) {
    const g = groups.get(r.connectorId);
    if (!g) {
      groups.set(r.connectorId, {
        connectorId: r.connectorId,
        newest: r,
        people: [r.proposedBy.label],
      });
      continue;
    }
    if (r.updatedAt > g.newest.updatedAt) g.newest = r;
    if (!g.people.includes(r.proposedBy.label)) g.people.push(r.proposedBy.label);
  }
  return [...groups.values()];
}
