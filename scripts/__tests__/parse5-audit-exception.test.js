import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// GHSA-wp8c-jm64-5g84 (parse5 7.0.0 to before 8.1.1): two low surrogates in a
// row make parse() throw a RangeError, which crashes a process that lets it
// escape. The only fix is parse5 8.1.1, and moving @ax/frame-guard to parse5 8
// changes what it writes back and how much work it counts (14 of its guard
// tests fail), so the advisory is in pnpm.auditConfig.ignoreGhsas (Vinay's
// call, 2026-12-22) until frame-guard is migrated (TASK-1363).
//
// The ignore is harmless only while frame-guard is the single production user
// of parse5 7, and it turns the throw into a `parse_error` refusal
// (packages/frame-guard/src/__tests__/prepare-html-surrogates.test.ts). If any
// other production path starts pulling in parse5 7, fail here so nobody ships
// it unnoticed.
const root = fileURLToPath(new URL('../../', import.meta.url));
const GHSA = 'GHSA-wp8c-jm64-5g84';
const FIXED = [8, 1, 1];

const belowFixed = (version) => {
  const parts = String(version).split(/[.-]/).slice(0, 3).map(Number);
  for (let i = 0; i < 3; i++) {
    if (parts[i] !== FIXED[i]) return parts[i] < FIXED[i];
  }
  return false;
};

/**
 * Every production path to a parse5 below 8.1.1 whose direct parent is not
 * @ax/frame-guard, in a `pnpm list -r --prod --depth Infinity --json` listing.
 *
 * Two things make this harder than the dev-only guards' walk:
 * - pnpm prints a package in full only the first time; later copies come back
 *   `deduped: true` with no children. So children are indexed from the first
 *   full copy and a deduped node is expanded from that index.
 * - vitest (and the jsdom it pulls in, with its own parse5) shows up as
 *   "production" because @ax/memory-facts-contract lists vitest in
 *   `dependencies` and better-auth has it as an optional peer. A running host
 *   never loads vitest, so the walk stops there instead of allow-listing
 *   whatever sits under it. An allow-list made the result depend on which
 *   project pnpm happened to expand first (2026-12-23 review of #1342).
 */
function disallowedParse5Paths(projects) {
  const index = new Map();
  const indexAll = (deps) => {
    for (const [name, info] of Object.entries(deps ?? {})) {
      const key = `${name}@${info?.version}`;
      if (!info?.deduped && info?.dependencies && !index.has(key)) {
        index.set(key, info.dependencies);
        indexAll(info.dependencies);
      }
    }
  };
  for (const p of projects) indexAll(p.dependencies);

  const seen = new Set();
  const found = [];
  let visited = 0;
  const walk = (deps, trail) => {
    for (const [name, info] of Object.entries(deps ?? {})) {
      visited++;
      if (name === 'vitest') continue;
      const key = `${name}@${info?.version}`;
      if (name === 'parse5' && belowFixed(info?.version)) {
        const parent = trail[trail.length - 1] ?? '';
        if (!/^@ax\/frame-guard(@|$)/.test(parent)) found.push([...trail, key].join(' > '));
      }
      if (seen.has(key)) continue;
      seen.add(key);
      const children = info?.deduped ? index.get(key) : info?.dependencies;
      walk(children, [...trail, key]);
    }
  };
  for (const p of projects) walk(p.dependencies, [p.name]);
  return { found, visited };
}

describe('disallowedParse5Paths', () => {
  const frameGuard = { version: 'link:../frame-guard', dependencies: { parse5: { version: '7.3.0' } } };
  it('allows parse5 7 directly under frame-guard, however it is reached', () => {
    const projects = [
      { name: '@ax/frame-guard', dependencies: { parse5: { version: '7.3.0' } } },
      { name: '@ax/attachments', dependencies: { '@ax/frame-guard': frameGuard } },
    ];
    expect(disallowedParse5Paths(projects).found).toEqual([]);
  });

  it('stops at vitest, so jsdom under it is not a production path', () => {
    const jsdom = { version: '26.1.0', dependencies: { parse5: { version: '7.3.0' } } };
    const projects = [{ name: 'a', dependencies: { vitest: { version: '5.0.3', dependencies: { jsdom } } } }];
    expect(disallowedParse5Paths(projects).found).toEqual([]);
  });

  it('expands a deduped node from its first full copy, even when that copy sat under vitest', () => {
    const jsdomFull = { version: '26.1.0', dependencies: { parse5: { version: '7.3.0' } } };
    const projects = [
      { name: 'first', dependencies: { vitest: { version: '5.0.3', dependencies: { jsdom: jsdomFull } } } },
      { name: 'later', dependencies: { jsdom: { version: '26.1.0', deduped: true } } },
    ];
    expect(disallowedParse5Paths(projects).found).toEqual(['later > jsdom@26.1.0 > parse5@7.3.0']);
  });

  it('passes a fixed parse5 anywhere', () => {
    const projects = [{ name: 'a', dependencies: { parse5: { version: '8.1.1' } } }];
    expect(disallowedParse5Paths(projects).found).toEqual([]);
  });
});

it('ignores the parse5 advisory only while frame-guard keeps its refusal test, and runs it', () => {
  const manifest = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'));
  expect(manifest.pnpm.auditConfig.ignoreGhsas).toContain(GHSA);
  const test = readFileSync(
    `${root}/packages/frame-guard/src/__tests__/prepare-html-surrogates.test.ts`,
    'utf8',
  );
  expect(test).toContain(GHSA);
  expect(test).toContain("reason: 'parse_error'");
  // A skipped refusal test would keep the text match above green.
  expect(test).not.toMatch(/\.(skip|todo|only)\b/);
});

it('keeps frame-guard the only production path to a parse5 below 8.1.1', () => {
  const projects = JSON.parse(
    execFileSync('pnpm', ['list', '-r', '--prod', '--depth', 'Infinity', '--json'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    }),
  );
  const { found, visited } = disallowedParse5Paths(projects);
  // A listing that came back empty would make "no other path" vacuous.
  expect(visited).toBeGreaterThan(50);
  expect(found).toEqual([]);
});
