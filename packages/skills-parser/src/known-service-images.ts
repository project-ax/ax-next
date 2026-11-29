import { ENV_MAX, ENV_VAL_LEN_MAX, WRITABLE_PATHS_MAX } from './service-descriptor.js';

// ---------------------------------------------------------------------------
// What four well-known service images write when they run under the sandbox's
// locked posture: a read-only root, uid 1000, every capability dropped. A
// server can only write to folders its descriptor declares, and each declared
// folder starts empty with a root owned by root (the pod's fsGroup makes it
// group-writable, not owned). So an image that insists on owning its data
// folder, the way Postgres's initdb does, needs a subfolder it creates itself:
// that is what PGDATA is for.
//
// The compose importer (compose-translate.ts) applies this table to a pasted
// service that runs one of these images' own server, adds the folders it is
// missing, and reports every addition so the admin sees it before Save.
//
// This is NOT an allowlist. The approval wall still decides which images run,
// and the TASK-159 starter examples keep their own proven descriptors. All the
// table says is where four images write. Only Docker Hub's official builds
// match: a same-named image anywhere else may not share their entrypoint.
//
// Every string here comes from an untrusted paste, so each one is bounded
// before any work (an image ref by IMAGE_REF_LEN_MAX, a PGDATA by
// ENV_VAL_LEN_MAX), and every operation is a plain linear string operation:
// no regex runs on input.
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
  /** One plain sentence for the admin. */
  why: string;
}

export const KNOWN_SERVICE_IMAGES: readonly KnownServiceImage[] = [
  {
    repos: ['postgres'],
    servers: ['postgres'],
    paths: [{ path: '/var/run/postgresql' }],
    pgdata: { dataPath: '/var/lib/postgresql/data', value: '/var/lib/postgresql/data/pgdata' },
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
    repos: ['apache/kafka-native'],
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
}

export interface KnownImageFit {
  /** Paths to add after the file's own and before /tmp, in this order. [] when nothing applies. */
  add: string[];
  /** The env to use: the input object itself when nothing changed. */
  env: Record<string, string>;
  /** Present only when something was added or changed. */
  addition?: { writablePaths: string[]; env?: Record<string, string>; why: string };
}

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
 * server writes, and for Postgres a PGDATA it can own. Additions go in all or
 * nothing, and only when they fit the descriptor's caps, so a known image never
 * turns an importable service into a refused one. Pure; never mutates `input`.
 */
export function fitKnownImage(input: KnownImageInput): KnownImageFit {
  const none: KnownImageFit = { add: [], env: input.env };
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
    // So PGDATA must have no writable folder at or under it (`free`), and
    // sit strictly inside one (`inside`).
    const roots = [...own, '/tmp'];
    const free = (p: string) => !roots.some((r) => isAtOrUnder(r, p));
    const inside = (p: string) => roots.some((o) => o !== p && isAtOrUnder(p, o));
    const kept = at !== undefined && free(at) && inside(at);
    if (!kept) {
      // Our usual PGDATA, one folder deeper for as long as the file mounts
      // something there. Bounded: at most 17 roots of at most 256 characters.
      let target = known.pgdata.value;
      while (!free(target)) target = `${target}/pgdata`;
      if (!inside(target)) add.push(known.pgdata.dataPath);
      if (cur !== target) pgdata = target;
    }
  }
  for (const { path, unlessAnyUnder } of known.paths) {
    if (declared(path)) continue;
    if (unlessAnyUnder !== undefined && own.some((o) => isAtOrUnder(o, unlessAnyUnder))) continue;
    add.push(path);
  }

  if (add.length === 0 && pgdata === undefined) return none;
  if (pathCount + add.length > WRITABLE_PATHS_MAX) return none;
  if (pgdata === undefined) return { add, env: input.env, addition: { writablePaths: [...add], why: known.why } };
  if (!Object.hasOwn(input.env, 'PGDATA') && Object.keys(input.env).length >= ENV_MAX) return none;
  return {
    add,
    env: { ...input.env, PGDATA: pgdata },
    addition: { writablePaths: [...add], env: { PGDATA: pgdata }, why: known.why },
  };
}
