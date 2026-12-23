import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isReservedCredentialEnvName, type ServiceDescriptorParsed } from '@ax/sandbox-protocol';
import { resolveConfig } from '../config.js';
import { buildPodSpec } from '../pod-spec.js';

const baseInput = {
  sessionId: 'sess',
  runnerBinary: '/opt/runner.js',
  authToken: 'tok',
  runnerEndpoint: 'http://ax-next-host.ax-next.svc.cluster.local:80',
};

const baseResolved = () =>
  resolveConfig({
    hostIpcUrl: 'http://ax-next-host.ax-next.svc.cluster.local:80',
  });

// TASK-1275 — buildPodSpec refuses a service whose image has no volume-folder
// list. For tests about something else: every image marks no folders.
const noImageVolumes = (services: ReadonlyArray<{ image: string }>) =>
  new Map(services.map((s) => [s.image, [] as string[]]));

describe('buildPodSpec', () => {
  it('emits the locked-down securityContext defaults', () => {
    const spec = buildPodSpec('pod-x', baseInput, baseResolved());
    const sc = (
      spec.spec as { containers: Array<{ securityContext: Record<string, unknown> }> }
    ).containers[0]!.securityContext;
    expect(sc).toMatchObject({
      runAsNonRoot: true,
      runAsUser: 1000,
      runAsGroup: 1000,
      allowPrivilegeEscalation: false,
      readOnlyRootFilesystem: true,
      capabilities: { drop: ['ALL'] },
    });
  });

  it('uses args (not command) so the image ENTRYPOINT stays PID 1', () => {
    // Regression: switching to `command` here replaces the image's
    // ENTRYPOINT (tini in container/agent/Dockerfile), so orphaned
    // grandchildren of the Claude SDK runner stop being reaped. Args
    // preserve the supervisor; this test pins that contract.
    const spec = buildPodSpec('pod-x', baseInput, baseResolved());
    const container = (
      spec.spec as {
        containers: Array<{ command?: string[]; args?: string[] }>;
      }
    ).containers[0]!;
    expect(container.command).toBeUndefined();
    expect(container.args).toEqual(['node', '/opt/runner.js']);
  });

  it('does not declare a containerPort (runner is purely an IPC client)', () => {
    const spec = buildPodSpec('pod-x', baseInput, baseResolved());
    const container = (
      spec.spec as {
        containers: Array<{ ports?: Array<{ containerPort: number }> }>;
      }
    ).containers[0]!;
    expect(container.ports).toBeUndefined();
  });

  it('stamps AX_RUNNER_ENDPOINT directly from input.runnerEndpoint', () => {
    const spec = buildPodSpec(
      'pod-x',
      {
        ...baseInput,
        runnerEndpoint: 'http://example-host.example.svc.cluster.local:8080',
      },
      baseResolved(),
    );
    const env = Object.fromEntries(
      (
        spec.spec as {
          containers: Array<{ env: Array<{ name: string; value: string }> }>;
        }
      ).containers[0]!.env.map((e) => [e.name, e.value]),
    );
    expect(env.AX_RUNNER_ENDPOINT).toBe(
      'http://example-host.example.svc.cluster.local:8080',
    );
  });

  it('respects activeDeadlineSeconds config (default 21600, override 600)', () => {
    const dflt = buildPodSpec('a', baseInput, baseResolved());
    expect((dflt.spec as { activeDeadlineSeconds: number }).activeDeadlineSeconds).toBe(
      21600,
    );
    const custom = buildPodSpec(
      'b',
      baseInput,
      resolveConfig({
        hostIpcUrl: 'http://ax-next-host.ax-next.svc.cluster.local:80',
        activeDeadlineSeconds: 600,
      }),
    );
    expect(
      (custom.spec as { activeDeadlineSeconds: number }).activeDeadlineSeconds,
    ).toBe(600);
  });

  it('omits runtimeClassName when configured to empty string (gVisor opt-out)', () => {
    const spec = buildPodSpec(
      'c',
      baseInput,
      resolveConfig({
        hostIpcUrl: 'http://ax-next-host.ax-next.svc.cluster.local:80',
        runtimeClassName: '',
      }),
    );
    expect(
      (spec.spec as { runtimeClassName?: string }).runtimeClassName,
    ).toBeUndefined();
  });

  it('threads imagePullSecrets through when provided', () => {
    const spec = buildPodSpec(
      'd',
      baseInput,
      resolveConfig({
        hostIpcUrl: 'http://ax-next-host.ax-next.svc.cluster.local:80',
        imagePullSecrets: ['regcred-1', 'regcred-2'],
      }),
    );
    expect(
      (spec.spec as { imagePullSecrets?: Array<{ name: string }> }).imagePullSecrets,
    ).toEqual([{ name: 'regcred-1' }, { name: 'regcred-2' }]);
  });

  it('omits imagePullSecrets when not configured', () => {
    const spec = buildPodSpec('e', baseInput, baseResolved());
    expect(
      (spec.spec as { imagePullSecrets?: unknown }).imagePullSecrets,
    ).toBeUndefined();
  });

  it('labels the pod with sessionId for kubectl filtering', () => {
    const spec = buildPodSpec('f', baseInput, baseResolved());
    expect(spec.metadata.labels['ax.io/session-id']).toBe('sess');
    expect(spec.metadata.labels['app.kubernetes.io/component']).toBe(
      'ax-next-runner',
    );
    // ax.io/plane: execution is the selector both NetworkPolicies key
    // off (host ingress allow + runner egress restrict). Without it the
    // entire k8s network perimeter is a no-op for runner pods.
    expect(spec.metadata.labels['ax.io/plane']).toBe('execution');
  });

  it('sanitizes the session-id label for k8s constraints (regression for #83)', () => {
    // Callers may supply session IDs containing paths. `/` is invalid in labels,
    // and these strings routinely blow the 63-byte cap. Before #83's
    // fix, pod create failed 422. The original sessionId must still
    // land in AX_SESSION_ID — only the label surface gets sanitized.
    const longSessionId =
      'session-agt_RpigE1XjEzmgwGHB34QcHA-path/with/slashes/and/a/longer/session-identity';
    expect(Buffer.byteLength(longSessionId, 'utf8')).toBeGreaterThan(63);
    const spec = buildPodSpec(
      'pod-x',
      { ...baseInput, sessionId: longSessionId },
      baseResolved(),
    );
    const label = spec.metadata.labels['ax.io/session-id'];
    expect(label).toBeDefined();
    // Constraint 1: ≤ 63 bytes.
    expect(Buffer.byteLength(label!, 'utf8')).toBeLessThanOrEqual(63);
    // Constraint 2: matches the k8s label-value regex.
    expect(label).toMatch(/^(([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9])?$/);
    // Constraint 3: no `/` chars (the original failure mode).
    expect(label).not.toContain('/');
    // The AX_SESSION_ID env keeps the FULL original sessionId — runner
    // identity, transcript correlation, and logs all key off that value
    // and must not see the truncated/sanitized form.
    const env = (
      spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
    ).containers[0]!.env;
    const sid = env.find((e) => e.name === 'AX_SESSION_ID')?.value;
    expect(sid).toBe(longSessionId);
  });

  it('sanitization is deterministic and collision-resistant on long inputs', () => {
    // Two sessionIds that share a long prefix but differ in the tail
    // get DIFFERENT labels. Without a hash suffix, naive truncation
    // would collide here and the same label would attach to pods from
    // distinct sessions.
    const prefix = 'session-agt_RpigE1XjEzmgwGHB34QcHA-path/with/a/long/shared/session-identity-prefix';
    const sessionA = `${prefix}-A`;
    const sessionB = `${prefix}-B`;
    expect(Buffer.byteLength(prefix, 'utf8')).toBeGreaterThan(63);
    expect(Buffer.byteLength(sessionA, 'utf8')).toBeGreaterThan(63);
    expect(Buffer.byteLength(sessionB, 'utf8')).toBeGreaterThan(63);
    expect(sessionA.slice(0, 63)).toBe(sessionB.slice(0, 63));
    const a = buildPodSpec(
      'pa',
      { ...baseInput, sessionId: sessionA },
      baseResolved(),
    );
    const b = buildPodSpec(
      'pb',
      { ...baseInput, sessionId: sessionB },
      baseResolved(),
    );
    const labelA = a.metadata.labels['ax.io/session-id'];
    const labelB = b.metadata.labels['ax.io/session-id'];
    expect(labelA).not.toBe(labelB);
    // Deterministic: rebuilding the same sessionId gives the same label.
    const aAgain = buildPodSpec(
      'pa2',
      { ...baseInput, sessionId: sessionA },
      baseResolved(),
    );
    expect(aAgain.metadata.labels['ax.io/session-id']).toBe(labelA);
  });

  it('leaves short, already-valid sessionIds untouched', () => {
    // The common case (UUIDs, short ids) must round-trip through
    // sanitizeLabel without modification.
    const spec = buildPodSpec(
      'p',
      { ...baseInput, sessionId: 'session-01HW1ZA9TQK4N6B8X9V2YZ' },
      baseResolved(),
    );
    expect(spec.metadata.labels['ax.io/session-id']).toBe(
      'session-01HW1ZA9TQK4N6B8X9V2YZ',
    );
  });

  it('falls back to sha256 prefix when sanitization leaves no alphanumerics', () => {
    // Defensive: a sessionId of all-non-alphanumerics would slugify to a
    // string that fails the k8s `[A-Za-z0-9]` start/end constraint. The
    // helper returns a sha256[:16] in that case so the label is still
    // valid and deterministic (instead of empty, which the API rejects).
    const spec = buildPodSpec(
      'p1',
      { ...baseInput, sessionId: '/////' },
      baseResolved(),
    );
    const label = spec.metadata.labels['ax.io/session-id'];
    expect(label).toBe(createHash('sha256').update('/////').digest('hex').slice(0, 16));
    expect(label).toMatch(/^[a-f0-9]{16}$/);
    expect(label).toMatch(/^(([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9])?$/);
  });

  it('passes through inputs exactly at the 63-byte cap, hashes one byte over', () => {
    // Boundary check: 63 alphanumerics round-trips verbatim; 64 forces
    // the truncate+hash branch. Without this, an off-by-one in
    // K8S_LABEL_MAX_BYTES would only surface in production.
    const sixtyThree = 'a'.repeat(63);
    const sixtyFour = 'a'.repeat(64);
    const fits = buildPodSpec(
      'pcap',
      { ...baseInput, sessionId: sixtyThree },
      baseResolved(),
    );
    expect(fits.metadata.labels['ax.io/session-id']).toBe(sixtyThree);

    const over = buildPodSpec(
      'pover',
      { ...baseInput, sessionId: sixtyFour },
      baseResolved(),
    );
    const overLabel = over.metadata.labels['ax.io/session-id'];
    expect(Buffer.byteLength(overLabel!, 'utf8')).toBeLessThanOrEqual(63);
    expect(overLabel).toMatch(/^a{54}-[a-f0-9]{8}$/);
    expect(overLabel).toBe(`${'a'.repeat(54)}-${createHash('sha256').update(sixtyFour).digest('hex').slice(0, 8)}`);
  });

  it.each([
    ['long slash padding', `${'/'.repeat(100_000)}A/B${'/'.repeat(100_000)}`, 'A-B'],
    ['long punctuation padding', `${'._-!'.repeat(25_000)}A._-B${'._-!'.repeat(25_000)}`, 'A._-B'],
    ['non-ASCII padding and interior', `${'é😀'.repeat(25_000)}Aé😀B${'é😀'.repeat(25_000)}`, 'A---B'],
    ['all invalid slashes', '/'.repeat(100_000), null],
    ['all invalid punctuation', '._-!'.repeat(25_000), null],
    ['all invalid non-ASCII', 'é😀'.repeat(25_000), null],
    ['empty input', '', null],
  ])('bounds the actual pod label for %s and preserves runner identity', (_name, sessionId, head) => {
    const spec = buildPodSpec('adversarial', { ...baseInput, sessionId }, baseResolved());
    const label = spec.metadata.labels['ax.io/session-id'];
    const digest = createHash('sha256').update(sessionId).digest('hex');
    const expected = head === null ? digest.slice(0, 16) : head;
    expect(label).toBe(expected);
    expect(Buffer.byteLength(label!, 'utf8')).toBeLessThanOrEqual(63);
    expect(label).toMatch(/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/);
    expect(buildPodSpec('again', { ...baseInput, sessionId }, baseResolved()).metadata.labels['ax.io/session-id']).toBe(label);
    const env = (spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }).containers[0]!.env;
    expect(env.find((entry) => entry.name === 'AX_SESSION_ID')?.value).toBe(sessionId);
  });

  it('trims punctuation from the bounded truncated head before the SHA-256 suffix', () => {
    const sessionId = `A${'._/'.repeat(30)}B`;
    const spec = buildPodSpec('head-trim', { ...baseInput, sessionId }, baseResolved());
    expect(spec.metadata.labels['ax.io/session-id']).toBe(`A-${createHash('sha256').update(sessionId).digest('hex').slice(0, 8)}`);
  });

  it('distinguishes all-invalid IDs and long IDs with the same sanitized prefix', () => {
    const inputs = ['/////', '!!!!!', `${'A'.repeat(80)}/tail`, `${'A'.repeat(80)}!tail`];
    const labels = inputs.map((sessionId) => buildPodSpec('distinct', { ...baseInput, sessionId }, baseResolved()).metadata.labels['ax.io/session-id']);
    expect(new Set(labels).size).toBe(inputs.length);
  });

  it('mounts no /agent or /ephemeral and caps the disk /tmp at 10Gi', () => {
    // TASK-995: the git working tree is gone, and the separate scratch tier
    // merged into /tmp. /tmp now holds uploads, SDK transcripts, tool
    // caches, venvs and clones, so it gets a size limit: a runaway agent
    // gets its own pod evicted instead of filling the node's disk. It stays
    // on disk (no `medium`), because tmpfs counts against the pod's memory.
    const spec = buildPodSpec('h', baseInput, baseResolved());
    const podSpec = spec.spec as {
      containers: Array<{ volumeMounts: Array<{ name: string; mountPath: string }> }>;
      volumes: Array<{ name: string; emptyDir?: { medium?: string; sizeLimit?: string } }>;
    };
    const names = podSpec.volumes.map((v) => v.name);
    expect(names).not.toContain('agent');
    expect(names).not.toContain('ephemeral');
    const tmp = podSpec.volumes.find((v) => v.name === 'tmp');
    expect(tmp?.emptyDir?.sizeLimit).toBe('10Gi');
    expect(tmp?.emptyDir?.medium).toBeUndefined();
    // Everything the runner can write, exactly, for a pod with no resolver
    // mounts, services or proxy socket: the disk /tmp and the tmpfs HOME. A
    // new writable mount has to change this list on purpose.
    expect(podSpec.containers[0]!.volumeMounts).toEqual([
      { name: 'tmp', mountPath: '/tmp' },
      { name: 'home', mountPath: '/home/runner' },
    ]);
    expect(podSpec.volumes).toEqual([
      { name: 'tmp', emptyDir: { sizeLimit: '10Gi' } },
      { name: 'home', emptyDir: { medium: 'Memory' } },
    ]);
  });

  it('stamps AX_EPHEMERAL_ROOT=/tmp and no workspace root', () => {
    // The runner requires AX_EPHEMERAL_ROOT and keeps all session scratch
    // under it, so it must name the disk /tmp mount above. Every AX_ control
    // variable a base pod carries is listed: the host's own cwd
    // (OpenSessionInput.workspaceRoot) never reaches the pod, and no git
    // working tree is named any more.
    const spec = buildPodSpec('e', baseInput, baseResolved());
    const env = (
      spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
    ).containers[0]!.env;
    expect(env.find((e) => e.name === 'AX_EPHEMERAL_ROOT')?.value).toBe('/tmp');
    expect(env.map((e) => e.name).filter((n) => n.startsWith('AX_')).sort()).toEqual([
      'AX_AUTH_TOKEN',
      'AX_EPHEMERAL_ROOT',
      'AX_RUNNER_BINARY',
      'AX_RUNNER_ENDPOINT',
      'AX_SESSION_ID',
      'AX_TRANSCRIPTS_ROOT',
    ]);
  });

  it('stamps AX_TRANSCRIPTS_ROOT=/tmp/transcripts on the pod-private disk /tmp', () => {
    // TASK-994: the claude-sdk runner keeps the SDK's transcript working copy
    // under AX_TRANSCRIPTS_ROOT. It must sit on a disk emptyDir: the tmpfs HOME
    // (`medium: Memory`) counts against the pod's memory limit. Resolve the
    // mount that actually holds the path (the deepest one), so a later mount
    // at /tmp/transcripts, or a /tmp moved to tmpfs, turns this red.
    const spec = buildPodSpec('t', baseInput, baseResolved());
    const podSpec = spec.spec as {
      containers: Array<{
        env: Array<{ name: string; value: string }>;
        volumeMounts: Array<{ name: string; mountPath: string }>;
      }>;
      volumes: Array<{ name: string; emptyDir?: { medium?: string } }>;
    };
    const runner = podSpec.containers[0]!;
    const root = runner.env.find((e) => e.name === 'AX_TRANSCRIPTS_ROOT')?.value;
    expect(root).toBe('/tmp/transcripts');
    const holder = runner.volumeMounts
      .filter((m) => root === m.mountPath || root!.startsWith(`${m.mountPath}/`))
      .sort((a, b) => b.mountPath.length - a.mountPath.length)[0];
    expect(holder?.mountPath).toBe('/tmp');
    const volume = podSpec.volumes.find((v) => v.name === holder!.name);
    expect(volume?.emptyDir).toBeDefined();
    expect(volume!.emptyDir!.medium).toBeUndefined();
  });

  it('carries paranoid git env on the runner container', () => {
    // git ships in the runner image for the agent's own work (clones, local
    // repos). These env vars are its locked-down rails (SECURITY.md): no
    // system or user-global config, no interactive credential prompt, and a
    // fixed author/committer, which is also what lets `git commit` work at
    // all with the global config pointed at /dev/null.
    const spec = buildPodSpec('g', baseInput, baseResolved());
    const env = (
      spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
    ).containers[0]!.env;
    const byName = (n: string) => env.find((e) => e.name === n)?.value;

    expect(byName('GIT_CONFIG_NOSYSTEM')).toBe('1');
    expect(byName('GIT_CONFIG_GLOBAL')).toBe('/dev/null');
    expect(byName('GIT_TERMINAL_PROMPT')).toBe('0');
    // HOME is now /home/runner (a writable emptyDir Memory mount) per
    // I-P0-3 — see the skill-install Phase 0 describe block below for
    // the rationale and the volume/mount/env-stamp assertions.
    expect(byName('HOME')).toBe('/home/runner');
    expect(byName('GIT_AUTHOR_NAME')).toBe('ax-runner');
    expect(byName('GIT_AUTHOR_EMAIL')).toBe('ax-runner@example.com');
    expect(byName('GIT_COMMITTER_NAME')).toBe('ax-runner');
    expect(byName('GIT_COMMITTER_EMAIL')).toBe('ax-runner@example.com');
  });

  // Phase 1a — credential-proxy cross-pod reach (k8s side).
  describe('proxyConfig wiring', () => {
    const proxyInput = {
      ...baseInput,
      proxyConfig: {
        unixSocketPath: '/var/run/ax/proxy.sock',
        proxyAuthToken: 'f'.repeat(32),
        caCertPem: '-----BEGIN CERTIFICATE-----\nfake\n-----END CERTIFICATE-----\n',
        envMap: {
          ANTHROPIC_API_KEY: 'ax-cred:00000000000000000000000000000000',
        },
      },
    };

    it('stamps AX_PROXY_UNIX_SOCKET, NODE_EXTRA_CA_CERTS, SSL_CERT_FILE, and the placeholder envMap when proxyConfig is present', () => {
      // Without these env vars the runner exits at boot with "missing
      // required env: AX_PROXY_ENDPOINT or AX_PROXY_UNIX_SOCKET" — which
      // is exactly how the kind goldenpath broke before this wiring.
      const spec = buildPodSpec('p', proxyInput, baseResolved());
      const env = (
        spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
      ).containers[0]!.env;
      const byName = (n: string) => env.find((e) => e.name === n)?.value;
      expect(byName('AX_PROXY_UNIX_SOCKET')).toBe('/var/run/ax/proxy.sock');
      expect(byName('NODE_EXTRA_CA_CERTS')).toBe('/var/run/ax/proxy-ca/ca.crt');
      expect(byName('SSL_CERT_FILE')).toBe('/var/run/ax/proxy-ca/ca.crt');
      expect(byName('ANTHROPIC_API_KEY')).toBe(
        'ax-cred:00000000000000000000000000000000',
      );
    });

    it('stamps AX_PROXY_TOKEN on the pod env when proxyConfig carries a token (TASK-52)', () => {
      const spec = buildPodSpec(
        'p',
        {
          ...proxyInput,
          proxyConfig: { ...proxyInput.proxyConfig, proxyAuthToken: 'b'.repeat(32) },
        },
        baseResolved(),
      );
      const env = (
        spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
      ).containers[0]!.env;
      const byName = (n: string) => env.find((e) => e.name === n)?.value;
      expect(byName('AX_PROXY_TOKEN')).toBe('b'.repeat(32));
    });

    it('stamps GIT_SSL_CAINFO at the proxy CA path so git trusts the MITM cert (TASK-12)', () => {
      // TASK-12 regression: NODE_EXTRA_CA_CERTS / SSL_CERT_FILE only steer
      // Node's TLS (the SDK's undici fetch). The `git` binary the Bash tool
      // spawns is libcurl/OpenSSL-backed and reads NEITHER of those — it
      // verifies the proxy's MITM cert against GIT_SSL_CAINFO (or
      // http.sslCAInfo config). Without this stamp, `git clone` over the
      // credential proxy dies with `SSL certificate problem: unable to get
      // local issuer certificate`, which is exactly the CLI-1 walk-fail.
      const spec = buildPodSpec('p', proxyInput, baseResolved());
      const env = (
        spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
      ).containers[0]!.env;
      const byName = (n: string) => env.find((e) => e.name === n)?.value;
      expect(byName('GIT_SSL_CAINFO')).toBe('/var/run/ax/proxy-ca/ca.crt');
    });

    it('does NOT stamp GIT_SSL_CAINFO when proxyConfig is absent (no MITM, no extra CA)', () => {
      // Without the proxy there is no MITM cert to trust, and pinning a CA
      // path that doesn't exist would break every HTTPS call git makes with
      // its own trust store. Only stamp when the proxy is on.
      const spec = buildPodSpec('p', baseInput, baseResolved());
      const env = (
        spec.spec as { containers: Array<{ env: Array<{ name: string }> }> }
      ).containers[0]!.env;
      expect(env.find((e) => e.name === 'GIT_SSL_CAINFO')).toBeUndefined();
    });

    it('stamps DENO_CERT at the proxy CA path so Deno-compiled CLIs trust the MITM cert (TASK-62)', () => {
      // TASK-62 regression: Deno-compiled CLIs (e.g. `npx @schpet/linear-cli`)
      // use rustls with a bundled Mozilla root store and ignore BOTH
      // NODE_EXTRA_CA_CERTS and SSL_CERT_FILE. Only DENO_CERT (a PEM path added
      // to Deno's trust anchors) makes them accept the proxy's MITM leaf cert.
      // Without this stamp the binary's HTTPS call dies with
      // `invalid peer certificate: UnknownIssuer` — the "TLS certificate issue"
      // the agent surfaced when running the linear-cli skill.
      const spec = buildPodSpec('p', proxyInput, baseResolved());
      const env = (
        spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
      ).containers[0]!.env;
      const byName = (n: string) => env.find((e) => e.name === n)?.value;
      expect(byName('DENO_CERT')).toBe('/var/run/ax/proxy-ca/ca.crt');
    });

    it('does NOT stamp DENO_CERT when proxyConfig is absent (no MITM, no extra CA)', () => {
      const spec = buildPodSpec('p', baseInput, baseResolved());
      const env = (
        spec.spec as { containers: Array<{ env: Array<{ name: string }> }> }
      ).containers[0]!.env;
      expect(env.find((e) => e.name === 'DENO_CERT')).toBeUndefined();
    });

    it('mounts the proxy socket dir at /var/run/ax via hostPath when proxySocketHostPath is set', () => {
      // The mount is what makes the host pod's Unix socket reachable
      // from the runner pod — without it, the env stamps point at a
      // path that doesn't exist inside the runner.
      const cfg = resolveConfig({
        hostIpcUrl: 'http://test-host:8080',
        proxySocketHostPath: '/var/lib/ax-next-proxy',
      });
      const spec = buildPodSpec('p', proxyInput, cfg);
      const containers = (
        spec.spec as {
          containers: Array<{
            volumeMounts: Array<{ name: string; mountPath: string; readOnly?: boolean }>;
          }>;
          volumes: Array<{ name: string; hostPath?: { path: string; type: string } }>;
        }
      );
      const mount = containers.containers[0]!.volumeMounts.find(
        (m) => m.name === 'proxy-socket',
      );
      // RW (no readOnly): connect(2) to a Unix socket needs write
      // access — a read-only mount silently blocks the runner-side
      // bridge dial. See pod-spec.ts comment for the trade-off.
      expect(mount).toEqual({
        name: 'proxy-socket',
        mountPath: '/var/run/ax',
      });
      const vol = (spec.spec as {
        volumes: Array<{ name: string; hostPath?: { path: string; type: string } }>;
      }).volumes.find((v) => v.name === 'proxy-socket');
      expect(vol?.hostPath).toEqual({
        path: '/var/lib/ax-next-proxy',
        type: 'DirectoryOrCreate',
      });
    });

    it('skips both the mount and the env when proxyConfig is absent (legacy posture)', () => {
      // When @ax/credential-proxy isn't loaded (synthetic preset, tests),
      // the orchestrator never calls proxy:open-session and never threads
      // proxyConfig through. Pod-spec must NOT add the env stamps in
      // that case — they'd point at paths that don't exist.
      const spec = buildPodSpec('p', baseInput, baseResolved());
      const env = (
        spec.spec as { containers: Array<{ env: Array<{ name: string }> }> }
      ).containers[0]!.env;
      expect(env.find((e) => e.name === 'AX_PROXY_UNIX_SOCKET')).toBeUndefined();
      expect(env.find((e) => e.name === 'NODE_EXTRA_CA_CERTS')).toBeUndefined();
      const vols = (spec.spec as { volumes: Array<{ name: string }> }).volumes;
      expect(vols.find((v) => v.name === 'proxy-socket')).toBeUndefined();
    });

    // TASK-149: TCP mode (production gVisor — GKE Sandbox bans hostPath).
    // The proxy is reached over a cluster Service URL; the MITM CA is
    // delivered as an env var the runner writes to a tmpfs path at boot.
    describe('TCP mode (config.proxyEndpoint set, no hostPath)', () => {
      const tcpResolved = () =>
        resolveConfig({
          hostIpcUrl: 'http://test-host:8080',
          proxyEndpoint: 'http://ax-next-proxy.ax-next.svc.cluster.local:8888',
        });
      const TCP_CA_PATH = '/home/runner/.ax/proxy-ca/ca.crt';
      const tcpProxyInput = {
        ...baseInput,
        proxyConfig: {
          endpoint: 'http://ax-next-proxy.ax-next.svc.cluster.local:8888',
          proxyAuthToken: 'f'.repeat(32),
          caCertPem:
            '-----BEGIN CERTIFICATE-----\ntcp-ca\n-----END CERTIFICATE-----\n',
          envMap: {
            ANTHROPIC_API_KEY: 'ax-cred:11111111111111111111111111111111',
          },
        },
      };

      it('has NO proxy-socket volume or mount in TCP mode', () => {
        const spec = buildPodSpec('p', tcpProxyInput, tcpResolved());
        const s = spec.spec as {
          containers: Array<{ volumeMounts: Array<{ name: string }> }>;
          volumes: Array<{ name: string }>;
        };
        expect(
          s.containers[0]!.volumeMounts.find((m) => m.name === 'proxy-socket'),
        ).toBeUndefined();
        expect(s.volumes.find((v) => v.name === 'proxy-socket')).toBeUndefined();
      });

      it('stamps AX_PROXY_ENDPOINT + HTTPS_PROXY from the per-session endpoint', () => {
        const spec = buildPodSpec('p', tcpProxyInput, tcpResolved());
        const env = (
          spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
        ).containers[0]!.env;
        const byName = (n: string) => env.find((e) => e.name === n)?.value;
        expect(byName('AX_PROXY_ENDPOINT')).toBe(
          'http://ax-next-proxy.ax-next.svc.cluster.local:8888',
        );
        expect(byName('HTTPS_PROXY')).toBe(
          'http://ax-next-proxy.ax-next.svc.cluster.local:8888',
        );
        expect(byName('HTTP_PROXY')).toBe(
          'http://ax-next-proxy.ax-next.svc.cluster.local:8888',
        );
        // Unix socket var must NOT be set in TCP mode.
        expect(env.find((e) => e.name === 'AX_PROXY_UNIX_SOCKET')).toBeUndefined();
      });

      it('stamps AX_PROXY_CA_PEM with the cert PEM (no shared dir to mount it)', () => {
        const spec = buildPodSpec('p', tcpProxyInput, tcpResolved());
        const env = (
          spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
        ).containers[0]!.env;
        const byName = (n: string) => env.find((e) => e.name === n)?.value;
        expect(byName('AX_PROXY_CA_PEM')).toBe(
          '-----BEGIN CERTIFICATE-----\ntcp-ca\n-----END CERTIFICATE-----\n',
        );
      });

      it('points all four cert env vars at the tmpfs CA path the runner writes', () => {
        const spec = buildPodSpec('p', tcpProxyInput, tcpResolved());
        const env = (
          spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
        ).containers[0]!.env;
        const byName = (n: string) => env.find((e) => e.name === n)?.value;
        expect(byName('NODE_EXTRA_CA_CERTS')).toBe(TCP_CA_PATH);
        expect(byName('SSL_CERT_FILE')).toBe(TCP_CA_PATH);
        expect(byName('GIT_SSL_CAINFO')).toBe(TCP_CA_PATH);
        expect(byName('DENO_CERT')).toBe(TCP_CA_PATH);
      });

      it('proxy CONTROL env wins over a colliding credential slot in envMap (codex P2)', () => {
        // Regression: a skill/connector could declare a credential slot NAMED
        // AX_PROXY_CA_PEM, whose ax-cred:<hex> placeholder lands LAST in the env
        // array (kubelet takes the last duplicate) and shadows the real PEM —
        // the runner would then write `ax-cred:...` as the CA file and every
        // proxied TLS call would fail. The control var must win.
        const collide = {
          ...tcpProxyInput,
          proxyConfig: {
            ...tcpProxyInput.proxyConfig,
            envMap: {
              ANTHROPIC_API_KEY: 'ax-cred:22222222222222222222222222222222',
              AX_PROXY_CA_PEM: 'ax-cred:33333333333333333333333333333333',
              AX_PROXY_ENDPOINT: 'ax-cred:44444444444444444444444444444444',
            },
          },
        };
        const spec = buildPodSpec('p', collide, tcpResolved());
        const env = (
          spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
        ).containers[0]!.env;
        // Exactly one AX_PROXY_CA_PEM, carrying the real PEM (not the placeholder).
        const caPemEntries = env.filter((e) => e.name === 'AX_PROXY_CA_PEM');
        expect(caPemEntries).toHaveLength(1);
        expect(caPemEntries[0]!.value).toBe(
          '-----BEGIN CERTIFICATE-----\ntcp-ca\n-----END CERTIFICATE-----\n',
        );
        // The non-colliding placeholder still rides through.
        expect(env.find((e) => e.name === 'ANTHROPIC_API_KEY')?.value).toBe(
          'ax-cred:22222222222222222222222222222222',
        );
        // AX_PROXY_ENDPOINT also stays the real endpoint, single entry.
        const endpointEntries = env.filter((e) => e.name === 'AX_PROXY_ENDPOINT');
        expect(endpointEntries).toHaveLength(1);
        expect(endpointEntries[0]!.value).toBe(
          'http://ax-next-proxy.ax-next.svc.cluster.local:8888',
        );
      });

      it('treats a per-session TCP endpoint as TCP mode EVEN when config.proxyEndpoint is unset (codex P2a)', () => {
        // Regression: the CA-delivery decision must follow what the runner
        // ACTUALLY gets — a TCP endpoint with no hostPath mount — not a second
        // config knob (config.proxyEndpoint) a programmatic caller might forget
        // to set in lockstep. With pc.endpoint set and no hostPath, the runner
        // has no mounted cert, so AX_PROXY_CA_PEM + the tmpfs cert path MUST be
        // stamped regardless of config.proxyEndpoint.
        const cfgNoEndpoint = resolveConfig({ hostIpcUrl: 'http://test-host:8080' });
        expect(cfgNoEndpoint.proxyEndpoint).toBe('');
        const spec = buildPodSpec('p', tcpProxyInput, cfgNoEndpoint);
        const env = (
          spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
        ).containers[0]!.env;
        const byName = (n: string) => env.find((e) => e.name === n)?.value;
        expect(byName('AX_PROXY_CA_PEM')).toBe(
          '-----BEGIN CERTIFICATE-----\ntcp-ca\n-----END CERTIFICATE-----\n',
        );
        expect(byName('NODE_EXTRA_CA_CERTS')).toBe(TCP_CA_PATH);
      });
    });

    it('does NOT stamp AX_PROXY_CA_PEM in hostPath mode (cert is mounted)', () => {
      // Regression guard: AX_PROXY_CA_PEM is a TCP-only signal. In hostPath
      // mode the cert is mounted at /var/run/ax/proxy-ca/ca.crt — stamping
      // the PEM env too would make the runner needlessly re-write a file
      // that already exists.
      const cfg = resolveConfig({
        hostIpcUrl: 'http://test-host:8080',
        proxySocketHostPath: '/var/lib/ax-next-proxy',
      });
      const spec = buildPodSpec('p', proxyInput, cfg);
      const env = (
        spec.spec as { containers: Array<{ env: Array<{ name: string }> }> }
      ).containers[0]!.env;
      expect(env.find((e) => e.name === 'AX_PROXY_CA_PEM')).toBeUndefined();
    });
  });

  // Phase 0 of skill-install: HOME + CLAUDE_CONFIG_DIR + init-container
  // skills scaffold (I-P0-3/4). K8s sibling of the sandbox-subprocess
  // fix in 87a8c2c8 + 5b3d1828.
  describe('skill-install Phase 0 (HOME + skills scaffold)', () => {
    it('mounts an emptyDir at /home/runner with HOME pointing at it', () => {
      // The SDK's `'user'` setting source walks `$HOME/.claude/skills/`. We
      // can't let it land on the host node's /root or whatever the image
      // ships — that's a per-pod tmpfs (Memory) so it's ephemeral, isolated
      // per session, and writable despite the rest of rootfs being RO.
      const spec = buildPodSpec('pod-home', baseInput, baseResolved());
      const podSpec = spec.spec as {
        containers: Array<{
          env: Array<{ name: string; value: string }>;
          volumeMounts: Array<{ name: string; mountPath: string }>;
        }>;
        volumes: Array<{ name: string; emptyDir?: { medium?: string } }>;
      };
      const homeVolume = podSpec.volumes.find((v) => v.name === 'home');
      expect(homeVolume).toBeDefined();
      expect(homeVolume!.emptyDir).toEqual({ medium: 'Memory' });

      const main = podSpec.containers[0]!;
      const homeMount = main.volumeMounts.find((m) => m.mountPath === '/home/runner');
      expect(homeMount?.name).toBe('home');

      const homeEnv = main.env.find((e) => e.name === 'HOME');
      expect(homeEnv?.value).toBe('/home/runner');
    });

    it('sets CLAUDE_CONFIG_DIR to /home/runner/.ax/session', () => {
      // The SDK's `'user'` setting source reads $CLAUDE_CONFIG_DIR (installed
      // skills under skills/, settings, session state). Point it at the
      // per-session tmpfs HOME, outside the agent's /files, so Phase 1 (skill
      // materialization) writes there and nothing the agent writes loads.
      const spec = buildPodSpec('pod-ccd', baseInput, baseResolved());
      const env = (
        spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
      ).containers[0]!.env;
      const ccd = env.find((e) => e.name === 'CLAUDE_CONFIG_DIR');
      expect(ccd?.value).toBe('/home/runner/.ax/session');
    });

    it('includes an init container that scaffolds the user-source skills dir', () => {
      // The init container creates the empty $CLAUDE_CONFIG_DIR/skills dir
      // the SDK's `'user'` source walks at startup. It needs the tmpfs HOME
      // and nothing else: the agent's /files and the scratch /tmp are the
      // agent's to write, not a setup step's.
      const spec = buildPodSpec('pod-init', baseInput, baseResolved());
      const init = (
        spec.spec as {
          initContainers?: Array<{
            name: string;
            command?: string[];
            args?: string[];
            volumeMounts?: Array<{ name: string; mountPath: string }>;
          }>;
        }
      ).initContainers ?? [];
      const scaffold = init.find((c) => c.name === 'sdk-scaffold');
      expect(scaffold).toBeDefined();

      // Only the tmpfs HOME: the scaffold step has no business in the agent's
      // files or the scratch root (capabilities minimized, I5).
      expect(scaffold!.volumeMounts).toEqual([{ name: 'home', mountPath: '/home/runner' }]);

      const cmdJoined = (scaffold!.command ?? []).concat(scaffold!.args ?? []).join(' ');
      expect(cmdJoined).toContain('/home/runner/.ax/session/skills');
    });

    it('init container runs as the same non-root user as the main container', () => {
      // Init containers run BEFORE the main container with their own
      // security context. If we don't pin them to the same uid + locked
      // down caps, an attacker who breaks into the init step (e.g. via
      // a future image-supply-chain compromise) escalates beyond what
      // the main container can do. Match the main container exactly.
      const spec = buildPodSpec('pod-sec', baseInput, baseResolved());
      const podSpec = spec.spec as {
        containers: Array<{ securityContext: Record<string, unknown> }>;
        initContainers: Array<{ name: string; securityContext: Record<string, unknown> }>;
      };
      const main = podSpec.containers[0]!;
      const init = podSpec.initContainers.find((c) => c.name === 'sdk-scaffold')!;
      expect(init.securityContext).toMatchObject({
        runAsNonRoot: true,
        runAsUser: main.securityContext.runAsUser,
        runAsGroup: main.securityContext.runAsGroup,
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: true,
        capabilities: { drop: ['ALL'] },
      });
    });

    it('init container uses the same image as the main runner container', () => {
      // Same-image saves a second image pull on cold starts (the runner
      // image is already cached when the init step runs). Introducing a
      // separate busybox dep would also widen the supply-chain surface
      // for what is effectively a few `mkdir`/`ln` calls.
      const cfg = resolveConfig({
        hostIpcUrl: 'http://test:80',
      });
      const spec = buildPodSpec('pod-img', baseInput, cfg);
      const podSpec = spec.spec as {
        containers: Array<{ image: string }>;
        initContainers: Array<{ name: string; image: string }>;
      };
      const main = podSpec.containers[0]!;
      const init = podSpec.initContainers.find((c) => c.name === 'sdk-scaffold')!;
      expect(init.image).toBe(main.image);
    });

    it('init container env is narrowed to HOME only (no inherited GIT_* vars)', () => {
      // Invariant #5 (capabilities minimized): the init step runs only
      // mkdir + ln, neither of which reads any GIT_* var or expands
      // $HOME (the snippet uses absolute paths everywhere). Inheriting
      // the full 7-var gitParanoidEnv would be harmless but soft-violate
      // capabilities-minimized. HOME stays — it's documentation that the
      // init container knows where HOME lives, and load-bearing if a
      // future maintainer references `$HOME/...` in the snippet.
      const spec = buildPodSpec('pod-narrow-env', baseInput, baseResolved());
      const podSpec = spec.spec as {
        initContainers: Array<{
          name: string;
          env: Array<{ name: string; value: string }>;
        }>;
      };
      const init = podSpec.initContainers.find((c) => c.name === 'sdk-scaffold')!;
      expect(init.env).toEqual([{ name: 'HOME', value: '/home/runner' }]);
      // Specifically, none of the GIT_* vars should appear here.
      for (const name of [
        'GIT_CONFIG_NOSYSTEM',
        'GIT_CONFIG_GLOBAL',
        'GIT_TERMINAL_PROMPT',
        'GIT_AUTHOR_NAME',
        'GIT_AUTHOR_EMAIL',
        'GIT_COMMITTER_NAME',
        'GIT_COMMITTER_EMAIL',
      ]) {
        expect(init.env.find((e) => e.name === name)).toBeUndefined();
      }
    });
  });

  // TASK-151 — dev SERVICE sidecars. Each declared `services[]` descriptor
  // renders as a NATIVE k8s sidecar: an `initContainers[]` entry with
  // `restartPolicy: 'Always'`. This is load-bearing (I1): a plain `containers[]`
  // service (a long-running DB/broker) would never terminate, so under
  // `restartPolicy: Never` the pod never reaches Succeeded/Failed and
  // `watchPodExit` loops until the 6h deadline — a pod leak. Native sidecars
  // don't count toward pod completion, so the pod completes when the runner
  // (containers[0]) exits.
  describe('service sidecars (TASK-151, I1/I4/I5/I6)', () => {
    const PINNED =
      'docker.io/library/postgres@sha256:0000000000000000000000000000000000000000000000000000000000000000';
    type Svc = {
      name: string;
      image: string;
      ports: number[];
      env: Record<string, string>;
      writablePaths: string[];
      healthcheck?:
        | { kind: 'tcp'; port: number }
        | { kind: 'exec'; command: string[] };
      command?: string[];
      entrypoint?: string[];
      job?: boolean;
      resources?: {
        cpuMillis?: { request: number; limit: number };
        memoryMiB?: { request: number; limit: number };
      };
      storageMiB?: number;
    };
    const svc = (over: Partial<Svc> = {}): Svc => ({
      name: 'postgres',
      image: PINNED,
      ports: [5432],
      env: { POSTGRES_PASSWORD: 'x' },
      writablePaths: ['/var/lib/postgresql/data'],
      healthcheck: { kind: 'tcp', port: 5432 },
      ...over,
    });

    type InitC = {
      name: string;
      image: string;
      restartPolicy?: string;
      securityContext?: Record<string, unknown>;
      env?: Array<{ name: string; value: string }>;
      ports?: Array<{ containerPort: number }>;
      volumeMounts?: Array<{ name: string; mountPath: string }>;
      startupProbe?: Record<string, unknown>;
      terminationMessagePolicy?: string;
    };
    const podOf = (services: Svc[]) =>
      buildPodSpec(
        'pod-svc',
        { ...baseInput, services, serviceImageVolumes: noImageVolumes(services) },
        baseResolved(),
      ).spec as {
        securityContext?: { fsGroup?: number };
        containers: Array<{ name: string; securityContext: Record<string, unknown> }>;
        initContainers: InitC[];
        volumes: Array<{ name: string; emptyDir?: object }>;
      };

    it('renders N services as N native sidecars (initContainers, restartPolicy Always) + sdk-scaffold', () => {
      const spec = podOf([svc({ name: 'postgres' }), svc({ name: 'redis', ports: [6379] })]);
      const sidecars = spec.initContainers.filter((c) => c.name !== 'sdk-scaffold');
      expect(sidecars).toHaveLength(2);
      // sdk-scaffold still present, and FIRST (ordering: scaffold → sidecars).
      expect(spec.initContainers[0]!.name).toBe('sdk-scaffold');
      for (const c of sidecars) {
        expect(c.restartPolicy).toBe('Always');
      }
    });

    it('I1 regression: zero service containers land in containers[]; runner stays containers[0]', () => {
      // The leak path the spike found: a service rendered as a plain
      // `containers[]` entry never terminates, so the pod never completes
      // under restartPolicy:Never → watchPodExit loops → 6h pod leak.
      const spec = podOf([svc({ name: 'postgres' }), svc({ name: 'kafka', ports: [9092] })]);
      expect(spec.containers).toHaveLength(1);
      expect(spec.containers[0]!.name).toBe('runner');
    });

    it('each sidecar carries terminationMessagePolicy: FallbackToLogsOnError (TASK-160)', () => {
      // So the kubelet copies the crashed sidecar's log tail into
      // state.terminated.message — the host self-diagnoses an EROFS startup
      // failure from pod STATUS, no pods/log API call needed for the common case.
      const spec = podOf([svc({ name: 'postgres' }), svc({ name: 'redis', ports: [6379] })]);
      const sidecars = spec.initContainers.filter((c) => c.name !== 'sdk-scaffold');
      for (const c of sidecars) {
        expect(c.terminationMessagePolicy).toBe('FallbackToLogsOnError');
      }
    });

    it('each sidecar carries the locked-down securityContext (I5)', () => {
      const spec = podOf([svc()]);
      const sidecar = spec.initContainers.find((c) => c.name !== 'sdk-scaffold')!;
      expect(sidecar.securityContext).toMatchObject({
        runAsNonRoot: true,
        runAsUser: 1000,
        runAsGroup: 1000,
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: true,
        capabilities: { drop: ['ALL'] },
      });
    });

    it('sets pod fsGroup: 1000 iff services are present (I5)', () => {
      const withSvc = podOf([svc()]);
      expect(withSvc.securityContext?.fsGroup).toBe(1000);
      const without = buildPodSpec('pod-none', baseInput, baseResolved()).spec as {
        securityContext?: { fsGroup?: number };
      };
      expect(without.securityContext?.fsGroup).toBeUndefined();
    });

    it('renders one emptyDir volume + mount per writablePaths entry (I5)', () => {
      const spec = podOf([
        svc({ name: 'mongo', writablePaths: ['/data/db', '/data/configdb'] }),
      ]);
      const sidecar = spec.initContainers.find((c) => c.name === 'svc-mongo')!;
      expect(sidecar.volumeMounts).toEqual([
        { name: 'svc-mongo-0', mountPath: '/data/db' },
        { name: 'svc-mongo-1', mountPath: '/data/configdb' },
      ]);
      const volNames = spec.volumes.map((v) => v.name);
      expect(volNames).toContain('svc-mongo-0');
      expect(volNames).toContain('svc-mongo-1');
      for (const n of ['svc-mongo-0', 'svc-mongo-1']) {
        expect(spec.volumes.find((v) => v.name === n)!.emptyDir).toEqual({ sizeLimit: '2048Mi' });
      }
    });

    it('stamps ONLY the descriptor env on a sidecar — no AX_*/proxy/git env leak (I5)', () => {
      const spec = podOf([svc({ name: 'pg', env: { POSTGRES_PASSWORD: 'pw', PGDATA: '/data/db' } })]);
      const sidecar = spec.initContainers.find((c) => c.name === 'svc-pg')!;
      expect(sidecar.env).toEqual([
        { name: 'POSTGRES_PASSWORD', value: 'pw' },
        { name: 'PGDATA', value: '/data/db' },
      ]);
      const names = (sidecar.env ?? []).map((e) => e.name);
      for (const leaked of [
        'AX_AUTH_TOKEN',
        'AX_SESSION_ID',
        'NODE_EXTRA_CA_CERTS',
        'GIT_CONFIG_NOSYSTEM',
        'AX_RUNNER_ENDPOINT',
      ]) {
        expect(names).not.toContain(leaked);
      }
    });

    it('maps descriptor ports to containerPorts', () => {
      const spec = podOf([svc({ name: 'kafka', ports: [9092, 9093] })]);
      const sidecar = spec.initContainers.find((c) => c.name === 'svc-kafka')!;
      expect(sidecar.ports).toEqual([{ containerPort: 9092 }, { containerPort: 9093 }]);
    });

    it('derives a startupProbe.tcpSocket from a {kind:tcp} healthcheck (I6)', () => {
      const spec = podOf([svc({ name: 'pg', healthcheck: { kind: 'tcp', port: 5432 } })]);
      const sidecar = spec.initContainers.find((c) => c.name === 'svc-pg')!;
      expect(sidecar.startupProbe).toMatchObject({ tcpSocket: { port: 5432 } });
      expect((sidecar.startupProbe as { exec?: unknown }).exec).toBeUndefined();
    });

    it('derives a startupProbe.exec from a {kind:exec} healthcheck (I6)', () => {
      const spec = podOf([
        svc({
          name: 'mongo',
          healthcheck: { kind: 'exec', command: ['mongosh', '--eval', 'db.runCommand("ping")'] },
        }),
      ]);
      const sidecar = spec.initContainers.find((c) => c.name === 'svc-mongo')!;
      expect(sidecar.startupProbe).toMatchObject({
        exec: { command: ['mongosh', '--eval', 'db.runCommand("ping")'] },
      });
      expect((sidecar.startupProbe as { tcpSocket?: unknown }).tcpSocket).toBeUndefined();
    });

    it('a job renders as a plain init container in order', () => {
      const spec = podOf([
        svc({ name: 'db' }),
        svc({ name: 'db-init', job: true, healthcheck: undefined }),
        svc({ name: 'api', healthcheck: undefined }),
      ]);
      const own = spec.initContainers.filter((c) => c.name.startsWith('svc-'));
      expect(own.map((c) => [c.name, c.restartPolicy ?? null])).toEqual([
        ['svc-db', 'Always'],
        ['svc-db-init', null],
        ['svc-api', 'Always'],
      ]);
      expect(own[1]!.startupProbe).toBeUndefined();
    });

    it('a job with a healthcheck still renders no startup probe', () => {
      const spec = podOf([svc({ name: 'j', job: true })]);
      expect(spec.initContainers.find((c) => c.name === 'svc-j')!.startupProbe).toBeUndefined();
    });

    it('command and entrypoint map to command/args', () => {
      const spec = podOf([
        svc({ name: 'a', command: ['--x'] }),
        svc({ name: 'b', entrypoint: ['/e'], command: ['--y'] }),
        svc({ name: 'c', entrypoint: ['/e2'] }),
        svc({ name: 'd' }),
      ]);
      const get = (n: string) =>
        spec.initContainers.find((c) => c.name === n) as unknown as Record<string, unknown>;
      expect(get('svc-a').args).toEqual(['--x']);
      expect(get('svc-a').command).toBeUndefined();
      expect(get('svc-b').command).toEqual(['/e']);
      expect(get('svc-b').args).toEqual(['--y']);
      expect(get('svc-c').command).toEqual(['/e2']);
      expect(get('svc-c').args).toBeUndefined();
      expect(get('svc-d').command).toBeUndefined();
      expect(get('svc-d').args).toBeUndefined();
    });

    it('writable paths get sizeLimit from storageMiB or the default', () => {
      const spec = podOf([
        svc({ name: 'a', storageMiB: 512 }),
        svc({ name: 'b' }),
      ]);
      const vol = (n: string) => spec.volumes.find((v) => v.name.startsWith(n))!;
      expect(vol('svc-a').emptyDir).toEqual({ sizeLimit: '512Mi' });
      expect(vol('svc-b').emptyDir).toEqual({ sizeLimit: '2048Mi' });
    });

    it('service resources render from numbers and clamp to the configured maximum', () => {
      const spec = podOf([
        svc({
          name: 'big',
          resources: {
            cpuMillis: { request: 500, limit: 99_000 },
            memoryMiB: { request: 99_999, limit: 99_999 },
          },
        }),
        svc({ name: 'small', resources: { memoryMiB: { request: 1024, limit: 2048 } } }),
      ]);
      const res = (n: string) =>
        (spec.initContainers.find((c) => c.name === n) as unknown as { resources: unknown })
          .resources;
      expect(res('svc-big')).toEqual({
        limits: { cpu: '4000m', memory: '4096Mi' },
        requests: { cpu: '500m', memory: '4096Mi' },
      });
      expect(res('svc-small')).toEqual({
        limits: { cpu: '1', memory: '2048Mi' },
        requests: { cpu: '100m', memory: '1024Mi' },
      });
    });

    it('hostAliases lists every service name on 127.0.0.1', () => {
      const spec = podOf([svc({ name: 'a' }), svc({ name: 'b' })]) as unknown as {
        hostAliases?: unknown;
      };
      expect(spec.hostAliases).toEqual([{ ip: '127.0.0.1', hostnames: ['a', 'b'] }]);
    });

    it('publishedPorts become AX_SERVICE_FORWARDS on the runner', () => {
      const services = [
        svc({ name: 'mongo', publishedPorts: [{ published: 47017, target: 27017 }] }),
        svc({ name: 'kafka', publishedPorts: [{ published: 9294, target: 9094 }] }),
      ];
      const spec = buildPodSpec(
        'pod-fwd',
        { ...baseInput, services, serviceImageVolumes: noImageVolumes(services) },
        baseResolved(),
      ).spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> };
      const e = spec.containers[0]!.env.filter((x) => x.name === 'AX_SERVICE_FORWARDS');
      expect(e).toHaveLength(1);
      expect(JSON.parse(e[0]!.value)).toEqual([
        { published: 47017, target: 27017 },
        { published: 9294, target: 9094 },
      ]);
    });

    it('throws host-side on a map the runner would reject (>64, or a target equal to a published port)', () => {
      const build = (services: Svc[]) => () =>
        buildPodSpec('pod-bad', { ...baseInput, services, serviceImageVolumes: noImageVolumes(services) }, baseResolved());
      const many = Array.from({ length: 5 }, (_, i) =>
        svc({ name: `s${i}`, publishedPorts: Array.from({ length: 13 }, (_, j) => ({ published: 10000 + i * 13 + j, target: 5432 })) }));
      expect(build(many)).toThrow(/not forwardable/);
      expect(build([svc({ name: 'a', publishedPorts: [{ published: 9000, target: 9000 }] })])).toThrow(/not forwardable/);
    });

    it('no publishedPorts → no AX_SERVICE_FORWARDS', () => {
      const spec = podOf([svc({ name: 'a' })]) as unknown as { containers: Array<{ env: Array<{ name: string }> }> };
      expect(spec.containers[0]!.env.some((x) => x.name === 'AX_SERVICE_FORWARDS')).toBe(false);
    });

    it('no services → no hostAliases', () => {
      const spec = buildPodSpec('pod-none', baseInput, baseResolved()).spec as Record<string, unknown>;
      expect('hostAliases' in spec).toBe(false);
    });

    it('omits startupProbe when the descriptor declares no healthcheck', () => {
      const { healthcheck: _drop, ...rest } = svc({ name: 'cache' });
      const spec = podOf([rest as Svc]);
      const sidecar = spec.initContainers.find((c) => c.name === 'svc-cache')!;
      expect(sidecar.startupProbe).toBeUndefined();
    });

    it('applies per-service resourcing from config', () => {
      const cfg = resolveConfig({
        hostIpcUrl: 'http://host:80',
        serviceCpuLimit: '2',
        serviceMemoryLimit: '2Gi',
        serviceCpuRequest: '250m',
        serviceMemoryRequest: '768Mi',
      });
      const services = [svc({ name: 'kafka' })];
      const spec = buildPodSpec('pod-res', { ...baseInput, services, serviceImageVolumes: noImageVolumes(services) }, cfg)
        .spec as { initContainers: Array<{ name: string; resources?: Record<string, unknown> }> };
      const sidecar = spec.initContainers.find((c) => c.name === 'svc-kafka')!;
      expect(sidecar.resources).toEqual({
        limits: { cpu: '2', memory: '2Gi' },
        requests: { cpu: '250m', memory: '768Mi' },
      });
    });

    it('keeps sidecar container + volume names within the 63-char k8s name limit (long service name)', () => {
      // ServiceDescriptorSchema's ID_RE allows a name up to 64 chars, but k8s
      // container + volume names are DNS-1123 labels capped at 63 chars. A
      // naive `svc-<name>` (4 + up to 64 = 68) would render an invalid pod spec
      // the API server rejects with an opaque 422 → session roll-back. The
      // rendered names must stay <= 63 and remain collision-free.
      const longName = 'a' + 'b'.repeat(63); // 64 chars — the ID_RE ceiling
      const services = [svc({ name: longName, writablePaths: ['/data'] })];
      const spec = buildPodSpec(
        'pod-longname',
        { ...baseInput, services, serviceImageVolumes: noImageVolumes(services) },
        baseResolved(),
      ).spec as {
        initContainers: Array<{ name: string; volumeMounts?: Array<{ name: string }> }>;
        volumes: Array<{ name: string }>;
      };
      const sidecar = spec.initContainers.find((c) => c.name !== 'sdk-scaffold')!;
      expect(sidecar.name.length).toBeLessThanOrEqual(63);
      for (const m of sidecar.volumeMounts ?? []) {
        expect(m.name.length).toBeLessThanOrEqual(63);
      }
      // The mount name must still match a declared volume (no dangling mount).
      for (const m of sidecar.volumeMounts ?? []) {
        expect(spec.volumes.find((v) => v.name === m.name)).toBeDefined();
      }
    });

    it('leaves the spec untouched (no fsGroup, no extra volumes) when services is empty', () => {
      const spec = buildPodSpec('pod-empty', { ...baseInput, services: [] }, baseResolved())
        .spec as {
        securityContext?: { fsGroup?: number };
        initContainers: Array<{ name: string }>;
        volumes: Array<{ name: string }>;
      };
      expect(spec.securityContext?.fsGroup).toBeUndefined();
      expect(spec.initContainers.map((c) => c.name)).toEqual(['sdk-scaffold']);
      expect(spec.volumes.find((v) => v.name.startsWith('svc-'))).toBeUndefined();
    });
  });

  // TASK-1275 — the folders a service image marks as volumes (a Dockerfile
  // `VOLUME`). containerd gives each one a writable mount of its own: no size
  // limit, and the kubelet doesn't count it. It skips one only when a mount
  // already sits at the exact cleaned path, so the pod mounts an emptyDir
  // there: read-only (1Mi), or writable and sized like the declared paths when
  // it sits inside a declared path or another of the service's mounts sits
  // inside it.
  describe('image volume folders (TASK-1275)', () => {
    const PG = 'docker.io/library/postgres@sha256:' + '1'.repeat(64);
    const MONGO = 'docker.io/library/mongo@sha256:' + '2'.repeat(64);
    const KAFKA = 'docker.io/apache/kafka-native@sha256:' + '3'.repeat(64);
    const svc = (
      over: Partial<ServiceDescriptorParsed> & Pick<ServiceDescriptorParsed, 'name' | 'image'>,
    ): ServiceDescriptorParsed => ({ ports: [5432], env: {}, writablePaths: [], ...over });
    type Mount = { name: string; mountPath: string; readOnly?: boolean };
    type Spec = {
      initContainers: Array<{ name: string; restartPolicy?: string; volumeMounts?: Mount[] }>;
      volumes: Array<{ name: string; emptyDir?: { sizeLimit?: string } }>;
    };
    const podWith = (services: ServiceDescriptorParsed[], volumes: Record<string, string[]>) =>
      buildPodSpec(
        'pod-image-volumes',
        { ...baseInput, services, serviceImageVolumes: new Map(Object.entries(volumes)) },
        baseResolved(),
      ).spec as unknown as Spec;
    const mountsOf = (spec: Spec, container: string) =>
      spec.initContainers.find((c) => c.name === container)!.volumeMounts;
    const volumesOf = (spec: Spec, base: string) =>
      spec.volumes.filter((v) => v.name.startsWith(`${base}-`));

    it('a folder the admin declared is not mounted twice', () => {
      // Review Focus 2: spelled with a trailing slash, the declared path still
      // cleans to the image's folder. One mount, spelled as declared.
      const spec = podWith(
        [svc({ name: 'postgres', image: PG, writablePaths: ['/var/lib/postgresql/data/'] })],
        { [PG]: ['/var/lib/postgresql/data'] },
      );
      expect(mountsOf(spec, 'svc-postgres')).toStrictEqual([
        { name: 'svc-postgres-0', mountPath: '/var/lib/postgresql/data/' },
      ]);
      expect(volumesOf(spec, 'svc-postgres')).toStrictEqual([
        { name: 'svc-postgres-0', emptyDir: { sizeLimit: '2048Mi' } },
      ]);
    });

    it('an undeclared folder gets a read-only 1Mi cover', () => {
      const spec = podWith(
        [svc({ name: 'mongo', image: MONGO, ports: [27017], writablePaths: ['/data/db'] })],
        { [MONGO]: ['/data/configdb', '/data/db'] },
      );
      expect(mountsOf(spec, 'svc-mongo')).toStrictEqual([
        { name: 'svc-mongo-0', mountPath: '/data/db' },
        { name: 'svc-mongo-1', mountPath: '/data/configdb', readOnly: true },
      ]);
      expect(volumesOf(spec, 'svc-mongo')).toStrictEqual([
        { name: 'svc-mongo-0', emptyDir: { sizeLimit: '2048Mi' } },
        { name: 'svc-mongo-1', emptyDir: { sizeLimit: '1Mi' } },
      ]);
    });

    it('a folder inside a declared path gets a writable cover sized like the service', () => {
      // The admin already granted the enclosing folder (postgres:17 through the
      // compose fit's `pgdata:/var/lib/postgresql`).
      const spec = podWith(
        [svc({ name: 'postgres', image: PG, writablePaths: ['/var/lib/postgresql'], storageMiB: 512 })],
        { [PG]: ['/var/lib/postgresql/data'] },
      );
      expect(mountsOf(spec, 'svc-postgres')).toStrictEqual([
        { name: 'svc-postgres-0', mountPath: '/var/lib/postgresql' },
        { name: 'svc-postgres-1', mountPath: '/var/lib/postgresql/data' },
      ]);
      expect(volumesOf(spec, 'svc-postgres')).toStrictEqual([
        { name: 'svc-postgres-0', emptyDir: { sizeLimit: '512Mi' } },
        { name: 'svc-postgres-1', emptyDir: { sizeLimit: '512Mi' } },
      ]);
    });

    it('a folder holding a declared path is writable', () => {
      // Review Focus 1: postgres:18 marks `/var/lib/postgresql` and TASK-1241
      // declares PGDATA below it. The runtime creates the `pgdata` mount point
      // inside the cover, which a read-only cover would refuse.
      const spec = podWith(
        [
          svc({
            name: 'postgres',
            image: PG,
            writablePaths: ['/var/run/postgresql', '/var/lib/postgresql/data/pgdata'],
          }),
        ],
        { [PG]: ['/var/lib/postgresql'] },
      );
      expect(mountsOf(spec, 'svc-postgres')).toStrictEqual([
        { name: 'svc-postgres-0', mountPath: '/var/run/postgresql' },
        { name: 'svc-postgres-1', mountPath: '/var/lib/postgresql/data/pgdata' },
        { name: 'svc-postgres-2', mountPath: '/var/lib/postgresql' },
      ]);
      expect(volumesOf(spec, 'svc-postgres')).toStrictEqual([
        { name: 'svc-postgres-0', emptyDir: { sizeLimit: '2048Mi' } },
        { name: 'svc-postgres-1', emptyDir: { sizeLimit: '2048Mi' } },
        { name: 'svc-postgres-2', emptyDir: { sizeLimit: '2048Mi' } },
      ]);
    });

    it('a folder holding only another image folder is writable but 1Mi, the inner one read-only', () => {
      // Writable so the runtime can make the inner mount point; not sized like
      // a declared path, so nesting VOLUMEs earns the image no storage.
      const spec = podWith([svc({ name: 'nested', image: PG })], { [PG]: ['/a', '/a/b'] });
      expect(mountsOf(spec, 'svc-nested')).toStrictEqual([
        { name: 'svc-nested-0', mountPath: '/a' },
        { name: 'svc-nested-1', mountPath: '/a/b', readOnly: true },
      ]);
      expect(volumesOf(spec, 'svc-nested')).toStrictEqual([
        { name: 'svc-nested-0', emptyDir: { sizeLimit: '1Mi' } },
        { name: 'svc-nested-1', emptyDir: { sizeLimit: '1Mi' } },
      ]);
    });

    it('a folder whose name only starts like a declared path is not inside it', () => {
      const spec = podWith([svc({ name: 'pg', image: PG, writablePaths: ['/database'] })], { [PG]: ['/data'] });
      expect(mountsOf(spec, 'svc-pg')).toStrictEqual([
        { name: 'svc-pg-0', mountPath: '/database' },
        { name: 'svc-pg-1', mountPath: '/data', readOnly: true },
      ]);
      expect(volumesOf(spec, 'svc-pg')).toStrictEqual([
        { name: 'svc-pg-0', emptyDir: { sizeLimit: '2048Mi' } },
        { name: 'svc-pg-1', emptyDir: { sizeLimit: '1Mi' } },
      ]);
    });

    it('job services are covered too', () => {
      const spec = podWith(
        [svc({ name: 'seed', image: MONGO, job: true, writablePaths: ['/tmp'] })],
        { [MONGO]: ['/data/db'] },
      );
      const seed = spec.initContainers.find((c) => c.name === 'svc-seed')!;
      expect(seed.restartPolicy).toBeUndefined();
      expect(seed.volumeMounts).toStrictEqual([
        { name: 'svc-seed-0', mountPath: '/tmp' },
        { name: 'svc-seed-1', mountPath: '/data/db', readOnly: true },
      ]);
      expect(volumesOf(spec, 'svc-seed')).toStrictEqual([
        { name: 'svc-seed-0', emptyDir: { sizeLimit: '2048Mi' } },
        { name: 'svc-seed-1', emptyDir: { sizeLimit: '1Mi' } },
      ]);
    });

    it('kafka-native: secrets and shared config read-only, data declared', () => {
      const spec = podWith(
        [svc({ name: 'kafka', image: KAFKA, ports: [9092], writablePaths: ['/var/lib/kafka/data', '/tmp'] })],
        { [KAFKA]: ['/etc/kafka/secrets', '/mnt/shared/config', '/var/lib/kafka/data'] },
      );
      expect(mountsOf(spec, 'svc-kafka')).toStrictEqual([
        { name: 'svc-kafka-0', mountPath: '/var/lib/kafka/data' },
        { name: 'svc-kafka-1', mountPath: '/tmp' },
        { name: 'svc-kafka-2', mountPath: '/etc/kafka/secrets', readOnly: true },
        { name: 'svc-kafka-3', mountPath: '/mnt/shared/config', readOnly: true },
      ]);
      expect(volumesOf(spec, 'svc-kafka')).toStrictEqual([
        { name: 'svc-kafka-0', emptyDir: { sizeLimit: '2048Mi' } },
        { name: 'svc-kafka-1', emptyDir: { sizeLimit: '2048Mi' } },
        { name: 'svc-kafka-2', emptyDir: { sizeLimit: '1Mi' } },
        { name: 'svc-kafka-3', emptyDir: { sizeLimit: '1Mi' } },
      ]);
    });

    it('names stay within 63 bytes and unique', () => {
      // The 64-character name ID_RE allows, 16 declared paths and 16 image
      // folders: indices run to 31, inside the `-<i>` reserve.
      const longName = 'a' + 'b'.repeat(63);
      const declared = Array.from({ length: 16 }, (_, i) => `/w/${i}`);
      const image = Array.from({ length: 16 }, (_, i) => `/v/${i}`);
      const spec = podWith([svc({ name: longName, image: PG, writablePaths: declared })], { [PG]: image });
      const sidecar = spec.initContainers.find((c) => c.name !== 'sdk-scaffold')!;
      const mounts = sidecar.volumeMounts!;
      expect(mounts).toHaveLength(32);
      expect(new Set(mounts.map((m) => m.name)).size).toBe(32);
      expect(mounts.filter((m) => m.readOnly === true).map((m) => m.mountPath)).toEqual(image);
      const names = spec.volumes.map((v) => v.name);
      expect(new Set(names).size).toBe(names.length);
      for (const m of mounts) {
        expect(m.name.length).toBeLessThanOrEqual(63);
        expect(names).toContain(m.name);
      }
    });

    it('two services on the same image both get covers', () => {
      // Review Focus 5: one list per image, a cover in every sidecar that runs it.
      const spec = podWith(
        [svc({ name: 'pg-a', image: PG }), svc({ name: 'pg-b', image: PG, ports: [5433] })],
        { [PG]: ['/var/lib/postgresql/data'] },
      );
      for (const name of ['svc-pg-a', 'svc-pg-b']) {
        expect(mountsOf(spec, name)).toStrictEqual([
          { name: `${name}-0`, mountPath: '/var/lib/postgresql/data', readOnly: true },
        ]);
        expect(volumesOf(spec, name)).toStrictEqual([{ name: `${name}-0`, emptyDir: { sizeLimit: '1Mi' } }]);
      }
    });

    it('refuses to render a service whose image has no volume list', () => {
      // Fail closed, structurally: a caller that forgets the list (no map at
      // all, or none for this image) gets a throw, never a sidecar whose image
      // volume folders stay writable.
      const services = [svc({ name: 'mongo', image: MONGO, ports: [27017] })];
      const refusal = "dev service 'mongo' has no image volume list; refusing to render it uncovered";
      expect(() => buildPodSpec('pod-no-list', { ...baseInput, services }, baseResolved())).toThrow(refusal);
      expect(() => podWith(services, { [PG]: [] })).toThrow(refusal);
    });

    it.each([
      ['a folder that is not cleaned', ['/data/']],
      ['a kernel folder', ['/proc/x']],
      ['a relative folder', ['data']],
      ['the same folder twice', ['/data', '/data']],
      ['more than 16 folders', Array.from({ length: 17 }, (_, i) => `/v/${i}`)],
    ])('refuses to render a list with %s rather than cover it wrongly', (_label, paths) => {
      // A cover only stops containerd's own mount at the exact cleaned path, so
      // a list a provider didn't clean would leave the folder writable. The
      // service name is the admin's; the folder never reaches the message.
      expect(() => podWith([svc({ name: 'postgres', image: PG })], { [PG]: paths })).toThrow(
        "dev service 'postgres' has an image volume list we can't cover; refusing to render it",
      );
    });
  });

  // Phase 1 (skill-install): AX_INSTALLED_SKILLS_JSON env var wiring (I-P1-3).
  //
  // K8s pods can't have the host write files into them at create-time, so
  // we pass installed-skill content as the env var AX_INSTALLED_SKILLS_JSON
  // (JSON-encoded array, 256 KiB cap). The runner reads it from process.env
  // in main() BEFORE the SDK spawns and materializes each skill at
  // $CLAUDE_CONFIG_DIR/skills/<id>/SKILL.md, then chmods the parent dir to
  // 0555. The Phase 0 init container created the empty dir; Phase 1's
  // runner-side step fills + locks it.
  describe('AX_INSTALLED_SKILLS_JSON wiring (I-P1-3)', () => {
    it('encodes installedSkills files into AX_INSTALLED_SKILLS_JSON', () => {
      const spec = buildPodSpec(
        'pod-skills',
        {
          ...baseInput,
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
        baseResolved(),
      );
      const env = (
        spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
      ).containers[0]!.env;
      const entry = env.find((e) => e.name === 'AX_INSTALLED_SKILLS_JSON');
      expect(entry).toBeDefined();
      const parsed = JSON.parse(entry!.value) as Array<{
        id: string;
        files: Array<{ path: string; contents: string }>;
      }>;
      expect(parsed[0]!.id).toBe('github');
      expect(parsed[0]!.files).toEqual([
        { path: 'SKILL.md', contents: '---\nname: github\ndescription: x\n---\nBody' },
        { path: 'scripts/a.py', contents: 'print(1)' },
      ]);
    });

    it('does NOT stamp AX_INSTALLED_SKILLS_JSON when installedSkills is absent', () => {
      const spec = buildPodSpec('pod-no-skills', baseInput, baseResolved());
      const env = (
        spec.spec as { containers: Array<{ env: Array<{ name: string }> }> }
      ).containers[0]!.env;
      expect(env.find((e) => e.name === 'AX_INSTALLED_SKILLS_JSON')).toBeUndefined();
    });

    it('does NOT stamp AX_INSTALLED_SKILLS_JSON when installedSkills is empty', () => {
      const spec = buildPodSpec(
        'pod-empty-skills',
        { ...baseInput, installedSkills: [] },
        baseResolved(),
      );
      const env = (
        spec.spec as { containers: Array<{ env: Array<{ name: string }> }> }
      ).containers[0]!.env;
      expect(env.find((e) => e.name === 'AX_INSTALLED_SKILLS_JSON')).toBeUndefined();
    });

    it('throws when the total installedSkills payload exceeds 96 KiB', () => {
      // A single env-var string fed to execve is bounded by the kernel's
      // MAX_ARG_STRLEN (~128 KiB on Linux); AX_INSTALLED_SKILLS_JSON is a
      // single env value, so the cap stays well under that (96 KiB) to leave
      // headroom for JSON overhead. A 120 KiB bundle is rejected here rather
      // than producing a pod the runtime can't exec.
      const hugeContents = 'x'.repeat(120 * 1024); // 120 KiB > 96 KiB cap
      expect(() =>
        buildPodSpec(
          'pod-huge',
          {
            ...baseInput,
            installedSkills: [
              { id: 'giant', files: [{ path: 'SKILL.md', contents: hugeContents }] },
            ],
          },
          baseResolved(),
        ),
      ).toThrow(/over 96 KiB/);
    });

    it('accepts a bundle just under the 96 KiB cap', () => {
      const okContents = 'x'.repeat(80 * 1024); // 80 KiB, well under the cap
      expect(() =>
        buildPodSpec(
          'pod-ok',
          {
            ...baseInput,
            installedSkills: [
              { id: 'okskill', files: [{ path: 'SKILL.md', contents: okContents }] },
            ],
          },
          baseResolved(),
        ),
      ).not.toThrow();
    });
  });

  // filestore-user-files (design §4) — durable per-agent NFS mount realization.
  describe('filestore mounts (sandbox:resolve-mounts realization)', () => {
    const nfsMount = {
      kind: 'nfs' as const,
      mountPath: '/workspace',
      server: '10.0.0.2',
      exportPath: '/vol1/agents',
      subPath: 'agent-abc',
      readOnly: false,
      role: 'user-files' as const,
    };

    function vols(spec: ReturnType<typeof buildPodSpec>) {
      return (
        (spec.spec as { volumes?: Array<Record<string, unknown>> }).volumes ?? []
      );
    }
    function runnerMounts(spec: ReturnType<typeof buildPodSpec>) {
      return (
        (
          spec.spec as {
            containers: Array<{
              volumeMounts?: Array<{
                name: string;
                mountPath: string;
                subPath?: string;
                readOnly?: boolean;
              }>;
            }>;
          }
        ).containers[0]!.volumeMounts ?? []
      );
    }
    function runnerEnv(spec: ReturnType<typeof buildPodSpec>) {
      return (
        spec.spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> }
      ).containers[0]!.env;
    }
    function initCs(spec: ReturnType<typeof buildPodSpec>) {
      return (
        spec.spec as {
          initContainers: Array<{
            name: string;
            image: string;
            args?: string[];
            env?: Array<{ name: string; value: string }>;
            securityContext?: {
              runAsUser?: number;
              runAsNonRoot?: boolean;
              capabilities?: { drop?: string[]; add?: string[] };
              readOnlyRootFilesystem?: boolean;
              allowPrivilegeEscalation?: boolean;
            };
            volumeMounts?: Array<{ name: string; mountPath: string; subPath?: string }>;
          }>;
        }
      ).initContainers;
    }

    it('adds an inline nfs volume + subPath volumeMount when a mount is yielded', () => {
      const spec = buildPodSpec(
        'm',
        { ...baseInput, mounts: [nfsMount] },
        baseResolved(),
      );

      // Inline `nfs:` volume — { nfs: { server, path: exportPath } }, no PVC/CSI.
      const vol = vols(spec).find((v) => v.name === 'ax-mount-0');
      expect(vol).toBeDefined();
      expect(vol!.nfs).toEqual({ server: '10.0.0.2', path: '/vol1/agents' });

      // Runner volumeMount pins the per-agent subPath at /workspace, RW.
      const mount = runnerMounts(spec).find((m) => m.name === 'ax-mount-0');
      expect(mount).toBeDefined();
      expect(mount!.mountPath).toBe('/workspace');
      expect(mount!.subPath).toBe('agent-abc');
      expect(mount!.readOnly).toBe(false);
    });

    it('stamps AX_USERFILES_ROOT from the role:user-files mount path', () => {
      const spec = buildPodSpec(
        'm',
        { ...baseInput, mounts: [nfsMount] },
        baseResolved(),
      );
      expect(
        runnerEnv(spec).find((e) => e.name === 'AX_USERFILES_ROOT')?.value,
      ).toBe('/workspace');
    });

    // TASK-1122 — an outsider's session realizes the home read-only; the runner
    // learns it from this env so it doesn't tell the agent to save there.
    it('stamps AX_USERFILES_READONLY=1 for a read-only user-files mount, and nothing for a writable one', () => {
      const readOnly = buildPodSpec(
        'm',
        { ...baseInput, mounts: [{ ...nfsMount, readOnly: true }] },
        baseResolved(),
      );
      expect(runnerEnv(readOnly).filter((e) => e.name === 'AX_USERFILES_READONLY')).toEqual([
        { name: 'AX_USERFILES_READONLY', value: '1' },
      ]);
      const writable = buildPodSpec('m', { ...baseInput, mounts: [nfsMount] }, baseResolved());
      expect(runnerEnv(writable).find((e) => e.name === 'AX_USERFILES_READONLY')).toBeUndefined();
    });

    it('does NOT stamp AX_USERFILES_READONLY for a read-only mount that is not the home', () => {
      // /memory is always read-only; only the user-files mount's mode counts.
      const spec = buildPodSpec(
        'm',
        {
          ...baseInput,
          mounts: [
            nfsMount,
            {
              kind: 'nfs',
              role: 'memory',
              mountPath: '/memory',
              server: '10.0.0.3',
              exportPath: '/vol2',
              subPath: 'facts/agent-abc',
              readOnly: true,
            },
          ],
        },
        baseResolved(),
      );
      expect(runnerEnv(spec).find((e) => e.name === 'AX_MEMORY_ROOT')?.value).toBe('/memory');
      expect(runnerEnv(spec).find((e) => e.name === 'AX_USERFILES_READONLY')).toBeUndefined();
    });

    it('does NOT stamp AX_USERFILES_ROOT for a non-user-files mount', () => {
      const spec = buildPodSpec(
        'm',
        { ...baseInput, mounts: [{ ...nfsMount, role: undefined }] },
        baseResolved(),
      );
      expect(
        runnerEnv(spec).find((e) => e.name === 'AX_USERFILES_ROOT'),
      ).toBeUndefined();
      // The volume + mount are still realized (role only controls the env stamp).
      expect(vols(spec).find((v) => v.name === 'ax-mount-0')).toBeDefined();
    });

    it('leaves the pod unchanged when no mounts are yielded (graceful degradation)', () => {
      const spec = buildPodSpec('m', baseInput, baseResolved());
      expect(vols(spec).find((v) => v.name?.toString().startsWith('ax-mount-'))).toBeUndefined();
      expect(
        runnerMounts(spec).find((m) => m.name.startsWith('ax-mount-')),
      ).toBeUndefined();
      expect(runnerEnv(spec).find((e) => e.name === 'AX_USERFILES_ROOT')).toBeUndefined();
    });

    // §14 open-risk regression: the kubelet creates the per-agent NFS subPath
    // dir root-owned, and fsGroup does NOT take on NFS, so the non-root (uid
    // 1000) runner can't write its own /workspace without a chown init step.
    // Before this fix the mount was realized but left unwritable.
    it('adds a root CAP_CHOWN init that aligns the per-agent subPath to the runner uid/gid', () => {
      const spec = buildPodSpec(
        'm',
        { ...baseInput, mounts: [nfsMount] },
        baseResolved(),
      );
      const chown = initCs(spec).find((c) => c.name === 'ax-mount-0-chown');
      expect(chown).toBeDefined();
      // Confined to THIS agent's subtree (same volume + subPath) — no
      // cross-tenant exposure.
      const vm = (chown!.volumeMounts ?? []).find((m) => m.name === 'ax-mount-0');
      expect(vm).toBeDefined();
      expect(vm!.mountPath).toBe('/workspace');
      expect(vm!.subPath).toBe('agent-abc');
      // Root + CAP_CHOWN ONLY; every other capability dropped, rootfs read-only.
      expect(chown!.securityContext?.runAsUser).toBe(0);
      expect(chown!.securityContext?.runAsNonRoot).toBe(false);
      expect(chown!.securityContext?.allowPrivilegeEscalation).toBe(false);
      expect(chown!.securityContext?.readOnlyRootFilesystem).toBe(true);
      expect(chown!.securityContext?.capabilities?.drop).toEqual(['ALL']);
      expect(chown!.securityContext?.capabilities?.add).toEqual(['CHOWN']);
      // Target + owner come via env, never spliced into the shell word.
      expect(chown!.args).toEqual(['set -eu; chown "$AX_CHOWN_OWNER" "$AX_CHOWN_TARGET"']);
      const env = chown!.env ?? [];
      expect(env.find((e) => e.name === 'AX_CHOWN_OWNER')?.value).toBe('1000:1000');
      expect(env.find((e) => e.name === 'AX_CHOWN_TARGET')?.value).toBe('/workspace');
    });

    it('keeps sdk-scaffold as the FIRST init container (chown goes after it)', () => {
      const spec = buildPodSpec(
        'm',
        { ...baseInput, mounts: [nfsMount] },
        baseResolved(),
      );
      expect(initCs(spec)[0]!.name).toBe('sdk-scaffold');
      expect(initCs(spec).some((c) => c.name === 'ax-mount-0-chown')).toBe(true);
    });

    it('does NOT add a chown init for a READ-ONLY user-files mount (nothing to write)', () => {
      const spec = buildPodSpec(
        'm',
        { ...baseInput, mounts: [{ ...nfsMount, readOnly: true }] },
        baseResolved(),
      );
      expect(initCs(spec).find((c) => c.name === 'ax-mount-0-chown')).toBeUndefined();
    });

    it('does NOT add a chown init for a non-user-files mount', () => {
      const spec = buildPodSpec(
        'm',
        { ...baseInput, mounts: [{ ...nfsMount, role: undefined }] },
        baseResolved(),
      );
      expect(initCs(spec).find((c) => c.name === 'ax-mount-0-chown')).toBeUndefined();
    });

    // The user-files subPath is the per-agent subtree key: exactly one safe
    // segment. An empty one would mount the whole export at /files; a deeper or
    // dot-named one would mount something other than this agent's own subtree.
    // Read-only doesn't make a wrong subtree safe (it would still expose other
    // agents' files), so both access modes are refused.
    it.each([['.shared'], ['a/b'], ['..'], [''], ['.'], ['agent abc'], ['agent-abc/']])(
      'rejects a user-files subPath %j (fail closed)',
      (subPath) => {
        for (const readOnly of [false, true]) {
          expect(() =>
            buildPodSpec(
              'm',
              { ...baseInput, mounts: [{ ...nfsMount, subPath, readOnly }] },
              baseResolved(),
            ),
          ).toThrow(/user-files.*single safe path segment/);
        }
      },
    );

    it('accepts a real agent id as the user-files subPath', () => {
      const spec = buildPodSpec(
        'm',
        { ...baseInput, mounts: [{ ...nfsMount, subPath: 'agt_01HZX9K2Q7-abc' }] },
        baseResolved(),
      );
      expect(runnerMounts(spec).find((m) => m.name === 'ax-mount-0')!.subPath).toBe(
        'agt_01HZX9K2Q7-abc',
      );
    });

    it('adds no chown init when no mounts are yielded (no-mount path unchanged)', () => {
      const spec = buildPodSpec('m', baseInput, baseResolved());
      expect(initCs(spec).some((c) => c.name.endsWith('-chown'))).toBe(false);
    });

    it('throws on an unrealizable kind (localDir) — never a silent skip', () => {
      expect(() =>
        buildPodSpec(
          'm',
          {
            ...baseInput,
            mounts: [
              {
                kind: 'localDir',
                mountPath: '/workspace',
                hostPath: '/tmp/x',
                readOnly: false,
                role: 'user-files',
              },
            ],
          },
          baseResolved(),
        ),
      ).toThrow(/localDir/);
    });
  });

  describe('memory mounts (sandbox:memory-mounts realization)', () => {
    const memoryMount = {
      kind: 'nfs' as const,
      mountPath: '/memory',
      server: '10.0.0.3',
      exportPath: '/vol1/memory',
      subPath: 'deadbeef/permanent/memory/facts',
      readOnly: true,
      role: 'memory' as const,
    };
    const writableNfs = {
      kind: 'nfs' as const,
      mountPath: '/workspace',
      server: '10.0.0.2',
      exportPath: '/vol1/agents',
      subPath: 'agent-abc',
      readOnly: false,
      role: 'user-files' as const,
    };

    function runnerEnv(spec: ReturnType<typeof buildPodSpec>) {
      return Object.fromEntries(
        (
          spec.spec as {
            containers: Array<{ env: Array<{ name: string; value: string }> }>;
          }
        ).containers[0]!.env.map((e) => [e.name, e.value]),
      );
    }
    function initCs(spec: ReturnType<typeof buildPodSpec>) {
      return (
        spec.spec as { initContainers?: Array<{ name: string }> }
      ).initContainers ?? [];
    }
    function runnerMounts(spec: ReturnType<typeof buildPodSpec>) {
      return (
        (
          spec.spec as {
            containers: Array<{
              volumeMounts?: Array<{
                name: string;
                mountPath: string;
                subPath?: string;
                readOnly?: boolean;
              }>;
            }>;
          }
        ).containers[0]!.volumeMounts ?? []
      );
    }

    it('realizes a read-only nfs mount at /memory and stamps AX_MEMORY_ROOT', () => {
      const spec = buildPodSpec('m', { ...baseInput, mounts: [memoryMount] }, baseResolved());
      const mount = runnerMounts(spec).find((m) => m.mountPath === '/memory');
      expect(mount).toMatchObject({
        mountPath: '/memory',
        subPath: 'deadbeef/permanent/memory/facts',
        readOnly: true,
      });
      expect(runnerEnv(spec).AX_MEMORY_ROOT).toBe('/memory');
      expect(initCs(spec).every((c) => !c.name.endsWith('-chown'))).toBe(true);
    });

    it('leaves a pod with no memory mount byte-identical to before', () => {
      const spec = buildPodSpec('m', baseInput, baseResolved());
      expect(runnerEnv(spec).AX_MEMORY_ROOT).toBeUndefined();
      expect(runnerMounts(spec).every((m) => m.mountPath !== '/memory')).toBe(true);
    });

    it('rejects a writable memory mount', () => {
      expect(() =>
        buildPodSpec(
          'm',
          { ...baseInput, mounts: [{ ...memoryMount, readOnly: false }] },
          baseResolved(),
        ),
      ).toThrow(/read-only/);
    });

    it('rejects a memory mount anywhere but /memory', () => {
      expect(() =>
        buildPodSpec(
          'm',
          { ...baseInput, mounts: [{ ...memoryMount, mountPath: '/mem' }] },
          baseResolved(),
        ),
      ).toThrow(/\/memory/);
    });

    it('rejects a second memory mount', () => {
      expect(() =>
        buildPodSpec(
          'm',
          {
            ...baseInput,
            mounts: [
              memoryMount,
              { ...memoryMount, subPath: 'other/permanent/memory/facts' },
            ],
          },
          baseResolved(),
        ),
      ).toThrow(/only one/);
    });

    it('rejects a non-NFS memory mount (localDir)', () => {
      expect(() =>
        buildPodSpec(
          'm',
          {
            ...baseInput,
            mounts: [
              {
                kind: 'localDir' as const,
                mountPath: '/memory',
                hostPath: '/tmp/mem',
                readOnly: true,
                role: 'memory' as const,
              } as never,
            ],
          },
          baseResolved(),
        ),
      ).toThrow(/localDir/);
    });

    it('rejects a memory mount that overlaps another in-container mountPath', () => {
      expect(() =>
        buildPodSpec(
          'm',
          {
            ...baseInput,
            mounts: [memoryMount, { ...writableNfs, mountPath: '/memory/sub' }],
          },
          baseResolved(),
        ),
      ).toThrow(/overlaps/);
    });

    it('normalizes in-container mount paths before the overlap check', () => {
      expect(() =>
        buildPodSpec(
          'm',
          {
            ...baseInput,
            mounts: [memoryMount, { ...writableNfs, mountPath: '/tmp/../memory/sub' }],
          },
          baseResolved(),
        ),
      ).toThrow(/overlaps/);
    });

    it('rejects a memory mount aliasing a writable NFS source on the same server', () => {
      const aliasing = {
        ...memoryMount,
        server: writableNfs.server,
        exportPath: writableNfs.exportPath,
        subPath: 'agent-abc/nested',
      };
      expect(() =>
        buildPodSpec('m', { ...baseInput, mounts: [aliasing, writableNfs] }, baseResolved()),
      ).toThrow(/aliases/);
      const ancestor = { ...memoryMount, server: writableNfs.server, exportPath: '/vol1', subPath: 'agents' };
      expect(() =>
        buildPodSpec('m', { ...baseInput, mounts: [ancestor, writableNfs] }, baseResolved()),
      ).toThrow(/aliases/);
    });

    it('normalizes NFS sources — dot segments, trailing slashes and a root export all still alias', () => {
      const dotted = {
        ...memoryMount,
        server: writableNfs.server,
        exportPath: '/vol1/x/../agents',
        subPath: 'agent-abc',
      };
      expect(() =>
        buildPodSpec('m', { ...baseInput, mounts: [dotted, writableNfs] }, baseResolved()),
      ).toThrow(/aliases/);
      const trailing = {
        ...memoryMount,
        server: writableNfs.server,
        exportPath: '/vol1/agents/',
        subPath: 'agent-abc',
      };
      expect(() =>
        buildPodSpec('m', { ...baseInput, mounts: [trailing, writableNfs] }, baseResolved()),
      ).toThrow(/aliases/);
      // A user-files subPath is one safe segment, and an empty one is refused
      // before the alias check runs, so the root export reaches it via `vol1`.
      const rootExport = { ...writableNfs, exportPath: '/', subPath: 'vol1' };
      expect(() =>
        buildPodSpec(
          'm',
          { ...baseInput, mounts: [{ ...memoryMount, server: writableNfs.server }, rootExport] },
          baseResolved(),
        ),
      ).toThrow(/aliases/);
    });

    it('allows a memory mount on a different server or a disjoint export', () => {
      expect(() =>
        buildPodSpec('m', { ...baseInput, mounts: [memoryMount, writableNfs] }, baseResolved()),
      ).not.toThrow();
      const sameServerDisjoint = { ...memoryMount, server: '10.0.0.2', exportPath: '/vol2/memory' };
      expect(() =>
        buildPodSpec(
          'm',
          { ...baseInput, mounts: [sameServerDisjoint, writableNfs] },
          baseResolved(),
        ),
      ).not.toThrow();
    });
  });
});

describe('buildPodSpec runnerSize (TASK 2.3)', () => {
  type Res = { limits: Record<string, string>; requests: Record<string, string> };
  const runnerRes = (spec: unknown): Res =>
    (spec as { containers: Array<{ name: string; resources: Res }> }).containers.find((c) => c.name === 'runner')!.resources;
  const size = {
    cpuMillis: { request: 2000, limit: 4000 },
    memoryMiB: { request: 6144, limit: 8192 },
  };

  it('runnerSize renders on the runner container in both renderers', () => {
    // One buildPodSpec feeds both the plain pod and the agent-sandbox podTemplate.
    for (const backend of ['pod', 'agent-sandbox'] as const) {
      const cfg = resolveConfig({
        hostIpcUrl: 'http://ax-next-host.ax-next.svc.cluster.local:80',
        backend,
        ...(backend === 'agent-sandbox' ? { proxyEndpoint: 'http://proxy:8888' } : {}),
      });
      const spec = buildPodSpec('pod-sized', { ...baseInput, runnerSize: size }, cfg).spec;
      expect(runnerRes(spec)).toEqual({
        limits: { cpu: '4000m', memory: '8192Mi' },
        requests: { cpu: '2000m', memory: '6144Mi' },
      });
    }
  });

  it('unset runnerSize or unset halves keep today defaults', () => {
    expect(runnerRes(buildPodSpec('p', baseInput, baseResolved()).spec)).toEqual({
      limits: { cpu: '1', memory: '1Gi' },
      requests: { cpu: '100m', memory: '256Mi' },
    });
    expect(
      runnerRes(buildPodSpec('p', { ...baseInput, runnerSize: { memoryMiB: size.memoryMiB } }, baseResolved()).spec),
    ).toEqual({
      limits: { cpu: '1', memory: '8192Mi' },
      requests: { cpu: '100m', memory: '6144Mi' },
    });
  });

  it('runnerSize clamps to the configured max', () => {
    const cfg = resolveConfig({
      hostIpcUrl: 'http://ax-next-host.ax-next.svc.cluster.local:80',
      runnerCpuLimitMaxMillis: 3000,
      runnerMemoryLimitMaxMiB: 4096,
    });
    const spec = buildPodSpec(
      'p',
      { ...baseInput, runnerSize: { cpuMillis: { request: 3500, limit: 99_000 }, memoryMiB: { request: 2048, limit: 99_999 } } },
      cfg,
    ).spec;
    // request is clamped too, so request <= limit holds after clamping.
    expect(runnerRes(spec)).toEqual({
      limits: { cpu: '3000m', memory: '4096Mi' },
      requests: { cpu: '3000m', memory: '2048Mi' },
    });
  });

  it('the scaffold init container keeps the chart defaults', () => {
    const spec = buildPodSpec('p', { ...baseInput, runnerSize: size }, baseResolved()).spec as {
      initContainers: Array<{ name: string; resources: Res }>;
    };
    expect(spec.initContainers.find((c) => c.name === 'sdk-scaffold')!.resources.limits).toEqual({ cpu: '1', memory: '1Gi' });
  });

  it('extraEnv carries AX_INBOX_IDLE_MS and AX_TURN_LIMIT_MS onto the runner', () => {
    const spec = buildPodSpec(
      'p',
      { ...baseInput, extraEnv: { AX_INBOX_IDLE_MS: '2100000', AX_TURN_LIMIT_MS: '7200000' } },
      baseResolved(),
    ).spec as { containers: Array<{ env: Array<{ name: string; value: string }> }> };
    expect(spec.containers[0]!.env).toEqual(expect.arrayContaining([
      { name: 'AX_INBOX_IDLE_MS', value: '2100000' },
      { name: 'AX_TURN_LIMIT_MS', value: '7200000' },
    ]));
  });
});

describe('TASK-894 reserved credential env names', () => {
  const PH = 'ax-cred:' + '1'.repeat(32);
  // A real slot name: the only env name the pod spec does not stamp itself.
  const SLOT = 'LINEAR_API_KEY';
  const PINNED =
    'docker.io/library/postgres@sha256:0000000000000000000000000000000000000000000000000000000000000000';
  // Richest inputs the suite has: git credentials on an installed skill,
  // extraEnv, service forwards, and the user-files + memory + read-only mounts.
  const rich = {
    ...baseInput,
    requestId: 'req-1',
    extraEnv: { AX_INBOX_IDLE_MS: '2100000', AX_TURN_LIMIT_MS: '7200000' },
    installedSkills: [
      {
        id: 'gitclonetest',
        files: [{ path: 'SKILL.md', contents: '---\nname: gitclonetest\n---\nbody' }],
        allowedHosts: ['github.com'],
        credentials: [{ slot: SLOT, kind: 'api-key' as const, placeholder: PH }],
      },
    ],
    services: [
      {
        name: 'mongo',
        image: PINNED,
        ports: [27017],
        env: {},
        writablePaths: ['/data/db'],
        publishedPorts: [{ published: 47017, target: 27017 }],
      },
    ],
    serviceImageVolumes: noImageVolumes([{ image: PINNED }]),
    mounts: [
      {
        kind: 'nfs' as const,
        role: 'user-files' as const,
        mountPath: '/workspace',
        server: '10.0.0.2',
        exportPath: '/vol1/agents',
        subPath: 'agent-abc',
        readOnly: true,
      },
      {
        kind: 'nfs' as const,
        role: 'memory' as const,
        mountPath: '/memory',
        server: '10.0.0.3',
        exportPath: '/vol2',
        subPath: 'facts/agent-abc',
        readOnly: true,
      },
    ],
  };
  const unixProxy = {
    unixSocketPath: '/var/run/ax/proxy.sock',
    proxyAuthToken: 'f'.repeat(32),
    caCertPem: '-----BEGIN CERTIFICATE-----\nfake\n-----END CERTIFICATE-----\n',
    envMap: { [SLOT]: PH },
  };
  const tcpProxy = {
    endpoint: 'http://ax-next-proxy.ax-next.svc.cluster.local:8888',
    proxyAuthToken: 'f'.repeat(32),
    caCertPem: '-----BEGIN CERTIFICATE-----\ntcp-ca\n-----END CERTIFICATE-----\n',
    envMap: { [SLOT]: PH },
  };

  const unreservedEnvNames = (input: Parameters<typeof buildPodSpec>[1]) => {
    const spec = buildPodSpec('p', input, baseResolved());
    const env = (spec.spec as { containers: Array<{ env: Array<{ name: string }> }> })
      .containers[0]!.env;
    return env.map((e) => e.name).filter((n) => !isReservedCredentialEnvName(n));
  };

  it('every env name the pod spec stamps itself is reserved (unix-socket proxy)', () => {
    expect(unreservedEnvNames({ ...rich, proxyConfig: unixProxy })).toEqual([SLOT]);
  });

  it('every env name the pod spec stamps itself is reserved (TCP proxy)', () => {
    expect(unreservedEnvNames({ ...rich, proxyConfig: tcpProxy })).toEqual([SLOT]);
  });
});
