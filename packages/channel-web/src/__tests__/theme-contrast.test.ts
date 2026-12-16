/**
 * Contrast, in both themes, measured against the WCAG AA floor, for two things:
 *
 *   - The chat-visuals token contract in `index.css` (`VISUAL_TOKEN_NAMES`).
 *     Agents paint `show_visual` visuals with these names, so the pairs they
 *     will reach for are measured here: `--primary-foreground` on `--primary`,
 *     the accents as text on the page and the card, the quiet text on every
 *     contract surface, and the chart colours at the non-text floor.
 *   - Two pairs that only exist once channel-web composes package parts:
 *     ApprovalCard's words on the package Card's surface, and a `Text` inside a
 *     `Notice`.
 *
 * Every other pair is the package's own, and the package measures it where the
 * paint lives: `packages/ui/src/foundation/__tests__/contrast.test.ts`.
 *
 * Why measure at all: a browser walk once found "Just this once" and "Turn it
 * off anyway" at 3.75:1 and 3.40:1, white text on an accent that dark mode
 * lightens. A screenshot will not tell you that, and neither will a reviewer.
 * This test reads the real stylesheets rather than a copy of the numbers, so it
 * fails on any future token edit that drops a pair below the floor.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { render } from '@testing-library/react';
import { Notice, Text, type NoticeTone, type TextRoleName } from '@project-ax/ui';

const CSS = readFileSync(join(__dirname, '..', 'index.css'), 'utf8');
// The contract's names in index.css are `var(--ax-*)` aliases onto this theme
// (all but the chart colours), so contrast is measured on the values they resolve to.
const THEME_CSS = readFileSync(join(__dirname, '..', '..', '..', 'ui', 'theme.css'), 'utf8');

/** WCAG 2.1 AA for normal-sized text. Every string measured here is body copy or a button label. */
const AA_NORMAL = 4.5;

/**
 * Pull one `{ ... }` block's custom properties, starting from a selector.
 * Brace-matched rather than regex'd to the closing brace, because the dark
 * block nests an `@media` inside it.
 */
function declsAfter(css: string, selector: string): Map<string, string> {
  const at = css.indexOf(selector);
  if (at === -1) throw new Error(`selector not found: ${selector}`);
  let i = css.indexOf('{', at);
  let depth = 0;
  const start = i;
  for (; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) break;
  }
  const body = css.slice(start, i);
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    out.set(m[1]!, m[2]!.trim());
  }
  return out;
}

function tokensAfter(selector: string): Map<string, string> {
  // Aliases are declared once in the base `:root` and cascade into both dark
  // blocks, so layer the selector's own declarations over that base.
  const own = new Map([...declsAfter(CSS, ':root {'), ...declsAfter(CSS, selector)]);
  const theme = new Map([...declsAfter(THEME_CSS, ':root {'), ...declsAfter(THEME_CSS, selector)]);
  const out = new Map<string, string>();
  for (const [k, v] of own) {
    const ref = v.match(/^var\((--ax-[a-z0-9-]+)\)$/);
    out.set(k, ref ? (theme.get(ref[1]!) ?? v) : v);
  }
  return out;
}

/** A colour resolved to sRGB 0-255. */
type Rgb = [number, number, number];

/**
 * Either a raw token value (`"211 100% 52%"`) or a colour already resolved to
 * sRGB — which is what an alpha-composited surface is, since no token holds it.
 */
type Colour = string | Rgb;

/** `"211 100% 52%"` (the bare triple Tailwind wraps in `hsl()`) -> sRGB 0-255. */
function hslTripleToRgb(triple: string): Rgb {
  const m = triple.match(/^([\d.]+)\s+([\d.]+)%\s+([\d.]+)%$/);
  if (!m) throw new Error(`not an hsl triple: ${triple}`);
  const h = Number(m[1]);
  const s = Number(m[2]) / 100;
  const l = Number(m[3]) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = h / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r1, g1, b1] =
    hp < 1 ? [c, x, 0]
    : hp < 2 ? [x, c, 0]
    : hp < 3 ? [0, c, x]
    : hp < 4 ? [0, x, c]
    : hp < 5 ? [x, 0, c]
    : [c, 0, x];
  const mm = l - c / 2;
  return [
    Math.round((r1 + mm) * 255),
    Math.round((g1 + mm) * 255),
    Math.round((b1 + mm) * 255),
  ];
}

function rgbOf(c: Colour): Rgb {
  return typeof c === 'string' ? hslTripleToRgb(c) : c;
}

/**
 * `fg` painted at `alpha` over the opaque `under`: what the browser actually
 * puts on screen for a fill with an alpha.
 *
 * Rounded to whole channels for the same reason `hslTripleToRgb` is: these
 * measurements are meant to agree with a browser probe, and a browser hands
 * `getComputedStyle` 8-bit channels. The rounding is worth at most 0.02 on a
 * ratio.
 *
 * `under` must be OPAQUE: one fractional layer over a solid one. A stacked
 * surface needs its own row; `composite()` already accepts a resolved `Rgb` as
 * `under`, so measuring one is a call, not a rewrite.
 */
function composite(fg: Colour, alpha: number, under: Colour): Rgb {
  const f = rgbOf(fg);
  const b = rgbOf(under);
  return [0, 1, 2].map((i) => Math.round(f[i]! * alpha + b[i]! * (1 - alpha))) as Rgb;
}

/** WCAG relative luminance. */
function luminance([r, g, b]: Rgb): number {
  const ch = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

function contrast(a: Colour, b: Colour): number {
  const la = luminance(rgbOf(a));
  const lb = luminance(rgbOf(b));
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

const THEMES: ReadonlyArray<readonly [string, string]> = [
  ['light', ':root {'],
  // Both dark blocks must agree; they are the system fallback and the explicit
  // toggle. Checking each separately also catches the two drifting apart.
  ['dark (system fallback)', ":root:not([data-theme='light'])"],
  ['dark (explicit toggle)', ":root[data-theme='dark'] {"],
];

/**
 * The contract's accent fill and the foreground it is always paired with: an
 * agent that fills a shape with `--primary` writes on it in `--primary-foreground`.
 *
 * The app's own filled controls are the package's now, and their pairs are
 * measured there (`packages/ui/src/foundation/__tests__/contrast.test.ts`): the
 * action fill as "fg.inverse on action.base", danger and warning as `status %s`
 * ("danger.fg on danger.base", "warning.fg on warning.base"), the raised surface
 * as "text on surfaces", and each soft tint as "accent.base on accent.soft" and
 * `status %s` ("<tone>.base on <tone>.soft").
 */
const ACCENT_PAIRS = [['--primary', '--primary-foreground']] as const;

/** Accents that are ALSO used as text directly on a plain surface. */
const ACCENTS_USED_AS_TEXT = ['--primary', '--destructive', '--warning'] as const;

/**
 * The plain surfaces those accents land on. `--card` is a SECOND surface, not
 * a synonym for `--background`: in light mode they happen to be the same white,
 * but dark mode lifts the card off the page. Anything measured only against
 * `--background` is therefore unmeasured on every card in dark mode (TASK-353).
 */
const PLAIN_SURFACES = ['--background', '--card'] as const;

/**
 * Body copy that is deliberately quiet. It is still text a person has to read
 * (every timestamp, every hint line), so it answers to the same AA floor as
 * anything else, and it is the token most likely to be nudged lighter by
 * someone chasing a calmer look.
 */
const QUIET_TEXT = '--muted-foreground';

/**
 * Every surface of the contract the quiet text can be painted on: a SUPERSET of
 * `PLAIN_SURFACES`, and the two lists are kept apart on purpose. The accents are
 * measured where they are meant to be used as words (the page and the card);
 * the quiet text on every fill that can sit behind it, a muted panel included.
 *
 * `--muted` is what TASK-380 was: quiet text on a muted fill measured 4.40:1 in
 * light mode in a real browser (since fixed), unmeasured because `--muted` was
 * in neither list. `--popover` holds the same value as `--card` in both themes today; it is
 * a separate name that can drift, which is the argument that put `--card` here.
 */
const QUIET_TEXT_SURFACES = ['--background', '--card', '--popover', '--muted'] as const;

/**
 * One entry per `it` the quiet-text loop registers, appended at COLLECTION
 * time. Read by the dropped-loop guard at the end of this describe — see the
 * comment there for why a constant-only check is not enough.
 */
const quietTextCasesRegistered: string[] = [];

describe('theme contrast', () => {
  for (const [name, selector] of THEMES) {
    describe(name, () => {
      const tokens = tokensAfter(selector);

      for (const [bg, fg] of ACCENT_PAIRS) {
        it(`${fg} on ${bg} clears AA`, () => {
          const bgv = tokens.get(bg);
          const fgv = tokens.get(fg);
          expect(bgv, `${bg} missing from ${selector}`).toBeDefined();
          expect(fgv, `${fg} missing from ${selector}`).toBeDefined();
          expect(contrast(bgv!, fgv!)).toBeGreaterThanOrEqual(AA_NORMAL);
        });
      }

      for (const surface of PLAIN_SURFACES) {
        for (const accent of ACCENTS_USED_AS_TEXT) {
          it(`${accent} as text on ${surface} clears AA`, () => {
            const accentV = tokens.get(accent);
            const bgV = tokens.get(surface);
            expect(accentV, `${accent} missing from ${selector}`).toBeDefined();
            expect(bgV, `${surface} missing from ${selector}`).toBeDefined();
            expect(contrast(accentV!, bgV!)).toBeGreaterThanOrEqual(AA_NORMAL);
          });
        }
      }

      for (const surface of QUIET_TEXT_SURFACES) {
        quietTextCasesRegistered.push(`${name}:${surface}`);
        it(`${QUIET_TEXT} as text on ${surface} clears AA`, () => {
          const quietV = tokens.get(QUIET_TEXT);
          const bgV = tokens.get(surface);
          expect(quietV, `${QUIET_TEXT} missing from ${selector}`).toBeDefined();
          expect(bgV, `${surface} missing from ${selector}`).toBeDefined();
          expect(contrast(quietV!, bgV!)).toBeGreaterThanOrEqual(AA_NORMAL);
        });
      }
    });
  }

  /**
   * Guards the conversion itself. If `hslTripleToRgb` ever went wrong, every
   * assertion above could pass on nonsense, so pin two known values: white on
   * black is the theoretical maximum, and a colour against itself is 1:1.
   */
  it('measures known values correctly', () => {
    expect(contrast('0 0% 100%', '0 0% 0%')).toBeCloseTo(21, 1);
    expect(contrast('211 100% 52%', '211 100% 52%')).toBeCloseTo(1, 5);
  });

  /**
   * `QUIET_TEXT_SURFACES`'s comment calls it a superset of `PLAIN_SURFACES`.
   * That sentence is the kind of thing nothing checks, so check it: a surface
   * added to `PLAIN_SURFACES` alone would leave the quiet text unmeasured on
   * it, which is TASK-380 happening again one token over.
   *
   * Note what this does NOT cover, because the two constants are all it reads:
   * a merge that reverts the quiet-text loop to `PLAIN_SURFACES` and leaves
   * `QUIET_TEXT_SURFACES` defined-but-unused passes this cleanly. That is the
   * dropped-loop hazard, and the case below is the one that catches it.
   */
  it('measures the quiet text on every surface the accents are measured on', () => {
    for (const surface of PLAIN_SURFACES) {
      expect(QUIET_TEXT_SURFACES, `${surface} is measured for the accents but not for ${QUIET_TEXT}`)
        .toContain(surface);
    }
  });

  /**
   * The dropped-loop guard. This file is a known auto-merge collision point,
   * and a clean merge here has already once kept both constant lists while
   * silently dropping a loop — which reads as green because the assertions
   * that vanished leave no trace.
   *
   * So assert what the loop actually REGISTERED, not what the constants say.
   * `quietTextCasesRegistered` is appended to at collection time, one entry
   * per `it` the quiet-text loop creates, so this fails if that loop is
   * removed, duplicated, or pointed at the wrong list — each of which silently
   * un-measures a surface today.
   */
  it('registers one quiet-text case per theme per surface', () => {
    const expected = THEMES.flatMap(([name]) =>
      QUIET_TEXT_SURFACES.map((surface) => `${name}:${surface}`),
    );
    expect(quietTextCasesRegistered).toEqual(expected);
  });
});

const SRC_ROOT = join(__dirname, '..');

/**
 * Source with its comments removed, so prose about a class is not read as paint
 * (`approvalCardTint` below reads ApprovalCard's and the package Card's code).
 *
 * A block comment is recognised ONLY where one opens a line (after optional
 * whitespace and a JSX `{`). That restriction is the entire point of this
 * function, so do not "simplify" it back to a file-wide
 * `src.replace(/\/\*[\s\S]*?\*\//g, '')`:
 *
 * **A bare `/` followed by `*` occurs in ordinary code in this tree.** Route
 * paths like `'/api/workspace/agents/:agentId/files/*'` contain one, and
 * `routines/*.md` is rendered as JSX text. A file-wide strip pairs that
 * accidental opener with the next real `*​/` anywhere below it and deletes
 * everything in between, code included. That is not hypothetical: it was caught
 * in review, with a working repro, on the first version of this file.
 *
 * Anchoring to the line start cannot see those, so the only way this errs now
 * is by KEEPING comment text. Wrong in the safe direction, on purpose.
 *
 * Residual gap, stated rather than hidden. This is line-oriented, so it cannot
 * tell that a line is inside a multi-line STRING. Any line whose first
 * non-whitespace is `/`+`*`, `*`, or `//` is treated as comment syntax even when
 * it is string content. Nothing in the tree has that shape.
 */
function stripComments(src: string): string {
  const kept: string[] = [];
  let inBlock = false;
  for (const line of src.split('\n')) {
    if (inBlock) {
      const close = line.indexOf('*/');
      if (close === -1) continue;
      inBlock = false;
      kept.push(line.slice(close + 2)); // keep real code trailing the close
      continue;
    }
    const opener = line.match(/^\s*\{?\s*\/\*/);
    if (opener !== null) {
      const rest = line.slice(opener[0].length);
      const close = rest.indexOf('*/');
      if (close === -1) {
        inBlock = true;
        continue;
      }
      kept.push(rest.slice(close + 2));
      continue;
    }
    if (/^\s*(\/\/|\*)/.test(line)) continue;
    kept.push(line);
  }
  return kept.join('\n');
}

describe('stripComments', () => {
  /**
   * Pinned on a fixture, both directions. The comment-stripping is the part
   * that can only ever HIDE real code, so assert it keeps code AND drops prose.
   */
  it('reads code and ignores comments', () => {
    const keeps = (src: string) => stripComments(src).includes('sample-class');
    expect(keeps('<span className="sample-class" />')).toBe(true);
    expect(keeps("  'uppercase sample-class mt-1.5';")).toBe(true);
    expect(keeps('{/* not `sample-class`, which is too faint */}')).toBe(false);
    expect(keeps('// avoid sample-class here')).toBe(false);
    expect(keeps(' * uses sample-class for the label')).toBe(false);

    // A multi-line block comment is still stripped, and real code on the
    // closing line survives it.
    const block = ['  /**', '   * `sample-class` is too faint to read.', '   */', '  const x = 1;'].join('\n');
    expect(keeps(block)).toBe(false);
    expect(stripComments(block)).toContain('const x = 1;');
    expect(keeps('  /* note */ <b className="sample-class" />')).toBe(true);
  });

  /**
   * The regression review caught on the first version, kept as a fixture
   * because the bug is invisible: a file-wide strip read a bare `/` + `*` in
   * ordinary code (a route path like `'…/files/*'`, or `documents/*.md` rendered
   * as JSX text) as an opening delimiter, paired it with the next real close far
   * below, and deleted the code in between. Case C is the control.
   */
  it('does not let a stray slash-star in code swallow the code after it', () => {
    const keeps = (src: string) => stripComments(src).includes('sample-class');
    const caseA = [
      '      <code>documents/*.md</code>',
      '      <span className="sample-class">{row.source}</span>',
      '      {/* a later block comment, whose close pairs with the text above */}',
    ].join('\n');
    expect(keeps(caseA)).toBe(true);

    const caseB = [
      "      const rx = /\\/api\\/workspace\\/agents\\/:id\\/files\\/*/;",
      '      <span className="sample-class" />',
      '      {/* trailing comment */}',
    ].join('\n');
    expect(keeps(caseB)).toBe(true);

    const caseC = '<span className="sample-class" />';
    expect(keeps(caseC)).toBe(true);
  });
});

/* ------------------------------------------------------------------------- *
 * `ApprovalCard`'s surface: a pair that only exists once the app composes it.
 * ------------------------------------------------------------------------- */

/**
 * The card is the package `Card`, and its words are the package's text
 * colours, but the card can sit on either of two app surfaces, so the pixel a
 * reader sees is the card's surface composited over what is behind it. The
 * surface (and its alpha) is read out of the components, not written down here,
 * so the rows re-measure whatever ships.
 *
 * TWO BACKDROPS, because the card does not carry one. The approval stack in
 * `Composer.tsx` and the thread row in `AgentConversation.tsx` both paint no
 * background of their own, so today the card sits on the page (`--background`).
 * `--card` is measured as well: it is the darker of the two in dark mode and
 * therefore the tighter bound, and re-parenting this card onto a panel is a
 * layout change nobody would think to re-measure.
 */
const APPROVAL_CARD = 'components/workspace/ApprovalCard.tsx';

/** The surface `ApprovalCard` actually paints, read from the components. */
interface Tint {
  /** The custom property behind the class, e.g. `--ax-bg-surface-raised`. */
  token: string;
  /** `0`-`1`. */
  alpha: number;
  /** The class as written, for failure messages. */
  cls: string;
}

/**
 * The card is now `@project-ax/ui`'s `Card` (one look: `ax-bg-surface-raised`), so its surface
 * is read out of that component and ApprovalCard must still draw it. The surface class is an
 * `ax-bg-*` token of the ui theme, not a channel-web one, so the row looks it up there.
 */
const UI_CARD = join(SRC_ROOT, '..', '..', 'ui', 'src', 'components', 'Card.tsx');

function approvalCardTint(): Tint {
  const approval = stripComments(readFileSync(join(SRC_ROOT, APPROVAL_CARD), 'utf8'));
  if (!/import \{[^}]*\bCard\b[^}]*\} from '@project-ax\/ui'/.test(approval) || !/<Card[\s>]/.test(approval)) {
    throw new Error(`${APPROVAL_CARD} no longer draws the @project-ax/ui Card; give its new surface its own rows.`);
  }
  const hits = [...stripComments(readFileSync(UI_CARD, 'utf8')).matchAll(/(?<![\w-])ax-bg-([a-z][\w-]*)(?![\w-])/g)];
  if (hits.length !== 1) {
    throw new Error(`ui Card paints ${hits.length} ax-bg-* surfaces; this section measures exactly one.`);
  }
  return { token: `--ax-bg-${hits[0]![1]!}`, alpha: 1, cls: hits[0]![0] };
}

/** A token from the ui theme (`--ax-*`) for one theme block. */
function themeToken(selector: string, token: string): string | undefined {
  return new Map([...declsAfter(THEME_CSS, ':root {'), ...declsAfter(THEME_CSS, selector)]).get(token);
}

/**
 * The opaque surfaces the tinted card can sit on. See the two-backdrops note
 * above for why `--card` is here when nothing paints it behind the card today.
 */
const TINT_BACKDROPS = ['--background', '--card'] as const;

/**
 * Every token the card paints as readable text on that tint. Since S7b-3 its words are the package `Text` roles and
 * its secondary and quiet buttons, in the ui theme's two text colours: `--ax-fg-default` (body text, the question,
 * those buttons) and `--ax-fg-muted` (meta and caption: the detail, where it was held, the expiry). Words on a fill
 * of their own (the inset blocks holding the preview, the brief and the held call; the danger `Notice`s; the badge;
 * the primary button) are measured against that fill by the package's contrast test.
 */
const TINTED_TEXT = ['--ax-fg-default', '--ax-fg-muted'] as const;

/**
 * Same dropped-loop hazard the quiet-text loop documents, same guard. This file
 * is a known auto-merge collision point and a clean merge has already once kept
 * the constants while losing a loop.
 */
const tintCasesRegistered: string[] = [];

describe("ApprovalCard's surface", () => {
  it('paints exactly one opaque card surface', () => {
    const tint = approvalCardTint();
    expect(tint.token).toBe('--ax-bg-surface-raised');
    expect(tint.alpha).toBe(1);
    // The warning belongs to the badge; the card uses an opaque neutral surface.
    expect(tint.cls).toBe('ax-bg-surface-raised');
  });

  for (const [name, selector] of THEMES) {
    for (const under of TINT_BACKDROPS) {
      for (const text of TINTED_TEXT) {
        tintCasesRegistered.push(`${name}:${under}:${text}`);
        it(`${name}: ${text} on the card's surface over ${under} clears AA`, () => {
          const tokens = tokensAfter(selector);
          const tint = approvalCardTint();
          const tintV = tint.token.startsWith('--ax-') ? themeToken(selector, tint.token) : tokens.get(tint.token);
          const underV = tokens.get(under);
          const textV = text.startsWith('--ax-') ? themeToken(selector, text) : tokens.get(text);
          expect(tintV, `${tint.token} missing from ${selector}`).toBeDefined();
          expect(underV, `${under} missing from ${selector}`).toBeDefined();
          expect(textV, `${text} missing from ${selector}`).toBeDefined();

          const surface = composite(tintV!, tint.alpha, underV!);
          const ratio = contrast(textV!, surface);
          expect(
            ratio,
            `${text} on ${tint.cls} over ${under} is ${ratio.toFixed(2)}:1 in ${name} — ` +
              `AA needs ${AA_NORMAL}:1. This is ${APPROVAL_CARD}'s body copy.`,
          ).toBeGreaterThanOrEqual(AA_NORMAL);
        });
      }
    }
  }

  /**
   * Anti-vacuity. `composite` is the only new arithmetic in this file, and a
   * broken one fails SAFE — it would quietly hand every row a surface closer to
   * the backdrop, which in light mode is white and passes everything. So pin
   * both ends and the midpoint against values that need no formula.
   */
  it('composites alpha the way a browser does', () => {
    expect(composite('0 0% 100%', 1, '0 0% 0%')).toEqual([255, 255, 255]);
    expect(composite('0 0% 100%', 0, '0 0% 0%')).toEqual([0, 0, 0]);
    expect(composite('0 0% 100%', 0.5, '0 0% 0%')).toEqual([128, 128, 128]);

    // And a fully opaque composite is the solid pairing the rest of the file
    // already measures, so the two halves cannot drift apart.
    const dark = tokensAfter(":root[data-theme='dark'] {");
    const muted = dark.get('--muted')!;
    const mf = dark.get('--muted-foreground')!;
    expect(contrast(mf, composite(muted, 1, '0 0% 100%'))).toBeCloseTo(contrast(mf, muted), 10);
  });

  it('registers one case per theme per backdrop per text token', () => {
    const expected = THEMES.flatMap(([name]) =>
      TINT_BACKDROPS.flatMap((under) => TINTED_TEXT.map((text) => `${name}:${under}:${text}`)),
    );
    expect(tintCasesRegistered).toEqual(expected);
  });
});

/* ------------------------------------------------------------------------- *
 * Words a caller puts INSIDE a Notice.
 *
 * A `Notice` paints its tone's soft fill and its own words in the tone's
 * colour, and the package measures that pair (`status.<tone>.base` on
 * `status.<tone>.soft`). A `Text` inside a Notice paints ITS OWN colour over
 * the Notice's, and that pair had no row anywhere. S7b-4 puts `Text
 * role="meta"`, the muted colour, in danger Notices (a failed turn's row,
 * Today's failed tasks read) and in an info one (the read-only note).
 * AgentView's failed turn already did the same.
 *
 * So every role is measured on every tone. Both are read from what
 * `@project-ax/ui` renders: the classes on a `Notice` and a `Text`, resolved
 * through the shipped `ui.css`, not a copy of the package's class maps. A tone
 * that moves to another fill, or a role that moves to a fainter colour, shows
 * up here as a ratio. For the record, the tightest pairs today are muted on
 * warning (4.66:1 light) and muted on danger (4.87:1 light, 6.59:1 dark).
 * ------------------------------------------------------------------------- */

const UI_CSS = readFileSync(join(__dirname, '..', '..', '..', 'ui', 'ui.css'), 'utf8');

/**
 * The `--ax-*` token a top-level ui.css rule for `cls` paints `prop` from
 * (`ax-text-fg-muted` -> `--ax-fg-muted`), or undefined if there's no such
 * rule or it doesn't paint `prop`. The property has to start a declaration, so
 * `background-color` never reads as `color`.
 */
function paintedToken(cls: string, prop: 'color' | 'background-color'): string | undefined {
  const at = UI_CSS.indexOf(`\n.${cls} {`);
  if (at === -1) return undefined;
  const rule = UI_CSS.slice(at, UI_CSS.indexOf('}', at));
  return new RegExp(`[{;\\s]${prop}\\s*:\\s*hsl\\(var\\((--ax-[a-z0-9-]+)\\)`).exec(rule)?.[1];
}

/** The one token `el`'s own classes paint `prop` from. Throws on none and on two rather than picking one. */
function onePaint(el: Element, prop: 'color' | 'background-color'): string {
  const hits = [...el.classList].flatMap((cls) => {
    const token = paintedToken(cls, prop);
    return token === undefined ? [] : [[cls, token] as const];
  });
  if (hits.length !== 1) {
    const found = hits.map(([cls, token]) => `${cls} -> ${token}`).join(', ');
    throw new Error(`<${el.tagName.toLowerCase()}> paints ${prop} from ${hits.length} classes, want 1: [${found}]`);
  }
  return hits[0]![1];
}

/** The fill a `Notice` of `tone` paints behind everything inside it. */
function noticeFill(tone: NoticeTone): string {
  const { container, unmount } = render(createElement(Notice, { tone, announce: false }, 'words'));
  try {
    return onePaint(container.firstElementChild!, 'background-color');
  } finally {
    unmount();
  }
}

/** The colour a `Text` of `role` paints its words in. */
function textColour(role: TextRoleName): string {
  const { container, unmount } = render(createElement(Text, { role }, 'words'));
  try {
    return onePaint(container.firstElementChild!, 'color');
  } finally {
    unmount();
  }
}

/** Every tone and every role, typed, so a new one in the package fails `tsc` here until it is measured. */
const NOTICE_TONES = Object.keys({ info: 0, warning: 0, danger: 0, success: 0 } satisfies Record<NoticeTone, 0>) as NoticeTone[];
const TEXT_ROLES = Object.keys({
  body: 0,
  'body-strong': 0,
  meta: 0,
  caption: 0,
  code: 0,
} satisfies Record<TextRoleName, 0>) as TextRoleName[];

/** The dropped-loop guard again: see `tintCasesRegistered`. */
const noticeTextCasesRegistered: string[] = [];

describe('words inside a Notice', () => {
  it('reads a utility as the token its rule paints, for the property asked and no other', () => {
    expect(paintedToken('ax-text-fg-muted', 'color')).toBe('--ax-fg-muted');
    expect(paintedToken('ax-text-fg', 'color')).toBe('--ax-fg-default');
    expect(paintedToken('ax-bg-status-danger-soft', 'background-color')).toBe('--ax-status-danger-soft');
    // `background-color` is not `color`, and a class is not the start of a longer one.
    expect(paintedToken('ax-bg-status-danger-soft', 'color')).toBeUndefined();
    expect(paintedToken('ax-text-fg-muted', 'background-color')).toBeUndefined();
    expect(paintedToken('ax-text-f', 'color')).toBeUndefined();
  });

  it("measures the pair S7b-4 composes: a meta line, muted, on a danger Notice's fill", () => {
    expect(noticeFill('danger')).toBe('--ax-status-danger-soft');
    expect(textColour('meta')).toBe('--ax-fg-muted');
  });

  for (const [name, selector] of THEMES) {
    for (const tone of NOTICE_TONES) {
      noticeTextCasesRegistered.push(`${name}:${tone}`);
      it(`${name}: every Text role clears AA on the ${tone} Notice's fill`, () => {
        const fill = noticeFill(tone);
        const fillV = themeToken(selector, fill);
        expect(fillV, `${fill} missing from ${selector}`).toBeDefined();
        const under = TEXT_ROLES.flatMap((role) => {
          const colour = textColour(role);
          const textV = themeToken(selector, colour);
          if (textV === undefined) return [`${role}: ${colour} missing from ${selector}`];
          const ratio = contrast(textV, fillV!);
          return ratio >= AA_NORMAL ? [] : [`${role} (${colour}) is ${ratio.toFixed(2)}:1`];
        });
        expect(under, `Text on a ${tone} Notice (${fill}) in ${name}; AA needs ${AA_NORMAL}:1`).toEqual([]);
      });
    }
  }

  it('registers one case per theme per tone', () => {
    expect(noticeTextCasesRegistered).toEqual(THEMES.flatMap(([name]) => NOTICE_TONES.map((tone) => `${name}:${tone}`)));
  });
});

/** WCAG 2.1 1.4.11: a chart mark is a graphical object, so its floor is 3:1, not 4.5:1. */
const AA_NON_TEXT = 3;

describe('chart palette (VISUALS-1)', () => {
  for (const [name, selector] of THEMES) {
    const tokens = tokensAfter(selector);
    for (const n of [1, 2, 3, 4, 5]) for (const surface of ['--background', '--card'] as const) {
      it(`${name}: --chart-${n} on ${surface} clears ${AA_NON_TEXT}:1`, () => {
        const c = tokens.get(`--chart-${n}`);
        expect(c, `--chart-${n} missing from ${selector}`).toBeDefined();
        expect(contrast(c!, tokens.get(surface)!)).toBeGreaterThanOrEqual(AA_NON_TEXT);
      });
    }
  }
});
