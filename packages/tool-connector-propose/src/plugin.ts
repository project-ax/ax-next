import {
  isOutsiderTurn,
  isOwnerlessId,
  makeAgentContext,
  PluginError,
  type AgentContext,
  type Plugin,
  type ToolCall,
  type ToolDescriptor,
} from '@ax/core';
import { CONNECTOR_PROPOSE_DESCRIPTOR, CONNECTOR_PROPOSE_TOOL_NAME } from './descriptor.js';

const PLUGIN_NAME = '@ax/tool-connector-propose';
const EXECUTE_HOOK = `tool:execute:${CONNECTOR_PROPOSE_TOOL_NAME}` as const;

// Re-validated independently at this trust boundary (I2/I5): the tool never
// trusts the model's connectorId/keyMode shape before handing the draft to the
// `connectors:install-authored` hook, which re-validates authoritatively. This is
// a coarse shape gate (a recoverable author error the model can fix), mirroring
// request_capability's SKILL_ID_RE check — NOT the full grammar (the hook owns
// that). The grammar mirror is loose-but-present so a blank/missing id fails here
// with a clear message instead of a generic hook reject.
const CONNECTOR_ID_RE = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const KEY_MODES = new Set(['personal', 'workspace']);

/**
 * Ids @ax/connectors reserves for new connectors (it owns the list; mirrored
 * here like the stdio check below). The hook refuses them too, but its
 * structural rejects all collapse to the generic "draft is invalid" (I9), so
 * the model would not learn that only the id needs to change.
 */
const RESERVED_CONNECTOR_IDS: ReadonlySet<string> = new Set(['authored', 'directory']);

/** Model-visible reject for a reserved id. Fixed text; never echoes input. */
const RESERVED_ID_REJECT_MESSAGE = 'That id is reserved — pick a different connectorId.';

/** Model-visible reject for a stdio MCP server spec. Fixed text; never echoes input. */
const STDIO_REJECT_MESSAGE =
  'local (stdio) MCP servers are not supported — propose a remote server with transport "http" and a url';

// The mechanism-agnostic flat draft args the model proposes. Backing-mechanism
// vocabulary (transport/url) stays INSIDE each mcpServers spec — never a
// first-class field (design boundary review). Every spec is remote http.
// Forwarded as-is to the hook, which assembles + validates the canonical
// Capabilities.
interface ConnectorProposeInput {
  connectorId: string;
  name: string;
  hosts: string[];
  slots: unknown[];
  packages?: unknown;
  mcpServers?: unknown[];
  usageNote?: string;
  keyMode: string;
}

interface ConnectorProposeOutput {
  connectorId: string;
  // `pending` — a request is waiting for a workspace admin.
  // `active` — a live connector with this id already exists; no request
  // was filed. The person just adds it from the Connectors tab.
  status: 'pending' | 'active';
}

interface ConnectorProposeReply extends ConnectorProposeOutput {
  message: string;
}

/**
 * TASK-1091: the answer to an external turn, where nothing was sent. A RESULT,
 * not a throw: tool.execute-host redacts a thrown message to a generic one
 * (I9), so only a result can tell the model, in words, that nothing was sent.
 * Same shape as @ax/agents' identity tools' refusals. Both runners flag that
 * shape as a failed tool result (`isToolRefusal` in @ax/ipc-protocol).
 */
interface ConnectorProposeRefusal {
  ok: false;
  error: 'not-available';
  message: string;
}

// Fixed, host-written text the model relays. Adds no new trust: it only says
// what the status already means and where the person goes next.
const REPLY_MESSAGES: Record<ConnectorProposeOutput['status'], string> = {
  pending:
    'Sent to your workspace admin for approval. Once they set it up, add it to this agent from the Connectors tab.',
  active: 'This connector already exists. Add it to this agent from the Connectors tab.',
};

/** Fixed text; never echoes input. */
const EXTERNAL_REFUSAL: ConnectorProposeRefusal = {
  ok: false,
  error: 'not-available',
  message:
    "Connector requests can't be made from a conversation with people who don't have access to this agent. Nothing was sent.",
};

// Structural-validation PluginError codes the connectors:install-authored hook
// throws for a malformed draft are all `invalid-*` (invalid-payload from the
// connector-id / name / slot / keyMode validators). These are RECOVERABLE author
// errors — surface a fixed, model-actionable message so the agent re-drafts. We
// never echo the plugin-supplied message (I9: plugin codes/messages are
// forgeable and could carry host-side detail).
function isStructuralRejectCode(code: string): boolean {
  return code.startsWith('invalid-');
}

function rejectInput(message: string): never {
  throw new PluginError({
    code: 'invalid-payload',
    plugin: PLUGIN_NAME,
    hookName: EXECUTE_HOOK,
    message,
  });
}

/**
 * Light shape gate over the untrusted model input. Pulls the (already host-
 * trusted) scope from ctx; the model never supplies (owner, agent). Returns the
 * normalized draft to forward. Deep validation (host grammar, slot shape,
 * capability assembly) is the HOOK's job — this only catches obviously-missing
 * fields so the model gets a clear error instead of a generic hook reject.
 */
function normalizeInput(raw: unknown): ConnectorProposeInput {
  const input = (raw ?? {}) as Record<string, unknown>;

  const connectorId = typeof input.connectorId === 'string' ? input.connectorId.trim() : '';
  if (connectorId.length === 0 || !CONNECTOR_ID_RE.test(connectorId)) {
    rejectInput(
      'connector_propose requires a lowercase "connectorId" matching /^[a-z0-9][a-z0-9_-]*/',
    );
  }
  if (RESERVED_CONNECTOR_IDS.has(connectorId)) {
    rejectInput(RESERVED_ID_REJECT_MESSAGE);
  }

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length === 0) {
    rejectInput('connector_propose requires a non-empty "name"');
  }

  const keyMode = typeof input.keyMode === 'string' ? input.keyMode.trim() : '';
  if (!KEY_MODES.has(keyMode)) {
    rejectInput('connector_propose requires "keyMode" to be "personal" or "workspace"');
  }

  // hosts / slots / packages / mcpServers / usageNote are optional + forwarded
  // as-is for the hook to validate. Coerce only the obvious container shapes so a
  // missing field becomes an empty default rather than a type error downstream.
  const hosts = Array.isArray(input.hosts) ? (input.hosts as string[]) : [];
  const slots = Array.isArray(input.slots) ? (input.slots as unknown[]) : [];

  // Stdio MCP servers were removed 2026-10-04. The hook rejects them too, but
  // its structural rejects all collapse to the generic "draft is invalid" below
  // (I9), so the model would never learn WHICH field to fix. Catch it here with
  // a fixed, host-written message that never echoes the model's input.
  if (
    Array.isArray(input.mcpServers) &&
    input.mcpServers.some(
      (s) => (s as { transport?: unknown } | null)?.transport === 'stdio',
    )
  ) {
    rejectInput(STDIO_REJECT_MESSAGE);
  }

  const out: ConnectorProposeInput = { connectorId, name, hosts, slots, keyMode };
  if (input.packages !== undefined) out.packages = input.packages;
  if (Array.isArray(input.mcpServers)) out.mcpServers = input.mcpServers as unknown[];
  if (typeof input.usageNote === 'string') out.usageNote = input.usageNote;
  return out;
}

/**
 * TASK-95 (connectors-first-class, design Phase 2) — host-side plugin that adds
 * the `connector_propose` tool. Unlike `@ax/tool-skill-propose` (which registers
 * only a descriptor; a sandbox executor reads the draft dir), the connector
 * tool's args are pure structured JSON, so the executor runs HOST-side — mirror
 * of `@ax/skill-broker`'s `request_capability`. It reads the (user, agent) scope
 * from the trusted tool ctx (the IPC server stamped it from the runner's bound
 * session) and calls the `connectors:install-authored` hook (TASK-94), which
 * files a PENDING request (zero reach) for a workspace admin to set up.
 *
 * I2: no @ax/connectors import — the hook is reached only over the bus. The
 * `connectors:install-authored` dep is a HARD call (the tool is pointless without
 * it); the preset only loads this plugin where @ax/connectors is loaded (k8s).
 */
export function createToolConnectorProposePlugin(): Plugin {
  return {
    manifest: {
      name: PLUGIN_NAME,
      version: '0.0.0',
      registers: [
        EXECUTE_HOOK,
      ],
      // Hard deps → init-ordering edges: the tool dispatcher (tool:register) and
      // the connectors store (connectors:install-authored) must init first.
      calls: ['tool:register', 'connectors:install-authored'],
      subscribes: [],
    },
    async init({ bus }) {
      // tool:register doesn't read ctx fields (pure registry write), but bus.call
      // still needs an AgentContext envelope — synthesize a minimal one (same
      // pattern as @ax/tool-skill-propose / @ax/skill-broker).
      const initCtx: AgentContext = makeAgentContext({
        sessionId: 'init',
        agentId: PLUGIN_NAME,
        userId: 'init',
      });
      await bus.call<ToolDescriptor, { ok: true }>(
        'tool:register',
        initCtx,
        CONNECTOR_PROPOSE_DESCRIPTOR,
      );

      bus.registerService<
        { input?: unknown } & Partial<ToolCall>,
        ConnectorProposeReply | ConnectorProposeRefusal
      >(
        EXECUTE_HOOK,
        PLUGIN_NAME,
        async (toolCtx, call) => {
          // An unbound session carries an OWNER-LESS stand-in id, stamped by
          // whichever IPC listener took the call when the bearer token resolved
          // to no user+agent (canary / `serve` / pre-bind). It must NOT be able
          // to author a connector into that namespace; reject cleanly, exactly
          // as the skill.propose IPC handler does for the same case. Checked
          // BEFORE input normalization so a malformed draft on an unbound
          // session still fails on the scope, not a field error.
          //
          // TASK-411: this used to test the literal `'ipc-server'`, which
          // @ax/ipc-http never stamps — so the TCP transport walked straight
          // past it. `isOwnerlessId` is the kernel's single spelling, so there
          // is no per-transport literal left to get half-right.
          if (isOwnerlessId(toolCtx.userId) || isOwnerlessId(toolCtx.agentId)) {
            rejectInput('connector_propose: session is not bound to a user+agent');
          }

          // TASK-1091: an external turn files no request. Someone with no
          // access to this agent is present, and the request would land in
          // the admins' queue in the owner's name, worded by an outsider.
          // `source` is host-stamped by the IPC listener from the session
          // record, never taken from the tool input. Checked BEFORE the draft
          // is read, so a malformed draft gets this answer and not a field
          // error that invites another try. `isOutsiderTurn` also refuses a
          // source this build doesn't know (fail closed). A routine (and
          // @ax/decisions' replay of a call the owner approved, which runs as
          // one) still files. The orchestrator also leaves the tool out of an
          // external session's catalog; this is the gate.
          if (isOutsiderTurn(toolCtx)) {
            return { ...EXTERNAL_REFUSAL };
          }

          const draft = normalizeInput(call?.input);

          // Scope is host-derived (toolCtx), NEVER from the model input: a runner
          // can't author a connector into a foreign agent's namespace. Same
          // posture as request_capability (reads toolCtx.userId) + the
          // skill.propose IPC handler (derives owner/agent from the session row).
          try {
            const out = await bus.call<
              {
                ownerUserId: string;
                agentId: string;
                connectorId: string;
                name: string;
                hosts: string[];
                slots: unknown[];
                packages?: unknown;
                mcpServers?: unknown[];
                usageNote?: string;
                keyMode: string;
              },
              ConnectorProposeOutput
            >('connectors:install-authored', toolCtx, {
              ownerUserId: toolCtx.userId,
              agentId: toolCtx.agentId,
              connectorId: draft.connectorId,
              name: draft.name,
              hosts: draft.hosts,
              slots: draft.slots,
              ...(draft.packages !== undefined ? { packages: draft.packages } : {}),
              ...(draft.mcpServers !== undefined ? { mcpServers: draft.mcpServers } : {}),
              ...(draft.usageNote !== undefined ? { usageNote: draft.usageNote } : {}),
              keyMode: draft.keyMode,
            });
            return {
              connectorId: out.connectorId,
              status: out.status,
              message: REPLY_MESSAGES[out.status],
            };
          } catch (err) {
            // Recoverable structural author error → a fixed, model-safe message
            // (no plugin-message echo, I9) so the agent re-drafts. Other codes
            // (auth/forbidden/internal) propagate unchanged for the host-tool
            // dispatcher to redact via mapPluginError.
            if (err instanceof PluginError && isStructuralRejectCode(err.code)) {
              rejectInput('the connector draft is invalid — fix the fields and propose again');
            }
            throw err;
          }
        },
        { timeoutMs: 30_000 },
      );
    },
  };
}
