import { randomBytes } from 'node:crypto';
import { isModelRef, parseModelRef, PluginError } from '@ax/core';
import { REWRITES_THE_SURFACE, replaceSurfaceRewriters } from '@ax/core/surface-text';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { AgentsDatabase, AgentsRow } from './migrations.js';
import { reachableAgents, type ReachableScope } from './scope.js';
import {
  AUDIENCE_KINDS,
  type Agent,
  type AgentInput,
  type AudienceKind,
  type RunnerId,
  type RunnerSize,
  type SkillAttachment,
} from './types.js';

const PLUGIN_NAME = '@ax/agents';

// ---------------------------------------------------------------------------
// Validation
//
// All caller-supplied strings are bounded BEFORE INSERT. The DB has CHECKs
// for owner_type / visibility / pairing; everything else is enforced here
// because length limits and regex tests don't translate cleanly to SQL.
//
// TASK-142: the legacy `system_prompt` column + its validator are gone —
// identity lives in `agents_v1_identity` now (TASK-989; identity/store.ts).
// ---------------------------------------------------------------------------

const DISPLAY_NAME_MIN = 1;
const DISPLAY_NAME_MAX = 128;
const ALLOWED_TOOLS_MAX = 100;
const MCP_CONFIG_IDS_MAX = 50;
// allowedTools is a union of host tool names (lowercase) AND Claude Agent SDK built-ins
// (`Bash`, `Read`, `WebFetch`, `Skill`, …, PascalCase). The agent layer
// relaxes the leading-letter case so SDK built-ins parse without an
// out-of-band case-mapping table. Keep this in sync with admin-routes.ts's
// schema regex (the two are belt-and-braces).
const TOOL_NAME_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
// The id grammar of the retired host MCP server configs (TASK-792 removed
// @ax/mcp-client/config.ts). mcpConfigIds is dead vocabulary pending its own
// removal; the regex stays so existing rows keep parsing.
const MCP_ID_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

// Model ids are `provider/model-id` refs (design doc §6). No bare ids: there
// is deliberately no runtime "no slash means anthropic" fallback, so an
// unprefixed entry here would be an allow-list nobody can match.
const DEFAULT_ALLOWED_MODELS: readonly string[] = [
  'anthropic/claude-opus-4-7',
  'anthropic/claude-sonnet-4-6',
  'anthropic/claude-haiku-4-5-20251001',
  // PR 4 — the two OpenRouter models the provider-layer acceptance gate
  // names. Defaulting them in means a deployment that stores an OpenRouter
  // key can select them straight away, with no `allowedModels` edit. The
  // second `/` is part of the model id: `parseModelRef` splits on the FIRST
  // one, so the provider is `openrouter` and the vendor slug survives intact.
  'openrouter/x-ai/grok-4.6',
  'openrouter/moonshotai/kimi-k3',
];

/**
 * Runner ids an agent may actually select — i.e. the ids that have a binary
 * behind them, shipped in the same image the host spawns from. Both entries
 * are real today: `'claude-sdk'` → @ax/agent-claude-sdk-runner,
 * `'aisdk'` → @ax/agent-aisdk-runner (PR 3). Adding an id here is only ever
 * correct in the PR that also adds it to BOTH binary maps
 * (`resolveRunnerBinaries` in @ax/cli, `defaultRunnerBinaries` in
 * @ax/preset-k8s) — that pairing is what keeps this list from promising a
 * runner the host cannot spawn.
 *
 * There is deliberately no config field and no `AX_AGENT_RUNNERS_ALLOWED` env
 * override: an escape hatch here would let an operator select a runner absent
 * from the binary map, turning a clean write-time rejection into a failed turn
 * at session-open. (Deliberate deviation from `allowedModels`, which IS
 * operator-configurable — a model id is routed to a provider at runtime; a
 * runner id must map to a binary the host already has.)
 */
export const SUPPORTED_RUNNERS = ['claude-sdk', 'aisdk'] as const;

function loadAllowedModelsFromEnv(): readonly string[] | null {
  const raw = process.env.AX_AGENT_MODELS_ALLOWED;
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  const parts = raw.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
  return parts.length === 0 ? null : parts;
}

/**
 * Fail fast on an allow-list entry that isn't a `provider/model-id` ref.
 * A bare id can never be routed (design §6 removed the implicit
 * "no slash means anthropic" fallback), so an agent that selected it would
 * fail every turn. Better to refuse to boot with a message naming the value.
 */
function assertModelRefs(models: readonly string[], source: string): void {
  for (const model of models) {
    if (!isModelRef(model)) {
      throw new PluginError({
        code: 'invalid-payload',
        plugin: PLUGIN_NAME,
        message:
          `allowed model '${model}' (from ${source}) must be a ` +
          `'provider/model-id' ref, e.g. 'anthropic/claude-sonnet-4-6'`,
      });
    }
  }
}

export function resolveAllowedModels(
  configured: readonly string[] | undefined,
): readonly string[] {
  if (configured !== undefined && configured.length > 0) {
    assertModelRefs(configured, 'AgentsConfig.allowedModels');
    return configured;
  }
  const fromEnv = loadAllowedModelsFromEnv();
  if (fromEnv !== null) {
    assertModelRefs(fromEnv, 'AX_AGENT_MODELS_ALLOWED');
    return fromEnv;
  }
  return DEFAULT_ALLOWED_MODELS;
}

interface ValidationContext {
  allowedModels: readonly string[];
  /** The agent's stored model, for a runner-only update. Absent on create. */
  currentModel?: string;
}

function invalid(message: string): PluginError {
  return new PluginError({
    code: 'invalid-payload',
    plugin: PLUGIN_NAME,
    message,
  });
}

/**
 * Characters that let a display name rewrite the surface it is drawn on.
 *
 * TASK-558. Since TASK-257 an agent's displayName is drawn for OTHER users
 * (the workspace rail, team views), so one user can plant a name that renders
 * misleadingly for another. A lone U+202E reverses the visual order of
 * everything after it (Trojan source, CVE-2021-42574); an unterminated isolate
 * leaks that reordering into whatever the renderer draws next; zero-width
 * characters make two different names look identical. C0/C1 controls (TAB and
 * LF included) have no business in a one-line label either.
 *
 * Not a local copy: it IS `REWRITES_THE_SURFACE` from `@ax/core/surface-text`,
 * the one class every surface fence in the repo shares (TASK-562). That
 * module's header lists what is in it and why; widen it there, never here.
 * Non-global, so the `.test()` below carries no `lastIndex` between calls.
 */
export const DISPLAY_NAME_FORBIDDEN: RegExp = REWRITES_THE_SURFACE;

export const DISPLAY_NAME_FORBIDDEN_MESSAGE =
  'displayName must not contain invisible or text-direction control characters';

/**
 * What a stored name reads as when nothing legible survives the read fence.
 * It passes the write door, so an owner who opens the edit form and saves
 * gets a valid row back.
 */
export const DISPLAY_NAME_FALLBACK = 'Untitled agent';

/**
 * The read-side fence, for rows written before the write door refused these
 * characters. Same class as `DISPLAY_NAME_FORBIDDEN`; each run becomes one
 * space (so a name that leaned on a control to separate two words still reads
 * as two words), whitespace collapses, and the ends are trimmed. The stored
 * row is not rewritten — this is display-safety, not a migration; the next
 * save through the write door makes the row itself clean.
 *
 * Applied in `rowToAgent`, the single place every store read path funnels
 * through, so every reader of `agents:resolve` / `agents:list` gets it — not
 * one renderer that has to remember.
 */
export function fenceStoredDisplayName(value: string): string {
  const fenced = replaceSurfaceRewriters(value)
    .replace(/\s+/g, ' ')
    .trim();
  return fenced.length === 0 ? DISPLAY_NAME_FALLBACK : fenced;
}

function validateDisplayName(value: unknown): string {
  if (typeof value !== 'string') {
    throw invalid('displayName must be a string');
  }
  if (value.length < DISPLAY_NAME_MIN || value.length > DISPLAY_NAME_MAX) {
    throw invalid(
      `displayName must be ${DISPLAY_NAME_MIN}-${DISPLAY_NAME_MAX} chars`,
    );
  }
  if (value !== value.trim()) {
    throw invalid('displayName must not have leading or trailing whitespace');
  }
  // Reject, not strip (TASK-558): silently rewriting the name an owner typed
  // would save something they did not choose, and they would only find out by
  // reading it back. A 400 names the problem at the moment it can be fixed.
  if (DISPLAY_NAME_FORBIDDEN.test(value)) {
    throw invalid(DISPLAY_NAME_FORBIDDEN_MESSAGE);
  }
  return value;
}

function validateAllowedTools(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw invalid('allowedTools must be an array');
  }
  if (value.length > ALLOWED_TOOLS_MAX) {
    throw invalid(`allowedTools must have at most ${ALLOWED_TOOLS_MAX} entries`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') {
      throw invalid('allowedTools entries must be strings');
    }
    if (!TOOL_NAME_RE.test(entry)) {
      throw invalid(
        `allowedTools entry '${entry}' must match ${TOOL_NAME_RE.source}`,
      );
    }
    if (seen.has(entry)) {
      throw invalid(`allowedTools entry '${entry}' duplicated`);
    }
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

function validateMcpConfigIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw invalid('mcpConfigIds must be an array');
  }
  if (value.length > MCP_CONFIG_IDS_MAX) {
    throw invalid(`mcpConfigIds must have at most ${MCP_CONFIG_IDS_MAX} entries`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') {
      throw invalid('mcpConfigIds entries must be strings');
    }
    if (!MCP_ID_RE.test(entry)) {
      throw invalid(
        `mcpConfigIds entry '${entry}' must match ${MCP_ID_RE.source}`,
      );
    }
    if (seen.has(entry)) {
      throw invalid(`mcpConfigIds entry '${entry}' duplicated`);
    }
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

// TASK-107 — connector-id grammar, re-declared per I2 (no @ax/connectors import).
// MUST stay in lockstep with @ax/connectors store.ts `ID_RE` / `ID_MAX`; the
// attach store only references a connector id, never interprets it. A bad shape
// is a LOUD reject at the write boundary (a dangling-but-well-formed id is fine
// — it simply never resolves at session open).
const CONNECTOR_ID_RE = /^[a-z0-9][a-z0-9_-]*$/;
const CONNECTOR_ID_MAX = 128;
const CONNECTOR_ATTACHMENTS_MAX = 50;
// TASK-739 — exclusions hide legacy-owned connectors (TASK-808 retired connector
// defaults; an old exclusion of one is kept and simply matches nothing — the
// boot-time conversion skips an agent that excluded the default). Bounded so a
// caller can't grow the row without limit.
const CONNECTOR_EXCLUSIONS_MAX = 100;

/**
 * TASK-739 — validate ONE connector id (the attach / detach hooks — the only
 * write path for connector_attachments). Checks the connector-id slug grammar
 * above; returns the id unchanged.
 */
export function validateConnectorId(value: unknown): string {
  if (typeof value !== 'string') {
    throw invalid('connectorId must be a string');
  }
  if (value.length === 0 || value.length > CONNECTOR_ID_MAX) {
    throw invalid(`connectorId must be 1-${CONNECTOR_ID_MAX} chars`);
  }
  if (!CONNECTOR_ID_RE.test(value)) {
    throw invalid(`connectorId '${value}' must match ${CONNECTOR_ID_RE.source}`);
  }
  return value;
}

function validateModel(value: unknown, allowed: readonly string[]): string {
  if (typeof value !== 'string') {
    throw invalid('model must be a string');
  }
  if (!allowed.includes(value)) {
    throw invalid(`model '${value}' is not in the allow-list`);
  }
  return value;
}

/**
 * Mirrors `validateModel` — same error shape, same `not in the allow-list`
 * message — but checks the CODE-owned `SUPPORTED_RUNNERS` rather than an
 * operator-supplied list (see the SUPPORTED_RUNNERS comment for why).
 */
function validateRunner(value: unknown, allowed: readonly string[]): RunnerId {
  if (typeof value !== 'string') {
    throw invalid('runner must be a string');
  }
  if (!allowed.includes(value)) {
    throw invalid(`runner '${value}' is not in the allow-list`);
  }
  return value as RunnerId;
}

/**
 * Which runner can run this model. The `claude-sdk` runner only talks to
 * Anthropic (it throws on any other provider), so Anthropic models use it and
 * everything else uses `aisdk`. Callers pass a valid `provider/model-id` ref.
 */
export function runnerForModel(ref: string): RunnerId {
  return parseModelRef(ref).provider === 'anthropic' ? 'claude-sdk' : 'aisdk';
}

function assertRunnerCanRun(runner: RunnerId, model: string): void {
  if (runner === 'claude-sdk' && runnerForModel(model) !== 'claude-sdk') {
    throw invalid(
      `runner 'claude-sdk' can only run Anthropic models; '${model}' needs runner 'aisdk'`,
    );
  }
}

function validateVisibility(value: unknown): 'personal' | 'team' {
  if (value !== 'personal' && value !== 'team') {
    throw invalid("visibility must be 'personal' or 'team'");
  }
  return value;
}

function validateTeamId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw invalid('teamId must be a 1-128 char string');
  }
  return value;
}

const MINUTES_MAX = 1440;

function validateMinutes(value: unknown, field: string): number | null {
  if (value === null) return null;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MINUTES_MAX
  ) {
    throw invalid(`${field} must be a whole number of minutes from 1 to ${MINUTES_MAX}`);
  }
  return value;
}

function validatePair(value: unknown, field: string): { request: number; limit: number } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${field} must be an object with request and limit`);
  }
  const v = value as Record<string, unknown>;
  for (const k of Object.keys(v)) {
    if (k !== 'request' && k !== 'limit') throw invalid(`${field} has unknown key '${k}'`);
  }
  const { request, limit } = v;
  for (const [k, n] of [['request', request], ['limit', limit]] as const) {
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) {
      throw invalid(`${field}.${k} must be a positive whole number`);
    }
  }
  if ((request as number) > (limit as number)) {
    throw invalid(`${field}.request must not be above ${field}.limit`);
  }
  return { request: request as number, limit: limit as number };
}

function validateRunnerSize(value: unknown): RunnerSize | null {
  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('runnerSize must be an object');
  }
  const v = value as Record<string, unknown>;
  for (const k of Object.keys(v)) {
    if (k !== 'cpuMillis' && k !== 'memoryMiB') throw invalid(`runnerSize has unknown key '${k}'`);
  }
  const out: RunnerSize = {};
  if (v['cpuMillis'] !== undefined) out.cpuMillis = validatePair(v['cpuMillis'], 'runnerSize.cpuMillis');
  if (v['memoryMiB'] !== undefined) out.memoryMiB = validatePair(v['memoryMiB'], 'runnerSize.memoryMiB');
  return out;
}

interface ValidatedAgentInput {
  displayName: string;
  allowedTools: string[];
  mcpConfigIds: string[];
  model: string;
  runner: RunnerId;
  visibility: 'personal' | 'team';
  teamId: string | null;
  turnLimitMinutes?: number | null;
  idleMinutes?: number | null;
  runnerSize?: RunnerSize | null;
}

export function validateCreateInput(
  input: AgentInput,
  vctx: ValidationContext,
): ValidatedAgentInput {
  const visibility = validateVisibility(input.visibility);
  const teamId = visibility === 'team' ? validateTeamId(input.teamId) : null;
  if (visibility === 'personal' && input.teamId !== undefined) {
    throw invalid('teamId must not be set for personal agents');
  }
  const model = validateModel(input.model, vctx.allowedModels);
  const runner =
    input.runner === undefined
      ? runnerForModel(model)
      : validateRunner(input.runner, SUPPORTED_RUNNERS);
  assertRunnerCanRun(runner, model);
  return {
    displayName: validateDisplayName(input.displayName),
    allowedTools: validateAllowedTools(input.allowedTools),
    mcpConfigIds: validateMcpConfigIds(input.mcpConfigIds),
    model,
    runner,
    visibility,
    teamId,
    turnLimitMinutes:
      input.turnLimitMinutes === undefined ? null : validateMinutes(input.turnLimitMinutes, 'turnLimitMinutes'),
    idleMinutes:
      input.idleMinutes === undefined ? null : validateMinutes(input.idleMinutes, 'idleMinutes'),
    runnerSize: input.runnerSize === undefined ? null : validateRunnerSize(input.runnerSize),
  };
}

/**
 * Partial-update validator. Only the keys the caller actually supplied
 * are validated — `undefined` means "leave alone". Visibility / teamId
 * cannot be changed via update (Invariant I10-adjacent: changing
 * ownership type forces a new agent so workspace + ACL invariants stay
 * crisp). Callers should `agents:delete` + `agents:create` instead.
 */
export function validateUpdatePatch(
  patch: Partial<AgentInput>,
  vctx: ValidationContext,
): Partial<ValidatedAgentInput> {
  if (patch.visibility !== undefined) {
    throw invalid('visibility cannot be changed via update — recreate the agent');
  }
  if (patch.teamId !== undefined) {
    throw invalid('teamId cannot be changed via update — recreate the agent');
  }
  const out: Partial<ValidatedAgentInput> = {};
  if (patch.displayName !== undefined) {
    out.displayName = validateDisplayName(patch.displayName);
  }
  if (patch.allowedTools !== undefined) {
    out.allowedTools = validateAllowedTools(patch.allowedTools);
  }
  if (patch.mcpConfigIds !== undefined) {
    out.mcpConfigIds = validateMcpConfigIds(patch.mcpConfigIds);
  }
  if (patch.model !== undefined) {
    out.model = validateModel(patch.model, vctx.allowedModels);
    // A new model brings its own runner unless the caller named one.
    out.runner =
      patch.runner === undefined
        ? runnerForModel(out.model)
        : validateRunner(patch.runner, SUPPORTED_RUNNERS);
    assertRunnerCanRun(out.runner, out.model);
  } else if (patch.runner !== undefined) {
    out.runner = validateRunner(patch.runner, SUPPORTED_RUNNERS);
    if (vctx.currentModel !== undefined) assertRunnerCanRun(out.runner, vctx.currentModel);
  }
  if (patch.turnLimitMinutes !== undefined) {
    out.turnLimitMinutes = validateMinutes(patch.turnLimitMinutes, 'turnLimitMinutes');
  }
  if (patch.idleMinutes !== undefined) {
    out.idleMinutes = validateMinutes(patch.idleMinutes, 'idleMinutes');
  }
  if (patch.runnerSize !== undefined) out.runnerSize = validateRunnerSize(patch.runnerSize);
  return out;
}

// ---------------------------------------------------------------------------
// Persistence
//
// We use crypto.randomBytes-derived ids prefixed `agt_` rather than pulling
// a `ulid` dep. 16 bytes of randomness (128 bits) is collision-free for
// our scale and matches the auth plugin's `usr_` minting. The DB stores
// the id verbatim — no regex constraint at the row level (over-
// constraining; future schema migrations may want different shapes).
// ---------------------------------------------------------------------------

export function mintAgentId(): string {
  return `agt_${randomBytes(16).toString('base64url')}`;
}

// Validate that every value in a record is a non-empty string. Used to
// narrow JSONB-decoded `credentialBindings` shapes before trusting them
// in attachment-resolution. Array values must NOT pass (Array.isArray
// short-circuits) — `typeof [] === 'object'` is true and we don't want
// `{SLOT: ['a', 'b']}` slipping through.
function isStringRecord(value: unknown): value is Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  for (const v of Object.values(value)) {
    if (typeof v !== 'string' || v.length === 0) return false;
  }
  return true;
}

function rowToAgent(row: AgentsRow): Agent {
  // JSONB columns return parsed JS values from `pg`'s default casts —
  // narrow them defensively. A row that fails this cast is corrupt.
  const allowedTools = row.allowed_tools;
  const mcpConfigIds = row.mcp_config_ids;
  if (
    !Array.isArray(allowedTools) ||
    !allowedTools.every((s) => typeof s === 'string')
  ) {
    throw new PluginError({
      code: 'corrupt-row',
      plugin: PLUGIN_NAME,
      message: `agents_v1_agents.${row.agent_id} has invalid allowed_tools JSONB`,
    });
  }
  if (
    !Array.isArray(mcpConfigIds) ||
    !mcpConfigIds.every((s) => typeof s === 'string')
  ) {
    throw new PluginError({
      code: 'corrupt-row',
      plugin: PLUGIN_NAME,
      message: `agents_v1_agents.${row.agent_id} has invalid mcp_config_ids JSONB`,
    });
  }
  if (row.owner_type !== 'user' && row.owner_type !== 'team') {
    throw new PluginError({
      code: 'corrupt-row',
      plugin: PLUGIN_NAME,
      message: `agents_v1_agents.${row.agent_id} has invalid owner_type`,
    });
  }
  if (row.visibility !== 'personal' && row.visibility !== 'team') {
    throw new PluginError({
      code: 'corrupt-row',
      plugin: PLUGIN_NAME,
      message: `agents_v1_agents.${row.agent_id} has invalid visibility`,
    });
  }
  // Same posture as owner_type / visibility: the column is a domain enum, so
  // a value outside `RunnerId` is a corrupt row, NOT a new runner. Failing
  // loudly here beats handing the orchestrator an id it has no binary for.
  if (row.runner !== 'claude-sdk' && row.runner !== 'aisdk') {
    throw new PluginError({
      code: 'corrupt-row',
      plugin: PLUGIN_NAME,
      message: `agents_v1_agents.${row.agent_id} has invalid runner '${row.runner}'`,
    });
  }
  // TASK-1246 — who can use a personal agent besides its owners. Same posture
  // as `runner`: a value outside AUDIENCE_KINDS (or none, from a RETURNING list
  // that forgot the column) is a corrupt row, never a new audience. Failing
  // loudly here is what keeps an unknown audience from admitting anyone. A team
  // agent has no audience (its column keeps the unread default): its members
  // use it, so it is always shared.
  let sharing: { audience?: AudienceKind; shared: boolean } = { shared: true };
  if (row.owner_type === 'user') {
    if (!(AUDIENCE_KINDS as readonly string[]).includes(row.audience)) {
      throw new PluginError({
        code: 'corrupt-row',
        plugin: PLUGIN_NAME,
        message: `agents_v1_agents.${row.agent_id} has invalid audience '${String(row.audience)}'`,
      });
    }
    const audience = row.audience as AudienceKind;
    sharing = { audience, shared: audience !== 'just-me' };
  }
  const skillAttachmentsRaw = row.skill_attachments;
  if (
    !Array.isArray(skillAttachmentsRaw) ||
    !skillAttachmentsRaw.every(
      (e) =>
        e !== null &&
        typeof e === 'object' &&
        !Array.isArray(e) &&
        typeof (e as Record<string, unknown>)['skillId'] === 'string' &&
        isStringRecord((e as Record<string, unknown>)['credentialBindings']),
    )
  ) {
    throw new PluginError({
      code: 'corrupt-row',
      plugin: PLUGIN_NAME,
      message: `agents_v1_agents.${row.agent_id} has invalid skill_attachments JSONB`,
    });
  }
  const skillAttachments = skillAttachmentsRaw as SkillAttachment[];
  // TASK-107 — connector attachments are a plain string[] of connector ids.
  // A row predating the column is impossible (NOT NULL DEFAULT '[]'), but a
  // corrupt JSONB (non-array / non-string entries) is a LOUD reject, mirroring
  // the skill_attachments / mcp_config_ids guards above.
  const connectorAttachmentsRaw = row.connector_attachments;
  if (
    !Array.isArray(connectorAttachmentsRaw) ||
    !connectorAttachmentsRaw.every((s) => typeof s === 'string')
  ) {
    throw new PluginError({
      code: 'corrupt-row',
      plugin: PLUGIN_NAME,
      message: `agents_v1_agents.${row.agent_id} has invalid connector_attachments JSONB`,
    });
  }
  const connectorAttachments = connectorAttachmentsRaw as string[];
  // TASK-739 — same posture for connector_exclusions.
  const connectorExclusionsRaw = row.connector_exclusions;
  if (
    !Array.isArray(connectorExclusionsRaw) ||
    !connectorExclusionsRaw.every((s) => typeof s === 'string')
  ) {
    throw new PluginError({
      code: 'corrupt-row',
      plugin: PLUGIN_NAME,
      message: `agents_v1_agents.${row.agent_id} has invalid connector_exclusions JSONB`,
    });
  }
  const connectorExclusions = connectorExclusionsRaw as string[];
  // Nullable settings: NULL (every pre-existing row) reads as null. Caps are
  // applied where the values are used, never refused here.
  let runnerSize: RunnerSize | null = null;
  if (row.runner_size !== null && row.runner_size !== undefined) {
    try {
      runnerSize = validateRunnerSize(row.runner_size);
    } catch {
      throw new PluginError({
        code: 'corrupt-row',
        plugin: PLUGIN_NAME,
        message: `agents_v1_agents.${row.agent_id} has invalid runner_size JSONB`,
      });
    }
  }
  return {
    id: row.agent_id,
    ownerId: row.owner_id,
    ownerType: row.owner_type,
    visibility: row.visibility,
    ...sharing,
    // Fenced on read for rows that predate the TASK-558 write door.
    displayName: fenceStoredDisplayName(row.display_name),
    allowedTools,
    mcpConfigIds,
    model: row.model,
    runner: row.runner,
    skillAttachments,
    connectorAttachments,
    connectorExclusions,
    turnLimitMinutes: row.turn_limit_minutes ?? null,
    idleMinutes: row.idle_minutes ?? null,
    runnerSize,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface AgentStoreCreateArgs {
  /**
   * The creator (a personal agent) or the team. TASK-1246: a personal agent's
   * creator is also written as its first owner, on the same executor as the
   * agent row (the caller's `tx`, else a transaction of our own).
   */
  ownerId: string;
  ownerType: 'user' | 'team';
  validated: ValidatedAgentInput;
  tx?: Transaction<unknown>;
  /**
   * TASK-989 — start a first-run setup: the agent's identity row is written
   * with `bootstrap = 'pending'` on the SAME executor as the agent row (the
   * caller's `tx`, else a transaction of our own), so the two commit or roll
   * back together. Absent: no identity row (the agent reads as `none`).
   */
  bootstrap?: 'pending';
}

export interface ConnectorEditResult {
  agent: Agent;
  changed: boolean;
}

export interface AgentStore {
  /**
   * How many agents use each of `models`, across ALL owners (counts only, no
   * identities). Models with no agent are omitted; result is ordered by model.
   * Admin-only caller (the model-policy save confirmation), not ACL-scoped.
   */
  countByModel(models: readonly string[]): Promise<Array<{ model: string; agentCount: number }>>;
  getById(agentId: string): Promise<Agent | null>;
  /**
   * TASK-1246 — the agents `scope.userId` can use (`reachableAgents`, the SQL
   * mirror of `checkAccess`), newest first, each with `isOwner` for that user
   * (always false on a team agent).
   */
  listReachable(scope: ReachableScope): Promise<Agent[]>;
  create(args: AgentStoreCreateArgs): Promise<Agent>;
  /**
   * Apply a validated patch. Returns the updated row. Caller MUST have
   * already verified ACL on the existing row.
   */
  update(agentId: string, patch: Partial<ValidatedAgentInput>): Promise<Agent>;
  /**
   * Idempotent — no row → returns false. ONE transaction: the agent row is
   * locked first, then its sharing rows (owners and list members, TASK-1246),
   * its identity row (TASK-989) and the agent row are deleted together.
   */
  deleteById(agentId: string): Promise<boolean>;
  /**
   * Lookup by opaque webhook token. Returns null on miss (no oracle —
   * the caller maps null to 404).
   */
  getByWebhookToken(token: string): Promise<Agent | null>;
  /**
   * Returns the raw `webhook_token` column value for an agent. Returns
   * null when no token has been set yet. Used internally by the plugin
   * to implement `agents:ensure-webhook-token` without surfacing the
   * token on the public `Agent` DTO.
   */
  getWebhookToken(agentId: string): Promise<string | null>;
  /**
   * Atomic write of `webhook_token`. Throws `PluginError` with code
   * `not-found` when no row matched. The UNIQUE partial index prevents
   * collisions across agents — concurrent rotations onto the same
   * token surface as a constraint error from the driver.
   */
  setWebhookToken(agentId: string, token: string): Promise<void>;
  /**
   * Returns true if at least one agent row has an entry in
   * skill_attachments[] whose skillId matches the given skillId.
   * Used by the skill-delete-guard in @ax/skills to prevent removing
   * a skill that an agent is currently relying on.
   */
  anyAttachedToSkill(skillId: string): Promise<boolean>;
  /**
   * Replace the skill_attachments array wholesale for an agent. The caller
   * (agents:set-skill-attachments) is responsible for pre-validating the
   * attachments with validateNewAttachments before calling this method.
   * Throws PluginError(not-found) when the agent row doesn't exist.
   */
  setSkillAttachments(agentId: string, attachments: SkillAttachment[]): Promise<Agent>;
  /**
   * TASK-739 — attach ONE connector: append to connector_attachments if absent
   * (max 50 → invalid-payload) and drop it from connector_exclusions. ONE
   * transaction holding the row lock (`SELECT … FOR UPDATE`), so concurrent
   * attach / detach calls on the same agent serialize instead of losing a
   * write. `changed` is whether either array changed. Throws not-found.
   * The caller pre-validates the id (validateConnectorId) and the ACL —
   * clearing an exclusion is only reachable by someone who may create one
   * (TASK-798's owner-or-admin check in the hook).
   */
  attachConnector(agentId: string, connectorId: string): Promise<ConnectorEditResult>;
  /**
   * `attachConnector` for a one-time move ({@link runMove}), which leaves alone
   * what people decided: nothing marked as removed on this agent (`excluded`),
   * and nothing removed since an earlier try of the same move (`removed`). Same
   * lock, same errors.
   */
  attachConnectorInMove(
    move: string,
    agentId: string,
    connectorId: string,
  ): Promise<'attached' | 'present' | 'excluded' | 'removed'>;
  /**
   * Run a one-time move of old data, unless it is done or another host is at it.
   * `run` answers whether it finished: only then is it marked done. The lock is
   * tried, never waited for, so a second host starts without delay. It is there
   * to save work, not for safety: a lost connection drops it mid-move, so every
   * step `run` takes must stand being repeated.
   */
  runMove(
    move: string,
    run: () => Promise<boolean>,
  ): Promise<'finished' | 'unfinished' | 'done-before' | 'running-elsewhere'>;
  /**
   * TASK-739 — detach ONE connector: drop it from connector_attachments; when
   * `exclude`, also add it to connector_exclusions if absent (max 100 →
   * invalid-payload). Same row-locked transaction + `changed` semantics as
   * attachConnector.
   */
  detachConnector(
    agentId: string,
    connectorId: string,
    exclude: boolean,
  ): Promise<ConnectorEditResult>;
  /**
   * A connector was deleted for good: drop its id from EVERY agent's
   * connector_attachments and connector_exclusions. ONE UPDATE statement
   * touching only rows that contain the id, so it is atomic, and it takes the
   * same row lock the per-agent attach / detach path takes (an UPDATE locks each row it changes): a
   * concurrent edit either runs first (and this sees its result) or waits for
   * this and then re-reads. `agents` is how many rows changed.
   */
  removeConnectorEverywhere(connectorId: string): Promise<{ agents: number }>;
  /**
   * Every distinct connector id named by any agent's attachments or exclusions
   * (the boot sweep's input).
   */
  listReferencedConnectorIds(): Promise<string[]>;
  /**
   * Read-only enumeration of every agent id. Used by callers that need to
   * iterate the agent set without paying for full row hydration — e.g.,
   * the @ax/routines tick loop's lazy materialization of default rows. No
   * ACL filtering: the caller is a trusted background loop, not a user
   * request. Visibility / ownership filtering belongs in listReachable.
   */
  listAllIds(): Promise<string[]>;
  /**
   * Full hydration of EVERY agent row. A background, no-ACL enumeration (same
   * trust posture as listAllIds — the caller is a boot-time loop, not a user
   * request).
   */
  listAll(): Promise<Agent[]>;
  /**
   * Personal-agent (owner_type='user') ids paired with their owner user
   * ids. Backs `agents:list-personal-owners` — same trust posture as
   * listAllIds (background-loop caller, no ACL). Excludes team agents.
   */
  listPersonalAgentOwners(): Promise<Array<{ agentId: string; ownerUserId: string }>>;
}

/** The agent row's INSERT, on whichever executor `create` hands it. */
async function insertAgentRow(
  exec: Kysely<AgentsDatabase>,
  id: string,
  now: Date,
  ownerId: string,
  ownerType: 'user' | 'team',
  validated: ValidatedAgentInput,
): Promise<Agent> {
  const row = await exec
    .insertInto('agents_v1_agents')
    .values({
      agent_id: id,
      owner_id: ownerId,
      owner_type: ownerType,
      visibility: validated.visibility,
      display_name: validated.displayName,
      // Kysely's pg dialect serializes JSONB on the way down; pass the
      // arrays directly. (Verified vs. session-postgres patterns.)
      allowed_tools: JSON.stringify(validated.allowedTools) as unknown,
      mcp_config_ids: JSON.stringify(validated.mcpConfigIds) as unknown,
      model: validated.model,
      runner: validated.runner,
      skill_attachments: JSON.stringify([]) as unknown,
      connector_attachments: JSON.stringify([]) as unknown,
      connector_exclusions: JSON.stringify([]) as unknown,
      turn_limit_minutes: validated.turnLimitMinutes ?? null,
      idle_minutes: validated.idleMinutes ?? null,
      runner_size:
        validated.runnerSize == null ? null : (JSON.stringify(validated.runnerSize) as unknown),
      created_at: now,
      updated_at: now,
    } as never)
    .returning([
      'agent_id',
      'owner_id',
      'owner_type',
      'visibility',
      'display_name',
      'allowed_tools',
      'mcp_config_ids',
      'model',
      'runner',
      'webhook_token',
      'skill_attachments',
      'connector_attachments',
      'connector_exclusions',
      'turn_limit_minutes',
      'idle_minutes',
      'runner_size',
      'audience',
      'created_at',
      'updated_at',
    ])
    .executeTakeFirstOrThrow();
  return rowToAgent(row as AgentsRow);
}

export function createAgentStore(db: Kysely<AgentsDatabase>): AgentStore {
  return {
    async getById(agentId) {
      const row = await db
        .selectFrom('agents_v1_agents')
        .selectAll('agents_v1_agents')
        .where('agent_id', '=', agentId)
        .executeTakeFirst();
      return row === undefined ? null : rowToAgent(row);
    },

    async listReachable(scope) {
      const rows = await reachableAgents(db, scope)
        .orderBy('agents_v1_agents.created_at', 'desc')
        .execute();
      return rows.map((row) => {
        const agent = rowToAgent(row);
        // An owner is a personal agent's idea: a team agent has none.
        return { ...agent, isOwner: agent.ownerType === 'user' && row.is_owner === true };
      });
    },

    async create({ ownerId, ownerType, validated, tx, bootstrap }) {
      const id = mintAgentId();
      const now = new Date();
      const insert = async (exec: Kysely<AgentsDatabase>): Promise<Agent> => {
        const agent = await insertAgentRow(exec, id, now, ownerId, ownerType, validated);
        // TASK-1246 — a personal agent's creator is its first owner, written
        // with the agent row so the agent never exists without one. A team
        // agent has no owner rows in phase 1.
        if (ownerType === 'user') {
          await exec
            .insertInto('agents_v1_owners')
            .values({ agent_id: id, user_id: ownerId })
            .execute();
        }
        if (bootstrap === 'pending') {
          await exec
            .insertInto('agents_v1_identity')
            .values({ agent_id: id, bootstrap: 'pending' })
            .execute();
        }
        return agent;
      };
      if (tx !== undefined) return insert(tx as unknown as Kysely<AgentsDatabase>);
      // Rows that must land together get a transaction of their own; a lone
      // team agent row needs none. A personal agent is always two rows.
      if (ownerType === 'user' || bootstrap === 'pending') {
        return db.transaction().execute((trx) => insert(trx));
      }
      return insert(db);
    },

    async update(agentId, patch) {
      const now = new Date();
      const setClause: Record<string, unknown> = { updated_at: now };
      if (patch.displayName !== undefined) setClause.display_name = patch.displayName;
      if (patch.allowedTools !== undefined) {
        setClause.allowed_tools = JSON.stringify(patch.allowedTools);
      }
      if (patch.mcpConfigIds !== undefined) {
        setClause.mcp_config_ids = JSON.stringify(patch.mcpConfigIds);
      }
      if (patch.model !== undefined) setClause.model = patch.model;
      if (patch.runner !== undefined) setClause.runner = patch.runner;
      if (patch.turnLimitMinutes !== undefined) setClause.turn_limit_minutes = patch.turnLimitMinutes;
      if (patch.idleMinutes !== undefined) setClause.idle_minutes = patch.idleMinutes;
      if (patch.runnerSize !== undefined) {
        setClause.runner_size =
          patch.runnerSize === null ? null : JSON.stringify(patch.runnerSize);
      }

      const row = await db
        .updateTable('agents_v1_agents')
        .set(setClause as never)
        .where('agent_id', '=', agentId)
        .returning([
          'agent_id',
          'owner_id',
          'owner_type',
          'visibility',
          'display_name',
          'allowed_tools',
          'mcp_config_ids',
          'model',
          'runner',
          'webhook_token',
          'skill_attachments',
          'connector_attachments',
          'connector_exclusions',
          'turn_limit_minutes',
          'idle_minutes',
          'runner_size',
          'audience',
          'created_at',
          'updated_at',
        ])
        .executeTakeFirst();
      if (row === undefined) {
        throw new PluginError({
          code: 'not-found',
          plugin: PLUGIN_NAME,
          message: `agent '${agentId}' not found`,
        });
      }
      return rowToAgent(row as AgentsRow);
    },

    async deleteById(agentId) {
      return db.transaction().execute(async (trx) => {
        // Lock the agent row FIRST: an identity write holds KEY SHARE on it
        // for its whole transaction (identity/store.ts), so it either commits
        // before this lock is granted (and its row is deleted below) or waits
        // until this commits and then finds no agent. No orphan either way.
        await trx
          .selectFrom('agents_v1_agents')
          .select('agent_id')
          .where('agent_id', '=', agentId)
          .forUpdate()
          .execute();
        // TASK-1246 — its sharing rows go with it. The sharing writes take the
        // same lock first (sharing/store.ts), so none can land after this.
        await trx
          .deleteFrom('agents_v1_audience_members')
          .where('agent_id', '=', agentId)
          .execute();
        await trx.deleteFrom('agents_v1_owners').where('agent_id', '=', agentId).execute();
        await trx.deleteFrom('agents_v1_identity').where('agent_id', '=', agentId).execute();
        const result = await trx
          .deleteFrom('agents_v1_agents')
          .where('agent_id', '=', agentId)
          .executeTakeFirst();
        // postgres returns BigInt for numAffectedRows; coerce to number for the
        // boolean check.
        return Number(result.numDeletedRows ?? 0n) > 0;
      });
    },

    async getByWebhookToken(token) {
      const row = await db
        .selectFrom('agents_v1_agents')
        .selectAll('agents_v1_agents')
        .where('webhook_token', '=', token)
        .executeTakeFirst();
      return row === undefined ? null : rowToAgent(row);
    },

    async getWebhookToken(agentId) {
      const row = await db
        .selectFrom('agents_v1_agents')
        .select(['webhook_token'])
        .where('agent_id', '=', agentId)
        .executeTakeFirst();
      return row === undefined ? null : (row.webhook_token ?? null);
    },

    async setWebhookToken(agentId, token) {
      const result = await db
        .updateTable('agents_v1_agents')
        .set({ webhook_token: token, updated_at: new Date() } as never)
        .where('agent_id', '=', agentId)
        .executeTakeFirst();
      const affected = Number(result.numUpdatedRows ?? 0n);
      if (affected === 0) {
        throw new PluginError({
          code: 'not-found',
          plugin: PLUGIN_NAME,
          message: `agent '${agentId}' not found`,
        });
      }
    },

    async anyAttachedToSkill(skillId) {
      // JSONB containment: skill_attachments array contains an object with
      // the given skillId. Returns on the first match (LIMIT 1).
      const row = await db
        .selectFrom('agents_v1_agents')
        .select(sql<number>`1`.as('one'))
        .where(sql<boolean>`skill_attachments @> ${JSON.stringify([{ skillId }])}::jsonb`)
        .limit(1)
        .executeTakeFirst();
      return Boolean(row);
    },

    async removeConnectorEverywhere(connectorId) {
      const idArr = sql`jsonb_build_array(${connectorId}::text)`;
      const without = (col: ReturnType<typeof sql.ref>) =>
        sql`COALESCE((SELECT jsonb_agg(e.v ORDER BY e.n) FROM jsonb_array_elements(${col}) WITH ORDINALITY AS e(v, n) WHERE e.v <> to_jsonb(${connectorId}::text)), '[]'::jsonb)`;
      const res = await sql`
        UPDATE agents_v1_agents
        SET connector_attachments = ${without(sql.ref('connector_attachments'))},
            connector_exclusions = ${without(sql.ref('connector_exclusions'))},
            updated_at = now()
        WHERE connector_attachments @> ${idArr} OR connector_exclusions @> ${idArr}
      `.execute(db);
      return { agents: Number(res.numAffectedRows ?? 0) };
    },

    async listReferencedConnectorIds() {
      const res = await sql<{ id: string }>`
        SELECT DISTINCT v AS id FROM (
          SELECT jsonb_array_elements_text(connector_attachments) AS v FROM agents_v1_agents
          UNION ALL
          SELECT jsonb_array_elements_text(connector_exclusions) AS v FROM agents_v1_agents
        ) t ORDER BY id
      `.execute(db);
      return res.rows.map((r) => r.id);
    },

    async listAllIds() {
      const rows = await db
        .selectFrom('agents_v1_agents')
        .select(['agent_id'])
        .orderBy('agent_id')
        .execute();
      return rows.map((r) => r.agent_id);
    },

    async listAll() {
      const rows = await db
        .selectFrom('agents_v1_agents')
        .selectAll('agents_v1_agents')
        .orderBy('agent_id')
        .execute();
      return rows.map(rowToAgent);
    },

    async countByModel(models) {
      if (models.length === 0) return [];
      const rows = await db
        .selectFrom('agents_v1_agents')
        .select(['model', sql<string>`count(*)`.as('n')])
        .where('model', 'in', [...models])
        .groupBy('model')
        .orderBy('model')
        .execute();
      return rows.map((r) => ({ model: r.model, agentCount: Number(r.n) }));
    },

    async listPersonalAgentOwners() {
      const rows = await db
        .selectFrom('agents_v1_agents')
        .select(['agent_id', 'owner_id'])
        .where('owner_type', '=', 'user')
        .orderBy('agent_id')
        .execute();
      return rows.map((r) => ({ agentId: r.agent_id, ownerUserId: r.owner_id }));
    },

    async setSkillAttachments(agentId, attachments) {
      const row = await db
        .updateTable('agents_v1_agents')
        .set({
          skill_attachments: JSON.stringify(attachments) as unknown,
          updated_at: new Date(),
        } as never)
        .where('agent_id', '=', agentId)
        .returning([
          'agent_id',
          'owner_id',
          'owner_type',
          'visibility',
          'display_name',
          'allowed_tools',
          'mcp_config_ids',
          'model',
          'runner',
          'webhook_token',
          'skill_attachments',
          'connector_attachments',
          'connector_exclusions',
          'turn_limit_minutes',
          'idle_minutes',
          'runner_size',
          'audience',
          'created_at',
          'updated_at',
        ])
        .executeTakeFirst();
      if (row === undefined) {
        throw new PluginError({
          code: 'not-found',
          plugin: PLUGIN_NAME,
          message: `agent '${agentId}' not found`,
        });
      }
      return rowToAgent(row as AgentsRow);
    },

    async attachConnector(agentId, connectorId) {
      return editConnectorLists(db, agentId, (attachments, exclusions) => ({
        attachments: withConnector(attachments, connectorId),
        exclusions: exclusions.filter((id) => id !== connectorId),
      }));
    },

    async attachConnectorInMove(move, agentId, connectorId) {
      const note = `${move}:${agentId}:${connectorId}`;
      let outcome: 'attached' | 'present' | 'excluded' | 'removed' = 'attached';
      await editConnectorLists(db, agentId, async (attachments, exclusions, trx) => {
        const unchanged = { attachments, exclusions };
        if (exclusions.includes(connectorId)) {
          outcome = 'excluded';
          return unchanged;
        }
        const { numInsertedOrUpdatedRows } = await trx
          .insertInto('agents_v1_moves')
          .values({ name: note, done_at: new Date() })
          .onConflict((oc) => oc.column('name').doNothing())
          .executeTakeFirstOrThrow();
        if (attachments.includes(connectorId)) {
          outcome = 'present';
          return unchanged;
        }
        if (numInsertedOrUpdatedRows !== 1n) {
          outcome = 'removed';
          return unchanged;
        }
        return { attachments: withConnector(attachments, connectorId), exclusions };
      });
      return outcome;
    },

    async runMove(move, run) {
      // The lock belongs to one connection, so take and release it on the same
      // one. What `run` does goes through the pool as usual.
      return db.connection().execute(async (conn) => {
        const key = sql`hashtext(${`ax:agents:move:${move}`})`;
        const { rows } = await sql<{ locked: boolean }>`
          SELECT pg_try_advisory_lock(${key}) AS locked
        `.execute(conn);
        if (rows[0]?.locked !== true) return 'running-elsewhere';
        try {
          const done = await conn
            .selectFrom('agents_v1_moves')
            .select('name')
            .where('name', '=', move)
            .executeTakeFirst();
          if (done !== undefined) return 'done-before';
          if (!(await run())) return 'unfinished';
          await conn.transaction().execute(async (trx) => {
            await trx.insertInto('agents_v1_moves').values({ name: move, done_at: new Date() }).execute();
            // The notes attachConnectorInMove made have done their work.
            await trx
              .deleteFrom('agents_v1_moves')
              .where(sql<boolean>`starts_with(name, ${`${move}:`})`)
              .execute();
          });
          return 'finished';
        } finally {
          await sql`SELECT pg_advisory_unlock(${key})`.execute(conn);
        }
      });
    },

    async detachConnector(agentId, connectorId, exclude) {
      return editConnectorLists(db, agentId, (attachments, exclusions) => {
        const nextExclusions =
          exclude && !exclusions.includes(connectorId)
            ? [...exclusions, connectorId]
            : exclusions;
        if (nextExclusions.length > CONNECTOR_EXCLUSIONS_MAX) {
          throw invalid(
            `connectorExclusions must have at most ${CONNECTOR_EXCLUSIONS_MAX} entries`,
          );
        }
        return {
          attachments: attachments.filter((id) => id !== connectorId),
          exclusions: nextExclusions,
        };
      });
    },
  };
}

interface ConnectorLists {
  attachments: string[];
  exclusions: string[];
}

function withConnector(attachments: string[], connectorId: string): string[] {
  if (attachments.includes(connectorId)) return attachments;
  if (attachments.length >= CONNECTOR_ATTACHMENTS_MAX) {
    throw invalid(`connectorAttachments must have at most ${CONNECTOR_ATTACHMENTS_MAX} entries`);
  }
  return [...attachments, connectorId];
}

/**
 * TASK-739 — the one read-modify-write path for the two connector id lists.
 * `SELECT … FOR UPDATE` inside a transaction holds the row lock until commit,
 * so a concurrent edit blocks on the select and then reads THIS edit's result
 * (no lost update). The next arrays are computed in JS by `compute`; the row is
 * only written when something changed.
 */
async function editConnectorLists(
  db: Kysely<AgentsDatabase>,
  agentId: string,
  compute: (
    attachments: string[],
    exclusions: string[],
    trx: Transaction<AgentsDatabase>,
  ) => ConnectorLists | Promise<ConnectorLists>,
): Promise<ConnectorEditResult> {
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom('agents_v1_agents')
      .selectAll('agents_v1_agents')
      .where('agent_id', '=', agentId)
      .forUpdate()
      .executeTakeFirst();
    if (row === undefined) {
      throw new PluginError({
        code: 'not-found',
        plugin: PLUGIN_NAME,
        message: `agent '${agentId}' not found`,
      });
    }
    const current = rowToAgent(row);
    const next = await compute(current.connectorAttachments, current.connectorExclusions, trx);
    const changed =
      !sameList(next.attachments, current.connectorAttachments) ||
      !sameList(next.exclusions, current.connectorExclusions);
    if (!changed) return { agent: current, changed: false };
    const updated = await trx
      .updateTable('agents_v1_agents')
      .set({
        connector_attachments: JSON.stringify(next.attachments) as unknown,
        connector_exclusions: JSON.stringify(next.exclusions) as unknown,
        updated_at: new Date(),
      } as never)
      .where('agent_id', '=', agentId)
      .returningAll()
      .executeTakeFirstOrThrow();
    return { agent: rowToAgent(updated as AgentsRow), changed: true };
  });
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
