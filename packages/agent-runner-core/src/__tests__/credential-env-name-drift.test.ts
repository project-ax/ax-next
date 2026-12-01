import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDER_ENDPOINTS } from '@ax/core';
import { describe, expect, it } from 'vitest';
import {
  PROVIDER_CREDENTIAL_ENV_NAMES,
  RESERVED_CREDENTIAL_ENV_NAMES,
  RESERVED_CREDENTIAL_ENV_PREFIXES,
  isReservedCredentialEnvName,
} from '../credential-env-names.js';
import { ENV_ALLOWLIST, ENV_ALLOWLIST_PREFIXES } from '../proxy-startup.js';

// ARCH-11 drift guard, runner side (TASK-894). The runner's
// `isReservedCredentialEnvName` is an independent copy of the host contract in
// `@ax/sandbox-protocol`, which this package may not import (only standby.ts
// may; `mcp-server-drift.test.ts` enforces it). Both copies run ONE shared
// fixture, which this side reads by a repo-root-relative path. The schema side
// is sandbox-protocol's `credential-env-name-drift.test.ts`.
//
// The coverage cases mirror the schema side's, so a prefix, name or provider
// exemption added to only one copy fails here or there until it has a vector,
// and that vector then runs against the other copy.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
// packages/agent-runner-core/src/__tests__ -> repo root
const repoRoot = path.join(__dirname, '..', '..', '..', '..');
const fixture = JSON.parse(
  readFileSync(
    path.join(repoRoot, 'packages', 'sandbox-protocol', 'src', '__tests__', 'fixtures', 'credential-env-name-golden-vectors.json'),
    'utf-8',
  ),
) as { note: string; vectors: Array<{ desc: string; name: string; expect: 'reserved' | 'allowed' }> };

describe('credential env name golden vectors (runner side)', () => {
  it.each(fixture.vectors)('$name is $expect ($desc)', (v) => {
    expect(isReservedCredentialEnvName(v.name)).toBe(v.expect === 'reserved');
  });

  it('every reserved prefix and name has a vector', () => {
    const reserved = fixture.vectors.filter((v) => v.expect === 'reserved').map((v) => v.name);
    for (const p of RESERVED_CREDENTIAL_ENV_PREFIXES) {
      expect(reserved.some((n) => n.toUpperCase().startsWith(p)), `prefix ${p}`).toBe(true);
    }
    for (const n of RESERVED_CREDENTIAL_ENV_NAMES) {
      expect(reserved, `name ${n}`).toContain(n);
    }
  });

  it('every provider credential name has an allowed vector', () => {
    const allowed = fixture.vectors.filter((v) => v.expect === 'allowed').map((v) => v.name);
    for (const n of PROVIDER_CREDENTIAL_ENV_NAMES) {
      expect(allowed, `provider ${n}`).toContain(n);
    }
  });

  // setupProxy forwards these by NAME, whatever their value. A placeholder
  // under one of them must be dropped, so each must be reserved.
  it('every name and prefix the runner forwards by name is reserved', () => {
    expect(ENV_ALLOWLIST.size).toBeGreaterThan(0);
    for (const n of ENV_ALLOWLIST) {
      expect(isReservedCredentialEnvName(n), `name ${n}`).toBe(true);
    }
    expect(ENV_ALLOWLIST_PREFIXES.length).toBeGreaterThan(0);
    for (const p of ENV_ALLOWLIST_PREFIXES) {
      expect(isReservedCredentialEnvName(`${p}X`), `prefix ${p}`).toBe(true);
    }
  });

  // A provider key under a reserved name would be dropped, and every session
  // for that provider would die at boot.
  it('provider credential names are never reserved', () => {
    const names = Object.values(PROVIDER_ENDPOINTS).map((p) => p.credentialEnvVar);
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) {
      expect(isReservedCredentialEnvName(n), n).toBe(false);
    }
  });
});
