import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';
import { translateComposeToServices, sortByDependsOn, unescapeComposeDollars } from '../index.js';
import { WritablePathSchema } from '../service-descriptor.js';

// A digest-pinned image we reuse — postgres pinned to an (illustrative) sha256.
const PINNED = 'docker.io/library/postgres@sha256:' + 'a'.repeat(64);
const PINNED_REDIS = 'docker.io/library/redis@sha256:' + 'b'.repeat(64);
const TOO_BIG = 'Refused: it is too big for us to read, counting each YAML alias as a full copy';

describe('translateComposeToServices', () => {
  it('maps a clean digest-pinned service to a descriptor', () => {
    const yaml = `
services:
  db:
    image: ${PINNED}
    ports:
      - "5432:5432"
    environment:
      POSTGRES_PASSWORD: secret
`;
    const r = translateComposeToServices(yaml);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.services).toHaveLength(1);
    const svc = r.services[0]!;
    expect(svc.name).toBe('db');
    expect(svc.image).toBe(PINNED);
    expect(svc.ports).toEqual([5432]);
    expect(svc.env).toEqual({ POSTGRES_PASSWORD: 'secret', PGDATA: '/var/lib/postgresql/data/pgdata' });
    expect(r.drops).toEqual([]);
    expect(r.invalid).toEqual([]);
  });

  it('DROPS host bind mounts (volumes) and privileged, and REPORTS them (I10)', () => {
    const yaml = `
services:
  db:
    image: ${PINNED}
    privileged: true
    volumes:
      - /etc/passwd:/etc/passwd
      - dbdata:/var/lib/postgresql/data
`;
    const r = translateComposeToServices(yaml);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // The descriptor crosses with NO volumes / privileged on it (allow-list map).
    expect(r.services).toHaveLength(1);
    const svc = r.services[0]!;
    expect(svc).not.toHaveProperty('privileged');
    expect(svc).not.toHaveProperty('volumes');
    // Both dangerous fields are reported as drops on the `db` service.
    const fields = r.drops.filter((d) => d.service === 'db').map((d) => d.field).sort();
    expect(fields).toContain('privileged');
    expect(fields).toContain('volumes');
  });

  it('DROPS a docker socket bind mount, cap_add, and network_mode: host (I10)', () => {
    const yaml = `
services:
  agent:
    image: ${PINNED}
    network_mode: host
    cap_add:
      - SYS_ADMIN
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
`;
    const r = translateComposeToServices(yaml);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fields = r.drops.filter((d) => d.service === 'agent').map((d) => d.field);
    expect(fields).toContain('network_mode');
    expect(fields).toContain('cap_add');
    expect(fields).toContain('volumes');
    // The descriptor that crosses carries none of those.
    const svc = r.services[0]!;
    expect(svc).not.toHaveProperty('network_mode');
    expect(svc).not.toHaveProperty('cap_add');
  });

  it('DROPS the sibling escape hatches: devices, pid, ipc, userns_mode, security_opt', () => {
    const yaml = `
services:
  x:
    image: ${PINNED}
    devices:
      - /dev/kvm
    pid: host
    ipc: host
    userns_mode: host
    security_opt:
      - seccomp:unconfined
`;
    const r = translateComposeToServices(yaml);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fields = r.drops.filter((d) => d.service === 'x').map((d) => d.field).sort();
    expect(fields).toEqual(
      ['devices', 'ipc', 'pid', 'security_opt', 'userns_mode'].sort(),
    );
  });

  it('FLAGS an un-pinned image — not dropped, surfaced as invalid for the author to pin (I8)', () => {
    const yaml = `
services:
  db:
    image: postgres:16
    ports: ["5432:5432"]
`;
    const r = translateComposeToServices(yaml);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // It does not cross as a valid descriptor...
    expect(r.services).toEqual([]);
    // ...it's reported as invalid with a digest-pin reason naming the service.
    expect(r.invalid).toHaveLength(1);
    expect(r.invalid[0]!.name).toBe('db');
    expect(r.invalid[0]!.reason.toLowerCase()).toContain('pin');
    expect(r.invalid[0]!.image).toBe('postgres:16');
  });

  it('coerces an environment ARRAY (KEY=val) and a MAP to the same env record', () => {
    const arr = translateComposeToServices(`
services:
  a:
    image: x@sha256:${'a'.repeat(64)}
    environment:
      - POSTGRES_PASSWORD=secret
      - POSTGRES_DB=app
`);
    const map = translateComposeToServices(`
services:
  b:
    image: x@sha256:${'a'.repeat(64)}
    environment:
      POSTGRES_PASSWORD: secret
      POSTGRES_DB: app
`);
    expect(arr.ok && map.ok).toBe(true);
    if (!arr.ok || !map.ok) return;
    expect(arr.services[0]!.env).toEqual({ POSTGRES_PASSWORD: 'secret', POSTGRES_DB: 'app' });
    expect(map.services[0]!.env).toEqual({ POSTGRES_PASSWORD: 'secret', POSTGRES_DB: 'app' });
  });

  it('maps multiple services and preserves a clean one alongside a flagged one', () => {
    const yaml = `
services:
  db:
    image: ${PINNED}
  cache:
    image: redis:7
`;
    const r = translateComposeToServices(yaml);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.services.map((s) => s.name)).toEqual(['db']);
    expect(r.invalid.map((i) => i.name)).toEqual(['cache']);
  });

  it('extracts the container port from short syntax host:container and a bare number', () => {
    const yaml = `
services:
  a:
    image: ${PINNED}
    ports:
      - "5432:5432"
  b:
    image: ${PINNED_REDIS}
    ports:
      - 6379
`;
    const r = translateComposeToServices(yaml);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const byName = Object.fromEntries(r.services.map((s) => [s.name, s]));
    expect(byName['a']!.ports).toEqual([5432]);
    expect(byName['b']!.ports).toEqual([6379]);
  });

  it('returns an error result for malformed YAML — never throws', () => {
    const r = translateComposeToServices('services: : :\n  - [unbalanced');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.toLowerCase()).toContain('yaml');
  });

  it('returns an error result when the root is not a mapping', () => {
    const r = translateComposeToServices('- just\n- a\n- list');
    expect(r.ok).toBe(false);
  });

  it('returns an error result when there is no services block', () => {
    const r = translateComposeToServices('version: "3.9"\n');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.toLowerCase()).toContain('services');
  });

  it('refuses a cyclic anchor graph as too big, instead of overflowing', () => {
    // YAML alias/anchor cycle: js-yaml builds a cyclic object. Counted with each
    // alias as a full copy it never ends, so the size walk runs out and refuses
    // it. `docker compose config` refuses this file too ("cycle detected").
    const yaml = `
services:
  a: &a
    image: ${PINNED}
    self: *a
`;
    const r = translateComposeToServices(yaml);
    expect(r).toEqual({ ok: false, error: TOO_BIG });
  });
});

// ---------------------------------------------------------------------------
// Task 1.4 — profiles, commands, order, jobs, ports, storage (synthetic stack)
// ---------------------------------------------------------------------------
describe('translateComposeToServices: sharded stack', () => {
  const stack = readFileSync(
    fileURLToPath(new URL('./fixtures/sharded-stack.compose.yml', import.meta.url)),
    'utf8',
  );
  // Tag-only images live in `invalid[].draft` until the editor pins them
  // (Task 1.5); `all()` joins the drafts back in so the whole translation can
  // be asserted.
  const e2e = () => {
    const r = translateComposeToServices(stack, { profile: 'e2e' });
    if (!r.ok) throw new Error(r.error);
    return r;
  };
  const all = () => {
    const r = e2e();
    return [
      ...r.services,
      ...r.invalid.flatMap((i) => (i.draft ? [i.draft] : [])),
    ];
  };
  const byName = (n: string) => {
    const s = all().find((x) => x.name === n);
    if (!s) throw new Error(`no ${n}`);
    return s;
  };

  it('imports only the chosen profile and lists all profiles', () => {
    const r = e2e();
    expect(r.profiles.sort()).toEqual(['dev', 'e2e', 'test']);
    const names = all().map((s) => s.name);
    expect(names).toContain('emulator');
    expect(names).not.toContain('app');
    const dev = translateComposeToServices(stack, { profile: 'dev' });
    if (!dev.ok) throw new Error(dev.error);
    const devNames = [...dev.services, ...dev.invalid.flatMap((i) => (i.draft ? [i.draft] : []))].map(
      (s) => s.name,
    );
    expect(devNames).toEqual(['redis']);
  });

  it('a string profiles value is a one-item list, and an empty name means "no profile chosen"', () => {
    const yaml = `
services:
  emu:
    image: ${PINNED}
    profiles: e2e
  db:
    image: ${PINNED_REDIS}
  blank:
    image: ${PINNED}
    profiles: ""
  blank-list:
    image: ${PINNED}
    profiles: [""]
  blank-or-e2e:
    image: ${PINNED}
    profiles: ["", e2e]
`;
    // Matches `docker compose config` (v5.5.0): "" is enabled only when no
    // profile is chosen, and never shows up as a pickable profile.
    const none = translateComposeToServices(yaml);
    if (!none.ok) throw new Error(none.error);
    expect(none.profiles).toEqual(['e2e']);
    expect(none.services.map((s) => s.name)).toEqual(['db', 'blank', 'blank-list', 'blank-or-e2e']);
    const e2e = translateComposeToServices(yaml, { profile: 'e2e' });
    if (!e2e.ok) throw new Error(e2e.error);
    expect(e2e.services.map((s) => s.name)).toEqual(['emu', 'db', 'blank-or-e2e']);
  });

  it('keeps command and entrypoint and unescapes $$', () => {
    const init = byName('configsvr-init');
    expect(init.entrypoint).toEqual(['/bin/bash', '-c']);
    expect(init.command?.at(-1)).toContain('mongo --host ${CONFIGSVR_HOST}:27019');
    expect(init.command?.at(-1)).not.toContain('$$');
    // a string command is split without a shell
    expect(byName('shard0').command).toEqual([
      'mongod', '--shardsvr', '--replSet', 'shard0', '--port', '27018', '--bind_ip_all',
    ]);
  });

  it('orders by depends_on: config → init → shard → init → mongos → init → rest', () => {
    const r = e2e();
    expect(r.order).toEqual([
      'configsvr', 'configsvr-init', 'shard0', 'shard-init', 'mongos', 'mongo-init',
      'kafka', 'redis', 'emulator',
    ]);
  });

  it('restart "no" becomes a job', () => {
    expect(byName('configsvr-init').job).toBe(true);
    expect(byName('shard-init').job).toBe(true);
    expect(byName('mongo-init').job).toBe(true);
    expect(byName('mongos').job).toBeUndefined();
    expect(byName('configsvr-init').publishedPorts).toBeUndefined();
  });

  it('keeps published and target ports', () => {
    expect(byName('mongos').publishedPorts).toEqual([{ published: 47017, target: 27017 }]);
    expect(byName('kafka').publishedPorts).toEqual([{ published: 9294, target: 9094 }]);
    expect(byName('kafka').ports).toEqual([9092, 9094]);
    // same-number ports need no forward
    expect(byName('emulator').publishedPorts).toBeUndefined();
  });

  it('tmpfs and named volumes become writable paths, plus /tmp', () => {
    expect(byName('redis').writablePaths).toEqual(['/data', '/tmp']);
    expect(byName('shard0').writablePaths).toEqual(['/data/db', '/tmp']);
    expect(byName('configsvr').writablePaths).toEqual(['/data/configdb', '/tmp']);
    expect(byName('emulator').writablePaths).toEqual(['/tmp']);
  });

  it("the design's stack imports exactly as before: nothing added", () => {
    // A config server on /data/configdb, a shard on /data/db, a mongos router,
    // client jobs and redis on /data: each already has what it writes, or isn't
    // the image's own server.
    expect(e2e().added).toEqual([]);
    expect(e2e().notAdded).toEqual([]);
  });

  it('a service with no health check gets a TCP check on its first port', () => {
    expect(byName('emulator').healthcheck).toEqual({ kind: 'tcp', port: 8085 });
    expect(byName('redis').healthcheck).toEqual({ kind: 'tcp', port: 6379 });
    expect(byName('configsvr-init').healthcheck).toBeUndefined();
  });

  it('a source bind mount lands in appServices with reason mounts-source', () => {
    const r = translateComposeToServices(stack, { profile: 'e2e' });
    if (!r.ok) throw new Error(r.error);
    expect(r.appServices).toEqual([{ service: 'app', reason: 'mounts-source' }]);
    expect(r.drops.some((d) => d.service === 'app' && d.field === 'volumes')).toBe(true);
  });

  it('exposes an unpinned-image service as a draft, valid except for the pin', () => {
    const r = e2e();
    const inv = r.invalid.find((i) => i.name === 'redis');
    expect(inv?.image).toBe('redis:7');
    expect(inv?.draft?.image).toBe('redis:7');
    expect(inv?.draft?.ports).toEqual([6379]);
  });

  it('refuses a depends_on cycle naming both services', () => {
    const r = translateComposeToServices(`
services:
  a:
    image: x@sha256:${'a'.repeat(64)}
    depends_on: [b]
  b:
    image: x@sha256:${'a'.repeat(64)}
    depends_on: [a]
  c:
    image: x@sha256:${'a'.repeat(64)}
`);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/cycle/i);
    expect(r.error).toContain('a, b');
    expect(r.error).not.toMatch(/\bc\b/);
  });

  it('refuses an unknown depends_on condition', () => {
    const r = translateComposeToServices(`
services:
  a:
    image: x@sha256:${'a'.repeat(64)}
  b:
    image: x@sha256:${'a'.repeat(64)}
    depends_on:
      a:
        condition: service_sleepy
`);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/Refused: b:/);
    expect(r.error).toContain('service_sleepy');
    expect(r.error).toContain('"a"');
  });

  it('unescapes $$ in environment values (list and map forms)', () => {
    const r = translateComposeToServices(`
services:
  a:
    image: x@sha256:${'a'.repeat(64)}
    environment:
      - FOO=$$x
      - BAR=\${KEEP}
  b:
    image: x@sha256:${'a'.repeat(64)}
    environment:
      BAZ: "$$y"
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.services[0]!.env).toEqual({ FOO: '$x', BAR: '${KEEP}' });
    expect(r.services[1]!.env).toEqual({ BAZ: '$y' });
  });

  it('all three init jobs use $${VAR} and reach the argv as ${VAR}', () => {
    for (const n of ['configsvr-init', 'shard-init', 'mongo-init']) {
      expect(stack).toMatch(new RegExp(`${n}:[\\s\\S]*?\\$\\$\\{`));
      expect(byName(n).command?.at(-1)).toMatch(/\$\{[A-Z_]+\}/);
      expect(byName(n).command?.at(-1)).not.toContain('$$');
    }
  });

  it('refuses a depends_on on a name not defined in the chosen profile', () => {
    const r = translateComposeToServices(`
services:
  a:
    image: x@sha256:${'a'.repeat(64)}
    depends_on: [dtaabase]
`);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('a depends_on "dtaabase"');
  });

  it('removes a depends_on on an app service from the ordering and reports it', () => {
    const r = translateComposeToServices(`
services:
  worker:
    image: node:20
    volumes: ["./src:/app"]
  db:
    image: x@sha256:${'a'.repeat(64)}
    depends_on: [worker]
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.appServices).toEqual([{ service: 'worker', reason: 'mounts-source' }]);
    expect(r.services.map((s) => s.name)).toEqual(['db']);
    expect(r.drops).toContainEqual({ service: 'db', field: 'depends_on', value: 'worker' });
  });

  it('refuses nested-alias bombs as too big, wherever they sit', () => {
    const anchors = ['a'];
    let y = 'x-a: &a [x, x, x, x, x, x, x, x, x, x]\n';
    for (let i = 1; i < 10; i++) {
      const prev = String.fromCharCode(96 + i);
      const cur = String.fromCharCode(97 + i);
      anchors.push(cur);
      y += `x-${cur}: &${cur} [${Array(10).fill('*' + prev).join(', ')}]\n`;
    }
    const svc = (extra: string) => `${y}services:\n  s:\n    image: x@sha256:${'a'.repeat(64)}\n${extra}\n`;
    for (const extra of [
      '    command: [*j]',
      '    entrypoint: [*j]',
      '    environment: { K: *j }',
      '    volumes: [*j]',
      '    privileged: *j',
    ]) {
      expect(translateComposeToServices(svc(extra))).toEqual({ ok: false, error: TOO_BIG });
    }
    // A nested element small enough to read is still never stringified: the service is refused.
    const nested = translateComposeToServices(`services:\n  s:\n    image: x@sha256:${'a'.repeat(64)}\n    command: [[x, y]]\n`);
    if (!nested.ok) throw new Error(nested.error);
    expect(nested.invalid).toEqual([{ name: 's', image: `x@sha256:${'a'.repeat(64)}`, reason: 'command/entrypoint entries must be plain strings' }]);
  });

  it('drops and reports each unsafe writable path, and the service still imports', () => {
    const long = '/' + 'x'.repeat(300);
    const r = translateComposeToServices(`
services:
  a:
    image: x@sha256:${'a'.repeat(64)}
    volumes: ["v:/", "w:/../etc", "data:/data"]
    tmpfs: ["/proc", "/dev/shm:size=1g", "scratch", "${long}", "/run"]
  b:
    image: x@sha256:${'a'.repeat(64)}
    depends_on: [a]
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.invalid).toEqual([]);
    expect(r.order).toEqual(['a', 'b']);
    expect(r.services[0]!.writablePaths).toEqual(['/run', '/data', '/tmp']);
    expect(r.drops.every((d) => d.service === 'a')).toBe(true);
    // readMounts reads tmpfs before volumes, so the drops come out in this order.
    expect(r.drops.map((d) => [d.field, d.value])).toEqual([
      ['tmpfs', '/proc'],
      ['tmpfs', '/dev/shm'],
      ['tmpfs', 'scratch'],
      ['tmpfs', expect.stringMatching(/^\/x+…$/)],
      ['volumes', '/'],
      ['volumes', '/../etc'],
    ]);
    expect(r.drops[3]!.value!.length).toBeLessThanOrEqual(200);
  });

  it('reports at most 16 unsafe paths one by one per service, then the rest together', () => {
    // One list aliased into many services: one drop per path would grow with
    // services × list length (2.4M drops, 28 s, 559 MB measured on a 61 KB
    // paste), not with the paste.
    const k = 100;
    const n = 50;
    let yaml = `x-a: &a [${Array.from({ length: k }, (_, i) => `/proc/${i}`).join(', ')}]\nservices:\n`;
    for (let i = 0; i < n; i++) yaml += `  s${i}: {image: "x@sha256:${'a'.repeat(64)}", tmpfs: *a}\n`;
    const r = translateComposeToServices(yaml);
    if (!r.ok) throw new Error(r.error);
    expect(r.services).toHaveLength(n);
    expect(r.drops).toHaveLength(n * 17);
    const s0 = r.drops.filter((d) => d.service === 's0');
    expect(s0.slice(0, 16).map((d) => d.value)).toEqual(Array.from({ length: 16 }, (_, i) => `/proc/${i}`));
    // The rest: one bounded echo per field, never dropped silently.
    expect(s0[16]).toEqual({ service: 's0', field: 'tmpfs', value: expect.stringMatching(/^\["\/proc\/16",.*…$/) });
    expect(s0[16]!.value!.length).toBeLessThanOrEqual(200);
  });

  it('never imports host bind mounts as writable paths', () => {
    const r = translateComposeToServices(`
services:
  a:
    image: x@sha256:${'a'.repeat(64)}
    volumes:
      - /abs:/y
      - \${HOME}/z:/z
      - ~/q:/q
      - ./conf:/conf:ro
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.services[0]!.writablePaths).toEqual(['/tmp']);
    expect(r.appServices).toEqual([]);
    expect(r.drops.some((d) => d.field === 'volumes')).toBe(true);
  });
});

describe('sortByDependsOn / unescapeComposeDollars', () => {
  it('keeps declaration order as the tie-break', () => {
    expect(
      sortByDependsOn([
        { name: 'z', dependsOn: [] },
        { name: 'a', dependsOn: ['z'] },
        { name: 'm', dependsOn: [] },
      ]),
    ).toEqual({ order: ['z', 'a', 'm'] });
  });
  it('unescapes $$ only', () => {
    expect(unescapeComposeDollars('$${A} $$$$ ${B}')).toBe('${A} $$ ${B}');
  });
});

describe('translateComposeToServices: one shared network (A1, spec §4.2)', () => {
  it('refuses two services on the same container port, naming both', () => {
    const r = translateComposeToServices(`
services:
  db-main:
    image: ${PINNED}
    ports: ["5432"]
  db-test:
    image: ${PINNED}
    ports: ["5433:5432"]
`);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('"db-main"');
    expect(r.error).toContain('"db-test"');
    expect(r.error).toContain('5432');
  });

  it('checks a draft whose image is not pinned yet too', () => {
    const r = translateComposeToServices(`
services:
  a:
    image: postgres:16
    ports: ["5432"]
  b:
    image: ${PINNED}
    ports: ["5432"]
`);
    expect(r.ok).toBe(false);
  });
});

describe('translateComposeToServices: a dependency that could not be imported (A2)', () => {
  const withDep = (dep: string) => `
services:
  api-db:
    image: ${PINNED}
    ports: ["5432"]
    depends_on: [${dep}]
${dep === 'db_main' ? `  db_main:
    image: ${PINNED_REDIS}
    ports: ["6379"]` : ''}${dep === 'noimage' ? `  noimage:
    ports: ["6379"]` : ''}${dep === 'cache' ? `  cache:
    image: redis:7
    ports: ["6379"]` : ''}
`;

  it('refuses the whole import when the dependency has a bad name, naming both and why', () => {
    const r = translateComposeToServices(withDep('db_main'));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('api-db');
    expect(r.error).toContain('db_main');
    expect(r.error).toMatch(/invalid service name shape/);
  });

  it('refuses the whole import when the dependency has no image', () => {
    const r = translateComposeToServices(withDep('noimage'));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('api-db');
    expect(r.error).toContain('noimage');
    expect(r.error).toMatch(/no "image"/);
  });

  it('a dependency whose image only needs pinning is fine (it is a draft, not invalid)', () => {
    const r = translateComposeToServices(withDep('cache'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.order).toEqual(['cache', 'api-db']);
    expect(r.invalid.map((i) => i.name)).toEqual(['cache']);
    expect(r.invalid[0]!.draft).toBeDefined();
  });

  it('a second name for one service (b: *x) is reported, and a dependent says why it can\'t be imported', () => {
    const file = (extra = '', profiles = '') => `
services:
  a: &x
    image: ${PINNED}${profiles}
  b: *x
${extra}`;
    const reason = 'a YAML alias of "a"; give it its own entry to import it';
    const alone = translateComposeToServices(file());
    if (!alone.ok) throw new Error(alone.error);
    expect(alone.services.map((s) => s.name)).toEqual(['a']);
    expect(alone.invalid).toEqual([{ name: 'b', reason }]);

    const dep = translateComposeToServices(file(`  c:\n    image: ${PINNED_REDIS}\n    depends_on: [b]\n`));
    expect(dep).toEqual({ ok: false, error: `Refused: c depends_on b, which can't be imported (${reason})` });

    // Outside the chosen profile, an alias is left out like its first name, not reported.
    const off = translateComposeToServices(file('', '\n    profiles: [dev]'));
    if (!off.ok) throw new Error(off.error);
    expect(off.services).toEqual([]);
    expect(off.invalid).toEqual([]);
  });

  it('a second name takes its first name\'s outcome: the app stays the app, a refusal keeps its reason', () => {
    const r = translateComposeToServices(`
services:
  web: &w
    image: ${PINNED}
    build: .
  web2: *w
  bad: &b
    image: ${PINNED}
    environment: { NESTED: [1] }
  bad2: *b
  db:
    image: ${PINNED_REDIS}
    depends_on: [web2]
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.appServices).toEqual([
      { service: 'web', reason: 'builds-image' },
      { service: 'web2', reason: 'builds-image' },
    ]);
    // A dependency on the app's second name is dropped and reported, like one on the app.
    expect(r.services.map((s) => s.name)).toEqual(['db']);
    expect(r.drops).toContainEqual({ service: 'db', field: 'depends_on', value: 'web2' });
    const bad2 = r.invalid.find((i) => i.name === 'bad2');
    expect(bad2?.reason).toMatch(/^a YAML alias of "bad", which can't be imported either \(environment values/);
  });

  it('an alias copies a refusal bounded, and never inherits a refusal of its first name\'s NAME', () => {
    const longKey = 'K'.repeat(5000);
    let yaml = `services:\n  a: &x\n    image: ${PINNED}\n    environment: { ${longKey}: v }\n`;
    for (let i = 0; i < 50; i++) yaml += `  b${i}: *x\n`;
    const r = translateComposeToServices(yaml);
    if (!r.ok) throw new Error(r.error);
    expect(r.invalid).toHaveLength(51);
    // Every reason is bounded, so 50 aliases don't copy a 5000-char key 50 times.
    for (const i of r.invalid) expect(i.reason.length).toBeLessThan(400);
    expect(r.invalid[1]!.reason).toMatch(/^a YAML alias of "a", which can't be imported either \(/);

    // `Web` is refused for its name; `web` is a fine name for the same mapping.
    const named = translateComposeToServices(`
services:
  Web: &x
    image: ${PINNED}
  web: *x
`);
    if (!named.ok) throw new Error(named.error);
    expect(named.invalid.find((i) => i.name === 'web')?.reason).toBe(
      'a YAML alias of "Web"; give it its own entry to import it',
    );
  });

  it('checks each distinct writable path once, however many services share the list', () => {
    // One list aliased into many services repeats the same strings. A schema
    // parse per entry made a 2000-path list in 1200 services (~59 KB) take
    // 3.2 s; parsing each distinct path once took ~0.4 s. Counted, not timed.
    const k = 100;
    const n = 50;
    let yaml = `x-a: &a [${Array.from({ length: k }, (_, i) => `/proc/${i}`).join(', ')}, /run]\nservices:\n`;
    for (let i = 0; i < n; i++) yaml += `  s${i}: {image: "x@sha256:${'a'.repeat(64)}", tmpfs: *a}\n`;
    const parse = vi.spyOn(WritablePathSchema, 'safeParse');
    try {
      // Twice: the cache is per translation, so a cache shared across
      // translations would undercount here, whatever ran before this test.
      for (let round = 0; round < 2; round++) {
        const r = translateComposeToServices(yaml);
        if (!r.ok) throw new Error(r.error);
        expect(r.services).toHaveLength(n);
        expect(r.services[0]!.writablePaths).toEqual(['/run', '/tmp']);
      }
      expect(parse).toHaveBeenCalledTimes(2 * (k + 1));
    } finally {
      parse.mockRestore();
    }
  });

  it('reads a service mapping once, however many names alias it', () => {
    const n = 127;
    let yaml = `services:\n  s0: &x\n    image: ${PINNED}\n    privileged: true\n    volumes: [${Array(500).fill('a:/b').join(', ')}]\n`;
    for (let i = 1; i <= n; i++) yaml += `  s${i}: *x\n`;
    const r = translateComposeToServices(yaml);
    if (!r.ok) throw new Error(r.error);
    expect(r.services.map((s) => s.name)).toEqual(['s0']);
    expect(r.invalid).toHaveLength(n);
    // Read once, under s0: a second name adds no drop of its own.
    expect(r.drops.filter((d) => d.field === 'privileged')).toEqual([{ service: 's0', field: 'privileged', value: 'true' }]);
  });

  it('checks a long image shared by several services in linear time', () => {
    // main: ~1.2 s per service on this 40 KB image (one quadratic digest check each).
    let yaml = `x-i: &i "${'@sha256:'.repeat(5000)}"\nservices:\n`;
    for (let i = 0; i < 4; i++) yaml += `  s${i}: {image: *i}\n`;
    const t0 = performance.now();
    const r = translateComposeToServices(yaml);
    if (!r.ok) throw new Error(r.error);
    expect(r.invalid.map((x) => [x.name, x.draft !== undefined])).toEqual([['s0', true], ['s1', true], ['s2', true], ['s3', true]]);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe('translateComposeToServices: which service is the person\'s own app (A3)', () => {
  it('a config FILE bind (./init.sql, ./nginx.conf) is dropped and reported; the service imports', () => {
    const r = translateComposeToServices(`
services:
  db:
    image: ${PINNED}
    ports: ["5432"]
    volumes: ["./init.sql:/docker-entrypoint-initdb.d/init.sql"]
  web:
    image: ${PINNED_REDIS}
    ports: ["80"]
    volumes:
      - type: bind
        source: ./nginx.conf
        target: /etc/nginx/nginx.conf
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.appServices).toEqual([]);
    expect(r.services.map((s) => s.name).sort()).toEqual(['db', 'web']);
    expect(r.drops.filter((d) => d.field === 'volumes').map((d) => d.service).sort()).toEqual(['db', 'web']);
  });

  it('a source DIRECTORY bind (no extension, or a trailing slash, or ".") marks the app', () => {
    for (const source of ['./src', './data/', '.', '../shared']) {
      const r = translateComposeToServices(`
services:
  app:
    image: ${PINNED}
    volumes: ["${source}:/app"]
`);
      if (!r.ok) throw new Error(r.error);
      expect(r.appServices).toEqual([{ service: 'app', reason: 'mounts-source' }]);
    }
  });

  it('a data folder or a hidden-name bind is not your app: dropped and reported, and the service imports', () => {
    const r = translateComposeToServices(`
services:
  db:
    image: ${PINNED}
    ports: ["5432"]
    volumes: ["./pgdata:/var/lib/postgresql/data"]
  cache:
    image: ${PINNED_REDIS}
    ports: ["6379"]
    volumes:
      - type: bind
        source: ./data/redis
        target: /data
  web:
    image: x@sha256:${'a'.repeat(64)}
    ports: ["8080"]
    volumes: ["./.env:/app/.env", "./.config:/root/.config"]
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.appServices).toEqual([]);
    expect(r.services.map((s) => s.name)).toEqual(['db', 'cache', 'web']);
    expect(r.drops.filter((d) => d.field === 'volumes').map((d) => d.service)).toEqual(['db', 'cache', 'web']);
    // The binds themselves never cross. The database's own data folder comes
    // from the known-image list, and it starts empty.
    expect(r.services.map((s) => s.writablePaths)).toEqual([
      ['/var/lib/postgresql/data', '/var/run/postgresql', '/tmp'],
      ['/data', '/tmp'],
      ['/tmp'],
    ]);
  });

  it('the project root is your app even when it lands on a data path', () => {
    const r = translateComposeToServices(`
services:
  docs:
    image: ${PINNED}
    volumes: [".:/data"]
  tool:
    image: ${PINNED}
    volumes: ["../:/var/lib/app"]
  pg:
    image: ${PINNED}
    volumes: ["./pgdata/.:/var/lib/postgresql/data"]
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.appServices).toEqual([
      { service: 'docs', reason: 'mounts-source' },
      { service: 'tool', reason: 'mounts-source' },
    ]);
    // A trailing `/.` names the folder before it, not the project root.
    expect(r.services.map((s) => s.name)).toEqual(['pg']);
  });

  it('a service with build: is the app even without a bind mount', () => {
    const r = translateComposeToServices(`
services:
  api:
    build: .
    image: ${PINNED}
  db:
    image: ${PINNED_REDIS}
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.appServices).toEqual([{ service: 'api', reason: 'builds-image' }]);
    expect(r.services.map((s) => s.name)).toEqual(['db']);
  });
});

describe('translateComposeToServices: known service images (TASK-1241)', () => {
  const PG = { PGDATA: '/var/lib/postgresql/data/pgdata' };
  // The plan's exact copy (TASK-1277, C4 and C7), as the admin reads it.
  const C4 =
    "We couldn't add the folders it needs (/var/lib/postgresql/data, /var/run/postgresql): a service can have at most 16 writable paths, counting the /tmp every service gets. Take out ones it doesn't need, then paste the file again.";
  const C7 =
    "Postgres can't set up its data folder: this file puts a volume inside /var/lib/postgresql/data/pgdata, where Postgres needs to create its data folder for itself. Take that volume out, then paste the file again.";

  it('a plain postgres gets its folders and PGDATA, and says so', () => {
    const r = translateComposeToServices(`
services:
  db:
    image: ${PINNED}
    environment:
      POSTGRES_PASSWORD: secret
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.services[0]!.writablePaths).toEqual(['/var/lib/postgresql/data', '/var/run/postgresql', '/tmp']);
    expect(r.services[0]!.env).toEqual({ POSTGRES_PASSWORD: 'secret', ...PG });
    expect(r.added).toStrictEqual([
      {
        service: 'db',
        writablePaths: ['/var/lib/postgresql/data', '/var/run/postgresql'],
        env: PG,
        why: expect.any(String),
      },
    ]);
  });

  it('a postgres 18 tag with the old named volume gets an explicit PGDATA', () => {
    // 18's entrypoint refuses to start on a writable 17-style data folder
    // unless PGDATA is set explicitly.
    const r = translateComposeToServices(`
services:
  db:
    image: postgres:18
    volumes: ["pgdata:/var/lib/postgresql/data"]
`);
    if (!r.ok) throw new Error(r.error);
    const draft = r.invalid[0]!.draft!;
    expect(draft.writablePaths).toEqual(['/var/lib/postgresql/data', '/var/run/postgresql', '/tmp']);
    expect(draft.env.PGDATA).toBe('/var/lib/postgresql/data/pgdata');
    expect(r.added[0]!.writablePaths).toEqual(['/var/run/postgresql']);
  });

  it('a volume mounted at PGDATA itself gets PGDATA one folder deeper, never on the mount root', () => {
    // The copy-pasted "PGDATA + a volume at PGDATA" shape. A mount root is
    // owned by root, so initdb can't chmod it.
    const r = translateComposeToServices(`
services:
  db:
    image: ${PINNED}
    environment:
      PGDATA: /var/lib/postgresql/data/pgdata
    volumes: ["db-data:/var/lib/postgresql/data/pgdata"]
`);
    if (!r.ok) throw new Error(r.error);
    const svc = r.services[0] ?? r.invalid[0]!.draft!;
    expect(svc.writablePaths).toEqual(['/var/lib/postgresql/data/pgdata', '/var/run/postgresql', '/tmp']);
    expect(svc.env.PGDATA).toBe('/var/lib/postgresql/data/pgdata/pgdata');
    expect(r.added[0]!.env).toEqual({ PGDATA: '/var/lib/postgresql/data/pgdata/pgdata' });
  });

  it('additions are reported in start order, only for services that import', () => {
    const r = translateComposeToServices(`
services:
  pg:
    image: ${PINNED}
    depends_on: [cache]
  cache:
    image: ${PINNED_REDIS}
  Bad:
    image: ${PINNED}
`);
    if (!r.ok) throw new Error(r.error);
    // The descriptor refuses `Bad` for its name.
    expect(r.invalid.map((i) => i.name)).toEqual(['Bad']);
    expect(r.added.map((a) => a.service)).toEqual(['cache', 'pg']);
    expect(r.added[0]).toStrictEqual({ service: 'cache', writablePaths: ['/data'], why: expect.any(String) });
  });

  it("a job, or a service with its own entrypoint, isn't the image's server: nothing added", () => {
    const r = translateComposeToServices(`
services:
  migrate:
    image: ${PINNED}
    restart: "no"
  wrapped:
    image: ${PINNED_REDIS}
    entrypoint: ["/bin/sh", "-c"]
    command: ["redis-server"]
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.services.map((s) => [s.name, s.writablePaths])).toEqual([
      ['migrate', ['/tmp']],
      ['wrapped', ['/tmp']],
    ]);
    expect(r.added).toEqual([]);
  });

  it('an alias adds nothing of its own', () => {
    const r = translateComposeToServices(`
services:
  a: &a { image: ${PINNED} }
  b: *a
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.added.map((x) => x.service)).toEqual(['a']);
  });

  it('a postgres at the path cap still imports, with nothing added', () => {
    const full = Array.from({ length: 15 }, (_, i) => `/s-MARK${i}`);
    const r = translateComposeToServices(`
services:
  db:
    image: ${PINNED}
    tmpfs: [${full.join(', ')}]
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.services[0]!.writablePaths).toEqual([...full, '/tmp']);
    expect(r.services[0]!.env).toStrictEqual({});
    expect(r.added).toEqual([]);
    expect(r.notAdded).toStrictEqual([{ service: 'db', why: C4 }]);
    // The note lists the table's folders, never the file's own.
    expect(JSON.stringify(r.notAdded)).not.toContain('MARK');
  });

  it('a bare pg_isready health check gets -U postgres, and says so', () => {
    const r = translateComposeToServices(`
services:
  db:
    image: ${PINNED}
    ports: ["5432:5432"]
    healthcheck:
      test: ["CMD", "pg_isready"]
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.services[0]!.healthcheck).toStrictEqual({ kind: 'exec', command: ['pg_isready', '-U', 'postgres'] });
    expect(r.added[0]!.why).toContain('"-U postgres"');
  });

  it('a pg_isready that names its user, or a CMD-SHELL one, stays as the file has it', () => {
    const named = translateComposeToServices(`
services:
  db:
    image: ${PINNED}
    ports: ["5432:5432"]
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "app"]
`);
    if (!named.ok) throw new Error(named.error);
    expect(named.services[0]!.healthcheck).toStrictEqual({ kind: 'exec', command: ['pg_isready', '-U', 'app'] });
    expect(named.added[0]!.why).not.toContain('health check');
    // The most common Postgres check. A shell string can't be modelled without
    // a shell, so it is still dropped for the tcp default, with no -U and no
    // health-check sentence.
    const shell = translateComposeToServices(`
services:
  db:
    image: ${PINNED}
    ports: ["5432:5432"]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
`);
    if (!shell.ok) throw new Error(shell.error);
    expect(shell.services[0]!.healthcheck).toStrictEqual({ kind: 'tcp', port: 5432 });
    expect(shell.added[0]!.why).not.toContain('health check');
  });

  it('the Postgres builds and the JVM Kafka image import with their folders', () => {
    const r = translateComposeToServices(`
services:
  vec:
    image: docker.io/pgvector/pgvector@sha256:${'c'.repeat(64)}
  kafka:
    image: docker.io/apache/kafka@sha256:${'d'.repeat(64)}
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.services.map((s) => [s.name, s.writablePaths])).toEqual([
      ['vec', ['/var/lib/postgresql/data', '/var/run/postgresql', '/tmp']],
      ['kafka', ['/var/lib/kafka/data', '/opt/kafka/config', '/opt/kafka/logs', '/mnt/shared/config', '/tmp']],
    ]);
    expect(r.services[0]!.env).toStrictEqual(PG);
  });

  it('a volume inside the usual PGDATA is reported, not worked around', () => {
    const r = translateComposeToServices(`
services:
  db:
    image: ${PINNED}
    volumes: ["wal:/var/lib/postgresql/data/pgdata/pg_wal"]
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.services[0]!.writablePaths).toEqual(['/var/lib/postgresql/data/pgdata/pg_wal', '/tmp']);
    expect(r.services[0]!.env).toStrictEqual({});
    expect(r.added).toEqual([]);
    expect(r.notAdded).toStrictEqual([{ service: 'db', why: C7 }]);
  });

  it('notes are in start order, only for services that import', () => {
    const full = Array.from({ length: 15 }, (_, i) => `/c${i}`);
    const r = translateComposeToServices(`
services:
  pg:
    image: ${PINNED}
    volumes: ["wal:/var/lib/postgresql/data/pgdata/pg_wal"]
    depends_on: [cache]
  cache:
    image: ${PINNED_REDIS}
    tmpfs: [${full.join(', ')}]
  Bad:
    image: ${PINNED}
    volumes: ["wal:/var/lib/postgresql/data/pgdata/pg_wal"]
`);
    if (!r.ok) throw new Error(r.error);
    // The descriptor refuses `Bad` for its name.
    expect(r.invalid.map((i) => i.name)).toEqual(['Bad']);
    expect(r.notAdded.map((n) => n.service)).toEqual(['cache', 'pg']);
  });

  it('a service whose image only needs pinning still gets its note (it is a draft)', () => {
    const r = translateComposeToServices(`
services:
  db:
    image: postgres:17
    volumes: ["wal:/var/lib/postgresql/data/pgdata/pg_wal"]
`);
    if (!r.ok) throw new Error(r.error);
    expect(r.invalid[0]!.draft).toBeDefined();
    expect(r.notAdded).toStrictEqual([{ service: 'db', why: C7 }]);
  });
});

describe('translateComposeToServices: bounded work on a hostile file (TASK-1270)', () => {
  // Each case asserts its outcome exactly first; the time bound comes second.
  const timed = (yaml: string) => {
    const t0 = performance.now();
    const r = translateComposeToServices(yaml);
    return { r, ms: performance.now() - t0 };
  };

  it('reads 128 services, and refuses 129 names, counting names in other profiles', () => {
    let yaml = 'services:\n';
    for (let i = 0; i < 128; i++) yaml += `  s${i}: {image: "${PINNED}"}\n`;
    const read = timed(yaml);
    if (!read.r.ok) throw new Error(read.r.error);
    expect(read.r.services).toHaveLength(128);
    expect(read.ms).toBeLessThan(1000);

    // Only s0 is in the default profile; the other 128 names still count.
    let many = `services:\n  s0: {image: "${PINNED}"}\n`;
    for (let i = 1; i < 129; i++) many += `  s${i}: {image: "${PINNED}", profiles: [other]}\n`;
    const refused = timed(many);
    expect(refused.r).toEqual({ ok: false, error: 'Refused: it has 129 services, and we can read up to 128' });
    expect(refused.ms).toBeLessThan(1000);
  });

  it('refuses shared values that expand past the budget: merge keys, and a wide mapping in a dropped field', () => {
    let merged = `x-b: &b\n  image: "${PINNED}"\n  volumes: [${Array(10_000).fill('a:/b').join(', ')}]\nservices:\n`;
    for (let i = 0; i < 128; i++) merged += `  s${i}: {<<: *b}\n`;
    const m = timed(merged);
    expect(m.r).toEqual({ ok: false, error: TOO_BIG });
    expect(m.ms).toBeLessThan(1000);

    let wide = `x-m: &m {${Array.from({ length: 20_000 }, (_, k) => `k${k}: 1`).join(', ')}}\nservices:\n`;
    for (let i = 0; i < 10; i++) wide += `  s${i}: {image: "${PINNED}", privileged: *m}\n`;
    const w = timed(wide);
    expect(w.r).toEqual({ ok: false, error: TOO_BIG });
    expect(w.ms).toBeLessThan(1000);
  });

  it('reads shared values that stay under the budget', () => {
    let yaml = `x-v: &v [${Array(1000).fill('a:/b').join(', ')}]\nservices:\n`;
    for (let i = 0; i < 100; i++) yaml += `  s${i}: {image: "${PINNED}", volumes: *v}\n`;
    const { r, ms } = timed(yaml);
    if (!r.ok) throw new Error(r.error);
    expect(r.services).toHaveLength(100);
    expect(ms).toBeLessThan(1000);
  });

  it('a big honest file still imports', () => {
    // 128 services sharing 32 long settings through a merge key: ~513K units, under the budget.
    let yaml = 'x-defaults: &defaults\n  restart: unless-stopped\n  environment:\n';
    for (let k = 0; k < 32; k++) yaml += `    SOME_SETTING_NAME_${String(k).padStart(2, '0')}: "${'v'.repeat(100)}"\n`;
    yaml += 'services:\n';
    for (let i = 0; i < 128; i++) {
      yaml += `  s${i}:\n    <<: *defaults\n    image: "docker.io/library/app${i}@sha256:${'a'.repeat(64)}"\n`;
    }
    const { r, ms } = timed(yaml);
    if (!r.ok) throw new Error(r.error);
    expect(r.services).toHaveLength(128);
    // The shared settings crossed into every service, not just the names.
    expect(r.services.every((s) => Object.keys(s.env).length === 32)).toBe(true);
    expect(ms).toBeLessThan(1000);
  });

  it('reads 64 profiles and refuses 65', () => {
    const file = (count: number) =>
      `services:\n  s0: {image: "${PINNED}", profiles: [${Array.from({ length: count }, (_, i) => `p${i}`).join(', ')}]}\n`;
    const read = timed(file(64));
    if (!read.r.ok) throw new Error(read.r.error);
    expect(read.r.profiles).toHaveLength(64);
    expect(read.ms).toBeLessThan(1000);

    const refused = timed(file(65));
    expect(refused.r).toEqual({ ok: false, error: 'Refused: it names more than 64 profiles' });
    expect(refused.ms).toBeLessThan(1000);
  });

  it('reports a dependency on the app once, however often it is listed', () => {
    let yaml = `x-d: &d [${Array(1000).fill('app').join(', ')}]\nservices:\n  app: {volumes: ["./src:/app"]}\n`;
    for (let i = 0; i < 50; i++) yaml += `  s${i}: {image: "${PINNED}", depends_on: *d}\n`;
    const { r, ms } = timed(yaml);
    if (!r.ok) throw new Error(r.error);
    expect(r.drops.filter((d) => d.field === 'depends_on')).toEqual(
      Array.from({ length: 50 }, (_, i) => ({ service: `s${i}`, field: 'depends_on', value: 'app' })),
    );
    // The start order is unchanged: declaration order, the app left out.
    expect(r.order).toEqual(Array.from({ length: 50 }, (_, i) => `s${i}`));
    expect(ms).toBeLessThan(1000);
  });
});
