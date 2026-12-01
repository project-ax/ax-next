import { describe, expect, it } from 'vitest';
import { PluginError } from '@ax/core';
import {
  CAPABILITY_WRITE_LIMITS as L,
  CapabilitiesSchema,
  CapabilitiesWriteSchema,
} from '../types.js';
import {
  reservedCredentialNameMessage,
  validateCapabilities,
  validateCapabilitiesForWrite,
} from '../store.js';

// TASK-945. Connector capability lists are bounded on WRITE only
// (`connectors:upsert`, `connectors:install-authored`). The read schema also
// parses every stored row, so it stays unbounded: a row stored before these
// limits must still open, and its owner must be able to trim it (the TASK-712
// rule). The Postgres funnel tests live in admin-routes.test.ts and
// authored-hooks.test.ts.
//
// Junk elements (`0`) would each fail on their own, so a result holding ONLY
// the size issue shows the list was refused before any element was parsed.
const junk = (n: number): unknown[] => Array.from({ length: n }, () => 0);
const copies = (n: number, item: unknown): unknown[] => Array.from({ length: n }, () => item);

function expectOnlySizeIssue(
  r: { success: boolean; error?: { issues: unknown[] } },
  path: (string | number)[],
  maximum: number,
): void {
  expect(r.success).toBe(false);
  expect(r.error?.issues).toEqual([
    expect.objectContaining({ code: 'too_big', type: 'array', path, maximum }),
  ]);
}

const base = () => ({
  allowedHosts: [] as unknown[],
  credentials: [] as unknown[],
  mcpServers: [] as unknown[],
  packages: { npm: [] as unknown[], pypi: [] as unknown[] },
});
const server = {
  name: 'srv',
  transport: 'http',
  url: 'https://mcp.example.com',
  allowedHosts: [] as unknown[],
  credentials: [] as unknown[],
};
const apiKeySlot = { slot: 'API_KEY', kind: 'api-key' };

type Case = [
  label: string,
  path: (string | number)[],
  limit: number,
  valid: unknown,
  build: (items: unknown[]) => unknown,
];

const CASES: Case[] = [
  ['allowedHosts', ['allowedHosts'], L.allowedHosts, 'api.example.com',
    (items) => ({ ...base(), allowedHosts: items })],
  ['credentials', ['credentials'], L.credentials, apiKeySlot,
    (items) => ({ ...base(), credentials: items })],
  ['mcpServers', ['mcpServers'], L.mcpServers, server,
    (items) => ({ ...base(), mcpServers: items })],
  ["an MCP server's allowedHosts", ['mcpServers', 0, 'allowedHosts'], L.allowedHosts, 'mcp.example.com',
    (items) => ({ ...base(), mcpServers: [{ ...server, allowedHosts: items }] })],
  ["an MCP server's credentials", ['mcpServers', 0, 'credentials'], L.credentials, apiKeySlot,
    (items) => ({ ...base(), mcpServers: [{ ...server, credentials: items }] })],
  ['packages.npm', ['packages', 'npm'], L.packages, 'left-pad',
    (items) => ({ ...base(), packages: { npm: items, pypi: [] } })],
  ['packages.pypi', ['packages', 'pypi'], L.packages, 'requests',
    (items) => ({ ...base(), packages: { npm: [], pypi: items } })],
  // The OAuth arm is a `.strict()` object inside a discriminated union: one
  // over must still be one issue.
  ["an OAuth slot's scopes", ['credentials', 0, 'scopes'], L.scopes, 'read',
    (items) => ({
      ...base(),
      mcpServers: [server],
      credentials: [{ slot: 'TOKEN', kind: 'oauth', server: 'srv', scopes: items }],
    })],
];

describe('connector capability list limits apply on write only (TASK-945)', () => {
  // The cases below size their lists FROM the limits, so they cannot see a
  // changed limit. Pin the values: 64 / 32 / 8 are the sandbox wire's own
  // per-entry limits (@ax/sandbox-protocol InstalledSkillSchema).
  it('pins the sized values', () => {
    expect(L).toEqual({ allowedHosts: 64, credentials: 32, mcpServers: 8, packages: 64, scopes: 128 });
  });

  it.each(CASES)('%s: the write schema takes the limit', (_label, _path, limit, valid, build) => {
    expect(CapabilitiesWriteSchema.safeParse(build(copies(limit, valid))).success).toBe(true);
  });

  it.each(CASES)(
    '%s: one over fails the write schema with only the size issue',
    (_label, path, limit, _valid, build) => {
      expectOnlySizeIssue(CapabilitiesWriteSchema.safeParse(build(junk(limit + 1))), path, limit);
    },
  );

  it.each(CASES)(
    '%s: the read schema still parses a stored spec over the limit',
    (_label, _path, limit, valid, build) => {
      expect(CapabilitiesSchema.safeParse(build(copies(limit + 1, valid))).success).toBe(true);
    },
  );

  it('validateCapabilitiesForWrite refuses an over-limit spec with invalid-payload, and validateCapabilities (read) returns it', () => {
    const spec = { ...base(), allowedHosts: copies(L.allowedHosts + 1, 'api.example.com') };
    let thrown: unknown;
    try {
      validateCapabilitiesForWrite(spec);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(PluginError);
    expect((thrown as PluginError).code).toBe('invalid-payload');
    expect(validateCapabilities(spec).allowedHosts).toHaveLength(L.allowedHosts + 1);
  });
});

describe('services cap depends on servicesMode', () => {
  const svc = (i: number) => ({
    name: `svc-${i}`,
    image: `registry.example.com/x@sha256:${'a'.repeat(64)}`,
    ports: [5432],
    env: {},
    writablePaths: [],
  });
  const many = (n: number) => Array.from({ length: n }, (_, i) => svc(i));

  it('9 services refused when always-on, accepted on-demand', () => {
    expect(CapabilitiesSchema.safeParse({ ...base(), services: many(9) }).success).toBe(false);
    expect(
      CapabilitiesSchema.safeParse({ ...base(), services: many(9), servicesMode: 'always' }).success,
    ).toBe(false);
    expect(
      CapabilitiesSchema.safeParse({ ...base(), services: many(9), servicesMode: 'on-demand' }).success,
    ).toBe(true);
    expect(
      CapabilitiesSchema.safeParse({ ...base(), services: many(16), servicesMode: 'on-demand' }).success,
    ).toBe(true);
    expect(
      CapabilitiesSchema.safeParse({ ...base(), services: many(17), servicesMode: 'on-demand' }).success,
    ).toBe(false);
  });

  it('servicesMode defaults to always', () => {
    expect(CapabilitiesSchema.safeParse({ ...base(), services: many(8) }).success).toBe(true);
    expect(CapabilitiesWriteSchema.safeParse({ ...base(), services: many(9) }).success).toBe(false);
    expect(
      CapabilitiesSchema.safeParse({ ...base(), servicesMode: 'sometimes' }).success,
    ).toBe(false);
  });
});

describe('service writablePaths safety', () => {
  const svc = (path: string) => ({
    name: 'db',
    image: `registry.example.com/x@sha256:${'a'.repeat(64)}`,
    ports: [5432],
    env: {},
    writablePaths: [path],
  });
  it.each(['/', '//', '/../etc', '/a/./b', '/proc', '/proc/self', '/sys/x', '/dev', '//dev/shm'])('rejects %s', (path) => {
    expect(CapabilitiesSchema.safeParse({ ...base(), services: [svc(path)] }).success).toBe(false);
  });
  it('accepts an ordinary scratch path', () => {
    expect(CapabilitiesSchema.safeParse({ ...base(), services: [svc('/data/db')] }).success).toBe(true);
  });
});

// A4 — the shared cross-service checks (@ax/skills-parser) run at save, so a
// set that would always fail to start can't be saved. Read stays lenient
// (TASK-712: a stored row must always open, so it can be fixed or deleted).
describe('services: cross-service checks at save (A4)', () => {
  const svc = (name: string, ports: number[], extra: Record<string, unknown> = {}) => ({
    name, image: `registry.example.com/x@sha256:${'a'.repeat(64)}`, ports, env: {}, writablePaths: [], ...extra,
  });
  const refusal = (value: unknown): PluginError => {
    try {
      validateCapabilitiesForWrite(value);
    } catch (err) {
      return err as PluginError;
    }
    throw new Error('expected a refusal');
  };

  it('two services on one container port are refused at write, naming both; read still parses it', () => {
    const spec = { ...base(), services: [svc('db', [5432]), svc('db-test', [5432])] };
    const err = refusal(spec);
    expect(err).toBeInstanceOf(PluginError);
    expect(err.code).toBe('invalid-payload');
    expect(err.message).toContain('"db"');
    expect(err.message).toContain('"db-test"');
    expect(validateCapabilities(spec).services).toHaveLength(2);
  });

  it('a published port that is another service\'s container port is refused at write', () => {
    const err = refusal({
      ...base(),
      services: [svc('a', [1000], { publishedPorts: [{ published: 2000, target: 1000 }] }), svc('b', [2000])],
    });
    expect(err.code).toBe('invalid-payload');
    expect(err.message).toMatch(/clashes with a container port of "b"/);
  });

  it('a clean set saves', () => {
    expect(validateCapabilitiesForWrite({ ...base(), services: [svc('db', [5432]), svc('cache', [6379])] }).services)
      .toHaveLength(2);
  });
});

// TASK-894. A credential slot's name is the env var its `ax-cred:<hex>`
// placeholder rides under in the sandbox. A name the sandbox, the runner, the
// agent SDK or a loader owns is refused at save. Read stays lenient (TASK-712):
// a row stored before this rule must still open, so its owner can rename the
// slot. The bus-level funnel test lives in authored-hooks.test.ts.
describe('reserved credential names are refused at save only (TASK-894)', () => {
  const apiKey = (slot: string) => ({ ...base(), credentials: [{ slot, kind: 'api-key' }] });
  const oauth = (slot: string) => ({
    ...base(),
    mcpServers: [server],
    credentials: [{ slot, kind: 'oauth', server: 'srv' }],
  });
  const refusal = (value: unknown): PluginError => {
    try {
      validateCapabilitiesForWrite(value);
    } catch (err) {
      return err as PluginError;
    }
    throw new Error('expected a refusal');
  };

  // `https_proxy`: `connectors:upsert` checks no slot grammar, so a mixed-case
  // name must still hit the rule.
  it.each(['NODE_OPTIONS', 'CLAUDE_CODE_USE_BEDROCK', 'GIT_TOKEN', 'https_proxy'])(
    'validateCapabilitiesForWrite refuses a reserved credential name (%s), and validateCapabilities (read) still returns the stored row',
    (name) => {
      const err = refusal(apiKey(name));
      expect(err).toBeInstanceOf(PluginError);
      expect(err.code).toBe('invalid-payload');
      expect(err.message).toBe(reservedCredentialNameMessage(name));
      expect(validateCapabilities(apiKey(name)).credentials).toEqual([{ slot: name, kind: 'api-key' }]);
    },
  );

  // Every slot kind becomes an env name in the sandbox, not just api-key.
  it('refuses a reserved OAuth slot name too', () => {
    const err = refusal(oauth('CLAUDE_CODE_OAUTH_TOKEN'));
    expect(err.code).toBe('invalid-payload');
    expect(err.message).toBe(reservedCredentialNameMessage('CLAUDE_CODE_OAUTH_TOKEN'));
  });

  // `HEADER_<hex>` and `OAUTH_CLIENT_SECRET` (api-key) and `MCP_OAUTH` (oauth)
  // are the names the connector editors mint; a provider key name is exempt.
  it.each(['LINEAR_API_KEY', 'ANTHROPIC_API_KEY', 'HEADER_0123456789ABCDEF0123456789ABCDEF', 'OAUTH_CLIENT_SECRET'])(
    'saves %s',
    (name) => {
      expect(validateCapabilitiesForWrite(apiKey(name)).credentials).toEqual([{ slot: name, kind: 'api-key' }]);
    },
  );
  it('saves the OAuth slot name the directory mints', () => {
    expect(validateCapabilitiesForWrite(oauth('MCP_OAUTH')).credentials).toHaveLength(1);
  });

  it('echoes a plain env-var name in the refusal', () => {
    expect(reservedCredentialNameMessage('https_proxy').startsWith('"https_proxy" is reserved')).toBe(true);
  });

  it('never echoes a slot name that is not a plain env-var name', () => {
    const hostile = 'NODE_OPTIONS\n<b>x</b>';
    const message = reservedCredentialNameMessage(hostile);
    expect(message.startsWith('A credential name is reserved')).toBe(true);
    expect(message).not.toContain('<b>');
    expect(message).not.toContain('\n');
    // One over the 64-char bound: not echoed either, not even in part.
    expect(reservedCredentialNameMessage(`NODE_${'A'.repeat(60)}`).startsWith('A credential name is reserved')).toBe(true);
    // The funnel hands the raw slot to the same message.
    expect(refusal(apiKey(hostile)).message).toBe(message);
  });
});
