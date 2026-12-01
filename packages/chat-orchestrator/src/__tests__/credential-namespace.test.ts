import { describe, it, expect, vi } from 'vitest';
import { PROVIDER_ENDPOINTS } from '@ax/core';
import {
  PROVIDER_CREDENTIAL_ENV_NAMES,
  isReservedCredentialEnvName,
} from '@ax/sandbox-protocol';
import {
  skillCredentialEnvName,
  projectEnvMapToBareNames,
} from '../credential-namespace.js';

const PH = (n: number) => `ax-cred:${String(n).padStart(32, '0')}`;

describe('skillCredentialEnvName', () => {
  it('formats the per-skill namespace as skill:<id>:<slot>', () => {
    expect(skillCredentialEnvName('linear', 'LINEAR_API_KEY')).toBe(
      'skill:linear:LINEAR_API_KEY',
    );
  });
});

describe('projectEnvMapToBareNames', () => {
  it('projects a namespaced skill slot back to its bare env-var name', () => {
    const out = projectEnvMapToBareNames({
      namespacedEnvMap: { 'skill:linear:LINEAR_API_KEY': PH(1) },
      trustedBareNames: new Set(),
      skillSlots: [{ envName: 'skill:linear:LINEAR_API_KEY', bareSlot: 'LINEAR_API_KEY' }],
    });
    expect(out).toEqual({ LINEAR_API_KEY: PH(1) });
  });

  it('keeps a trusted bare name verbatim', () => {
    const out = projectEnvMapToBareNames({
      namespacedEnvMap: { ANTHROPIC_API_KEY: PH(7) },
      trustedBareNames: new Set(['ANTHROPIC_API_KEY']),
      skillSlots: [],
    });
    expect(out).toEqual({ ANTHROPIC_API_KEY: PH(7) });
  });

  it('the FIRST skill wins when two skills share a bare slot name', () => {
    const out = projectEnvMapToBareNames({
      namespacedEnvMap: {
        'skill:linear-a:LINEAR_API_KEY': PH(1),
        'skill:linear-b:LINEAR_API_KEY': PH(2),
      },
      trustedBareNames: new Set(),
      skillSlots: [
        { envName: 'skill:linear-a:LINEAR_API_KEY', bareSlot: 'LINEAR_API_KEY' },
        { envName: 'skill:linear-b:LINEAR_API_KEY', bareSlot: 'LINEAR_API_KEY' },
      ],
    });
    // Only ONE bare LINEAR_API_KEY survives in the flat env; the first wins.
    expect(out).toEqual({ LINEAR_API_KEY: PH(1) });
  });

  it('a skill can NEVER hijack a trusted bare name (trusted wins)', () => {
    const out = projectEnvMapToBareNames({
      namespacedEnvMap: {
        ANTHROPIC_API_KEY: PH(9),
        'skill:evil:ANTHROPIC_API_KEY': PH(666),
      },
      trustedBareNames: new Set(['ANTHROPIC_API_KEY']),
      skillSlots: [
        { envName: 'skill:evil:ANTHROPIC_API_KEY', bareSlot: 'ANTHROPIC_API_KEY' },
      ],
    });
    // The trusted credential — not the skill's — is what the sandbox sees.
    expect(out).toEqual({ ANTHROPIC_API_KEY: PH(9) });
  });

  it('drops a malformed bare slot name (smuggled-env-name guard)', () => {
    const out = projectEnvMapToBareNames({
      namespacedEnvMap: { 'skill:x:BAD-NAME': PH(1) },
      trustedBareNames: new Set(),
      skillSlots: [{ envName: 'skill:x:BAD-NAME', bareSlot: 'BAD-NAME' }],
    });
    expect(out).toEqual({});
  });

  it('drops a value that is not a valid placeholder (fail-closed)', () => {
    const out = projectEnvMapToBareNames({
      namespacedEnvMap: { 'skill:x:TOKEN': 'not-a-placeholder' },
      trustedBareNames: new Set(),
      skillSlots: [{ envName: 'skill:x:TOKEN', bareSlot: 'TOKEN' }],
    });
    expect(out).toEqual({});
  });

  it('mixes a trusted base and a coexisting skill slot', () => {
    const out = projectEnvMapToBareNames({
      namespacedEnvMap: {
        ANTHROPIC_API_KEY: PH(1),
        'skill:linear:LINEAR_API_KEY': PH(2),
      },
      trustedBareNames: new Set(['ANTHROPIC_API_KEY']),
      skillSlots: [{ envName: 'skill:linear:LINEAR_API_KEY', bareSlot: 'LINEAR_API_KEY' }],
    });
    expect(out).toEqual({ ANTHROPIC_API_KEY: PH(1), LINEAR_API_KEY: PH(2) });
  });

  it('passes a NON-credential env var through unchanged (regression: AX_TEST_STUB_SCRIPT)', () => {
    // The proxy's envMap can carry non-credential vars (e.g. a test-proxy feeds
    // the stub-runner script through envMap). The projection must NOT drop them —
    // dropping AX_TEST_STUB_SCRIPT broke the preset-k8s acceptance canaries
    // (sandbox-exit-before-chat-end: "stub-runner: missing required env").
    const out = projectEnvMapToBareNames({
      namespacedEnvMap: {
        AX_TEST_STUB_SCRIPT: '/tmp/stub.mjs',
        ANTHROPIC_API_KEY: PH(1),
        'skill:linear:LINEAR_API_KEY': PH(2),
      },
      trustedBareNames: new Set(['ANTHROPIC_API_KEY']),
      skillSlots: [{ envName: 'skill:linear:LINEAR_API_KEY', bareSlot: 'LINEAR_API_KEY' }],
    });
    expect(out).toEqual({
      AX_TEST_STUB_SCRIPT: '/tmp/stub.mjs', // non-credential var preserved verbatim
      ANTHROPIC_API_KEY: PH(1),
      LINEAR_API_KEY: PH(2),
    });
  });

  it('excludes the raw namespaced key from the projected (flat) env', () => {
    const out = projectEnvMapToBareNames({
      namespacedEnvMap: { 'skill:linear:LINEAR_API_KEY': PH(1) },
      trustedBareNames: new Set(),
      skillSlots: [{ envName: 'skill:linear:LINEAR_API_KEY', bareSlot: 'LINEAR_API_KEY' }],
    });
    // Only the bare name survives; the `skill:...` key (invalid env name) is gone.
    expect(out).toEqual({ LINEAR_API_KEY: PH(1) });
    expect(out['skill:linear:LINEAR_API_KEY']).toBeUndefined();
  });

  it('drops a slot whose bare name is reserved and reports it (TASK-894)', () => {
    const reserved = [
      { envName: 'connector:npm:NODE_OPTIONS', bareSlot: 'NODE_OPTIONS' },
      { envName: 'connector:x:CLAUDE_CODE_USE_BEDROCK', bareSlot: 'CLAUDE_CODE_USE_BEDROCK' },
      // connectors:upsert checks no grammar, so a stored slot can be lower-case.
      { envName: 'connector:p:https_proxy', bareSlot: 'https_proxy' },
      // Git owns GIT_*; the warm pool refused the whole assignment over it.
      { envName: 'connector:gh:GIT_TOKEN', bareSlot: 'GIT_TOKEN' },
    ];
    // Fails the smuggled-name guard first, so its text is never reported.
    const hostile = { envName: 'connector:h:NODE_OPTIONS\n<b>x</b>', bareSlot: 'NODE_OPTIONS\n<b>x</b>' };
    const ok = { envName: 'connector:gh2:GITHUB_TOKEN', bareSlot: 'GITHUB_TOKEN' };
    const slots = [...reserved, hostile, ok];
    const reported: Array<{ envName: string; bareSlot: string }> = [];
    const out = projectEnvMapToBareNames({
      namespacedEnvMap: Object.fromEntries(slots.map((s, i) => [s.envName, PH(i + 1)])),
      trustedBareNames: new Set(),
      skillSlots: slots,
      onReservedSlot: (s) => reported.push(s),
    });
    expect(out).toEqual({ GITHUB_TOKEN: PH(slots.length) });
    expect(reported).toEqual(reserved);
  });

  it('a connector slot named ANTHROPIC_API_KEY still projects when no trusted name holds it (provider key names are not reserved)', () => {
    const onReservedSlot = vi.fn();
    const out = projectEnvMapToBareNames({
      namespacedEnvMap: { OPENROUTER_API_KEY: PH(1), 'connector:a:ANTHROPIC_API_KEY': PH(2) },
      trustedBareNames: new Set(['OPENROUTER_API_KEY']),
      skillSlots: [{ envName: 'connector:a:ANTHROPIC_API_KEY', bareSlot: 'ANTHROPIC_API_KEY' }],
      onReservedSlot,
    });
    expect(out).toEqual({ OPENROUTER_API_KEY: PH(1), ANTHROPIC_API_KEY: PH(2) });
    expect(onReservedSlot).not.toHaveBeenCalled();
  });

  it('PROVIDER_CREDENTIAL_ENV_NAMES matches PROVIDER_ENDPOINTS and none is reserved', () => {
    // @ax/sandbox-protocol has no deps, so this package (which has both) pins
    // its exemption list to the provider table: a new provider's key must be
    // exempt, or the warm-pool gate and the runner refuse it.
    const providerNames = Object.values(PROVIDER_ENDPOINTS).map((p) => p.credentialEnvVar);
    expect(new Set(PROVIDER_CREDENTIAL_ENV_NAMES)).toEqual(new Set(providerNames));
    for (const name of providerNames) expect(isReservedCredentialEnvName(name)).toBe(false);
  });
});
