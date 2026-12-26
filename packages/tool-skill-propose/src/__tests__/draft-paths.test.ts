import { describe, it, expect } from 'vitest';
import { checkDraftPath, draftPrefix } from '../draft-paths.js';

// Drafts stage under `<root>/.skill-draft/<id>/`, where `root` is the session's own
// scratch root, a setting of the sandbox (`/tmp` in a pod). The executor passes the
// root it reads from; checkDraftPath validates the model's path against it.

const HOME = '/files';
const POD = '/tmp';
const SUBPROCESS = '/var/ax-ipc-1/ephemeral';

describe('draftPrefix', () => {
  it('builds the dotted `.skill-draft/` prefix under the active root', () => {
    expect(draftPrefix(POD)).toBe('/tmp/.skill-draft/');
    expect(draftPrefix(SUBPROCESS)).toBe('/var/ax-ipc-1/ephemeral/.skill-draft/');
  });

  it('normalizes a trailing slash on the root', () => {
    expect(draftPrefix('/tmp/')).toBe('/tmp/.skill-draft/');
  });
});

describe('checkDraftPath', () => {
  for (const root of [POD, SUBPROCESS]) {
    describe(`under root ${root}`, () => {
      const prefix = draftPrefix(root);

      it('accepts a valid draft dir and returns the skill id + relative dir', () => {
        const r = checkDraftPath(`${prefix}linear`, root);
        expect(r).toEqual({ ok: true, skillId: 'linear', relativeDir: '.skill-draft/linear' });
      });

      it('accepts a trailing slash', () => {
        const r = checkDraftPath(`${prefix}commit-style/`, root);
        expect(r).toEqual({
          ok: true,
          skillId: 'commit-style',
          relativeDir: '.skill-draft/commit-style',
        });
      });

      it('rejects an empty path', () => {
        expect(checkDraftPath('', root).ok).toBe(false);
      });

      it('rejects a path outside the active prefix', () => {
        expect(checkDraftPath(`${root}/artifacts/x`, root).ok).toBe(false);
        expect(checkDraftPath('/agent/.ax/draft-skills/linear', root).ok).toBe(false);
        expect(checkDraftPath('/etc/passwd', root).ok).toBe(false);
      });

      it('rejects a bare prefix with no id', () => {
        expect(checkDraftPath(prefix, root).ok).toBe(false);
        expect(checkDraftPath(prefix.slice(0, -1), root).ok).toBe(false);
      });

      it('rejects a nested path (only the <id> directory segment is allowed)', () => {
        expect(checkDraftPath(`${prefix}linear/SKILL.md`, root).ok).toBe(false);
        expect(checkDraftPath(`${prefix}linear/scripts/run.py`, root).ok).toBe(false);
      });

      it('rejects traversal', () => {
        expect(checkDraftPath(`${prefix}..`, root).ok).toBe(false);
        expect(checkDraftPath(`${prefix}../../etc`, root).ok).toBe(false);
      });

      it('rejects an id that fails the strict skill grammar', () => {
        expect(checkDraftPath(`${prefix}Linear`, root).ok).toBe(false);
        expect(checkDraftPath(`${prefix}1up`, root).ok).toBe(false);
        expect(checkDraftPath(`${prefix}my.skill`, root).ok).toBe(false);
        expect(checkDraftPath(`${prefix}my_skill`, root).ok).toBe(false);
        expect(checkDraftPath(`${prefix}${'a'.repeat(65)}`, root).ok).toBe(false);
      });
    });
  }

  // A refused draft would stay there, and other people's turns can read the home.
  it('rejects a draft in the agent’s home', () => {
    expect(checkDraftPath(`${HOME}/.skill-draft/linear`, POD).ok).toBe(false);
  });
});
