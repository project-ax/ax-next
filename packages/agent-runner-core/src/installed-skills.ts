// ---------------------------------------------------------------------------
// installed-skills — materialize AX_INSTALLED_SKILLS_JSON at runner boot.
//
// K8s pods can't have the host write files into them at create-time, so the
// sandbox-k8s plugin passes installed-skill content as AX_INSTALLED_SKILLS_JSON
// (JSON-encoded array). The runner reads it from process.env BEFORE the SDK
// spawns and writes each skill's bundle FILE TREE (SKILL.md + extra files) to
// $CLAUDE_CONFIG_DIR/skills/<id>/, then chmods the parent dir to 0555 so the
// runner's own tool calls can't extend or overwrite it. Every file path is
// re-validated at this extract boundary (JIT Phase 1a — defense in depth).
//
// This is the symmetric peer of sandbox-subprocess's in-process
// materialization (open-session.ts). The two providers' on-disk shape after
// open-session is identical; only the transport differs (file write vs. env
// var).
//
// The env var is consumed BY THIS MODULE — it is NOT forwarded into the SDK
// subprocess (not in ENV_ALLOWLIST in proxy-startup.ts). Forwarding it would
// put the full skill content into every SDK call's env unnecessarily.
// ---------------------------------------------------------------------------

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { checkSkillFiles, lockDirsReadOnly, SKILL_ID_RE, writeSkillFiles } from './skill-files.js';

// Phase B (capabilities.mcpServers) — translate the parsed McpServerSpec
// into the Anthropic SDK's `.mcp.json` shape: { url, type: 'http', headers? }
// (http only — stdio was removed). The Claude SDK does NOT discover a skill
// dir's `.mcp.json` on its own — measured against CLI 2.1.119 it reads
// `.mcp.json` only from the project scope (cwd upward, and only with the
// `'project'` setting source, which Phase 3 dropped) and from plugin roots.
// The claude-sdk runner therefore reads these files back out of
// $CLAUDE_CONFIG_DIR/skills/*/ itself and passes them as `query()`'s
// `mcpServers` (TASK-760, `projected-mcp-servers.ts`). Twin of
// sandbox-subprocess/open-session.ts's `toMcpJsonShape` (I2 — no
// cross-plugin imports). The reason this helper lives here too (despite
// already running in the host-side sandbox path) is that for k8s the .mcp.json
// is materialized by the runner from AX_INSTALLED_SKILLS_JSON, not by the
// host; the subprocess sandbox runs both paths in-process. Keeping the
// translation local to each materializer avoids a cross-plugin coupling.
// End-to-end loading is pinned against the real SDK binary by the claude-sdk
// runner's `connector-mcp-real-sdk.e2e.test.ts` (TASK-760).
function toMcpJsonShape(s: { url: string; headers?: Record<string, string> }): unknown {
  return { url: s.url, type: 'http', ...(s.headers ? { headers: s.headers } : {}) };
}

// Defense-in-depth validation of an mcpServers entry. The sandbox-k8s zod
// schema already enforced this upstream, but the runner re-checks at the
// trust boundary — a buggy or compromised host process could otherwise spawn
// arbitrary commands inside the sandbox via .mcp.json.
//
// DRIFT GUARD (ARCH-11): this hand-rolled validator deliberately duplicates
// `@ax/sandbox-protocol`'s `McpServerSchema` rather than importing it — the
// runner stays independent of the host contract package so the re-validation
// is genuine defense-in-depth (invariant I2 — no cross-plugin imports across
// the trust boundary). To keep the two in sync without coupling them, both are
// asserted against ONE shared golden-vectors fixture
// (`@ax/sandbox-protocol`'s `src/__tests__/fixtures/mcp-server-golden-vectors.json`):
//   - the schema side: sandbox-protocol's `mcp-server-drift.test.ts`
//   - the runner side: this package's `__tests__/mcp-server-drift.test.ts`
//     (reads the fixture by repo-root-relative path — NO package import).
// If either validator's verdict on a vector flips, one suite fails → CI red.
// Exported solely so that drift test can drive it; it is a pure function (no
// I/O), so exporting grants no runtime capability.
//
// One KNOWN, intentional divergence from `McpServerSchema` (encoded as a
// non-`core` vector in the fixture, NOT treated as drift): this validator
// ignores `allowedHosts` / `credentials` — they don't affect the `.mcp.json`
// shape the runner emits (only name/url/headers do), so it neither reads nor
// validates them.
export function validateMcpEntry(value: unknown): {
  name: string;
  transport: 'http';
  url: string;
  headers?: Record<string, string>;
} {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('mcpServers entries must be objects');
  }
  const v = value as Record<string, unknown>;
  if (typeof v['name'] !== 'string' || !SKILL_ID_RE.test(v['name'])) {
    throw new Error(`mcpServers entry has invalid name '${String(v['name'])}'`);
  }
  if (v['transport'] === 'stdio') {
    throw new Error(`mcpServers entry '${v['name']}' uses stdio, which is no longer supported`);
  }
  if (v['transport'] !== 'http') {
    throw new Error(`mcpServers entry '${v['name']}' has invalid transport`);
  }
  for (const key of ['command', 'args', 'env'] as const) {
    if (v[key] !== undefined) {
      throw new Error(`mcpServers entry '${v['name']}' (http) must not set '${key}'`);
    }
  }
  if (typeof v['url'] !== 'string') {
    throw new Error(`mcpServers entry '${v['name']}' (http) is missing required 'url'`);
  }
  try {
    new URL(v['url']);
  } catch {
    throw new Error(`mcpServers entry '${v['name']}' url is not a valid URL`);
  }
  const out: { name: string; transport: 'http'; url: string; headers?: Record<string, string> } = {
    name: v['name'],
    transport: 'http',
    url: v['url'],
  };

  if (v['headers'] !== undefined) {
    const headers = v['headers'];
    if (v['transport'] !== 'http' || !headers || typeof headers !== 'object' || Array.isArray(headers) || Object.keys(headers).length > 5) throw new Error('Invalid MCP headers');
    const names = Object.keys(headers).map(name => name.toLowerCase());
    if (new Set(names).size !== names.length || names.some(name => ['host', 'content-length', 'transfer-encoding', 'connection', 'cookie', 'set-cookie', 'proxy-authorization', 'proxy-connection', 'upgrade', 'trailer', 'te', 'content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id'].includes(name))) throw new Error('MCP headers must not override the transport');
    for (const [name, value] of Object.entries(headers)) {
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/.test(name) || typeof value !== 'string' || !/^(Bearer )?ax-cred:[a-f0-9]{32}$/.test(value)) throw new Error('MCP headers must contain credential placeholders');
    }
    out.headers = headers as Record<string, string>;
  }

  return out;
}

export async function materializeInstalledSkillsFromEnv(): Promise<void> {
  const json = process.env['AX_INSTALLED_SKILLS_JSON'];
  if (typeof json !== 'string' || json.length === 0) return;

  const ccd = process.env['CLAUDE_CONFIG_DIR'];
  if (typeof ccd !== 'string' || ccd.length === 0) {
    throw new Error('AX_INSTALLED_SKILLS_JSON set but CLAUDE_CONFIG_DIR missing');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('AX_INSTALLED_SKILLS_JSON is not valid JSON');
  }

  if (!Array.isArray(parsed)) {
    throw new Error('AX_INSTALLED_SKILLS_JSON must be an array');
  }

  // Empty array: nothing to materialize, nothing to lock. The Phase 0
  // sandbox init container already created the skills dir at 0o755;
  // chmodding it (or creating it just to chmod it) would surface an
  // ENOENT on tmpdir-based tests AND would lock a dir we never touched
  // in prod. Early-return — same Phase 0 default behavior.
  if (parsed.length === 0) return;

  const skillsDir = path.join(ccd, 'skills');
  await fs.mkdir(skillsDir, { recursive: true, mode: 0o755 });
  for (const entry of parsed) {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      Array.isArray(entry)
    ) {
      throw new Error('AX_INSTALLED_SKILLS_JSON entries must be { id, files } objects');
    }
    const obj = entry as Record<string, unknown>;
    if (typeof obj['id'] !== 'string' || obj['id'].length === 0) {
      throw new Error('AX_INSTALLED_SKILLS_JSON entries must be { id, files } objects');
    }
    // mcpServers is optional but, if present, must be an array. Each entry is
    // re-validated below (defense in depth — the host-side sandbox already
    // zod-validated this).
    if (obj['mcpServers'] !== undefined && !Array.isArray(obj['mcpServers'])) {
      throw new Error(
        `installed skill '${String(obj['id'])}' has non-array mcpServers`,
      );
    }
    const id = obj['id'];
    const mcpServers = obj['mcpServers'] as unknown[] | undefined;
    if (!SKILL_ID_RE.test(id)) {
      throw new Error(`installed skill id '${id}' has invalid shape`);
    }
    const files = checkSkillFiles(id, obj['files']);
    const skillDir = path.join(skillsDir, id);
    await fs.mkdir(skillDir, { recursive: true, mode: 0o755 });
    await writeSkillFiles(skillDir, files);

    // Phase B — write `.mcp.json` alongside SKILL.md. The SDK does NOT pick
    // this up by itself (no setting source reads a skill dir's `.mcp.json`);
    // the claude-sdk runner loads it from here and passes it as `mcpServers`
    // (TASK-760). Validate each entry first (defense-in-depth: even though
    // sandbox-k8s ran zod upstream, a buggy host could otherwise spawn
    // arbitrary commands inside the sandbox).
    if (mcpServers !== undefined && mcpServers.length > 0) {
      const validated = mcpServers.map(validateMcpEntry);
      const mcpJsonContent = JSON.stringify(
        {
          mcpServers: Object.fromEntries(
            validated.map((s) => [s.name, toMcpJsonShape(s)]),
          ),
        },
        null,
        2,
      );
      await fs.writeFile(
        path.join(skillDir, '.mcp.json'),
        mcpJsonContent,
        { mode: 0o444, encoding: 'utf-8' },
      );
    }

    // Last, so `.mcp.json` is inside the lock too.
    await lockDirsReadOnly(skillDir);
  }
  await fs.chmod(skillsDir, 0o555);
}
