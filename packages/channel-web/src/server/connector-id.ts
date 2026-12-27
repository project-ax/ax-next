/** The slug rule @ax/connectors and @ax/agents enforce, checked here so a malformed id stops at this boundary. */
const CONNECTOR_ID_RE = /^[a-z0-9][a-z0-9_-]{0,127}$/;

export function isConnectorId(v: unknown): v is string {
  return typeof v === 'string' && CONNECTOR_ID_RE.test(v);
}
