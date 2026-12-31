import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// GHSA-g3hv-75wg-m249 (minimatch < 11.0.1, globparts ReDoS),
// GHSA-c859-jr93-m5j4 (minimatch 7.4.0–11.0.7, escape() output over-matches)
// GHSA-3g3m-2fjr-6pw4 (glob 9.0.0–14.0.1, AbortSignal bypass) and
// GHSA-c6wh-w8c3-cv3g (glob <= 14.0.5, an absolute `ignore` pattern is skipped
// when root/cwd contains braces; the 13.x/14.x copies are already overridden to
// 14.0.9+, glob 10 has no patched release) and
// GHSA-ph72-6qx5-m2gq (glob 10.4.0–15.0.4, `includeChildMatches: false` takes a
// folder's name for a pattern; neither consumer sets that option) are fixed only
// in new majors, so they sit in pnpm.auditConfig.ignoreGhsas.
// GHSA-p9q2-3w37-w9wr (minimatch 11.0.0–11.0.24, a crafted pattern takes seconds),
// GHSA-69rp-mmxg-f33g (minimatch 11.0.0–11.0.22 and the
// @isaacs/nonrecursive-glob-match 1.0.1–1.1.10 it uses, many odd names fill the
// memory) and GHSA-x3pc-7mcg-p4r2 (minimatch 11.0.8–11.0.13, a crafted pattern
// fills it) are there only until 11.0.25 is 7 days old. Storybook's build has the
// one copy of 11, and matches our own files with our own patterns. On or after
// 2027-01-02, drop all three and add the overrides
// "minimatch@>=11.0.0 <11.0.25": ">=11.0.25 <12.0.0" and
// "@isaacs/nonrecursive-glob-match@<1.1.11": ">=1.1.11 <2.0.0". minimatch 11 is
// an API rewrite (no makeRe/AST), so forcing it onto eslint's 10.x and glob
// 10's 9.x is not a safe override; and none of those 9.x/10.x consumers calls
// minimatch.escape() (glob 10 only re-exports it). That is only
// acceptable while both stay dev tooling: today minimatch arrives through
// eslint and glob through testcontainers' archiver. If a production dependency
// ever starts pulling either in, the exception stops being harmless — fail here
// so nobody ships it unnoticed. Same shape as braces-dev-only-audit-exception.
const root = fileURLToPath(new URL('../../', import.meta.url));
const projects = JSON.parse(
  execFileSync('pnpm', ['list', '-r', '--prod', '--depth', 'Infinity', '--json'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  }),
);

it.each(['minimatch', 'glob', '@isaacs/nonrecursive-glob-match'])('keeps the %s audit exception dev-only (no production path)', (pkg) => {
  const seen = new Set();
  const found = [];
  let visited = 0;
  const walk = (deps, trail) => {
    for (const [name, info] of Object.entries(deps ?? {})) {
      visited++;
      const key = `${name}@${info?.version}`;
      if (name === pkg) found.push([...trail, key].join(' > '));
      if (seen.has(key)) continue;
      seen.add(key);
      walk(info?.dependencies, [...trail, key]);
    }
  };
  for (const p of projects) walk(p.dependencies, [p.name]);
  // A listing that came back empty would make "no path" vacuous.
  expect(visited).toBeGreaterThan(50);
  expect(found).toEqual([]);
});
