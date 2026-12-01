/**
 * Error codes that cross a plugin boundary AND reach the browser — the ONE
 * spelling of each (TASK-782, CLAUDE.md invariant 4).
 *
 * Import them from `@ax/core/error-codes`. Like `@ax/core/surface-text`, this
 * file imports nothing, so the channel-web SPA can bundle it without pulling
 * the kernel's hook bus into the browser, and every plugin already depends on
 * `@ax/core`, so no consumer needs a cross-plugin import (invariant 2).
 *
 * A code here is a wire contract: a producer throws it as a `PluginError`
 * code, a route answers it as `{ error: <code> }`, and a UI keys a plain
 * message on it. Renaming one here renames it everywhere at once — which is
 * the point; three hand-copied spellings could drift and quietly drop the UI
 * back to its generic message.
 *
 * One export is not a code: {@link RESERVED_CREDENTIAL_NAME_REFUSAL_ENDING} is
 * the fixed ending of a message written for a person, which the UI recognises
 * by that ending and shows as is.
 */

/**
 * The `PluginError` code `connectors:upsert` throws when a save could not first
 * update the connector's tool permissions — resetting a kept-name server that
 * moved to a new endpoint (TASK-758), or recording which of its servers carry
 * an admin ceiling (TASK-809). Nothing was saved. The connector routes answer
 * it as a 503 with this exact string as `error`, and the channel-web connector
 * editors key their message on it.
 */
export const TOOL_PERMISSIONS_RESET_FAILED = 'tool-permissions-reset-failed';

/**
 * The `PluginError` code `connectors:upsert` throws when an edit would point a
 * connector somewhere new (bind a stored credential somewhere it was not bound
 * before) but could not first sign every agent out of it and clear its shared
 * key and client secret (TASK-887). Nothing was saved: the connector still
 * points where it did. The connector routes answer it as a 503 with this exact
 * string as `error`, and the channel-web connector editors key their message
 * on it.
 */
export const CONNECTOR_SIGN_OUT_FAILED = 'connector-sign-out-failed';

/**
 * How a connector save refusal for a reserved credential slot name ends
 * (TASK-894). `connectors:upsert` throws an `invalid-payload` whose message is
 * `"<name>"` (or `A credential name`, when the name isn't a plain env-var name)
 * followed by this text; the connector routes answer it as a 400 with that
 * message as `error`. Unlike the codes above, the message is already written
 * for a person, so the channel-web connector editors recognise it by this
 * ending and show it as is, instead of their generic "couldn't save".
 */
export const RESERVED_CREDENTIAL_NAME_REFUSAL_ENDING =
  " is reserved: the sandbox and the agent's own tools use names like PATH, NODE_OPTIONS and CLAUDE_CODE_*, and a key saved under one could change how the agent runs. Pick a name that says what the key is for, like LINEAR_API_KEY.";
