// TASK-762 — slot names the connector editors mint for the credentials they
// store at `account:<connectorId>:<slot>`.
//
// The destination-credential route (@ax/credentials-admin-routes) only accepts
// a slot in the connector SLOT grammar — SCREAMING_SNAKE, the grammar
// @ax/connectors applies to authored slots (@ax/skills-parser has none: skills
// declare no credentials since TASK-100). The connector write funnel also refuses
// a reserved env name such as PATH, NODE_OPTIONS or CLAUDE_CODE_* (TASK-894); the
// names minted here, `HEADER_<hex>` and `OAUTH_CLIENT_SECRET`, are not reserved.
// Slots are a credential boundary, so the
// route stays strict and the editors emit names that fit it. The editors used to
// write `header-<uuid>` and `oauth-client-secret`, which the route refused with
// `400 invalid account slot`, so nobody could save a request header or an OAuth
// client secret from the UI.
//
// There is deliberately no local copy of that grammar here: a hand-kept mirror
// is how the two drifted. `__tests__/connector-credential-slots.contract.test.ts`
// (TASK-767) POSTs what these functions mint through the REAL route instead, so
// a change on either side goes red.

/** Where a connector's own OAuth client secret is stored. */
export const OAUTH_CLIENT_SECRET_SLOT = 'OAUTH_CLIENT_SECRET';

/** A fresh, collision-free slot for one request header: `HEADER_` + 32
 * uppercase hex chars (39 chars, under the grammar's 64). */
export function newHeaderSlot(): string {
  return `HEADER_${crypto.randomUUID().replace(/-/g, '').toUpperCase()}`;
}
