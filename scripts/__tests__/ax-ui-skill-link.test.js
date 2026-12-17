// Guard: the ax-ui skill is loaded through a symlink, not a copy.
//
// The skill lives with the design system, in packages/ui/skill/ax-ui/, next to
// the generator that writes its references (packages/ui/scripts/build-skill.ts)
// and the test that fails when they drift. `.claude/skills/ax-ui` is a relative
// symlink to it, so Claude Code finds the skill where it looks and there is
// still one copy. A copied directory would load fine and go stale silently, and
// an absolute link would point into one developer's checkout. The link also
// keeps the write guard honest: scripts/hooks/guard-ds-writes.mjs resolves real
// paths, so an edit through the link still needs `.ax-ds-task`.
import { lstatSync, readlinkSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LINK = join(REPO_ROOT, '.claude', 'skills', 'ax-ui');

describe('.claude/skills/ax-ui', () => {
  it('is a relative symlink to packages/ui/skill/ax-ui', () => {
    expect(lstatSync(LINK).isSymbolicLink()).toBe(true);
    expect(readlinkSync(LINK)).toBe('../../packages/ui/skill/ax-ui');
  });

  it('resolves to the skill', () => {
    expect(statSync(join(LINK, 'SKILL.md')).isFile()).toBe(true);
  });
});
