import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// GHSA-wp8c-jm64-5g84 (parse5 7.0.0 to before 8.1.1): two low surrogates in a
// row make parse() throw a RangeError, which crashes a process that lets it
// escape. The only fix is parse5 8.1.1, and moving @ax/frame-guard to parse5 8
// changes what it writes back and how much work it counts (14 of its guard
// tests fail), so the advisory is in pnpm.auditConfig.ignoreGhsas (Vinay's
// call, 2026-12-22) until frame-guard is migrated.
//
// The ignore is harmless only while frame-guard is the single production user
// of parse5 7, and it turns the throw into a `parse_error` refusal
// (packages/frame-guard/src/__tests__/prepare-html-surrogates.test.ts). If any
// other production path starts pulling in parse5 7, fail here so nobody ships
// it unnoticed.
const root = fileURLToPath(new URL('../../', import.meta.url));
const GHSA = 'GHSA-wp8c-jm64-5g84';
const FIXED = [8, 1, 1];

const below = (version) => {
  const parts = version.split(/[.-]/).slice(0, 3).map(Number);
  for (let i = 0; i < 3; i++) {
    if (parts[i] !== FIXED[i]) return parts[i] < FIXED[i];
  }
  return false;
};

it('ignores the parse5 advisory only while frame-guard keeps its refusal test', () => {
  const manifest = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'));
  expect(manifest.pnpm.auditConfig.ignoreGhsas).toContain(GHSA);
  const test = readFileSync(
    `${root}/packages/frame-guard/src/__tests__/prepare-html-surrogates.test.ts`,
    'utf8',
  );
  expect(test).toContain(GHSA);
  expect(test).toContain("reason: 'parse_error'");
});

it('keeps frame-guard the only production path to a parse5 below 8.1.1', () => {
  const projects = JSON.parse(
    execFileSync('pnpm', ['list', '-r', '--prod', '--depth', 'Infinity', '--json'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    }),
  );
  const seen = new Set();
  const found = [];
  let visited = 0;
  const walk = (deps, trail) => {
    for (const [name, info] of Object.entries(deps ?? {})) {
      visited++;
      const key = `${name}@${info?.version}`;
      if (name === 'parse5' && below(String(info?.version))) found.push([...trail, key].join(' > '));
      if (seen.has(key)) continue;
      seen.add(key);
      walk(info?.dependencies, [...trail, key]);
    }
  };
  for (const p of projects) walk(p.dependencies, [p.name]);
  // A listing that came back empty would make "no other path" vacuous.
  expect(visited).toBeGreaterThan(50);
  // frame-guard's own path must be there, or this test checks nothing.
  const viaFrameGuard = (path) => /(^| > )@ax\/frame-guard(@[^ ]+)? > parse5@[^>]+$/.test(path);
  // jsdom (and its parse5) also sits under vitest, which `pnpm list --prod`
  // reports as production: @ax/memory-facts-contract lists vitest in
  // `dependencies`, and better-auth has vitest as an optional peer that resolves
  // to the workspace's copy. A running host never loads vitest, so those paths
  // are test tooling. Anything else is a real production path.
  const viaVitest = (path) => / > vitest@[^ ]+ > /.test(path);
  expect(found.some(viaFrameGuard)).toBe(true);
  expect(found.filter((path) => !viaFrameGuard(path) && !viaVitest(path))).toEqual([]);
});
