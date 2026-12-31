// ax-next serve
//
// Boots the facts-memory preset (@ax/preset-memory, which composes the k8s
// base assembly: postgres trio + workspace + sandbox-k8s + chat
// orchestrator + ipc-http + http-server + auth + agents + channel-web +
// tools) and adds the serve-routes plugin, which registers `POST /chat` +
// `GET /health` against @ax/http-server.
//
// Listener layout (closed in issue #39):
//   - @ax/ipc-http      → BIND_HOST:PORT (default 0.0.0.0:8080)
//                         runner-pod ↔ host back-channel.
//   - @ax/http-server   → AX_HTTP_HOST:AX_HTTP_PORT (chart sets 0.0.0.0:9090)
//                         public surface — /chat, /health, /admin/*, /auth/*,
//                         /api/chat/* (channel-web).
//
// Auth: optional bearer token via AX_SERVE_TOKEN. If unset, /chat is open
// to anything that can route to the public listener. We log a loud warning
// at boot so an operator can't accidentally ship that posture to production
// thinking it was protected. The bearer check lives inside the route
// handler (see serve-routes-plugin.ts).

import {
  HookBus,
  type KernelHandle,
  bootstrap,
  type Plugin,
} from '@ax/core';
import {
  createMemoryPlugins,
  loadMemoryConfigFromEnv,
} from '@ax/preset-memory';
import { createServeRoutesPlugin } from './serve-routes-plugin.js';

const USAGE = `usage: ax-next serve

env (required):
  DATABASE_URL                postgres DSN
  AX_K8S_HOST_IPC_URL         cluster URL runners use to reach this pod
  AX_HTTP_HOST                public http listener bind host
  AX_HTTP_PORT                public http listener bind port
  AX_HTTP_COOKIE_KEY          32-byte signing key (64 hex / 44 base64 chars)
  AX_CREDENTIALS_KEY          used by @ax/credentials at init
  AX_BLOB_FS_ROOT             blob directory (when AX_BLOB_BACKEND is fs, the default)
  AX_FILESTORE_SERVER         NFS server for every agent's durable /files home
  AX_FILESTORE_EXPORT_PATH    the NFS export path on that server, e.g. /vol1
  AX_CONTENT_ORIGIN           artifact content site URL (a different domain from the app)
  AX_CONTENT_FRAME_ANCESTORS  comma-separated app origins that may show artifact pages

env (optional):
  AX_CONTENT_PORT             artifact content listener port (default 9091)
  AX_PRESET                   'memory' (the default and only value — facts memory).
                              'k8s' (the legacy Strata memory) was removed and
                              now refuses to boot.
  AX_SERVE_TOKEN              if set, /chat requires Bearer <token>
                              if unset, /chat is unauthenticated (loud warn)
  AX_HTTP_ALLOWED_ORIGINS     comma-separated CSRF allow-list
  K8S_NAMESPACE / K8S_POD_IMAGE / K8S_RUNTIME_CLASS / K8S_IMAGE_PULL_SECRETS
  BIND_HOST / PORT            @ax/ipc-http listener (default 0.0.0.0:8080)
  AX_RUNNER_BINARY / AX_CHAT_TIMEOUT_MS

  Embeddings and reranking use the stored provider:openrouter key (admin
  Provider keys screen) — no env var.

env (required, facts memory):
  AX_MEMORY_FACTS_DB_PATH     sqlite facts database path

env (optional, 'memory' preset — set all three or none):
  AX_MEMORY_EXPORT_HOST_ROOT  host dir holding exported memory profiles
  AX_MEMORY_EXPORT_NFS_SERVER export backing NFS server
  AX_MEMORY_EXPORT_NFS_PATH   export backing NFS path

  Without them runners get no read-only /memory mount; recall and the
  Memory page still work. Setting only some of them is a boot error.

  Switching an existing deployment to facts memory: see deploy/README.md
  'Switching an existing deployment to facts memory'.

env (optional, apps connector bridge — off unless AX_APPS_BRIDGE_PLATFORM_ID is set):
  AX_APPS_BRIDGE_PLATFORM_ID            the apps platform's id; turns the bridge on
  AX_APPS_BRIDGE_PORT                   bridge listener port on AX_HTTP_HOST (default 9092)
  AX_APPS_BRIDGE_CALLER_ISSUER          the platform's own token: issuer
  AX_APPS_BRIDGE_CALLER_JWKS_URL        ... its key set (https)
  AX_APPS_BRIDGE_CALLER_AUDIENCE        ... audience
  AX_APPS_BRIDGE_CALLER_SUBJECT         ... exact subject (the platform's identity)
  AX_APPS_BRIDGE_VIEWER_ISSUER          the viewer assertion: issuer
  AX_APPS_BRIDGE_VIEWER_JWKS_URL        ... its key set (https)
  AX_APPS_BRIDGE_VIEWER_AUDIENCE        ... audience
  AX_APPS_BRIDGE_VIEWER_MAX_AGE_SECONDS ... max age, 30-3600 (default 600)

  With the platform id set, every value above except the port and the max
  age is required; a partial set is a boot error. Never put the bridge port
  on the public ingress. See packages/apps-bridge/SECURITY.md.`;

/**
 * Env names that used to switch the agent workspace (the web interface) on and
 * off. TASK-360 made the workspace always on, so both are retired: nothing
 * reads their values any more, anywhere.
 *
 * Existing deployments may still set them — a hand-written `host.env` entry,
 * an old values file — and that must never be a boot error. Instead we say so,
 * once per name, at startup. `AX_AGENT_WORKSPACE_PREVIEW` is the even older
 * spelling (retired by TASK-359).
 */
export const RETIRED_AGENT_WORKSPACE_ENV_NAMES = [
  'AX_AGENT_WORKSPACE',
  'AX_AGENT_WORKSPACE_PREVIEW',
] as const;

/** Values somebody would have set to turn the web interface OFF. */
const OFF_VALUE = /^(0|false|off|no)$/i;

/**
 * Warn once for each retired workspace env name that is present. Warn-only:
 * it never throws, never mutates `env`, and never changes what boots — the
 * workspace is on either way. An "off" value gets its own wording, because
 * that operator is the one who would otherwise be surprised to find the web
 * interface still there.
 */
export function warnRetiredEnvNames(
  env: NodeJS.ProcessEnv,
  warn: (line: string) => void,
): void {
  for (const name of RETIRED_AGENT_WORKSPACE_ENV_NAMES) {
    try {
      const raw = env[name];
      if (raw === undefined) continue;
      // Only echo the value when it is one of the known "off" spellings, so an
      // arbitrary env value never ends up copied into the log.
      const off = OFF_VALUE.test(raw.trim());
      warn(
        off
          ? `serve: ${name}=${raw.trim()} is set, but that switch is retired. The web interface ` +
              'is still ON: the agent workspace is always on now, and this variable is ignored. ' +
              'You can delete it.'
          : `serve: ${name} is retired. The agent workspace is always on now, so this variable ` +
              'is ignored. You can delete it.',
      );
    } catch {
      // A warning must never be the thing that stops a boot.
    }
  }
}

/**
 * What `serve` says, and exits 2 on, when AX_PRESET=k8s (TASK-608). Exported
 * so the test asserts the same sentence the operator reads.
 */
export const RETIRED_K8S_PRESET_MESSAGE =
  "serve: AX_PRESET=k8s (the legacy Strata memory) was removed. Set AX_PRESET=memory " +
  "(or leave it unset; memory is the default). If this deployment ran Strata, follow " +
  "deploy/README.md 'Switching an existing deployment to facts memory' to reset the old memory first.";

export interface RunServeOptions {
  argv: string[];
  /** Defaults to `process.env`. Tests pass an explicit map. */
  env?: NodeJS.ProcessEnv;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  /**
   * Test-only seam. When set, skips `loadMemoryConfigFromEnv` + `createMemoryPlugins`
   * and uses the returned plugins instead — typically a stub @ax/http-server
   * + stubs registering `session:create` / `agent:invoke`. Production callers
   * don't pass this.
   */
  pluginsFactory?: (env: NodeJS.ProcessEnv) => Plugin[] | Promise<Plugin[]>;
  /**
   * Test-only seam. Fires after bootstrap completes, with a kernel handle
   * tests can use to introspect plugins (e.g. read the http-server's
   * `boundPort()`) and shut down. Production lifecycle is SIGTERM-driven;
   * this hook is never invoked there.
   */
  onReady?: (handle: { kernel: KernelHandle; close: () => Promise<void> }) => void;
}

export async function runServeCommand(opts: RunServeOptions): Promise<number> {
  const out = opts.stdout ?? ((line: string) => process.stdout.write(line + '\n'));
  const err = opts.stderr ?? ((line: string) => process.stderr.write(line + '\n'));
  const env = opts.env ?? process.env;
  warnRetiredEnvNames(env, err);

  // Argument parsing. The standalone HTTP listener is gone (issue #39); the
  // public listener's host/port now come from AX_HTTP_HOST / AX_HTTP_PORT
  // (read by the k8s base's loadK8sConfigFromEnv, via the memory preset's
  // loader). Only --help remains.
  for (const a of opts.argv) {
    if (a === '--help' || a === '-h') {
      out(USAGE);
      return 0;
    }
    err(`serve: unknown argument: ${a}`);
    err(USAGE);
    return 2;
  }

  // Loud warning when running unauthenticated. We boot anyway because the
  // local-dev / kind canary path legitimately runs without a token; an
  // operator targeting prod still has the chart's NetworkPolicy + ingress-
  // off posture as defense in depth.
  const serveToken = env.AX_SERVE_TOKEN;
  if (serveToken === undefined || serveToken === '') {
    err('serve: AX_SERVE_TOKEN is unset — /chat is open to anything that can reach this port');
  }

  // Production-only: register signal handlers BEFORE the heavy boot work
  // (preset bootstrap + http listeners). If kubelet sends SIGTERM during a
  // slow boot (postgres pool warm-up, k8s API client init, image-pull
  // races), Node's default SIGTERM handler terminates immediately and skips
  // any partial cleanup. Tests pass `onReady`, which we treat as a signal
  // that the test owns teardown.
  let kernelHandle: KernelHandle | null = null;
  const isTest = opts.onReady !== undefined;
  if (!isTest) {
    let shuttingDown = false;
    const shutdown = async (sig: NodeJS.Signals): Promise<void> => {
      if (shuttingDown) {
        // Second signal mid-shutdown: force-exit with the conventional
        // SIGINT=130 / SIGTERM=143 codes. A misbehaving plugin shouldn't
        // hold the process hostage past the operator's second Ctrl-C.
        process.exit(sig === 'SIGINT' ? 130 : 143);
      }
      shuttingDown = true;
      err(`[ax/serve] ${sig} — shutting down`);
      try {
        if (kernelHandle !== null) await kernelHandle.shutdown();
        process.exit(0);
      } catch (e) {
        err(`[ax/serve] shutdown error: ${e instanceof Error ? e.message : String(e)}`);
        process.exit(1);
      }
    };
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
    process.on('SIGINT', () => void shutdown('SIGINT'));
  }

  // Build the plugin list. Production: env → MemoryPresetConfig → createMemoryPlugins.
  // Tests: caller-provided base plugins (typically a stub @ax/http-server +
  // session/agent stubs). The serve-routes plugin is appended in BOTH
  // branches — it's the whole point of the `serve` subcommand.
  let basePlugins: Plugin[];
  if (opts.pluginsFactory !== undefined) {
    basePlugins = await opts.pluginsFactory(env);
  } else {
    const preset = env.AX_PRESET ?? 'memory';
    try {
      if (preset === 'memory') {
        basePlugins = createMemoryPlugins(loadMemoryConfigFromEnv(env));
      } else if (preset === 'k8s') {
        // TASK-608. 'k8s' selected the legacy Strata memory, which is gone.
        // Booting it anyway would quietly run a host with no memory at all,
        // so we stop here and say where to go instead.
        err(RETIRED_K8S_PRESET_MESSAGE);
        return 2;
      } else {
        err(`serve: unknown AX_PRESET value; expected 'memory'`);
        return 2;
      }
    } catch (e) {
      err(`serve: ${e instanceof Error ? e.message : String(e)}`);
      return 2;
    }
  }
  const plugins: Plugin[] = [
    ...basePlugins,
    createServeRoutesPlugin({ serveToken }),
  ];

  const bus = new HookBus();
  kernelHandle = await bootstrap({ bus, plugins, config: {} });

  out('[ax/serve] bootstrap complete — http-server is serving /chat + /health');

  if (opts.onReady !== undefined) {
    const close = async (): Promise<void> => {
      if (kernelHandle !== null) await kernelHandle.shutdown();
    };
    opts.onReady({ kernel: kernelHandle, close });
    // Tests own teardown; signal handlers were not installed.
    return 0;
  }

  // Production: signal handlers above own exit. Block forever.
  return new Promise<number>(() => {
    // never resolves
  });
}
