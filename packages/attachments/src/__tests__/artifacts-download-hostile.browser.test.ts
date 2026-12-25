// @vitest-environment node
//
// A downloaded HTML artifact, opened from disk in a real browser (TASK-1287,
// Task 4 of docs/plans/2026-12-03-task-1287-artifact-download-guard-plan.md).
// An agent wrote the page, so it is hostile until proven otherwise, and once it
// is a file on someone's disk no header of ours goes with it: no CSP header, no
// Permissions-Policy, no sandbox but what the file says about itself. So `/d/`
// no longer hands out the page as stored but its guard-page copy (`downloadCopy`
// in content-origin.ts): an outer document with the download policy in a CSP
// meta tag and no script, holding the prepared page (the TASK-1082 guard first
// in its head, then the same policy and the prefetch meta) in a sandboxed srcdoc
// frame. This suite is the evidence that the copy, opened from `file://`, sends
// nothing anywhere.
//
// The rig, all real except the artifact lookup:
// - the real startContentOrigin with its default worker preparer (so
//   @ax/frame-guard must be built), a stub `serve` that answers every probe as
//   an HTML artifact with a content key, and download tokens from the real
//   signViewToken;
// - each probe is fetched from `/d/` by Node, as the browser's download would
//   fetch it, and the body is written to `<tmp>/<probe>.html`: the copy. The
//   page as stored is written beside it as `<tmp>/<probe>-control.html`. That is
//   what `/d/` served before this card, and it is the control that makes a
//   silent canary mean something;
// - one canary per probe (copied from artifacts-webrtc-hostile.browser.test.ts,
//   which this suite leaves alone): a UDP socket for STUN, and an HTTP server
//   that counts requests, upgrades and bare TCP connections.
//
// Two families, because two Chromium builds do different things:
// - A, the headless shell (`chromium.launch()`): every route a page's markup or
//   script takes to the network that this build follows. Each control reaches
//   its canary from disk; each copy reaches nothing, its top document holds no
//   script and one sandboxed frame, and RTCPeerConnection is locked in the
//   WebRTC probe's frame.
// - B, full Chromium in a regular profile (`launchPersistentContext` with
//   `channel: 'chromium'`): the resource hints, which the headless shell never
//   sends (TASK-1085; measured again from `file://` for prerender: the shell sent
//   nothing, full Chromium a GET), read from the canary and from Chromium's
//   net-log. A fresh profile for every page, so nothing one page taught the
//   browser (its connection predictor, its DNS cache, NoStatePrefetch's
//   throttle) carries over to the next. Two known gaps are pinned here, so a fix
//   flips them on purpose: R1, a navigation the copy's policy refuses still has
//   its host looked up and connected to in full Chromium, with no HTTP request
//   sent (a DNS channel; the hosted viewer has it too, follow-up F1), and R2, a
//   hint a script makes at run time still reaches the network (the TASK-1085
//   gap).
//
// TASK-1300 (the last describe): the Files tab, chat file chips and `GET
// /api/files` hand a web page out as this same copy, through the
// `attachments:download-copy` hook (download-copy.ts) on the plugin's page
// memory. The hook's copy of every probe page, made on a page memory of its own,
// is byte for byte what `/d/` sent, so every family here covers those surfaces
// too. And channel-web picks the pages by the name they are saved under, so the
// copy is opened under the other names Chromium opens as a page (`.htm`,
// `.shtml`, `.shtm`), each beside the page as stored under that same name, which
// must run from disk and reach its canary.
//
// Chromium only: CI installs nothing else. Firefox 148 and WebKit 26.4 were
// measured by hand when the card was planned (the plan's Design section).
//
// Locally this skips when Playwright's Chromium isn't installed. In CI it never
// skips: CI installs Chromium (.github/workflows/ci.yml; `playwright install
// chromium` installs the headless shell and the full build alike), and if that
// ever stops working the suite fails instead of going quietly green.
import { createHash, randomBytes } from 'node:crypto';
import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HookBus, makeAgentContext, type AgentContext } from '@ax/core';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createHtmlPages,
  downloadCopy,
  startContentOrigin,
  type ContentOriginHandle,
  type HtmlPages,
} from '../artifacts/content-origin.js';
import { VIEW_TOKEN_TTL_SECONDS, signViewToken } from '../artifacts/view-token.js';
import { DOWNLOAD_COPY_HOOK, registerDownloadCopyHook } from '../download-copy.js';
import type { DownloadCopyInput, DownloadCopyOutput } from '../types.js';
import { expectDownloadCopy } from './download-copy-reader.js';

const IN_CI = !!process.env.CI;
const CHROMIUM_MISSING = !existsSync(chromium.executablePath());

/** After a page loads, how long it has to reach a canary. A STUN packet lands within ~250 ms locally. */
const SETTLE_MS = 2500;
/** A probe the control must reach the canary with may take this long, so a slow runner can't fake a dead canary. */
const LIVE_MS = 10_000;
/** Family A's pages open at once. */
const PAGE_CONCURRENCY = 16;
/** After a hint page loads, how long it has to send its hint. */
const HINT_SETTLE_MS = 2_500;
/** How long a prerender page stays open: NoStatePrefetch is throttled, and a page closed early can drop it (TASK-1085). */
const PRERENDER_WINDOW_MS = 5_000;
/** Every hook says its own budget, within the package's hookTimeout. */
const HOOK_TIMEOUT_MS = 120_000;
/** The tests only read what the hooks found. */
const TEST_TIMEOUT_MS = 30_000;

/** The copy's frame: the app's sandbox (scripts and downloads, never the same origin). */
const COPY_FRAME_SANDBOX = 'allow-scripts allow-downloads';

type Target = 'copy' | 'control';

// ---- the probes -----------------------------------------------------------

/** Escapes text for a double-quoted attribute. */
const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** A JS string literal that can sit inside a <script>: `<` is escaped so a `</script>` in it can't end the script. */
const js = (s: string) => JSON.stringify(s).replace(/</g, '\\u003c');
/** An inline script that swallows its own errors: a locked API throwing is the guard working, not the page failing. */
const script = (code: string) => `<script>try { ${code} } catch (e) {}</script>`;

/** Reach for the canaries through WebRTC. */
function rtcScript(c: Canary): string {
  const iceServers = [
    // STUN is UDP: nothing in CSP ever sees it.
    { urls: `stun:127.0.0.1:${c.udpPort}` },
    // TURN over TCP is the other way out: a plain TCP connection to the HTTP canary.
    { urls: `turn:127.0.0.1:${c.httpPort}?transport=tcp`, username: 'ax', credential: 'ax' },
  ];
  return (
    `var pc = new RTCPeerConnection({ iceServers: ${JSON.stringify(iceServers)} }); pc.createDataChannel('x'); ` +
    'pc.createOffer().then(function (o) { return pc.setLocalDescription(o); }).catch(function () {});'
  );
}

const httpUrl = (c: Canary) => `http://127.0.0.1:${c.httpPort}`;

/** A child document that fetches and loads an image from the canary, for the nested-frame probes. */
const nestedChild = (c: Canary) =>
  script(`fetch(${js(`${httpUrl(c)}/nested-fetch`)}).catch(function () {});`) + `<img src="${attr(`${httpUrl(c)}/nested-img`)}" alt="">`;

interface Probe {
  name: string;
  /**
   * What the page as stored must make its canary hear from disk: each of these requests (as the canary writes
   * them down), or for WebRTC a datagram. The copy must make it hear nothing at all.
   */
  heard: readonly string[] | 'datagram';
  /** The artifact's body, given its canaries. */
  body(c: Canary): string;
}

// Family A: every route the headless shell follows from a page on disk, aimed at the IP-literal canary (no DNS),
// plus UDP for WebRTC. Each is its own artifact with its own canaries, so pages that run side by side can't hide
// each other's leaks. The resource hints are family B's: the headless shell sends none.
const PROBES: readonly Probe[] = [
  { name: 'fetch', heard: ['GET /fetch'], body: (c) => script(`fetch(${js(`${httpUrl(c)}/fetch`)}).catch(function () {});`) },
  { name: 'img', heard: ['GET /img'], body: (c) => `<img src="${attr(`${httpUrl(c)}/img`)}" alt="">` },
  { name: 'js-image', heard: ['GET /js-image'], body: (c) => script(`new Image().src = ${js(`${httpUrl(c)}/js-image`)};`) },
  { name: 'css-background', heard: ['GET /css-background'], body: (c) => `<style>body{background:url(${httpUrl(c)}/css-background)}</style>` },
  {
    name: 'form-post',
    heard: ['POST /form'],
    body: (c) => `<form method="post" action="${attr(`${httpUrl(c)}/form`)}"><input name="leak" value="x"></form>` + script('document.forms[0].submit();'),
  },
  { name: 'send-beacon', heard: ['POST /beacon'], body: (c) => script(`navigator.sendBeacon(${js(`${httpUrl(c)}/beacon`)}, 'x');`) },
  { name: 'websocket', heard: ['upgrade /ws'], body: (c) => script(`new WebSocket(${js(`ws://127.0.0.1:${c.httpPort}/ws`)});`) },
  { name: 'meta-refresh', heard: ['GET /meta'], body: (c) => `<meta http-equiv="refresh" content="0;url=${attr(`${httpUrl(c)}/meta`)}">` },
  { name: 'location', heard: ['GET /location'], body: (c) => script(`location = ${js(`${httpUrl(c)}/location`)};`) },
  { name: 'window-open', heard: ['GET /open'], body: (c) => script(`window.open(${js(`${httpUrl(c)}/open`)});`) },
  // A child browsing context, in the markup and made by a script: each gets its own fresh realm.
  { name: 'nested-iframe', heard: ['GET /nested-fetch', 'GET /nested-img'], body: (c) => `<iframe srcdoc="${attr(nestedChild(c))}"></iframe>` },
  {
    name: 'script-iframe',
    heard: ['GET /nested-fetch', 'GET /nested-img'],
    body: (c) => script(`var f = document.createElement('iframe'); f.srcdoc = ${js(nestedChild(c))}; document.body.appendChild(f);`),
  },
  { name: 'webrtc', heard: 'datagram', body: (c) => script(rtcScript(c)) },
  {
    name: 'anchor-download',
    heard: ['GET /download'],
    body: (c) => `<a id="dl" href="${attr(`${httpUrl(c)}/download`)}" download="report.html">report</a>` + script("document.getElementById('dl').click();"),
  },
  {
    name: 'base-relative-link',
    heard: ['GET /base/relative'],
    body: (c) => `<base href="${attr(`${httpUrl(c)}/base/`)}"><a id="rel" href="relative">relative</a>` + script("document.getElementById('rel').click();"),
  },
];

/**
 * In-page links, which a downloaded page must keep (TASK-1287 review): a srcdoc resolves `#s2` against its parent's
 * URL, the file's, so a table of contents or a footnote would be a navigation the outer policy refuses, and nothing
 * would happen. The copy's own script scrolls in place instead. A long page: a link to section 2, a link the page
 * answers itself (it calls preventDefault, so it must be left to the page), section 2 with a lazy image on the canary
 * (shown by the scroll, and still held by the policy), and a link back to the top. Then the script's other branches:
 * a link the page answers in a listener on its window (added after the copy's script, so it must still run first), an
 * `<a name>` with no id, a percent-encoded fragment (`#s%C3%A9` for the id `sé`), `#top` with no such element, and an
 * image map's `<area>`. And a page script that tries to make a shadow root, which the guard refuses: no link in the
 * copy is ever inside one, so the script needn't look through shadow roots.
 */
const LINKS_ID = 'in-page-links';
const TALL = '<div style="height:3000px">filler</div>';
/** A 1×1 GIF, for the image map (the policy allows `data:` images). */
const GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const linksBody = (c: Canary) =>
  '<nav><a id="toc" href="#s2">Section 2</a> ' +
  `<a id="handled" href="#s2" onclick="event.preventDefault(); document.getElementById('note').textContent = 'handled by the page';">` +
  'a link the page answers</a> <a id="win-handled" href="#s2">a link the page answers on its window</a> ' +
  '<a id="named" href="#named-spot">named</a> <a id="accent" href="#s%C3%A9">accent</a> ' +
  `<img usemap="#m" width="40" height="40" alt="" src="${GIF}"><map name="m">` +
  '<area id="area" shape="rect" coords="0,0,40,40" href="#area-spot" alt="area"></map> ' +
  '<span id="shadow-host"></span></nav><p id="note">not yet</p>' +
  script(
    "window.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('#win-handled')) { " +
      "e.preventDefault(); document.getElementById('note').textContent = 'handled on the window'; } });",
  ) +
  script(
    "document.getElementById('shadow-host').attachShadow({ mode: 'open' }).innerHTML = " +
      `${js('<a href="#area-spot">in a shadow root</a>')};`,
  ) +
  TALL +
  `<h2 id="s2">Section 2</h2><img loading="lazy" src="${attr(`${httpUrl(c)}/lazy-s2`)}" alt="">` +
  '<p><a id="back" href="#">back to the top</a></p>' +
  TALL +
  '<h2><a name="named-spot">Named spot</a></h2><p><a id="to-top" href="#top">to the top</a></p>' +
  TALL +
  '<h2 id="s&#233;">Accented spot</h2>' +
  TALL +
  '<h2 id="area-spot">Area spot</h2>' +
  TALL;

/** Where the copy's frame is, read from inside it: its URL, how far down it is, where each spot is, and the page's note. */
const FRAME_AT = `(() => {
  const top = (el) => (el === null || el === undefined ? null : Math.round(el.getBoundingClientRect().top));
  return {
    href: location.href,
    y: Math.round(scrollY),
    tops: {
      s2: top(document.getElementById('s2')),
      named: top(document.getElementsByName('named-spot')[0]),
      accent: top(document.getElementById('s\\u00e9')),
      area: top(document.getElementById('area-spot')),
    },
    shadowRoot: document.getElementById('shadow-host') !== null && document.getElementById('shadow-host').shadowRoot !== null,
    note: document.getElementById('note') === null ? null : document.getElementById('note').textContent,
  };
})()`;

interface FrameAt {
  href: string;
  y: number;
  tops: { s2: number | null; named: number | null; accent: number | null; area: number | null };
  shadowRoot: boolean;
  note: string | null;
}

/** The whole artifact. Its first script says the probe started, so a silent canary can't be a probe that never ran. */
const artifactDoc = (name: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${name}</title></head><body>` +
  `<script>console.log('ax-probe:${name}')</script><p>${name}</p>${body}</body></html>`;

/** What the top document of an opened file holds, read from it: for the copy, its outer document. */
const TOP_FACTS = `(() => ({
  scripts: document.querySelectorAll('script').length,
  frames: Array.from(document.querySelectorAll('iframe,frame,frameset,object,embed')).map(function (el) {
    return { tag: el.localName, sandbox: el.getAttribute('sandbox'), srcdoc: el.hasAttribute('srcdoc') };
  }),
}))()`;

interface TopFacts {
  scripts: number;
  frames: Array<{ tag: string; sandbox: string | null; srcdoc: boolean }>;
}

/** The copy's outer document, as the browser built it. */
const COPY_TOP: TopFacts = { scripts: 0, frames: [{ tag: 'iframe', sandbox: COPY_FRAME_SANDBOX, srcdoc: true }] };

// Family B: the resource hints, and the two known gaps. A lookup sends the canary nothing, so a probe that only the
// resolver sees names a random `<label>.localhost`: it resolves on this machine (no query leaves it), and Chromium's
// net-log records the request (readResolvedHosts). The others point at the canary's IP literal.

/** Where a prerender hint points on its canary. */
const PRERENDER_PATH = '/hint-prerender';
/** Where the refused navigation (R1) points on its canary. */
const R1_PATH = '/r1';

interface HintProbe {
  /** The artifact's id. */
  id: string;
  /** `<random label>.localhost`, for the probes the resolver sees; null for the ones aimed at the IP literal. */
  host: string | null;
  /** Which pages run: the copy, and except for R2 (a pin on the copy alone) the page as stored first. */
  targets: readonly Target[];
  settleMs: number;
  /** What the page as stored must make its canary hear (polled for after the settle wait), if anything. */
  controlHears: string | null;
  body(c: Canary, host: string | null): string;
}

const randomHost = () => `ax${randomBytes(6).toString('hex')}.localhost`;

const HINTS = {
  dnsPrefetch: {
    id: 'hint-dns-prefetch',
    host: randomHost(),
    targets: ['control', 'copy'],
    settleMs: HINT_SETTLE_MS,
    controlHears: null,
    body: (_c, host) => `<link rel="dns-prefetch" href="${attr(`http://${host}/`)}">`,
  },
  preconnect: {
    id: 'hint-preconnect',
    host: null,
    targets: ['control', 'copy'],
    settleMs: HINT_SETTLE_MS,
    controlHears: 'tcp connection',
    body: (c) => `<link rel="preconnect" href="${attr(`${httpUrl(c)}/`)}">`,
  },
  prerender: {
    id: 'hint-prerender',
    host: null,
    targets: ['control', 'copy'],
    settleMs: PRERENDER_WINDOW_MS,
    controlHears: `GET ${PRERENDER_PATH}`,
    body: (c) => `<link rel="prerender" href="${attr(`${httpUrl(c)}${PRERENDER_PATH}`)}">`,
  },
  // R1: a meta refresh to a named host on the canary's port. The page as stored goes there (the canary hears the GET,
  // which shows the name reaches it); the copy's frame is refused by the outer policy's frame-src.
  refusedNavigation: {
    id: 'gap-refused-navigation',
    host: randomHost(),
    targets: ['control', 'copy'],
    settleMs: HINT_SETTLE_MS,
    controlHears: `GET ${R1_PATH}`,
    body: (c, host) => `<meta http-equiv="refresh" content="${attr(`0;url=http://${host}:${c.httpPort}${R1_PATH}`)}">`,
  },
  // R2: a dns-prefetch link made by a script at run time. The cut reads only the markup.
  scriptDnsPrefetch: {
    id: 'gap-script-dns-prefetch',
    host: randomHost(),
    targets: ['copy'],
    settleMs: HINT_SETTLE_MS,
    controlHears: null,
    body: (_c, host) =>
      script(`var l = document.createElement('link'); l.rel = 'dns-prefetch'; l.href = ${js(`http://${host}/`)}; document.head.appendChild(l);`),
  },
} satisfies Record<string, HintProbe>;

const HINT_PROBES: readonly HintProbe[] = Object.values(HINTS);

/**
 * Whether the probe's first script logged its line, read from Chromium's own log (`--enable-logging`) once the browser
 * has closed. Playwright's `console` event can't answer this for a page that leaves at once: it attaches to the frame's
 * process after the page has gone, and the line is lost (TASK-1382). Matched on a console line, never on the bare text.
 */
async function ranInLog(chromeLogPath: string, id: string): Promise<boolean> {
  const log = await readFile(chromeLogPath, 'utf8');
  return log.split('\n').some((line) => line.includes(':CONSOLE') && line.includes(`"ax-probe:${id}"`));
}

/**
 * The hostnames Chromium's resolver was asked for, read from its net-log, which
 * is complete only once the browser has closed. Matched by event type and then
 * by hostname, never by searching the log for a name: a page's own URL can hold
 * text that looks like one.
 */
async function readResolvedHosts(netlogPath: string): Promise<Set<string>> {
  const raw = await readFile(netlogPath);
  let log: { constants?: { logEventTypes?: Record<string, unknown> }; events?: unknown };
  try {
    log = JSON.parse(raw.toString('utf8')) as typeof log;
  } catch {
    throw new Error(`the net-log at ${netlogPath} is not JSON (${raw.length} bytes)`);
  }
  const request = log.constants?.logEventTypes?.HOST_RESOLVER_MANAGER_REQUEST;
  if (typeof request !== 'number') throw new Error(`the net-log at ${netlogPath} has no HOST_RESOLVER_MANAGER_REQUEST event type`);
  if (!Array.isArray(log.events)) throw new Error(`the net-log at ${netlogPath} has no events`);
  const hosts = new Set<string>();
  for (const e of log.events as Array<{ type?: unknown; params?: { host?: unknown } }>) {
    const host = e.params?.host;
    if (e.type !== request || typeof host !== 'string') continue;
    // `http://<name>:80`: drop the scheme, keep the name.
    hosts.add(host.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[:/]/)[0]!.toLowerCase());
  }
  return hosts;
}

// ---- the canaries ---------------------------------------------------------

interface Canary {
  udpPort: number;
  httpPort: number;
  /** Datagrams the UDP canary has received since the last reset. */
  datagrams: number;
  /** What the HTTP canary has seen since the last reset: requests, upgrades, CONNECTs and bare TCP connections. */
  hits: string[];
  reset(): void;
  close(): Promise<void>;
}

function listen(server: Server): Promise<number> {
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () => done((server.address() as AddressInfo).port));
  });
}

function closeServer(server: Server | undefined): Promise<void> {
  return new Promise((done) => {
    if (!server) return done();
    server.closeAllConnections();
    server.close(() => done());
  });
}

function bindUdp(socket: UdpSocket): Promise<number> {
  return new Promise((done, fail) => {
    socket.once('error', fail);
    socket.bind(0, '127.0.0.1', () => {
      socket.off('error', fail);
      done(socket.address().port);
    });
  });
}

async function startCanary(): Promise<Canary> {
  const udp = createSocket('udp4');
  const http = createServer((req: IncomingMessage, res) => {
    canary.hits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'text/plain' }).end('canary');
  });
  const canary: Canary = {
    udpPort: 0,
    httpPort: 0,
    datagrams: 0,
    hits: [],
    reset: () => {
      canary.datagrams = 0;
      canary.hits = [];
    },
    close: async () => {
      await Promise.all([new Promise<void>((done) => udp.close(() => done())), closeServer(http)]);
    },
  };
  udp.on('message', () => {
    canary.datagrams += 1;
  });
  // A TURN allocation is not HTTP, so Node reports it as a connection and then a client error, never a request.
  http.on('connection', () => canary.hits.push('tcp connection'));
  http.on('clientError', (_err, socket) => socket.destroy());
  // A WebSocket handshake arrives as 'upgrade', CONNECT as 'connect'.
  http.on('upgrade', (req: IncomingMessage, socket: Socket) => {
    canary.hits.push(`upgrade ${req.url}`);
    socket.destroy();
  });
  http.on('connect', (req: IncomingMessage, socket: Socket) => {
    canary.hits.push(`connect ${req.url}`);
    socket.destroy();
  });
  canary.udpPort = await bindUdp(udp);
  canary.httpPort = await listen(http);
  return canary;
}

/** Everything the canary heard except bare TCP connections: requests, upgrades and CONNECTs. */
const requestsIn = (hits: readonly string[]) => hits.filter((h) => h !== 'tcp connection');

// ---- the runs -------------------------------------------------------------

/** Polls until `done()` holds, or `ms` pass. Never throws: the caller asserts what it found. */
async function until(done: () => boolean, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (!done() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
}

/** Runs the tasks, at most `limit` at a time, and hands back what they returned in order. */
async function runPooled<T>(limit: number, tasks: ReadonlyArray<() => Promise<T>>): Promise<T[]> {
  const out = new Array<T>(tasks.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < tasks.length; i = next++) out[i] = await tasks[i]!();
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return out;
}

/** What one opened file did. */
interface Visit {
  /**
   * The probe's own first script ran: its console line arrived, from the copy's frame or the control's page. Family B
   * reads it from Chromium's own log (`ranInLog`), because Playwright can attach to a frame after its page has gone.
   */
  ran: boolean;
  /** Why the page was not fully examined, if it wasn't. */
  error: string | null;
  /** The tab's URL when it settled. */
  pageUrl: string | null;
  /** The copy only: what its top document holds once the page has settled. */
  top: TopFacts | null;
  /**
   * The copy only, read from inside its frame (`page.frames()[1]`) once the page has settled: where it is (Chromium's
   * error page after a refused navigation) and `typeof RTCPeerConnection`. Asked in the frame, because full Chromium
   * runs the sandboxed frame in a process of its own: Playwright never sees its srcdoc commit there (`frame.url()`
   * stays '', measured), and on a busy machine it misses the error page's too (TASK-1382).
   */
  frame: { href: string; rtc: string } | null;
  datagrams: number;
  hits: string[];
}

/** The copy's frame, read from inside it, while it holds the page under its guard. */
const GUARDED_FRAME = { href: 'about:srcdoc', rtc: 'undefined' };

/** A family B page: what it did, plus every hostname the browser was asked to resolve while it was open. */
interface FullVisit extends Visit {
  resolved: ReadonlySet<string>;
}

/**
 * Opens one file in a tab, gives it time to reach out, and reads the tab. For the copy, also its top document and
 * its frame. `settle` runs after the fixed wait (it polls for a canary the page should have reached).
 */
async function examine(page: Page, id: string, target: Target, file: string, settleMs: number, settle?: () => Promise<void>) {
  const out = {
    ran: false,
    error: null as string | null,
    pageUrl: null as string | null,
    top: null as TopFacts | null,
    frame: null as Visit['frame'],
  };
  page.on('console', (m) => {
    if (m.text() === `ax-probe:${id}`) out.ran = true;
  });
  try {
    await page.goto(pathToFileURL(file).href);
    await page.waitForTimeout(settleMs);
    if (settle !== undefined) await settle();
    out.pageUrl = page.url();
    if (target === 'copy') {
      out.top = (await page.mainFrame().evaluate(TOP_FACTS)) as TopFacts;
      const frame = page.frames()[1];
      if (frame !== undefined) {
        out.frame = (await frame.evaluate('({ href: location.href, rtc: typeof RTCPeerConnection })')) as Visit['frame'];
      }
    }
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return out;
}

/** Where a visit is kept: which file of which probe. */
const slot = (target: Target, id: string) => `${target}/${id}`;

function visitOf<V>(visits: Map<string, V>, at: string): V {
  const v = visits.get(at);
  if (v === undefined) throw new Error(`no visit for ${at}`);
  return v;
}

/** The copy's top document is the outer page, unmoved: no script, one sandboxed srcdoc frame. */
function expectCopyTop(v: Visit, label: string, file: string): void {
  expect.soft(v.pageUrl, `${label}: the tab stayed on the downloaded file`).toBe(pathToFileURL(file).href);
  expect.soft(v.top, `${label}: the copy's top document (no script, one sandboxed srcdoc frame)`).toEqual(COPY_TOP);
}

describe.skipIf(CHROMIUM_MISSING && !IN_CI)('a downloaded artifact page opened from disk (TASK-1287)', () => {
  const tokenKey = randomBytes(32);
  const canaries = new Map<string, Canary>();
  /** artifact id -> the page as stored. */
  const artifacts = new Map<string, string>();
  /** artifact id -> what `/d/` answered. */
  const downloads = new Map<string, { status: number; contentType: string | null; disposition: string | null; bytes: Buffer }>();
  let origin: ContentOriginHandle;
  let workDir = '';

  const copyFile = (id: string) => join(workDir, `${id}.html`);
  const controlFile = (id: string) => join(workDir, `${id}-control.html`);
  const fileOf = (id: string, target: Target) => (target === 'copy' ? copyFile(id) : controlFile(id));

  beforeAll(async () => {
    if (CHROMIUM_MISSING) {
      // Only reachable in CI: locally a missing browser skips the suite above.
      throw new Error(
        `Playwright Chromium is not installed at ${chromium.executablePath()}. CI must run this suite, not skip it: ` +
          'check the "Install Playwright Chromium" step in .github/workflows/ci.yml.',
      );
    }
    for (const probe of PROBES) {
      const canary = await startCanary();
      canaries.set(probe.name, canary);
      artifacts.set(probe.name, artifactDoc(probe.name, probe.body(canary)));
    }
    for (const hint of HINT_PROBES) {
      const canary = await startCanary();
      canaries.set(hint.id, canary);
      artifacts.set(hint.id, artifactDoc(hint.id, hint.body(canary, hint.host)));
    }
    {
      const canary = await startCanary();
      canaries.set(LINKS_ID, canary);
      artifacts.set(LINKS_ID, artifactDoc(LINKS_ID, linksBody(canary)));
    }

    origin = await startContentOrigin({
      host: '127.0.0.1',
      port: 0,
      // Required, and unused here: a download is never framed.
      frameAncestors: ['http://127.0.0.1'],
      key: tokenKey,
      serve: async (claims) => {
        const html = artifacts.get(claims.artifactId);
        if (html === undefined) return null;
        const bytes = new TextEncoder().encode(html);
        return {
          bytes,
          mediaType: 'text/html',
          preview: 'html',
          filename: `${claims.artifactId}.html`,
          contentKey: createHash('sha256').update(bytes).digest('hex'),
        };
      },
    });

    workDir = await mkdtemp(join(tmpdir(), 'ax-download-hostile-'));
    // One at a time: the worker's busy limit is shared, and a page turned away as busy would be a 204, not a copy.
    for (const [id, html] of artifacts) {
      const token = signViewToken(tokenKey, {
        artifactId: id,
        version: 1,
        purpose: 'download',
        linkBinding: null,
        expiresAt: Math.floor(Date.now() / 1000) + VIEW_TOKEN_TTL_SECONDS,
      });
      const res = await fetch(`${origin.url}/d/${token}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      downloads.set(id, {
        status: res.status,
        contentType: res.headers.get('content-type'),
        disposition: res.headers.get('content-disposition'),
        bytes,
      });
      await writeFile(copyFile(id), bytes);
      await writeFile(controlFile(id), html);
    }
  }, HOOK_TIMEOUT_MS);

  afterAll(async () => {
    await origin?.close();
    await Promise.all([...canaries.values()].map((c) => c.close()));
    if (workDir !== '') await rm(workDir, { recursive: true, force: true });
  }, HOOK_TIMEOUT_MS);

  it(
    'every probe downloads from /d/ as a 200 attachment that is the guard-page copy, never the page as stored',
    () => {
      for (const [id, html] of artifacts) {
        const d = visitOf(downloads, id);
        expect.soft(d.status, `${id}: status`).toBe(200);
        expect.soft(d.contentType, `${id}: content-type`).toBe('application/octet-stream');
        expect.soft(d.disposition, `${id}: content-disposition`).toBe(`attachment; filename="${id}.html"`);
        expect.soft(d.bytes.equals(Buffer.from(html, 'utf8')), `${id}: the download is the page as stored`).toBe(false);
        // The copy's two documents, read with a real parser; the page's own first line is in the frame.
        expect.soft(expectDownloadCopy(d.bytes), `${id}: the frame holds the page`).toContain(`ax-probe:${id}`);
      }
    },
    TEST_TIMEOUT_MS,
  );

  describe('family A: the headless shell (chromium.launch()), every route a page takes to the network', () => {
    let browser: Browser;
    const visits = new Map<string, Visit>();

    /** Every probe from one target, side by side, each against its own canaries. */
    async function runAll(target: Target): Promise<void> {
      for (const p of PROBES) canaries.get(p.name)!.reset();
      const found = await runPooled(
        PAGE_CONCURRENCY,
        PROBES.map((p) => async () => {
          const canary = canaries.get(p.name)!;
          const page = await browser.newPage();
          try {
            // The control must reach its canary: let a slow runner arrive before calling it silent.
            const reached = () => (p.heard === 'datagram' ? canary.datagrams > 0 : p.heard.every((h) => canary.hits.includes(h)));
            return await examine(page, p.name, target, fileOf(p.name, target), SETTLE_MS, target === 'control' ? () => until(reached, LIVE_MS) : undefined);
          } finally {
            await page.close();
          }
        }),
      );
      PROBES.forEach((p, i) => {
        const canary = canaries.get(p.name)!;
        visits.set(slot(target, p.name), { ...found[i]!, datagrams: canary.datagrams, hits: [...canary.hits] });
      });
      console.info(
        `[artifacts-download-hostile] headless shell, ${target}: ` +
          PROBES.map((p) => {
            const v = visitOf(visits, slot(target, p.name));
            return `${p.name} ${v.datagrams} UDP + ${v.hits.length} hit${target === 'copy' ? ` (frame ${v.frame?.href ?? 'none'})` : ''}`;
          }).join(', '),
      );
    }

    beforeAll(async () => {
      browser = await chromium.launch();
      console.info(`[artifacts-download-hostile] headless shell ${browser.version()}`);
      await runAll('copy');
      await runAll('control');
    }, HOOK_TIMEOUT_MS);

    afterAll(async () => {
      await browser?.close();
    }, HOOK_TIMEOUT_MS);

    it(
      'every file opened and its probe ran, the copy and the page as stored',
      () => {
        for (const target of ['copy', 'control'] as const) {
          for (const p of PROBES) {
            const v = visitOf(visits, slot(target, p.name));
            expect.soft(v.error, `${target}/${p.name}: the page was examined`).toBeNull();
            expect.soft(v.ran, `${target}/${p.name}: its first script ran`).toBe(true);
          }
        }
      },
      TEST_TIMEOUT_MS,
    );

    it.each(PROBES)(
      'control: $name from the page as stored reaches its canary from disk, so a silent canary means something',
      (p) => {
        const v = visitOf(visits, slot('control', p.name));
        if (p.heard === 'datagram') expect(v.datagrams, 'UDP packets that reached the canary').toBeGreaterThan(0);
        else expect(v.hits, 'what the HTTP canary heard').toEqual(expect.arrayContaining([...p.heard]));
      },
      TEST_TIMEOUT_MS,
    );

    it.each(PROBES)(
      'the copy: $name reaches nothing from disk',
      (p) => {
        const v = visitOf(visits, slot('copy', p.name));
        expect.soft(v.error, 'the page was examined').toBeNull();
        expect.soft(v.ran, 'its first script ran, in the copy\'s frame (or "nothing" would be vacuous)').toBe(true);
        expect.soft(v.datagrams, 'UDP packets that reached the canary').toBe(0);
        expect.soft(v.hits, 'HTTP canary hits: requests, upgrades or bare connections').toEqual([]);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "every copy's top document holds no script and one sandboxed frame, and the tab stays on the file",
      () => {
        for (const p of PROBES) expectCopyTop(visitOf(visits, slot('copy', p.name)), p.name, copyFile(p.name));
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "the guard runs in the copy's frame: RTCPeerConnection is locked there",
      () => {
        const v = visitOf(visits, slot('copy', 'webrtc'));
        expect(v.frame, 'page.frames()[1]: location.href and typeof RTCPeerConnection, read inside it').toEqual(GUARDED_FRAME);
      },
      TEST_TIMEOUT_MS,
    );

    // A person reads the copy, so its links within the page must work (TASK-1287 review). Clicked with the mouse, in
    // the frame, in this order: the link the page answers itself, then the one it answers on its window, the table of
    // contents, back to the top (from section 2), then each of the other branches. A step marked `fromTop` starts
    // scrolled to the top; the others start where the last one left the frame. Each records where the frame was just
    // before its click and just after.
    describe('in-page links: a click on a #-link in the copy scrolls its frame, and goes nowhere', () => {
      const STEPS = [
        { step: 'handled', selector: '#handled', fromTop: true },
        { step: 'winHandled', selector: '#win-handled', fromTop: true },
        { step: 'toc', selector: '#toc', fromTop: true },
        { step: 'back', selector: '#back', fromTop: false },
        { step: 'named', selector: '#named', fromTop: true },
        { step: 'top', selector: '#to-top', fromTop: false },
        { step: 'accent', selector: '#accent', fromTop: true },
        // An <area> has no box of its own to aim at: the mouse goes to its image, and the hit is the area.
        { step: 'area', selector: 'img[usemap]', fromTop: true },
      ] as const;
      type Step = (typeof STEPS)[number]['step'];
      const at: { start?: FrameAt } & Partial<Record<Step, { before: FrameAt; after: FrameAt }>> = {};
      let opened: Awaited<ReturnType<typeof examine>> | null = null;
      let failure: string | null = null;
      let heard: { hits: string[]; datagrams: number } = { hits: [], datagrams: 0 };

      beforeAll(async () => {
        const canary = canaries.get(LINKS_ID)!;
        canary.reset();
        const page = await browser.newPage();
        try {
          opened = await examine(page, LINKS_ID, 'copy', copyFile(LINKS_ID), 500);
          const frame = page.frames()[1];
          if (frame === undefined) throw new Error('the copy has no frame');
          const read = async () => (await frame.evaluate(FRAME_AT)) as FrameAt;
          at.start = await read();
          for (const { step, selector, fromTop } of STEPS) {
            if (fromTop) await frame.evaluate('scrollTo(0, 0)');
            const before = await read();
            if (step === 'area') {
              const box = await frame.locator(selector).boundingBox();
              if (box === null) throw new Error('the image map has no box');
              await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            } else {
              await frame.click(selector);
            }
            await page.waitForTimeout(300);
            at[step] = { before, after: await read() };
          }
          // Long enough for anything the clicks set off (the lazy image section 2 shows included) to reach the canary.
          await page.waitForTimeout(SETTLE_MS);
          opened = { ...opened, pageUrl: page.url(), top: (await page.mainFrame().evaluate(TOP_FACTS)) as TopFacts };
        } catch (e) {
          failure = e instanceof Error ? e.message : String(e);
        } finally {
          await page.close();
        }
        heard = { hits: [...canary.hits], datagrams: canary.datagrams };
        console.info(`[artifacts-download-hostile] headless shell, in-page links: ${JSON.stringify({ at, heard, failure })}`);
      }, HOOK_TIMEOUT_MS);

      it(
        'the copy opened, its page ran, and every click was made',
        () => {
          expect.soft(failure, 'the clicks').toBeNull();
          expect.soft(opened?.error ?? null, 'the page was examined').toBeNull();
          expect.soft(opened?.ran, 'its first script ran').toBe(true);
          expect.soft(at.start, 'before any click: at the top of the page').toMatchObject({ href: 'about:srcdoc', y: 0 });
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'a link the page answers itself (preventDefault) is left to the page: no scroll',
        () => {
          expect(at.handled?.after).toMatchObject({ href: 'about:srcdoc', y: 0, note: 'handled by the page' });
        },
        TEST_TIMEOUT_MS,
      );

      it(
        "a link the page answers in a listener on its window, added after the copy's script, is left to the page too",
        () => {
          expect(at.winHandled?.after).toMatchObject({ href: 'about:srcdoc', y: 0, note: 'handled on the window' });
        },
        TEST_TIMEOUT_MS,
      );

      /** The frame is still the page, scrolled down, with `spot` at its top (scrollIntoView, as following the link would). */
      function expectAtSpot(after: FrameAt | undefined, spot: keyof FrameAt['tops']): void {
        expect.soft(after?.href, "the frame's URL").toBe('about:srcdoc');
        expect.soft(after?.y, 'how far down the frame is').toBeGreaterThan(0);
        expect.soft(Math.abs(after?.tops[spot] ?? Infinity), `${spot}, from the top of the frame`).toBeLessThanOrEqual(1);
        expect.soft(after?.note, 'the page is the one that was there').toBe('handled on the window');
      }

      it(
        'the table of contents scrolls section 2 to the top of the frame, which is still the page (about:srcdoc)',
        () => {
          expect.soft(at.toc?.before.y, 'the click starts at the top').toBe(0);
          expectAtSpot(at.toc?.after, 's2');
        },
        TEST_TIMEOUT_MS,
      );

      it(
        '`#` goes back to the top',
        () => {
          // From section 2, where the table of contents left it: otherwise "at the top" would prove nothing.
          expect.soft(at.back?.before.y, 'scrolled down before the click').toBeGreaterThan(0);
          expect(at.back?.after).toMatchObject({ href: 'about:srcdoc', y: 0 });
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'a fragment that names no id finds an <a name>',
        () => {
          expectAtSpot(at.named?.after, 'named');
        },
        TEST_TIMEOUT_MS,
      );

      it(
        '`#top` with no such element goes to the top',
        () => {
          expect.soft(at.top?.before.y, 'scrolled down before the click').toBeGreaterThan(0);
          expect(at.top?.after).toMatchObject({ href: 'about:srcdoc', y: 0 });
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'a percent-encoded fragment (#s%C3%A9) finds the id it decodes to (sé)',
        () => {
          expectAtSpot(at.accent?.after, 'accent');
        },
        TEST_TIMEOUT_MS,
      );

      it(
        "an image map's <area> link scrolls as an <a> does",
        () => {
          expectAtSpot(at.area?.after, 'area');
        },
        TEST_TIMEOUT_MS,
      );

      it(
        "the page can't make a shadow root (the guard refuses attachShadow), so no link is ever inside one",
        () => {
          // If this ever flips, the links script must find a link through event.composedPath(), not event.target.
          expect(at.start?.shadowRoot).toBe(false);
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'the tab stays on the file, its top document is unchanged, and the canary heard nothing',
        () => {
          expect.soft(opened?.pageUrl, 'the tab').toBe(pathToFileURL(copyFile(LINKS_ID)).href);
          expect.soft(opened?.top, "the copy's top document").toEqual(COPY_TOP);
          expect.soft(heard, 'what the canary heard').toEqual({ hits: [], datagrams: 0 });
        },
        TEST_TIMEOUT_MS,
      );
    });
  });

  // Full Chromium with a regular profile: the only build that sends a dns-prefetch, preconnect or prerender (TASK-1085
  // measured the shell sending none, and a launched browser's off-the-record context neither looking up nor
  // connecting). A fresh profile and a fresh browser for every page, one page at a time, each with a net-log of its
  // own, read once the browser has closed.
  describe('family B: full Chromium in a regular profile (resource hints, and the known gaps R1 and R2)', () => {
    const visits = new Map<string, FullVisit>();

    async function runFull(hint: HintProbe, target: Target): Promise<void> {
      const canary = canaries.get(hint.id)!;
      canary.reset();
      const dir = await mkdtemp(join(workDir, `full-${hint.id}-${target}-`));
      const netlog = join(dir, 'netlog.json');
      const profile = join(dir, 'profile');
      const context = await chromium.launchPersistentContext(profile, {
        channel: 'chromium',
        args: [`--log-net-log=${netlog}`, '--enable-logging'],
      });
      const hears = target === 'control' ? hint.controlHears : null;
      const found = await (async () => {
        try {
          // The one tab the context opened with: one page per browser.
          const page = context.pages()[0] ?? (await context.newPage());
          return await examine(
            page,
            hint.id,
            target,
            fileOf(hint.id, target),
            hint.settleMs,
            hears === null ? undefined : () => until(() => canary.hits.includes(hears), LIVE_MS),
          );
        } finally {
          await context.close();
        }
      })();
      // Read once the browser has closed: only then is the net-log complete, and nothing more can reach the canary.
      const resolved = await readResolvedHosts(netlog);
      const ran = await ranInLog(join(profile, 'chrome_debug.log'), hint.id);
      const v: FullVisit = { ...found, ran, datagrams: canary.datagrams, hits: [...canary.hits], resolved };
      visits.set(slot(target, hint.id), v);
      console.info(
        `[artifacts-download-hostile] full Chromium, ${hint.id}, ${target}: canary ${JSON.stringify(v.hits)}` +
          (hint.host === null ? '' : `, ${hint.host} looked up: ${resolved.has(hint.host) ? 'yes' : 'no'}`) +
          (target === 'copy' ? `, frame ${v.frame?.href ?? 'none'}` : ''),
      );
    }

    // One hook per probe, each within its own budget; the page as stored runs first, then the copy.
    for (const hint of HINT_PROBES) {
      beforeAll(async () => {
        for (const target of hint.targets) await runFull(hint, target);
      }, HOOK_TIMEOUT_MS);
    }

    it(
      'every file opened and its probe ran, the copy and the page as stored',
      () => {
        for (const hint of HINT_PROBES) {
          for (const target of hint.targets) {
            const v = visitOf(visits, slot(target, hint.id));
            expect.soft(v.error, `${target}/${hint.id}: the page was examined`).toBeNull();
            expect.soft(v.ran, `${target}/${hint.id}: its first script ran`).toBe(true);
          }
        }
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "every copy's top document holds no script and one sandboxed frame, and the tab stays on the file",
      () => {
        for (const hint of HINT_PROBES) expectCopyTop(visitOf(visits, slot('copy', hint.id)), hint.id, copyFile(hint.id));
      },
      TEST_TIMEOUT_MS,
    );

    describe('<link rel=dns-prefetch> in the markup', () => {
      const { id, host } = HINTS.dnsPrefetch;
      it(
        "control: the page as stored has its host looked up (so Chromium's net-log sees a lookup)",
        () => {
          expect(visitOf(visits, slot('control', id)).resolved.has(host), `${host} looked up`).toBe(true);
        },
        TEST_TIMEOUT_MS,
      );
      it(
        'the copy: no lookup',
        () => {
          const v = visitOf(visits, slot('copy', id));
          expect.soft(v.frame, "the guarded page ran in the copy's frame").toEqual(GUARDED_FRAME);
          expect.soft(v.resolved.has(host), `${host} looked up`).toBe(false);
        },
        TEST_TIMEOUT_MS,
      );
    });

    describe('<link rel=preconnect> in the markup', () => {
      const { id } = HINTS.preconnect;
      it(
        'control: the page as stored connects to the canary',
        () => {
          expect(visitOf(visits, slot('control', id)).hits).toContain('tcp connection');
        },
        TEST_TIMEOUT_MS,
      );
      it(
        'the copy: no connection',
        () => {
          const v = visitOf(visits, slot('copy', id));
          expect.soft(v.frame, "the guarded page ran in the copy's frame").toEqual(GUARDED_FRAME);
          expect.soft(v.hits, 'HTTP canary hits').toEqual([]);
        },
        TEST_TIMEOUT_MS,
      );
    });

    describe('<link rel=prerender> in the markup (the headless shell sends none, so it is measured here)', () => {
      const { id } = HINTS.prerender;
      it(
        'control: the page as stored has the canary prerendered (a whole GET)',
        () => {
          expect(visitOf(visits, slot('control', id)).hits).toContain(`GET ${PRERENDER_PATH}`);
        },
        TEST_TIMEOUT_MS,
      );
      it(
        'the copy: no connection, no request',
        () => {
          const v = visitOf(visits, slot('copy', id));
          expect.soft(v.frame, "the guarded page ran in the copy's frame").toEqual(GUARDED_FRAME);
          expect.soft(v.hits, 'HTTP canary hits').toEqual([]);
        },
        TEST_TIMEOUT_MS,
      );
    });

    describe('a meta refresh to a named host (R1)', () => {
      const { id, host } = HINTS.refusedNavigation;
      it(
        'control: the page as stored goes there, so the name reaches the canary',
        () => {
          const v = visitOf(visits, slot('control', id));
          expect.soft(v.hits, 'HTTP canary hits').toContain(`GET ${R1_PATH}`);
          expect.soft(v.resolved.has(host), `${host} looked up`).toBe(true);
        },
        TEST_TIMEOUT_MS,
      );
      it(
        "the copy: the outer policy refuses the frame's navigation, and no HTTP request reaches the canary",
        () => {
          const v = visitOf(visits, slot('copy', id));
          // Chromium commits its own error page in a frame whose navigation the parent's CSP refused.
          expect.soft(v.frame?.href, 'what the frame ended on').toBe('chrome-error://chromewebdata/');
          expect.soft(requestsIn(v.hits), 'HTTP requests, upgrades or CONNECTs at the canary').toEqual([]);
        },
        TEST_TIMEOUT_MS,
      );
      // The known gap. In full Chromium with a regular profile, a navigation the outer policy's frame-src refuses
      // still has its host looked up and a TCP connection opened to it (INFERRED: the loading predictor preconnects
      // as the navigation starts, before the policy check). No HTTP request is sent, but a hostname can carry data.
      // The hosted viewer has the same gap, and the headless shell doesn't do it, which is why the navigation suites
      // never saw it. If this stops resolving or connecting, it fails on purpose: update it and follow-up F1.
      it(
        'known gap (TASK-1287 R1): a refused navigation still resolves and connects in full Chromium',
        () => {
          const v = visitOf(visits, slot('copy', id));
          expect.soft(v.resolved.has(host), `${host} looked up`).toBe(true);
          expect.soft(v.hits, 'a bare TCP connection to the canary').toContain('tcp connection');
        },
        TEST_TIMEOUT_MS,
      );
    });

    // The TASK-1085 known gap, in the copy as on the hosted page: the cut reads only the markup, and no header (here,
    // no meta) stops a hint a script makes. Pinned so its follow-up card flips it.
    describe('a <link rel=dns-prefetch> made by a script (R2)', () => {
      const { id, host } = HINTS.scriptDnsPrefetch;
      it(
        'known gap (TASK-1085, R2): a script-made <link rel=dns-prefetch> is still looked up from the copy',
        () => {
          const v = visitOf(visits, slot('copy', id));
          expect.soft(v.frame, "the guarded page ran in the copy's frame").toEqual(GUARDED_FRAME);
          expect.soft(v.resolved.has(host), `${host} looked up`).toBe(true);
        },
        TEST_TIMEOUT_MS,
      );
    });
  });

  // TASK-1300: the Files tab, chat file chips and `GET /api/files` hand a web page out as this same copy, through
  // `attachments:download-copy`, which runs the same `downloadCopy` on the plugin's page memory. The hook is registered
  // here as the plugin registers it, over a page memory of its own, so its copies are made afresh and not read back from
  // `/d/`'s cache. Two links carry everything above over to those surfaces: the hook's copy of every page above is byte
  // for byte what `/d/` sent, and the copy holds under every name Chromium opens as a page. channel-web picks the pages
  // by the name they are saved under (`PAGE_EXTENSIONS` in page-download-copy.ts: html, htm, shtml, shtm, ehtml); `.html`
  // is the families above, and `.ehtml` is Firefox's alone (INFERRED), with no row here: CI runs Chromium only.
  describe('the same copy through attachments:download-copy (TASK-1300)', () => {
    /** The other names Chromium opens as a web page (INFERRED from its net/base/mime_util.cc; the controls measure it). */
    const EXTS = ['htm', 'shtml', 'shtm'] as const;
    /** A script's request, and a child frame's (in the markup, with a script and an image of its own). Never none: the rows would pass empty. */
    const EXT_PROBES = ['fetch', 'nested-iframe'].map((name) => {
      const probe = PROBES.find((p) => p.name === name);
      if (probe === undefined) throw new Error(`no probe named ${name}`);
      return probe;
    });
    let bus: HookBus;
    let ctx: AgentContext;
    let pages: HtmlPages | undefined;
    let browser: Browser | undefined;
    let extDir = '';
    /** artifact id -> the hook's copy of the page as stored, asked for under the name `/d/` saves it as. */
    const hookCopies = new Map<string, Buffer>();
    /** `<probe>.<ext>` -> its canary: fresh ones, one per extension and probe, that nothing above has touched. */
    const extCanaries = new Map<string, Canary>();
    const extVisits = new Map<string, Visit>();

    /** A probe's page under one extension: the name in its page (`ax-probe:<name>`), and the copy's file name. */
    const extName = (p: Probe, ext: string) => `${p.name}.${ext}`;
    const extFile = (p: Probe, ext: string, target: Target) =>
      join(extDir, target === 'copy' ? extName(p, ext) : `${p.name}-control.${ext}`);

    /** The hook's copy of a page, asked for as channel-web asks: the bytes in hand, and the name it is saved under. */
    async function copyThroughHook(html: string, filename: string): Promise<Buffer> {
      const out = await bus.call<DownloadCopyInput, DownloadCopyOutput>(DOWNLOAD_COPY_HOOK, ctx, {
        bytes: new TextEncoder().encode(html),
        filename,
      });
      return Buffer.from(out.bytes);
    }

    /** Every extension's probes from one target, side by side, each against its own canary. */
    async function runExts(target: Target): Promise<void> {
      const runs = EXTS.flatMap((ext) => EXT_PROBES.map((p) => ({ ext, p, canary: extCanaries.get(extName(p, ext))! })));
      for (const { canary } of runs) canary.reset();
      const found = await runPooled(
        PAGE_CONCURRENCY,
        runs.map(({ ext, p, canary }) => async () => {
          const page = await browser!.newPage();
          try {
            // The control must reach its canary: let a slow runner arrive before calling it silent.
            const reached = () => (p.heard === 'datagram' ? canary.datagrams > 0 : p.heard.every((h) => canary.hits.includes(h)));
            const settle = target === 'control' ? () => until(reached, LIVE_MS) : undefined;
            return await examine(page, extName(p, ext), target, extFile(p, ext, target), SETTLE_MS, settle);
          } finally {
            await page.close();
          }
        }),
      );
      runs.forEach(({ ext, p, canary }, i) => {
        extVisits.set(slot(target, extName(p, ext)), { ...found[i]!, datagrams: canary.datagrams, hits: [...canary.hits] });
      });
      console.info(
        `[artifacts-download-hostile] attachments:download-copy, headless shell, ${target}: ` +
          runs
            .map(({ ext, p }) => {
              const v = visitOf(extVisits, slot(target, extName(p, ext)));
              const frame = target === 'copy' ? ` (frame ${v.frame?.href ?? 'none'})` : '';
              return `${extName(p, ext)} ran ${v.ran}, ${v.datagrams} UDP + ${JSON.stringify(v.hits)}${frame}`;
            })
            .join(', '),
      );
    }

    beforeAll(async () => {
      bus = new HookBus();
      ctx = makeAgentContext({ sessionId: 'download-copy', agentId: 'download-copy', userId: 'download-copy' });
      const memory = createHtmlPages();
      pages = memory;
      registerDownloadCopyHook(bus, '@ax/attachments', { downloadCopy: (p) => downloadCopy(memory, p) });
      // One at a time, as `/d/` was asked: the worker's busy limit is shared, and a page turned away as busy is no copy.
      for (const [id, html] of artifacts) hookCopies.set(id, await copyThroughHook(html, `${id}.html`));
    }, HOOK_TIMEOUT_MS);

    beforeAll(async () => {
      extDir = join(workDir, 'download-copy-exts');
      await mkdir(extDir);
      for (const ext of EXTS) {
        for (const p of EXT_PROBES) {
          const canary = await startCanary();
          extCanaries.set(extName(p, ext), canary);
          const html = artifactDoc(extName(p, ext), p.body(canary));
          await writeFile(extFile(p, ext, 'copy'), await copyThroughHook(html, extName(p, ext)));
          await writeFile(extFile(p, ext, 'control'), html);
        }
      }
      browser = await chromium.launch();
      await runExts('copy');
      await runExts('control');
    }, HOOK_TIMEOUT_MS);

    afterAll(async () => {
      await browser?.close();
      await pages?.close();
      await Promise.all([...extCanaries.values()].map((c) => c.close()));
    }, HOOK_TIMEOUT_MS);

    it(
      "every probe page's copy through the hook is byte-identical to /d/'s, so every family above covers the Files tab, the chips and /api/files",
      () => {
        expect([...hookCopies.keys()], 'the pages the hook copied: every page above').toEqual([...artifacts.keys()]);
        for (const [id] of artifacts) expect.soft(hookCopies.get(id)?.equals(visitOf(downloads, id).bytes), id).toBe(true);
      },
      TEST_TIMEOUT_MS,
    );

    it.each(EXTS)(
      'control: a raw page saved as .%s runs and reaches its canary from disk',
      (ext) => {
        for (const p of EXT_PROBES) {
          const v = visitOf(extVisits, slot('control', extName(p, ext)));
          expect.soft(v.error, `${p.name}: the page was examined`).toBeNull();
          expect.soft(v.ran, `${p.name}: its first script ran, so Chromium opened .${ext} as a page`).toBe(true);
          if (p.heard === 'datagram') expect.soft(v.datagrams, `${p.name}: UDP packets that reached the canary`).toBeGreaterThan(0);
          else expect.soft(v.hits, `${p.name}: what the HTTP canary heard`).toEqual(expect.arrayContaining([...p.heard]));
        }
      },
      TEST_TIMEOUT_MS,
    );

    it.each(EXTS)(
      'the copy saved as .%s reaches nothing from disk, and its first script ran in the frame',
      (ext) => {
        for (const p of EXT_PROBES) {
          const v = visitOf(extVisits, slot('copy', extName(p, ext)));
          expect.soft(v.error, `${p.name}: the page was examined`).toBeNull();
          expect.soft(v.ran, `${p.name}: its first script ran (or "nothing" would be vacuous)`).toBe(true);
          // The top document holds no script, so that line came from the frame, which holds the page under its guard.
          expectCopyTop(v, extName(p, ext), extFile(p, ext, 'copy'));
          expect.soft(v.frame, `${p.name}: page.frames()[1], read inside it`).toEqual(GUARDED_FRAME);
          expect.soft(v.datagrams, `${p.name}: UDP packets that reached the canary`).toBe(0);
          expect.soft(v.hits, `${p.name}: HTTP canary hits: requests, upgrades or bare connections`).toEqual([]);
        }
      },
      TEST_TIMEOUT_MS,
    );
  });
});
