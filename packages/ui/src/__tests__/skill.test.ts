import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cell, renderSkillReferences } from '../../scripts/build-skill.js';
import * as ui from '../index.js';

const skill = fileURLToPath(new URL('../../skill/ax-ui/', import.meta.url));
const read = (rel: string): string => (existsSync(skill + rel) ? readFileSync(skill + rel, 'utf8') : '');

// The runtime module's PascalCase keys: every PascalCase value export of index.ts, whatever its form (a function, a
// memo or forwardRef component). build-skill.ts finds its components with the TypeScript checker; this asks the
// module itself, so the two can't quietly disagree about what a component is.
const components = Object.keys(ui).filter((name) => /^[A-Z]/.test(name));

describe('the ax-ui skill', { timeout: 60_000 }, () => {
  it('committed references are current', async () => {
    const rendered = await renderSkillReferences();
    expect(Object.keys(rendered).sort()).toEqual(['archetypes.md', 'patterns.md', 'tokens.md']);
    for (const [file, text] of Object.entries(rendered)) {
      expect(read(`references/${file}`), `references/${file} is stale: run pnpm --filter @project-ax/ui gen`).toBe(text);
    }
  });

  it('tokens.md says the phone size of each type role', () => {
    const tokens = read('references/tokens.md');
    expect(tokens).toMatch(/^\| `body` \| `size` \| `13px` \| `14px` \|/m);
    expect(tokens).toMatch(/^\| `title` \| `size` \| `18px` \| `18px` \|/m);
  });

  it('every public component is in exactly one reference', () => {
    const headings = ['archetypes.md', 'patterns.md'].flatMap((file) =>
      [...read(`references/${file}`).matchAll(/^### (\S+)$/gm)].map((m) => m[1]),
    );
    expect(components.length).toBeGreaterThan(50);
    for (const name of components) expect(headings.filter((h) => h === name), name).toHaveLength(1);
    // And no entry for a component the package no longer exports.
    expect(headings.filter((h) => h !== undefined && /^[A-Z]/.test(h) && !components.includes(h))).toEqual([]);
  });

  it('SKILL.md is the skill', () => {
    const text = read('SKILL.md');
    const front = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';
    expect(front).toMatch(/^name: ax-ui$/m);
    expect(front).toMatch(/^description: \S/m);
    for (const file of ['archetypes.md', 'patterns.md', 'tokens.md']) {
      expect(text).toContain(`](references/${file})`);
      expect(existsSync(`${skill}references/${file}`), file).toBe(true);
    }
    const override = text.split('\n\n').find((p) => p.includes('overrides general design skills') && !p.startsWith('---'));
    expect(override).toBeDefined();
    for (const name of ['impeccable', 'frontend-design', 'shadcn']) expect(override).toContain(`\`${name}\``);
  });
});

describe('build-skill table cells', () => {
  it('escapes a pipe so it does not end the cell', () => {
    expect(cell('"a" | "b"')).toBe('"a" \\| "b"');
  });

  it('escapes a backslash first, so an escaped pipe in the text stays one cell', () => {
    // Without this, `a \| b` would become `a \\| b`: a literal backslash, then a cell break.
    expect(cell('a \\| b')).toBe('a \\\\\\| b');
    expect(cell('C:\\dir')).toBe('C:\\\\dir');
  });

  it('folds a multi-line doc comment onto one line', () => {
    expect(cell('one\n   two\n')).toBe('one two');
  });
});
