import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// TASK-1281: pnpm-workspace.yaml holds a 7-day minimumReleaseAge, so a freshly
// hijacked release can't land in our lockfile before the registry pulls it.
// Exemptions (minimumReleaseAgeExclude) are for urgent security pins only, and
// the rules for them live in .claude/skills/security-checklist/SKILL.md
// ("Release-age floor"). This guards the parts of those rules a machine can
// check without a clock: the floor is still on, every exemption names one
// exact version (a bare name would exempt every FUTURE release of the package,
// the hijacked one included), and every exemption says why and when it goes.
// It deliberately does NOT fail on a passed removal date: that would red every
// PR on a calendar day, for a change none of them made.
const root = fileURLToPath(new URL('../../', import.meta.url));

// Ask pnpm, not the YAML: what matters is what pnpm actually reads. An unset
// key prints nothing (measured, pnpm 10.33.2), which is the normal state of the
// exclude list once its last exemption is retired.
const pnpmConfig = (key) => {
  const out = execFileSync('pnpm', ['config', 'get', key, '--json'], { cwd: root, encoding: 'utf8' }).trim();
  return out === '' ? undefined : JSON.parse(out);
};

const workspaceYaml = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');

// The top-level `minimumReleaseAge: <n>` in the file, if any. A trailing
// comment is fine; `10080# x` is not (YAML reads that as a string).
const floorIn = (text) => {
  const m = text.match(/^minimumReleaseAge:[ \t]*(\d+)(?:[ \t]+#.*)?[ \t]*$/m);
  return m ? Number(m[1]) : undefined;
};

it('reads the floor line the way YAML does', () => {
  expect(floorIn('minimumReleaseAge: 10080\n')).toBe(10080);
  expect(floorIn('minimumReleaseAge: 10080 # 7 days\n')).toBe(10080);
  expect(floorIn('minimumReleaseAge: 10080# 7 days\n')).toBeUndefined();
  expect(floorIn('nested:\n  minimumReleaseAge: 10080\n')).toBeUndefined();
  expect(floorIn('packages:\n  - x\n')).toBeUndefined();
});

const EXACT = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

it('keeps the 7-day release-age floor on', () => {
  // Both halves on purpose. The file is what everyone gets (a floor in a
  // developer's own ~/.npmrc would satisfy the pnpm read on that machine
  // alone), and pnpm's read proves pnpm actually parses the file's value.
  const inFile = floorIn(workspaceYaml);
  expect(inFile, 'no top-level numeric minimumReleaseAge in pnpm-workspace.yaml').toBeDefined();
  expect(inFile).toBeGreaterThanOrEqual(10080);
  expect(pnpmConfig('minimumReleaseAge')).toBeGreaterThanOrEqual(10080);
});

it('exempts only exact name@version entries, each with an advisory and a removal date', () => {
  const excluded = pnpmConfig('minimumReleaseAgeExclude') ?? [];
  const text = workspaceYaml.split('\n');

  const problems = [];
  for (const entry of excluded) {
    if (!EXACT.test(entry)) {
      problems.push(`${entry}: not one exact name@version`);
      continue;
    }
    const at = text.findIndex((line) => [`- ${entry}`, `- '${entry}'`, `- "${entry}"`].includes(line.trim()));
    if (at === -1) {
      problems.push(`${entry}: not found as a list item in pnpm-workspace.yaml`);
      continue;
    }
    // The comment block directly above the entry.
    const comment = [];
    for (let i = at - 1; i >= 0 && text[i].trim().startsWith('#'); i--) comment.unshift(text[i]);
    const why = comment.join(' ');
    if (!/\b(GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}|CVE-\d{4}-\d+)\b/.test(why)) {
      problems.push(`${entry}: comment above it names no GHSA-/CVE- advisory`);
    }
    if (!/remove on or after \d{4}-\d{2}-\d{2}\b/.test(why)) {
      problems.push(`${entry}: comment above it has no "remove on or after YYYY-MM-DD"`);
    }
  }
  expect(problems).toEqual([]);
});
