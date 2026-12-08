// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import { describe, expect, it } from 'vitest';
import compositesConfig from '../../tailwind.composites.config';
import { HIGHLIGHT_ATTR } from '../lib/thread-jump';

const root = fileURLToPath(new URL('../..', import.meta.url));
const compositesDir = join(root, 'src/composites');
const cssPath = join(compositesDir, 'composites.css');
const uiCssPath = createRequire(import.meta.url).resolve('@project-ax/ui/ui.css');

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

/** Every file under `dir`, skipping `__tests__` folders. */
function allFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === '__tests__' ? [] : allFiles(p);
    return [p];
  });
}

// A compiled selector is a preset class: variants, then an optional important `!` and negative `-`, then `ax-`.
const PRESET_SELECTOR = /^\.(?:[a-z-]+\\:)*(?:\\!)?-?ax-/;
// An ax- class token in source, keeping its `!`/`-` prefix: `md:!ax-p-md`, `-ax-mt-sm`.
const PRESET_TOKEN = /(?<![\w!-])(?:[a-z-]+:)*!?-?ax-[\w-]+/g;
const presetTokens = (literal: string): string[] => literal.match(PRESET_TOKEN) ?? [];

/** Transition classes in one string literal that have no `ax-duration-` class under the same variant prefix. */
function unpairedTransitions(literal: string): string[] {
  const variantOf = (token: string): string => token.slice(0, token.indexOf('ax-'));
  const tokens = presetTokens(literal);
  const durationVariants = new Set(tokens.filter((t) => /ax-duration-/.test(t)).map(variantOf));
  return tokens.filter((t) => /ax-transition(?!-none)/.test(t) && !durationVariants.has(variantOf(t)));
}

/** The at-rule chain a rule sits in (`@media (min-width: 768px)`), or '' at the top level. */
function contextOf(rule: postcss.Rule): string {
  const chain: string[] = [];
  for (let p = rule.parent; p && p.type !== 'root'; p = p.parent) {
    if (p.type === 'atrule') chain.unshift(`@${(p as postcss.AtRule).name} ${(p as postcss.AtRule).params}`);
  }
  return chain.join(' ');
}

interface Decl {
  selector: string;
  context: string;
  prop: string;
  value: string;
  index: number;
}

function declsOf(root: postcss.Root): Decl[] {
  const out: Decl[] = [];
  let index = 0;
  root.walkRules((rule) => {
    const context = contextOf(rule);
    if (/keyframes/.test(context)) return;
    index += 1;
    rule.walkDecls((d) => {
      for (const selector of rule.selectors) out.push({ selector, context, prop: d.prop, value: d.value, index });
    });
  });
  return out;
}

/**
 * composites.css loads after ui.css, so a rule it re-emits for a class ui.css also has moves that class
 * later in the cascade. That breaks a package component when ui.css has a later @media rule setting the
 * same property to another value: `ax-grid-cols-1` beats `md:ax-grid-cols-3`, `ax-animate-spin` beats
 * `motion-reduce:ax-animate-none`. Returns one line per hazard.
 */
function cascadeHazards(ui: postcss.Root, composites: postcss.Root): string[] {
  const uiDecls = declsOf(ui);
  const uiIndex = new Map<string, number>();
  for (const d of uiDecls) if (!uiIndex.has(`${d.context}|${d.selector}`)) uiIndex.set(`${d.context}|${d.selector}`, d.index);
  const hazards: string[] = [];
  for (const c of declsOf(composites)) {
    const at = uiIndex.get(`${c.context}|${c.selector}`);
    if (at === undefined) continue; // ui.css has no such class, so no package component uses it
    for (const u of uiDecls) {
      if (u.context === '' || u.context === c.context || u.index <= at) continue;
      if (u.prop === c.prop && u.value !== c.value) {
        hazards.push(`${c.selector} { ${c.prop} } overrides ${u.context} ${u.selector} for package components`);
      }
    }
  }
  return hazards;
}

// Same helpers as packages/ui/src/__tests__/classes.test.ts.
const escapeSelector = (cls: string): string => cls.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const selectorRe = (cls: string): RegExp => new RegExp(escapeRegExp(`.${escapeSelector(cls)}`) + '(?![\\w-])');

describe('composites folder', () => {
  it('holds only .tsx composites and composites.css (a .ts file escapes every ax-ui lint block)', () => {
    const files = allFiles(compositesDir).map((f) => relative(compositesDir, f).split('\\').join('/'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(f === 'composites.css' || f.endsWith('.tsx'), f).toBe(true);
  });
});

describe('preset class matching', () => {
  it('accepts important and negative preset selectors', () => {
    for (const sel of ['.ax-flex', '.md\\:ax-gap-md', '.-ax-mt-sm', '.\\!ax-p-md', '.md\\:\\!ax-p-md', '.md\\:-ax-mt-sm']) {
      expect(sel).toMatch(PRESET_SELECTOR);
    }
    for (const sel of ['.flex', '.p-4', '.\\!p-4', '.-mt-2', '.md\\:p-4']) expect(sel).not.toMatch(PRESET_SELECTOR);
  });

  it('keeps the ! and - prefix on a source token', () => {
    expect(presetTokens("'ax-flex -ax-mt-sm !ax-p-md md:!ax-p-lg hover:-ax-mt-xs group-hover:ax-text-fg'")).toEqual([
      'ax-flex',
      '-ax-mt-sm',
      '!ax-p-md',
      'md:!ax-p-lg',
      'hover:-ax-mt-xs',
      'group-hover:ax-text-fg',
    ]);
    expect(presetTokens("'flex wax-y my-ax-z'")).toEqual([]);
  });
});

describe('composites.css', () => {
  it('compiles only ax- utilities', async () => {
    const root = await compile();
    const selectors: string[] = [];
    root.walkRules((rule) => {
      if (rule.parent?.type === 'atrule' && /keyframes$/.test((rule.parent as postcss.AtRule).name)) return;
      selectors.push(...rule.selectors);
    });
    for (const sel of selectors) expect(sel).toMatch(PRESET_SELECTOR);
  });

  it('compiles every ax- class a composite uses', async () => {
    const css = (await compile()).toString();
    const files = walk(compositesDir);
    // Not vacuous: an empty walk would pass every class check below.
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const tokens = new Set<string>();
      for (const lit of readFileSync(file, 'utf8').match(/(['"`])(?:(?!\1).)*\1/g) ?? []) {
        for (const m of presetTokens(lit)) tokens.add(m);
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

  it("re-emits no class that would override a ui.css @media variant in package components", async () => {
    const ui = postcss.parse(readFileSync(uiCssPath, 'utf8'));
    expect(cascadeHazards(ui, await compile())).toEqual([]);
  });

  it('the cascade guard catches a responsive or reduced-motion override', async () => {
    const ui = postcss.parse(readFileSync(uiCssPath, 'utf8'));
    const fixture = async (raw: string): Promise<postcss.Root> => {
      const config = { ...compositesConfig, content: [{ raw }] };
      return (await postcss([tailwindcss(config)]).process('@tailwind utilities;', { from: undefined })).root;
    };
    const hazards = cascadeHazards(ui, await fixture('ax-grid-cols-1 ax-animate-spin'));
    expect(hazards.some((h) => h.startsWith('.ax-grid-cols-1 ') && h.includes('md\\:ax-grid-cols-2'))).toBe(true);
    expect(hazards.some((h) => h.startsWith('.ax-grid-cols-1 ') && h.includes('lg\\:ax-grid-cols-2'))).toBe(true);
    expect(hazards.some((h) => h.startsWith('.ax-animate-spin ') && h.includes('motion-reduce\\:ax-animate-none'))).toBe(true);
    // A media rule moved past a later one: md:ax-grid-cols-1 would then beat lg:ax-grid-cols-3.
    expect(cascadeHazards(ui, await fixture('md:ax-grid-cols-1')).some((h) => h.includes('lg\\:ax-grid-cols-3'))).toBe(true);
    // Same value as the variant, so nothing changes: today's composite uses this one.
    expect(cascadeHazards(ui, await fixture('ax-min-w-none ax-flex ax-text-fg'))).toEqual([]);
    // The last media block has nothing after it to override.
    expect(cascadeHazards(ui, await fixture('lg:ax-grid-cols-1'))).toEqual([]);
  });

  it('main.tsx loads composites.css right after index.css', () => {
    const main = readFileSync(join(root, 'src/main.tsx'), 'utf8');
    const a = main.indexOf("import './index.css';");
    const b = main.indexOf("import './composites/composites.css';");
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a);
  });

  it('every transition class in a composite literal has a duration beside it (the preset has no default one, so a bare transition snaps)', () => {
    const files = walk(compositesDir);
    expect(files.length).toBeGreaterThan(0);
    const unpaired = files.flatMap((file) =>
      (readFileSync(file, 'utf8').match(/(['"`])(?:(?!\1).)*\1/g) ?? []).flatMap((lit) =>
        unpairedTransitions(lit).map((t) => `${relative(compositesDir, file)}: ${t}`),
      ),
    );
    expect(unpaired).toEqual([]);
  });

  it('the duration guard pairs by literal and variant, not by first matching line', () => {
    expect(unpairedTransitions("'motion-safe:ax-transition-colors motion-safe:ax-duration-fast'")).toEqual([]);
    // No duration at all, even if some other literal elsewhere has one.
    expect(unpairedTransitions("'motion-safe:ax-transition-colors ax-flex'")).toEqual(['motion-safe:ax-transition-colors']);
    // A duration under another variant does not cover it.
    expect(unpairedTransitions("'motion-safe:ax-transition-colors ax-duration-fast'")).toEqual(['motion-safe:ax-transition-colors']);
    expect(unpairedTransitions("'ax-transition ax-duration-base'")).toEqual([]);
    expect(unpairedTransitions("'ax-transition-none'")).toEqual([]);
  });

  it('every highlight: rule keys off the attribute thread-jump sets', async () => {
    const selectors: string[] = [];
    (await compile()).walkRules((rule) => {
      for (const sel of rule.selectors) if (/highlight\\:/.test(sel)) selectors.push(sel);
    });
    // Not vacuous: TurnAnchor uses the variant.
    expect(selectors.length).toBeGreaterThan(0);
    for (const sel of selectors) expect(sel.endsWith(`[${HIGHLIGHT_ATTR}]`), sel).toBe(true);
  });

  it("the legacy build doesn't scan composites", () => {
    expect(readFileSync(join(root, 'tailwind.config.ts'), 'utf8')).toContain("'!./src/composites/**'");
  });
});
