/**
 * The sites an agent may always reach (Settings › Sites):
 *
 * GET    /api/chat/allowed-sites
 * GET    /api/chat/allowed-sites/:agentId
 * POST   /api/chat/allowed-sites/:agentId
 * DELETE /api/chat/allowed-sites/:agentId/:host
 *
 * Security: identity is the AUTHENTICATED user (auth:require-user); agents:resolve
 * enforces the agent ACL (a not-accessible agent → 404, no existence leak). The
 * user id on a read or a write is SERVER-FORCED to the resolved actor. I2 — no
 * cross-plugin import; every hook is a duck-typed bus call.
 */
import { answerRequireUserFailure, PluginError, type AgentContext, type HookBus } from '@ax/core';
import { ownsPersonalAgent } from './agent-ownership.js';
import type { RouteRequest, RouteResponse } from './routes-chat.js';

interface AuthRequireUserInput {
  req: RouteRequest;
}
interface AuthRequireUserOutput {
  user: { id: string; isAdmin: boolean };
}

interface AgentsResolveInput {
  agentId: string;
  userId: string;
}
interface AgentsResolveOutput {
  agent: {
    id: string;
    /** Optional: a duck-typed read. Only an explicit `personal` counts as one. */
    visibility?: 'personal' | 'team';
    /**
     * TASK-1246 — is the caller one of this agent's owners? Read only through
     * `ownsPersonalAgent`, where only an explicit `true` counts.
     */
    isOwner?: boolean;
  };
}

// TASK-54 — host-grants ("always allow" sites). Host-internal hooks shipped by
// @ax/host-grants (TASK-44); this CSRF-gated route is the settings consumer.
// Conditionally called (optionalCalls + hasService) so a preset without
// @ax/host-grants degrades to empty. TASK-1212 — an agent's sites belong to
// the agent: `list` and `revoke` are keyed by agent alone, and host-grants
// checks no ACL, so these routes do.
interface HostGrantsListInput {
  agentId: string;
}
interface HostGrantsListOutput {
  hosts: Array<{ host: string; grantedAt: string }>;
}
// The Settings one-list view: every site the user ADDED, across all their agents.
interface HostGrantsListForUserInput {
  ownerUserId: string;
}
interface HostGrantsListForUserOutput {
  grants: Array<{ host: string; agentId: string; grantedAt: string }>;
}
interface HostGrantsRevokeInput {
  agentId: string;
  host: string;
}
interface HostGrantsRevokeOutput {
  revoked: boolean;
}

// TASK-131 — proactive "Add a site". The durable grant write that mirrors the
// reactive wall's "Always for this agent" but initiated from Settings, not a
// mid-task wall. host-grants:grant is host-internal (the untrusted runner can
// never widen its own persistent egress — same posture as proxy:add-host); this
// authenticated, CSRF-gated route is its only Settings caller.
interface HostGrantsGrantInput {
  ownerUserId: string;
  agentId: string;
  host: string;
}
interface HostGrantsGrantOutput {
  created: boolean;
}

export interface AllowedSitesResponse {
  agentId: string;
  hosts: Array<{ host: string; grantedAt: string }>;
}

/** The flat, all-agents allowed-sites view: every grant the user owns, each row
 *  carrying its `agentId` so the Settings UI can list each host once and show
 *  which agents it applies to. */
export interface AllAllowedSitesResponse {
  grants: Array<{ host: string; agentId: string; grantedAt: string }>;
}

/** Resolve the authenticated caller, or write 401 and return null. */
export async function authOr401(
  bus: HookBus,
  ctx: AgentContext,
  req: RouteRequest,
  res: RouteResponse,
): Promise<string | null> {
  try {
    const r = await bus.call<AuthRequireUserInput, AuthRequireUserOutput>(
      'auth:require-user',
      ctx,
      { req },
    );
    return r.user.id;
  } catch (err) {
    // Only 'unauthenticated' is a 401; any other failure is a logged 500.
    answerRequireUserFailure(ctx, res, err, 'connections_require_user_failed');
    return null;
  }
}

/**
 * Resolve the agent for ACL. `not-found` / `forbidden` → 404 (do not leak
 * existence). Anything else is a host fault (a store crash arrives as
 * PluginError 'unknown'): logged, generic 500. Either way the response is
 * written and `null` returned.
 */
async function resolveAgentOr404(
  bus: HookBus,
  ctx: AgentContext,
  agentId: string,
  userId: string,
  res: RouteResponse,
): Promise<AgentsResolveOutput['agent'] | null> {
  try {
    const r = await bus.call<AgentsResolveInput, AgentsResolveOutput>(
      'agents:resolve',
      ctx,
      { agentId, userId },
    );
    return r.agent;
  } catch (err) {
    if (err instanceof PluginError && (err.code === 'not-found' || err.code === 'forbidden')) {
      res.status(404).json({ error: 'agent-not-found' });
      return null;
    }
    ctx.logger.error('connections_agent_resolve_failed', { hook: 'agents:resolve', err });
    res.status(500).json({ error: 'internal' });
    return null;
  }
}

/**
 * TASK-1212 — Settings › Sites adds and removes PERSONAL agents' sites only,
 * and TASK-1246 — only for one of the agent's owners. Anything else is
 * refused here, `true` returned: 403 `forbidden` on a personal agent the
 * caller doesn't own, 403 `team-agent` on any other agent.
 *
 * A site is the agent's: adding one widens what every run of it reaches, and
 * removing one narrows it for everyone, and host-grants checks no ACL. Since
 * sharing, agents:resolve also admits the people a personal agent is shared
 * with, so "personal" is no longer the whole check: its answer has to say the
 * caller is an owner ({@link ownsPersonalAgent}). A team agent's sites are
 * managed in that agent's settings, behind its manage check. An agent that
 * does not say it is personal is refused too: "an owned personal agent" is
 * the one answer that skips a check, so it is never assumed.
 */
function refusedUnlessOwnedPersonal(
  agent: AgentsResolveOutput['agent'],
  res: RouteResponse,
): boolean {
  if (ownsPersonalAgent(agent)) return false;
  res.status(403).json({ error: agent.visibility === 'personal' ? 'forbidden' : 'team-agent' });
  return true;
}

export function makeConnectionsHandlers(deps: { bus: HookBus; initCtx: AgentContext }) {
  const { bus, initCtx } = deps;
  return {
    // TASK-54 — Allowed-sites panel (design P3/P6/P7.3). The Settings mirror of
    // the reactive wall's "Always for this agent" choice (TASK-44): auth → agents:resolve ACL (404, no leak) →
    // host-grants:*. A site is the AGENT's (TASK-1212): list and revoke are
    // keyed by agent, and grant's ownerUserId (SERVER-FORCED from auth) records
    // who added it. host-grants checks no ACL, so add and remove here are for
    // a personal agent's owners only (TASK-1246: 403 `forbidden` for someone
    // it is only shared with; 403 `team-agent` for any other agent — a team
    // agent's sites are managed in its settings, behind its manage check).
    // host-grants:* are host-internal hooks (the untrusted runner can never
    // grant/revoke its own persistent egress — same reasoning as
    // proxy:add-host); this CSRF-gated route is the only settings caller.
    // Conditionally called + hasService-gated: a preset without
    // @ax/host-grants degrades to empty / idempotent-204.

    /**
     * POST /api/chat/allowed-sites/:agentId  body: { host }
     *
     * Proactive "Add a site" (TASK-131): durably grant a host to the agent's
     * "always allow" egress allowlist — the Settings-initiated twin of the
     * reactive wall's "Always for this agent" (TASK-44). The persisted grant
     * loads into a FUTURE session's allowlist at open; it never widens a LIVE
     * session out of band (mirror property, design P6).
     *
     * Security (invariant #5; the one widening surface here): identity is the
     * AUTHENTICATED user (auth:require-user → 401); the agent ACL is enforced
     * (agents:resolve → 404, no existence leak); a personal agent only (403
     * `team-agent`, TASK-1212), and only for one of its owners (403
     * `forbidden`, TASK-1246); ownerUserId is SERVER-FORCED from auth — never
     * the body (no cross-user grant / IDOR). The browser-
     * supplied host is UNTRUSTED — the @ax/host-grants store is the authoritative
     * validator (assertValidHost: exact-match hostname only, no wildcards/ports/
     * schemes) and cap (256/agent); a client field is convenience, never the gate.
     * Store PluginErrors map to honest statuses (invalid-host → 400, grant-limit
     * → 409). Unlike list/revoke (which degrade to empty / idempotent-204),
     * a grant that can't persist must NOT report success — without @ax/host-grants
     * this returns 503 (never silently a no-op).
     */
    async addAllowedSite(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      // ACL: a not-accessible agent → 404 (no cross-user grant, no leak).
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;
      // Before any host-grants call: a team agent's sites are not this page's,
      // and a personal agent's are its owners' (TASK-1246).
      if (refusedUnlessOwnedPersonal(agent, res)) return;

      let host: string;
      try {
        const raw =
          req.body.length === 0
            ? {}
            : (JSON.parse(req.body.toString('utf8')) as unknown);
        const candidate = (raw as { host?: unknown }).host;
        if (typeof candidate !== 'string' || candidate.trim().length === 0) {
          res.status(400).json({ error: 'missing-host' });
          return;
        }
        host = candidate.trim();
      } catch {
        res.status(400).json({ error: 'invalid-body' });
        return;
      }

      // The grant MUST persist — without @ax/host-grants the add cannot succeed.
      // 503 (not a silent success) so the UI surfaces an honest failure.
      if (!bus.hasService('host-grants:grant')) {
        res.status(503).json({ error: 'host-grants-unavailable' });
        return;
      }
      try {
        // ownerUserId SERVER-FORCED from auth — never from the request body.
        // The store re-validates the host (defense in depth) + enforces the cap.
        const out = await bus.call<HostGrantsGrantInput, HostGrantsGrantOutput>(
          'host-grants:grant',
          initCtx,
          { ownerUserId: userId, agentId, host },
        );
        res.status(201).json({ created: out.created });
      } catch (err) {
        if (err instanceof PluginError && err.code === 'invalid-host') {
          res.status(400).json({ error: 'invalid-host' });
          return;
        }
        if (err instanceof PluginError && err.code === 'grant-limit') {
          res.status(409).json({ error: 'grant-limit' });
          return;
        }
        throw err;
      }
    },

    /**
     * GET /api/chat/allowed-sites — the flat, all-agents view. Returns every
     * site the session user ADDED, across ALL their agents (each row carries
     * its agentId), so the Settings panel can list each host once and show
     * which agents it applies to. Owner-scoped at the store; no per-agent ACL
     * needed here because the list only ever contains the caller's OWN adds.
     * Degrades to an empty list when @ax/host-grants isn't loaded.
     *
     * TASK-1212 — a site is the agent's, so on a team agent these rows are not
     * that agent's list: a teammate may have added others. Settings › Sites
     * shows the personal agents' rows only. TASK-1246 — that no longer makes
     * them the agent's whole list on a SHARED personal agent: a co-owner can
     * add one here too, and anyone it is shared with can keep one from a chat
     * ("Always for this agent", `routes-allow-host.ts`). The per-agent read
     * below (`host-grants:list`) is the agent's list.
     */
    async listAllowedSitesForUser(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      let grants: AllAllowedSitesResponse['grants'] = [];
      if (bus.hasService('host-grants:list-for-user')) {
        const r = await bus.call<HostGrantsListForUserInput, HostGrantsListForUserOutput>(
          'host-grants:list-for-user',
          initCtx,
          { ownerUserId: userId },
        );
        grants = r.grants;
      }
      res.status(200).json({ grants } satisfies AllAllowedSitesResponse);
    },

    /**
     * GET /api/chat/allowed-sites/:agentId — the agent's allowed sites
     * (TASK-1212: on a team agent, everyone's adds). Anyone agents:resolve
     * admits may read them, the same list the agent's settings show every
     * member: each one is reach their own runs of the agent have.
     */
    async listAllowedSites(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const agentId = req.params.agentId ?? '';
      if (agentId.length === 0) {
        res.status(400).json({ error: 'missing-agent-id' });
        return;
      }
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;

      let hosts: AllowedSitesResponse['hosts'] = [];
      if (bus.hasService('host-grants:list')) {
        const r = await bus.call<HostGrantsListInput, HostGrantsListOutput>(
          'host-grants:list',
          initCtx,
          { agentId },
        );
        hosts = r.hosts;
      }
      res.status(200).json({ agentId, hosts } satisfies AllowedSitesResponse);
    },

    /** DELETE /api/chat/allowed-sites/:agentId/:host
     *
     * Mirror property (design P6): revoking removes the DURABLE grant so it is
     * not re-loaded into the next session's allowlist at open (the grant store
     * is the source of truth; the live allowlist is a per-session snapshot built
     * at open). The current live session keeps the host until it ends — there is
     * no live-removal hook, and absence fails SAFE (a stale live host dies with
     * the session, never widens egress). Idempotent: 204 whether or not a row
     * existed (and whether or not @ax/host-grants is present).
     *
     * TASK-1212 — the revoke takes the site off the AGENT, for everyone who
     * uses it, whoever added it. So this route removes a personal agent's
     * sites only, and TASK-1246 — only for one of its owners: agents:resolve
     * also admits the people it is shared with, and they get 403 `forbidden`.
     * Anything else is 403 `team-agent`: a team agent's site is for its
     * owners and team admins to remove, in that agent's settings. */
    async revokeAllowedSite(req: RouteRequest, res: RouteResponse): Promise<void> {
      const userId = await authOr401(bus, initCtx, req, res);
      if (userId === null) return;
      const agentId = req.params.agentId ?? '';
      const host = req.params.host ?? '';
      if (agentId.length === 0 || host.length === 0) {
        res.status(400).json({ error: 'missing-id' });
        return;
      }
      // ACL: a not-accessible agent → 404 (no cross-user revoke, no leak).
      const agent = await resolveAgentOr404(bus, initCtx, agentId, userId, res);
      if (agent === null) return;
      // Before any host-grants call: on a team agent this would remove the
      // site for the whole team, and this route has no manage check. On a
      // personal agent, only an owner removes one (TASK-1246).
      if (refusedUnlessOwnedPersonal(agent, res)) return;
      if (bus.hasService('host-grants:revoke')) {
        await bus.call<HostGrantsRevokeInput, HostGrantsRevokeOutput>(
          'host-grants:revoke',
          initCtx,
          { agentId, host },
        );
      }
      res.status(204).end();
    },
  };
}
