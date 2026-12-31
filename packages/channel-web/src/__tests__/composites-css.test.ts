// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import compositesConfig from '../../tailwind.config';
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

const SIDES = ['top', 'right', 'bottom', 'left'];
const CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
const INLINE = ['left', 'right'];
const BLOCK = ['top', 'bottom'];
const LOGICAL_SIDES = ['inline-start', 'inline-end', 'block-start', 'block-end'];
/** Both physical sides a logical axis or side can land on: the package renders `dir="auto"` content. */
const physicalSides = (logical: string): string[] => (logical.startsWith('inline') ? INLINE : BLOCK);

const EXPANSIONS: Record<string, string[]> = {
  inset: SIDES,
  'inset-inline': INLINE,
  'inset-block': BLOCK,
  'border-radius': CORNERS.map((c) => `border-${c}-radius`),
  gap: ['row-gap', 'column-gap'],
  overflow: ['overflow-x', 'overflow-y'],
  flex: ['flex-grow', 'flex-shrink', 'flex-basis'],
  outline: ['outline-width', 'outline-style', 'outline-color'],
};
for (const logical of LOGICAL_SIDES) EXPANSIONS[`inset-${logical}`] = physicalSides(logical);
// A logical corner is a block side and an inline side, each of which can be either physical one: all four corners.
for (const logical of ['start-start', 'start-end', 'end-start', 'end-end']) {
  EXPANSIONS[`border-${logical}-radius`] = CORNERS.map((c) => `border-${c}-radius`);
}
for (const box of ['padding', 'margin']) {
  EXPANSIONS[box] = SIDES.map((s) => `${box}-${s}`);
  for (const axis of ['inline', 'block']) EXPANSIONS[`${box}-${axis}`] = physicalSides(axis).map((s) => `${box}-${s}`);
  for (const logical of LOGICAL_SIDES) EXPANSIONS[`${box}-${logical}`] = physicalSides(logical).map((s) => `${box}-${s}`);
}
for (const part of ['width', 'color', 'style']) {
  EXPANSIONS[`border-${part}`] = SIDES.map((s) => `border-${s}-${part}`);
  for (const axis of ['inline', 'block']) EXPANSIONS[`border-${axis}-${part}`] = physicalSides(axis).map((s) => `border-${s}-${part}`);
  for (const logical of LOGICAL_SIDES) EXPANSIONS[`border-${logical}-${part}`] = physicalSides(logical).map((s) => `border-${s}-${part}`);
}

/** The longhands a shorthand sets, and both physical sides of a logical one. Any other property is itself. */
const expandProps = (prop: string): string[] => EXPANSIONS[prop] ?? [prop];

/** CSS shorthands (and the logical ones): a property that sets other properties, so it overlaps them. */
const SHORTHAND =
  /^(?:margin|padding|inset|border|border-radius|border-width|border-color|border-style|border-(?:top|right|bottom|left)|overflow|gap|flex|flex-flow|outline|grid|grid-template|grid-area|grid-row|grid-column|font|background|transition|animation|text-decoration|list-style|columns|place-(?:content|items|self)|(?:margin|padding|inset|scroll-margin|scroll-padding)-(?:inline|block)|border-(?:inline|block)(?:-(?:start|end))?(?:-(?:width|color|style))?|scroll-(?:margin|padding))$/;
/** Shorthands ui.css emits that EXPANSIONS may leave out, and why. */
const UNEXPANDED_SHORTHANDS: Record<string, string> = {
  animation: 'no animation-* longhand classes are emitted, so it overlaps nothing but itself',
  transition: 'no transition-* shorthand is emitted; its longhands (transition-property, -duration) are themselves',
};

const intersects = (a: string[], b: string[]): boolean => a.some((p) => b.includes(p));

/**
 * The string literals of a source file that can hold classes. Adjacent literals joined by `+` become one
 * (`'ax-a ' + 'ax-b'`), also across parentheses; a non-literal operand ends the run. A template literal
 * counts as its whole raw text, so its static classes pair with literals written inside its `${}`; a class
 * name assembled by interpolation (`ax-p-${size}`) is not seen. Comments and JSX text are not literals.
 */
function stringLiteralsOf(fileName: string, source: string): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const isText = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
    ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
  const isPlus = (n: ts.Node): n is ts.BinaryExpression => ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken;
  const unparen = (n: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(n) ? unparen(n.expression) : n);
  const operandsOf = (n: ts.Expression): ts.Expression[] => {
    const e = unparen(n);
    return isPlus(e) ? [...operandsOf(e.left), ...operandsOf(e.right)] : [e];
  };
  const visit = (node: ts.Node): void => {
    if (isPlus(node)) {
      let run: string | null = null;
      for (const operand of operandsOf(node)) {
        if (isText(operand)) {
          run = (run ?? '') + operand.text;
          continue;
        }
        if (run !== null) out.push(run);
        run = null;
        visit(operand);
      }
      if (run !== null) out.push(run);
    } else if (isText(node)) {
      out.push(node.text);
    } else if (ts.isTemplateExpression(node)) {
      out.push(node.getText(sf));
      for (const span of node.templateSpans) visit(span.expression);
    } else {
      ts.forEachChild(node, visit);
    }
  };
  visit(sf);
  return out;
}

/** Every ordered pair of distinct preset tokens that share one string literal, as `"a b"`. */
function literalPairsOf(literals: string[]): Set<string> {
  const pairs = new Set<string>();
  for (const lit of literals) {
    const tokens = [...new Set(presetTokens(lit))];
    for (const a of tokens) for (const b of tokens) if (a !== b) pairs.add(`${a} ${b}`);
  }
  return pairs;
}

/** The package that ships ui.css keeps its sources next to it. */
const uiSrcDir = join(dirname(uiCssPath), 'src');

/** Source files of the package that ships ui.css, without tests and stories. */
function uiSources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === '__tests__' ? [] : uiSources(p);
    if (!/\.tsx?$/.test(n) || /\.stories\.tsx$|\.test\.|\.test-d\.ts$/.test(n)) return [];
    return [p];
  });
}

/** The class pairs a package element can carry together: classes that share a string literal in packages/ui/src. */
function packagePairs(): Set<string> {
  const files = uiSources(uiSrcDir);
  // Not vacuous: an empty walk would pair nothing and so flag nothing.
  expect(files.length).toBeGreaterThan(0);
  return literalPairsOf(files.flatMap((f) => stringLiteralsOf(f, readFileSync(f, 'utf8'))));
}

// A pseudo-class (`:hover`, `:has(...)`) or attribute (`[aria-selected="true"]`) suffix, never `::before` or a combinator.
const STATE_SUFFIX = /^(?:\[[^\]\s]*\]|:[a-z-]+(?:\((?:[^()]|\([^()]*\))*\))?)*$/;

/**
 * The one class a selector names, escapes undone, and the state suffix after it (`.hover\:ax-x:hover` is
 * `hover:ax-x` + `:hover`). Null for a pseudo-element (`::before`) or a combinator (`.group:hover .x`,
 * `> * ~ *`): those rules are not paired.
 */
function simpleOf(selector: string): { cls: string; suffix: string } | null {
  const m = /^\.((?:\\.|[\w-])+)(.*)$/.exec(selector);
  if (!m || !STATE_SUFFIX.test(m[2] ?? '')) return null;
  return { cls: (m[1] ?? '').replace(/\\(.)/g, '$1'), suffix: m[2] ?? '' };
}

/** The box a selector styles: '' for the element itself, or its pseudo-element (`::after`), a box of its own. */
const boxOf = (selector: string): string => /::[\w-]+/.exec(selector)?.[0] ?? '';

/**
 * Whether two state suffixes add the same specificity: each plain pseudo-class or attribute counts once. A suffix with
 * an argument (`:has(...)`, `:not(...)`) isn't worked out here, so it counts as a possible tie.
 */
function sameRank(a: string, b: string): boolean {
  if (a.includes('(') || b.includes('(')) return true;
  const count = (s: string): number => (s.match(/:[a-z-]+|\[[^\]]*\]/g) ?? []).length;
  return count(a) === count(b);
}

/**
 * composites.css loads after ui.css, so a rule it re-emits for a class ui.css also has moves that class
 * later in the cascade. That breaks a package component in two ways. Returns one line per hazard.
 *
 * 1. A later ui.css rule in another at-rule context (@media, @supports) sets an overlapping property to
 *    another value: `ax-grid-cols-1` beats `md:ax-grid-cols-3`, `ax-animate-spin` beats
 *    `motion-reduce:ax-animate-none`. Shorthands and logical sides count as the properties they set.
 * 2. A later ui.css rule at the same level (the top level included), or in a container query, sets an overlapping property to
 *    another value, and a package element carries both classes: a re-emitted `.ax-m-none` would beat
 *    `.ax-mb-md`, and `.ax-px-sm` would beat `.ax-ps-xl`.
 *
 * Direction: a logical side counts as BOTH physical sides of its axis (inline-start is left and right,
 * block-start is top and bottom), so a verdict never depends on LTR or RTL; the package renders `dir="auto"`
 * content. That can only add overlaps, never hide one.
 *
 * Specificity: across at-rule contexts, order only decides between selectors of the same specificity. A re-emitted
 * `.x:focus-visible` beats `@media … { .y }` wherever it sits, and always did, so that is no hazard. And a rule for an
 * element never meets one for a pseudo-element: `.x { outline-color }` and `@media … { .y::after { outline-color } }`.
 *
 * Variants: a pseudo-class or attribute variant (`hover:`, `aria-selected:`, `focus-control:`) pairs only
 * with a rule that has the same suffix, since a different suffix means a different specificity and the
 * order does not decide. Rules with a pseudo-element or a combinator (`.group:hover .x`, `::before`,
 * `.ax-divide-y > :not([hidden])`) are skipped.
 *
 * Blind spots: "a package element carries both" is read off string literals (see stringLiteralsOf). Two
 * classes that reach one element from different literals (`cx(GAP, PRE)`, a `ROLE[role]` map, a
 * ternary's two arms, a class built by `${}` interpolation) are never paired, so a same-level hazard
 * between them is not seen. The package keeps a shorthand and the longhand that refines it in one
 * literal, as `GAP` does.
 */
function cascadeHazards(ui: postcss.Root, composites: postcss.Root, pairs: Set<string>): string[] {
  const uiDecls = declsOf(ui);
  const uiIndex = new Map<string, number>();
  for (const d of uiDecls) if (!uiIndex.has(`${d.context}|${d.selector}`)) uiIndex.set(`${d.context}|${d.selector}`, d.index);
  const hazards = new Set<string>();
  for (const c of declsOf(composites)) {
    const at = uiIndex.get(`${c.context}|${c.selector}`);
    if (at === undefined) continue; // ui.css has no such class, so no package component uses it
    const cProps = expandProps(c.prop);
    const cSel = simpleOf(c.selector);
    for (const u of uiDecls) {
      if (boxOf(u.selector) !== boxOf(c.selector)) continue;
      if (u.index <= at || u.value === c.value || !intersects(expandProps(u.prop), cProps)) continue;
      // A container query is DataTable's own: its classes count only against what the same element carries.
      if (u.context === c.context || u.context.startsWith('@container')) {
        const uSel = simpleOf(u.selector);
        if (cSel === null || uSel === null || cSel.suffix !== uSel.suffix || !pairs.has(`${cSel.cls} ${uSel.cls}`)) continue;
        hazards.add(`${c.selector} { ${c.prop} } re-emitted after ui.css overrides ${u.selector} { ${u.prop} } on a package element that has both`);
      } else if (u.context !== '') {
        const uSel = simpleOf(u.selector);
        if (cSel !== null && uSel !== null && !sameRank(cSel.suffix, uSel.suffix)) continue;
        hazards.add(`${c.selector} { ${c.prop} } overrides ${u.context} ${u.selector} for package components`);
      }
    }
  }
  return [...hazards];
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

  it('re-emits no class that a later ui.css rule overrides on a package element', async () => {
    const ui = postcss.parse(readFileSync(uiCssPath, 'utf8'));
    expect(cascadeHazards(ui, await compile(), packagePairs())).toEqual([]);
  });

  const fixture = async (raw: string): Promise<postcss.Root> => {
    const config = { ...compositesConfig, content: [{ raw }] };
    return (await postcss([tailwindcss(config)]).process('@tailwind utilities;', { from: undefined })).root;
  };

  it('the cascade guard catches a responsive or reduced-motion override', async () => {
    const ui = postcss.parse(readFileSync(uiCssPath, 'utf8'));
    const pairs = packagePairs();
    const hazards = cascadeHazards(ui, await fixture('ax-grid-cols-1 ax-animate-spin'), pairs);
    expect(hazards.some((h) => h.startsWith('.ax-grid-cols-1 ') && h.includes('md\\:ax-grid-cols-2'))).toBe(true);
    expect(hazards.some((h) => h.startsWith('.ax-grid-cols-1 ') && h.includes('lg\\:ax-grid-cols-2'))).toBe(true);
    expect(hazards.some((h) => h.startsWith('.ax-animate-spin ') && h.includes('motion-reduce\\:ax-animate-none'))).toBe(true);
    // A media rule moved past a later one: md:ax-grid-cols-1 would then beat lg:ax-grid-cols-3.
    expect(cascadeHazards(ui, await fixture('md:ax-grid-cols-1'), pairs).some((h) => h.includes('lg\\:ax-grid-cols-3'))).toBe(true);
    // Same value as the variant, so nothing changes: today's composite uses this one.
    expect(cascadeHazards(ui, await fixture('ax-min-w-none ax-flex ax-text-fg'), pairs)).toEqual([]);
    // The last media block has nothing after it to override.
    expect(cascadeHazards(ui, await fixture('lg:ax-grid-cols-1'), pairs)).toEqual([]);
  });

  it('across at-rule contexts, the cascade guard minds order only where specificity ties', () => {
    const composites = postcss.parse('.a:focus-visible { outline-color: red }');
    const later = (selector: string) =>
      postcss.parse(`.a:focus-visible { outline-color: red } @media (forced-colors: active) { ${selector} { outline-color: blue } }`);
    expect(cascadeHazards(later('.b'), composites, new Set())).toEqual([]);
    expect(cascadeHazards(later('.b:focus-visible'), composites, new Set())).toHaveLength(1);
    expect(cascadeHazards(later('.b:has(:checked)'), composites, new Set())).toHaveLength(1);
    // The other way round: a plain rule repeated later still loses to a more specific one, wherever that sits.
    const plain = postcss.parse('.a { outline-color: red }');
    const laterThanPlain = postcss.parse(
      '.a { outline-color: red } @media (forced-colors: active) { .b:focus-visible { outline-color: blue } }',
    );
    expect(cascadeHazards(laterThanPlain, plain, new Set())).toEqual([]);
  });

  it('the cascade guard minds order only between rules for the same box: an element, or its ::after', () => {
    const composites = postcss.parse('.a:focus-visible { outline-color: red } .a:focus-visible::after { outline-width: 2px }');
    const later = (decls: string) =>
      postcss.parse(
        `.a:focus-visible { outline-color: red } .a:focus-visible::after { outline-width: 2px } @media (forced-colors: active) { ${decls} }`,
      );
    expect(cascadeHazards(later('.b:focus-visible::after { outline-color: blue }'), composites, new Set())).toEqual([]);
    expect(cascadeHazards(later('.b:focus-visible { outline-width: 0 }'), composites, new Set())).toEqual([]);
    expect(cascadeHazards(later('.b:focus-visible { outline-color: blue }'), composites, new Set())).toHaveLength(1);
    expect(cascadeHazards(later('.b:focus-visible::after { outline-width: 0 }'), composites, new Set())).toHaveLength(1);
  });

  it('the cascade guard catches a same-level shorthand or logical override on a package element', async () => {
    const ui = postcss.parse(readFileSync(uiCssPath, 'utf8'));
    // Markdown's GAP literal holds a shorthand and a later longhand that refines it. If it stops, pick
    // another package literal with the same shape.
    const shorthand = cascadeHazards(ui, await fixture('ax-m-none'), packagePairs());
    expect(shorthand.some((h) => h.startsWith('.ax-m-none ') && h.includes('.ax-mb-md'))).toBe(true);
    // Relies on `.ax-ps-xl` (padding-inline-start) following `.ax-px-sm` in ui.css.
    const logical = cascadeHazards(ui, await fixture('ax-px-sm'), new Set(['ax-px-sm ax-ps-xl']));
    expect(logical.some((h) => h.includes('.ax-ps-xl'))).toBe(true);
    // At the same level, only classes a package element carries together count.
    expect(cascadeHazards(ui, await fixture('ax-px-sm'), new Set())).toEqual([]);
  });

  it('the cascade guard catches a container-query override, on an element that has both', async () => {
    const ui = postcss.parse(readFileSync(uiCssPath, 'utf8'));
    const css = await fixture('ax-flex');
    const both = cascadeHazards(ui, css, new Set(['ax-flex stacked:ax-block']));
    expect(both.some((h) => h.includes('stacked\\:ax-block'))).toBe(true);
    expect(cascadeHazards(ui, css, new Set()).filter((h) => h.includes('stacked'))).toEqual([]);
  });

  // Every EXPANSIONS key has a row here, so a new key cannot go unchecked. Logical sides list BOTH physical
  // sides of the axis, so the guard never depends on direction.
  const w = (words: string): string[] => words.split(' ');
  const EXPECTED: Array<[string, string[]]> = [
    ['inset', w('top right bottom left')],
    ['inset-inline', w('left right')],
    ['inset-block', w('top bottom')],
    ['inset-inline-start', w('left right')],
    ['inset-inline-end', w('left right')],
    ['inset-block-start', w('top bottom')],
    ['inset-block-end', w('top bottom')],
    ['border-radius', w('border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius')],
    ['border-start-start-radius', w('border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius')],
    ['border-start-end-radius', w('border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius')],
    ['border-end-start-radius', w('border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius')],
    ['border-end-end-radius', w('border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius')],
    ['gap', w('row-gap column-gap')],
    ['overflow', w('overflow-x overflow-y')],
    ['flex', w('flex-grow flex-shrink flex-basis')],
    ['outline', w('outline-width outline-style outline-color')],
    ['padding', w('padding-top padding-right padding-bottom padding-left')],
    ['padding-inline', w('padding-left padding-right')],
    ['padding-block', w('padding-top padding-bottom')],
    ['padding-inline-start', w('padding-left padding-right')],
    ['padding-inline-end', w('padding-left padding-right')],
    ['padding-block-start', w('padding-top padding-bottom')],
    ['padding-block-end', w('padding-top padding-bottom')],
    ['margin', w('margin-top margin-right margin-bottom margin-left')],
    ['margin-inline', w('margin-left margin-right')],
    ['margin-block', w('margin-top margin-bottom')],
    ['margin-inline-start', w('margin-left margin-right')],
    ['margin-inline-end', w('margin-left margin-right')],
    ['margin-block-start', w('margin-top margin-bottom')],
    ['margin-block-end', w('margin-top margin-bottom')],
    ['border-width', w('border-top-width border-right-width border-bottom-width border-left-width')],
    ['border-inline-width', w('border-left-width border-right-width')],
    ['border-block-width', w('border-top-width border-bottom-width')],
    ['border-inline-start-width', w('border-left-width border-right-width')],
    ['border-inline-end-width', w('border-left-width border-right-width')],
    ['border-block-start-width', w('border-top-width border-bottom-width')],
    ['border-block-end-width', w('border-top-width border-bottom-width')],
    ['border-color', w('border-top-color border-right-color border-bottom-color border-left-color')],
    ['border-inline-color', w('border-left-color border-right-color')],
    ['border-block-color', w('border-top-color border-bottom-color')],
    ['border-inline-start-color', w('border-left-color border-right-color')],
    ['border-inline-end-color', w('border-left-color border-right-color')],
    ['border-block-start-color', w('border-top-color border-bottom-color')],
    ['border-block-end-color', w('border-top-color border-bottom-color')],
    ['border-style', w('border-top-style border-right-style border-bottom-style border-left-style')],
    ['border-inline-style', w('border-left-style border-right-style')],
    ['border-block-style', w('border-top-style border-bottom-style')],
    ['border-inline-start-style', w('border-left-style border-right-style')],
    ['border-inline-end-style', w('border-left-style border-right-style')],
    ['border-block-start-style', w('border-top-style border-bottom-style')],
    ['border-block-end-style', w('border-top-style border-bottom-style')],
  ];

  it.each(EXPECTED)('expands %s to its longhands, both physical sides for a logical one', (prop, longhands) => {
    expect(expandProps(prop)).toEqual(longhands);
  });

  it('has an expectation row for every EXPANSIONS key, and none for a key it lacks', () => {
    expect(EXPECTED.map(([prop]) => prop).sort()).toEqual(Object.keys(EXPANSIONS).sort());
    expect(expandProps('color')).toEqual(['color']);
  });

  it('treats a logical side as physical in both directions, never as one LTR side', () => {
    expect(expandProps('padding-inline-start')).toEqual(expect.arrayContaining(['padding-left', 'padding-right']));
    // The logical side overlaps the physical one it would be in either direction.
    expect(intersects(expandProps('padding-inline-start'), expandProps('padding-left'))).toBe(true);
    expect(intersects(expandProps('padding-inline-start'), expandProps('padding-right'))).toBe(true);
    expect(intersects(expandProps('padding-inline-start'), expandProps('padding-top'))).toBe(false);
  });

  it('knows every shorthand ui.css emits: each is expanded here or allowed with a reason', () => {
    const ui = postcss.parse(readFileSync(uiCssPath, 'utf8'));
    const emitted = [...new Set(declsOf(ui).map((d) => d.prop))];
    const shorthands = emitted.filter((p) => SHORTHAND.test(p));
    // Not vacuous: ui.css emits padding, margin, outline and flex shorthands.
    for (const known of ['padding', 'margin', 'outline', 'flex', 'animation']) expect(shorthands, known).toContain(known);
    const unhandled = shorthands.filter((p) => !(p in EXPANSIONS) && !(p in UNEXPANDED_SHORTHANDS));
    expect(unhandled, `add to EXPANSIONS, or to UNEXPANDED_SHORTHANDS with a reason: ${unhandled.join(', ')}`).toEqual([]);
    // An allowlisted shorthand that EXPANSIONS now covers is a stale entry.
    for (const p of Object.keys(UNEXPANDED_SHORTHANDS)) expect(p in EXPANSIONS, `${p} is expanded; drop it from the allowlist`).toBe(false);
  });

  it('the shorthand matcher recognises CSS shorthands and not their longhands', () => {
    for (const p of ['flex', 'outline', 'margin-inline', 'border-inline-width', 'place-items', 'scroll-padding-block', 'grid-column']) {
      expect(SHORTHAND.test(p), p).toBe(true);
    }
    for (const p of ['flex-grow', 'outline-offset', 'margin-inline-start', 'padding-top', 'grid-template-columns', 'border-top-width', 'color']) {
      expect(SHORTHAND.test(p), p).toBe(false);
    }
  });

  it('pairs classes only within one literal', () => {
    const pairs = literalPairsOf(["'ax-m-none ax-mb-md'", "'ax-flex'"]);
    expect(pairs.has('ax-m-none ax-mb-md')).toBe(true);
    expect(pairs.has('ax-mb-md ax-m-none')).toBe(true);
    expect(pairs.has('ax-flex ax-m-none')).toBe(false);
  });

  it('joins + chains of string literals into one class string', () => {
    const lits = (src: string): string[] => stringLiteralsOf('x.ts', src);
    expect(lits("const A = 'ax-m-none ' + 'ax-mb-md';")).toEqual(['ax-m-none ax-mb-md']);
    expect(lits("const A = 'ax-a ' + 'ax-b ' + `ax-c`;")).toEqual(['ax-a ax-b ax-c']);
    expect(lits("const A = ('ax-a ' + 'ax-b') + ' ax-c';")).toEqual(['ax-a ax-b ax-c']);
    // A non-literal operand ends the run.
    expect(lits("const A = 'ax-a ' + x + ' ax-b';")).toEqual(['ax-a ', ' ax-b']);
    expect(lits("const A = 'ax-a'; const B = 'ax-b';")).toEqual(['ax-a', 'ax-b']);
    // A template pairs its static classes with literals inside its ${}.
    expect(lits("const A = `ax-flex ${open ? 'ax-gap-md' : ''}`;").some((l) => /ax-flex.*ax-gap-md/.test(l))).toBe(true);
    const pairs = literalPairsOf(lits("const A = 'ax-m-none ' + 'ax-mb-md';"));
    expect(pairs.has('ax-m-none ax-mb-md')).toBe(true);
    // The old per-literal scan paired nothing here.
    expect(literalPairsOf(["'ax-m-none '", "'ax-mb-md'"]).has('ax-m-none ax-mb-md')).toBe(false);
  });

  it('the cascade guard pairs a state variant with the same state only, and skips combinators and pseudo-elements', () => {
    const run = (uiCss: string, compCss: string, pairs: string[]): string[] =>
      cascadeHazards(postcss.parse(uiCss), postcss.parse(compCss), new Set(pairs));
    const ui =
      '.hover\\:ax-m-none:hover{margin:0}.hover\\:ax-mb-md:hover{margin-bottom:8px}' +
      '.aria-selected\\:ax-mb-md[aria-selected="true"]{margin-bottom:8px}' +
      '.ax-group:hover .group-hover\\:ax-mb-md{margin-bottom:8px}.after\\:ax-mb-md::after{margin-bottom:8px}';
    const re = '.hover\\:ax-m-none:hover{margin:4px}';
    const both = ['hover:ax-m-none hover:ax-mb-md', 'hover:ax-m-none aria-selected:ax-mb-md', 'hover:ax-m-none group-hover:ax-mb-md', 'hover:ax-m-none after:ax-mb-md'];
    const found = run(ui, re, both);
    // Same variant, same suffix: caught.
    expect(found.some((h) => h.includes('.hover\\:ax-mb-md:hover'))).toBe(true);
    // Another attribute or a combinator or a pseudo-element: skipped.
    expect(found.some((h) => h.includes('aria-selected'))).toBe(false);
    expect(found.some((h) => h.includes('group-hover'))).toBe(false);
    expect(found.some((h) => h.includes('after\\:'))).toBe(false);
    // Not carried together: not paired.
    expect(run(ui, re, [])).toEqual([]);
    // An attribute suffix on both sides is compared too.
    const attr = run(
      '.aria-selected\\:ax-m-none[aria-selected="true"]{margin:0}.aria-selected\\:ax-mb-md[aria-selected="true"]{margin-bottom:8px}',
      '.aria-selected\\:ax-m-none[aria-selected="true"]{margin:4px}',
      ['aria-selected:ax-m-none aria-selected:ax-mb-md'],
    );
    expect(attr).toHaveLength(1);
    // Same class names with a different suffix are a different specificity: not a hazard.
    expect(
      run('.hover\\:ax-m-none:hover{margin:0}.hover\\:ax-mb-md:focus{margin-bottom:8px}', re, ['hover:ax-m-none hover:ax-mb-md']),
    ).toEqual([]);
  });

  it('the cascade guard sees flex and outline shorthands overlap their longhands', () => {
    const run = (uiCss: string, compCss: string, pairs: string[]): string[] =>
      cascadeHazards(postcss.parse(uiCss), postcss.parse(compCss), new Set(pairs));
    expect(run('.ax-flex-1{flex:1 1 0%}.ax-shrink-0{flex-shrink:0}', '.ax-flex-1{flex:2 1 0%}', ['ax-flex-1 ax-shrink-0'])).toHaveLength(1);
    expect(run('.ax-outline{outline-style:solid}.ax-outline-2{outline-width:2px}', '.ax-outline{outline:1px solid red}', ['ax-outline ax-outline-2'])).toHaveLength(1);
    // outline-offset is not part of the outline shorthand.
    expect(run('.ax-outline{outline:1px solid red}.ax-outline-offset-2{outline-offset:2px}', '.ax-outline{outline:2px solid red}', ['ax-outline ax-outline-offset-2'])).toEqual([]);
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

  it("the app's one Tailwind config scans src/composites and nothing else, with Preflight on", () => {
    expect(compositesConfig.content.files).toEqual([
      './src/composites/**/*.tsx',
      '!./src/composites/**/__tests__/**',
      '!./src/composites/**/*.test.tsx',
    ]);
    expect(compositesConfig.corePlugins.preflight).toBe(true);
    expect(existsSync(join(root, 'tailwind.composites.config.ts'))).toBe(false);
  });

  // composites.css emits utilities only. TurnAnchor's `highlight:ax-ring-1` reads the `--tw-ring-*` defaults that the
  // app's `@tailwind base` layer emits, so deleting that line would silently kill the highlight ring.
  it('index.css keeps @tailwind base (Preflight and the --tw-* defaults the ring utilities read)', () => {
    const css = postcss.parse(readFileSync(join(root, 'src/index.css'), 'utf8'));
    const base: string[] = [];
    css.walkAtRules('tailwind', (rule) => {
      base.push(rule.params.trim());
    });
    expect(base).toEqual(['base']);
  });
});
