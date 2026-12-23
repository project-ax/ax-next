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
const KAFKA_FOLDERS = ['/var/lib/kafka/data', '/opt/kafka/config', '/opt/kafka/logs', '/mnt/shared/config'];
const DIGEST = `sha256:${'a'.repeat(64)}`;

// The plan's exact copy (TASK-1277, C3–C7). Literal numbers, so a changed cap
// shows up here rather than silently changing what the admin reads.
const C3 =
  'We added "-U postgres" to its health check: services here run as a user with no name, and pg_isready needs one to check with.';
const c4 = (folders: string) =>
  `We couldn't add the folders it needs (${folders}): a service can have at most 16 writable paths, counting the /tmp every service gets. Take out ones it doesn't need, then paste the file again.`;
const C4 = c4('/var/lib/postgresql/data, /var/run/postgresql');
const C5 =
  "We couldn't set PGDATA, which Postgres needs here: a service can have at most 32 environment settings, and this one has 32 already. Take out one it doesn't need, then paste the file again.";
const C6 =
  'We couldn\'t add "-U postgres" to its health check, which pg_isready needs here: a health check can have at most 16 parts. Shorten it, then paste the file again.';
const C7 =
  "Postgres can't set up its data folder: this file puts a volume inside /var/lib/postgresql/data/pgdata, where Postgres needs to create its data folder for itself. Take that volume out, then paste the file again.";

/** An exec health check. */
const execCheck = (...command: string[]) => ({ kind: 'exec' as const, command });

/** All or nothing: no path, no env change, no report, and the input env itself. */
function expectNoFit(input: KnownImageInput) {
  const fit = fitKnownImage(input);
  expect(fit).toStrictEqual({ add: [], env: input.env });
  expect(fit.env).toBe(input.env);
}

/** Nothing added, and a note that says why: no path, no env change, no health check, no report. */
function expectNote(input: KnownImageInput, note: string) {
  const fit = fitKnownImage(input);
  expect(fit).toStrictEqual({ add: [], env: input.env, notAdded: note });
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

  it('postgres builds made from the official image get what postgres gets', () => {
    const official = fitKnownImage({ ...base, image: 'postgres:17', env: { POSTGRES_PASSWORD: 'x' } });
    expect(official.add).toEqual(PG_FOLDERS);
    for (const image of [
      'pgvector/pgvector:pg17',
      'docker.io/pgvector/pgvector:pg18',
      'postgis/postgis:17-3.5',
      'timescale/timescaledb:latest-pg17',
    ]) {
      expect(fitKnownImage({ ...base, image, env: { POSTGRES_PASSWORD: 'x' } }), image).toStrictEqual(official);
      // The same health-check user too: they run the official entrypoint as the same nameless uid.
      expect(fitKnownImage({ ...base, image, healthcheck: execCheck('pg_isready') }).healthcheck, image).toStrictEqual(
        execCheck('pg_isready', '-U', 'postgres'),
      );
    }
  });

  it('the JVM kafka image gets what kafka-native gets', () => {
    for (const image of ['apache/kafka:3.9.0', 'docker.io/apache/kafka:4.3.1']) {
      expect(fitKnownImage({ ...base, image }).add, image).toEqual(KAFKA_FOLDERS);
      // Like kafka-native, only its default command counts.
      expect(fitKnownImage({ ...base, image, command: ['--help'] }).addition, image).toBeUndefined();
    }
  });

  it("images we don't know get nothing", () => {
    for (const image of [
      'bitnami/postgresql:17',
      // Lookalikes: another layout, another registry, and a path Docker Hub's
      // official namespace doesn't have.
      'timescale/timescaledb-ha:pg17',
      'ghcr.io/pgvector/pgvector:pg17',
      'library/pgvector/pgvector:pg17',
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

  it("adds all or nothing, within 16 paths and 32 env entries, and says why when it can't", () => {
    const full = Array.from({ length: 15 }, (_, i) => `/s${i}`); // 16 with /tmp
    // No room for two folders: PGDATA must not move without its folder either.
    expectNote({ ...base, image: 'postgres:17', writablePaths: full }, C4);
    expectNote({ ...base, image: 'postgres:17', writablePaths: full.slice(0, 14) }, C4); // room for one, needs two
    // 13 with /tmp, needs four: the note lists every folder, in the table's order.
    expectNote(
      { ...base, image: 'apache/kafka-native:3.9.0', writablePaths: full.slice(0, 12) },
      c4('/var/lib/kafka/data, /opt/kafka/config, /opt/kafka/logs, /mnt/shared/config'),
    );
    expect(fitKnownImage({ ...base, image: 'redis:7', writablePaths: full.slice(0, 14) }).add).toEqual(['/data']);
    // Distinct paths count, and the file's own /tmp is the one every service gets.
    expect(
      fitKnownImage({ ...base, image: 'redis:7', writablePaths: [...full.slice(0, 14), '/s0', '/tmp'] }).add,
    ).toEqual(['/data']);
    // Already over the cap (17 with /tmp): the descriptor refuses the service
    // whatever we add, so there's nothing to say.
    expectNoFit({ ...base, image: 'postgres:17', writablePaths: [...full, '/s15'] });

    const env = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`K${i}`, 'v']));
    expectNote({ ...base, image: 'postgres:17', writablePaths: PG_FOLDERS, env: env(32) }, C5);
    // Already over the env cap: refused anyway, so silent.
    expectNoFit({ ...base, image: 'postgres:17', writablePaths: PG_FOLDERS, env: env(33) });
    // Moving a PGDATA the file already set adds no entry, so a full env still fits.
    expect(
      fitKnownImage({ ...base, image: 'postgres:17', env: { ...env(31), PGDATA: '/srv/pg' } }).env,
    ).toStrictEqual({ ...env(31), ...PG });
    // PGDATA as the 32nd entry still fits.
    expect(fitKnownImage({ ...base, image: 'postgres:17', writablePaths: PG_FOLDERS, env: env(31) }).env).toStrictEqual({
      ...env(31),
      ...PG,
    });

    // The note is built from constants: the file's own paths never reach it.
    const marked = fitKnownImage({
      ...base,
      image: 'postgres:17',
      writablePaths: Array.from({ length: 15 }, (_, i) => `/MARK${i}`),
    });
    expect(marked.notAdded).toBe(C4);
    expect(marked.notAdded).not.toContain('MARK');
  });

  it('a bare pg_isready health check gets a user, and says so', () => {
    // Folders and PGDATA are already right: the health check is the only fix.
    const command = ['pg_isready'];
    const input: KnownImageInput = {
      ...base,
      image: 'postgres:17',
      writablePaths: PG_FOLDERS,
      env: PG,
      healthcheck: { kind: 'exec', command },
    };
    const fit = fitKnownImage(input);
    expect(fit).toStrictEqual({
      add: [],
      env: input.env,
      healthcheck: { kind: 'exec', command: ['pg_isready', '-U', 'postgres'] },
      addition: { writablePaths: [], why: C3 },
    });
    expect(fit.env).toBe(input.env);
    // The input is never written to.
    expect(command).toEqual(['pg_isready']);
  });

  it('the user goes right after pg_isready', () => {
    const fit = fitKnownImage({
      ...base,
      image: 'postgres:17',
      writablePaths: PG_FOLDERS,
      env: PG,
      healthcheck: execCheck('/usr/bin/pg_isready', '-d', 'app', '-h', 'localhost'),
    });
    expect(fit.healthcheck).toStrictEqual(
      execCheck('/usr/bin/pg_isready', '-U', 'postgres', '-d', 'app', '-h', 'localhost'),
    );
  });

  it('a health check that names its user is left alone', () => {
    const declared = { ...base, image: 'postgres:17', writablePaths: PG_FOLDERS };
    for (const command of [
      ['pg_isready', '-U', 'app'],
      ['pg_isready', '-Uapp'],
      ['pg_isready', '--username', 'app'],
      ['pg_isready', '--username=app'],
      // getopt takes an unambiguous abbreviation of --username.
      ['pg_isready', '--user=app'],
    ]) {
      expectNoFit({ ...declared, env: PG, healthcheck: execCheck(...command) });
    }
    // PGUSER in the service's env names it too ...
    expectNoFit({ ...declared, env: { ...PG, PGUSER: 'app' }, healthcheck: execCheck('pg_isready') });
    // ... but an empty one doesn't.
    expect(
      fitKnownImage({ ...declared, env: { ...PG, PGUSER: '' }, healthcheck: execCheck('pg_isready') }).healthcheck,
    ).toStrictEqual(execCheck('pg_isready', '-U', 'postgres'));
  });

  it("only pg_isready, only exec, only Postgres's own server", () => {
    for (const input of [
      { ...base, image: 'postgres:17', healthcheck: execCheck('psql', '-c', 'select 1') },
      // A lookalike name: only pg_isready itself, by name or by path.
      { ...base, image: 'postgres:17', healthcheck: execCheck('my_pg_isready') },
      { ...base, image: 'postgres:17', healthcheck: { kind: 'tcp' as const, port: 5432 } },
      { ...base, image: 'redis:7', healthcheck: execCheck('pg_isready') },
      { ...base, image: 'postgres:17', isJob: true, healthcheck: execCheck('pg_isready') },
    ]) {
      const fit = fitKnownImage(input);
      expect(Object.hasOwn(fit, 'healthcheck'), JSON.stringify(input)).toBe(false);
    }
  });

  it('folders and a health check together make one report', () => {
    expect(fitKnownImage({ ...base, image: 'postgres:17', healthcheck: execCheck('pg_isready') })).toStrictEqual({
      add: PG_FOLDERS,
      env: PG,
      healthcheck: execCheck('pg_isready', '-U', 'postgres'),
      addition: { writablePaths: PG_FOLDERS, env: PG, why: KNOWN_SERVICE_IMAGES[0]!.why + ' ' + C3 },
    });
  });

  it('a health check with no room for a user says so', () => {
    const declared = { ...base, image: 'postgres:17', writablePaths: PG_FOLDERS, env: PG };
    const parts = (n: number) => execCheck('pg_isready', ...Array<string>(n - 1).fill('-q'));
    // 14 parts: room for two more, which makes 16.
    expect(fitKnownImage({ ...declared, healthcheck: parts(14) }).healthcheck).toStrictEqual(
      execCheck('pg_isready', '-U', 'postgres', ...Array<string>(13).fill('-q')),
    );
    // 15 and 16 parts: no room, so nothing is added and the note says why.
    expectNote({ ...declared, healthcheck: parts(15) }, C6);
    expectNote({ ...declared, healthcheck: parts(16) }, C6);
    // 17 parts: the descriptor refuses it anyway, so it's left alone ...
    expectNoFit({ ...declared, healthcheck: parts(17) });
    // ... and the folders a bare file needs are still added.
    const fit = fitKnownImage({ ...base, image: 'postgres:17', healthcheck: parts(17) });
    expect(fit.add).toEqual(PG_FOLDERS);
    expect(fit.env).toStrictEqual(PG);
    expect(fit.healthcheck).toBeUndefined();
  });

  it('a volume inside the usual PGDATA is reported, not worked around (item 6)', () => {
    const wal = '/var/lib/postgresql/data/pgdata/pg_wal';
    for (const env of [{}, PG]) {
      expectNote({ ...base, image: 'postgres:17', writablePaths: [wal], env }, C7);
    }
    expectNote({ ...base, image: 'postgres:17', writablePaths: ['/var/lib/postgresql/data', wal] }, C7);
    // All or nothing: the health check isn't changed either.
    expectNote({ ...base, image: 'postgres:17', writablePaths: [wal], healthcheck: execCheck('pg_isready') }, C7);
  });

  it('moves a PGDATA whose first folder holds another volume', () => {
    // The runtime makes /srv/a, as root, to hold /srv/a/wal: Postgres can't create /srv/a/pg in it.
    expect(
      fitKnownImage({ ...base, image: 'postgres:17', writablePaths: ['/srv', '/srv/a/wal'], env: { PGDATA: '/srv/a/pg' } }),
    ).toStrictEqual({
      add: PG_FOLDERS,
      env: PG,
      addition: { writablePaths: PG_FOLDERS, env: PG, why: expect.any(String) },
    });
  });

  it('adds the data folder when that frees the folder Postgres creates', () => {
    // Without it, the runtime would make /var/lib/postgresql/data (as root) to hold /x.
    const fit = fitKnownImage({
      ...base,
      image: 'postgres:17',
      writablePaths: ['/var/lib/postgresql', '/var/lib/postgresql/data/x'],
    });
    expect(fit.add).toEqual(PG_FOLDERS);
    expect(fit.env).toStrictEqual(PG);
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

  it('the PGDATA it ends with is one Postgres can create and own, or it says why not', () => {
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
      // A mount inside our usual PGDATA, with and without the data folder.
      { writablePaths: ['/var/lib/postgresql/data/pgdata/pg_wal'], env: {} },
      { writablePaths: ['/var/lib/postgresql/data', '/var/lib/postgresql/data/pgdata/pg_wal'], env: {} },
      // A mount beside PGDATA, inside the first folder Postgres would create.
      { writablePaths: ['/srv', '/srv/a/wal'], env: { PGDATA: '/srv/a/pg' } },
      { writablePaths: ['/var/lib/postgresql', '/var/lib/postgresql/data/x'], env: {} },
    ];
    const noted: string[][] = [];
    for (const c of cases) {
      const fit = fitKnownImage({ ...base, image: 'postgres:17', ...c });
      const label = JSON.stringify(c);
      if (fit.notAdded !== undefined) {
        noted.push([...c.writablePaths]);
        expect(fit.add, label).toEqual([]);
        expect(fit.env, label).toBe(c.env);
        continue;
      }
      const folders = [...c.writablePaths, ...fit.add, '/tmp'];
      const pgdata = fit.env['PGDATA']!;
      // No writable folder is PGDATA or sits under it ...
      expect(
        folders.filter((f) => f === pgdata || f.startsWith(pgdata + '/')),
        label,
      ).toEqual([]);
      // ... PGDATA sits strictly inside one ...
      expect(folders.some((f) => pgdata.startsWith(f + '/')), label).toBe(true);
      // ... and nothing sits in the first folder Postgres creates on its way to
      // PGDATA: the runtime would make that folder, as root, to hold it.
      const holder = folders
        .filter((f) => pgdata.startsWith(f + '/'))
        .reduce((a, b) => (b.length > a.length ? b : a));
      const next = pgdata.indexOf('/', holder.length + 1);
      const top = next === -1 ? pgdata : pgdata.slice(0, next);
      expect(
        folders.filter((f) => f === top || f.startsWith(top + '/')),
        label,
      ).toEqual([]);
    }
    expect(noted).toEqual([
      ['/var/lib/postgresql/data/pgdata/pg_wal'],
      ['/var/lib/postgresql/data', '/var/lib/postgresql/data/pgdata/pg_wal'],
    ]);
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
