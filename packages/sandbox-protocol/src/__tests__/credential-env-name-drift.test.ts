import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PROVIDER_CREDENTIAL_ENV_NAMES,
  RESERVED_CREDENTIAL_ENV_NAMES,
  RESERVED_CREDENTIAL_ENV_PREFIXES,
  isReservedCredentialEnvName,
} from '../credential-env-names.js';

// ARCH-11 drift guard, schema side (TASK-894). `isReservedCredentialEnvName`
// (host contract) and the runner's local copy (@ax/agent-runner-core, which
// must not import this package) run ONE shared fixture. The runner side is
// agent-runner-core's `credential-env-name-drift.test.ts`. A verdict that flips
// on either side turns one suite red, and the coverage cases below make a new
// prefix or name here fail until it has a vector the runner side also runs.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures', 'credential-env-name-golden-vectors.json'), 'utf-8'),
) as { note: string; vectors: Array<{ desc: string; name: string; expect: 'reserved' | 'allowed' }> };

describe('credential env name golden vectors (schema side)', () => {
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
});
