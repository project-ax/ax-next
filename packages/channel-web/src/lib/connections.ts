/**
 * Allowed sites wire client — typed wrappers around `/api/chat/allowed-sites*`.
 *
 * Mirrors `lib/credentials.ts`'s CSRF posture: `credentials: 'include'` so the
 * auth cookie rides along; every state-changing call carries
 * `x-requested-with: ax-admin` so it passes @ax/http-server's CSRF gate. The
 * server forces the user scope from the cookie — these calls never send a user
 * id.
 */
import { HttpError, httpFetch } from './http';

const csrfHeader = { 'x-requested-with': 'ax-admin' } as const;
const writeHeaders = {
  'content-type': 'application/json',
  'x-requested-with': 'ax-admin',
} as const;

// TASK-54 — Allowed sites (the durable per-agent "always allow" grants,
// design P3/P6; backed by @ax/host-grants from TASK-44). The Settings mirror of
// the reactive wall's "Always for this agent" choice. These routes serve
// PERSONAL agents only (TASK-1212): a team agent's sites reach every member and
// are managed in that agent's settings; the server answers 403 `team-agent`.

export interface AllowedSite {
  host: string;
  grantedAt: string;
}
export interface AllowedSitesResponse {
  agentId: string;
  hosts: AllowedSite[];
}

export async function getAllowedSites(agentId: string): Promise<AllowedSitesResponse> {
  const res = await httpFetch(`/api/chat/allowed-sites/${encodeURIComponent(agentId)}`, {
    credentials: 'include',
  });
  if (!res.ok) throw new HttpError('/api/chat/allowed-sites', res.status);
  return (await res.json()) as AllowedSitesResponse;
}

// TASK-131 — proactive "Add a site". POSTs a host to a personal agent's durable
// "always allow" egress allowlist (host-grants:grant). The browser-supplied
// host is UNTRUSTED — the server (@ax/host-grants store) is the authoritative
// validator; this wrapper just relays the host and surfaces the server's
// rejection so the UI can show it inline.

/** Friendly message per known route-error code (the rest fall back to status). */
function addSiteErrorMessage(status: number, code: unknown): string {
  if (status === 400 && code === 'invalid-host') {
    return 'That doesn’t look like a valid hostname (no http://, ports, or wildcards).';
  }
  if (status === 400) return 'Enter a valid hostname.';
  if (status === 409) return 'You’ve hit the limit of allowed sites for this agent.';
  if (status === 503) return 'Allowed sites aren’t available in this deployment.';
  return `Couldn’t add the site (${status}).`;
}

/**
 * Add a durable host grant (the Settings twin of the reactive wall's "Always
 * for this agent"). On a non-2xx the thrown Error carries a friendly,
 * user-facing message derived from the server's error code. Returns whether a
 * new grant row was created (false = already allowed; idempotent).
 */
export async function addAllowedSite(
  agentId: string,
  host: string,
): Promise<{ created: boolean }> {
  const res = await httpFetch(`/api/chat/allowed-sites/${encodeURIComponent(agentId)}`, {
    method: 'POST',
    headers: writeHeaders,
    credentials: 'include',
    body: JSON.stringify({ host }),
  });
  if (!res.ok) {
    let code: unknown;
    try {
      code = ((await res.json()) as { error?: unknown }).error;
    } catch {
      // Non-JSON body → fall back to the status-only message.
    }
    throw new Error(addSiteErrorMessage(res.status, code));
  }
  return (await res.json()) as { created: boolean };
}

/**
 * Revoke a durable host grant. The server removes the persisted grant so it is
 * not re-loaded into the next session's allowlist (the mirror of the in-chat
 * "always" grant — design P6). Idempotent: a 204 even if no row existed.
 */
export async function revokeAllowedSite(agentId: string, host: string): Promise<void> {
  const res = await httpFetch(
    `/api/chat/allowed-sites/${encodeURIComponent(agentId)}/${encodeURIComponent(host)}`,
    { method: 'DELETE', headers: csrfHeader, credentials: 'include' },
  );
  if (!res.ok && res.status !== 204) throw new HttpError('/api/chat/allowed-sites', res.status);
}

// --- Allowed sites: the flat, all-agents view ------------------------------
// One grant per (agent, host). The Settings panel lists each host once and shows
// which agents it applies to; "all agents" is just "every personal agent you
// have right now" (a grant per agent), so the per-agent egress least-privilege
// boundary is unchanged — this is a management view over the same per-agent
// rows. The server list still returns every agent the person added a site to,
// team agents included; the panel filters those out (they are managed in the
// team agent's settings, TASK-1212).

/** One grant in the flat view — carries the `agentId` it applies to. */
export interface AllAllowedSite {
  host: string;
  agentId: string;
  grantedAt: string;
}

/** Every allowed-site grant the user added, across all their agents. */
export async function listAllAllowedSites(): Promise<AllAllowedSite[]> {
  const res = await httpFetch('/api/chat/allowed-sites', { credentials: 'include' });
  if (!res.ok) throw new HttpError('/api/chat/allowed-sites', res.status);
  const body = (await res.json()) as { grants: AllAllowedSite[] };
  return body.grants;
}

/**
 * Reconcile which agents a host applies to: grant it for newly-checked agents,
 * revoke it for unchecked ones. Built on the existing per-(agent) grant/revoke
 * routes, so the egress model is untouched — this only adds/removes per-agent
 * rows to match `desiredAgentIds`. `currentAgentIds` is the host's existing
 * agent set (so we only touch the deltas). A grant error (e.g. the 256-per-agent
 * cap) propagates with its friendly message; revokes are best-effort/idempotent.
 */
export async function setSiteAgents(
  host: string,
  desiredAgentIds: readonly string[],
  currentAgentIds: readonly string[],
): Promise<void> {
  const desired = new Set(desiredAgentIds);
  const current = new Set(currentAgentIds);
  const toAdd = [...desired].filter((a) => !current.has(a));
  const toRemove = [...current].filter((a) => !desired.has(a));
  for (const agentId of toAdd) await addAllowedSite(agentId, host);
  for (const agentId of toRemove) await revokeAllowedSite(agentId, host);
}
