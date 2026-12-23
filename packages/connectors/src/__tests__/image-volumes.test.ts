import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { HookBus, PluginError, createLogger, makeAgentContext } from '@ax/core';
import { IMAGE_VOLUMES_HOOK, type ImageVolumesOutput } from '@ax/sandbox-protocol';
import {
  hostImageArch,
  readImageVolumes,
  registerImageVolumesService,
} from '../image-volumes.js';
import { BlockedRequestError, createPinnedFetch } from '../safe-registry-fetch.js';

// ---------------------------------------------------------------------------
// TASK-1275 — `sandbox:image-volumes`: the folders a service image marks as
// volumes, read from its registry by digest.
//
// The fake registry serves real OCI JSON, and every digest is the sha256 of the
// exact bytes served, so each passing case also shows the hash check accepts
// honest content. No Docker and no network: the one real fetch resolves to a
// private address and is refused before it connects.
// ---------------------------------------------------------------------------

const REPO = 'https://registry-1.docker.io/v2/library/postgres';
const OCI_INDEX = 'application/vnd.oci.image.index.v1+json';
const OCI_MANIFEST = 'application/vnd.oci.image.manifest.v1+json';
const OCI_CONFIG = 'application/vnd.oci.image.config.v1+json';
const DOCKER_MANIFEST = 'application/vnd.docker.distribution.manifest.v2+json';
const DOCKER_CONFIG = 'application/vnd.docker.container.image.v1+json';
const D = 'sha256:' + 'a'.repeat(64);

const REFUSED = 'registry refused anonymous access (is the image private?)';
const UNREADABLE = 'registry sent unreadable image settings';
const NOT_IMAGE = 'not a container image';
const WONT_FOLLOW = 'registry redirected somewhere we will not follow';
const WONT_COVER = 'image marks a volume folder we will not cover';

const sha256 = (bytes: string | Uint8Array): string =>
  `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

/** A registry document: the exact bytes served, and the digest that names them. */
interface Doc {
  body: string | Uint8Array;
  digest: string;
}

/** Bytes as written, for documents JSON.stringify can't produce (a repeated key). */
const raw = (body: string | Uint8Array): Doc => ({ body, digest: sha256(body) });
/** Indented the way Docker writes manifests. */
const doc = (value: unknown): Doc => raw(JSON.stringify(value, null, 3));

/** An image config as buildkit writes one. `volumes` undefined leaves the key out. */
function imageConfig(volumes?: unknown, architecture = 'amd64'): Doc {
  return doc({
    architecture,
    os: 'linux',
    config: {
      Env: ['PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'PGDATA=/var/lib/postgresql/data'],
      Entrypoint: ['docker-entrypoint.sh'],
      Cmd: ['postgres'],
      ...(volumes !== undefined && { Volumes: volumes }),
      WorkingDir: '/',
      StopSignal: 'SIGINT',
    },
    created: '2026-11-20T09:12:41Z',
    history: [
      { created: '2026-11-20T09:12:41Z', created_by: 'VOLUME [/var/lib/postgresql/data]', empty_layer: true },
    ],
    rootfs: { type: 'layers', diff_ids: [`sha256:${'1'.repeat(64)}`] },
  });
}

function manifest(config: Doc, configType = OCI_CONFIG, type = OCI_MANIFEST): Doc {
  return doc({
    schemaVersion: 2,
    mediaType: type,
    config: { mediaType: configType, digest: config.digest, size: config.body.length },
    layers: [
      {
        mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
        digest: `sha256:${'2'.repeat(64)}`,
        size: 3_475_312,
      },
    ],
  });
}

type Platform = Record<string, unknown> | null;
const linux = (architecture: string, variant?: string): Platform => ({
  architecture,
  os: 'linux',
  ...(variant !== undefined && { variant }),
});
const ATTESTATION: Platform = { architecture: 'unknown', os: 'unknown' };

/** An image index. A null platform leaves the entry's platform out. */
function index(entries: Array<[Doc, Platform]>): Doc {
  return doc({
    schemaVersion: 2,
    mediaType: OCI_INDEX,
    manifests: entries.map(([m, platform]) => ({
      mediaType: OCI_MANIFEST,
      digest: m.digest,
      size: m.body.length,
      ...(platform !== null && { platform }),
    })),
  });
}

interface Seen {
  url: string;
  headers: Record<string, string>;
}

interface Served {
  manifests?: Doc[];
  blobs?: Doc[];
  /** Answer these URLs first. */
  routes?: Record<string, () => Response>;
}

/**
 * A fake Docker Hub that needs no token: `manifests` under /manifests/<digest>
 * and `blobs` under /blobs/<digest>. Anything else is a 404.
 */
function registry(served: Served) {
  const seen: Seen[] = [];
  const bodies = new Map<string, string | Uint8Array>([
    ...(served.manifests ?? []).map((d): [string, string | Uint8Array] => [`${REPO}/manifests/${d.digest}`, d.body]),
    ...(served.blobs ?? []).map((d): [string, string | Uint8Array] => [`${REPO}/blobs/${d.digest}`, d.body]),
  ]);
  const f = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, headers: { ...(init?.headers as Record<string, string> | undefined) } });
    const route = served.routes?.[url];
    if (route !== undefined) return route();
    const body = bodies.get(url);
    if (body === undefined) return new Response('{"errors":[{"code":"MANIFEST_UNKNOWN"}]}', { status: 404 });
    return new Response(body, { status: 200 });
  }) as typeof fetch;
  return { f, seen, urls: () => seen.map((s) => s.url) };
}

const redirect = (location: string): Response =>
  new Response(null, { status: 307, headers: { location } });
const read = (image: string, f: typeof fetch, arch = 'amd64') => readImageVolumes(image, { fetch: f, arch });
const ref = (top: Doc): string => `postgres@${top.digest}`;
const manifestUrl = (d: Doc): string => `${REPO}/manifests/${d.digest}`;
const blobUrl = (d: Doc): string => `${REPO}/blobs/${d.digest}`;

/** One linux/amd64 build behind an index. */
function oneBuild(config: Doc) {
  const build = manifest(config);
  const top = index([[build, linux('amd64')]]);
  return { config, build, top, served: { manifests: [top, build], blobs: [config] } };
}

/**
 * A postgres-like index. The folders differ per CPU here (they don't in the
 * real image) so each answer shows which build was read.
 */
function postgres() {
  const amdConfig = imageConfig({ '/var/lib/postgresql/data': {} });
  const armConfig = imageConfig({ '/var/lib/postgresql/data': {}, '/var/lib/postgresql/arm64': {} }, 'arm64');
  const arm7Config = imageConfig({ '/var/lib/postgresql/arm7': {} }, 'arm');
  const i386Config = imageConfig({ '/var/lib/postgresql/i386': {} }, '386');
  const amd = manifest(amdConfig);
  const arm = manifest(armConfig);
  const arm7 = manifest(arm7Config);
  const i386 = manifest(i386Config);
  const attestation = doc({
    schemaVersion: 2,
    mediaType: OCI_MANIFEST,
    config: { mediaType: 'application/vnd.oci.empty.v1+json', digest: sha256('{}'), size: 2 },
    layers: [{ mediaType: 'application/vnd.in-toto+json', digest: `sha256:${'3'.repeat(64)}`, size: 1840 }],
  });
  const top = index([
    [amd, linux('amd64')],
    [arm7, linux('arm', 'v7')],
    [arm, linux('arm64', 'v8')],
    [i386, linux('386')],
    [attestation, ATTESTATION],
  ]);
  return {
    top,
    amd,
    arm,
    amdConfig,
    armConfig,
    served: {
      manifests: [top, amd, arm, arm7, i386, attestation],
      blobs: [amdConfig, armConfig, arm7Config, i386Config],
    },
  };
}

describe('readImageVolumes', () => {
  it('reads the volume folders of a multi-arch image through its index', async () => {
    const pg = postgres();
    const { f, seen, urls } = registry(pg.served);
    expect(await read(ref(pg.top), f)).toEqual({ paths: ['/var/lib/postgresql/data'] });
    // The amd64 build only: never the arm, 386 or attestation manifests.
    expect(urls()).toEqual([manifestUrl(pg.top), manifestUrl(pg.amd), blobUrl(pg.amdConfig)]);
    expect(seen[0]?.headers.accept).toContain(OCI_INDEX);
    expect(seen[0]?.headers.accept).toContain('application/vnd.docker.distribution.manifest.list.v2+json');
    // Anonymous: nothing of ours goes out.
    expect(seen.every((s) => s.headers.authorization === undefined && s.headers.cookie === undefined)).toBe(true);
  });

  it('reads the arm64 build when the host is arm64', async () => {
    const pg = postgres();
    const { f, urls } = registry(pg.served);
    expect(await read(ref(pg.top), f, 'arm64')).toEqual({
      paths: ['/var/lib/postgresql/arm64', '/var/lib/postgresql/data'],
    });
    expect(urls()).toEqual([manifestUrl(pg.top), manifestUrl(pg.arm), blobUrl(pg.armConfig)]);
  });

  it('unions the volumes of every linux build for the host CPU', async () => {
    const v2 = imageConfig({ '/data': {} });
    const v3 = imageConfig({ '/data': {}, '/cache': {} });
    const m2 = manifest(v2);
    const m3 = manifest(v3);
    const top = index([[m2, linux('amd64', 'v2')], [m3, linux('amd64', 'v3')]]);
    const { f, urls } = registry({ manifests: [top, m2, m3], blobs: [v2, v3] });
    expect(await read(ref(top), f)).toEqual({ paths: ['/cache', '/data'] });
    expect(urls()).toEqual([manifestUrl(top), manifestUrl(m2), manifestUrl(m3), blobUrl(v2), blobUrl(v3)]);
  });

  it('refuses an image with no build for the host CPU', async () => {
    const armConfig = imageConfig({ '/data': {} }, 'arm64');
    const arm = manifest(armConfig);
    const top = index([[arm, linux('arm64', 'v8')], [manifest(imageConfig()), ATTESTATION]]);
    const { f, urls } = registry({ manifests: [top, arm], blobs: [armConfig] });
    expect(await read(ref(top), f)).toEqual({ error: "image has no build for this cluster's CPU" });
    expect(urls()).toEqual([manifestUrl(top)]);
  });

  it('reads at most 4 builds for the host CPU', async () => {
    const builds = ['v1', 'v2', 'v3', 'v4', 'v5'].map((variant) => {
      const config = imageConfig({ [`/${variant}`]: {} });
      return { config, m: manifest(config), variant };
    });
    const served = { manifests: builds.map((b) => b.m), blobs: builds.map((b) => b.config) };
    const four = index(builds.slice(0, 4).map((b): [Doc, Platform] => [b.m, linux('amd64', b.variant)]));
    const ok = registry({ ...served, manifests: [four, ...served.manifests] });
    expect(await read(ref(four), ok.f)).toEqual({ paths: ['/v1', '/v2', '/v3', '/v4'] });
    const five = index(builds.map((b): [Doc, Platform] => [b.m, linux('amd64', b.variant)]));
    const tooMany = registry({ ...served, manifests: [five, ...served.manifests] });
    expect(await read(ref(five), tooMany.f)).toEqual({ error: 'image has too many builds for this CPU' });
    expect(tooMany.urls()).toEqual([manifestUrl(five)]);
  });

  it('reads a single-platform manifest', async () => {
    const config = imageConfig({ '/data': {} });
    const top = manifest(config, DOCKER_CONFIG, DOCKER_MANIFEST);
    const { f, urls } = registry({ manifests: [top], blobs: [config] });
    expect(await read(ref(top), f)).toEqual({ paths: ['/data'] });
    expect(urls()).toEqual([manifestUrl(top), blobUrl(config)]);
  });

  it.each([
    ['Volumes is absent', imageConfig()],
    ['Volumes is null', imageConfig(null)],
    ['the config has no runtime settings', doc({ architecture: 'amd64', os: 'linux', rootfs: { type: 'layers', diff_ids: [] } })],
    ['the runtime settings are null', doc({ architecture: 'amd64', os: 'linux', config: null })],
  ])('an image without VOLUME has no paths: %s', async (_label, config) => {
    const img = oneBuild(config);
    const { f, urls } = registry(img.served);
    expect(await read(ref(img.top), f)).toEqual({ paths: [] });
    expect(urls()).toHaveLength(3);
  });

  it('cleans, dedupes and sorts', async () => {
    const img = oneBuild(imageConfig({ '/data/': {}, '/data': {}, '/a': {}, '//var//lib/postgresql/': {} }));
    const { f } = registry(img.served);
    expect(await read(ref(img.top), f)).toEqual({ paths: ['/a', '/data', '/var/lib/postgresql'] });
  });

  it.each([
    ['a kernel folder', { '/data': {}, '/proc/x': {} }],
    ['a relative folder', { relative: {} }],
    ['a folder with a dot segment', { '/a/../etc': {} }],
    ['a folder that is not well-formed text', { '/a\ud800': {} }],
  ])('refuses an image that marks %s', async (_label, volumes) => {
    const img = oneBuild(imageConfig(volumes));
    const { f } = registry(img.served);
    expect(await read(ref(img.top), f)).toEqual({ error: WONT_COVER });
  });

  it('takes 16 volume folders and refuses a 17th, across builds too', async () => {
    const folders = (from: number, count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`/v${String(from + i).padStart(2, '0')}`, {}]));
    const sixteen = oneBuild(imageConfig(folders(0, 16)));
    const ok = registry(sixteen.served);
    const out = await read(ref(sixteen.top), ok.f);
    expect(out).toEqual({ paths: Object.keys(folders(0, 16)) });

    const seventeen = oneBuild(imageConfig(folders(0, 17)));
    expect(await read(ref(seventeen.top), registry(seventeen.served).f)).toEqual({
      error: 'image marks too many volume folders',
    });

    // 9 + 9 different folders: each build is under the cap, their union isn't.
    const a = imageConfig(folders(0, 9));
    const b = imageConfig(folders(9, 9));
    const ma = manifest(a);
    const mb = manifest(b);
    const top = index([[ma, linux('amd64')], [mb, linux('amd64', 'v3')]]);
    const both = registry({ manifests: [top, ma, mb], blobs: [a, b] });
    expect(await read(ref(top), both.f)).toEqual({ error: 'image marks too many volume folders' });
  });

  it.each(['index', 'platform manifest', 'config'] as const)(
    'refuses content that does not match its digest: %s',
    async (which) => {
      const img = oneBuild(imageConfig({ '/data': {} }));
      const target = { index: img.top, 'platform manifest': img.build, config: img.config }[which];
      const url = which === 'config' ? blobUrl(target) : manifestUrl(target);
      // Still valid JSON, so only the hash check can refuse it.
      const { f } = registry({ ...img.served, routes: { [url]: () => new Response(`${String(target.body)} `) } });
      expect(await read(ref(img.top), f)).toEqual({
        error: 'registry sent content that does not match its digest',
      });
    },
  );

  it('refuses an unpinned or unsafe ref without any request', async () => {
    const { f, seen } = registry({});
    expect(await read('postgres:17', f)).toEqual({ error: 'image must be pinned by digest' });
    expect(await read(`10.0.0.1/app@${D}`, f)).toEqual({ error: 'IP-literal registries are not allowed' });
    expect(await read(`localhost:5000/app@${D}`, f)).toEqual({ error: 'local registries are not allowed' });
    expect(seen).toEqual([]);
  });

  it('asks for an anonymous pull token and sends it only to the registry host', async () => {
    const img = oneBuild(imageConfig({ '/var/lib/postgresql/data': {} }));
    const hex = img.config.digest.slice('sha256:'.length);
    const cdn = `https://production.cloudflare.docker.com/registry-v2/docker/registry/v2/blobs/sha256/${hex.slice(0, 2)}/${hex}/data?verify=1766441234-Q2xvdWRmbGFyZQ`;
    const seen: Seen[] = [];
    const f = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const headers = { ...(init?.headers as Record<string, string>) };
      seen.push({ url, headers });
      const host = new URL(url).host;
      if (host === 'auth.docker.io') {
        return new Response(JSON.stringify({ token: 'tok123', expires_in: 300 }), { status: 200 });
      }
      if (host === 'production.cloudflare.docker.com') return new Response(img.config.body);
      if (headers.authorization !== 'Bearer tok123') {
        return new Response('{"errors":[{"code":"UNAUTHORIZED"}]}', {
          status: 401,
          headers: {
            'www-authenticate':
              'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/postgres:pull"',
          },
        });
      }
      if (url === manifestUrl(img.top)) return new Response(img.top.body);
      if (url === manifestUrl(img.build)) return new Response(img.build.body);
      if (url === blobUrl(img.config)) return redirect(cdn);
      return new Response(null, { status: 404 });
    }) as typeof fetch;

    expect(await read(ref(img.top), f)).toEqual({ paths: ['/var/lib/postgresql/data'] });
    expect(seen.map((s) => s.url)).toEqual([
      manifestUrl(img.top),
      'https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Alibrary%2Fpostgres%3Apull',
      manifestUrl(img.top),
      manifestUrl(img.build),
      blobUrl(img.config),
      cdn,
    ]);
    // One token for the whole read, and it goes to the registry host only.
    expect(seen.map((s) => s.headers.authorization)).toEqual([
      undefined,
      undefined,
      'Bearer tok123',
      'Bearer tok123',
      'Bearer tok123',
      undefined,
    ]);
  });

  it('does not ask for a token on behalf of another host', async () => {
    const img = oneBuild(imageConfig({ '/data': {} }));
    const { f, urls } = registry({
      ...img.served,
      routes: {
        [blobUrl(img.config)]: () => redirect('https://cdn.example.com/blob'),
        'https://cdn.example.com/blob': () =>
          new Response(null, {
            status: 401,
            headers: { 'www-authenticate': 'Bearer realm="https://auth.example.com/token",service="cdn"' },
          }),
      },
    });
    expect(await read(ref(img.top), f)).toEqual({ error: REFUSED });
    expect(urls().some((u) => u.startsWith('https://auth.example.com/'))).toBe(false);
  });

  it.each([
    ['plain http', 'http://production.cloudflare.docker.com/blob'],
    ['an IP address', 'https://10.0.0.1/blob'],
    ['localhost', 'https://localhost/blob'],
    ['an internal name', 'https://metadata.google.internal/computeMetadata/v1/'],
    ['a URL with userinfo', 'https://user:pw@production.cloudflare.docker.com/blob'],
    ['another port', 'https://production.cloudflare.docker.com:8443/blob'],
  ])('refuses a blob redirect to %s', async (_label, location) => {
    const img = oneBuild(imageConfig({ '/data': {} }));
    const { f, urls } = registry({ ...img.served, routes: { [blobUrl(img.config)]: () => redirect(location) } });
    expect(await read(ref(img.top), f)).toEqual({ error: WONT_FOLLOW });
    expect(urls().at(-1)).toBe(blobUrl(img.config));
  });

  it('follows 3 blob redirects and refuses a 4th', async () => {
    const img = oneBuild(imageConfig({ '/data': {} }));
    const hops = ['https://cdn1.example.com/a', 'https://cdn2.example.com/b', 'https://cdn3.example.com/c'];
    const three = registry({
      ...img.served,
      routes: {
        [blobUrl(img.config)]: () => redirect(hops[0] as string),
        [hops[0] as string]: () => redirect(hops[1] as string),
        [hops[1] as string]: () => redirect(hops[2] as string),
        [hops[2] as string]: () => new Response(img.config.body),
      },
    });
    expect(await read(ref(img.top), three.f)).toEqual({ paths: ['/data'] });

    const four = registry({
      ...img.served,
      routes: {
        [blobUrl(img.config)]: () => redirect(hops[0] as string),
        [hops[0] as string]: () => redirect(hops[1] as string),
        [hops[1] as string]: () => redirect(hops[2] as string),
        [hops[2] as string]: () => redirect('https://cdn4.example.com/d'),
        'https://cdn4.example.com/d': () => new Response(img.config.body),
      },
    });
    expect(await read(ref(img.top), four.f)).toEqual({ error: 'too many redirects' });
    expect(four.urls()).not.toContain('https://cdn4.example.com/d');
  });

  it('follows a manifest redirect on the registry host only', async () => {
    const img = oneBuild(imageConfig({ '/data': {} }));
    const moved = `${REPO}/manifests/moved`;
    const same = registry({
      ...img.served,
      routes: {
        [manifestUrl(img.top)]: () => redirect('/v2/library/postgres/manifests/moved'),
        [moved]: () => new Response(img.top.body),
      },
    });
    expect(await read(ref(img.top), same.f)).toEqual({ paths: ['/data'] });
    expect(same.urls()).toContain(moved);

    const elsewhere = registry({
      ...img.served,
      routes: { [manifestUrl(img.top)]: () => redirect('https://production.cloudflare.docker.com/index') },
    });
    expect(await read(ref(img.top), elsewhere.f)).toEqual({ error: WONT_FOLLOW });
    expect(elsewhere.urls()).toEqual([manifestUrl(img.top)]);
  });

  it.each([
    [404, 'image not found in its registry'],
    [429, 'registry rate limit reached'],
    [403, REFUSED],
    [500, 'registry answered 500'],
  ])('maps a %i to a fixed phrase', async (status, error) => {
    const { f } = registry({
      routes: {
        [`${REPO}/manifests/${D}`]: () =>
          new Response('{"errors":[{"code":"DENIED","message":"pull access denied for secret/name"}]}', { status }),
      },
    });
    expect(await read(`postgres@${D}`, f)).toEqual({ error });
  });

  it('refuses a challenge it cannot answer, and a second 401', async () => {
    const basic = registry({
      routes: {
        [`${REPO}/manifests/${D}`]: () =>
          new Response(null, { status: 401, headers: { 'www-authenticate': 'Basic realm="Registry Realm"' } }),
      },
    });
    expect(await read(`postgres@${D}`, basic.f)).toEqual({ error: REFUSED });
    expect(basic.urls()).toHaveLength(1);

    const again = registry({
      routes: {
        [`${REPO}/manifests/${D}`]: () =>
          new Response(null, {
            status: 401,
            headers: { 'www-authenticate': 'Bearer realm="https://auth.docker.io/token",service="registry.docker.io"' },
          }),
        'https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Alibrary%2Fpostgres%3Apull': () =>
          new Response('{"token":"tok123"}'),
      },
    });
    expect(await read(`postgres@${D}`, again.f)).toEqual({ error: REFUSED });
    expect(again.urls().filter((u) => u.startsWith('https://auth.docker.io/'))).toHaveLength(1);
  });

  it('refuses an oversize body', async () => {
    const { f } = registry({
      routes: {
        [`${REPO}/manifests/${D}`]: () =>
          new Response('{}', { headers: { 'content-length': String(4 * 1024 * 1024 + 1) } }),
      },
    });
    expect(await read(`postgres@${D}`, f)).toEqual({ error: 'image settings too large' });
  });

  it('refuses an index whose build is another index', async () => {
    const img = oneBuild(imageConfig({ '/data': {} }));
    const top = index([[img.top, linux('amd64')]]);
    const { f } = registry({ ...img.served, manifests: [top, ...img.served.manifests] });
    expect(await read(ref(top), f)).toEqual({ error: 'nested image index' });
  });

  it.each([
    ['an empty config', () => manifest(raw('{}'), 'application/vnd.oci.empty.v1+json')],
    [
      'a config named by another hash',
      () => doc({ schemaVersion: 2, config: { mediaType: OCI_CONFIG, digest: `sha512:${'b'.repeat(128)}`, size: 2 } }),
    ],
    ['a schema 1 manifest', () => doc({ schemaVersion: 1, name: 'library/postgres', fsLayers: [], history: [] })],
    ['a document that is not an object', () => doc(['a'])],
  ])('refuses %s as not a container image', async (_label, make) => {
    const top = make();
    const { f } = registry({ manifests: [top] });
    expect(await read(ref(top), f)).toEqual({ error: NOT_IMAGE });
  });

  it.each([
    ['not JSON', raw('{"config":')],
    ['not UTF-8', raw(Buffer.concat([Buffer.from('{"config":{"Volumes":{"/a'), Buffer.from([0xe2, 0x82]), Buffer.from('b":{}}}}')]))],
    ['Volumes that is not an object', imageConfig(['/data'])],
    ['runtime settings that are not an object', doc({ architecture: 'amd64', os: 'linux', config: '/data' })],
    ['a config that is not an object', doc(['/data'])],
  ])('refuses image settings that are %s', async (_label, config) => {
    const img = oneBuild(config);
    const { f } = registry(img.served);
    expect(await read(ref(img.top), f)).toEqual({ error: UNREADABLE });
  });

  it.each([
    [
      'a request timeout',
      () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      },
      'registry did not answer in time',
    ],
    [
      'an undici headers timeout',
      () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' }),
        });
      },
      'registry did not answer in time',
    ],
    [
      'a body that stops arriving',
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
            },
          }),
        ),
      'registry did not answer in time',
    ],
    [
      'a refused connection',
      () => {
        throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 10.1.2.3:443') });
      },
      'could not reach the registry',
    ],
    [
      'a DNS failure',
      () => {
        throw Object.assign(new Error('getaddrinfo ENOTFOUND registry.example.com'), { code: 'ENOTFOUND' });
      },
      'could not reach the registry',
    ],
    [
      'a connection that drops mid-body',
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(
                new TypeError('terminated', {
                  cause: Object.assign(new Error('other side closed'), { name: 'SocketError', code: 'UND_ERR_SOCKET' }),
                }),
              );
            },
          }),
        ),
      'could not reach the registry',
    ],
    [
      'a bug of ours (a fetch answer we misread), not the network',
      () => ({ status: 302, headers: null }) as unknown as Response,
      'unexpected error reading image settings',
    ],
  ])('maps %s to a fixed phrase', async (_label, answer, error) => {
    const f = (async () => answer()) as typeof fetch;
    const out = await read(`postgres@${D}`, f);
    expect(out).toMatchObject({ error });
    expect(Object.keys(out).filter((k) => k !== 'fault')).toEqual(['error']);
  });

  it("names what a bug of ours threw, so the log isn't blind", async () => {
    const f = (async () => ({ status: 302, headers: null }) as unknown as Response) as typeof fetch;
    expect(await read(`postgres@${D}`, f)).toEqual({
      error: 'unexpected error reading image settings',
      fault: 'TypeError',
    });
  });

  const TOKEN_URL =
    'https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Alibrary%2Fpostgres%3Apull';
  it.each([
    [
      'drops the connection',
      () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
        });
      },
      { error: 'could not reach the registry', fault: 'TypeError<-Error:ECONNRESET' },
    ],
    [
      'resolves to a private address',
      () => {
        throw new TypeError('fetch failed', { cause: new BlockedRequestError('blocked 10.0.0.1') });
      },
      { error: 'registry address is not public' },
    ],
  ])('classifies a token endpoint that %s like any other request', async (_label, answer, want) => {
    const { f } = registry({
      routes: {
        [`${REPO}/manifests/${D}`]: () =>
          new Response(null, {
            status: 401,
            headers: { 'www-authenticate': 'Bearer realm="https://auth.docker.io/token",service="registry.docker.io"' },
          }),
        [TOKEN_URL]: answer,
      },
    });
    expect(await read(`postgres@${D}`, f)).toEqual(want);
  });

  it('a registry refusal carries no fault', async () => {
    const f = (async () => new Response('nope', { status: 404 })) as typeof fetch;
    const out = await read(`postgres@${D}`, f);
    expect(out).toEqual({ error: 'image not found in its registry' });
  });

  it("names a network failure's errors and codes, never their messages or data", async () => {
    // An undici parser error carries the registry's raw bytes in `.data`.
    const parser = Object.assign(new Error('Response does not match the HTTP/1.1 protocol (SECRET-BYTES)'), {
      name: 'HTTPParserError',
      code: 'HPE_INVALID_CONSTANT',
      data: 'SECRET-BYTES',
    });
    const f = (async () => {
      throw new TypeError('fetch failed', { cause: parser });
    }) as typeof fetch;
    const out = await read(`postgres@${D}`, f);
    expect(out).toEqual({
      error: 'could not reach the registry',
      fault: 'TypeError<-HTTPParserError:HPE_INVALID_CONSTANT',
    });
  });

  it('refuses a registry whose name resolves to a private address', async () => {
    const f = createPinnedFetch({ timeoutMs: 2000, resolver: async () => [{ address: '10.0.0.1', family: 4 }] });
    expect(await read(`registry.example.com/app@${D}`, f)).toEqual({ error: 'registry address is not public' });
  });
});

const PLAIN = '{"os":"linux","architecture":"amd64"}';
const entry = (m: Doc, platform: string): string =>
  `{"mediaType":"${OCI_MANIFEST}","digest":"${m.digest}","size":${m.body.length},"platform":${platform}}`;

// containerd decodes these documents with Go's encoding/json and matches
// platforms with containerd/platforms. Where those would see something other
// than what JSON.parse and a plain string compare see, the read must either see
// the same thing or refuse, or an image could hide a folder from us.
describe('readImageVolumes reads what containerd reads', () => {
  it.each([
    ['an upper-case OS', { os: 'Linux', architecture: 'amd64' }],
    ['no OS (the node fills in its own)', { architecture: 'amd64' }],
    ['the kernel name for the CPU', { os: 'linux', architecture: 'x86_64' }],
    ['a dotted capital I', { os: 'L\u0130NUX', architecture: 'AMD64' }],
  ])('reads a build listed with %s', async (_label, platform) => {
    // containerd normalizes before it matches and takes the first match, so
    // this build, listed first, is the one a node runs.
    const hidden = imageConfig({ '/hidden': {} });
    const plain = imageConfig({ '/data': {} });
    const mh = manifest(hidden);
    const mp = manifest(plain);
    const top = index([[mh, platform], [mp, linux('amd64')]]);
    const { f } = registry({ manifests: [top, mh, mp], blobs: [hidden, plain] });
    expect(await read(ref(top), f)).toEqual({ paths: ['/data', '/hidden'] });
  });

  it.each([
    ['a 32-bit build', linux('386')],
    ['a build with no platform', null],
  ])('refuses an index whose node could fall back to %s', async (_label, platform) => {
    // No plain amd64 build: a node that can't run the v3 one moves on to the
    // fallback, which we would never read.
    const v3 = imageConfig({ '/data': {} });
    const other = imageConfig({ '/hidden': {} });
    const m3 = manifest(v3);
    const mo = manifest(other);
    const top = index([[m3, linux('amd64', 'v3')], [mo, platform]]);
    const { f, urls } = registry({ manifests: [top, m3, mo], blobs: [v3, other] });
    expect(await read(ref(top), f)).toEqual({ error: 'cannot tell which build of the image this CPU would run' });
    expect(urls()).toEqual([manifestUrl(top)]);
  });

  it.each([
    ['a 32-bit build', linux('386')],
    ['a build with no platform', null],
  ])('refuses an index whose only plain-looking build lists os.features, next to %s', async (_label, platform) => {
    // containerd/platforms after v1.0.0-rc.2 matches a build's os.features only
    // against the node's own, and a Linux node has none, so a newer node skips
    // this build and runs the fallback, which we would never read.
    const featured = imageConfig({ '/data': {} });
    const other = imageConfig({ '/hidden': {} });
    const mf = manifest(featured);
    const mo = manifest(other);
    const top = index([[mf, { ...linux('amd64'), 'os.features': ['sse4'] }], [mo, platform]]);
    const { f, urls } = registry({ manifests: [top, mf, mo], blobs: [featured, other] });
    expect(await read(ref(top), f)).toEqual({ error: 'cannot tell which build of the image this CPU would run' });
    expect(urls()).toEqual([manifestUrl(top)]);
  });

  it('reads a build that lists os.features when a plain build sits beside it', async () => {
    const featured = imageConfig({ '/featured': {} });
    const plain = imageConfig({ '/data': {} });
    const other = imageConfig({ '/hidden': {} });
    const mf = manifest(featured);
    const mp = manifest(plain);
    const mo = manifest(other);
    const top = index([
      [mf, { ...linux('amd64'), 'os.features': ['sse4'] }],
      [mp, linux('amd64')],
      [mo, linux('386')],
    ]);
    const { f } = registry({ manifests: [top, mf, mp, mo], blobs: [featured, plain, other] });
    expect(await read(ref(top), f)).toEqual({ paths: ['/data', '/featured'] });
  });

  it.each([
    ['empty', []],
    ['null', null],
  ])('treats %s os.features as none', async (_label, features) => {
    const own = imageConfig({ '/data': {} });
    const other = imageConfig({ '/hidden': {} });
    const mo = manifest(own);
    const mf = manifest(other);
    const top = index([[mo, { ...linux('amd64'), 'os.features': features }], [mf, linux('386')]]);
    const { f } = registry({ manifests: [top, mo, mf], blobs: [own, other] });
    expect(await read(ref(top), f)).toEqual({ paths: ['/data'] });
  });

  it.each([
    ['a string', 'sse4'],
    ['a number in the list', ['sse4', 1]],
    ['an object', { sse4: true }],
  ])('refuses os.features that is %s', async (_label, features) => {
    const own = imageConfig({ '/data': {} });
    const mo = manifest(own);
    const top = index([[mo, { ...linux('amd64'), 'os.features': features }]]);
    const { f } = registry({ manifests: [top, mo], blobs: [own] });
    expect(await read(ref(top), f)).toEqual({ error: UNREADABLE });
  });

  it.each([
    ['amd64', 'v1', '386'],
    ['amd64', 'V1', '386'],
    ['arm64', '8', 'arm'],
    ['arm64', 'V8', 'arm'],
  ])('reads an %s build marked %s next to a %s one', async (arch, variant, fallback) => {
    // containerd normalizes this variant away, so a node matches the build
    // before it looks at the fallback.
    const own = imageConfig({ '/data': {} }, arch);
    const other = imageConfig({ '/hidden': {} }, fallback);
    const mo = manifest(own);
    const mf = manifest(other);
    const top = index([[mo, linux(arch, variant)], [mf, linux(fallback)]]);
    const { f, urls } = registry({ manifests: [top, mo, mf], blobs: [own, other] });
    expect(await read(ref(top), f, arch)).toEqual({ paths: ['/data'] });
    expect(urls()).toEqual([manifestUrl(top), manifestUrl(mo), blobUrl(own)]);
  });

  it('refuses a build for the host CPU that is named by a digest it cannot check', async () => {
    const plain = imageConfig({ '/data': {} });
    const mp = manifest(plain);
    const top = doc({
      schemaVersion: 2,
      mediaType: OCI_INDEX,
      manifests: [
        { mediaType: OCI_MANIFEST, digest: `sha512:${'c'.repeat(128)}`, size: 1, platform: linux('amd64') },
        { mediaType: OCI_MANIFEST, digest: mp.digest, size: mp.body.length, platform: linux('amd64') },
      ],
    });
    const { f } = registry({ manifests: [top, mp], blobs: [plain] });
    expect(await read(ref(top), f)).toEqual({ error: NOT_IMAGE });
  });

  it.each([
    ['a lower-case Volumes key', '{"architecture":"amd64","os":"linux","config":{"volumes":{"/hidden":{}}}}'],
    ['a long-s Volumes key', '{"config":{"Volume\u017f":{"/hidden":{}}}}'],
    ['a second spelling of config', '{"config":{},"Config":{"Volumes":{"/hidden":{}}}}'],
    ['a repeated Volumes key', '{"config":{"Volumes":{"/hidden":{}},"Volumes":{}}}'],
    ['a repeated config key', '{"config":{"Volumes":{"/hidden":{}}},"config":{}}'],
  ])('refuses image settings with %s', async (_label, body) => {
    const img = oneBuild(raw(body));
    const { f } = registry(img.served);
    expect(await read(ref(img.top), f)).toEqual({ error: UNREADABLE });
  });

  it('ignores keys Go would not match to a field either', async () => {
    // Go folds ſ and the Kelvin sign to ASCII when it matches a key to a
    // field, but leaves ı and İ alone, so containerd skips these keys as
    // unknown, and so do we.
    const img = oneBuild(
      raw('{"config":{"Volumes":{"/data":{}}},"conf\u0131g":{"Volumes":{"/x":{}}},"CONF\u0130G":{"Volumes":{"/y":{}}}}'),
    );
    const { f } = registry(img.served);
    expect(await read(ref(img.top), f)).toEqual({ paths: ['/data'] });
  });

  it.each([
    ['an upper-case OS key', (h: Doc, p: Doc) => `[${entry(h, '{"OS":"linux","architecture":"amd64"}')},${entry(p, PLAIN)}]`],
    ['a second spelling of digest', (h: Doc, p: Doc) => `[{"digest":"${p.digest}","Digest":"${h.digest}","platform":${PLAIN}}]`],
    [
      'a repeated platform key',
      (h: Doc, p: Doc) =>
        `[{"digest":"${h.digest}","platform":{"os":"linux","architecture":"amd64","variant":"v9"},"platform":{"os":"linux"}},${entry(p, PLAIN)}]`,
    ],
  ])('refuses an index with %s', async (_label, entries) => {
    const hidden = imageConfig({ '/hidden': {} });
    const plain = imageConfig({ '/data': {} });
    const mh = manifest(hidden);
    const mp = manifest(plain);
    const top = raw(`{"schemaVersion":2,"mediaType":"${OCI_INDEX}","manifests":${entries(mh, mp)}}`);
    const { f } = registry({ manifests: [top, mh, mp], blobs: [hidden, plain] });
    expect(await read(ref(top), f)).toEqual({ error: UNREADABLE });
  });
});

describe('hostImageArch', () => {
  it.each([
    ['x64', 'amd64'],
    ['arm64', 'arm64'],
    ['ia32', null],
    ['s390x', null],
  ])('%s → %s', (nodeArch, want) => expect(hostImageArch(nodeArch)).toBe(want));
});

describe('sandbox:image-volumes on the bus', () => {
  const ctx = makeAgentContext({
    sessionId: 's',
    agentId: 'a',
    userId: 'u',
    logger: createLogger({ reqId: 'r', writer: () => {} }),
  });

  function service(f: typeof fetch, opts: { arch?: string | null } = { arch: 'amd64' }) {
    const bus = new HookBus();
    registerImageVolumesService(bus, { fetch: f, ...opts });
    return (input: unknown) => bus.call<unknown, ImageVolumesOutput>(IMAGE_VOLUMES_HOOK, ctx, input);
  }

  const failure = (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (err: unknown) => err);

  it('answers through the bus and caches a success', async () => {
    const pg = postgres();
    const { f, urls } = registry(pg.served);
    const ask = service(f);
    expect(await ask({ image: ref(pg.top) })).toEqual({ paths: ['/var/lib/postgresql/data'] });
    expect(urls()).toHaveLength(3);
    expect(await ask({ image: ref(pg.top) })).toEqual({ paths: ['/var/lib/postgresql/data'] });
    expect(urls()).toHaveLength(3);
  });

  it('a failed read is not cached', async () => {
    const pg = postgres();
    const { f: serve, urls } = registry(pg.served);
    let limited = true;
    const f = (async (input: unknown, init?: RequestInit) => {
      if (limited) {
        limited = false;
        return new Response('{"errors":[{"code":"TOOMANYREQUESTS"}]}', { status: 429 });
      }
      return serve(input as string, init);
    }) as typeof fetch;
    const ask = service(f);
    const err = await failure(ask({ image: ref(pg.top) }));
    expect(err).toBeInstanceOf(PluginError);
    expect(err).toMatchObject({
      code: 'image-volumes-unreadable',
      plugin: '@ax/connectors',
      hookName: IMAGE_VOLUMES_HOOK,
      message: 'registry rate limit reached',
    });
    expect(await ask({ image: ref(pg.top) })).toEqual({ paths: ['/var/lib/postgresql/data'] });
    expect(urls()).toHaveLength(3);
  });

  it('opens that race on a cold image share one read', async () => {
    const pg = postgres();
    const { f, urls } = registry(pg.served);
    const ask = service(f);
    const answers = await Promise.all([1, 2, 3].map(() => ask({ image: ref(pg.top) })));
    for (const a of answers) expect(a).toEqual({ paths: ['/var/lib/postgresql/data'] });
    expect(urls()).toHaveLength(3);
  });

  it('a shared read that fails is dropped, so the next open reads again', async () => {
    const pg = postgres();
    const { f: serve, urls } = registry(pg.served);
    let limited = true;
    let refusals = 0;
    const f = (async (input: unknown, init?: RequestInit) => {
      if (limited) {
        refusals++;
        return new Response('{}', { status: 429 });
      }
      return serve(input as string, init);
    }) as typeof fetch;
    const ask = service(f);
    const errs = await Promise.all([1, 2].map(() => failure(ask({ image: ref(pg.top) }))));
    for (const e of errs) expect(e).toMatchObject({ message: 'registry rate limit reached' });
    expect(refusals).toBe(1);
    limited = false;
    expect(await ask({ image: ref(pg.top) })).toEqual({ paths: ['/var/lib/postgresql/data'] });
    expect(urls()).toHaveLength(3);
  });

  it('a logger that throws never changes the answer', async () => {
    const bus = new HookBus();
    registerImageVolumesService(bus, {
      fetch: (async () => {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNRESET' }) });
      }) as typeof fetch,
      arch: 'amd64',
    });
    const base = createLogger({ reqId: 'r', writer: () => {} });
    const broken = makeAgentContext({
      sessionId: 's',
      agentId: 'a',
      userId: 'u',
      logger: Object.assign(Object.create(Object.getPrototypeOf(base) as object) as typeof base, base, {
        warn: () => {
          throw new Error('logger down');
        },
      }),
    });
    const err = await failure(bus.call(IMAGE_VOLUMES_HOOK, broken, { image: `postgres@${D}` }));
    expect(err).toMatchObject({ code: 'image-volumes-unreadable', message: 'could not reach the registry' });
  });

  it('a full cache evicts one entry per new image, however many opens shared its read', async () => {
    // 257 distinct images, each a single-platform manifest.
    const images = Array.from({ length: 257 }, (_, i) => {
      const config = imageConfig({ [`/v${i}`]: {} });
      return { config, top: manifest(config) };
    });
    const { f, urls } = registry({ manifests: images.map((m) => m.top), blobs: images.map((m) => m.config) });
    const ask = service(f);
    for (const m of images.slice(0, 256)) await ask({ image: ref(m.top) });
    await Promise.all([ask({ image: ref(images[256]!.top) }), ask({ image: ref(images[256]!.top) })]);
    const before = urls().length;
    // The oldest went to make room; the second-oldest is still remembered.
    await ask({ image: ref(images[1]!.top) });
    expect(urls()).toHaveLength(before);
    await ask({ image: ref(images[0]!.top) });
    expect(urls()).toHaveLength(before + 2);
  });

  it('logs a failed read once, with identifiers only, and puts nothing thrown on the PluginError', async () => {
    const lines: string[] = [];
    const bus = new HookBus();
    registerImageVolumesService(bus, {
      fetch: (async () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('getaddrinfo ENOTFOUND SECRET.example.com'), { code: 'ENOTFOUND' }),
        });
      }) as typeof fetch,
      arch: 'amd64',
    });
    const logged = makeAgentContext({
      sessionId: 's',
      agentId: 'a',
      userId: 'u',
      logger: createLogger({ reqId: 'r', writer: (l) => lines.push(l) }),
    });
    const ask = () => bus.call<unknown, ImageVolumesOutput>(IMAGE_VOLUMES_HOOK, logged, { image: `postgres@${D}` });
    const errs = await Promise.all([ask(), ask()].map(failure));
    for (const err of errs) {
      expect(err).toBeInstanceOf(PluginError);
      expect(err).toMatchObject({ message: 'could not reach the registry' });
      expect((err as Error).cause).toBeUndefined();
    }
    const unreadable = lines.filter((l) => l.includes('image_volumes_unreadable'));
    expect(unreadable).toHaveLength(1);
    expect(unreadable[0]).toContain('"fault":"TypeError<-Error:ENOTFOUND"');
    expect(lines.join('\n')).not.toContain('SECRET');
  });

  it.each([
    ['a tag', { image: 'postgres:17' }],
    ['an extra key', { image: `postgres@${D}`, registry: 'evil.example.com' }],
    ['no image', {}],
  ])('refuses an invalid payload: %s', async (_label, input) => {
    const { f, seen } = registry({});
    const err = await failure(service(f)(input));
    expect(err).toBeInstanceOf(PluginError);
    expect(err).toMatchObject({ code: 'invalid-payload' });
    expect(seen).toEqual([]);
  });

  it('refuses every image on a host CPU it has no build name for', async () => {
    const pg = postgres();
    const { f, seen } = registry(pg.served);
    const err = await failure(service(f, { arch: null })({ image: ref(pg.top) }));
    expect(err).toMatchObject({ code: 'image-volumes-unreadable', message: 'unsupported host CPU' });
    expect(seen).toEqual([]);
  });

  it("reads the build for this host's own CPU by default", async () => {
    const pg = postgres();
    const { f } = registry(pg.served);
    const answer = await service(f, {})({ image: ref(pg.top) });
    if (process.arch === 'arm64') {
      expect(answer).toEqual({ paths: ['/var/lib/postgresql/arm64', '/var/lib/postgresql/data'] });
    } else if (process.arch === 'x64') {
      expect(answer).toEqual({ paths: ['/var/lib/postgresql/data'] });
    }
  });

  it('remembers 256 images and forgets the oldest first', async () => {
    const images = Array.from({ length: 257 }, (_, i) => {
      const config = imageConfig({ [`/v${i}`]: {} });
      return { config, top: manifest(config) };
    });
    const { f, urls } = registry({ manifests: images.map((i) => i.top), blobs: images.map((i) => i.config) });
    const ask = service(f);
    for (const img of images) await ask({ image: ref(img.top) });
    expect(urls()).toHaveLength(257 * 2);
    // The 257th pushed out the 1st, and only the 1st.
    await ask({ image: ref(images[1]!.top) });
    expect(urls()).toHaveLength(257 * 2);
    expect(await ask({ image: ref(images[0]!.top) })).toEqual({ paths: ['/v0'] });
    expect(urls()).toHaveLength(257 * 2 + 2);
  });
});
