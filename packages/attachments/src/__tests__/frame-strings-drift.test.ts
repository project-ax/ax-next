import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { topLevelWrapper } from '../artifacts/content-origin.js';

// The wrapper page (TASK-1084) frames an artifact exactly the way the app does: the same `sandbox` and the same
// `allow`. The two sets of strings live in different packages, which may not import each other, so this reads the
// app's source as text (the same way artifacts-theme.test.ts reads channel-web's CSS) and checks the wrapper's
// markup carries the literals. If the app's frame changes and the wrapper's does not, a tab would get a looser or
// stricter frame than the viewer does, and this fails.

const readChannelWeb = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(`../../../channel-web/src/${rel}`, import.meta.url)), 'utf8');

/** The value of `const <name> = '<literal>'` or `"<literal>"` in a source file; fails loudly if the shape moved. */
function literalOf(source: string, name: string): string {
  const m = new RegExp(`const ${name} = (?:'([^']*)'|"([^"]*)");`).exec(source);
  if (m === null) throw new Error(`${name} is no longer a plain string literal assignment in channel-web`);
  return m[1] ?? m[2] ?? '';
}

describe('the wrapper page frames an artifact the way the app does', () => {
  const { html } = topLevelWrapper('https://content.example', 'tok');
  const attr = (name: string): string | undefined => new RegExp(` ${name}="([^"]*)"`).exec(html)?.[1];

  it("the frame's sandbox is the viewer's (ArtifactPreview IFRAME_SANDBOX)", () => {
    const app = literalOf(readChannelWeb('components/workspace/ArtifactPreview.tsx'), 'IFRAME_SANDBOX');
    expect(app).not.toBe('');
    expect(attr('sandbox')).toBe(app);
  });

  it("the frame's allow is the app's untrusted-frame policy (visual-doc UNTRUSTED_FRAME_ALLOW)", () => {
    const app = literalOf(readChannelWeb('components/workspace/visual/visual-doc.ts'), 'UNTRUSTED_FRAME_ALLOW');
    expect(app).not.toBe('');
    expect(attr('allow')).toBe(app);
  });
});
