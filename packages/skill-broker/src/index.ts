export { createSkillBrokerPlugin } from './plugin.js';
export type { SkillBrokerConfig } from './plugin.js';
export { REQUEST_CONNECTOR_DESCRIPTOR } from './tools/request-connector.js';
// Exported for the connector-credential-refs contract test in @ax/channel-web,
// which runs every copy of the "which vault rows" rule against one table. A
// pure function; plugins still talk through the hook bus.
export { sharedKeyRefs } from './tools/request-connector.js';
