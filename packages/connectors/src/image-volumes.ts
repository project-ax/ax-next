// ---------------------------------------------------------------------------
// sandbox:image-volumes (TASK-1275): the folders a dev-service image marks as
// volumes, the keys of its config's `config.Volumes` (a Dockerfile `VOLUME`).
//
// On containerd each of those folders becomes a writable mount with no size
// limit that the kubelet doesn't count, unless the pod mounts something at
// that exact path. @ax/sandbox-k8s asks this hook when a sandbox opens and
// covers each folder. Answering means reading the image from its registry, so
// it lives here, next to the pin route's registry client (image-pin.ts), and
// sandbox-k8s gains no network reach.
//
// This is a host-side outbound read with an admin-chosen target, so the pin
// route's guards apply (strict reference grammar, public DNS names only, https
// on 443, pinned DNS that refuses non-public addresses), plus:
//   - digest-pinned refs only. The index, the manifest and the config are each
//     read by digest and refused unless their bytes hash to it, so what we read
//     is what the kubelet runs (it pulls by the same digest);
//   - anonymous. No credential of ours; the registry's own pull token goes to
//     the registry host only, never across a redirect;
//   - manifests follow redirects on the registry host only. A config blob may
//     also go to another public https host on 443 (Docker Hub sends blobs to
//     its CDN), at most 3 hops in all, without Authorization;
//   - every body is capped at 4 MiB, and every request has 10 s;
//   - errors are fixed phrases. Nothing from a registry body, header or volume
//     key reaches an error or a log line.
//
// What we read must be what containerd reads, or an image could hide a folder
// from us. containerd decodes these documents with Go's encoding/json and
// picks a build with containerd/platforms, so the read mirrors both, and
// refuses a document where it can't (`field`, `parseVerified`, `buildsFor`).
//
// Successes are cached in memory by image string: a digest's settings never
// change. Failures aren't, so the next open tries again.
// ---------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import { PluginError, faultLogFields, type AgentContext, type HookBus } from '@ax/core';
import { ResponseTooLargeError, capResponseBody } from '@ax/core/response-cap';
import {
  IMAGE_VOLUMES_HOOK,
  ImageVolumesInputSchema,
  ImageVolumesOutputSchema,
  MAX_IMAGE_VOLUME_PATHS,
  cleanImageVolumePath,
  type ImageVolumesInput,
  type ImageVolumesOutput,
} from '@ax/sandbox-protocol';
import {
  DIGEST_RE,
  MANIFEST_ACCEPT,
  MAX_REDIRECTS,
  REQUEST_TIMEOUT_MS,
  call,
  causedByBlocked,
  checkRegistryHost,
  discard,
  fetchToken,
  parseChallenge,
  parseRef,
  type Deps,
} from './image-pin.js';
import { createPinnedFetch } from './safe-registry-fetch.js';

const PLUGIN_NAME = '@ax/connectors';

/** The hook's timeout. One read's requests run one after another, 10 s each at most. */
export const IMAGE_VOLUMES_TIMEOUT_MS = 45_000;
/** The most bytes we read of one index, manifest or image config. */
export const MAX_IMAGE_JSON_BYTES = 4 * 1024 * 1024;
/** The most builds for one CPU we read from an index. */
const MAX_BUILDS = 4;
/** The most images whose answer we remember. */
const CACHE_MAX = 256;

const CONFIG_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'application/vnd.oci.image.config.v1+json',
  'application/vnd.docker.container.image.v1+json',
]);

/** The 32-bit build containerd falls back to when no build for the CPU itself matches. */
const FALLBACK_ARCH: Readonly<Record<string, string>> = { amd64: '386', arm64: 'arm' };

/** undici's own timeouts, next to the AbortSignal one `call` sets. */
const TIMEOUT_CODES: ReadonlySet<string> = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/**
 * The non-ASCII letters Go's encoding/json folds to ASCII when it matches a
 * key to a field (unicode.SimpleFold). ı and İ have no case fold in Go, so a
 * key spelled with them matches nothing, for containerd and for us.
 */
const GO_FOLD: Readonly<Record<string, string>> = {
  '\u017f': 'S', // ſ
  '\u212a': 'K', // Kelvin sign
};

const REFUSED = 'registry refused anonymous access (is the image private?)';
const UNREADABLE = 'registry sent unreadable image settings';
const NOT_IMAGE = 'not a container image';

/**
 * The folders, or a fixed-phrase error. `fault` names what was thrown behind
 * a network failure or a bug: error names and codes along the cause chain
 * (`TypeError<-SocketError:UND_ERR_SOCKET`), for the host's log. Never a
 * message: an undici parser error carries the registry's raw bytes, and a TLS
 * error quotes the certificate's names.
 */
export type ImageVolumesResult = { paths: string[] } | { error: string; fault?: string };

type Json = Record<string, unknown>;

/** One read: where its documents live, and the registry's pull token once it hands one out. */
interface Read {
  readonly deps: Deps;
  readonly registry: string;
  readonly repo: string;
  token?: string;
}

/** Ends a read with one of the fixed phrases in this file, never with registry text. */
class Refusal extends Error {}

function refuse(phrase: string): never {
  throw new Refusal(phrase);
}

/** The CPU name image indexes use for this host's CPU (Node's `process.arch`), or null. */
export function hostImageArch(nodeArch: string): string | null {
  if (nodeArch === 'x64') return 'amd64';
  if (nodeArch === 'arm64') return 'arm64';
  return null;
}

/**
 * The folders a digest-pinned image marks as volumes, cleaned, unique and
 * sorted, read from the Linux builds for `arch`. Or a fixed-phrase error.
 * Never throws.
 */
export async function readImageVolumes(
  image: string,
  deps: { fetch: typeof fetch; arch: string },
): Promise<ImageVolumesResult> {
  const parsed = parseRef(image);
  if ('error' in parsed) return parsed;
  if (parsed.digest === undefined) return { error: 'image must be pinned by digest' };
  const read: Read = { deps, registry: parsed.registry, repo: parsed.repo };
  try {
    return { paths: await volumesOf(read, parsed.digest, deps.arch) };
  } catch (err) {
    if (err instanceof Refusal) return { error: err.message };
    if (err instanceof NetworkFailure) return { error: err.message, fault: err.fault };
    return { error: 'unexpected error reading image settings', fault: faultChain(err) };
  }
}

/**
 * Register `sandbox:image-volumes`. The options are test seams: the fetch
 * (default: the pin route's pinned-DNS client, made on first use) and the CPU
 * (default: this host's; null refuses every image).
 */
export function registerImageVolumesService(
  bus: HookBus,
  opts: { fetch?: typeof fetch; arch?: string | null } = {},
): void {
  // The sandbox nodes run the host's CPU: amd64 on GKE, arm64 on kind on Apple silicon.
  const arch = opts.arch !== undefined ? opts.arch : hostImageArch(process.arch);
  const cache = new Map<string, readonly string[]>();
  let pinnedFetch: typeof fetch | undefined;
  // One read per image at a time: opens that race on a cold image share it,
  // so a burst after a deploy costs the registry one read, not one per open.
  const inFlight = new Map<string, Promise<ImageVolumesResult>>();
  const unreadable = (message: string): PluginError =>
    new PluginError({
      code: 'image-volumes-unreadable',
      plugin: PLUGIN_NAME,
      hookName: IMAGE_VOLUMES_HOOK,
      message,
    });
  const remember = (image: string, paths: readonly string[]): void => {
    if (cache.size >= CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(image, paths);
  };

  bus.registerService<ImageVolumesInput, ImageVolumesOutput>(
    IMAGE_VOLUMES_HOOK,
    PLUGIN_NAME,
    async (ctx, input) => {
      const parsed = ImageVolumesInputSchema.safeParse(input);
      if (!parsed.success) {
        throw new PluginError({
          code: 'invalid-payload',
          plugin: PLUGIN_NAME,
          hookName: IMAGE_VOLUMES_HOOK,
          message: 'input must be { image } with a digest-pinned image reference',
        });
      }
      if (arch === null) throw unreadable('unsupported host CPU');
      const { image } = parsed.data;
      const known = cache.get(image);
      if (known !== undefined) return { paths: [...known] };
      const doFetch = opts.fetch ?? (pinnedFetch ??= createPinnedFetch({ timeoutMs: REQUEST_TIMEOUT_MS }));
      let pending = inFlight.get(image);
      if (pending === undefined) {
        pending = readImageVolumes(image, { fetch: doFetch, arch })
          .then((out) => {
            // Successes only, so an outage or a rate limit is tried again at
            // the next open. Remembered once, before the read stops being
            // shared, so no open between the two starts a second read.
            if (!('error' in out)) remember(image, out.paths);
            else logUnreadable(ctx, image, out);
            return out;
          })
          .finally(() => inFlight.delete(image));
        inFlight.set(image, pending);
      }
      const out = await pending;
      if ('error' in out) throw unreadable(out.error);
      return { paths: [...out.paths] };
    },
    { returns: ImageVolumesOutputSchema, timeoutMs: IMAGE_VOLUMES_TIMEOUT_MS },
  );
}

async function volumesOf(read: Read, digest: string, arch: string): Promise<string[]> {
  const top = await getJson(read, manifestUrl(read, digest), digest);
  const configs: string[] = [];
  if (isIndex(top)) {
    for (const build of buildsFor(top, arch)) {
      const child = await getJson(read, manifestUrl(read, build), build);
      if (isIndex(child)) refuse('nested image index');
      configs.push(configOf(child));
    }
  } else {
    configs.push(configOf(top));
  }
  const found = new Set<string>();
  for (const config of configs) {
    for (const key of volumeKeys(await getJson(read, blobUrl(read, config), config, true))) {
      // A lone surrogate (from a `\ud800` escape) decodes to U+FFFD in Go, so
      // a cover at our spelling of the path would miss.
      const path = wellFormed(key) ? cleanImageVolumePath(key) : null;
      if (path === null) refuse('image marks a volume folder we will not cover');
      found.add(path);
      if (found.size > MAX_IMAGE_VOLUME_PATHS) refuse('image marks too many volume folders');
    }
  }
  return [...found].sort();
}

const manifestUrl = (read: Read, digest: string): string =>
  `https://${read.registry}/v2/${read.repo}/manifests/${digest}`;
const blobUrl = (read: Read, digest: string): string =>
  `https://${read.registry}/v2/${read.repo}/blobs/${digest}`;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A document with a `manifests` array is an index. */
function isIndex(doc: unknown): doc is Json {
  return isObject(doc) && Array.isArray(field(doc, 'manifests'));
}

/**
 * The digests of an index's Linux builds for `arch`, any variant.
 *
 * containerd/platforms normalizes an entry's platform before it matches
 * (`Linux`, `x86_64` and a missing OS all match linux/amd64), then runs the
 * first match in its order of preference: the node's CPU, then a 32-bit
 * fallback (386 on amd64, arm on arm64), then an entry with no platform. We
 * read every build for the CPU, so if it picks one of those, we've read it. A
 * plain build (no variant, or one containerd normalizes away) matches any
 * node. With none listed, a node may skip the variant builds for a fallback we
 * never read, so that index is refused. A build that lists `os.features` is
 * read but never counts as plain: containerd/platforms after v1.0.0-rc.2 only
 * matches one whose features the node also has, and a Linux node has none.
 */
function buildsFor(index: Json, arch: string): string[] {
  const builds: string[] = [];
  let plain = false;
  let fallback = false;
  for (const entry of field(index, 'manifests') as unknown[]) {
    if (!isObject(entry)) refuse(UNREADABLE);
    const platform = field(entry, 'platform');
    if (platform === undefined || platform === null) {
      fallback = true;
      continue;
    }
    if (!isObject(platform)) refuse(UNREADABLE);
    const os = text(field(platform, 'os'));
    const cpu = nodeArch(text(field(platform, 'architecture')));
    const variant = text(field(platform, 'variant'));
    // containerd fills a missing OS in with the node's own, and nodes run Linux.
    if (os !== '' && goLower(os) !== 'linux') continue;
    if (cpu === arch) {
      const digest = field(entry, 'digest');
      if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) refuse(NOT_IMAGE);
      builds.push(digest);
      plain ||= plainVariant(cpu, variant) && osFeatures(platform).length === 0;
    } else if (cpu === FALLBACK_ARCH[arch]) {
      fallback = true;
    }
  }
  if (builds.length === 0) refuse("image has no build for this cluster's CPU");
  if (builds.length > MAX_BUILDS) refuse('image has too many builds for this CPU');
  if (!plain && fallback) refuse('cannot tell which build of the image this CPU would run');
  return builds;
}

/** A platform's `os.features`, as Go reads a []string: absent or null is none, anything else but strings is unreadable. */
function osFeatures(platform: Json): unknown[] {
  const features = field(platform, 'os.features');
  if (features === undefined || features === null) return [];
  if (!Array.isArray(features) || !features.every((f) => typeof f === 'string')) refuse(UNREADABLE);
  return features;
}

/** containerd/platforms' normalizeArch, for the names that reach amd64, arm64 or their fallbacks. */
function nodeArch(raw: string): string {
  const arch = goLower(raw);
  if (arch === 'x86_64' || arch === 'x86-64') return 'amd64';
  if (arch === 'aarch64') return 'arm64';
  if (arch === 'i386') return '386';
  if (arch === 'armhf' || arch === 'armel') return 'arm';
  return arch;
}

/** A variant containerd normalizes away (`v1` on amd64, `v8` on arm64), or none. */
function plainVariant(arch: string, raw: string): boolean {
  const variant = goLower(raw);
  if (variant === '') return true;
  if (arch === 'amd64') return variant === 'v1';
  return arch === 'arm64' && (variant === '8' || variant === 'v8');
}

/** The digest of the image config a manifest names. */
function configOf(doc: unknown): string {
  const config = isObject(doc) ? field(doc, 'config') : undefined;
  if (!isObject(config)) refuse(NOT_IMAGE);
  const mediaType = field(config, 'mediaType');
  const digest = field(config, 'digest');
  if (typeof mediaType !== 'string' || !CONFIG_MEDIA_TYPES.has(mediaType)) refuse(NOT_IMAGE);
  if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) refuse(NOT_IMAGE);
  return digest;
}

/** The keys of an image config's `config.Volumes`. Absent or null means none. */
function volumeKeys(image: unknown): string[] {
  if (!isObject(image)) refuse(UNREADABLE);
  const config = field(image, 'config');
  if (config === undefined || config === null) return [];
  if (!isObject(config)) refuse(UNREADABLE);
  const volumes = field(config, 'Volumes');
  if (volumes === undefined || volumes === null) return [];
  if (!isObject(volumes)) refuse(UNREADABLE);
  return Object.keys(volumes);
}

/**
 * `obj[name]`, read the way containerd reads it. Go's encoding/json fills a
 * field from any key equal to its name ignoring case (`volumes`, `VOLUMES`,
 * even `Volumeſ`), so another spelling would be a value we never see.
 */
function field(obj: Json, name: string): unknown {
  const folded = goFold(name);
  for (const key of Object.keys(obj)) {
    if (key !== name && goFold(key) === folded) refuse(UNREADABLE);
  }
  return Object.hasOwn(obj, name) ? obj[name] : undefined;
}

/** A key folded the way Go matches it to a field, as far as it can equal an ASCII name. */
function goFold(key: string): string {
  return key.replace(/[a-z\u017f\u212a]/g, (c) => GO_FOLD[c] ?? c.toUpperCase());
}

/** Go's strings.ToLower, for the ASCII names compared here. JavaScript lowers İ to two characters, Go to `i`. */
function goLower(s: string): string {
  return s.replace(/\u0130/g, 'i').toLowerCase();
}

/** A string field as Go reads one: absent or null is "", and any other non-string is unreadable. */
function text(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') refuse(UNREADABLE);
  return value;
}

/** True when `s` has no lone surrogate. */
function wellFormed(s: string): boolean {
  return Buffer.from(s, 'utf8').toString('utf8') === s;
}

/**
 * GET a document named by `digest`, and parse it. Its bytes must hash to the
 * digest. A redirect may stay on the registry host. For a blob (`anyHost`) it
 * may also go to another public https host on 443, and that request carries
 * no Authorization.
 */
async function getJson(read: Read, url: string, digest: string, anyHost = false): Promise<unknown> {
  let target = url;
  let redirects = 0;
  for (;;) {
    const onRegistry = new URL(target).host === read.registry;
    const headers: Record<string, string> = {};
    if (!anyHost) headers.accept = MANIFEST_ACCEPT;
    if (onRegistry && read.token !== undefined) headers.authorization = `Bearer ${read.token}`;
    const res = await onTheWire(() => call(read.deps, target, { method: 'GET', headers }));
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      await discard(res);
      if (redirects === MAX_REDIRECTS) refuse('too many redirects');
      target =
        nextHop(location, target, read.registry, anyHost) ??
        refuse('registry redirected somewhere we will not follow');
      redirects++;
      continue;
    }
    // One token per read, asked for by the registry host only.
    if (res.status === 401 && onRegistry && read.token === undefined) {
      const challenge = parseChallenge(res.headers.get('www-authenticate') ?? '');
      await discard(res);
      if (challenge === null) refuse(REFUSED);
      const token = await onTheWire(() => fetchToken(read.deps, challenge, read.repo));
      if (typeof token !== 'string') refuse(token.error);
      read.token = token;
      continue;
    }
    if (res.status !== 200) {
      await discard(res);
      refuse(statusPhrase(res.status));
    }
    return parseVerified(await bodyOf(res), digest);
  }
}

/** Where a redirect may take a read, or null. */
function nextHop(location: string | null, from: string, registry: string, anyHost: boolean): string | null {
  if (location === null) return null;
  let next: URL;
  try {
    next = new URL(location, from);
  } catch {
    return null;
  }
  if (next.protocol !== 'https:' || next.username !== '' || next.password !== '') return null;
  if (next.host === registry) return next.toString();
  if (anyHost && checkRegistryHost(next.hostname, next.port) === null) return next.toString();
  return null;
}

function statusPhrase(status: number): string {
  if (status === 401 || status === 403) return REFUSED;
  if (status === 404) return 'image not found in its registry';
  if (status === 429) return 'registry rate limit reached';
  return `registry answered ${status}`;
}

async function bodyOf(res: Response): Promise<Uint8Array> {
  try {
    return new Uint8Array(await onTheWire(() => capResponseBody(res, MAX_IMAGE_JSON_BYTES).arrayBuffer()));
  } catch (err) {
    if (err instanceof ResponseTooLargeError) refuse('image settings too large');
    throw err;
  }
}

const UTF8 = new TextDecoder('utf-8', { fatal: true });

/**
 * The document in `bytes`, if they hash to `digest` and Go would decode them
 * as JSON.parse does: valid UTF-8 (Go swaps bad bytes for U+FFFD its own way)
 * and no object that names a key twice (Go merges the two, JSON.parse keeps
 * the last).
 */
function parseVerified(bytes: Uint8Array, digest: string): unknown {
  if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` !== digest) {
    refuse('registry sent content that does not match its digest');
  }
  let json: string;
  let doc: unknown;
  try {
    json = UTF8.decode(bytes);
    doc = JSON.parse(json);
  } catch {
    return refuse(UNREADABLE);
  }
  if (repeatsAKey(json)) refuse(UNREADABLE);
  return doc;
}

/**
 * True when an object in `json` names a key twice. JSON.parse has taken it, so
 * a short scan will do: a string right after `{`, or after an object's `,`,
 * is a key.
 */
function repeatsAKey(json: string): boolean {
  // The keys of each open object, and null for each open array.
  const open: Array<Set<string> | null> = [];
  let atKey = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c === '"') {
      let end = i + 1;
      while (end < json.length && json[end] !== '"') end += json[end] === '\\' ? 2 : 1;
      if (atKey) {
        const keys = open[open.length - 1];
        const key = JSON.parse(json.slice(i, end + 1)) as string;
        if (keys?.has(key)) return true;
        keys?.add(key);
        atKey = false;
      }
      i = end;
    } else if (c === '{') {
      open.push(new Set());
      atKey = true;
    } else if (c === '[') {
      open.push(null);
    } else if (c === '}' || c === ']') {
      open.pop();
      atKey = false;
    } else if (c === ',') {
      atKey = open[open.length - 1] instanceof Set;
    }
  }
  return false;
}

/**
 * A failure to talk to the registry, raised where it happened (a request, or
 * reading a body), so a bug elsewhere can't pass for one. Its message is a
 * fixed phrase and it keeps only `faultChain`'s identifiers, never what was
 * thrown.
 */
class NetworkFailure extends Error {
  constructor(
    phrase: string,
    readonly fault: string,
  ) {
    super(phrase);
  }
}

/** Run one request or body read; anything it throws that isn't ours is a NetworkFailure. */
async function onTheWire<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof Refusal || err instanceof ResponseTooLargeError) throw err;
    // Our own guard said no: a refusal, not a fault.
    if (causedByBlocked(err)) refuse('registry address is not public');
    const phrase = timedOut(err) ? 'registry did not answer in time' : 'could not reach the registry';
    throw new NetworkFailure(phrase, faultChain(err));
  }
}

/**
 * Error names and codes along the cause chain, outermost first, each checked
 * against core's identifier shapes (`faultLogFields`). Never a message.
 */
function faultChain(err: unknown): string {
  const parts: string[] = [];
  try {
    for (let e: unknown = err, i = 0; e instanceof Error && i < 4; e = e.cause, i++) {
      const f = faultLogFields(e);
      const name = f.name ?? 'Error';
      parts.push(f.code !== undefined && f.code !== 'unknown' ? `${name}:${f.code}` : name);
    }
  } catch {
    // a hostile getter ends the chain here
  }
  return parts.length > 0 ? parts.join('<-') : 'unknown';
}

function logUnreadable(ctx: AgentContext, image: string, out: { error: string; fault?: string }): void {
  try {
    ctx.logger.warn('image_volumes_unreadable', {
      image,
      error: out.error,
      ...(out.fault !== undefined ? { fault: out.fault } : {}),
    });
  } catch {
    // logging never decides the answer
  }
}

/** Our per-request timeout (an AbortSignal) or one of undici's own, anywhere in the cause chain. */
function timedOut(err: unknown): boolean {
  for (let e: unknown = err, i = 0; e instanceof Error && i < 5; e = e.cause, i++) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') return true;
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && TIMEOUT_CODES.has(code)) return true;
  }
  return false;
}
