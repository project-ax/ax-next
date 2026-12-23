export { createChatOrchestratorPlugin } from './plugin.js';
export type {
  ChatOrchestratorConfig,
  ResolvedSkillForOrch,
  AgentInvokeInput,
  ApplyCapabilityGrantInput,
  ApplyCapabilityGrantOutput,
  AgentInterruptInput,
  AgentInterruptOutput,
  ApplyAuthoredCapabilityGrantInput,
  ApplyAuthoredCapabilityGrantOutput,
  ConnectorsSkippedPayload,
} from './orchestrator.js';
export { KNOWN_PROVIDERS, type KnownProvider } from './orchestrator.js';
// TASK-807 — the host's "which vault refs does this connector spend" derivation,
// exported so the connector-credential-refs contract test (in @ax/channel-web,
// where the rail's own copy lives) can run it against the other two copies. A
// pure function over a capabilities literal; no bus, no state.
export { connectorCredentialSlots } from './connector-union.js';
// Slice 6 — the `chat:connectors-skipped` payload builder, exported so
// @ax/routines' contract test can feed the producer's REAL output into its
// consumer. A pure function over the skipped list; no bus, no state.
export { connectorsSkippedPayload } from './connector-union.js';
// TASK-1243 — the tools the orchestrator adds to a session by itself, exported
// for channel-web's picker contract test (its AUTOMATIC_TOOLS is the mirror). A
// frozen list; no bus, no state.
export { ORCHESTRATOR_SCOPED_TOOLS } from './orchestrator.js';
// TASK-1384 — the calls a sandbox whose services restart was accepted still
// runs, exported for the preset's contract test (it pins `artifact_publish` to
// @ax/tool-artifact-publish's real tool name). A frozen list; no bus, no state.
export { SERVICE_RESTART_ALLOWED_TOOLS } from './service-tools.js';
