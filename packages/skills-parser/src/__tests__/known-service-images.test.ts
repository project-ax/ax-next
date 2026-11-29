import { describe, it, expect } from 'vitest';
import {
  KNOWN_SERVICE_IMAGES,
  dockerHubRepo,
  fitKnownImage,
  type KnownImageInput,
} from '../known-service-images.js';
import { WritablePathSchema } from '../service-descriptor.js';

const base = { isJob: false, writablePaths: [] as string[], env: {} as Record<string, string> };
const PG = { PGDATA: '/var/lib/postgresql/data/pgdata' };
const PG_FOLDERS = ['/var/lib/postgresql/data', '/var/run/postgresql'];
const DIGEST = `sha256:${'a'.repeat(64)}`;

/** All or nothing: no path, no env change, no report, and the input env itself. */
function expectNoFit(input: KnownImageInput) {
  const fit = fitKnownImage(input);
  expect(fit).toStrictEqual({ add: [], env: input.env });
  expect(fit.env).toBe(input.env);
}

describe('dockerHubRepo', () => {
  it.each([
    ['postgres', 'postgres'],
    ['postgres:17-alpine', 'postgres'],
    ['library/postgres:16', 'postgres'],
    [`docker.io/library/postgres@${DIGEST}`, 'postgres'],
    ['docker.io/postgres:17', 'postgres'],
    ['index.docker.io/library/postgres', 'postgres'],
    ['registry-1.docker.io/library/postgres:18', 'postgres'],
    ['Docker.IO/library/postgres:17', 'postgres'],
    [`postgres:17@${DIGEST}`, 'postgres'],
    ['apache/kafka-native:3.9.0', 'apache/kafka-native'],
  ])('dockerHubRepo reads every Docker Hub spelling: %s', (ref, repo) => {
    expect(dockerHubRepo(ref)).toBe(repo);
  });

  it('dockerHubRepo knows no other registry', () => {
    for (const ref of [
      'ghcr.io/acme/postgres:17',
      'mirror.gcr.io/library/postgres',
      'localhost:5000/postgres',
      'localhost/postgres',
      '',
      'postgres:' + '1'.repeat(250),
    ]) {
      expect(dockerHubRepo(ref), ref).toBeUndefined();
    }
    // Official images are one name deep under `library/`.
    expect(dockerHubRepo('library/apache/kafka-native:3.9.0')).toBe('library/apache/kafka-native');
    // 255 characters is the longest ref we read; one more matches nothing.
    expect(dockerHubRepo('postgres:' + '1'.repeat(246))).toBe('postgres');
    expect(dockerHubRepo('postgres:' + '1'.repeat(247))).toBeUndefined();
  });
});

describe('fitKnownImage', () => {
  it('postgres with nothing declared gets its data folder, its socket folder and PGDATA', () => {
    const env = { POSTGRES_PASSWORD: 'x' };
    expect(fitKnownImage({ ...base, image: 'postgres:17', env })).toStrictEqual({
      add: PG_FOLDERS,
      env: { POSTGRES_PASSWORD: 'x', ...PG },
      addition: { writablePaths: PG_FOLDERS, env: PG, why: expect.any(String) },
    });
    // The input is never written to.
    expect(env).toStrictEqual({ POSTGRES_PASSWORD: 'x' });
  });

  it('postgres with its data folder declared gets only the socket folder and PGDATA', () => {
    // As declared, with a trailing slash, and the 18 layout (a folder above).
    for (const own of ['/var/lib/postgresql/data', '/var/lib/postgresql/data/', '/var/lib/postgresql']) {
      expect(fitKnownImage({ ...base, image: 'postgres:17', writablePaths: [own] }), own).toStrictEqual({
        add: ['/var/run/postgresql'],
        env: PG,
        addition: { writablePaths: ['/var/run/postgresql'], env: PG, why: expect.any(String) },
      });
    }
  });

  it('keeps a PGDATA that already sits inside a writable folder', () => {
    // The value we'd set ourselves, and one of the file's own choosing.
    for (const value of ['/var/lib/postgresql/data/pgdata', '/var/lib/postgresql/data/db']) {
      const env = { PGDATA: value };
      const fit = fitKnownImage({ ...base, image: 'postgres:17', writablePaths: ['/var/lib/postgresql/data'], env });
      expect(fit.add, value).toEqual(['/var/run/postgresql']);
      expect(fit.env, value).toBe(env);
      // toStrictEqual: the report has no `env` key at all.
      expect(fit.addition, value).toStrictEqual({ writablePaths: ['/var/run/postgresql'], why: expect.any(String) });
    }

    // Already the value we'd set: only its folder is missing, and env isn't reported.
    const already = { ...PG };
    expect(fitKnownImage({ ...base, image: 'postgres:17', env: already })).toStrictEqual({
      add: PG_FOLDERS,
      env: already,
      addition: { writablePaths: PG_FOLDERS, why: expect.any(String) },
    });
  });

  it('moves a PGDATA that is the writable folder itself, or outside any', () => {
    const moved = {
      add: PG_FOLDERS,
      env: PG,
      addition: { writablePaths: PG_FOLDERS, env: PG, why: expect.any(String) },
    };
    expect(
      fitKnownImage({ ...base, image: 'postgres:17', writablePaths: ['/data/postgres'], env: { PGDATA: '/data/postgres' } }),
    ).toStrictEqual(moved);
    expect(fitKnownImage({ ...base, image: 'postgres:17', env: { PGDATA: '/srv/pg' } })).toStrictEqual(moved);
    // `..` climbs out of the writable folder, so the data would land on the read-only root.
    expect(
      fitKnownImage({ ...base, image: 'postgres:17', writablePaths: ['/data'], env: { PGDATA: '/data/../srv/pg' } }),
    ).toStrictEqual(moved);
  });

  it("applies only when the service runs the image's own server", () => {
    for (const command of [
      undefined,
      ['postgres', '-c', 'fsync=off'],
      ['-c', 'fsync=off'],
      ['/usr/lib/postgresql/17/bin/postgres'],
    ]) {
      expect(fitKnownImage({ ...base, image: 'postgres:17', command }).add, String(command)).toEqual(PG_FOLDERS);
    }
    expect(fitKnownImage({ ...base, image: 'postgres:17', command: ['psql', '-h', 'db'] }).addition).toBeUndefined();
    expect(fitKnownImage({ ...base, image: 'postgres:17', entrypoint: ['/bin/sh', '-c'] }).addition).toBeUndefined();
    expect(fitKnownImage({ ...base, image: 'postgres:17', isJob: true }).addition).toBeUndefined();
    expect(
      fitKnownImage({ ...base, image: 'mongo:7', command: ['mongos', '--configdb', 'cfg/c:27019'] }).addition,
    ).toBeUndefined();
    // No server list means only the image's default command counts: kafka-native's
    // image has no entrypoint that would hand a flag to its server.
    expect(fitKnownImage({ ...base, image: 'apache/kafka-native:3.9.0', command: ['--help'] }).addition).toBeUndefined();
  });

  it('redis gets /data unless it has it', () => {
    expect(fitKnownImage({ ...base, image: 'redis:7' })).toStrictEqual({
      add: ['/data'],
      env: {},
      addition: { writablePaths: ['/data'], why: expect.any(String) },
    });
    expect(fitKnownImage({ ...base, image: 'redis:7', command: ['redis-server', '--appendonly', 'yes'] }).add).toEqual([
      '/data',
    ]);
    expect(fitKnownImage({ ...base, image: 'redis:7', writablePaths: ['/data'] }).addition).toBeUndefined();
  });

  it('mongo gets /data/db unless the file already keeps data under /data', () => {
    expect(fitKnownImage({ ...base, image: 'mongo:7' }).add).toEqual(['/data/db']);
    // A sibling folder that merely shares the prefix is not under /data.
    expect(fitKnownImage({ ...base, image: 'mongo:7', writablePaths: ['/database'] }).add).toEqual(['/data/db']);
    expect(
      fitKnownImage({
        ...base,
        image: 'mongo:4.4',
        command: ['mongod', '--configsvr'],
        writablePaths: ['/data/configdb'],
      }).addition,
    ).toBeUndefined();
  });

  it('kafka-native gets its four folders', () => {
    expect(fitKnownImage({ ...base, image: 'apache/kafka-native:3.9.0' }).add).toEqual([
      '/var/lib/kafka/data',
      '/opt/kafka/config',
      '/opt/kafka/logs',
      '/mnt/shared/config',
    ]);
  });

  it("images we don't know get nothing", () => {
    for (const image of [
      'pgvector/pgvector:pg17',
      'bitnami/postgresql:17',
      'apache/kafka:3.9.0',
      'example/kafka:latest',
      'node:20',
      'ghcr.io/acme/postgres:17',
    ]) {
      const env = { POSTGRES_PASSWORD: 'x' };
      const fit = fitKnownImage({ ...base, image, env });
      expect(fit.add, image).toEqual([]);
      expect(fit.addition, image).toBeUndefined();
      expect(fit.env, image).toBe(env);
    }
  });

  it('adds all or nothing, within 16 paths and 32 env entries', () => {
    const full = Array.from({ length: 15 }, (_, i) => `/s${i}`); // 16 with /tmp
    // No room for two folders: PGDATA must not move without its folder either.
    expectNoFit({ ...base, image: 'postgres:17', writablePaths: full });
    expectNoFit({ ...base, image: 'postgres:17', writablePaths: full.slice(0, 14) }); // room for one, needs two
    expect(fitKnownImage({ ...base, image: 'redis:7', writablePaths: full.slice(0, 14) }).add).toEqual(['/data']);
    // Distinct paths count, and the file's own /tmp is the one every service gets.
    expect(
      fitKnownImage({ ...base, image: 'redis:7', writablePaths: [...full.slice(0, 14), '/s0', '/tmp'] }).add,
    ).toEqual(['/data']);

    const env = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`K${i}`, 'v']));
    expectNoFit({ ...base, image: 'postgres:17', writablePaths: PG_FOLDERS, env: env(32) });
    // Moving a PGDATA the file already set adds no entry, so a full env still fits.
    expect(
      fitKnownImage({ ...base, image: 'postgres:17', env: { ...env(31), PGDATA: '/srv/pg' } }).env,
    ).toStrictEqual({ ...env(31), ...PG });
    // PGDATA as the 32nd entry still fits.
    expect(fitKnownImage({ ...base, image: 'postgres:17', writablePaths: PG_FOLDERS, env: env(31) }).env).toStrictEqual({
      ...env(31),
      ...PG,
    });
  });

  it('never leaves PGDATA on a mount root: a folder mounted at our usual PGDATA goes one deeper', () => {
    const DEEP = { PGDATA: '/var/lib/postgresql/data/pgdata/pgdata' };
    // The "volume at PGDATA" copy-paste shape, with PGDATA set and unset.
    for (const env of [{ PGDATA: '/var/lib/postgresql/data/pgdata' }, {}]) {
      expect(
        fitKnownImage({ ...base, image: 'postgres:17', writablePaths: ['/var/lib/postgresql/data/pgdata'], env }),
      ).toStrictEqual({
        add: ['/var/run/postgresql'],
        env: DEEP,
        addition: { writablePaths: ['/var/run/postgresql'], env: DEEP, why: expect.any(String) },
      });
    }
    // Nested mounts: PGDATA is the inner mount root, so it isn't kept.
    expect(
      fitKnownImage({
        ...base,
        image: 'postgres:17',
        writablePaths: ['/var/lib/postgresql/data', '/var/lib/postgresql/data/pgdata'],
        env: { PGDATA: '/var/lib/postgresql/data/pgdata' },
      }).env,
    ).toStrictEqual(DEEP);
  });

  it('counts the /tmp every service gets as a folder PGDATA may sit in', () => {
    const env = { PGDATA: '/tmp/pgdata' };
    const fit = fitKnownImage({ ...base, image: 'postgres:17', env });
    expect(fit.add).toEqual(['/var/run/postgresql']);
    expect(fit.env).toBe(env);
    // The same as writing /tmp out.
    expect(fitKnownImage({ ...base, image: 'postgres:17', writablePaths: ['/tmp'], env }).env).toBe(env);
    // /tmp itself is a mount root.
    expect(fitKnownImage({ ...base, image: 'postgres:17', env: { PGDATA: '/tmp' } }).env).toStrictEqual(PG);
  });

  it('the PGDATA it ends with is strictly inside a writable folder and is none of them', () => {
    const cases: Array<Pick<KnownImageInput, 'writablePaths' | 'env'>> = [
      { writablePaths: [], env: {} },
      { writablePaths: ['/var/lib/postgresql/data'], env: {} },
      { writablePaths: ['/var/lib/postgresql'], env: {} },
      { writablePaths: ['/var/lib/postgresql/data/pgdata'], env: {} },
      { writablePaths: ['/var/lib/postgresql/data/pgdata'], env: { PGDATA: '/var/lib/postgresql/data/pgdata' } },
      { writablePaths: ['/var/lib/postgresql/data', '/var/lib/postgresql/data/pgdata'], env: {} },
      { writablePaths: ['/data/postgres'], env: { PGDATA: '/data/postgres' } },
      { writablePaths: ['/data/postgres'], env: { PGDATA: '/data/postgres/db' } },
      { writablePaths: [], env: { PGDATA: '/srv/pg' } },
      { writablePaths: [], env: { PGDATA: '/tmp' } },
      { writablePaths: [], env: { PGDATA: 'relative/pg' } },
      // A mount at, or under, the one-folder-deeper PGDATA too.
      {
        writablePaths: ['/var/lib/postgresql/data/pgdata', '/var/lib/postgresql/data/pgdata/pgdata'],
        env: {},
      },
      {
        writablePaths: ['/var/lib/postgresql/data/pgdata', '/var/lib/postgresql/data/pgdata/pgdata'],
        env: { PGDATA: '/var/lib/postgresql/data/pgdata/pgdata' },
      },
      { writablePaths: ['/var/lib/postgresql/data/pgdata/pgdata'], env: {} },
      // A PGDATA with a mount under it: the runtime makes that folder, as root.
      { writablePaths: ['/data/postgres', '/data/postgres/db/wal'], env: { PGDATA: '/data/postgres/db' } },
    ];
    for (const c of cases) {
      const fit = fitKnownImage({ ...base, image: 'postgres:17', ...c });
      const folders = [...c.writablePaths, ...fit.add, '/tmp'];
      const pgdata = fit.env['PGDATA']!;
      // No writable folder is PGDATA or sits under it ...
      expect(
        folders.filter((f) => f === pgdata || f.startsWith(pgdata + '/')),
        JSON.stringify(c),
      ).toEqual([]);
      // ... and PGDATA sits strictly inside one.
      expect(folders.some((f) => pgdata.startsWith(f + '/')), JSON.stringify(c)).toBe(true);
    }
  });

  it('a PGDATA next to a writable folder, sharing its prefix, is not inside it', () => {
    expect(
      fitKnownImage({
        ...base,
        image: 'postgres:17',
        writablePaths: ['/var/lib/postgresql/data'],
        env: { PGDATA: '/var/lib/postgresql/data2' },
      }).env,
    ).toStrictEqual(PG);
  });

  it('leaves an over-long PGDATA alone', () => {
    expectNoFit({ ...base, image: 'postgres:17', env: { PGDATA: '/' + 'x'.repeat(2048) } });
    // 2048 characters is still read (and moved, since no writable folder holds it).
    expect(fitKnownImage({ ...base, image: 'postgres:17', env: { PGDATA: '/' + 'x'.repeat(2047) } }).env).toStrictEqual(PG);
    // A regression guard, not a proof of the bound above (that's the 2048 case):
    // the work is linear today, and a backtracking trim would take minutes here.
    const t0 = performance.now();
    fitKnownImage({ ...base, image: 'postgres:17', env: { PGDATA: '/'.repeat(1_000_000) } });
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it('every path in the table is one the descriptor accepts', () => {
    for (const known of KNOWN_SERVICE_IMAGES) {
      const paths = [...known.paths.map((p) => p.path), ...(known.pgdata ? [known.pgdata.dataPath] : [])];
      for (const p of paths) {
        expect(WritablePathSchema.safeParse(p).success, p).toBe(true);
        // Every service gets /tmp; it is never one of the additions.
        expect(p).not.toBe('/tmp');
      }
      if (known.pgdata) expect(known.pgdata.value.startsWith(known.pgdata.dataPath + '/')).toBe(true);
    }
  });
});
