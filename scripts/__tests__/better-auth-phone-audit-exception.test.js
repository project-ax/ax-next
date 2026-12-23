import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// GHSA-q747-mqgr-4gh7 (better-auth >= 0.4.12-beta.7, < 1.7.16): the phone-number
// plugin can save a phone number on an account before anyone proves they own it,
// and its codes share a namespace with other flows. Only apps that use that
// plugin are affected. We don't: @ax/auth-better loads one plugin of its own
// (refuseMalformedHost) and nothing from `better-auth/plugins`.
//
// We can't simply take 1.7.16. In 1.7.16 better-auth's router swallows the error
// our onAPIError hook rethrows, so it never reaches forwardToBetterAuth's
// code-only catch, and better-call writes the whole error to stderr instead,
// reset token and database message included. better-auth-lines.test.ts
// (TASK-1053) fails on it. So better-auth stays on 1.7.7 and the advisory is in
// pnpm.auditConfig.ignoreGhsas (Vinay's call, 2026-12-22) until that log path is
// reworked (follow-up card).
//
// The ignore is harmless only while nothing uses the phone-number plugin. If any
// first-party source starts importing it, fail here.
const root = fileURLToPath(new URL('../../', import.meta.url));
const GHSA = 'GHSA-q747-mqgr-4gh7';

function sourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '__tests__') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx|js|mjs)$/.test(name)) out.push(path);
  }
  return out;
}

it('keeps the better-auth advisory ignored only while the exception is recorded', () => {
  const manifest = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'));
  expect(manifest.pnpm.auditConfig.ignoreGhsas).toContain(GHSA);
});

it('never uses better-auth\'s phone-number plugin while its advisory is ignored', () => {
  const files = [];
  for (const top of ['packages', 'presets']) {
    for (const pkg of readdirSync(`${root}/${top}`)) {
      const src = `${root}/${top}/${pkg}/src`;
      try {
        if (statSync(src).isDirectory()) sourceFiles(src, files);
      } catch {
        // a package with no src directory
      }
    }
  }
  // An empty walk would make "nobody uses it" vacuous.
  expect(files.length).toBeGreaterThan(500);
  const users = files.filter((file) => {
    const text = readFileSync(file, 'utf8');
    return /phoneNumber\s*\(|['"]better-auth\/plugins\/phone-number['"]|['"]better-auth\/plugins['"]/.test(text);
  });
  expect(users).toEqual([]);
});

it('keeps every installed better-auth below the version whose log path we have not adapted to', () => {
  // When someone moves to 1.7.16 or later, this fails: drop the ignore and this
  // file in the same change, once better-auth-lines.test.ts passes on it.
  const out = execFileSync('pnpm', ['list', '-r', '--depth', '0', '--json', 'better-auth'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const versions = new Set();
  for (const p of JSON.parse(out)) {
    for (const section of ['dependencies', 'devDependencies']) {
      const v = p[section]?.['better-auth']?.version;
      if (v) versions.add(v);
    }
  }
  expect([...versions]).toEqual(['1.7.7']);
});
