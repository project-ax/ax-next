export { createConnectorsPlugin, resolveConnector } from './plugin.js';
export type { ConnectorsConfig } from './plugin.js';
export {
  AuthorizeAgentOutputSchema,
  AuthorizeGlobalOutputSchema,
  CapabilitiesSchema,
  ClearAuthoredByIdOutputSchema,
  ClearLegacyDefaultOutputSchema,
  DeleteOutputSchema,
  GetOutputSchema,
  InstallAuthoredOutputSchema,
  ListAuthoredPendingAllOutputSchema,
  ListEffectiveOutputSchema,
  ListLegacyDefaultsOutputSchema,
  ListOutputSchema,
  LiveIdsOutputSchema,
  ResolveOutputSchema,
  ToolLabelsOutputSchema,
  UpsertOutputSchema,
} from './types.js';
export type {
  AuthorizeAgentInput,
  AuthorizeAgentOutput,
  AuthorizeGlobalInput,
  AuthorizeGlobalOutput,
  AuthoredConnectorSlot,
  Capabilities,
  CapabilitySlot,
  ClearAuthoredByIdInput,
  ClearAuthoredByIdOutput,
  ClearLegacyDefaultInput,
  ClearLegacyDefaultOutput,
  Connector,
  ConnectorDeletedEvent,
  ConnectorToolNamespacesChangedEvent,
  ConnectorSummary,
  DeleteInput,
  DeleteOutput,
  GetInput,
  GetOutput,
  InstallAuthoredInput,
  InstallAuthoredOutput,
  KeyMode,
  ListAuthoredPendingAllInput,
  ListAuthoredPendingAllOutput,
  ListEffectiveInput,
  ListEffectiveOutput,
  EffectiveConnectorEntry,
  EffectiveConnectorSource,
  ListInput,
  ListLegacyDefaultsInput,
  ListLegacyDefaultsOutput,
  ListOutput,
  LiveIdsInput,
  LiveIdsOutput,
  McpServerSpec,
  OAuthCapabilitySlot,
  PackagesSpec,
  PendingAuthoredProposal,
  ResolveInput,
  ResolveOutput,
  ToolLabelsInput,
  ToolLabelsOutput,
  UpsertInput,
  UpsertOutput,
} from './types.js';
export { authorizeAgentAccountRead, authorizeGlobalAccountRead } from './credential-authz.js';
export { runConnectorsMigration } from './migrations.js';
export type {
  ConnectorDatabase,
  ConnectorsAuthoredRow,
  ConnectorsRow,
} from './migrations.js';
export {
  TOOL_NAMESPACE_RE,
  deriveToolNamespace,
  deriveToolNamespaces,
  diffToolNamespaces,
} from './tool-namespace.js';
export type { ToolNamespaceChange, ToolNamespaceEntry } from './tool-namespace.js';
export { createConnectorStore, reservedCredentialNameMessage } from './store.js';
export type { ConnectorStore, UpsertArgs } from './store.js';
export { createAuthoredConnectorsStore } from './authored-store.js';
export type {
  AuthoredConnectorDraft,
  AuthoredConnectorsStore,
  AuthoredConnectorStatus,
  UpsertAuthoredConnectorInput,
} from './authored-store.js';
export { scopedConnectors, scopedAuthoredConnectors } from './scope.js';
export type { ConnectorScope, AuthoredConnectorScope } from './scope.js';
export {
  deriveCredentialPlan,
  serviceTagForSlot,
  accountRef,
} from './credential-plan.js';
export type { CredentialPlanEntry, CredentialScope } from './credential-plan.js';
export { pointsSomewhereNew } from './retarget.js';
export type { RetargetSubject } from './retarget.js';
// TASK-1101: for channel-web's test-only directory contract test, which
// compares the admin client's mirrored copies against these. Not for runtime
// use by other plugins (invariant 2; lint blocks cross-plugin imports).
export {
  DIRECTORY_CURSOR_RE,
  DIRECTORY_QUERY_MAX,
  shapeDirectoryBody,
} from './directory-route.js';
export type { DirectoryEntryLike } from './directory-route.js';
