import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OFFLINE_ENV, stripClaudeCodeEnv } from './real-sdk-env.js';

describe('stripClaudeCodeEnv', () => {
  // Where the CLI looks for a login. GitHub's machines set it, our sandboxes don't.
  it('drops XDG_CONFIG_HOME, so that the CLI looks in the home the test gives it', () => {
    expect(stripClaudeCodeEnv({ XDG_CONFIG_HOME: '/home/runner/.config', HOME: '/files' })).toEqual({ HOME: '/files' });
  });

  it('drops CLAUDECODE, CLAUDE_* and ANTHROPIC_* and keeps the rest', () => {
    const out = stripClaudeCodeEnv({
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CONFIG_DIR: '/parent/cfg',
      ANTHROPIC_BASE_URL: 'https://parent.example',
      ANTHROPIC_MODEL: 'parent-model',
      PATH: '/usr/bin',
      HOME: '/home/me',
      TMPDIR: '/tmp/x',
    });
    expect(out).toEqual({ PATH: '/usr/bin', HOME: '/home/me', TMPDIR: '/tmp/x' });
  });

  it('does not mutate its input', () => {
    const input: NodeJS.ProcessEnv = { CLAUDECODE: '1', PATH: '/usr/bin' };
    const out = stripClaudeCodeEnv(input);
    expect(input).toEqual({ CLAUDECODE: '1', PATH: '/usr/bin' });
    expect(out).not.toBe(input);
  });
});

// The three ways a test hands the spawned CLI the parent's env wholesale.
const PARENT_ENV_HANDOFF = [
  /\.\.\.\s*process\.env\b/, // { ...process.env }
  /\benv\s*:\s*process\.env\b/, // env: process.env
  /Object\.assign\([^)]*process\.env\b/, // Object.assign({}, process.env)
];

function handsOverParentEnv(source: string): boolean {
  return PARENT_ENV_HANDOFF.some((re) => re.test(source));
}

// The other way the CLI gets the parent env: no `env` at all, because the SDK's
// default is `process.env`. A spread scan cannot see an absence, so each file
// must also pass an `env:` built by `stripClaudeCodeEnv`, either directly or as the
// base of a literal (`env: { ...stripClaudeCodeEnv(), X: '1' }`). A file that builds
// its env from nothing (agent-files-guards) has to spread `OFFLINE_ENV` into it: the
// others get that from this process.
//
// FILE-LEVEL, not per call: one such `env:` anywhere in the file passes it. A
// file with two `query()` calls where only one sets `env` is not caught.
// Matching each call to its options is brittle (agent-files-guards builds its
// options in a separate function), so this checks only what it says.
const HELPER_BUILT_ENV = /\benv\s*:\s*(?:\{\s*\.\.\.\s*)?stripClaudeCodeEnv\(|\.\.\.\s*OFFLINE_ENV\b/;

function passesHelperBuiltEnv(source: string): boolean {
  return HELPER_BUILT_ENV.test(source);
}

describe('real-SDK e2e tests', () => {
  it("can't reach the internet, whether a test passes the helper's env or none", () => {
    expect(process.env).toMatchObject(OFFLINE_ENV);
    expect(stripClaudeCodeEnv()).toMatchObject(OFFLINE_ENV);
  });

  it('the scan catches each way of handing over the parent env, and not the helper', () => {
    for (const bad of [
      'env: { ...process.env, X: "1" }',
      'env: process.env,',
      'const env = Object.assign({}, process.env, { X: "1" });',
    ]) {
      expect(handsOverParentEnv(bad), bad).toBe(true);
    }
    for (const ok of [
      'env: { ...stripClaudeCodeEnv(), X: "1" }',
      'env: stripClaudeCodeEnv(process.env),',
      "const key = process.env['ANTHROPIC_API_KEY'];",
    ]) {
      expect(handsOverParentEnv(ok), ok).toBe(false);
    }
  });

  it('the env check fails a file that omits env, and passes each helper-built env', () => {
    for (const bad of [
      // No env at all: the SDK falls back to process.env.
      "const q = query({ prompt: 'hi', options: { cwd: dir, model: 'm' } });",
      // The helper is imported and called, but its result never reaches `env:`.
      "import { stripClaudeCodeEnv } from './real-sdk-env.js';\n" +
        'const base = stripClaudeCodeEnv();\n' +
        "const q = query({ prompt: 'hi', options: { cwd: dir } });",
      // An env built from nothing, which can reach the internet.
      "const q = query({ prompt: 'hi', options: { env: productionEnv(pod) } });",
    ]) {
      expect(passesHelperBuiltEnv(bad), bad).toBe(false);
    }
    for (const ok of [
      'const productionEnv = () => ({ ...OFFLINE_ENV, HOME: files });',
      "const q = query({ prompt: 'hi', options: { env: {\n  ...stripClaudeCodeEnv(),\n  X: '1' } } });",
    ]) {
      expect(passesHelperBuiltEnv(ok), ok).toBe(true);
    }
  });

  it('each real-SDK e2e file passes a helper-built env and none hands over process.env', () => {
    const dir = fileURLToPath(new URL('.', import.meta.url));
    const files = readdirSync(dir).filter((f) => /real-sdk.*\.e2e\.test\.ts$/.test(f));
    // Non-vacuity floor: a rename that stops matching must not pass silently.
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const file of files) {
      const source = readFileSync(`${dir}${file}`, 'utf8');
      expect(handsOverParentEnv(source), file).toBe(false);
      expect(passesHelperBuiltEnv(source), file).toBe(true);
    }
  });
});
