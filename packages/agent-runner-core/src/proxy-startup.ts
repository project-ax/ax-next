// ---------------------------------------------------------------------------
// Runner-side proxy startup.
//
// Reads the per-session proxy env the host injected (sandbox-subprocess
// for subprocess sandbox; sandbox-k8s for the k8s pod). Two modes:
//
//   1. Bridge mode (AX_PROXY_UNIX_SOCKET set, k8s):
//        - Start a TCP-to-unix bridge via @ax/credential-proxy-bridge.
//          Off-the-shelf libraries inside the sandbox cannot dial a
//          Unix socket directly; the bridge gives them a loopback TCP
//          target.
//        - Rewrite process.env.HTTP_PROXY / HTTPS_PROXY to point at the
//          bridge's local port. The SDK's outbound fetch reads
//          process.env directly (not options.env), so this MUST be a
//          process-level mutation.
//
//   2. Direct mode (AX_PROXY_ENDPOINT set, subprocess):
//        - sandbox-subprocess already set HTTPS_PROXY in the child env
//          before spawn; we don't need to do anything else here. The
//          SDK's calls flow through that proxy directly.
//
// In both modes the runner dials its provider's API host directly (for the
// Claude Agent SDK that is api.anthropic.com, with no ANTHROPIC_BASE_URL).
// The credential-proxy intercepts the request, substitutes the
// `ax-cred:<hex>` placeholder for the real provider key (held only on the
// host), and forwards. The runner never sees the real key — that's I1.
// ---------------------------------------------------------------------------

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isReservedCredentialEnvName } from './credential-env-names.js';
import type { RunnerEnv } from './env.js';

// Path to the CJS bootstrap that the SDK subprocess loads via
// NODE_OPTIONS=--require. Resolved relative to THIS file (proxy-startup.js
// in this package's own dist/), NOT to whichever runner package re-exports
// setupProxy — the bootstrap's source lives at
// packages/agent-runner-core/src/proxy-bootstrap.cts and tsc (module:
// NodeNext, so a .cts source emits a plain .cjs output) compiles it to
// dist/proxy-bootstrap.cjs next to the compiled proxy-startup.js as a
// normal build product. Any runner built on @ax/agent-runner-core gets the
// bootstrap for free — it does NOT need its own copy step. (This used to be
// resolved relative to the runner package instead; that broke when
// proxy-startup.ts moved into core without a matching postbuild here. It
// broke AGAIN later when the postbuild hook that replaced that fix turned
// out to never run on the paths that matter — root `tsc --build` and the
// container's `pnpm --filter @ax/cli build` don't invoke a dependency's
// postbuild. Making the file a first-class tsc build product removes the
// lifecycle-hook dependency entirely instead of re-fixing the copy step a
// third time. See the real existsSync check in proxy-startup.test.ts.)
export function proxyBootstrapPath(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'proxy-bootstrap.cjs');
}

// TASK-52: validated at this trust boundary (defense in depth — the listener
// re-parses independently; no shared helper crosses the plugin boundary, per I2).
const PROXY_TOKEN_RE = /^[0-9a-f]{32}$/;

/**
 * Embed the per-session proxy token into an http(s) proxy URL as HTTP Basic
 * userinfo (`http://ax:<token>@host:port`), so every client that reads
 * HTTP(S)_PROXY — curl, undici, python — automatically sends
 * `Proxy-Authorization: Basic ax:<token>`. The host listener resolves that
 * token → session and AUTHENTICATES the caller with it (TASK-158): the request
 * is gated on that session's own allowlist, and attributed to it.
 *
 * With no token (or a malformed one) the URL is returned unchanged — and the
 * proxy then refuses every request from this runner (407). That is the
 * fail-closed direction: a missing token can never widen egress, it can only
 * cost the runner its egress. A runner booted through `readRunnerEnv` never
 * gets here without a valid token — it refuses to boot instead (TASK-704) —
 * so this branch only serves callers that build a `RunnerEnv` by hand.
 */
export function withProxyToken(proxyUrl: string, token: string | undefined): string {
  if (token === undefined || !PROXY_TOKEN_RE.test(token)) return proxyUrl;
  try {
    const u = new URL(proxyUrl);
    u.username = 'ax';
    u.password = token;
    // new URL() canonicalizes a bare authority by appending '/'; strip it so
    // the proxy URL stays byte-identical to the no-token form (some proxy
    // clients are picky about a trailing slash on the authority).
    return u.toString().replace(/\/$/, '');
  } catch {
    return proxyUrl;
  }
}

// Explicit allowlist of process.env keys to forward into the SDK
// subprocess. Anything not here (and not matching ENV_ALLOWLIST_PREFIXES
// below) is dropped, unless its value is a credential placeholder under a
// name that isn't reserved (see setupProxy). Notably excludes AX_* — the
// runner's IPC bearer (`AX_AUTH_TOKEN`) and other control-plane env vars
// must never be reachable from a Bash tool the SDK spawns: `echo
// $AX_AUTH_TOKEN` in a tool call would land in the model's context and could
// be exfiltrated via the next assistant message.
//
// Exported for credential-env-name-drift.test.ts (TASK-894): every name here
// and every prefix below must be reserved, so a placeholder can never ride
// in under one.
export const ENV_ALLOWLIST: ReadonlySet<string> = new Set<string>([
  // Filesystem / process basics
  'PATH',
  'HOME',
  'TMPDIR',
  'TMP',
  'TEMP',
  'USER',
  'USERNAME',
  'LOGNAME',
  // Locale / terminal
  'LANG',
  'LANGUAGE',
  'TZ',
  'TERM',
  'COLUMNS',
  'LINES',
  // Network
  'NO_PROXY',
  'no_proxy',
  'http_proxy',
  'https_proxy',
  // Skill discovery (I-P0-1 / I-P0-3): the sandbox plugin (subprocess or
  // k8s) injects CLAUDE_CONFIG_DIR (k8s `/home/runner/.ax/session`, outside
  // the agent's home) into the runner's own env so the SDK's `'user'` setting
  // source resolves to a host-owned root. Without forwarding it here the SDK
  // falls back to `<HOME>/.claude` — and because the runner sets the SDK's
  // HOME to the agent's home, the `'user'` root would collapse onto
  // `<home>/.claude/`, a directory the agent writes, turning its files into
  // trusted settings and hiding the host-installed skills.
  //
  // The SDK ALSO keeps its `.claude.json`, backups, session state and
  // per-session transcript jsonl
  // (`$CLAUDE_CONFIG_DIR/projects/<encoded-cwd>/<sid>.jsonl`) under this var,
  // so forwarding it is what keeps them out of the agent's home. runRunner
  // refuses to start without it (`assertConfigDirOutsideAgentHome`), and the
  // claude-sdk runner's `prepareTranscriptDir` points the projects dir at the
  // sandbox's transcripts root from the `prepareSession` seam, before the loop
  // starts.
  'CLAUDE_CONFIG_DIR',
]);

// Prefix allowlist:
//   - GIT_* — git ops invoked by the Bash tool (agents clone and commit
//             their own repositories). sandbox-k8s/pod-spec stamps
//             GIT_CONFIG_COUNT / GIT_CONFIG_KEY_<n> / GIT_CONFIG_VALUE_<n>
//             with safe.directory=* so git in a repository on the NFS-backed
//             `/files` home, whose owner may not match the runner's uid,
//             doesn't hit "dubious ownership."
//   - LC_*  — locale categories (LC_CTYPE, LC_COLLATE, etc.).
export const ENV_ALLOWLIST_PREFIXES: readonly string[] = ['GIT_', 'LC_'];

// `ax-cred:<32-hex>` is the credential-proxy registry's placeholder shape.
// The value-forwarding loop in setupProxy() matches on it so a credential
// placeholder — the provider key or a connector slot — rides through into the
// provider-facing env (under a name that isn't reserved, TASK-894) while real
// secrets (which never legitimately hold that pattern) do not. Each runner
// re-asserts the same shape on the specific var its provider needs; keeping
// the regex in one place per side means a future format change surfaces as a
// loud failure rather than a silent leak.
const PLACEHOLDER_RE = /^ax-cred:[0-9a-f]{32}$/;

function isEnvAllowed(key: string): boolean {
  if (ENV_ALLOWLIST.has(key)) return true;
  for (const prefix of ENV_ALLOWLIST_PREFIXES) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * The runner's own value for `name`, or `undefined` when it is unset or a
 * credential placeholder (TASK-894). For the values setupProxy copies by NAME,
 * outside the forwarding loop (the CA paths, the NODE_OPTIONS prefix): a
 * placeholder there is a connector slot that took a reserved name, never a
 * real setting.
 */
function inheritedNonPlaceholder(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || PLACEHOLDER_RE.test(value) ? undefined : value;
}

export interface ProxyStartup {
  /**
   * The runner's provider-facing env — what a runner passes into the model
   * SDK it drives (e.g. the Claude Agent SDK's
   * `query({ options: { env } })`).
   *
   * Provider-agnostic by construction: it carries whichever credential env
   * vars arrived from `proxy:open-session` holding an `ax-cred:<32-hex>`
   * placeholder (the credential-proxy substitutes the real value
   * mid-flight). For an Anthropic agent that is `ANTHROPIC_API_KEY`; for an
   * OpenRouter agent it is `OPENROUTER_API_KEY` and there is no Anthropic
   * key at all. `setupProxy()` runs before the runner has read
   * `session.get-config`, so it cannot — and must not — assume which one is
   * present; the runner that owns the requirement asserts it.
   */
  providerEnv: Record<string, string>;
  /**
   * Bridge stop. Set only in bridge mode. The runner's exit path MUST
   * call this so the bridge releases its TCP port + active sockets.
   */
  stop?: () => void;
}

export async function setupProxy(env: RunnerEnv): Promise<ProxyStartup> {
  // Belt-and-suspenders: readRunnerEnv() already rejects when both are set,
  // but setupProxy() is exported and may be called by future tests / callers
  // that bypass readRunnerEnv. Fail fast rather than silently picking the
  // bridge path.
  if (env.proxyEndpoint !== undefined && env.proxyUnixSocket !== undefined) {
    throw new Error(
      'AX_PROXY_ENDPOINT and AX_PROXY_UNIX_SOCKET are mutually exclusive',
    );
  }

  let stop: (() => void) | undefined;
  // Bridge mode mutates process.env.HTTP_PROXY/HTTPS_PROXY (line below) so
  // the runner's own undici dispatcher routes through the bridge. If a
  // later step (e.g. the ANTHROPIC_API_KEY placeholder check) throws, we
  // restore these before re-raising — otherwise the runner exits with
  // its env still pointing at a (now-stopped) loopback proxy and any
  // best-effort retry / teardown that re-reads them dials a dead port.
  // Capture the prior values BEFORE the mutation so undefined-vs-empty
  // is preserved (NODE_OPTIONS callers care about the distinction).
  let priorHttpProxy: string | undefined;
  let priorHttpsProxy: string | undefined;
  let envMutated = false;

  if (env.proxyUnixSocket !== undefined) {
    // Dynamic import keeps the bridge unloaded when not needed (subprocess
    // sandbox path). The package is a workspace dep so the import is in-tree.
    const { startWebProxyBridge } = await import('@ax/credential-proxy-bridge');
    const bridge = await startWebProxyBridge(env.proxyUnixSocket);
    const bare = `http://127.0.0.1:${bridge.port}`;
    // TASK-52: embed the per-session token as Basic userinfo so the SDK
    // subprocess + any Bash-tool client reading HTTP(S)_PROXY auto-sends
    // Proxy-Authorization; the bridge forwards that header over CONNECT and
    // the HTTP path, and the host listener attributes the egress.
    const local = withProxyToken(bare, env.proxyToken);
    priorHttpProxy = process.env.HTTP_PROXY;
    priorHttpsProxy = process.env.HTTPS_PROXY;
    envMutated = true;
    process.env.HTTP_PROXY = local;
    process.env.HTTPS_PROXY = local;

    // Critical: Node's built-in fetch (undici) does NOT auto-honor
    // HTTP_PROXY / HTTPS_PROXY env vars. Without setGlobalDispatcher
    // pointing at a ProxyAgent, the Claude SDK's outbound fetch
    // bypasses the bridge entirely — the SDK calls api.anthropic.com
    // directly with the `ax-cred:<hex>` placeholder, the proxy never
    // substitutes, and the upstream rejects with "Invalid API key".
    // Library users that explicitly set their own dispatcher win;
    // we only override the global, which the bare fetch() reads.
    //
    // The runner's OWN dispatcher dials the bare loopback URL but must
    // still carry the Proxy-Authorization header — ProxyAgent's userinfo
    // parsing isn't relied upon; pass it explicitly via the `token`
    // option (the same option main.ts uses for the IPC bearer) when a
    // token is present, else the plain agent as before.
    const { ProxyAgent, setGlobalDispatcher } = await import('undici');
    const dispatcher =
      env.proxyToken !== undefined && PROXY_TOKEN_RE.test(env.proxyToken)
        ? new ProxyAgent({
            uri: bare,
            token: `Basic ${Buffer.from(`ax:${env.proxyToken}`).toString('base64')}`,
          })
        : new ProxyAgent(bare);
    setGlobalDispatcher(dispatcher);

    stop = bridge.stop;
  }

  // The bridge is now live (in bridge mode). If anything below throws, we
  // MUST stop it — otherwise the local TCP listener stays bound on a
  // failed boot and the runner exits with the port held until process
  // teardown (which can race the host's next session-spawn). The
  // try/catch here keeps that cleanup tight to the bridge's lifetime.
  try {
    // Build the SDK subprocess env from an explicit allowlist of the
    // runner's own env (see ENV_ALLOWLIST + ENV_ALLOWLIST_PREFIXES). The
    // SDK builds the subprocess env from `query({ options: { env } })`
    // exactly — keys not present here are NOT inherited from
    // process.env. Without forwarding PATH, the SDK's Bash tool executes
    // `ls` and gets exit code 127 (command not found); without the GIT_*
    // family, git ops in a repository on the `/files` home fail "dubious
    // ownership."
    //
    // Capability minimization (I5): control-plane vars that ARE in the
    // runner's process.env (notably AX_AUTH_TOKEN, the IPC bearer) stay
    // out of the SDK subprocess. The Bash tool can spawn arbitrary
    // commands the model requests, and `echo $AX_AUTH_TOKEN` would land
    // the bearer in tool output → model context → assistant reply.
    //
    // Credential placeholders: the provider key and connector credential
    // slots (skills declare none since TASK-100) arrive as `ax-cred:<32-hex>`,
    // the opaque token the credential-proxy registry mints, and are forwarded
    // so the model's Bash tool can use them (`curl -H "Authorization: Bearer
    // $LINEAR_API_KEY"`). Value-shape matching keeps real env contents, which
    // never legitimately hold that pattern, out of the SDK subprocess.
    //
    // TASK-894: a slot's NAME is chosen by whoever wrote the connector, so a
    // placeholder rides only under a name nobody else owns
    // (`isReservedCredentialEnvName`). Under `CLAUDE_CODE_*` or
    // `ANTHROPIC_BASE_URL` it would flip a model-SDK switch; under
    // `LD_LIBRARY_PATH` it becomes colon-split relative loader paths; under
    // `NODE_OPTIONS` it would make Node drop the proxy bootstrap (see the
    // NODE_OPTIONS composition below). The value shape is checked BEFORE the
    // name allowlist, so a placeholder under an allowlisted name (`GIT_*`,
    // `LANGUAGE`, `https_proxy`) is dropped too: every allowlisted name is
    // reserved. A drop never throws — the session still boots, and one stderr
    // line names (never shows the values of) what was dropped.
    const providerEnv: Record<string, string> = {};
    const reservedPlaceholderNames: string[] = [];
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v !== 'string') continue;
      if (PLACEHOLDER_RE.test(v)) {
        if (isReservedCredentialEnvName(k)) reservedPlaceholderNames.push(k);
        else providerEnv[k] = v;
      } else if (isEnvAllowed(k)) {
        providerEnv[k] = v;
      }
    }
    if (reservedPlaceholderNames.length > 0) {
      // JSON-encoded: a name is author-chosen text and must not forge a log line.
      process.stderr.write(
        `runner: credential placeholder under a reserved env name not forwarded to the model SDK: ${JSON.stringify(reservedPlaceholderNames.sort())}\n`,
      );
    }
    // The provider credential rides through on that same value-shape rule.
    // sandbox-subprocess injected the envMap from proxy:open-session into the
    // child env, so the provider's key var — `ANTHROPIC_API_KEY` for an
    // Anthropic agent, `OPENROUTER_API_KEY` for an OpenRouter one — already
    // holds the `ax-cred:<hex>` placeholder, and the loop above copied it
    // verbatim (the provider key names are exempt from the reserved check,
    // even under the reserved `ANTHROPIC_` prefix). The credential-proxy
    // substitutes the real value mid-flight.
    //
    // There is deliberately NO per-vendor assert here. setupProxy() runs from
    // run-runner.ts BEFORE `session.get-config`, so core does not yet know
    // which provider this agent targets and must not guess: requiring
    // ANTHROPIC_API_KEY unconditionally killed an OpenRouter-only session at
    // boot, and guessing a default would be exactly the silent
    // provider-fallback the design forbids. The runner that owns the
    // requirement asserts it once it has the agent config —
    // @ax/agent-claude-sdk-runner (Claude Agent SDK, Anthropic-only) right
    // after its provider guard, @ax/agent-aisdk-runner inside `resolveModel`
    // for whichever provider the model ref names.
    //
    // I1 still holds at this seam: the value-shape filter is what keeps a
    // real `sk-ant-...` key (or any non-placeholder string) out of the
    // provider-facing env entirely, and the IPC bearer (env.authToken) is
    // never forwarded at all.

    // Forward the proxy + NODE_OPTIONS=--require=<bootstrap> into the
    // SDK subprocess so its undici dispatcher routes through the bridge
    // too (see proxy-bootstrap.cjs for the full rationale). Only set
    // when we're in bridge mode (proxyUnixSocket present) — subprocess
    // sandbox already has HTTPS_PROXY in the child env from sandbox-
    // subprocess and uses ProxyAgent on the parent dispatcher only,
    // which the subprocess doesn't inherit either, but THAT path needs
    // the same fix for the same reason. Wiring it for both is harmless.
    if (env.proxyUnixSocket !== undefined || env.proxyEndpoint !== undefined) {
      // TASK-52: in DIRECT mode `env.proxyEndpoint` is the bare proxy URL —
      // embed the per-session token here so the SDK subprocess sends
      // Proxy-Authorization. In BRIDGE mode `process.env.HTTPS_PROXY` was
      // already set to the token-bearing local bridge URL above, so we read
      // it as-is (no double-embed). No token → withProxyToken is a no-op.
      const proxyUrl =
        env.proxyEndpoint !== undefined
          ? withProxyToken(env.proxyEndpoint, env.proxyToken)
          : process.env.HTTPS_PROXY;
      if (proxyUrl !== undefined) {
        providerEnv.HTTPS_PROXY = proxyUrl;
        providerEnv.HTTP_PROXY = proxyUrl;
      }
      // Forward NODE_EXTRA_CA_CERTS / SSL_CERT_FILE so the subprocess
      // trusts the credential-proxy's MITM root CA. Without these the
      // TLS handshake to api.anthropic.com (the proxy presents its own
      // cert during MITM) fails with `SSL certificate verification
      // failed` — sandbox-k8s/pod-spec stamps these on the runner pod
      // env but the SDK builds the subprocess env from `o6` (our
      // providerEnv), NOT from the runner's process.env. Have to
      // copy them explicitly. A placeholder-shaped value is never copied
      // (TASK-894: that is a connector slot under the name, not a CA path).
      const nodeExtraCaCerts = inheritedNonPlaceholder('NODE_EXTRA_CA_CERTS');
      if (nodeExtraCaCerts !== undefined) {
        providerEnv.NODE_EXTRA_CA_CERTS = nodeExtraCaCerts;
      }
      const sslCertFile = inheritedNonPlaceholder('SSL_CERT_FILE');
      if (sslCertFile !== undefined) {
        providerEnv.SSL_CERT_FILE = sslCertFile;
      }
      // TASK-62: forward DENO_CERT so a Deno-compiled CLI the model runs via
      // the Bash tool (e.g. `npx @schpet/linear-cli`) trusts the credential-
      // proxy's MITM root CA. Deno uses rustls with a bundled Mozilla root
      // store and ignores NODE_EXTRA_CA_CERTS / SSL_CERT_FILE; only DENO_CERT
      // adds a PEM to its trust anchors. DENO_CERT is not covered by an
      // ENV_ALLOWLIST prefix (unlike GIT_*), so it needs an explicit forward
      // here — the sandbox stamps it on the runner pod env, but the SDK builds
      // the subprocess env from providerEnv, not process.env. Without it the
      // CLI's HTTPS call dies with `invalid peer certificate: UnknownIssuer`.
      const denoCert = inheritedNonPlaceholder('DENO_CERT');
      if (denoCert !== undefined) {
        providerEnv.DENO_CERT = denoCert;
      }
      // Append our --require to any caller-supplied NODE_OPTIONS so
      // operators can still set their own (e.g. --max-old-space-size).
      // Quote the path with JSON.stringify: Node tokenizes NODE_OPTIONS
      // on whitespace using shell-like quoting rules. Under pnpm hoisting
      // (or any install path containing a space), an unquoted
      // `--require=/Users/foo bar/proxy-bootstrap.cjs` would split mid-path
      // and the SDK subprocess would fail at startup before our hook ran.
      //
      // TASK-894: a placeholder-shaped NODE_OPTIONS (a connector slot that
      // took the name) is never used as the prefix. Node ignores every
      // option after a bare token in NODE_OPTIONS (measured on Node 24):
      // `ax-cred:<hex> --require=<bootstrap>` starts fine and never loads the
      // bootstrap, so a Node process the model's tools spawn from this env
      // would silently skip the proxy. (The Claude Agent SDK itself deletes
      // NODE_OPTIONS before it spawns its CLI, which runs on Bun and ignores
      // it, so this matters for the Node children, e.g. the aisdk runner's
      // Bash tool, rather than for the CLI.)
      const existing = inheritedNonPlaceholder('NODE_OPTIONS') ?? '';
      const requireFlag = `--require=${JSON.stringify(proxyBootstrapPath())}`;
      providerEnv.NODE_OPTIONS = existing.length > 0
        ? `${existing} ${requireFlag}`
        : requireFlag;
    }

    return stop !== undefined ? { providerEnv, stop } : { providerEnv };
  } catch (err) {
    // Stop the bridge before re-raising so a failed boot doesn't leave a
    // stranded TCP listener bound on 127.0.0.1.
    if (stop !== undefined) {
      try {
        stop();
      } catch {
        /* swallow — we're already bailing */
      }
    }
    // Restore the prior HTTP_PROXY / HTTPS_PROXY values we overwrote above
    // so the failed-boot process.env doesn't keep pointing at a stopped
    // loopback proxy. Undefined → delete (not "set to literal 'undefined'").
    if (envMutated) {
      if (priorHttpProxy === undefined) delete process.env.HTTP_PROXY;
      else process.env.HTTP_PROXY = priorHttpProxy;
      if (priorHttpsProxy === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = priorHttpsProxy;
    }
    throw err;
  }
}
