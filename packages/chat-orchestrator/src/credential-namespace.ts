// ---------------------------------------------------------------------------
// credential-namespace — per-connector credential-slot namespacing (TASK-86).
//
// Two connectors can declare the SAME credential slot name (e.g. both declare
// `LINEAR_API_KEY`). Keyed by the BARE slot name, the second would collide with
// the first in the host-side credential map, and so would a slot that shares its
// name with one of the agent's own (`agent.requiredCredentials`).
//
// So connector slots are namespaced, `connector:<id>:<slot>`, in the map handed
// to `proxy:open-session` (`connectorCredentialEnvName`). Two connectors' same-
// named slots become two distinct keys → two distinct `ax-cred:<hex>`
// placeholders → no collision. AGENT/trusted base creds
// (`agent.requiredCredentials` / the Anthropic default) keep their BARE key —
// they are trusted, rotation keys off the bare name, and they always win the
// sandbox env stamp.
//
// WHY THE BARE ENV-VAR NAME STILL WORKS. The credential-proxy substitution is
// VALUE-based: it matches the opaque `ax-cred:<hex>` placeholder wherever it
// appears in egress, regardless of which env-var name carried it, so the env-var
// NAME in the sandbox is only a vehicle for the placeholder. It is also BOUND
// (TASK-687): a placeholder is substituted only for the session that owns it, and
// only on egress to a host in that credential's own `allowedHosts` (the binding
// the orchestrator hands `proxy:open-session` per credential; absent/empty =
// never substituted). See @ax/credential-proxy registry.ts. After the proxy
// resolves the namespaced credential map and returns a namespaced envMap, we
// PROJECT it back to BARE env-var names for the flat sandbox env — so a script
// reads `$LINEAR_API_KEY`, not `$connector:linear:LINEAR_API_KEY` (which isn't
// even a valid env-var name).
//
// SECURITY (invariant I5 — capabilities explicit and minimized). A slot whose
// bare name matches a TRUSTED base name (e.g. a connector declaring
// `ANTHROPIC_API_KEY`) must NEVER overwrite the trusted credential in the
// sandbox env. The projection makes the TRUSTED bare name win; the connector's
// own namespaced credential still exists in the proxy map for its own egress
// (e.g. git wiring), but it can't hijack the trusted env var.
// ---------------------------------------------------------------------------

import { isReservedCredentialEnvName } from '@ax/sandbox-protocol';

/** A valid POSIX-ish env var name: a BARE slot the projection may stamp into
 *  the flat sandbox env. Slot names come from connector capabilities, and
 *  `connectors:upsert` checks no grammar, so this regex is the only shape check a slot name gets before it becomes an env
 *  var. Reserved names are dropped here too, and refused at connector write
 *  (TASK-894). Trusted base names (e.g. ANTHROPIC_API_KEY) match the same
 *  shape. */
const BARE_ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The credential-proxy registry's placeholder shape (`ax-cred:<32-hex>`). */
const PLACEHOLDER_RE = /^ax-cred:[0-9a-f]{32}$/;

export interface ProjectEnvMapInput {
  /** The namespaced envMap the proxy returned: key → `ax-cred:<hex>` placeholder.
   *  Keys are either a BARE trusted name (agent default) or a namespaced
   *  connector key (`connector:<id>:<slot>`). */
  namespacedEnvMap: Record<string, string>;
  /** Bare env-var names owned by a TRUSTED source (agent.requiredCredentials /
   *  Anthropic default). These ALWAYS win the flat-env stamp — a connector can
   *  never overwrite them. */
  trustedBareNames: ReadonlySet<string>;
  /** Ordered (highest precedence first) slot descriptors so the projection is
   *  deterministic when two connectors share a bare slot name: the first wins the
   *  flat-env stamp, the rest are dropped (their credential still reaches the
   *  proxy via its own placeholder + per-connector git wiring). Each maps the
   *  namespaced key back to the bare env-var name a script expects. */
  connectorSlots: ReadonlyArray<{ envName: string; bareSlot: string }>;
  /** Called for each slot dropped because its bare name is reserved
   *  (`isReservedCredentialEnvName`, TASK-894), in `connectorSlots` order. A slot
   *  that fails the env-name shape check is never reported. */
  onReservedSlot?: (slot: { envName: string; bareSlot: string }) => void;
}

/**
 * Project the proxy's namespaced envMap back to the BARE-keyed env map that gets
 * stamped flat into the sandbox process env.
 *
 * NON-DESTRUCTIVE passthrough: the proxy's envMap can carry entries that are
 * NOT credential slots (e.g. a test-proxy that feeds a stub-runner script var,
 * or any future proxy-injected env). Every entry whose KEY is already a valid
 * BARE env-var name passes through VERBATIM — this preserves trusted base
 * credentials (their key is bare) AND any non-credential var. Only the
 * NAMESPACED connector keys (`connector:<id>:<slot>`, which contain `:` and so
 * fail the bare-name shape) are excluded from passthrough and instead
 * re-projected to their bare slot name below.
 *
 * Slot projection precedence (deterministic):
 *   1. A TRUSTED bare name (already passed through) is never overwritten — the
 *      trusted credential wins; a connector can't hijack it.
 *   2. Among slots sharing a bare name, the FIRST in `connectorSlots` wins; the
 *      rest are dropped (their credential is still live in the proxy for their
 *      own egress — git wiring uses the per-connector placeholder directly).
 *
 * Defensive: SLOT values must be `ax-cred:<hex>` placeholders (UNTRUSTED
 * source — a malformed one is skipped, fail-closed). A malformed BARE slot name
 * is never stamped (smuggled-env-name guard), and neither is a reserved one
 * (TASK-894: `PATH`, `NODE_OPTIONS`, `CLAUDE_CODE_*`, `GIT_*`, ...). Only the
 * slots are checked; the trusted passthrough in step 1 is not.
 */
export function projectEnvMapToBareNames(
  input: ProjectEnvMapInput,
): Record<string, string> {
  const out: Record<string, string> = {};

  // 1. Passthrough — every entry already keyed by a valid bare env-var name.
  //    This carries trusted base credentials (bare key) AND any non-credential
  //    var the proxy injected. Namespaced `connector:<id>:<slot>` keys contain `:`
  //    and fail BARE_ENV_NAME_RE, so they're naturally excluded here and
  //    re-projected to their bare slot below.
  for (const [name, v] of Object.entries(input.namespacedEnvMap)) {
    if (typeof v === 'string' && BARE_ENV_NAME_RE.test(name)) {
      out[name] = v;
    }
  }

  // 2. Connector slots in precedence order — first writer wins the bare name;
  //    never overwrite a name already stamped above (a trusted bare credential,
  //    an earlier connector, or a passthrough var). Their values are UNTRUSTED,
  //    so the placeholder shape is enforced.
  for (const { envName, bareSlot } of input.connectorSlots) {
    if (!BARE_ENV_NAME_RE.test(bareSlot)) continue; // smuggled name guard
    // SECURITY (TASK-894): a name the sandbox, the runner, the agent SDK or a
    // loader owns never carries a slot's placeholder. Only the env stamp is
    // dropped: the caller still stamps the placeholder on the slot's own
    // entry from the namespaced map (git wiring, MCP headers).
    if (isReservedCredentialEnvName(bareSlot)) {
      input.onReservedSlot?.({ envName, bareSlot });
      continue;
    }
    // SECURITY: a connector can NEVER claim a trusted bare name, even if step-1
    // passthrough didn't stamp it (e.g. the proxy omitted the trusted value).
    // Explicit guard over the implicit "already stamped" check below.
    if (input.trustedBareNames.has(bareSlot)) continue; // trusted wins, always
    if (Object.prototype.hasOwnProperty.call(out, bareSlot)) continue; // first wins
    const v = input.namespacedEnvMap[envName];
    if (typeof v === 'string' && PLACEHOLDER_RE.test(v)) {
      out[bareSlot] = v;
    }
  }

  return out;
}
