import { load as yamlLoad, YAMLException } from 'js-yaml';
import {
  COMPOSE_EXPANDED_MAX,
  COMPOSE_PROFILES_MAX,
  COMPOSE_SERVICES_MAX,
  expandedSize,
} from './compose-bounds.js';
import { fitKnownImage } from './known-service-images.js';
import {
  ServiceDescriptorSchema,
  WritablePathSchema,
  isDigestPinnedImage,
  type ServiceDescriptor,
} from './service-descriptor.js';
import { checkServiceSetClashes } from './service-set-checks.js';

// ---------------------------------------------------------------------------
// Curated docker-compose.yml → ServiceDescriptor translation (I10 / I8).
//
// We NEVER auto-import a compose file verbatim, and we NEVER shell out to
// `docker compose`. This is a CURATED translation: we take a pasted compose
// file (UNTRUSTED text — it crosses a trust boundary from the browser into the
// connector capability proposal), parse it with the repo's existing YAML parser
// (`js-yaml`, same one @ax/skills-parser uses for SKILL.md), and map ONLY the
// known-safe fields of each service onto the neutral {@link ServiceDescriptor}.
//
// SECURITY POSTURE:
//   - ALLOW-LIST mapping — only `{ image, environment, ports, healthcheck }`
//     plus the fields Task 1.4 adds (below) cross. Everything else is ignored,
//     so a field we've never heard of can't leak through by default. The
//     dangerous fields below are additionally REPORTED so the author sees
//     what we removed.
//   - I10 — host bind mounts (incl. the docker socket), `privileged`, `cap_add`,
//     `network_mode: host`, and the sibling escape hatches (`devices`, `pid`,
//     `ipc`, `userns_mode`, `security_opt`) are DROPPED and reported. None of
//     them can cross into the sandbox — they're how a container breaks OUT of
//     one.
//   - I8 — an un-pinned image (no `@sha256:<64hex>`) is FLAGGED (not silently
//     dropped) so the author can pin it. The descriptor is rejected by
//     `ServiceDescriptorSchema` until pinned, so it lands in `invalid`.
//   - Task 1.4 widens the allow-list: `command`/`entrypoint` (argv, never run
//     through a shell here), `restart: "no"` (job), both sides of `ports`,
//     `depends_on` (start order only), `profiles` (selection), and `tmpfs` /
//     NAMED volumes (writable scratch paths). A tmpfs or named-volume path the
//     descriptor would refuse (`/`, `/proc`, a relative path, …) is dropped
//     and reported on its own; the rest of the service still imports. Host
//     bind mounts are STILL dropped and reported; a relative, writable bind
//     mount of a source DIRECTORY, or a `build:`, marks the service as the
//     app (`appServices`) rather than infrastructure (A3: a single
//     config-file bind, a hidden name like `.env`, or a bind into a data path
//     like `./pgdata` doesn't). For a few well-known images
//     (`known-service-images.ts`) the importer also adds the folders their own
//     server writes, Postgres's `PGDATA`, and a user for a bare `pg_isready`
//     health check, and reports each one in `added`. When it can't add what an
//     image needs, it says why in `notAdded`, and the service imports as
//     written. Every path and note it adds comes from the table, never from
//     the paste (a bind's source included).
//   - `js-yaml`'s default `load()` uses the safe schema (no `!!js/function`
//     code-exec — that needs the separate `js-yaml-js-types` extension, which we
//     do not install). We still wrap it in try/catch.
//   - BOUNDED WORK (compose-bounds.ts). A YAML alias shares one value among many
//     places, so a small paste can stand for a huge, or cyclic, document, and
//     every read of a shared value is paid again. Before reading any field we
//     refuse a file with more than COMPOSE_SERVICES_MAX services, or whose
//     services block costs more than COMPOSE_EXPANDED_MAX with every alias
//     counted as a full copy (`expandedSize`: a cycle or an alias bomb just runs
//     the count out). Everything after that reads part of what was counted, or
//     works on at most COMPOSE_SERVICES_MAX services. More than
//     COMPOSE_PROFILES_MAX profiles is refused too (each one is a picker option).
//     Known gap: these run AFTER js-yaml has parsed the file, and js-yaml turns
//     a list used as a mapping key into one string, so `? [*s, *s, …]` copies an
//     aliased string once per alias while parsing (TASK-1270 review; follow-up).
// ---------------------------------------------------------------------------

/** One field we removed from a service because it can't cross into the sandbox.
 *  `value` is a short, human-readable echo of what was dropped (truncated). */
export interface ComposeDrop {
  /** The compose service name the field was removed from. */
  service: string;
  /** The compose field name we dropped (e.g. `volumes`, `privileged`). */
  field: string;
  /** A short echo of the dropped value, for the "here's what we removed" notice. */
  value?: string;
}

/** A service we could not translate into a valid descriptor — most commonly an
 *  un-pinned image (I8), but also any descriptor the schema rejects. The author
 *  fixes it (e.g. pins the image) and re-pastes / edits. */
export interface ComposeInvalid {
  /** The compose service name. */
  name: string;
  /** The image as written (so an un-pinned-image notice can show it). */
  image?: string;
  /** Why it didn't translate (human-readable, e.g. "image must be digest-pinned"). */
  reason: string;
  /** Present when the service is valid in every way EXCEPT its image is a
   *  floating tag. `image` is the tag as written; the editor pins it (Task 1.5)
   *  and saves. Never present for any other kind of invalid service. */
  draft?: ServiceDescriptor;
}

/** A service the importer did not import because it looks like the person's own
 *  app: run it in the sandbox instead. `mounts-source`: it bind-mounts a source
 *  DIRECTORY writable (see {@link looksLikeSource}); `builds-image`: it has
 *  a `build:` (its image is built from the person's code). */
export interface ComposeAppService {
  service: string;
  reason: 'mounts-source' | 'builds-image';
}

/** What the importer added to one service because its image is one it knows:
 *  folders the server writes, env it needs under the sandbox's locked posture,
 *  and a user for a bare `pg_isready` health check. */
export interface ComposeAddition {
  service: string;
  /** Writable paths added, in order. /tmp is never listed: every service gets
   *  it. May be [] when only the health check changed. */
  writablePaths: string[];
  /** Env values the importer set (today only PGDATA). Absent when none. */
  env?: Record<string, string>;
  /** One or two plain sentences for the admin. */
  why: string;
}

/** A service whose image we know, which needed something we couldn't add. It
 *  imports as written; `why` says what to change, and is built from constants
 *  only. */
export interface ComposeNotAdded {
  service: string;
  why: string;
}

/** The slice of a compose service that start-order sorting needs. */
export interface ComposeService {
  name: string;
  dependsOn: string[];
}

/** The result of a curated compose translation. `ok:false` means the paste
 *  wasn't usable at all (not YAML, not a mapping, no services block). `ok:true`
 *  carries the valid descriptors plus everything we removed or flagged so the UI
 *  can be honest about what crossed and what didn't. */
export type ComposeTranslateResult =
  | {
      ok: true;
      /** Descriptors that translated AND validated, digest-pinned, in start
       *  order — these populate the form. Tag-only images are `invalid[].draft`s. */
      services: ServiceDescriptor[];
      /** Dangerous fields we removed (I10), per service. */
      drops: ComposeDrop[];
      /** Services we couldn't translate (e.g. un-pinned image, I8). */
      invalid: ComposeInvalid[];
      /** Every profile named anywhere in the file. */
      profiles: string[];
      /** The person's own app (a `build:`, or a source-directory bind): not imported. */
      appServices: ComposeAppService[];
      /** Start order of every imported service (`services` plus unpinned
       *  `invalid[].draft`s). `services` is already in this order too. */
      order: string[];
      /** What we added to services whose image we know, in start order, and
       *  only for services that import (`services` and `invalid[].draft`s). */
      added: ComposeAddition[];
      /** Services whose image we know but couldn't set up, in start order, and
       *  only for services that import (`services` and `invalid[].draft`s). */
      notAdded: ComposeNotAdded[];
    }
  | { ok: false; error: string };

// The compose keys we deliberately DROP and REPORT. Each is a sandbox-escape
// vector or a host-coupling we never let cross into the sandbox (I10):
//   volumes        — host bind mounts (incl. /var/run/docker.sock socket mounts);
//                    handled separately below, since named volumes now import
//   privileged     — drops every isolation boundary
//   cap_add        — re-grants dropped Linux capabilities (SYS_ADMIN, etc.)
//   network_mode   — `host` shares the host network namespace
//   devices        — passes host device nodes (/dev/kvm, …) into the container
//   pid / ipc      — `host` shares the host PID / IPC namespace
//   userns_mode    — `host` disables user-namespace remapping
//   security_opt   — `seccomp:unconfined` / `apparmor:unconfined` removes the LSM
const DROPPED_FIELDS = [
  'privileged',
  'cap_add',
  'network_mode',
  'devices',
  'pid',
  'ipc',
  'userns_mode',
  'security_opt',
] as const;

/** Short, safe echo of a dropped value for the UI notice. Bounded by BUDGET
 *  characters while it WALKS the value, so an alias-bomb (a list of ten aliases
 *  to a list of ten aliases …) can't expand before we truncate. */
function echoValue(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  const LIMIT = 200;
  let budget = LIMIT + 1;
  const walk = (x: unknown, depth: number): string => {
    if (budget <= 0) return '';
    let out: string;
    if (typeof x === 'string') out = JSON.stringify(x.slice(0, budget));
    else if (typeof x === 'number' || typeof x === 'boolean' || x === null) out = String(x);
    else if (depth > 8) out = '…';
    else if (Array.isArray(x)) {
      const parts: string[] = [];
      for (const el of x) {
        if (budget <= 0) break;
        parts.push(walk(el, depth + 1));
      }
      out = `[${parts.join(',')}]`;
    } else if (typeof x === 'object') {
      const parts: string[] = [];
      for (const [k, val] of Object.entries(x as Record<string, unknown>)) {
        if (budget <= 0) break;
        parts.push(`${JSON.stringify(k.slice(0, budget))}:${walk(val, depth + 1)}`);
      }
      out = `{${parts.join(',')}}`;
    } else out = '';
    budget -= out.length;
    return out;
  };
  const s = walk(v, 0);
  // Top-level scalars echo bare (as before); structures echo as JSON.
  const text = typeof v === 'string' ? v : s;
  return text.length > LIMIT ? text.slice(0, LIMIT - 3) + '…' : text;
}

function isScalar(v: unknown): v is string | number | boolean {
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
}

/**
 * Coerce a compose `environment` block (either a `KEY=value` array OR a
 * `KEY: value` mapping) into a flat `{ [key]: string }` record. Values are
 * stringified; an array entry with no `=` becomes `{ KEY: '' }` (compose's
 * "pass through from the host env" form — we declare it empty, never reading the
 * host env). Unknown shapes yield `{}`.
 */
function coerceEnv(raw: unknown): Record<string, string> | null {
  const out: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry !== 'string') continue;
      const eq = entry.indexOf('=');
      if (eq === -1) {
        if (entry.length > 0) out[entry] = '';
      } else {
        out[entry.slice(0, eq)] = unescapeComposeDollars(entry.slice(eq + 1));
      }
    }
    return out;
  }
  if (raw !== null && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      // Scalars only: String() on a nested list/map (reachable through YAML
      // aliases) can expand exponentially.
      if (v !== null && v !== undefined && !isScalar(v)) return null;
      out[k] = v === null || v === undefined ? '' : unescapeComposeDollars(String(v));
    }
  }
  return out;
}

/** A bare decimal port 1..65535; anything else (ranges, names) → undefined. */
function parsePort(raw: unknown): number | undefined {
  const str = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw : '';
  if (!/^\d{1,5}$/.test(str)) return undefined;
  const n = Number(str);
  return n >= 1 && n <= 65535 ? n : undefined;
}

/**
 * Read a compose `ports` block into the container ports AND the published
 * (host-side) → container pairs. Handles `"5432:5432"`, `"127.0.0.1:5432:5432"`,
 * `5432`, `"5432/tcp"` and the long `{ target, published }` form. Ranges and
 * anything unreadable are skipped. A pair whose two sides are equal needs no
 * forward and is not recorded (the descriptor validator refuses it).
 */
function coercePorts(raw: unknown): {
  ports: number[];
  published: Array<{ published: number; target: number }>;
} {
  const ports: number[] = [];
  const published: Array<{ published: number; target: number }> = [];
  if (!Array.isArray(raw)) return { ports, published };
  for (const entry of raw) {
    let target: number | undefined;
    let host: number | undefined;
    if (typeof entry === 'number') {
      target = parsePort(entry);
    } else if (typeof entry === 'string') {
      const segs = entry.split('/')[0]!.split(':');
      target = parsePort(segs[segs.length - 1]);
      // host:container or host_ip:host:container — the host port is the
      // segment just before the container port.
      if (segs.length >= 2) host = parsePort(segs[segs.length - 2]);
    } else if (entry !== null && typeof entry === 'object') {
      const e = entry as { target?: unknown; published?: unknown };
      target = parsePort(e.target);
      host = parsePort(e.published);
    }
    if (target === undefined) continue;
    ports.push(target);
    if (host !== undefined && host !== target) published.push({ published: host, target });
  }
  return { ports, published };
}

/**
 * Translate a compose `healthcheck` into the neutral descriptor healthcheck.
 * Compose only has the exec form (`test: ["CMD", …]` or `test: "shell string"`);
 * we map the CMD form to an `exec` healthcheck and drop the rest (a shell-string
 * test can't be modelled without a shell, and the backend supplies one). Returns
 * undefined when nothing maps — the descriptor's healthcheck is optional.
 */
function coerceHealthcheck(raw: unknown): ServiceDescriptor['healthcheck'] | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const test = (raw as { test?: unknown }).test;
  if (Array.isArray(test)) {
    // ["CMD", "pg_isready"] / ["CMD-SHELL", "..."] — keep the CMD form's argv.
    const parts = test.filter((t): t is string => typeof t === 'string');
    const head = parts[0];
    if (head === 'CMD') {
      const command = parts.slice(1);
      if (command.length > 0) return { kind: 'exec', command };
    }
    // CMD-SHELL / NONE → not modellable as a clean argv; omit.
  }
  return undefined;
}

/** `$$` is compose's escape for a literal `$`. */
export function unescapeComposeDollars(arg: string): string {
  return arg.replace(/\$\$/g, '$');
}

/**
 * Split a command string into argv the way compose does when it isn't handed a
 * list: whitespace-separated, `'…'` literal, `"…"` with backslash escapes. No
 * shell is involved — no globbing, no variable expansion, no operators.
 */
function splitCommandString(str: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
    } else if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === '\\' && i + 1 < str.length && '"\\$'.includes(str[i + 1]!)) cur += str[++i]!;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
    } else if (/\s/.test(ch)) {
      if (inToken) {
        out.push(cur);
        cur = '';
        inToken = false;
      }
    } else if (ch === '\\' && i + 1 < str.length) {
      cur += str[++i]!;
      inToken = true;
    } else {
      cur += ch;
      inToken = true;
    }
  }
  if (inToken) out.push(cur);
  return out;
}

/** compose `command` / `entrypoint` (list or string) → argv with `$$` → `$`.
 *  `bad` when a list holds a non-scalar element (never stringified: an alias
 *  bomb would expand). Other shapes are ignored, as for every unknown field. */
function coerceArgv(raw: unknown): { argv?: string[]; bad?: true } {
  let argv: string[] | undefined;
  if (typeof raw === 'string') argv = splitCommandString(raw);
  else if (Array.isArray(raw)) {
    if (!raw.every(isScalar)) return { bad: true };
    argv = raw.map((a) => String(a));
  }
  if (argv === undefined || argv.length === 0) return {};
  return { argv: argv.map(unescapeComposeDollars) };
}

interface MountReading {
  /** Absolute container paths that become writable scratch (tmpfs / named volume). */
  writable: string[];
  /** tmpfs / named-volume target paths `WritablePathSchema` refuses (a
   *  relative tmpfs path, `/`, under /proc /sys /dev, a `.`/`..` segment, too
   *  long; a relative named-volume target is a bind, below). Dropped and
   *  reported (see {@link UNSAFE_PATHS_REPORTED_MAX}); the service imports. */
  unsafe: Array<{ field: 'tmpfs' | 'volumes'; path: string }>;
  /** Host bind mounts, echoed for the drop notice. Never imported. */
  binds: string[];
  /** A writable bind mount of a relative path: the person's source tree. */
  mountsSource: boolean;
}

/** Where a service keeps its data: `/var/lib/...` (postgres, mysql, rabbitmq) or `/data...` (redis, mongo, minio). */
const DATA_TARGET_RE = /^\/(?:var\/lib|data)(?:\/|$)/;

/**
 * A3 — whether a relative bind names the person's SOURCE TREE rather than
 * something a piece of infrastructure mounts. Source: `.`, `..`, or a folder
 * (`src`, `app`, or anything with a trailing `/`). Not source, so the bind is
 * dropped and reported while the service still imports: a single file
 * (`init.sql`, `nginx.conf`), a hidden name (`.env`, `.config`), or a bind
 * into a data path (`./pgdata` on `/var/lib/postgresql/data`). `.` and `..`
 * are source even on a data path (`.:/data` is how pandoc-style tools work).
 * Known gap: a source folder bound under a data path (`./src:/data/src`) reads
 * as data; its bind is still dropped and reported.
 */
function looksLikeSource(source: string, target: string | undefined): boolean {
  const last = source.split('/').filter((s) => s !== '' && s !== '.').at(-1) ?? '.';
  if (last === '.' || last === '..') return true; // the project itself, wherever it lands
  if (target !== undefined && DATA_TARGET_RE.test(target)) return false; // that service's data
  if (last.startsWith('.')) return false; // hidden: config or state (.env, .config)
  return source.endsWith('/') || !last.includes('.'); // a folder, not one file
}

/** How many refused writable paths a service reports one by one (the most a
 *  descriptor may carry). The rest share one budgeted echo per field, so a
 *  list aliased into many services can't grow the report to services × list
 *  length: 2.4M drops, 28 s and 559 MB measured on a 61 KB paste without it. */
const UNSAFE_PATHS_REPORTED_MAX = 16;

/** A named volume is a bare name; anything that looks like a path or an
 *  interpolation is a host bind mount. */
const NAMED_VOLUME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/** `isSafePath` is the descriptor's own element schema (`WritablePathSchema`),
 *  memoised per translation, so the importer drops exactly the entries
 *  `ServiceDescriptorSchema` would refuse, and nothing else. */
function readMounts(svc: Record<string, unknown>, isSafePath: (p: string) => boolean): MountReading {
  const out: MountReading = { writable: [], unsafe: [], binds: [], mountsSource: false };
  const addWritable = (p: unknown, field: 'tmpfs' | 'volumes') => {
    if (typeof p !== 'string') return;
    if (isSafePath(p)) out.writable.push(p);
    else out.unsafe.push({ field, path: p });
  };
  const tmpfs = svc.tmpfs;
  for (const t of Array.isArray(tmpfs) ? tmpfs : tmpfs === undefined ? [] : [tmpfs]) {
    if (typeof t === 'string') addWritable(t.split(':')[0], 'tmpfs');
  }
  const volumes = Array.isArray(svc.volumes) ? svc.volumes : [];
  for (const v of volumes) {
    let source: string | undefined;
    let target: string | undefined;
    let readOnly = false;
    let kind: string | undefined;
    if (typeof v === 'string') {
      const segs = v.split(':');
      if (segs.length === 1) {
        target = segs[0]; // anonymous volume
        kind = 'volume';
      } else {
        source = segs[0];
        target = segs[1];
        readOnly = (segs[2] ?? '').split(',').includes('ro');
      }
    } else if (v !== null && typeof v === 'object') {
      const e = v as Record<string, unknown>;
      kind = typeof e.type === 'string' ? e.type : undefined;
      source = typeof e.source === 'string' ? e.source : undefined;
      target = typeof e.target === 'string' ? e.target : undefined;
      readOnly = e.read_only === true;
    } else {
      continue;
    }
    if (kind === 'tmpfs') {
      addWritable(target, 'volumes');
      continue;
    }
    const isNamed =
      kind === 'volume' ||
      (kind === undefined && source !== undefined && NAMED_VOLUME_RE.test(source));
    if (isNamed && target !== undefined && target.startsWith('/')) {
      addWritable(target, 'volumes');
      continue;
    }
    out.binds.push(echoValue(v) ?? String(source));
    if (source !== undefined && /^\.{1,2}(\/|$)/.test(source) && !readOnly && looksLikeSource(source, target)) {
      out.mountsSource = true;
    }
  }
  return out;
}

const DEPENDS_CONDITIONS = ['service_started', 'service_healthy', 'service_completed_successfully'];

/** `depends_on` (list, or map with conditions) → names; or the first bad condition. */
function readDependsOn(raw: unknown): { names: string[] } | { badCondition: string } {
  // compose refuses a repeated item; one is enough here
  if (Array.isArray(raw)) return { names: [...new Set(raw.filter((n): n is string => typeof n === 'string'))] };
  if (raw !== null && typeof raw === 'object') {
    const names: string[] = [];
    for (const [dep, cfg] of Object.entries(raw as Record<string, unknown>)) {
      const cond = cfg !== null && typeof cfg === 'object' ? (cfg as { condition?: unknown }).condition : undefined;
      if (cond !== undefined && (typeof cond !== 'string' || !DEPENDS_CONDITIONS.includes(cond))) {
        return { badCondition: `depends_on "${dep}" has unknown condition "${echoValue(cond) ?? ''}"` };
      }
      names.push(dep);
    }
    return { names };
  }
  return { names: [] };
}

/**
 * Start order: Kahn's algorithm, ties broken by the input (declaration) order so
 * the result is stable. A dependency on a name not in the input is ignored.
 * When there is a cycle, returns the services that sit on one.
 */
export function sortByDependsOn(
  services: ComposeService[],
): { order: string[] } | { cycle: string[] } {
  const names = new Set(services.map((s) => s.name));
  const deps = new Map(services.map((s) => [s.name, new Set(s.dependsOn.filter((d) => names.has(d)))]));
  const order: string[] = [];
  const done = new Set<string>();
  for (;;) {
    const next = services.find((s) => !done.has(s.name) && [...deps.get(s.name)!].every((d) => done.has(d)));
    if (!next) break;
    done.add(next.name);
    order.push(next.name);
  }
  if (order.length === services.length) return { order };
  // Leftovers are cycle members plus anything stuck behind one. Peel off the
  // ones nothing else leftover depends on, so only the cycle itself remains.
  let left = services.map((s) => s.name).filter((n) => !done.has(n));
  for (;;) {
    const dependedOn = new Set(left.flatMap((n) => [...deps.get(n)!].filter((d) => left.includes(d))));
    const peeled = left.filter((n) => dependedOn.has(n));
    if (peeled.length === left.length) break;
    left = peeled;
  }
  return { cycle: left };
}

/** The digest we validate an unpinned image against, to learn whether the pin is
 *  the ONLY thing wrong with it. Never stored. */
const PLACEHOLDER_IMAGE_DIGEST = '@sha256:' + '0'.repeat(64);

/**
 * Curated `docker-compose.yml` → service descriptors. Pure + total: it always
 * RETURNS (never throws, never spawns). See the module header for the security
 * posture (I8 / I10). `opts.profile` picks one compose profile; without it only
 * profile-less services come in.
 */
export function translateComposeToServices(
  yaml: string,
  opts: { profile?: string } = {},
): ComposeTranslateResult {
  let parsed: unknown;
  try {
    parsed = yamlLoad(yaml);
  } catch (e) {
    if (e instanceof YAMLException) return { ok: false, error: `Invalid YAML: ${e.message}` };
    return { ok: false, error: `Invalid YAML: ${String(e)}` };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Compose file must be a YAML mapping.' };
  }
  const doc = parsed as Record<string, unknown>;
  const servicesRaw = doc.services;
  if (servicesRaw === null || typeof servicesRaw !== 'object' || Array.isArray(servicesRaw)) {
    return { ok: false, error: 'Compose file has no "services" mapping.' };
  }
  // BOUNDED WORK (see the header): both checks come before any field is read,
  // and only the services block is walked, since nothing else is read.
  const serviceCount = Object.keys(servicesRaw).length;
  if (serviceCount > COMPOSE_SERVICES_MAX) {
    return { ok: false, error: `Refused: it has ${serviceCount} services, and we can read up to ${COMPOSE_SERVICES_MAX}` };
  }
  if (expandedSize(servicesRaw, COMPOSE_EXPANDED_MAX) > COMPOSE_EXPANDED_MAX) {
    return { ok: false, error: 'Refused: it is too big for us to read, counting each YAML alias as a full copy' };
  }

  const drops: ComposeDrop[] = [];
  const invalid: ComposeInvalid[] = [];
  const appServices: ComposeAppService[] = [];
  const profiles = new Set<string>();
  /** Every service in the chosen profile, however it fared. */
  const selectedNames = new Set<string>();
  /** Translated services, in declaration order, before start-order sorting. */
  const entries: Array<{
    desc: ServiceDescriptor;
    unpinned: boolean;
    deps: string[];
    added: ComposeAddition | undefined;
    notAdded: ComposeNotAdded | undefined;
  }> = [];

  // Each service mapping is read once, under the first name that holds it. A
  // YAML alias (`b: *x`) hands the SAME object to a second name, which is not
  // imported: it is resolved against its first name's outcome after the loop,
  // and adds no drops of its own. (What aliases cost is bounded above, by the
  // size walk; this is about what a second name means.)
  const firstRead = new WeakMap<object, { name: string; selected: boolean }>();
  /** Second names for a mapping, in declaration order: `of` is the first name. */
  const aliases: Array<{ name: string; of: string }> = [];
  /** Services the descriptor refused for their NAME (not their contents): a
   *  second name for the same mapping must not inherit that refusal. */
  const nameRefused = new Set<string>();
  // One list aliased into many services repeats the same path strings, so the
  // schema verdict is cached per distinct string for this translation.
  const pathVerdicts = new Map<string, boolean>();
  const isSafePath = (p: string): boolean => {
    let ok = pathVerdicts.get(p);
    if (ok === undefined) {
      ok = WritablePathSchema.safeParse(p).success;
      pathVerdicts.set(p, ok);
    }
    return ok;
  };

  for (const [name, svcRaw] of Object.entries(servicesRaw as Record<string, unknown>)) {
    if (svcRaw === null || typeof svcRaw !== 'object' || Array.isArray(svcRaw)) {
      invalid.push({ name, reason: 'service entry is not a mapping' });
      continue;
    }
    // Checked before ANY field of the mapping is read, so a second name adds no drops (the alias test pins it).
    const first = firstRead.get(svcRaw);
    if (first !== undefined) {
      if (first.selected) {
        selectedNames.add(name);
        aliases.push({ name, of: first.name });
      }
      continue;
    }
    const svc = svcRaw as Record<string, unknown>;

    // Compose wants a list (docker compose refuses a bare string); we read a
    // bare string as the one-item list it was meant to be. An empty name is
    // what compose enables when no profile is chosen (`docker compose config`
    // v5.5.0: `[""]` only then, `["", dev]` then and under `dev`); it can't be
    // chosen or shown in the picker, so it never joins `profiles`.
    const rawProfiles = typeof svc.profiles === 'string' ? [svc.profiles] : svc.profiles;
    const svcProfiles = Array.isArray(rawProfiles)
      ? rawProfiles.filter((p): p is string => typeof p === 'string')
      : [];
    const namedProfiles = svcProfiles.filter((p) => p !== '');
    for (const p of namedProfiles) profiles.add(p);
    if (profiles.size > COMPOSE_PROFILES_MAX) {
      return { ok: false, error: `Refused: it names more than ${COMPOSE_PROFILES_MAX} profiles` };
    }
    const selected =
      svcProfiles.length === 0 ||
      (opts.profile === undefined ? svcProfiles.includes('') : namedProfiles.includes(opts.profile));
    firstRead.set(svcRaw, { name, selected });
    if (!selected) continue;

    selectedNames.add(name);

    // I10 — record every dangerous field we're dropping (allow-list map means
    // they never cross; this just makes the removal visible to the author).
    for (const field of DROPPED_FIELDS) {
      if (field in svc && svc[field] !== undefined) {
        // `network_mode` is only an escape vector when it's `host` — a bridge /
        // service network is fine and irrelevant to the descriptor, so we only
        // flag the host case (still don't map it either way).
        if (field === 'network_mode' && svc[field] !== 'host') continue;
        const value = echoValue(svc[field]);
        drops.push(value === undefined ? { service: name, field } : { service: name, field, value });
      }
    }
    // I10 — host bind mounts never cross; named volumes and tmpfs do.
    const mounts = readMounts(svc, isSafePath);
    if (mounts.binds.length > 0) {
      drops.push({ service: name, field: 'volumes', value: echoValue(mounts.binds) as string });
    }
    // A writable path the descriptor would refuse is dropped and reported on
    // its own, so one bad entry doesn't take the whole service down with it.
    // Past UNSAFE_PATHS_REPORTED_MAX, the rest are echoed together per field.
    for (const u of mounts.unsafe.slice(0, UNSAFE_PATHS_REPORTED_MAX)) {
      drops.push({ service: name, field: u.field, value: echoValue(u.path) as string });
    }
    const rest = mounts.unsafe.slice(UNSAFE_PATHS_REPORTED_MAX);
    for (const field of ['tmpfs', 'volumes'] as const) {
      const paths = rest.filter((u) => u.field === field).map((u) => u.path);
      if (paths.length > 0) drops.push({ service: name, field, value: echoValue(paths) as string });
    }
    if (mounts.mountsSource) {
      appServices.push({ service: name, reason: 'mounts-source' });
      continue;
    }
    if (svc.build !== undefined && svc.build !== null) {
      appServices.push({ service: name, reason: 'builds-image' });
      continue;
    }

    const image = typeof svc.image === 'string' ? svc.image : undefined;
    if (image === undefined) {
      invalid.push({ name, reason: 'service has no "image"' });
      continue;
    }

    const dep = readDependsOn(svc.depends_on);
    if ('badCondition' in dep) {
      // Never import half-ordered: a service depending on a refused one would
      // start without its dependency. Refuse the whole profile.
      return { ok: false, error: `Refused: ${name}: ${dep.badCondition}` };
    }

    const unpinned = !isDigestPinnedImage(image);
    const { ports, published } = coercePorts(svc.ports);
    const isJob = svc.restart === 'no' || svc.restart === false;

    // ALLOW-LIST map — only these fields cross.
    const env = coerceEnv(svc.environment);
    if (env === null) {
      invalid.push({ name, image, reason: 'environment values must be plain strings, numbers or booleans' });
      continue;
    }
    const command = coerceArgv(svc.command);
    const entrypoint = coerceArgv(svc.entrypoint);
    if (command.bad || entrypoint.bad) {
      invalid.push({ name, image, reason: 'command/entrypoint entries must be plain strings' });
      continue;
    }
    const hc = coerceHealthcheck(svc.healthcheck);
    // A known image's own server also gets the folders it writes, Postgres a
    // PGDATA it can own, and a bare pg_isready health check a user. Matched on
    // the image as written: the placeholder digest below is never part of it.
    const fit = fitKnownImage({
      image,
      isJob,
      command: command.argv,
      entrypoint: entrypoint.argv,
      writablePaths: mounts.writable,
      env,
      healthcheck: hc,
    });
    const candidate: Record<string, unknown> = {
      name,
      image: unpinned ? image + PLACEHOLDER_IMAGE_DIGEST : image,
      ports,
      env: fit.env,
      // The file's own paths, then what the image needs, then the /tmp every service gets.
      writablePaths: [...new Set([...mounts.writable, ...fit.add, '/tmp'])],
    };
    if (command.argv !== undefined) candidate.command = command.argv;
    if (entrypoint.argv !== undefined) candidate.entrypoint = entrypoint.argv;
    if (isJob) candidate.job = true;
    // A job never gets published ports (it exits; nothing to forward to).
    if (!isJob && published.length > 0) candidate.publishedPorts = published;
    // The fit's health check only when it changed the file's; else the file's own.
    const healthcheck = fit.healthcheck ?? hc;
    if (healthcheck !== undefined) candidate.healthcheck = healthcheck;
    else if (!isJob && ports.length > 0) candidate.healthcheck = { kind: 'tcp', port: ports[0] };

    const result = ServiceDescriptorSchema.safeParse(candidate);
    if (result.success) {
      entries.push({
        desc: unpinned ? { ...result.data, image } : result.data,
        unpinned,
        deps: dep.names,
        added: fit.addition && { service: name, ...fit.addition },
        notAdded: fit.notAdded === undefined ? undefined : { service: name, why: fit.notAdded },
      });
    } else {
      const first = result.error.issues[0];
      // A zod path can carry an untrusted key (an env name), so it is echoed bounded.
      if (first?.path[0] === 'name') nameRefused.add(name);
      invalid.push({
        name,
        image,
        reason: first ? `${echoValue(first.path.join('.')) || 'descriptor'}: ${first.message}` : 'invalid descriptor',
      });
    }
  }

  // A second name for a mapping takes its first name's outcome: the app stays
  // the app (so a dependency on it is dropped, not refused), a service refused
  // for its contents stays refused for the same reason (echoed bounded, so N
  // aliases can't copy a long reason N times), and an importable one, or one
  // refused only for its name, is reported so the author can give it its own
  // entry. Map lookups only: O(1) per alias.
  const appReason = new Map(appServices.map((a) => [a.service, a.reason]));
  const refusedReason = new Map(invalid.map((i) => [i.name, i.reason]));
  for (const a of aliases) {
    const of = `"${echoValue(a.of) ?? ''}"`;
    const app = appReason.get(a.of);
    const refused = nameRefused.has(a.of) ? undefined : refusedReason.get(a.of);
    if (app !== undefined) appServices.push({ service: a.name, reason: app });
    else if (refused !== undefined) {
      invalid.push({
        name: a.name,
        reason: `a YAML alias of ${of}, which can't be imported either (${echoValue(refused) ?? ''})`,
      });
    } else invalid.push({ name: a.name, reason: `a YAML alias of ${of}; give it its own entry to import it` });
  }

  // A dependency must be defined in the chosen profile (compose refuses an
  // undefined one too). One exception: the app runs in the sandbox, so a
  // dependency on it is removed from the ordering and reported.
  // A2 — a dependency that is defined but couldn't be imported (a bad name,
  // no image, a schema refusal) refuses the whole import too, like an
  // undefined one (R14): its dependent would start without it. An image that
  // only needs pinning is a draft in `entries`, not here, and is fine.
  const appNames = new Set(appServices.map((a) => a.service));
  const importedNames = new Set(entries.map((e) => e.desc.name));
  const invalidReason = new Map(invalid.map((i) => [i.name, i.reason]));
  for (const e of entries) {
    const kept: string[] = [];
    for (const d of e.deps) {
      if (appNames.has(d)) {
        drops.push({ service: e.desc.name, field: 'depends_on', value: d });
      } else if (selectedNames.has(d) && !importedNames.has(d)) {
        const why = invalidReason.get(d) ?? 'it could not be imported';
        return {
          ok: false,
          error: `Refused: ${e.desc.name} depends_on ${echoValue(d) ?? '""'}, which can't be imported (${why})`,
        };
      } else if (!selectedNames.has(d)) {
        return { ok: false, error: `Refused: ${e.desc.name} depends_on "${d}", which is not defined in this profile` };
      } else kept.push(d);
    }
    e.deps = kept;
  }

  // Start order. A cycle refuses the whole import.
  const kept = entries;
  const sorted = sortByDependsOn(kept.map((e) => ({ name: e.desc.name, dependsOn: e.deps })));
  if ('cycle' in sorted) {
    return { ok: false, error: `Refused: depends_on cycle between ${sorted.cycle.join(', ')}` };
  }
  const order = sorted.order;
  // One network namespace for the whole set (spec §4.2): a port clash between
  // imported services (drafts included) would fail every sandbox start, so
  // the whole import is refused, naming them.
  const clash = checkServiceSetClashes(kept.map((e) => e.desc));
  if (clash !== null) return { ok: false, error: `Refused: ${clash}` };
  const rank = new Map(order.map((n, i) => [n, i]));
  kept.sort((a, b) => rank.get(a.desc.name)! - rank.get(b.desc.name)!);

  const services: ServiceDescriptor[] = [];
  for (const e of kept) {
    if (!e.unpinned) {
      services.push(e.desc);
      continue;
    }
    invalid.push({
      name: e.desc.name,
      image: e.desc.image,
      reason: `image "${e.desc.image}" must be digest-pinned (…@sha256:<64 hex>) — pin it to an immutable digest`,
      draft: e.desc,
    });
  }
  // Built from the sorted entries, so both are in start order too.
  const added = kept.flatMap((e) => (e.added === undefined ? [] : [e.added]));
  const notAdded = kept.flatMap((e) => (e.notAdded === undefined ? [] : [e.notAdded]));

  return { ok: true, services, drops, invalid, profiles: [...profiles], appServices, order, added, notAdded };
}
