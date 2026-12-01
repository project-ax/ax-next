import { describe, it, expect, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PluginError, type Plugin, type ServiceHandler } from '@ax/core';
import type { ResolveMountsInput } from '@ax/sandbox-mount-protocol';
import { isReservedCredentialEnvName } from '@ax/sandbox-protocol';
import { createTestHarness } from '@ax/test-harness';
import { createSessionInmemoryPlugin } from '@ax/session-inmemory';
import { createIpcServerPlugin } from '@ax/ipc-server';
import { createWorkspaceLocaldirPlugin } from '@ax/workspace-localdir';
import { createSandboxSubprocessPlugin } from '../plugin.js';
import type { OpenSessionResult } from '../open-session.js';
import { TEST_PROXY_CONFIG } from './proxy-config.js';

// ---------------------------------------------------------------------------
// sandbox:open-session tests
//
// These exercise real subprocess spawns (the stub runner under fixtures/).
// The test harness bootstraps session-inmemory + ipc-server + sandbox-subprocess
// together so the dep graph is real. We stub `llm:call` and `tool:list`
// because ipc-server declares them in its `calls` manifest — but we never
// actually drive them through IPC in these tests; the runner stub just sits
// idle until killed.
//
// Env-injection test reads the stub's stdout directly via the (testing-only)
// `handle.child` field on the returned handle. Alternative would be to have
// the stub write an env.json into its cwd; stdout is simpler and keeps the
// workspaceRoot clean for other tests running in parallel.
// ---------------------------------------------------------------------------

// The contract returns `runnerEndpoint` as a URI. For this provider it is
// always `unix://<absolute-path>`. Tests still want the underlying socket
// path to assert on tempdir mode, file existence, etc.
function endpointToSocketPath(uri: string): string {
  if (!uri.startsWith('unix://')) {
    throw new Error(`expected unix:// scheme, got ${uri}`);
  }
  return uri.slice('unix://'.length);
}

const ECHO_STUB = fileURLToPath(new URL('./fixtures/echo-stub.mjs', import.meta.url));
const EXIT_STUB = fileURLToPath(new URL('./fixtures/exit-stub.mjs', import.meta.url));
const BOOT_FAIL_STUB = fileURLToPath(new URL('./fixtures/boot-fail-stub.mjs', import.meta.url));

// Since TASK-838 an input WITHOUT proxyConfig is also `invalid-payload`, so a
// bare `code === 'invalid-payload'` check can no longer tell WHY a rejection
// test was refused. Assert the zod issue path the test targets, and that
// proxyConfig is not among the complaints (every rejection input below carries
// a valid TEST_PROXY_CONFIG, so it must be refused for its own reason).
function expectInvalidPayloadAt(caught: unknown, expectedPath: string): void {
  expect(caught).toBeInstanceOf(PluginError);
  const err = caught as PluginError;
  expect(err.code).toBe('invalid-payload');
  const issues =
    (err.cause as { issues?: Array<{ path: Array<string | number> }> } | undefined)?.issues ?? [];
  const paths = issues.map((i) => i.path.join('.'));
  expect(paths).toContain(expectedPath);
  expect(paths.some((p) => p.startsWith('proxyConfig'))).toBe(false);
}

async function mkWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(process.env.TMPDIR ?? '/tmp', 'ax-ws-'));
  return dir;
}

async function makeHarness(
  extraServices: Record<string, ServiceHandler> = {},
  extraPlugins: Plugin[] = [],
) {
  return createTestHarness({
    services: {
      // Satisfy ipc-server's verifyCalls — these are never driven by these tests.
      'llm:call': async () => ({
        assistantMessage: { role: 'assistant', content: '' },
        toolCalls: [],
      }),
      'tool:list': async () => ({ tools: [] }),
      ...extraServices,
    },
    plugins: [
      createSessionInmemoryPlugin(),
      createIpcServerPlugin(),
      ...extraPlugins,
      createSandboxSubprocessPlugin(),
    ],
  });
}

// TASK-992 — an owned session (one with `owner`) is REFUSED unless a
// `sandbox:resolve-mounts` resolver gives the agent a `/files` directory, so the
// owner tests register this stub. It hands out `<root>/<agentId>`, the way
// @ax/workspace-localdir does.
function userFilesResolver(root: string): Record<string, ServiceHandler> {
  return {
    'sandbox:resolve-mounts': async (_ctx, input) => ({
      mounts: [
        {
          kind: 'localDir',
          role: 'user-files',
          mountPath: '/files',
          hostPath: path.join(root, (input as ResolveMountsInput).owner.agentId),
          readOnly: false,
        },
      ],
    }),
  };
}

// Poll until `target` no longer exists on disk (the async 'close' cleanup
// handler has rmdir'd it). CI machines under load can take >50ms to drain
// the 'close' event, so a fixed sleep here is flaky — wait on the actual
// condition instead. The caller still asserts ENOENT after; this just
// gives that assertion enough headroom to be deterministic.
async function waitForRemoval(target: string, deadlineMs = 5000): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const stillThere = await fs.stat(target).then(
      () => true,
      () => false,
    );
    if (!stillThere) return;
    await new Promise((r) => setTimeout(r, 25));
  }
}

function readFirstStdoutLine(result: OpenSessionResult): Promise<string> {
  const stdout = result.handle.child?.stdout;
  if (stdout === undefined) {
    throw new Error('test harness expected handle.child.stdout');
  }
  return new Promise<string>((resolve, reject) => {
    let buf = '';
    const onData = (chunk: Buffer | string): void => {
      buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        stdout.off('data', onData);
        stdout.off('error', onErr);
        resolve(buf.slice(0, nl));
      }
    };
    const onErr = (err: Error): void => reject(err);
    stdout.on('data', onData);
    stdout.on('error', onErr);
  });
}

describe('sandbox:open-session', () => {
  it('happy path: spawns runner, returns handle; kill() reaps with SIGTERM; cleans up socket dir', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      { sessionId: 'happy-1', workspaceRoot: ws, runnerBinary: ECHO_STUB, proxyConfig: TEST_PROXY_CONFIG },
    );
    expect(result.runnerEndpoint).toMatch(/^unix:\/\/.*ax-ipc-/);
    expect(result.runnerEndpoint.endsWith('/ipc.sock')).toBe(true);

    // exited unresolved after 100ms — child is holding itself open.
    const race = await Promise.race([
      result.handle.exited.then(() => 'exited'),
      new Promise<string>((r) => setTimeout(() => r('pending'), 100)),
    ]);
    expect(race).toBe('pending');

    // Kill, then confirm the signal.
    await result.handle.kill();
    const final = await result.handle.exited;
    // SIGTERM should have been enough — 5s SIGKILL escalator unused.
    expect(final.signal).toBe('SIGTERM');

    // Socket dir is removed by the async 'close' cleanup handler. Poll
    // until it's gone (or timeout) so this isn't flaky under CI load.
    const socketDir = path.dirname(endpointToSocketPath(result.runnerEndpoint));
    await waitForRemoval(socketDir);
    await expect(fs.stat(socketDir)).rejects.toMatchObject({ code: 'ENOENT' });

    await fs.rm(ws, { recursive: true, force: true });
  });

  it('injects AX_* env into the child (I9: token is the one minted by session:create)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      { sessionId: 'env-1', workspaceRoot: ws, runnerBinary: ECHO_STUB, proxyConfig: TEST_PROXY_CONFIG },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null> & { AX_NAMES: string[] };
    // Every AX_ control variable an ownerless session's child gets. The
    // runner's cwd is `workspaceRoot`, but no workspace root is stamped: the
    // runner reads none (TASK-995 removed the git tier it served).
    expect(parsed.AX_NAMES).toEqual([
      'AX_AUTH_TOKEN',
      'AX_EPHEMERAL_ROOT',
      'AX_PROXY_ENDPOINT',
      'AX_PROXY_TOKEN',
      'AX_RUNNER_ENDPOINT',
      'AX_SESSION_ID',
    ]);
    expect(parsed.AX_RUNNER_ENDPOINT).toBe(result.runnerEndpoint);
    expect(parsed.AX_RUNNER_ENDPOINT).toMatch(/^unix:\/\//);
    expect(parsed.AX_SESSION_ID).toBe('env-1');
    expect(typeof parsed.AX_AUTH_TOKEN).toBe('string');
    expect((parsed.AX_AUTH_TOKEN ?? '').length).toBeGreaterThan(0);
    // The token must NOT be echoed in the returned surface.
    expect(JSON.stringify(result)).not.toContain(parsed.AX_AUTH_TOKEN);

    // Session-scoped scratch root: stamped onto the child env, nested in
    // the per-session tempdir (the same 0700 dir holding the IPC socket),
    // and present on disk before the runner spawns.
    const socketDir = result.runnerEndpoint
      .replace(/^unix:\/\//, '')
      .replace(/\/ipc\.sock$/, '');
    expect(parsed.AX_EPHEMERAL_ROOT).toBe(path.join(socketDir, 'ephemeral'));
    const scratchStat = await fs.stat(parsed.AX_EPHEMERAL_ROOT as string);
    expect(scratchStat.isDirectory()).toBe(true);

    await result.handle.kill();
    await result.handle.exited;
    await new Promise((r) => setTimeout(r, 50));
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('stamps git author/committer identity + paranoid config on the child env (parity with k8s)', async () => {
    // Mirrors `sandbox-k8s/pod-spec.ts`'s gitParanoidEnv block, for the
    // agent's own git work (clones, local repos). Without it, git reads
    // whatever's sitting in the host operator's ~/.gitconfig; with the global
    // config pointed at /dev/null, the pinned identity is what lets
    // `git commit` work at all.
    //
    // HOME deliberately diverges between providers (subprocess uses the
    // per-session tempdir; k8s pins /home/runner) — only the GIT_* vars
    // need byte-for-byte parity.
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      { sessionId: 'git-env-1', workspaceRoot: ws, runnerBinary: ECHO_STUB, proxyConfig: TEST_PROXY_CONFIG },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null>;
    expect(parsed.GIT_CONFIG_NOSYSTEM).toBe('1');
    expect(parsed.GIT_CONFIG_GLOBAL).toBe('/dev/null');
    expect(parsed.GIT_TERMINAL_PROMPT).toBe('0');
    expect(parsed.GIT_AUTHOR_NAME).toBe('ax-runner');
    expect(parsed.GIT_AUTHOR_EMAIL).toBe('ax-runner@example.com');
    expect(parsed.GIT_COMMITTER_NAME).toBe('ax-runner');
    expect(parsed.GIT_COMMITTER_EMAIL).toBe('ax-runner@example.com');
    expect(parsed.GIT_CONFIG_COUNT).toBe('1');
    expect(parsed.GIT_CONFIG_KEY_0).toBe('safe.directory');
    expect(parsed.GIT_CONFIG_VALUE_0).toBe('*');

    await result.handle.kill();
    await result.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('does NOT leak non-allowlist parent env (FOO stays undefined in child)', async () => {
    const ws = await mkWorkspace();
    const prior = process.env.FOO;
    process.env.FOO = 'should-not-reach-child';
    try {
      const h = await makeHarness();
      const ctx = h.ctx();
      const result = await h.bus.call<unknown, OpenSessionResult>(
        'sandbox:open-session',
        ctx,
        { sessionId: 'env-2', workspaceRoot: ws, runnerBinary: ECHO_STUB, proxyConfig: TEST_PROXY_CONFIG },
      );
      const line = await readFirstStdoutLine(result);
      const parsed = JSON.parse(line) as Record<string, string | null>;
      // FOO is NOT in the allowlist; it must be null in the child.
      expect(parsed.FOO).toBeNull();
      await result.handle.kill();
      await result.handle.exited;
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      if (prior === undefined) delete process.env.FOO;
      else process.env.FOO = prior;
    }
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('rejects a relative runnerBinary with PluginError(invalid-payload)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    let caught: unknown;
    try {
      await h.bus.call(
        'sandbox:open-session',
        ctx,
        { sessionId: 'rel', workspaceRoot: ws, runnerBinary: './relative.mjs', proxyConfig: TEST_PROXY_CONFIG },
      );
    } catch (err) {
      caught = err;
    }
    expectInvalidPayloadAt(caught, 'runnerBinary');
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('rejects a missing runner binary with a clean PluginError (no host crash)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    let caught: unknown;
    try {
      await h.bus.call(
        'sandbox:open-session',
        ctx,
        {
          sessionId: 'missing',
          workspaceRoot: ws,
          runnerBinary: '/var/empty/does/not/exist-ax.mjs',
          proxyConfig: TEST_PROXY_CONFIG,
        },
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PluginError);
    expect((caught as PluginError).code).toBe('invalid-payload');
    expect((caught as PluginError).message).toMatch(/not found or not readable/);
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('kill() after the child has already exited is a no-op', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      { sessionId: 'exit-fast', workspaceRoot: ws, runnerBinary: EXIT_STUB, proxyConfig: TEST_PROXY_CONFIG },
    );
    // Wait for the natural exit.
    const final = await result.handle.exited;
    expect(final.code).toBe(0);
    expect(final.signal).toBeNull();
    // kill() must not throw even though the child is gone.
    await expect(result.handle.kill()).resolves.toBeUndefined();
    await new Promise((r) => setTimeout(r, 50));
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('terminates the session on child close (token stops resolving)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      { sessionId: 'term-1', workspaceRoot: ws, runnerBinary: ECHO_STUB, proxyConfig: TEST_PROXY_CONFIG },
    );
    const line = await readFirstStdoutLine(result);
    const envDump = JSON.parse(line) as { AX_AUTH_TOKEN: string };
    const token = envDump.AX_AUTH_TOKEN;
    // Before close, resolve-token returns the session.
    const before = await h.bus.call('session:resolve-token', ctx, { token });
    expect(before).toMatchObject({ sessionId: 'term-1' });

    await result.handle.kill();
    await result.handle.exited;

    // Post-close, poll briefly: the close handler runs on microtasks +
    // bus.call awaits. Give it a couple of ticks to propagate.
    let after: unknown = before;
    for (let i = 0; i < 20; i++) {
      after = await h.bus.call('session:resolve-token', ctx, { token });
      if (after === null) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(after).toBeNull();

    await fs.rm(ws, { recursive: true, force: true });
  });

  it('stops the IPC listener on child close (socket file goes away)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      { sessionId: 'stop-1', workspaceRoot: ws, runnerBinary: ECHO_STUB, proxyConfig: TEST_PROXY_CONFIG },
    );
    const socketPath = endpointToSocketPath(result.runnerEndpoint);
    // Socket file is there before kill.
    await expect(fs.stat(socketPath)).resolves.toBeDefined();

    await result.handle.kill();
    await result.handle.exited;

    // Poll: the close handler calls ipc:stop + rm. Either the whole tempdir
    // is gone or (briefly, while rm is mid-flight) the socket file is gone
    // first. Either way the socket path must stop existing.
    let stillThere = true;
    for (let i = 0; i < 20; i++) {
      try {
        await fs.stat(socketPath);
        stillThere = true;
      } catch {
        stillThere = false;
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(stillThere).toBe(false);
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('removes the socket tempdir on child close (ENOENT)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      { sessionId: 'cleanup-1', workspaceRoot: ws, runnerBinary: ECHO_STUB, proxyConfig: TEST_PROXY_CONFIG },
    );
    const socketDir = path.dirname(endpointToSocketPath(result.runnerEndpoint));

    await result.handle.kill();
    await result.handle.exited;

    let exists = true;
    for (let i = 0; i < 20; i++) {
      try {
        await fs.stat(socketDir);
        exists = true;
      } catch {
        exists = false;
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(exists).toBe(false);
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('socket tempdir is mode 0700 (I10)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      { sessionId: 'i10', workspaceRoot: ws, runnerBinary: ECHO_STUB, proxyConfig: TEST_PROXY_CONFIG },
    );
    const socketDir = path.dirname(endpointToSocketPath(result.runnerEndpoint));
    const stat = await fs.stat(socketDir);
    expect(stat.mode & 0o777).toBe(0o700);
    await result.handle.kill();
    await result.handle.exited;
    await new Promise((r) => setTimeout(r, 50));
    await fs.rm(ws, { recursive: true, force: true });
  });

  // ---------------------------------------------------------------------
  // proxyConfig env injection
  //
  // When the orchestrator passes a proxyConfig blob, we write the CA cert
  // PEM to the per-session tempdir and inject HTTPS_PROXY / HTTP_PROXY /
  // NODE_EXTRA_CA_CERTS / SSL_CERT_FILE / AX_PROXY_* / envMap into the
  // child env. CA private keys never enter the sandbox (I1) — the
  // certificate is a public key only.
  //
  // proxyConfig is REQUIRED on the open-session input (TASK-838): the runner
  // refuses to boot without the per-session proxy env, so an input without one
  // is refused here, before a session is minted (see the refusal test below).
  // Every other test in this file passes the shared TEST_PROXY_CONFIG.
  // ---------------------------------------------------------------------

  it('writes CA cert + injects HTTPS_PROXY / NODE_EXTRA_CA_CERTS when proxyConfig.endpoint is set', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'proxy-tcp-1',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: {
          endpoint: 'http://127.0.0.1:54321',
          caCertPem: '-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n',
          envMap: { ANTHROPIC_API_KEY: 'ax-cred:0123' },
          proxyAuthToken: 'a'.repeat(32),
        },
      },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null>;
    expect(parsed.HTTPS_PROXY).toBe('http://127.0.0.1:54321');
    expect(parsed.HTTP_PROXY).toBe('http://127.0.0.1:54321');
    expect(parsed.AX_PROXY_ENDPOINT).toBe('http://127.0.0.1:54321');
    expect(parsed.AX_PROXY_UNIX_SOCKET).toBeNull();
    expect(parsed.ANTHROPIC_API_KEY).toBe('ax-cred:0123');
    // CA file path lands inside the per-session tempdir (same one the IPC
    // socket uses — 0700 mode, host uid only).
    const caPath = parsed.NODE_EXTRA_CA_CERTS;
    expect(caPath).toMatch(/\/ax-ipc-.*\/ax-mitm-ca\.pem$/);
    expect(parsed.SSL_CERT_FILE).toBe(caPath);
    // CA file actually exists on disk and contains the PEM.
    const onDisk = await fs.readFile(caPath as string, 'utf8');
    expect(onDisk).toContain('-----BEGIN CERTIFICATE-----');
    expect(onDisk).toContain('FAKE');

    await result.handle.kill();
    await result.handle.exited;
    // Tempdir cleanup sweeps the CA file too — no separate handler.
    // Poll for the removal so CI load doesn't flake the assertion.
    await waitForRemoval(caPath as string);
    await expect(fs.stat(caPath as string)).rejects.toMatchObject({ code: 'ENOENT' });
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('injects AX_PROXY_TOKEN into the child env when proxyConfig carries a token (TASK-52)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'proxy-token-1',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: {
          endpoint: 'http://127.0.0.1:54321',
          caCertPem: '-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n',
          envMap: {},
          proxyAuthToken: 'a'.repeat(32),
        },
      },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null>;
    expect(parsed.AX_PROXY_TOKEN).toBe('a'.repeat(32));
    await result.handle.kill();
    await result.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('refuses a proxyConfig without a proxyAuthToken (TASK-784 — fail closed)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    await expect(
      h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', ctx, {
        sessionId: 'proxy-notoken-1',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: {
          endpoint: 'http://127.0.0.1:54321',
          caCertPem: '-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n',
          envMap: {},
        },
      }),
    ).rejects.toThrow(/proxyAuthToken/);
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('logs a capped, redacted stderr tail at warn when the runner exits non-zero (TASK-784)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const warns: Array<{ msg: string; fields: Record<string, unknown> | undefined }> = [];
    const debugs: Array<{ msg: string; fields: Record<string, unknown> | undefined }> = [];
    const base = h.ctx().logger;
    const logger = {
      ...base,
      warn: (msg: string, fields?: Record<string, unknown>) => {
        warns.push({ msg, fields });
      },
      debug: (msg: string, fields?: Record<string, unknown>) => {
        debugs.push({ msg, fields });
      },
      child: () => logger,
    } as typeof base;
    const ctx = h.ctx({ logger });
    const token = 'c'.repeat(32);
    const result = await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', ctx, {
      sessionId: 'boot-fail-1',
      workspaceRoot: ws,
      runnerBinary: BOOT_FAIL_STUB,
      proxyConfig: {
        endpoint: 'http://127.0.0.1:54321',
        caCertPem: '-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n',
        envMap: {},
        proxyAuthToken: token,
      },
    });
    const info = await result.handle.exited;
    expect(info.code).toBe(2);
    const line = warns.find((w) => w.msg === 'runner_exited_nonzero');
    expect(line).toBeDefined();
    expect(line!.fields).toMatchObject({ sessionId: 'boot-fail-1', code: 2 });
    const tail = String(line!.fields!.stderrTail);
    expect(tail).toContain('runner: invalid env: AX_PROXY_TOKEN');
    expect(tail).toContain('[redacted]');
    expect(tail).not.toContain(token);
    // The per-chunk debug line is redacted too: debug is what an operator
    // turns on to diagnose exactly this boot failure.
    const chunks = debugs.filter((d) => d.msg === 'runner_stderr');
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.map((d) => String(d.fields?.chunk)).join('')).toContain('[redacted]');
    expect(JSON.stringify(debugs)).not.toContain(token);
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('does NOT log runner_exited_nonzero when the runner exits 0', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const warns: string[] = [];
    const base = h.ctx().logger;
    const logger = {
      ...base,
      warn: (msg: string) => {
        warns.push(msg);
      },
      child: () => logger,
    } as typeof base;
    const ctx = h.ctx({ logger });
    const result = await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', ctx, {
      sessionId: 'exit-zero-1',
      workspaceRoot: ws,
      runnerBinary: EXIT_STUB,
      proxyConfig: TEST_PROXY_CONFIG,
    });
    expect((await result.handle.exited).code).toBe(0);
    expect(warns).not.toContain('runner_exited_nonzero');
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('passes through proxyConfig.unixSocketPath as AX_PROXY_UNIX_SOCKET (no HTTPS_PROXY rewrite)', async () => {
    // Subprocess sandbox passes the path through as-is; the runner-side
    // bridge owns the unix-socket → local-TCP-port translation. We verify
    // here that this plugin does NOT pre-set HTTPS_PROXY when only the
    // unix socket is given.
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'proxy-unix-1',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: {
          unixSocketPath: '/var/run/ax/proxy.sock',
          caCertPem: '-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n',
          envMap: {},
          proxyAuthToken: 'a'.repeat(32),
        },
      },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null>;
    expect(parsed.AX_PROXY_UNIX_SOCKET).toBe('/var/run/ax/proxy.sock');
    expect(parsed.AX_PROXY_ENDPOINT).toBeNull();
    expect(parsed.HTTPS_PROXY).toBeNull();
    expect(parsed.HTTP_PROXY).toBeNull();
    // CA still lands.
    expect(parsed.NODE_EXTRA_CA_CERTS).toMatch(/ax-mitm-ca\.pem$/);
    // TASK-12 regression: the `git` binary the Bash tool spawns is
    // libcurl/OpenSSL-backed and reads NEITHER NODE_EXTRA_CA_CERTS nor
    // SSL_CERT_FILE — it verifies the proxy MITM cert against
    // GIT_SSL_CAINFO. Must point at the SAME per-session CA file as the
    // Node-side vars, or `git clone` over the proxy fails with
    // `SSL certificate problem: unable to get local issuer certificate`.
    expect(parsed.GIT_SSL_CAINFO).toBe(parsed.NODE_EXTRA_CA_CERTS);
    // TASK-62 regression: Deno-compiled CLIs (e.g. `npx @schpet/linear-cli`)
    // use rustls with a bundled Mozilla root store and ignore NODE_EXTRA_CA_CERTS
    // / SSL_CERT_FILE. Only DENO_CERT makes them accept the proxy MITM cert.
    // Must point at the SAME per-session CA file or the CLI's HTTPS call dies
    // with `invalid peer certificate: UnknownIssuer`.
    expect(parsed.DENO_CERT).toBe(parsed.NODE_EXTRA_CA_CERTS);

    await result.handle.kill();
    await result.handle.exited;
    await new Promise((r) => setTimeout(r, 50));
    await fs.rm(ws, { recursive: true, force: true });
  });

  // TASK-14 (CLI-1 part 2) regression: a credentialed skill's allowedHost must
  // get a git `url.<base>.insteadOf` rewrite carrying the proxy placeholder so
  // `git clone https://<host>/...` authenticates. The original bug was the
  // absence of any such wiring — git had the slot env var but never sent it
  // (`could not read Username ... terminal prompts disabled`), so the egress
  // audit showed credentialInjected:false. This locks the wiring into CI.
  it('stamps a git insteadOf rewrite for a credentialed skill allowedHost (TASK-14)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const PH = 'ax-cred:0123456789abcdef0123456789abcdef';
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'git-cred-1',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: {
          endpoint: 'http://127.0.0.1:54321',
          caCertPem: '-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n',
          envMap: { GIT_TOKEN: PH },
          proxyAuthToken: 'a'.repeat(32),
        },
        installedSkills: [
          {
            id: 'gitclonetest',
            files: [{ path: 'SKILL.md', contents: '---\nname: gitclonetest\n---\nbody' }],
            allowedHosts: ['github.com'],
            credentials: [{ slot: 'GIT_TOKEN', kind: 'api-key' }],
          },
        ],
      },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null>;
    // safe.directory stays at index 0; the cred rewrite lands at index 1.
    expect(parsed.GIT_CONFIG_KEY_0).toBe('safe.directory');
    expect(parsed.GIT_CONFIG_COUNT).toBe('2');
    expect(parsed.GIT_CONFIG_KEY_1).toBe(
      `url.https://x-access-token:${PH}@github.com/.insteadOf`,
    );
    expect(parsed.GIT_CONFIG_VALUE_1).toBe('https://github.com/');
    await result.handle.kill();
    await result.handle.exited;
    await new Promise((r) => setTimeout(r, 50));
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('refuses an input without proxyConfig before minting a session (TASK-838)', async () => {
    // Stub session/ipc services (not session-inmemory) so we can prove the
    // refusal lands BEFORE any lifecycle hook fires: no session minted, no
    // listener bound — hence nothing spawned (spawn comes after both).
    const ws = await mkWorkspace();
    const sessionCreate = vi.fn(async (_ctx: unknown, input: { sessionId: string }) => ({
      sessionId: input.sessionId,
      token: 'tok-' + input.sessionId,
    }));
    const ipcStart = vi.fn(async () => ({ running: true }));
    const h = await createTestHarness({
      services: {
        'session:create': sessionCreate as never,
        'session:terminate': vi.fn(async () => ({})) as never,
        'ipc:start': ipcStart as never,
        'ipc:stop': vi.fn(async () => ({})) as never,
      },
      plugins: [createSandboxSubprocessPlugin()],
    });
    const ctx = h.ctx();
    const input = { sessionId: 'no-proxy', workspaceRoot: ws, runnerBinary: ECHO_STUB };

    let caught: unknown;
    try {
      await h.bus.call('sandbox:open-session', ctx, input);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PluginError);
    expect((caught as PluginError).code).toBe('invalid-payload');
    expect((caught as PluginError).message).toContain('proxyConfig');
    expect(sessionCreate).not.toHaveBeenCalled();
    expect(ipcStart).not.toHaveBeenCalled();

    // Control: the SAME input plus a valid proxyConfig is accepted, so the
    // refusal above is attributable to the missing proxyConfig alone.
    const result = await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', ctx, {
      ...input,
      proxyConfig: TEST_PROXY_CONFIG,
    });
    expect(sessionCreate).toHaveBeenCalledTimes(1);
    await result.handle.kill();
    await result.handle.exited;
    await new Promise((r) => setTimeout(r, 50));
    await h.close();
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('proxyConfig.envMap wins over a same-named allowlisted parent env (defense-in-depth)', async () => {
    // Today the allowlist (PATH/HOME/LANG/LC_ALL/TZ/NODE_OPTIONS) doesn't
    // overlap with the proxy keys envMap carries (ANTHROPIC_API_KEY,
    // HTTPS_PROXY, etc.). But if a future expansion ever did — e.g. an
    // operator adds ANTHROPIC_API_KEY to the allowlist — the session-
    // scoped placeholder MUST still win. A parent ANTHROPIC_API_KEY
    // leaking into the sandbox would re-introduce a real credential into
    // a process that's only supposed to see ax-cred:<hex> placeholders
    // (I1).
    //
    // We simulate the overlap by aiming envMap at HOME — already in the
    // allowlist — and proving the child sees the envMap value, not the
    // parent's. The spread order is the only thing under test.
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const priorHome = process.env.HOME;
    process.env.HOME = '/parent/home/should/lose';
    try {
      const result = await h.bus.call<unknown, OpenSessionResult>(
        'sandbox:open-session',
        ctx,
        {
          sessionId: 'envmap-precedence-1',
          workspaceRoot: ws,
          runnerBinary: ECHO_STUB,
          proxyConfig: {
            endpoint: 'http://127.0.0.1:54321',
            caCertPem: '-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n',
            envMap: { HOME: '/session/home/wins' },
            proxyAuthToken: 'a'.repeat(32),
          },
        },
      );
      const line = await readFirstStdoutLine(result);
      const parsed = JSON.parse(line) as Record<string, string | null>;
      expect(parsed.HOME).toBe('/session/home/wins');
      await result.handle.kill();
      await result.handle.exited;
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      if (priorHome === undefined) delete process.env.HOME;
      else process.env.HOME = priorHome;
    }
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('rolls back ipc + session + tempdir when CA write fails (proxyConfig path)', async () => {
    // CA write happens AFTER session:create + ipc:start. If it throws, the
    // function used to exit without rollback, leaking a live token + a
    // bound ipc listener. We force fs.writeFile to throw and assert the
    // listener slot is free again (rebinding the same sessionId via
    // ipc:start would throw 'already-running' otherwise).
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();

    // Spy on fs.promises.writeFile and force the FIRST CA write to throw.
    // We restore right after `bus.call` to avoid affecting the rest of
    // the suite.
    const realWriteFile = fs.writeFile;
    const spy = vi
      .spyOn(fs, 'writeFile')
      .mockImplementationOnce(async (filePath: unknown) => {
        // Only throw for the MITM CA path; let other writes pass through.
        if (typeof filePath === 'string' && filePath.endsWith('ax-mitm-ca.pem')) {
          throw new Error('disk full');
        }
        return realWriteFile.call(fs, filePath as string, '');
      });

    let caught: unknown;
    try {
      await h.bus.call<unknown, OpenSessionResult>(
        'sandbox:open-session',
        ctx,
        {
          sessionId: 'ca-rb-1',
          workspaceRoot: ws,
          runnerBinary: ECHO_STUB,
          proxyConfig: {
            endpoint: 'http://127.0.0.1:54321',
            caCertPem: '-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n',
            envMap: {},
            proxyAuthToken: 'a'.repeat(32),
          },
        },
      );
    } catch (err) {
      caught = err;
    } finally {
      spy.mockRestore();
    }
    expect(caught).toBeInstanceOf(PluginError);
    expect((caught as PluginError).code).toBe('ca-write-failed');
    expect((caught as PluginError).message).toContain('failed to write MITM CA cert');

    // Rollback evidence: ipc:start now succeeds again on the same sessionId,
    // which it wouldn't if the prior listener slot were still held.
    const rebindDir = await fs.mkdtemp(path.join(process.env.TMPDIR ?? '/tmp', 'ax-ipc-ca-rb-'));
    const rebindSock = path.join(rebindDir, 'ipc.sock');
    await expect(
      h.bus.call('ipc:start', ctx, { socketPath: rebindSock, sessionId: 'ca-rb-1' }),
    ).resolves.toMatchObject({ running: true });
    await h.bus.call('ipc:stop', ctx, { sessionId: 'ca-rb-1' });
    await fs.rm(rebindDir, { recursive: true, force: true });
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('rejects proxyConfig with both endpoint AND unixSocketPath set', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    let caught: unknown;
    try {
      await h.bus.call(
        'sandbox:open-session',
        ctx,
        {
          sessionId: 'proxy-bad',
          workspaceRoot: ws,
          runnerBinary: ECHO_STUB,
          proxyConfig: {
            endpoint: 'http://127.0.0.1:54321',
            unixSocketPath: '/var/run/ax/proxy.sock',
            caCertPem: 'x',
            envMap: {},
            proxyAuthToken: 'a'.repeat(32),
          },
        },
      );
    } catch (err) {
      caught = err;
    }
    // The refine failure is reported on the proxyConfig object itself.
    expect(caught).toBeInstanceOf(PluginError);
    expect((caught as PluginError).code).toBe('invalid-payload');
    expect((caught as PluginError).message).toContain('exactly one of endpoint or unixSocketPath');
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('owner.conversationId round-trips through session:create → session:get-config', async () => {
    // Bug 1 regression net: prior to this fix, OpenSessionInputSchema
    // stripped `owner.conversationId` (it wasn't declared on the Zod
    // schema) so session:create wrote the v2 row with conversation_id =
    // NULL even when the orchestrator had set ctx.conversationId. The
    // runner's bind-skip branch then fired and resume-on-second-turn
    // never landed — surfaced as runner-owned-sessions-k8s-gap.test.ts:
    // 137. The k8s sibling carries the same fix; both must update in
    // the same PR (no half-wired sandbox windows).
    const ws = await mkWorkspace();
    const filesRoot = await mkWorkspace();
    const h = await makeHarness(userFilesResolver(filesRoot));
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'sub-conv',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        owner: {
          userId: 'u-1',
          agentId: 'agt-1',
          agentConfig: {
            displayName: 'Test Agent',
            systemPromptAugment: 'be helpful',
            allowedTools: [],
            mcpConfigIds: [],
            model: 'anthropic/claude-sonnet-4-7',
            runner: 'claude-sdk',
          },
          conversationId: 'conv-77',
        },
      },
    );

    const cfg = await h.bus.call<unknown, { conversationId: string | null }>(
      'session:get-config',
      h.ctx({ sessionId: 'sub-conv' }),
      {},
    );
    expect(cfg.conversationId).toBe('conv-77');

    await result.handle.kill();
    await result.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
    await fs.rm(filesRoot, { recursive: true, force: true });
  });

  it('owner.agentConfig.identity round-trips through sandbox:open-session → session:get-config (TASK-989)', async () => {
    // Every hop (OpenSessionInputSchema's z.object, the session store's
    // validateOwner rebuild, the get-config returns schema) would silently
    // strip an undeclared field — this pins the whole path.
    const ws = await mkWorkspace();
    const filesRoot = await mkWorkspace();
    const h = await makeHarness(userFilesResolver(filesRoot));
    const identity = {
      identity: 'I am Test Agent.',
      soul: 'Calm and curious.',
      instructions: 'Reply in English.',
      bootstrapMode: true,
    };
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      h.ctx(),
      {
        sessionId: 'sub-identity',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        owner: {
          userId: 'u-1',
          agentId: 'agt-1',
          agentConfig: {
            displayName: 'Test Agent',
            systemPromptAugment: '',
            allowedTools: [],
            mcpConfigIds: [],
            model: 'anthropic/claude-sonnet-4-7',
            runner: 'claude-sdk',
            identity,
          },
        },
      },
    );

    const cfg = await h.bus.call<unknown, { agentConfig: { identity?: unknown } }>(
      'session:get-config',
      h.ctx({ sessionId: 'sub-identity' }),
      {},
    );
    expect(cfg.agentConfig.identity).toEqual(identity);

    await result.handle.kill();
    await result.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
    await fs.rm(filesRoot, { recursive: true, force: true });
  });

  // ---------------------------------------------------------------------
  // I-P0-3: per-session HOME + CLAUDE_CONFIG_DIR.
  //
  // The runner passes `settingSources: ['user']`, so the Claude Agent SDK
  // discovers skills in one place: `$CLAUDE_CONFIG_DIR/skills/`. The
  // sandbox points it at a host-controlled per-session directory, so the
  // developer's personal `~/.claude/skills/` never leaks into the sandbox,
  // and nothing the agent writes in its cwd loads as configuration.
  // ---------------------------------------------------------------------

  it('allocates a per-session HOME and sets CLAUDE_CONFIG_DIR under it (I-P0-3)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      { sessionId: 'p0-home', workspaceRoot: ws, runnerBinary: ECHO_STUB, proxyConfig: TEST_PROXY_CONFIG },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null>;

    // HOME is set, lives under the per-session socket tempdir (so cleanup
    // piggybacks), and is NOT the host's HOME.
    expect(typeof parsed.HOME).toBe('string');
    expect(parsed.HOME).not.toBe(process.env.HOME ?? null);
    expect(parsed.HOME).toMatch(/\/ax-ipc-.*\/home$/);

    // CLAUDE_CONFIG_DIR points at $HOME/.ax/session.
    expect(parsed.CLAUDE_CONFIG_DIR).toBe(
      path.join(parsed.HOME as string, '.ax', 'session'),
    );

    // The installed-skills dir exists on disk before the runner spawned —
    // by the time stdout has been echoed, mkdir has long since resolved,
    // so we can stat it now.
    const installedSkills = path.join(parsed.CLAUDE_CONFIG_DIR as string, 'skills');
    const st = await fs.stat(installedSkills);
    expect(st.isDirectory()).toBe(true);

    await result.handle.kill();
    await result.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('cleans up the per-session HOME on child close (piggybacks on socketDir rm)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      { sessionId: 'p0-home-cleanup', workspaceRoot: ws, runnerBinary: ECHO_STUB, proxyConfig: TEST_PROXY_CONFIG },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null>;
    const homeDir = parsed.HOME as string;
    // Sanity: exists before close.
    await expect(fs.stat(homeDir)).resolves.toBeDefined();

    await result.handle.kill();
    await result.handle.exited;

    await waitForRemoval(homeDir);
    await expect(fs.stat(homeDir)).rejects.toMatchObject({ code: 'ENOENT' });
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('leaves <workspace> empty before the runner spawns (I-P0-4)', async () => {
    // `workspaceRoot` is only the runner process's cwd. In the CLI that is
    // the person's own directory, so open-session has no business writing
    // there: everything it prepares (HOME, CLAUDE_CONFIG_DIR, the scratch
    // root) lives in its own 0700 per-session tempdir.
    //
    // Asserting on `fs.readdir` (not a specific path list) is the right
    // shape: any top-level write — `.claude`, a stray dotfile, a new
    // feature that thinks it can pre-populate the directory — fails it. A
    // narrow `fs.stat('.claude')` check would not. echo-stub writes
    // nothing, so we observe the pre-spawn state directly.
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      { sessionId: 'p0-no-prescaffold', workspaceRoot: ws, runnerBinary: ECHO_STUB, proxyConfig: TEST_PROXY_CONFIG },
    );

    await expect(fs.readdir(ws)).resolves.toEqual([]);

    await result.handle.kill();
    await result.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('omits conversationId when owner has no conversationId (back-compat with non-orchestrator callers)', async () => {
    const ws = await mkWorkspace();
    const filesRoot = await mkWorkspace();
    const h = await makeHarness(userFilesResolver(filesRoot));
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'sub-noconv',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        owner: {
          userId: 'u-1',
          agentId: 'agt-1',
          agentConfig: {
            displayName: 'Test Agent',
            systemPromptAugment: 'be helpful',
            allowedTools: [],
            mcpConfigIds: [],
            model: 'anthropic/claude-sonnet-4-7',
            runner: 'claude-sdk',
          },
        },
      },
    );

    const cfg = await h.bus.call<unknown, { conversationId: string | null }>(
      'session:get-config',
      h.ctx({ sessionId: 'sub-noconv' }),
      {},
    );
    expect(cfg.conversationId).toBeNull();

    await result.handle.kill();
    await result.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
    await fs.rm(filesRoot, { recursive: true, force: true });
  });

  // TASK-1091 — owner.source / owner.audience are host-stamped by the
  // orchestrator and must reach session:create unchanged (the session record
  // is where the IPC listeners read them back from). Stubbed lifecycle hooks so
  // the test sees exactly what this backend forwards.
  describe('forwards owner.source and owner.audience into session:create (TASK-1091)', () => {
    const OWNER = {
      userId: 'u-1',
      agentId: 'agt-1',
      agentConfig: {
        displayName: 'Test Agent',
        systemPromptAugment: '',
        allowedTools: [],
        mcpConfigIds: [],
        model: 'anthropic/claude-sonnet-4-7',
        runner: 'claude-sdk',
      },
    };

    async function openWithOwner(
      owner: Record<string, unknown>,
    ): Promise<{ createdOwner: Record<string, unknown>; resolverOwner: Record<string, unknown> }> {
      const ws = await mkWorkspace();
      const filesRoot = await mkWorkspace();
      const sessionCreate = vi.fn(
        async (_ctx: unknown, input: { sessionId: string; owner?: Record<string, unknown> }) => ({
          sessionId: input.sessionId,
          token: 'tok-' + input.sessionId,
        }),
      );
      const resolverOwners: Array<Record<string, unknown>> = [];
      const resolver = userFilesResolver(filesRoot)['sandbox:resolve-mounts']!;
      const h = await createTestHarness({
        services: {
          'session:create': sessionCreate as never,
          'session:terminate': vi.fn(async () => ({})) as never,
          'ipc:start': vi.fn(async () => ({ running: true })) as never,
          'ipc:stop': vi.fn(async () => ({})) as never,
          'sandbox:resolve-mounts': async (ctx, input) => {
            resolverOwners.push((input as { owner: Record<string, unknown> }).owner);
            return resolver(ctx, input);
          },
        },
        plugins: [createSandboxSubprocessPlugin()],
      });
      try {
        const result = await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), {
          sessionId: 'sub-mode',
          workspaceRoot: ws,
          runnerBinary: ECHO_STUB,
          proxyConfig: TEST_PROXY_CONFIG,
          owner: { ...OWNER, ...owner },
        });
        await result.handle.kill();
        await result.handle.exited;
      } finally {
        await h.close();
        await fs.rm(ws, { recursive: true, force: true });
        await fs.rm(filesRoot, { recursive: true, force: true });
      }
      expect(sessionCreate).toHaveBeenCalledTimes(1);
      return {
        createdOwner: sessionCreate.mock.calls[0]![1].owner!,
        resolverOwner: resolverOwners[0]!,
      };
    }

    it('an external, shared owner reaches session:create (and the mount resolver) with both keys', async () => {
      const { createdOwner, resolverOwner } = await openWithOwner({
        source: 'external',
        audience: 'shared',
      });
      expect(createdOwner.source).toBe('external');
      expect(createdOwner.audience).toBe('shared');
      // The mount resolvers key off the same owner (memory reads it, TASK-1091).
      expect(resolverOwner.audience).toBe('shared');
    });

    it('both keys stay absent when the input omits them', async () => {
      const { createdOwner } = await openWithOwner({});
      expect('source' in createdOwner).toBe(false);
      expect('audience' in createdOwner).toBe(false);
    });
  });

  // TASK-992 — the durable /files home is REQUIRED. An owned session that would
  // come up without a user-files directory is refused BEFORE session:create
  // mints a token: nothing is minted, no listener binds, nothing spawns, and the
  // per-session tempdir made just before the resolve is removed again.
  describe('an owned session needs a durable /files home', () => {
    // A real minted id (how @ax/agents mints them), so the resolver gate would
    // accept it: these refusals are about the missing home, never about the id.
    // Distinctive enough to prove the refusal message never echoes it.
    const AGENT_ID = `agt_${randomBytes(16).toString('base64url')}`;
    const ownerFor = (agentId: string) => ({
      userId: 'u-1',
      agentId,
      agentConfig: {
        displayName: 'Test Agent',
        systemPromptAugment: '',
        allowedTools: [],
        mcpConfigIds: [],
        model: 'anthropic/claude-sonnet-4-7',
        runner: 'claude-sdk',
      },
    });
    const REFUSAL_MESSAGE =
      'no durable home for this session: no sandbox:resolve-mounts resolver gave this agent a /files directory. ' +
      'Load @ax/workspace-localdir (the CLI always does).';

    async function expectRefused(
      resolverServices: Record<string, ServiceHandler>,
      resolverLoaded: boolean,
    ): Promise<void> {
      const ws = await mkWorkspace();
      // Stubbed lifecycle hooks (not session-inmemory) so the test can see that
      // none of them ran: no token minted, no listener bound — hence nothing
      // spawned, since spawn comes after both.
      const sessionCreate = vi.fn(async (_ctx: unknown, input: { sessionId: string }) => ({
        sessionId: input.sessionId,
        token: 'tok-' + input.sessionId,
      }));
      const ipcStart = vi.fn(async () => ({ running: true }));
      const h = await createTestHarness({
        services: {
          'session:create': sessionCreate as never,
          'session:terminate': vi.fn(async () => ({})) as never,
          'ipc:start': ipcStart as never,
          'ipc:stop': vi.fn(async () => ({})) as never,
          ...resolverServices,
        },
        plugins: [createSandboxSubprocessPlugin()],
      });
      // open-session makes the per-session tempdir (`ax-ipc-*`) before it
      // resolves the home; record it so we can check the refusal removed it.
      const mkdtemp = vi.spyOn(fs, 'mkdtemp');
      // The operator only sees `sandbox-open-failed` upstream, so the refusal
      // must leave its own log line (matching sandbox-k8s's home_unavailable).
      const errors: Array<{ msg: string; fields: Record<string, unknown> | undefined }> = [];
      const base = h.ctx().logger;
      const logger = {
        ...base,
        error: (msg: string, fields?: Record<string, unknown>) => {
          errors.push({ msg, fields });
        },
        child: () => logger,
      } as typeof base;
      let caught: unknown;
      let made: string[] = [];
      try {
        const opened = await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx({ logger }), {
          sessionId: 'sub-homeless',
          workspaceRoot: ws,
          runnerBinary: ECHO_STUB,
          proxyConfig: TEST_PROXY_CONFIG,
          owner: ownerFor(AGENT_ID),
        });
        // Only reached on a regression: reap the runner so it doesn't outlive the test.
        await opened.handle.kill();
        await opened.handle.exited;
      } catch (err) {
        caught = err;
      } finally {
        made = await Promise.all(mkdtemp.mock.results.map((r) => r.value as Promise<string>));
        mkdtemp.mockRestore();
      }

      expect(caught).toBeInstanceOf(PluginError);
      expect(caught).toMatchObject({
        code: 'home-unavailable',
        plugin: '@ax/sandbox-subprocess',
        hookName: 'sandbox:open-session',
        message: REFUSAL_MESSAGE,
      });
      expect((caught as Error).message).not.toContain(AGENT_ID);
      expect(errors).toContainEqual({
        msg: 'home_unavailable',
        fields: { agentId: AGENT_ID, resolverLoaded },
      });
      expect(sessionCreate).not.toHaveBeenCalled();
      expect(ipcStart).not.toHaveBeenCalled();

      const socketDirs = made.filter((p) => path.basename(p).startsWith('ax-ipc-'));
      expect(socketDirs).toHaveLength(1);
      await expect(fs.stat(socketDirs[0]!)).rejects.toMatchObject({ code: 'ENOENT' });

      await h.close();
      await fs.rm(ws, { recursive: true, force: true });
    }

    it('refuses an owned session when no home resolver is registered', async () => {
      await expectRefused({}, false);
    });

    it('refuses an owned session when the resolver yields no mounts', async () => {
      // What a resolver answers when the agentId fails its subtree-key gate.
      await expectRefused({ 'sandbox:resolve-mounts': async () => ({ mounts: [] }) }, true);
    });

    it('with the real @ax/workspace-localdir resolver: a minted id gets its home, an id the gate rejects is refused', async () => {
      const ws = await mkWorkspace();
      const filesRoot = await mkWorkspace();
      const h = await makeHarness({}, [createWorkspaceLocaldirPlugin({ root: filesRoot })]);
      try {
        const result = await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), {
          sessionId: 'sub-gate-ok',
          workspaceRoot: ws,
          runnerBinary: ECHO_STUB,
          proxyConfig: TEST_PROXY_CONFIG,
          owner: ownerFor(AGENT_ID),
        });
        // The resolver accepted the id and the provider realized its home.
        expect((await fs.stat(path.join(filesRoot, AGENT_ID))).isDirectory()).toBe(true);
        await result.handle.kill();
        await result.handle.exited;

        // A dot is outside the gate's base64url alphabet: the resolver answers
        // [] and the session is refused rather than opened without a home.
        const refused = await h.bus
          .call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), {
            sessionId: 'sub-gate-rejected',
            workspaceRoot: ws,
            runnerBinary: ECHO_STUB,
            proxyConfig: TEST_PROXY_CONFIG,
            owner: ownerFor('agt.outside-the-gate'),
          })
          .then(
            async (opened) => {
              // Only reached on a regression: reap the runner, then fail below.
              await opened.handle.kill();
              await opened.handle.exited;
              return opened;
            },
            (err: unknown) => err,
          );
        expect(refused).toMatchObject({ code: 'home-unavailable', message: REFUSAL_MESSAGE });
      } finally {
        await h.close();
        await fs.rm(ws, { recursive: true, force: true });
        await fs.rm(filesRoot, { recursive: true, force: true });
      }
    });
  });

  // ---------------------------------------------------------------------
  // I-P1-3: installed-skills materialization (Phase 1).
  //
  // The sandbox writes each skill's SKILL.md to
  // $CLAUDE_CONFIG_DIR/skills/<id>/SKILL.md (mode 0444) then chmods
  // the parent dir to 0555 so the runner's tool calls can't extend or
  // overwrite. Phase 0 left the dir empty + 0755; Phase 1 fills + locks
  // atomically inside the existing sandbox-prep try block.
  // ---------------------------------------------------------------------

  it('writes each skill SKILL.md and chmods parent dir to 0555 (I-P1-3)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'skills-write-1',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        installedSkills: [
          {
            id: 'github',
            files: [
              { path: 'SKILL.md', contents: '---\nname: github\ndescription: x\n---\nBody' },
              { path: 'scripts/a.py', contents: 'print(1)' },
            ],
          },
        ],
      },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null>;
    const ccd = parsed.CLAUDE_CONFIG_DIR as string;

    const skillMdPath = path.join(ccd, 'skills', 'github', 'SKILL.md');
    const content = await fs.readFile(skillMdPath, 'utf-8');
    expect(content).toBe('---\nname: github\ndescription: x\n---\nBody');

    // The extra bundle file is materialized verbatim, read-only (0o444).
    const extraPath = path.join(ccd, 'skills', 'github', 'scripts', 'a.py');
    expect(await fs.readFile(extraPath, 'utf-8')).toBe('print(1)');
    const extraStat = await fs.stat(extraPath);
    expect(extraStat.mode & 0o222).toBe(0);

    const skillsDirStat = await fs.stat(path.join(ccd, 'skills'));
    expect(skillsDirStat.mode & 0o777).toBe(0o555);

    await result.handle.kill();
    await result.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('skills dir stays 0755 when installedSkills is absent (Phase 0 default)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      { sessionId: 'skills-absent-1', workspaceRoot: ws, runnerBinary: ECHO_STUB, proxyConfig: TEST_PROXY_CONFIG },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null>;
    const ccd = parsed.CLAUDE_CONFIG_DIR as string;

    const skillsDirStat = await fs.stat(path.join(ccd, 'skills'));
    expect(skillsDirStat.mode & 0o777).toBe(0o755);

    await result.handle.kill();
    await result.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('skills dir stays 0755 when installedSkills is empty (Phase 0 default)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'skills-empty-1',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        installedSkills: [],
      },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null>;
    const ccd = parsed.CLAUDE_CONFIG_DIR as string;

    const skillsDirStat = await fs.stat(path.join(ccd, 'skills'));
    expect(skillsDirStat.mode & 0o777).toBe(0o755);

    await result.handle.kill();
    await result.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('overwrites an existing SKILL.md when the session reopens with different content', async () => {
    const ws = await mkWorkspace();
    // First session
    const h1 = await makeHarness();
    const ctx1 = h1.ctx();
    const r1 = await h1.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx1,
      {
        sessionId: 'skills-overwrite-1',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        installedSkills: [{ id: 'github', files: [{ path: 'SKILL.md', contents: 'version-A' }] }],
      },
    );
    const line1 = await readFirstStdoutLine(r1);
    const env1 = JSON.parse(line1) as Record<string, string | null>;
    const ccd1 = env1.CLAUDE_CONFIG_DIR as string;
    const content1 = await fs.readFile(path.join(ccd1, 'skills', 'github', 'SKILL.md'), 'utf-8');
    expect(content1).toBe('version-A');

    await r1.handle.kill();
    await r1.handle.exited;

    // Second session on same workspace with different content
    const h2 = await makeHarness();
    const ctx2 = h2.ctx();
    const r2 = await h2.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx2,
      {
        sessionId: 'skills-overwrite-2',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        installedSkills: [{ id: 'github', files: [{ path: 'SKILL.md', contents: 'version-B' }] }],
      },
    );
    const line2 = await readFirstStdoutLine(r2);
    const env2 = JSON.parse(line2) as Record<string, string | null>;
    const ccd2 = env2.CLAUDE_CONFIG_DIR as string;
    // ccd2 lives in the second session's own per-session socketDir — independent from ccd1.
    const content2 = await fs.readFile(path.join(ccd2, 'skills', 'github', 'SKILL.md'), 'utf-8');
    expect(content2).toBe('version-B');

    await r2.handle.kill();
    await r2.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('rejects an invalid skill id (e.g. ../escape) with PluginError(invalid-payload)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    let caught: unknown;
    try {
      await h.bus.call(
        'sandbox:open-session',
        ctx,
        {
          sessionId: 'skills-bad-id',
          workspaceRoot: ws,
          runnerBinary: ECHO_STUB,
          proxyConfig: TEST_PROXY_CONFIG,
          installedSkills: [{ id: '../escape', files: [{ path: 'SKILL.md', contents: 'x' }] }],
        },
      );
    } catch (err) {
      caught = err;
    }
    expectInvalidPayloadAt(caught, 'installedSkills.0.id');
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('rejects a single-dot bundle file path segment (e.g. scripts/./run.py)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    let caught: unknown;
    try {
      await h.bus.call('sandbox:open-session', ctx, {
        sessionId: 'skills-dot-seg',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        installedSkills: [
          {
            id: 'demo',
            files: [
              { path: 'SKILL.md', contents: '# x' },
              { path: 'scripts/./run.py', contents: 'x' },
            ],
          },
        ],
      });
    } catch (err) {
      caught = err;
    }
    expectInvalidPayloadAt(caught, 'installedSkills.0.files.1.path');
    await fs.rm(ws, { recursive: true, force: true });
  });

  // ---------------------------------------------------------------------
  // Phase B (capabilities.mcpServers) — per-skill `.mcp.json` materialization.
  //
  // The subprocess sandbox writes `.mcp.json` alongside `SKILL.md` when a
  // skill declares mcpServers. The runner-side has a structural twin in
  // @ax/agent-claude-sdk-runner/installed-skills.ts — but the subprocess
  // path is its own code branch (writes happen pre-spawn inside the host
  // process, not inside the runner) and needs its own regression net so
  // a runner-only fix can't silently fix-by-coincidence here.
  // ---------------------------------------------------------------------

  it('does NOT write .mcp.json when the skill has empty mcpServers (Phase B)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'mcp-empty-1',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        installedSkills: [
          {
            id: 'github',
            files: [{ path: 'SKILL.md', contents: '---\nname: github\n---\nbody' }],
            mcpServers: [],
          },
        ],
      },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null>;
    const ccd = parsed.CLAUDE_CONFIG_DIR as string;
    // SKILL.md is written, .mcp.json is not.
    await expect(
      fs.stat(path.join(ccd, 'skills', 'github', 'SKILL.md')),
    ).resolves.toBeDefined();
    await expect(
      fs.stat(path.join(ccd, 'skills', 'github', '.mcp.json')),
    ).rejects.toMatchObject({ code: 'ENOENT' });

    await result.handle.kill();
    await result.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('writes .mcp.json read-only (mode 0444) (Phase B)', async () => {
    // Same defense as SKILL.md: the runner's tool calls (bash/edit) must
    // not be able to rewrite `.mcp.json` mid-session. Parent dir chmod
    // 0555 covers create/delete; per-file 0444 covers overwrite-in-place.
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'mcp-mode-1',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        installedSkills: [
          {
            id: 'github',
            files: [{ path: 'SKILL.md', contents: '---\nname: github\n---\nbody' }],
            mcpServers: [
              {
                name: 'github',
                transport: 'http',
                url: 'https://mcp.example.com',
                allowedHosts: [],
                credentials: [],
              },
            ],
          },
        ],
      },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null>;
    const ccd = parsed.CLAUDE_CONFIG_DIR as string;
    const mcpJsonStat = await fs.stat(
      path.join(ccd, 'skills', 'github', '.mcp.json'),
    );
    expect(mcpJsonStat.mode & 0o777).toBe(0o444);

    await result.handle.kill();
    await result.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
  });

  // ---------------------------------------------------------------------
  // Transport-specific invariants on the wire schema (Phase B follow-up).
  //
  // McpServerSchema pins (http only):
  //   stdio → rejected (transport removed)
  //   http  → url required, command/args/env forbidden
  // These tests go through bus.call so the PluginError(invalid-payload)
  // code path is also exercised end-to-end at the sandbox boundary.
  // ---------------------------------------------------------------------

  it('rejects a stdio mcpServers entry (Phase B, transport removed)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    let caught: unknown;
    try {
      await h.bus.call('sandbox:open-session', ctx, {
        sessionId: 'mcp-stdio-rejected',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        installedSkills: [
          {
            id: 'github',
            files: [{ path: 'SKILL.md', contents: '---\nname: github\n---\nbody' }],
            mcpServers: [
              {
                name: 'github',
                transport: 'stdio',
                command: 'npx',
                allowedHosts: [],
                credentials: [],
              },
            ],
          },
        ],
      });
    } catch (err) {
      caught = err;
    }
    expectInvalidPayloadAt(caught, 'installedSkills.0.mcpServers.0.transport');
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('rejects an http mcpServers entry that is missing url (Phase B)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    let caught: unknown;
    try {
      await h.bus.call('sandbox:open-session', ctx, {
        sessionId: 'mcp-http-no-url',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        installedSkills: [
          {
            id: 'remote',
            files: [{ path: 'SKILL.md', contents: '---\nname: remote\n---\nbody' }],
            mcpServers: [
              {
                name: 'remote',
                transport: 'http',
                // url omitted
                allowedHosts: [],
                credentials: [],
              },
            ],
          },
        ],
      });
    } catch (err) {
      caught = err;
    }
    expectInvalidPayloadAt(caught, 'installedSkills.0.mcpServers.0.url');
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('rejects an http mcpServers entry that also sets command (Phase B, cross-contamination)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    let caught: unknown;
    try {
      await h.bus.call('sandbox:open-session', ctx, {
        sessionId: 'mcp-http-with-cmd',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        installedSkills: [
          {
            id: 'remote',
            files: [{ path: 'SKILL.md', contents: '---\nname: remote\n---\nbody' }],
            mcpServers: [
              {
                name: 'remote',
                transport: 'http',
                url: 'https://mcp.example.com',
                command: 'npx',
                allowedHosts: [],
                credentials: [],
              },
            ],
          },
        ],
      });
    } catch (err) {
      caught = err;
    }
    expectInvalidPayloadAt(caught, 'installedSkills.0.mcpServers.0.command');
    await fs.rm(ws, { recursive: true, force: true });
  });

  it('writes .mcp.json with http transport shape (Phase B)', async () => {
    const ws = await mkWorkspace();
    const h = await makeHarness();
    const ctx = h.ctx();
    const result = await h.bus.call<unknown, OpenSessionResult>(
      'sandbox:open-session',
      ctx,
      {
        sessionId: 'mcp-http-1',
        workspaceRoot: ws,
        runnerBinary: ECHO_STUB,
        proxyConfig: TEST_PROXY_CONFIG,
        installedSkills: [
          {
            id: 'remote',
            files: [{ path: 'SKILL.md', contents: '---\nname: remote\n---\nbody' }],
            mcpServers: [
              {
                name: 'remote',
                transport: 'http',
                url: 'https://mcp.example.com',
                headers: { 'X-API-Key': 'ax-cred:0123456789abcdef0123456789abcdef' },
                allowedHosts: [],
                credentials: [],
              },
            ],
          },
        ],
      },
    );
    const line = await readFirstStdoutLine(result);
    const parsed = JSON.parse(line) as Record<string, string | null>;
    const ccd = parsed.CLAUDE_CONFIG_DIR as string;
    const mcpJson = JSON.parse(
      await fs.readFile(
        path.join(ccd, 'skills', 'remote', '.mcp.json'),
        'utf8',
      ),
    ) as { mcpServers: Record<string, unknown> };
    expect(mcpJson.mcpServers.remote).toEqual({
      url: 'https://mcp.example.com',
      type: 'http',
      headers: { 'X-API-Key': 'ax-cred:0123456789abcdef0123456789abcdef' },
    });

    await result.handle.kill();
    await result.handle.exited;
    await fs.rm(ws, { recursive: true, force: true });
  });

  // TASK-894: a credential slot must never claim a name this sandbox stamps
  // itself. Fix a slot name that is NOT reserved, open the richest session the
  // suite can build (TCP and unix-socket proxy, credentialed skill wiring, an
  // owned session with a /files home) and require every other env name the
  // child sees to be reserved. The child's env is read whole, so the parent
  // allowlist (PATH/HOME/LANG/LC_ALL/TZ/NODE_OPTIONS) is covered too.
  describe('TASK-894 reserved credential env names', () => {
    const SLOT = 'LINEAR_API_KEY';
    const PH = 'ax-cred:' + '1'.repeat(32);
    const CA = '-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n';
    const OWNER = {
      userId: 'u-1',
      agentId: 'agt-1',
      agentConfig: {
        displayName: 'Test Agent',
        systemPromptAugment: '',
        allowedTools: [],
        mcpConfigIds: [],
        model: 'anthropic/claude-sonnet-4-7',
        runner: 'claude-sdk',
      },
    };

    async function envNames(
      proxyConfig: Record<string, unknown>,
    ): Promise<{ unreserved: string[]; all: string[] }> {
      const ws = await mkWorkspace();
      const filesRoot = await mkWorkspace();
      const h = await makeHarness(userFilesResolver(filesRoot));
      try {
        const result = await h.bus.call<unknown, OpenSessionResult>('sandbox:open-session', h.ctx(), {
          sessionId: 'reserved-names-1',
          workspaceRoot: ws,
          runnerBinary: ECHO_STUB,
          proxyConfig: { ...proxyConfig, caCertPem: CA, envMap: { [SLOT]: PH }, proxyAuthToken: 'a'.repeat(32) },
          installedSkills: [
            {
              id: 'credtest',
              files: [{ path: 'SKILL.md', contents: '---\nname: credtest\n---\nbody' }],
              allowedHosts: ['github.com'],
              credentials: [{ slot: SLOT, kind: 'api-key', placeholder: PH }],
            },
          ],
          owner: OWNER,
        });
        const parsed = JSON.parse(await readFirstStdoutLine(result)) as { ENV_NAMES: string[] };
        await result.handle.kill();
        await result.handle.exited;
        return {
          // macOS injects __CF_USER_TEXT_ENCODING into every exec'd process; the
          // sandbox does not stamp it, so it is not ours to reserve.
          unreserved: parsed.ENV_NAMES.filter(
            (n) => !n.startsWith('__CF_') && !isReservedCredentialEnvName(n),
          ),
          all: parsed.ENV_NAMES,
        };
      } finally {
        await h.close();
        await fs.rm(ws, { recursive: true, force: true });
        await fs.rm(filesRoot, { recursive: true, force: true });
      }
    }

    it('every env name the sandbox stamps itself is reserved (TCP proxy)', async () => {
      const { unreserved, all } = await envNames({ endpoint: 'http://127.0.0.1:54321' });
      expect(all).toContain('AX_USERFILES_ROOT');
      expect(all).toContain('GIT_CONFIG_KEY_1');
      expect(unreserved).toEqual([SLOT]);
    });

    it('every env name the sandbox stamps itself is reserved (unix-socket proxy)', async () => {
      const { unreserved, all } = await envNames({ unixSocketPath: '/var/run/ax/proxy.sock' });
      expect(all).toContain('AX_PROXY_UNIX_SOCKET');
      expect(unreserved).toEqual([SLOT]);
    });
  });

});
