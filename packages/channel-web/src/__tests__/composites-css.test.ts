// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import { describe, expect, it } from 'vitest';
import compositesConfig from '../../tailwind.composites.config';

const root = fileURLToPath(new URL('../..', import.meta.url));
const compositesDir = join(root, 'src/composites');
const cssPath = join(compositesDir, 'composites.css');

async function compile(): Promise<postcss.Root> {
  const result = await postcss([tailwindcss()]).process(readFileSync(cssPath, 'utf8'), { from: cssPath });
  return result.root;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === '__tests__' ? [] : walk(p);
    return p.endsWith('.tsx') && !p.endsWith('.test.tsx') ? [p] : [];
  });
}

// Same helpers as packages/ui/src/__tests__/classes.test.ts.
const escapeSelector = (cls: string): string => cls.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const selectorRe = (cls: string): RegExp => new RegExp(escapeRegExp(`.${escapeSelector(cls)}`) + '(?![\\w-])');

describe('composites.css', () => {
  it('compiles only ax- utilities', async () => {
    const root = await compile();
    const selectors: string[] = [];
    root.walkRules((rule) => {
      if (rule.parent?.type === 'atrule' && /keyframes$/.test((rule.parent as postcss.AtRule).name)) return;
      selectors.push(...rule.selectors);
    });
    for (const sel of selectors) expect(sel).toMatch(/^\.(?:[a-z-]+\\:)*ax-/);
  });

  it('compiles every ax- class a composite uses', async () => {
    const css = (await compile()).toString();
    const files = walk(compositesDir);
    // Not vacuous: an empty walk would pass every class check below.
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const tokens = new Set<string>();
      for (const lit of readFileSync(file, 'utf8').match(/(['"`])(?:(?!\1).)*\1/g) ?? []) {
        for (const m of lit.match(/\b(?:[a-z-]+:)*ax-[\w-]+/g) ?? []) tokens.add(m);
      }
      for (const cls of tokens) expect(css, `${file}: ${cls}`).toMatch(selectorRe(cls));
    }
  });

  it('the restricted preset generates no default-scale or unprefixed class', async () => {
    const config = {
      ...compositesConfig,
      content: [{ raw: 'p-4 ax-p-4 text-sm ax-text-sm bg-white ax-bg-white ax-p-md ax-text-meta' }],
    };
    const result = await postcss([tailwindcss(config)]).process('@tailwind utilities;', { from: undefined });
    expect(result.css).toContain('.ax-p-md');
    expect(result.css).toContain('.ax-text-meta');
    for (const re of [/\.p-4\b/, /\.ax-p-4\b/, /\.text-sm\b/, /\.ax-text-sm\b/, /\.bg-white\b/, /\.ax-bg-white\b/]) {
      expect(result.css).not.toMatch(re);
    }
  });

  it('main.tsx loads composites.css right after index.css', () => {
    const main = readFileSync(join(root, 'src/main.tsx'), 'utf8');
    const a = main.indexOf("import './index.css';");
    const b = main.indexOf("import './composites/composites.css';");
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a);
  });

  it("the legacy build doesn't scan composites", () => {
    expect(readFileSync(join(root, 'tailwind.config.ts'), 'utf8')).toContain("'!./src/composites/**'");
  });
});
