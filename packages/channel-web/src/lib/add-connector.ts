/**
 * The connectors rail's Add subview, as data (TASK-740, connectors-rail slice 7).
 *
 * Two questions, both answered from what the browser can already read:
 *
 *   - **What's available?** The connectors this person may use
 *     (`listConnectors`) minus the ones the agent already has (the rail's own
 *     effective list). That includes shared-key connectors (`keyMode:
 *     'workspace'`) for everyone (TASK-827): an admin adds the key once and
 *     anyone may attach it; the server's attach checks the key is there (409
 *     when it's missing).
 *   - **What does Add do?** Decided by the connector's KIND alone (slice 3) —
 *     nobody's saved keys or sign-ins are read, because every Add sets up the
 *     agent's own, all or nothing:
 *       - a sign-in connector → the sign-in popup, whose callback adds it;
 *       - a per-agent key connector → the key form, whose save adds it;
 *       - a shared-key or no-auth connector → added straight away.
 *     This only picks the row's behaviour. The server refuses anything the
 *     caller may not add, and nothing here grants access.
 */
import {
  deriveCredentialPlan,
  type Connector,
  type ConnectorCredentialPlanEntry,
  type ConnectorSummary,
} from './connectors';
import { OAUTH_CLIENT_SECRET_SLOT } from './connector-credential-slots';
import { HttpError } from './http';
import { beginRefusalMessage } from './oauth-failure';
import { AttachConnectorError } from './workspace-api';

/** What the row's Add does: sign in / take the agent's keys / add. */
export type AddAction = 'sign-in' | 'key' | 'add';

export function availableConnectors(
  catalog: readonly ConnectorSummary[],
  effectiveIds: ReadonlySet<string>,
): ConnectorSummary[] {
  // Every connector is shared, so every one that isn't already on the agent
  // is offered.
  return catalog
    .filter((c) => !effectiveIds.has(c.id))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Case-insensitive name match; an empty query matches everything. */
export function matchesQuery(c: ConnectorSummary, query: string): boolean {
  const q = query.trim().toLowerCase();
  return q.length === 0 || c.name.toLowerCase().includes(q);
}

/**
 * The api-key slots an agent's own key fills: no sign-in, and never the
 * connector's own OAuth client secret (an admin's setting) — the same
 * exclusion the server's `credentialChecks` makes. The slot NAME is all the
 * client ever sends; the server derives the vault ref itself.
 */
export function agentKeyEntries(connector: Connector): ConnectorCredentialPlanEntry[] {
  return deriveCredentialPlan(connector).filter(
    (entry) =>
      connector.capabilities.credentials.find((s) => s.slot === entry.slot)?.kind === 'api-key' &&
      !entry.ref.endsWith(`:${OAUTH_CLIENT_SECRET_SLOT}`),
  );
}

/**
 * Sign-in first: a connector that also declares a header key still adds by
 * signing in alone (its key is then added from the rail row). Then a per-agent
 * key. A shared key is the workspace's, never the agent's, so it's a plain Add.
 */
export function addActionFor(connector: Connector): AddAction {
  if (connector.capabilities.credentials.some((s) => s.kind === 'oauth')) return 'sign-in';
  if (connector.keyMode !== 'workspace' && agentKeyEntries(connector).length > 0) return 'key';
  return 'add';
}

/** Why an Add didn't happen, in words for the person. */
export interface AddProblem {
  text: string;
  /** Offer a plain Retry of the same Add (a network or server hiccup only). */
  retry: boolean;
}

/** An Add of a connector the agent already has: refused, and nothing is wrong. */
export function isAlreadyAdded(e: unknown): boolean {
  return e instanceof AttachConnectorError && e.code === 'already-attached';
}

/**
 * Fixed copy for a refused Add. Only the status and a known code are read —
 * never the server's text. `startOver` is where to go when what the caller
 * thought adding it takes is out of date.
 */
export function addRefusalCopy(
  e: unknown,
  connectorName: string,
  agentName: string,
  opts: { isAdmin: boolean; withKeys: boolean; startOver: string },
): AddProblem {
  const status = e instanceof HttpError ? e.status : -1;
  const code = e instanceof AttachConnectorError ? e.code : undefined;
  if (code === 'already-attached') {
    return {
      text: `${connectorName} is already on ${agentName}. To change its key, remove it and add it again.`,
      retry: false,
    };
  }
  if (code === 'connector-needs-sign-in') {
    return { text: `${connectorName} is added by signing in. ${opts.startOver}`, retry: false };
  }
  if (code === 'keys-not-accepted') {
    // Its definition changed since the list was read: it no longer takes a
    // key of the agent's own.
    return { text: `${connectorName} doesn’t take a key any more. ${opts.startOver}`, retry: false };
  }
  if (code === 'connector-needs-key') {
    return {
      text: opts.withKeys
        ? `${connectorName} needs every key filled in before it can be added.`
        : `${connectorName} needs a key first. ${opts.startOver}`,
      retry: false,
    };
  }
  if (code === 'agent-store-refused') {
    // The workspace refused to store a key for this connector. An admin
    // fixes that; trying again won't.
    return { text: beginRefusalMessage('agent-store-refused'), retry: false };
  }
  if (code === 'connector-needs-shared-key') {
    // TASK-827 — the shared key is the workspace's. No Retry: it would meet
    // the same refusal until an admin adds the key.
    return {
      text: opts.isAdmin
        ? `${connectorName} doesn’t have its shared key yet. Add it in Admin › Connectors, then try again.`
        : `${connectorName} doesn’t have its shared key yet. Ask a workspace admin to add it.`,
      retry: false,
    };
  }
  if (status === 403) {
    return opts.withKeys
      ? { text: `You can’t add keys to ${agentName}. Ask the agent’s owner.`, retry: false }
      : { text: `Only a workspace admin can add ${connectorName} to ${agentName}.`, retry: false };
  }
  // A network failure (status 0), a server error, or a refusal we don't word:
  // nothing was saved, and trying the same Add again is safe.
  return {
    text: `We couldn’t add ${connectorName} to ${agentName} just now. Nothing was saved — please try again.`,
    retry: status === 0 || status >= 500,
  };
}

/** Said before signing in on an agent other people use too: they all act as this person. */
export function sharedSignInConsent(agentName: string, connectorName: string): string {
  return `Signing in here lets ${agentName} use your ${connectorName} account for everyone who uses this agent. Only people already on it are affected.`;
}
