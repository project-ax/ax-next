import { describe, it, expect } from 'vitest';
import {
  ServiceDescriptorSchema,
  CapabilitiesSchema,
  ServicesArraySchema,
  SERVICES_MAX,
  ALWAYS_ON_SERVICES_MAX,
  isDigestPinnedImage,
} from '../index.js';

// A digest-pinned image we reuse — postgres pinned to an (illustrative) sha256.
const PINNED = 'docker.io/library/postgres@sha256:' + 'a'.repeat(64);

// About 32 KiB each, and none of them matches.
const ALMOST_PINNED = ['@sha256:'.repeat(4096), 'a'.repeat(32 * 1024), ('@sha256:' + '0'.repeat(63)).repeat(455)];

function wellFormed() {
  return {
    name: 'postgres',
    image: PINNED,
    ports: [5432],
    env: { POSTGRES_PASSWORD: 'x' },
    healthcheck: { kind: 'tcp', port: 5432 },
    writablePaths: ['/var/lib/postgresql/data'],
  };
}

describe('ServiceDescriptorSchema writablePaths safety', () => {
  it.each(['/', '//', '/../etc', '/a/./b', '/proc', '/proc/self', '/sys/x', '/dev', '//dev/shm'])('rejects %s', (path) => {
    expect(ServiceDescriptorSchema.safeParse({ ...wellFormed(), writablePaths: [path] }).success).toBe(false);
  });
  it('accepts ordinary scratch paths', () => {
    expect(
      ServiceDescriptorSchema.safeParse({ ...wellFormed(), writablePaths: ['/tmp', '/data/db', '/devices'] }).success,
    ).toBe(true);
  });
});

describe('ServiceDescriptorSchema', () => {
  it('accepts a well-formed descriptor', () => {
    const r = ServiceDescriptorSchema.safeParse(wellFormed());
    expect(r.success).toBe(true);
  });

  it('defaults writablePaths to [] when omitted', () => {
    const { writablePaths: _drop, ...rest } = wellFormed();
    const r = ServiceDescriptorSchema.safeParse(rest);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.writablePaths).toEqual([]);
  });

  it('accepts an exec healthcheck', () => {
    const r = ServiceDescriptorSchema.safeParse({
      ...wellFormed(),
      healthcheck: { kind: 'exec', command: ['pg_isready'] },
    });
    expect(r.success).toBe(true);
  });

  it('rejects a non-digest (floating-tag) image (I8)', () => {
    const r = ServiceDescriptorSchema.safeParse({ ...wellFormed(), image: 'postgres:16' });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.message).toMatch(/digest-pinned/);
  });

  it('rejects a short/invalid sha256 digest', () => {
    const r = ServiceDescriptorSchema.safeParse({
      ...wellFormed(),
      image: 'postgres@sha256:' + 'a'.repeat(63),
    });
    expect(r.success).toBe(false);
  });

  it('rejects a non-absolute writablePath', () => {
    const r = ServiceDescriptorSchema.safeParse({
      ...wellFormed(),
      writablePaths: ['var/lib/data'],
    });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.message).toMatch(/absolute/);
  });

  it('rejects an over-cap env (>32 entries)', () => {
    const env: Record<string, string> = {};
    for (let i = 0; i < 33; i++) env[`K${i}`] = 'v';
    const r = ServiceDescriptorSchema.safeParse({ ...wellFormed(), env });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.message).toMatch(/at most 32/);
  });

  it('rejects a forbidden extra key (strict — smuggled backend vocab) (I2)', () => {
    const r = ServiceDescriptorSchema.safeParse({
      ...wellFormed(),
      securityContext: { privileged: true },
    });
    expect(r.success).toBe(false);
  });

  it('rejects an out-of-range port', () => {
    const r = ServiceDescriptorSchema.safeParse({ ...wellFormed(), ports: [70000] });
    expect(r.success).toBe(false);
  });

  it('rejects an invalid service name shape', () => {
    const r = ServiceDescriptorSchema.safeParse({ ...wellFormed(), name: 'Postgres_DB' });
    expect(r.success).toBe(false);
  });
});

describe('isDigestPinnedImage', () => {
  it('accepts exactly what the old unanchored pattern accepted', () => {
    const OLD = /.+@sha256:[0-9a-f]{64}$/; // the oracle; fast on these short strings
    const D = 'a'.repeat(64);
    const parts = ['', 'x', '\n', '\r', '\u2028', '\u2029', ' ', '@', 'x@sha256:', 'docker.io/library/postgres'];
    const tails = [`@sha256:${D}`, `@sha256:${D}\n`, `@sha256:${D.slice(1)}`, `@sha256:${'A'.repeat(64)}`, `@sha256:${D}${D}`, ''];
    for (const a of parts) for (const b of parts) for (const t of tails) {
      const s = a + b + t;
      expect(isDigestPinnedImage(s), JSON.stringify(s)).toBe(OLD.test(s));
    }
    // Kept on purpose: a line break before the repository was accepted, so it still is (TASK-945).
    expect(isDigestPinnedImage(`\nrepo@sha256:${D}`)).toBe(true);
    expect(isDigestPinnedImage(`@sha256:${D}`)).toBe(false);
  });

  it('checks a long, almost-pinned image in linear time', () => {
    const t0 = performance.now();
    for (const image of ALMOST_PINNED) {
      expect(isDigestPinnedImage(image)).toBe(false);
      expect(ServiceDescriptorSchema.safeParse({ ...wellFormed(), image }).success).toBe(false);
    }
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('CapabilitiesSchema — services round-trip', () => {
  it('round-trips a Capabilities object carrying services', () => {
    const input = {
      allowedHosts: ['api.example.com'],
      credentials: [],
      mcpServers: [],
      packages: { npm: [], pypi: [] },
      services: [wellFormed()],
    };
    const r = CapabilitiesSchema.safeParse(input);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.services).toHaveLength(1);
      expect(r.data.services[0]?.name).toBe('postgres');
      expect(r.data.services[0]?.image).toBe(PINNED);
    }
  });

  it('defaults services to [] when omitted', () => {
    const r = CapabilitiesSchema.safeParse({
      allowedHosts: [],
      credentials: [],
      mcpServers: [],
      packages: { npm: [], pypi: [] },
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.services).toEqual([]);
  });

  it(`rejects more than ${SERVICES_MAX} services (carrier cap)`, () => {
    const services = Array.from({ length: SERVICES_MAX + 1 }, (_, i) => ({
      ...wellFormed(),
      name: `svc-${i}`,
    }));
    const r = CapabilitiesSchema.safeParse({
      allowedHosts: [],
      credentials: [],
      mcpServers: [],
      packages: { npm: [], pypi: [] },
      services,
    });
    expect(r.success).toBe(false);
  });

  it('rejects a services entry with a non-digest image through the carrier', () => {
    const r = CapabilitiesSchema.safeParse({
      allowedHosts: [],
      credentials: [],
      mcpServers: [],
      packages: { npm: [], pypi: [] },
      services: [{ ...wellFormed(), image: 'redis:7' }],
    });
    expect(r.success).toBe(false);
  });
});

describe('ServiceDescriptorSchema — on-demand fields', () => {
  it('accepts command, entrypoint, job, publishedPorts, resources, storageMiB', () => {
    const d = ServiceDescriptorSchema.parse({
      ...wellFormed(),
      command: ['mongod', '--port', '27019'],
      entrypoint: ['docker-entrypoint.sh'],
      job: true,
      publishedPorts: [{ published: 47017, target: 27017 }],
      resources: {
        cpuMillis: { request: 250, limit: 1000 },
        memoryMiB: { request: 512, limit: 1536 },
      },
      storageMiB: 2048,
    });
    expect(d.publishedPorts).toEqual([{ published: 47017, target: 27017 }]);
    expect(d.command).toEqual(['mongod', '--port', '27019']);
    expect(d.job).toBe(true);
    expect(d.storageMiB).toBe(2048);
  });

  it('still accepts a descriptor with none of the new fields', () => {
    expect(ServiceDescriptorSchema.safeParse(wellFormed()).success).toBe(true);
  });

  it('rejects a request above its limit', () => {
    for (const resources of [
      { memoryMiB: { request: 2048, limit: 1024 } },
      { cpuMillis: { request: 2000, limit: 1000 } },
    ]) {
      expect(ServiceDescriptorSchema.safeParse({ ...wellFormed(), resources }).success).toBe(false);
    }
  });

  it('rejects published ports outside 1..65535', () => {
    for (const published of [0, 65536]) {
      expect(
        ServiceDescriptorSchema.safeParse({
          ...wellFormed(),
          publishedPorts: [{ published, target: 27017 }],
        }).success,
      ).toBe(false);
    }
    expect(
      ServiceDescriptorSchema.safeParse({
        ...wellFormed(),
        publishedPorts: [{ published: 47017, target: 0 }],
      }).success,
    ).toBe(false);
  });

  it('caps command at 32 args of 4096 chars', () => {
    const ok = Array(32).fill('a');
    expect(ServiceDescriptorSchema.safeParse({ ...wellFormed(), command: ok }).success).toBe(true);
    expect(
      ServiceDescriptorSchema.safeParse({ ...wellFormed(), command: [...ok, 'b'] }).success,
    ).toBe(false);
    expect(
      ServiceDescriptorSchema.safeParse({ ...wellFormed(), entrypoint: ['x'.repeat(4097)] }).success,
    ).toBe(false);
  });

  it('rejects non-positive storageMiB and unknown keys inside nested objects', () => {
    expect(ServiceDescriptorSchema.safeParse({ ...wellFormed(), storageMiB: 0 }).success).toBe(false);
    expect(
      ServiceDescriptorSchema.safeParse({
        ...wellFormed(),
        resources: { memoryMiB: { request: 1, limit: 2, extra: 1 } },
      }).success,
    ).toBe(false);
  });

  it('carrier cap is 16; always-on cap stays 8', () => {
    const mk = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...wellFormed(), name: `s${i}` }));
    expect(SERVICES_MAX).toBe(16);
    expect(ALWAYS_ON_SERVICES_MAX).toBe(8);
    expect(ServicesArraySchema.safeParse(mk(16)).success).toBe(true);
    expect(ServicesArraySchema.safeParse(mk(17)).success).toBe(false);
  });
});
