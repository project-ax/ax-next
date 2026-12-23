import {
  ENV_MAX,
  ENV_VAL_LEN_MAX,
  HEALTHCHECK_CMD_MAX,
  PATH_LEN_MAX,
  WRITABLE_PATHS_MAX,
  type Healthcheck,
} from './service-descriptor.js';

// ---------------------------------------------------------------------------
// What a few well-known service images write when they run under the sandbox's
// locked posture: a read-only root, uid 1000, every capability dropped. A
// server can only write to folders its descriptor declares, and each declared
// folder starts empty with a root owned by root (the pod's fsGroup makes it
// group-writable, not owned). So an image that insists on owning its data
// folder, the way Postgres's initdb does, needs a subfolder it creates itself:
// that is what PGDATA is for.
//
// The compose importer (compose-translate.ts) applies this table to a pasted
// service that runs one of these images' own server, adds the folders it is
// missing, and reports every addition so the admin sees it before Save. For
// Postgres it also adds a user to a bare `pg_isready` health check: uid 1000
// has no user name, and pg_isready needs one to check with. When an image
// needs something that can't be added (a cap is full, or a volume sits where
// Postgres must create its data folder), nothing is added, and the fit
// returns a note that says why instead of saying nothing. Notes are built only
// from this table and the descriptor's caps, never from the paste.
//
// This is NOT an allowlist. The approval wall still decides which images run,
// and the TASK-159 starter examples keep their own proven descriptors. All the
// table says is where these images write. Only these Docker Hub repositories
// match: the official ones, plus three Postgres builds made from the official
// image with its entrypoint (pgvector, PostGIS and TimescaleDB). A same-named
// image anywhere else may not share their entrypoint.
//
// Every string here comes from an untrusted paste, so each one is bounded
// before any work (an image ref by IMAGE_REF_LEN_MAX, a PGDATA by
// ENV_VAL_LEN_MAX, a health check by HEALTHCHECK_CMD_MAX parts), and every
// operation is a plain linear string operation: no regex runs on input.
// ---------------------------------------------------------------------------

export interface KnownServiceImage {
  /** Normalized Docker Hub repositories (see {@link dockerHubRepo}). */
  repos: readonly string[];
  /** argv[0] basenames that run the image's own server. [] means only its default command counts. */
  servers: readonly string[];
  /** Folders its server writes. `unlessAnyUnder`: skip this one when the file already declares a writable path at or under that folder. */
  paths: ReadonlyArray<{ path: string; unlessAnyUnder?: string }>;
  /** Postgres only: the data folder to add, and the PGDATA subfolder inside it. */
  pgdata?: { dataPath: string; value: string };
  /** Postgres only: the user a bare `pg_isready` health check gets. It checks
   *  readiness, not a login, so any role name works; it just needs one. */
  pgIsReadyUser?: string;
  /** One plain sentence for the admin. */
  why: string;
}

export const KNOWN_SERVICE_IMAGES: readonly KnownServiceImage[] = [
  {
    repos: ['postgres', 'pgvector/pgvector', 'postgis/postgis', 'timescale/timescaledb'],
    servers: ['postgres'],
    paths: [{ path: '/var/run/postgresql' }],
    pgdata: { dataPath: '/var/lib/postgresql/data', value: '/var/lib/postgresql/data/pgdata' },
    pgIsReadyUser: 'postgres',
    why: 'Postgres needs somewhere to write its data and its socket. It has to own its data folder, so its data goes in a subfolder it creates (PGDATA).',
  },
  {
    repos: ['redis'],
    servers: ['redis-server'],
    paths: [{ path: '/data' }],
    why: 'Redis saves its data to /data. Without it, every save fails and Redis stops taking writes.',
  },
  {
    repos: ['mongo'],
    servers: ['mongod'],
    paths: [{ path: '/data/db', unlessAnyUnder: '/data' }],
    why: 'MongoDB keeps its data in /data/db.',
  },
  {
    repos: ['apache/kafka-native', 'apache/kafka'],
    servers: [],
    paths: [
      { path: '/var/lib/kafka/data' },
      { path: '/opt/kafka/config' },
      { path: '/opt/kafka/logs' },
      { path: '/mnt/shared/config' },
    ],
    why: 'Kafka writes its data, settings and logs to these folders.',
  },
];

/** The longest image ref we read. Docker's own cap on a repository name is 255. */
const IMAGE_REF_LEN_MAX = 255;

/** The hosts that serve Docker Hub's official builds, lowercase. */
const DOCKER_HUB_HOSTS = ['docker.io', 'index.docker.io', 'registry-1.docker.io'];

/** `postgres:17` → `postgres`, `docker.io/library/redis@sha256:…` → `redis`. Undefined for another registry, '' or a ref over 255 chars. */
export function dockerHubRepo(image: string): string | undefined {
  if (image.length === 0 || image.length > IMAGE_REF_LEN_MAX) return undefined;
  const at = image.indexOf('@');
  const parts = (at === -1 ? image : image.slice(0, at)).split('/');
  // A first component names a registry host only when more follow, and it has
  // a `.` or a `:` (a port), or is `localhost`: `postgres:17` is a repo with a
  // tag, `localhost:5000/postgres` is a host.
  const first = parts[0]!;
  if (parts.length > 1 && (first.includes('.') || first.includes(':') || first === 'localhost')) {
    if (!DOCKER_HUB_HOSTS.includes(first.toLowerCase())) return undefined;
    parts.shift();
  }
  const last = parts[parts.length - 1]!;
  const colon = last.indexOf(':');
  if (colon !== -1) parts[parts.length - 1] = last.slice(0, colon);
  // `library/` is Docker Hub's namespace for official images, which are one
  // name deep: `library/apache/kafka-native` is not an official image.
  if (parts.length === 2 && parts[0] === 'library') parts.shift();
  const repo = parts.join('/');
  return repo === '' ? undefined : repo;
}

export interface KnownImageInput {
  /** As written in the file, before any pin. */
  image: string;
  isJob: boolean;
  /** coerceArgv's argv. */
  command?: readonly string[] | undefined;
  entrypoint?: readonly string[] | undefined;
  /** The file's own writable paths (readMounts' `writable`), without the /tmp every service gets. */
  writablePaths: readonly string[];
  env: Readonly<Record<string, string>>;
  /** The file's own health check (coerceHealthcheck's), when it has one. */
  healthcheck?: Healthcheck | undefined;
}

export interface KnownImageFit {
  /** Paths to add after the file's own and before /tmp, in this order. [] when nothing applies. */
  add: string[];
  /** The env to use: the input object itself when nothing changed. */
  env: Record<string, string>;
  /** Only when the fit changed the file's health check: use this instead. */
  healthcheck?: Healthcheck;
  /** Only when something was added or changed. `writablePaths` may be [] (only the health check changed). */
  addition?: { writablePaths: string[]; env?: Record<string, string>; why: string };
  /** The image needs something the fit couldn't add. Then `add` is [], `env` is the input object, and
   *  there is no `addition` and no `healthcheck`. Built from constants only. */
  notAdded?: string;
}

// What the admin reads. Built only from the table and the descriptor's caps
// (and a fit's `add`, which is table paths): a pasted string never reaches one.
const addedCheckUser = (user: string) =>
  `We added "-U ${user}" to its health check: services here run as a user with no name, and pg_isready needs one to check with.`;
const noRoomForFolders = (folders: readonly string[]) =>
  `We couldn't add the folders it needs (${folders.join(', ')}): a service can have at most ${WRITABLE_PATHS_MAX} writable paths, counting the /tmp every service gets. Take out ones it doesn't need, then paste the file again.`;
const NO_ROOM_FOR_PGDATA = `We couldn't set PGDATA, which Postgres needs here: a service can have at most ${ENV_MAX} environment settings, and this one has ${ENV_MAX} already. Take out one it doesn't need, then paste the file again.`;
const noRoomForCheckUser = (user: string) =>
  `We couldn't add "-U ${user}" to its health check, which pg_isready needs here: a health check can have at most ${HEALTHCHECK_CMD_MAX} parts. Shorten it, then paste the file again.`;
const volumeInsidePgdata = (pgdata: string) =>
  `Postgres can't set up its data folder: this file puts a volume inside ${pgdata}, where Postgres needs to create its data folder for itself. Take that volume out, then paste the file again.`;

/** An absolute path in one spelling (`/a//b/` → `/a/b`), or undefined when it
 *  is relative or has a `.` / `..` segment: we only compare folders we can name
 *  without resolving anything. Split and join, so it stays linear. */
function normalizePath(p: string): string | undefined {
  if (!p.startsWith('/')) return undefined;
  const segs = p.split('/').filter((s) => s !== '');
  if (segs.some((s) => s === '.' || s === '..')) return undefined;
  return '/' + segs.join('/');
}

/** Whether normalized `p` is the folder `dir` or sits inside it. */
function isAtOrUnder(p: string, dir: string): boolean {
  return p === dir || p.startsWith(dir.endsWith('/') ? dir : dir + '/');
}

/** `p` cut just below the deepest root strictly above it: the first folder the
 *  service must create on the way to `p`. Undefined when no root holds `p`. (A
 *  root at "/" only comes from a direct call: the descriptor refuses it.) */
function firstFolderToCreate(p: string, roots: readonly string[]): string | undefined {
  let deepest: string | undefined;
  for (const r of roots) {
    if (r !== p && isAtOrUnder(p, r) && (deepest === undefined || r.length > deepest.length)) deepest = r;
  }
  if (deepest === undefined) return undefined;
  const end = p.indexOf('/', deepest.endsWith('/') ? deepest.length : deepest.length + 1);
  return end === -1 ? p : p.slice(0, end);
}

/** The service can create `p` and own it: some root holds `p`, and no root is
 *  at or under the first folder it creates on the way. A root there is owned
 *  by root, and so is the folder the runtime makes to hold one. */
function canOwn(p: string, roots: readonly string[]): boolean {
  const first = firstFolderToCreate(p, roots);
  return first !== undefined && !roots.some((r) => isAtOrUnder(r, first));
}

/** The file's health check with the image's user added, when it is a bare
 *  `pg_isready`: argv0 is `pg_isready` by name or path, no later part names a
 *  user (`-U`, `-Uname`, `--username[=name]` or getopt's abbreviations of it),
 *  and the env has no PGUSER. Only exec, and only up to HEALTHCHECK_CMD_MAX
 *  parts: a longer one is refused by the descriptor anyway, so it's left alone.
 *  The result may be over the cap; the caller says so. */
function withCheckUser(
  known: KnownServiceImage,
  input: KnownImageInput,
): { healthcheck: Healthcheck & { kind: 'exec' }; user: string } | undefined {
  const user = known.pgIsReadyUser;
  const hc = input.healthcheck;
  if (user === undefined || hc?.kind !== 'exec' || hc.command.length > HEALTHCHECK_CMD_MAX) return undefined;
  const [argv0, ...rest] = hc.command;
  if (argv0 === undefined || (argv0 !== 'pg_isready' && !argv0.endsWith('/pg_isready'))) return undefined;
  if (rest.some((a) => a.startsWith('-U') || a.startsWith('--u'))) return undefined;
  if (Object.hasOwn(input.env, 'PGUSER') && input.env['PGUSER'] !== '') return undefined;
  // Right after argv0: a later user flag we didn't spot still wins (the last
  // one does), and ours never lands after a `--`.
  return { healthcheck: { kind: 'exec', command: [argv0, '-U', user, ...rest] }, user };
}

/** Whether the service runs the image's own server rather than a client, a
 *  script or a one-off job. A command starting with `-` is flags: the image's
 *  entrypoint hands them to its server. argv[0] is compared by its tail, so a
 *  long untrusted argv[0] is never copied. */
function runsOwnServer(known: KnownServiceImage, input: KnownImageInput): boolean {
  if (input.isJob || (input.entrypoint?.length ?? 0) > 0) return false;
  const argv0 = input.command?.[0];
  if (argv0 === undefined) return true;
  if (known.servers.length === 0) return false;
  return argv0.startsWith('-') || known.servers.some((s) => argv0 === s || argv0.endsWith('/' + s));
}

/**
 * What a known image needs that the file doesn't declare: the folders its own
 * server writes, for Postgres a PGDATA it can create and own, and a user for a
 * bare `pg_isready` health check. Changes go in all or nothing, and only when
 * they fit the descriptor's caps, so a known image never turns an importable
 * service into a refused one. When they can't go in, `notAdded` says why,
 * unless the descriptor refuses the service anyway. Pure; never mutates `input`.
 */
export function fitKnownImage(input: KnownImageInput): KnownImageFit {
  const none: KnownImageFit = { add: [], env: input.env };
  const note = (notAdded: string): KnownImageFit => ({ add: [], env: input.env, notAdded });
  const repo = dockerHubRepo(input.image);
  const known = repo === undefined ? undefined : KNOWN_SERVICE_IMAGES.find((k) => k.repos.includes(repo));
  if (known === undefined || !runsOwnServer(known, input)) return none;

  // Counted the way the importer builds the list: distinct strings, plus /tmp.
  const distinct = new Set(input.writablePaths);
  const pathCount = distinct.size + (distinct.has('/tmp') ? 0 : 1);
  // Already over the cap, the descriptor refuses the service whatever we add.
  // Stopping here also bounds the work below to WRITABLE_PATHS_MAX paths.
  if (pathCount > WRITABLE_PATHS_MAX) return none;
  const own: string[] = [];
  for (const p of distinct) {
    const n = normalizePath(p);
    if (n !== undefined) own.push(n);
  }
  /** The file declares `p`, or a folder above it. */
  const declared = (p: string) => own.some((o) => isAtOrUnder(p, o));

  const add: string[] = [];
  /** The PGDATA value we set, when it differs from the file's. */
  let pgdata: string | undefined;
  if (known.pgdata !== undefined) {
    const cur = Object.hasOwn(input.env, 'PGDATA') ? input.env['PGDATA']! : '';
    if (cur.length > ENV_VAL_LEN_MAX) return none;
    const at = normalizePath(cur);
    // The folders PGDATA may sit in: the file's own, plus the /tmp every
    // service gets. A mount root is owned by root, and so is a folder the
    // runtime makes to hold a mount below it; Postgres can't chmod either.
    // So it must be able to create PGDATA itself (`canOwn`).
    const roots = [...own, '/tmp'];
    if (at === undefined || !canOwn(at, roots)) {
      // Our usual PGDATA, then one folder deeper at a time, adding the data
      // folder only when that is what makes one ownable. A writable path is
      // at most PATH_LEN_MAX long, so none can sit at or under a longer
      // candidate: the first of those is the last one tried. At most 34
      // candidates, against at most 18 roots.
      const { dataPath, value } = known.pgdata;
      const withData = [...roots, dataPath];
      let target = value;
      for (;;) {
        if (canOwn(target, roots)) break;
        if (canOwn(target, withData)) {
          add.push(dataPath);
          break;
        }
        // None worked, so a volume sits strictly inside our usual PGDATA,
        // in the folder Postgres has to create.
        if (target.length > PATH_LEN_MAX) return note(volumeInsidePgdata(value));
        target = `${target}/pgdata`;
      }
      if (cur !== target) pgdata = target;
    }
  }
  for (const { path, unlessAnyUnder } of known.paths) {
    if (declared(path)) continue;
    if (unlessAnyUnder !== undefined && own.some((o) => isAtOrUnder(o, unlessAnyUnder))) continue;
    add.push(path);
  }
  const check = withCheckUser(known, input);

  if (add.length === 0 && pgdata === undefined && check === undefined) return none;
  if (pathCount + add.length > WRITABLE_PATHS_MAX) return note(noRoomForFolders(add));
  if (pgdata !== undefined && !Object.hasOwn(input.env, 'PGDATA')) {
    const entries = Object.keys(input.env).length;
    // Already over the cap, the descriptor refuses the service anyway.
    if (entries > ENV_MAX) return none;
    if (entries === ENV_MAX) return note(NO_ROOM_FOR_PGDATA);
  }
  if (check !== undefined && check.healthcheck.command.length > HEALTHCHECK_CMD_MAX) {
    return note(noRoomForCheckUser(check.user));
  }

  const why: string[] = [];
  if (add.length > 0 || pgdata !== undefined) why.push(known.why);
  if (check !== undefined) why.push(addedCheckUser(check.user));
  const addition: NonNullable<KnownImageFit['addition']> = { writablePaths: [...add], why: why.join(' ') };
  if (pgdata !== undefined) addition.env = { PGDATA: pgdata };
  const fit: KnownImageFit = { add, env: pgdata === undefined ? input.env : { ...input.env, PGDATA: pgdata }, addition };
  if (check !== undefined) fit.healthcheck = check.healthcheck;
  return fit;
}
