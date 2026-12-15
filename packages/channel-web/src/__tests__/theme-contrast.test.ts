/**
 * Every accent pair in both themes, measured against the WCAG AA floor.
 *
 * A browser walk found two buttons below it: "Just this once" on the permission
 * card at 3.75:1 and "Turn it off anyway" on the sign-in lockout dialog at
 * 3.40:1 — the two most consequential buttons in the product. Both were white
 * text on an accent that dark mode deliberately LIGHTENS (primary 42% -> 56%,
 * destructive 50% -> 62%), which moves the accent toward white and squeezes
 * the text on top of it. (Those are today's values. When the bug was found
 * they read 44% -> 52% and 55% -> 62%; #537 darkened light-mode destructive
 * and TASK-425 moved primary. The direction of travel is what matters here,
 * and it has not changed.)
 *
 * A screenshot will not tell you that, and neither will a reviewer — 3.4:1 red
 * with white text looks fine until you measure it. So this measures, the same
 * way the walk did.
 *
 * Two directions matter and they pull against each other, which is the whole
 * reason the bug was subtle:
 *
 *   - `bg-primary` / `bg-destructive` with their `*-foreground` on top. Wants a
 *     DARK accent (or a dark foreground).
 *   - `text-primary` / `text-destructive` on the page background, which is how
 *     `--destructive` is used 37 times. Wants a BRIGHT accent in dark mode.
 *
 * Satisfying one by moving the accent breaks the other. Hence the split fix:
 * dark mode pairs its bright accents with a near-black foreground (which
 * `--warning-foreground` had been doing all along), and light mode darkens
 * `--destructive` because there that single move lifts both roles at once.
 *
 * This test reads the real stylesheet rather than a copy of the numbers, so it
 * fails on any future token edit that drops a pair below the floor.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createElement } from 'react';
import { render } from '@testing-library/react';
import { Notice, Text, type NoticeTone, type TextRoleName } from '@project-ax/ui';

const CSS = readFileSync(join(__dirname, '..', 'index.css'), 'utf8');
// The legacy names in index.css are `var(--ax-*)` aliases onto this theme, so
// contrast is measured on the values they resolve to.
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
 * `fg` painted at `alpha` over the opaque `under` — what the browser actually
 * puts on screen for a Tailwind `bg-<token>/<pct>` class.
 *
 * Rounded to whole channels for the same reason `hslTripleToRgb` is: these
 * measurements are meant to agree with a browser probe, and a browser hands
 * `getComputedStyle` 8-bit channels. The rounding is worth at most 0.02 on a
 * ratio, which is why the numbers written down here read 5.03 where an
 * unrounded pass reads 5.05.
 *
 * `under` must be OPAQUE — one fractional layer over a solid one. That is a
 * limit of this helper, NOT a claim about the tree, and the difference matters
 * because the tree does stack: `ApprovalCard`'s action preview is
 * `bg-background/70` painted directly on the card's own `bg-warning-soft/40`,
 * with `text-muted-foreground` on top of it.
 *
 * That stack gets no row, and the reason is a margin rather than an absence —
 * but NOT because the layers agree. They pull opposite ways, and getting that
 * backwards is how someone talks themselves into trusting the wrong one.
 * Measured for `--muted-foreground` at each layer, bare -> tinted -> preview:
 *
 *   light                5.20 -> 5.03 -> 5.15
 *   dark on --background 6.14 -> 5.51 -> 5.95
 *   dark on --card       5.03 -> 4.66 -> 5.78
 *
 * The TINT LOWERS contrast every time — it drags the surface toward mid-grey,
 * which is the entire reason this section exists. What rescues the preview is
 * the layer on top of it: `bg-background/70` pulls 70% of the way back to the
 * page, an extreme, and overshoots past where the tint alone sat. So the
 * single-layer rows below are the tighter bound and the stack rides on their
 * margin. A stacked surface whose top layer is NOT an extreme could land the
 * other way and would need its own row — `composite()` already accepts a
 * resolved `Rgb` as `under`, so measuring one is a call, not a rewrite.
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

/** Accent backgrounds and the foreground each one is always paired with. */
const ACCENT_PAIRS = [
  ['--primary', '--primary-foreground'],
  ['--action', '--action-foreground'],
  ['--destructive', '--destructive-foreground'],
  ['--warning', '--warning-foreground'],
  // The Download button on the Files tab is `variant="secondary"` (TASK-355),
  // which puts `--secondary-foreground` on `--secondary` as a real text pair.
  ['--secondary', '--secondary-foreground'],
] as const;

/** Accents that are ALSO used as text directly on a plain surface. */
const ACCENTS_USED_AS_TEXT = ['--primary', '--destructive', '--warning'] as const;

/**
 * An accent painted as text on its OWN tinted surface — `text-primary` on
 * `bg-primary-soft`, `text-destructive` on `bg-destructive-soft`.
 *
 * This is a THIRD direction, and nothing above measured it. `ACCENT_PAIRS`
 * measures the accent as a background under its `*-foreground`;
 * `ACCENTS_USED_AS_TEXT` measures it as text on a plain page or card. Neither
 * covers the accent as text on the *tint derived from itself*, which is the
 * lowest-contrast combination of the three by construction — both sides are the
 * same hue, so only the lightness gap does any work.
 *
 * TASK-425 is what surfaced it: `text-primary` on `bg-primary-soft` measured
 * **4.35:1 light / 4.28:1 dark**, under the floor, at four render sites — the
 * selected row in `WorkspaceSidebar`, `AgentFiles` and `AgentRail`, plus the
 * added-line row in `BundleDiffView`.
 *
 * Those two are this file's own formula. A browser probe read the light one as
 * 4.36; the gap is rounding, not disagreement, and it is worth keeping straight
 * about which number came from where.
 *
 * The fix was to move `--primary` (see the note in `index.css`), NOT
 * `--primary-soft`. That asymmetry is the part worth writing down, because the
 * soft token looks like the tempting thing to move and is the one that breaks:
 *
 *   - `--primary-soft`'s job is to be a VISIBLE selection tint, distinguishable
 *     from `--card` (the resting row) and `--muted` (the hover row). To fix the
 *     contrast from that side, light mode would need it at ~96.5% — LIGHTER
 *     than `--muted` at 96%, so the selected row would read as less emphasised
 *     than the merely-hovered one. Dark mode would need ~12%, within a point of
 *     `--card` at 11%, so the selected row would all but vanish on a card.
 *   - `--primary` has the opposite property: every one of its roles sits on the
 *     far side of it, so moving it AWAY from the surfaces lifts them all at
 *     once. Measured, 44% -> 42% light and 52% -> 56% dark: the defect pair
 *     4.35 -> 4.65 and 4.28 -> 4.73, and the three pairs that already passed
 *     improved too (`--primary-foreground` on `bg-primary` 4.97 -> 5.31 light
 *     and 4.72 -> 5.23 dark; `text-primary` on `--card` 4.97 -> 5.31 and
 *     4.58 -> 5.07). No role was traded away, so no role had to be split off.
 *
 * That is the opposite outcome to `--state-quiet` below, split off a
 * now-deleted fill token (`--ink-ghost`) when the roles genuinely pulled
 * against each other and the resolution WAS to split them. Which way a token
 * goes is a question to be measured, not assumed.
 *
 * `--warning` was withheld from this list by TASK-425 with its measurement
 * recorded here, and TASK-445 is the card that paid it off. It measured
 * **4.45:1 light** — this file's formula and the browser walk's probe agreeing
 * to three digits for once — on the `WorkspaceSidebar` count badge and the
 * `bits.tsx` "Waiting on you" badge.
 *
 * Both of those paint the tint SOLID, with no alpha, and that is the whole
 * reason this card survived contact and TASK-428's did not. TASK-428 reported
 * the same kind of number for the same token family, but the class it described
 * was `bg-warning-soft/40`; composited against what is behind it, that one was
 * already clear. A token reading is only the pixel when the paint is opaque.
 * Check which you have before believing the number.
 *
 * The fix was again to move the ACCENT, and the tint side was even less
 * available here than for `--primary`: darkening `--warning-soft` moves it
 * toward the accent and makes the text ratio WORSE (4.45 -> 4.08 at 85%), so
 * the only helpful direction is lighter, and by the time it clears with any
 * headroom (~97%) the held tint measures 1.04:1 against the white page — an
 * invisible badge in exchange for a readable one. `--warning` 36% -> 35% takes
 * the defect pair to **4.66:1 light**, and white on `bg-warning` and
 * `text-warning` on the page both go 4.84 -> 5.07 along with it. Dark measured
 * 8.47 throughout and did not move.
 */
const ACCENT_SOFT_PAIRS = [
  ['--primary', '--primary-soft'],
  ['--destructive', '--destructive-soft'],
  ['--warning', '--warning-soft'],
] as const;

/**
 * The plain surfaces those accents land on. `--card` is a SECOND surface, not
 * a synonym for `--background`: in light mode they happen to be the same white,
 * but dark mode lifts the card to `240 3% 11%` off a pure-black page. Anything
 * measured only against `--background` is therefore unmeasured on every card,
 * panel and chip in dark mode — which is most of the product.
 *
 * TASK-353 is what surfaced the gap: the workspace composer's attachment chip
 * puts `text-destructive` and `text-muted-foreground` on `bg-card`, and neither
 * pair was covered here. Currently: destructive 5.14 light / 5.06 dark,
 * muted-foreground 5.20 / 5.03, primary 4.97 / 4.58, warning 4.84 / 10.38. All
 * clear, and now they stay that way by test rather than by luck. (Light
 * muted-foreground read 4.83 when this note was written; TASK-380 darkened the
 * token to 44% and lifted it, which is the whole point of measuring here.)
 */
const PLAIN_SURFACES = ['--background', '--card', '--canvas'] as const;

/**
 * Body copy that is deliberately quiet. It is still text a person has to read
 * — "Ready to send" on an upload chip, every timestamp, every hint line — so
 * it answers to the same AA floor as anything else, and it is the token most
 * likely to be nudged lighter by someone chasing a calmer look.
 */
const QUIET_TEXT = '--muted-foreground';

/**
 * The opaque surfaces the quiet text is painted on — a SUPERSET of
 * `PLAIN_SURFACES`, and the two lists must NOT be collapsed into one.
 * `PLAIN_SURFACES` is the list the ACCENTS land on, and it stops at the page
 * and the card because that is where `text-primary` / `text-destructive` /
 * `text-warning` are actually used. `--muted-foreground` goes further: it is
 * also the text on a FILLED chip. Merging the lists would start asserting
 * `--warning` on `--muted` — a pairing that exists nowhere in the tree and
 * that measures 4.40:1, so the merge fails the suite on a fiction.
 *
 * `--muted` is what TASK-380 was: `text-muted-foreground` on `bg-muted`
 * measured 4.40:1 in light mode in a real browser — under the floor, and
 * unmeasured here because `--muted` was in neither list. It is not a rare
 * pairing, and it is not decorative: five sites render it as text a person
 * has to read — the Steps trigger in `AgentConversation`, every INACTIVE
 * `TabsTrigger` (`TabsList` sets the pair and only `data-[state=active]`
 * overrides it, so this is every tab strip in the product), the Routines
 * `TriggerChip`, the Thread search-results banner, and the admin `RoleCard`
 * pill. (the run-status chip, since replaced by `StatusBadge`, and the attachment/artifact icon tiles also carry the
 * pair, but they render a glyph — an em dash, an icon — and answer to the 3:1
 * non-text floor instead.)
 *
 * `--popover` is `PopoverContent`'s `bg-popover` surface, and the popovers in
 * `bits` and `ConnectorToolPermissions` put quiet text on
 * it. (It first came here for the shadcn `Command`, removed in
 * S6a-2; the package Combobox draws its own surface.) It holds the
 * same value as `--card` in both themes today; it is a separate token that can
 * drift, which is the same argument that put `--card` here.
 *
 * Deliberately NOT here, so the next person does not have to re-grep:
 *
 *   - `--secondary` — no `text-muted-foreground` pairing exists in the tree.
 *   - `--accent` — the one that does is `DialogClose`, whose only visible child
 *     is an `X` glyph (the label beside it is `sr-only`), so it answers to the
 *     3:1 non-text floor.
 *
 * Both currently hold the SAME value as `--muted` in either theme, so the
 * `--muted` row is already measuring their numbers. If either is ever given a
 * value of its own AND picks up readable quiet text, it needs its own row —
 * that divergence is exactly what caught `--card` out in TASK-353.
 *
 * Fractional variants (`bg-muted/60`, `bg-muted/30`, …) get no row of their
 * own: alpha-blending puts the effective surface strictly between `--muted`
 * and whatever is behind it, so the solid row bounds one end of every one of
 * them. If a fractional muted is ever layered over a surface that is NOT in
 * this list, that surface needs its own row.
 *
 * That argument covers fractional MUTED only, so one case sits outside every
 * list here: `ApprovalCard`'s `bg-warning-soft/40` holds `text-muted-foreground`.
 * It passes — and it now has rows of its own at the foot of this file rather
 * than a paragraph saying so, because "measured once, written down, enforced by
 * nobody" is how the number goes stale. See `ApprovalCard's surface`.
 *
 * It passes only BECAUSE it is fractional, which is the part worth writing
 * down: quiet text on a SOLID `bg-warning-soft` measures **4.10:1** in dark
 * mode, under the floor. Nothing renders that today — the solid `-soft`
 * surfaces carry their own accent text, not the quiet token. But a `-soft`
 * surface is the likeliest next place this defect appears, which is why the
 * section below reads the alpha out of the component instead of trusting it.
 * (For the record, solid light: warning-soft 4.78, destructive-soft 4.63,
 * primary-soft 4.54. Dark: 4.10 / 4.61 / 4.69. Those are this file's own
 * formula; the slightly higher figures this note used to carry came from an
 * unrounded pass.)
 */
const QUIET_TEXT_SURFACES = ['--background', '--card', '--popover', '--muted', '--canvas'] as const;

/**
 * One entry per `it` the quiet-text loop registers, appended at COLLECTION
 * time. Read by the dropped-loop guard at the bottom of the file — see the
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

      for (const [accent, soft] of ACCENT_SOFT_PAIRS) {
        it(`${accent} as text on ${soft} clears AA`, () => {
          const accentV = tokens.get(accent);
          const softV = tokens.get(soft);
          expect(accentV, `${accent} missing from ${selector}`).toBeDefined();
          expect(softV, `${soft} missing from ${selector}`).toBeDefined();
          expect(contrast(accentV!, softV!)).toBeGreaterThanOrEqual(AA_NORMAL);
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
 * Comments are not rendered classes. `AgentMenu.tsx` (deleted with the chat UI
 * in TASK-360) named `text-ink-ghost` in prose precisely to explain why it did
 * not use it, and that sentence was worth more than the false positive it
 * would otherwise have cost.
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
 * everything in between — including a real `text-ink-ghost` — leaving the guard
 * silently green. That is not hypothetical: it was caught in review, with a
 * working repro, on the first version of this file.
 *
 * Anchoring to the line start cannot see those, so the only way this errs now
 * is by KEEPING comment text, which trips the guard loudly instead of
 * silencing it. Wrong in the safe direction, on purpose.
 *
 * Residual gap, stated rather than hidden, and wider than the obvious one.
 * This is line-oriented, so it cannot tell that a line is inside a multi-line
 * STRING. Any line whose first non-whitespace is `/`+`*`, `*`, or `//` is
 * treated as comment syntax even when it is string content — all three were
 * demonstrated in review, and all three hide a usage rather than surfacing it.
 * Nothing in the tree has that shape, and `mentions every file that names the
 * class` below is the backstop that would catch it anyway.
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

/** Does this source file paint `cls`, ignoring anything said about it in prose? */
function paints(src: string, cls: string): boolean {
  return new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(stripComments(src));
}

/**
 * Every file Tailwind compiles classes out of. `tailwind.config.ts` globs
 * `['./index.html', './src/**\/*.{ts,tsx}']`, so `index.html` is a real usage
 * site and is scanned too — a class parked there would be live and invisible to
 * a scan that stopped at `src/`. CSS is included as well, since a token can be
 * applied through an `@apply` rule rather than a className.
 *
 * Tests are excluded on purpose: `AgentMenu.test.tsx` asserts the class is
 * ABSENT, so scanning it would make the guard trip on its own enforcement.
 * Nothing under `__tests__` renders production UI.
 */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(path));
    else if (/\.(tsx?|css)$/.test(entry.name)) out.push(path);
  }
  return out;
}

function sourceFiles(): string[] {
  return [...walk(SRC_ROOT), join(SRC_ROOT, '..', 'index.html')];
}

/** Relative paths of every shipped file painting `cls`, sorted. */
function filesPainting(cls: string): string[] {
  return sourceFiles()
    .filter((path) => paints(readFileSync(path, 'utf8'), cls))
    .map((path) => relative(SRC_ROOT, path))
    .sort();
}

/** Same walk, but on the RAW text — comments included. See the backstop below. */
function filesMentioning(cls: string): string[] {
  const re = new RegExp(`(?<![\\w-])${cls}(?![\\w-])`);
  return sourceFiles()
    .filter((path) => re.test(readFileSync(path, 'utf8')))
    .map((path) => relative(SRC_ROOT, path))
    .sort();
}

/* ------------------------------------------------------------------------- *
 * `--state-quiet` — also a fill, never ink (TASK-484).
 * ------------------------------------------------------------------------- */

/**
 * The same ban `--ink-ghost` used to carry, for the token TASK-450 split off
 * it. `--ink-ghost` itself was deleted in TASK-360 along with the composer's
 * send circle, the one thing it still filled — so this section now also
 * carries the shared scanner's own anti-vacuity coverage (below), which used
 * to live under that token instead.
 *
 * `--state-quiet` was tuned to clear the 3:1 NON-text floor for the state dots
 * (see the non-text section at the foot of this file), and it does — but 3:1 is
 * not the text floor. As text it measures 3.66:1 on the light page and 3.33:1 on
 * light `--muted`, 3.41:1 on a dark card: every surface, both themes, under 4.5.
 * And Tailwind publishes `text-state-quiet` from the same colour entry as
 * `bg-state-quiet`, exactly as it used to for the deleted `text-ink-ghost`.
 * Symmetric risk; so, symmetric guard.
 *
 * There was no violation when this was written. It is here so the first one
 * fails a test instead of shipping — a dot token looks like a reasonable colour
 * for a quiet label, which is precisely the mistake this ban exists to stop.
 *
 * It reuses the shared scanner (`filesPainting`, `filesMentioning`,
 * `stripComments`), so the anti-vacuity work below — the stray-slash-star
 * fixtures, the tree-visibility check — covers those functions for every
 * token that uses them, this one included. What is specific to THIS class:
 * the premise pin, the usage ban, the matcher pinned on this class's own
 * spelling, and the raw-mention backstop.
 */
const STATE_QUIET = '--state-quiet';

/** The Tailwind class the token publishes as text. */
const STATE_QUIET_TEXT_CLASS = 'text-state-quiet';

const STATE_QUIET_TEXT_SITES = filesPainting(STATE_QUIET_TEXT_CLASS);

describe('--state-quiet is a fill, never ink', () => {
  for (const [name, selector] of THEMES) {
    it(`${name}: keeps the state token legible and reserved for marks`, () => {
      const tokens = tokensAfter(selector);
      const quiet = tokens.get(STATE_QUIET);
      expect(quiet, `${STATE_QUIET} missing from ${selector}`).toBeDefined();

      const measured = QUIET_TEXT_SURFACES.map((surface) => {
        const bg = tokens.get(surface);
        expect(bg, `${surface} missing from ${selector}`).toBeDefined();
        return [surface, contrast(quiet!, bg!)] as const;
      });
      const readout = measured.map(([s, c]) => `${s} ${c.toFixed(2)}:1`).join(', ');
      const worst = Math.min(...measured.map(([, c]) => c));

      expect(worst, `${STATE_QUIET} is illegible in ${name} (${readout})`).toBeGreaterThanOrEqual(3);

      expect(
        STATE_QUIET_TEXT_SITES,
        `${STATE_QUIET} is ${readout} in ${name} — AA needs ${AA_NORMAL}:1, and 3:1 is the ` +
          `floor for dots, not words. Use \`text-muted-foreground\` for quiet copy. ` +
          `These files paint it as text:\n  ` +
          STATE_QUIET_TEXT_SITES.join('\n  '),
      ).toEqual([]);
    });
  }

  /**
   * Anti-vacuity for this class's spelling: the matcher sees `text-state-quiet`
   * in the shapes it would really arrive in — a variant prefix, an opacity
   * suffix — and does not confuse it with the fill.
   */
  it('reads this class in code, and not the fill or a longer name', () => {
    expect(paints('<span className="text-state-quiet" />', STATE_QUIET_TEXT_CLASS)).toBe(true);
    expect(paints("  'text-xs hover:text-state-quiet',", STATE_QUIET_TEXT_CLASS)).toBe(true);
    expect(paints('<i className="text-state-quiet/80" />', STATE_QUIET_TEXT_CLASS)).toBe(true);
    expect(paints('<span className="bg-state-quiet" />', STATE_QUIET_TEXT_CLASS)).toBe(false);
    expect(paints('<span className="text-state-quieter" />', STATE_QUIET_TEXT_CLASS)).toBe(false);
    expect(paints('// never text-state-quiet', STATE_QUIET_TEXT_CLASS)).toBe(false);

    // And the fill is really in the tree, so the empty result above is a scan
    // that looked at live users of this token and found no text among them —
    // not a scan of a token nobody uses.
    // (`bg-state-quiet` itself has no live user since the status marks moved
    // to `@project-ax/ui`, so the proof uses a fill the tree still paints.)
    expect(filesPainting('bg-primary')).toEqual(
      expect.arrayContaining(['components/BrandMark.tsx']),
    );
  });

  /**
   * Anti-vacuity for the shared scanner itself (`filesPainting`, `sourceFiles`,
   * `walk`). This coverage used to live under the `--ink-ghost` ban before
   * TASK-360 deleted that token along with the composer; it moved here rather
   * than disappearing with it, because the functions it proves are still load-
   * bearing for the empty-result assertions above and for `ACCENT_SOFT_PAIRS`'
   * completeness check below.
   *
   * An empty scan result is the SAME shape as a broken scanner that walked the
   * wrong directory or stripped the whole file, so prove it can see real
   * classes in the real tree before believing it about an absent one.
   */
  it('the source scan can see the tree it is asserting about', () => {
    const files = sourceFiles();
    expect(files.length).toBeGreaterThan(50);
    expect(files.some((f) => f.endsWith('index.css'))).toBe(true);
    expect(filesPainting('text-muted-foreground').length).toBeGreaterThan(10);
  });

  /**
   * Pins `paints` on a fixture, both directions. The comment-stripping is the
   * part that can only ever HIDE a real usage, so assert it keeps code AND
   * drops prose — and that it does not match a longer class that merely starts
   * the same way.
   */
  it('reads code and ignores comments', () => {
    expect(paints('<span className="text-state-quiet" />', STATE_QUIET_TEXT_CLASS)).toBe(true);
    expect(paints("  'uppercase text-state-quiet mt-1.5';", STATE_QUIET_TEXT_CLASS)).toBe(true);
    expect(
      paints('{/* not `text-state-quiet`, which is too faint */}', STATE_QUIET_TEXT_CLASS),
    ).toBe(false);
    expect(paints('// avoid text-state-quiet here', STATE_QUIET_TEXT_CLASS)).toBe(false);
    expect(paints(' * uses text-state-quiet for the label', STATE_QUIET_TEXT_CLASS)).toBe(false);
    expect(paints('<span className="bg-state-quiet" />', STATE_QUIET_TEXT_CLASS)).toBe(false);
    expect(paints('<span className="text-state-quietly" />', STATE_QUIET_TEXT_CLASS)).toBe(false);

    // A multi-line block comment is still stripped, and real code on the
    // closing line survives it.
    const block = [
      '  /**',
      '   * `text-state-quiet` is too faint to read.',
      '   */',
      '  const x = 1;',
    ].join('\n');
    expect(paints(block, STATE_QUIET_TEXT_CLASS)).toBe(false);
    expect(
      paints(['  /* note */ <b className="text-state-quiet" />'].join('\n'), STATE_QUIET_TEXT_CLASS),
    ).toBe(true);
  });

  /**
   * The regression that review caught on the deleted `--ink-ghost` ban, kept
   * as a fixture here because the bug is invisible: it made the guard PASS.
   *
   * The first version of `stripComments` did a file-wide
   * `replace(/\/\*[\s\S]*?\*\//g, '')`. A bare `/` + `*` in ordinary code —
   * a route path like `'…/files/*'`, or `documents/*.md` rendered as JSX text,
   * both represented by the fixtures below — was read as an opening delimiter and
   * paired with the next real close far below, deleting a real class in
   * between. Green suite, unguarded token.
   *
   * These are the reviewer's exact repro shapes. Case C is the control: if it
   * ever goes false, the scanner is broken in the loud direction instead.
   */
  it('does not let a stray slash-star in code swallow a real usage', () => {
    const caseA = [
      '      <code>documents/*.md</code>',
      '      <span className="text-state-quiet">{row.source}</span>',
      '      {/* a later block comment, whose close pairs with the text above */}',
    ].join('\n');
    expect(paints(caseA, STATE_QUIET_TEXT_CLASS)).toBe(true);

    const caseB = [
      "      const rx = /\\/api\\/workspace\\/agents\\/:id\\/files\\/*/;",
      '      <span className="text-state-quiet" />',
      '      {/* trailing comment */}',
    ].join('\n');
    expect(paints(caseB, STATE_QUIET_TEXT_CLASS)).toBe(true);

    const caseC = '<span className="text-state-quiet" />';
    expect(paints(caseC, STATE_QUIET_TEXT_CLASS)).toBe(true);
  });

  /**
   * The raw-text backstop, for the same reason the deleted `--ink-ghost` ban
   * had one: comment stripping can only ever LOSE a usage, so pin every file
   * that so much as names the class. The one entry is the token's own note in
   * the stylesheet saying not to use it.
   */
  it('mentions every file that names the class, prose included', () => {
    expect(filesMentioning(STATE_QUIET_TEXT_CLASS)).toEqual(['index.css']);
  });
});

/* ------------------------------------------------------------------------- *
 * Is `ACCENT_SOFT_PAIRS` complete? — the question that cost TASK-445.
 * ------------------------------------------------------------------------- */

/**
 * `ACCENT_SOFT_PAIRS` is a hand-maintained list, and a hand-maintained list of
 * things-to-check fails in one direction: silently, by omission. That is not a
 * hypothetical here. `--warning` was missing from it for the entire life of the
 * list, the pairing it describes rendered at two sites the whole time, and it
 * measured 4.45:1. The list did not go wrong — it was never asked whether it
 * was finished.
 *
 * So ask. Derive the accent families from `tailwind.config.ts` (whatever
 * publishes a `hsl(var(--<family>-soft))`), scan the shipped tree for files
 * that paint `bg-<family>-soft` alongside `text-<family>`, and require the pair
 * to be measured above.
 *
 * **Which direction does this fail in?** Closed, deliberately, at three points:
 *
 *   - It is FILE-level, not element-level. A file painting the tint on one
 *     element and the accent text on another is flagged even if the two never
 *     meet. Within a file that is a superset of the real pairings, so it cannot
 *     miss one, and the cost of a false flag is a measurement someone takes
 *     once and a row that then passes forever. An element-level parse would be
 *     the tighter answer and the one that can be wrong quietly; this is the
 *     other trade.
 *
 *     State the residual gap rather than hide it, the way the rest of this file
 *     does: the guarantee is co-location, NOT existence. A pairing assembled
 *     across two files — a parent painting `bg-<f>-soft` and a child painting
 *     `text-<f>`, meeting only in the DOM — co-locates nowhere and is exempted
 *     by the zero-sites case below. Tailwind forces each class to appear
 *     literally somewhere, which is what makes the scan possible at all, but it
 *     does not force them to appear TOGETHER. Every pairing in the tree today
 *     co-locates, and the two anchors pin the one this card is about; a split
 *     pairing is the shape to watch for, and the honest answer if one appears
 *     is to widen the scan, not to trust this sentence.
 *
 *     The same coarseness bites the other way: a file using the tint and the
 *     accent text on unrelated elements is forced to add a row for a pairing
 *     that never renders. Adding a PASSING row costs nothing. If such a
 *     fictional row ever FAILS, the fix is to confirm it is fiction and narrow
 *     the scan — not to bolt on an exemption, which is how the list got a hole
 *     in the first place.
 *   - There is NO alpha exemption. `paints` matches `bg-warning-soft/40` as
 *     readily as the solid class, so a fractional tint still demands its row.
 *     The temptation is to skip fractional paints on the grounds that the solid
 *     number does not describe them — true, and exactly backwards as a rule:
 *     the exemption would be keyed on a SHAPE, and every future unmeasured
 *     pairing could wear that shape. `ApprovalCard` is the precedent for what
 *     to do instead — measure the composited pixel, in its own block below.
 *   - The one exemption that does exist — a family no file paints as text —
 *     is the case where there is genuinely nothing to measure, and it is the
 *     one an empty scan would forge. So the scan is anchored: the family this
 *     card is about has its sites pinned by name, and a scan that stopped
 *     seeing the tree fails there instead of quietly exempting everything.
 */
const TAILWIND_CONFIG = readFileSync(join(SRC_ROOT, '..', 'tailwind.config.ts'), 'utf8');

/** Accent families tailwind publishes a `-soft` tint for, e.g. `warning`. */
const SOFT_FAMILIES = [
  ...new Set(
    [...TAILWIND_CONFIG.matchAll(/hsl\(var\(--([\w-]+)-soft\)\)/g)].map((m) => m[1]!),
  ),
].sort();

/** Shipped files painting both `bg-<family>-soft` and `text-<family>`. */
function softTextSites(family: string): string[] {
  return sourceFiles()
    .filter((path) => {
      const src = readFileSync(path, 'utf8');
      return paints(src, `bg-${family}-soft`) && paints(src, `text-${family}`);
    })
    .map((path) => relative(SRC_ROOT, path))
    .sort();
}

/** One entry per family the per-family loop below actually registers a case for. */
const softPairCasesRegistered: string[] = [];

describe('ACCENT_SOFT_PAIRS covers every soft tint the tree paints as text', () => {
  /**
   * The parse anchor. If this regex ever stopped matching, `SOFT_FAMILIES`
   * would be empty, every case below would loop zero times, and the whole
   * describe would go green on nothing — the precise failure it exists to
   * prevent.
   *
   * Pinned exactly rather than loosely, so a FIFTH soft tint lands here as a
   * red test rather than as silence. Satisfying it is one line plus a
   * measurement, which is the point: a new tinted accent should cost a thought.
   *
   * `rule` is here and is not an accent — `rule-soft` is the hairline border
   * ModelConfigTab and RoleCard draw, and there is no `--rule` token for
   * anything to paint as text. It stays in the list anyway. Trimming
   * it would mean filtering families by whether a matching accent token exists,
   * and that filter is a shape a genuinely unmeasured family could wear. A
   * family nothing paints as text costs nothing here; it simply finds no sites.
   */
  it('reads the soft tints tailwind publishes', () => {
    expect(SOFT_FAMILIES).toEqual(['destructive', 'primary', 'rule', 'warning']);
  });

  /**
   * The scan anchor: every family's sites, pinned by name. A rename, a move or
   * a new site shows up here as a red test naming the file, which is the
   * cheapest possible way to be told.
   *
   * Every family is empty since S8-1: moving ConnectorDetails' Remove onto the
   * package Button took the last `bg-<family>-soft` paint out of the shipped
   * tree. An empty map is exactly what a scan that stopped seeing the tree
   * would return, so the positive control below now carries the "the scan
   * still sees the tree" job a non-empty family used to. A new
   * `bg-<family>-soft` paint turns this test red until its file is added here;
   * the job of the anchor is to make that addition a deliberate change.
   *
   * TASK-445's warning pair was the selected "Ask first" toggle in the
   * connector editor (TASK-737). S8-1 moved the tool verdicts onto the package
   * ToggleGroup and dropped their per-verdict colours (the icon and the label
   * carry the meaning), so nothing paints that pair any more; its
   * ACCENT_SOFT_PAIRS row stays measured all the same.
   */
  it('finds each soft tint exactly where the tree paints it as text', () => {
    expect(Object.fromEntries(SOFT_FAMILIES.map((f) => [f, softTextSites(f)]))).toEqual({
      destructive: [],
      primary: [],
      rule: [],
      warning: [],
    });
  });

  /**
   * The positive control for the anchor above. With every family empty, the
   * anchor alone can't tell "nothing paints a soft tint" from "the scan read
   * nothing". So prove the scan reads a known shipped file and `paints` finds a
   * class that file is known to paint.
   */
  it('the scan still sees the tree (positive control)', () => {
    const known = join(SRC_ROOT, 'components/workspace/ConnectorDetails.tsx');
    expect(sourceFiles()).toContain(known);
    expect(paints(readFileSync(known, 'utf8'), 'text-muted-foreground')).toBe(true);
  });

  /**
   * The dropped-loop guard, the third in this file after
   * `quietTextCasesRegistered` and `tintCasesRegistered`. The loop below is the
   * newest auto-merge collision surface here, and it fails the same way they
   * did: a clean merge that keeps `SOFT_FAMILIES` and the two anchors but drops
   * the `for` stays entirely GREEN, because neither anchor depends on the loop
   * running. The per-family enforcement would just quietly stop existing — this
   * block's own hazard, one level up.
   *
   * So count the registrations at collection time and compare them to the
   * families. Note this reads what was REGISTERED, not what passed: a dropped
   * loop registers nothing and fails here loudly.
   */
  it('registers one measured-pair case per soft family', () => {
    expect(softPairCasesRegistered).toEqual([...SOFT_FAMILIES]);
  });

  for (const family of SOFT_FAMILIES) {
    softPairCasesRegistered.push(family);
    it(`--${family}-soft painted with text-${family} is a measured pair`, () => {
      const sites = softTextSites(family);
      if (sites.length === 0) return; // nothing paints it; nothing to measure
      const measured = ACCENT_SOFT_PAIRS.some(
        ([accent, soft]) => accent === `--${family}` && soft === `--${family}-soft`,
      );
      expect(
        measured,
        `${sites.join(', ')} paint bg-${family}-soft with text-${family}, but ` +
          `['--${family}', '--${family}-soft'] is not in ACCENT_SOFT_PAIRS, so ` +
          `no theme measures it. Add the row.`,
      ).toBe(true);
    });
  }
});

/* ------------------------------------------------------------------------- *
 * `ApprovalCard`'s tinted surface — the one the token pairs above cannot see.
 * ------------------------------------------------------------------------- */

/**
 * A FRACTIONAL surface, which is a shape every list above is blind to.
 *
 * Everything before this measures one token against another. `ApprovalCard`
 * paints `bg-warning-soft/40`, and 40%-of-a-token-over-something-else is not a
 * token, so no pair in this file describes the pixels a reader is actually
 * looking at. That gap is not academic — it is how TASK-428 was written.
 *
 * TASK-428 REPORTED 4.10:1 FOR THIS CARD'S BODY COPY IN DARK MODE, AND IT DOES
 * NOT REPRODUCE. 4.10:1 is this file's own figure for quiet text on a SOLID
 * `bg-warning-soft` — the number the note on `QUIET_TEXT_SURFACES` records
 * precisely because nothing renders it. The probe read the declared token and
 * not the composited pixel. A re-walk of the same surface got 5.03 light /
 * 5.50 dark against this section's 5.03 / 5.51 — inside the ±0.02
 * browser-versus-formula gap this file budgets elsewhere, so the instrument
 * agrees once it composites.
 *
 * What ships here is therefore not a fix. It is the measurement, enforced:
 *
 *   `--muted-foreground`  5.03 light, 5.51 dark on `--background`, 4.66 dark on `--card`
 *   `--destructive`       4.97 light, 5.55 dark on `--background`, 4.69 dark on `--card`
 *
 * Both clear AA on every backdrop. Light mode shows one number because
 * `--card` and `--background` are the same white there.
 *
 * TWO BACKDROPS, because the card does not carry one. The approval stack in
 * `Composer.tsx` and the thread row in `AgentConversation.tsx` both paint no
 * background of their own, so today the card sits on the page (`--background`).
 * `--card` is measured as well: it is the darker of the two in dark mode and
 * therefore the tighter bound, and re-parenting this card onto a panel is a
 * layout change nobody would think to re-measure.
 *
 * `--destructive` is here because it is the same surface, not a second topic:
 * the stale-guard line and the failed-resolve notice are `text-destructive` on
 * this exact tint, and they are the two sentences a reader most needs when
 * something has gone wrong.
 *
 * NO TOKEN VALUE MOVES. `--warning` and `--warning-soft` are left exactly as
 * they are, deliberately — `text-warning` on solid `bg-warning-soft` IS under
 * the floor at 4.45:1 light, and that pair is TASK-445's card. Fixing it from
 * here would move a token under two cards at once.
 *
 * THE ALPHA IS READ OUT OF THE COMPONENT, NOT WRITTEN DOWN HERE. That is the
 * load-bearing choice. Every number above depends on the `/40`: the same quiet
 * text on the solid tint is the 4.10:1 the card reported, so a future edit that
 * drops the alpha reintroduces a real defect that a hard-coded `0.4` here would
 * cheerfully keep measuring as fine. Reading it back means the rows re-measure
 * whatever ships — a change to `/60` simply gets checked, and a change to solid
 * fails with the true ratio rather than tripping a "do not touch this class"
 * guard nobody can act on.
 */
const APPROVAL_CARD = 'components/workspace/ApprovalCard.tsx';

/** The tint `ApprovalCard` actually paints, parsed from its source. */
interface Tint {
  /** The custom property behind the Tailwind class, e.g. `--warning-soft`. */
  token: string;
  /** `0`-`1`. A bare class with no `/pct` suffix is fully opaque. */
  alpha: number;
  /** The class as written, for failure messages. */
  cls: string;
}

/**
 * Comments are stripped first (`stripComments`, with its own fixtures above),
 * because this file's block comments discuss `bg-warning-soft` in prose and a
 * raw scan would count those as paint.
 *
 * A VARIANT PREFIX IS MATCHED AND THEN REJECTED, rather than not matched. That
 * looks like a long way round to the same place and it is not: a regex that
 * simply could not see `dark:bg-warning-soft/60` would keep measuring the
 * unprefixed class and apply its alpha to the dark rows, which is a silent
 * wrong answer in exactly the theme this whole section is about. Matching the
 * prefix and throwing turns a conditional surface into a loud "give this its
 * own rows" instead. Every other mutation already fails loud: two classes hit
 * the count check, an interpolated class or an arbitrary `/[0.4]` opacity
 * yields no percentage and trips the fractional assertion.
 *
 * The prefix class is deliberately wider than `dark:`/`light:`. A first pass
 * matched `[a-z-]+`, which reads as "a variant" and is not — `2xl:` and
 * `data-[state=open]:` both start with something else, so they slipped through
 * as UNCONDITIONAL tints, which is the silent case again one character over.
 * Residual gap, named rather than implied: a prefix built by interpolation
 * (`` `${v}:bg-warning-soft` ``) still reads as unprefixed. Nothing in this
 * tree builds a class that way, and the count check catches it the moment it
 * appears beside the plain one.
 */
function parseTint(source: string): Tint {
  const src = stripComments(source);
  const hits = [
    ...src.matchAll(
      /(?<![\w-])(?:([\w.:[\]=&>~*-]+):)?bg-(warning-soft|card)(?:\/(\d{1,3}))?(?![\w-])/g,
    ),
  ];
  if (hits.length !== 1) {
    const found = hits.length === 0 ? 'none' : hits.map((h) => h[0]).join(', ');
    throw new Error(
      `${APPROVAL_CARD} paints ${hits.length} surface classes (${found}); ` +
        `this section measures exactly one. If the card's surface changed, re-read ` +
        `the note above and give the new surface its own rows — do not delete these.`,
    );
  }
  const [cls, variant, name, pct] = hits[0]!;
  if (variant !== undefined) {
    throw new Error(
      `${APPROVAL_CARD} paints \`${cls}\` — a variant-prefixed surface, so the card ` +
        `no longer has one tint for every theme. Measure each branch on its own rows ` +
        `rather than letting this one stand in for both.`,
    );
  }
  return { token: `--${name!}`, alpha: pct === undefined ? 1 : Number(pct) / 100, cls: cls! };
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
    const ws = dark.get('--warning-soft')!;
    const mf = dark.get('--muted-foreground')!;
    expect(contrast(mf, composite(ws, 1, '0 0% 100%'))).toBeCloseTo(contrast(mf, ws), 10);
  });

  /**
   * Anti-vacuity for the parser, which is the one piece here that can be wrong
   * QUIETLY. Everything else fails with a ratio; a parser that reads the wrong
   * alpha just measures a different surface and reports it as fine.
   *
   * The `dark:` case is the one review found. A regex that could not see a
   * variant prefix would keep reading the unprefixed class and apply its alpha
   * to the dark rows — a wrong answer in exactly the theme this section is
   * about, and a silent one. So it is matched and rejected, and that is pinned
   * here rather than left to the comment above.
   */
  it('reads the alpha off a class, and refuses the shapes it cannot stand in for', () => {
    expect(parseTint('<Card className="bg-warning-soft/40" />')).toMatchObject({
      token: '--warning-soft',
      alpha: 0.4,
      cls: 'bg-warning-soft/40',
    });
    // No percentage suffix is opaque, not "unknown".
    expect(parseTint('<Card className="bg-warning-soft" />').alpha).toBe(1);

    // A theme-conditional surface cannot be measured by one row per theme.
    expect(() => parseTint('<Card className="dark:bg-warning-soft/60" />')).toThrow(
      /variant-prefixed/,
    );
    // Not every variant starts with a letter, and one that slips through reads
    // as an UNCONDITIONAL tint — the silent case the prefix check exists for.
    expect(() => parseTint('<Card className="2xl:bg-warning-soft/40" />')).toThrow(
      /variant-prefixed/,
    );
    expect(() => parseTint('<Card className="data-[state=open]:bg-warning-soft/40" />')).toThrow(
      /variant-prefixed/,
    );
    expect(() => parseTint('<Card className="md:hover:bg-warning-soft/40" />')).toThrow(
      /variant-prefixed/,
    );

    // The lookbehind still protects both ends: neither of these is the class.
    expect(() => parseTint('<Card className="flex-bg-warning-soft" />')).toThrow(/paints 0/);
    expect(() => parseTint('<Card className="bg-warning-softer" />')).toThrow(/paints 0/);
    expect(() =>
      parseTint('<Card className="bg-warning-soft/40 dark:bg-warning-soft/60" />'),
    ).toThrow(/paints 2 surface classes/);

    // Gone entirely, or hidden behind interpolation: loud, not green.
    expect(parseTint('<Card className="bg-card" />')).toMatchObject({ token: '--card', alpha: 1 });

    // Prose about the class is not paint — this file's own comments say
    // `bg-warning-soft` repeatedly, and so does the component's.
    expect(() => parseTint('  /* bg-warning-soft is the tint */')).toThrow(/paints 0/);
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

/* ------------------------------------------------------------------------- *
 * Shared non-text measuring helpers.
 *
 * The state-dot floor (WCAG 1.4.11, 3:1) used to be measured here by reading
 * the old state dots' fills out of source. Every mark now comes from
 * `@project-ax/ui`'s `StatusMark`/`StatusBadge`, whose tone fills are measured
 * in that package (`foundation/__tests__/contrast.test.ts`: each status base on
 * every surface at 3:1, and on its own soft fill at 4.5:1). What stays is the
 * 3:1 constant and the one-background-class reader, which other rows use.
 * ------------------------------------------------------------------------- */

const AA_NON_TEXT = 3;

/**
 * The one `bg-*` class in a className string, as a token plus alpha.
 *
 * Throws on zero and on two rather than picking one: a class string that grew a
 * second background would otherwise silently measure the wrong one.
 */
function bgFill(cls: string): { token: string; alpha: number; cls: string } {
  const hits = [...cls.matchAll(/(?<![\w-])bg-([a-z][\w-]*?)(?:\/(\d{1,3}))?(?![\w/-])/g)];
  if (hits.length !== 1) {
    throw new Error(
      `expected exactly one bg-* class, found ${hits.length} in "${cls}"` +
        (hits.length > 1 ? ` (${hits.map((h) => h[0]).join(', ')})` : ''),
    );
  }
  const [whole, name, pct] = hits[0]!;
  return { token: `--${name!}`, alpha: pct === undefined ? 1 : Number(pct) / 100, cls: whole! };
}

describe('bgFill', () => {
  /**
   * `bgFill` is what turns a class into a measured token, so pin it on the
   * shapes this tree actually contains, including a `shadow-[…color-mix(…)]`,
   * the one kind of string that looks like it might carry a second background
   * and does not.
   */
  it('extracts exactly one background token per class', () => {
    expect(bgFill('bg-state-quiet')).toMatchObject({ token: '--state-quiet', alpha: 1 });
    expect(bgFill('bg-state-quiet animate-pulse')).toMatchObject({ token: '--state-quiet' });
    expect(
      bgFill(
        'bg-primary shadow-[0_0_0_3px_color-mix(in_srgb,hsl(var(--primary))_18%,transparent)]',
      ),
    ).toMatchObject({ token: '--primary' });
    expect(bgFill('bg-warning-soft/40')).toMatchObject({ token: '--warning-soft', alpha: 0.4 });

    // Zero and two are both loud. A mark with no fill is a mark that vanished;
    // two fills means this helper would otherwise be picking one at random.
    expect(() => bgFill('animate-pulse')).toThrow(/found 0/);
    expect(() => bgFill('bg-primary bg-destructive')).toThrow(/found 2/);
    // The lookbehind protects both ends, exactly as it does for the tint parser.
    expect(() => bgFill('hover-bg-primary')).toThrow(/found 0/);
  });
});

/* ------------------------------------------------------------------------- *
 * Hover fills on filled accent controls.
 * ------------------------------------------------------------------------- */

/**
 * A hover is a state a person sits in while they read the label and decide
 * whether to press — it answers to the same AA floor as the resting fill.
 *
 * TASK-511 is what surfaced the gap: a browser walk (TASK-358) measured the
 * primary consent button at 4.47:1 on hover in BOTH themes, while every resting
 * pair above passed. The cause was shadcn's stock `hover:bg-primary/90`: 10% of
 * the surface behind the button bleeds through, and in both themes that surface
 * sits on the same side of the accent as the foreground (white page under white
 * text in light, black page under near-black text in dark). So the hover drifts
 * TOWARD the text. This file's formula: primary 4.48 light / 4.32 dark on the
 * page, destructive 4.46 / 4.30 — the destructive variant had the same defect
 * and nothing had measured it either. `Badge` carried the same treatment at
 * `/80` and was worse: 3.75 / 3.53 primary, 3.79 / 3.53 destructive.
 *
 * Nothing above could see it, because every row measures a TOKEN and a hover
 * class is not one — `bg-primary/90` is a composite of a token and whatever the
 * control happens to sit on. So, as in the `ApprovalCard` and state-dot
 * sections, THE CLASS IS READ OUT OF THE COMPONENT, alpha included, and
 * composited over every opaque surface a button can sit on. Reverting either
 * component to `/90` fails these rows with the true number rather than passing
 * because a constant here moved with it.
 *
 * `secondary` is deliberately NOT a row: its hover is `bg-secondary/80` with a
 * foreground at ~16:1, and a fractional variant of a near-surface fill only
 * moves further from its text. `outline` and `ghost` hover to `--accent` with
 * `--accent-foreground`, a solid pair the same value as `--muted` under the
 * body text, 16:1+. If either ever carries a mid-tone fill, it needs a row.
 */
const HOVER_SITES = [
  ['components/ui/button.tsx', 'default'],
  ['components/ui/button.tsx', 'destructive'],
] as const;

/**
 * Opaque surfaces a filled control can sit on. Only matters for a fractional
 * hover — a solid one paints the same pixel everywhere — but it is listed in
 * full so a future `/90` is measured on the worst of them, not the first.
 * `--popover` is where dialog buttons live; `--muted` carries tab strips and
 * filled chips.
 */
const CONTROL_SURFACES = ['--background', '--card', '--popover', '--muted'] as const;

/**
 * One cva variant's class string, read out of the component's source.
 *
 * Scoped to the `variant: { … }` block, because `size` has a `default:` arm of
 * its own and "the first `default:`" would be a size string.
 */
function variantClasses(src: string, variant: string): string {
  const code = stripComments(src);
  const blocks = [...code.matchAll(/(?<![\w-])variant:\s*\{([^}]*)\}/g)];
  if (blocks.length !== 1) {
    throw new Error(`expected exactly one "variant: { … }" block, found ${blocks.length}`);
  }
  const hits = [
    ...blocks[0]![1]!.matchAll(new RegExp(`(?<![\\w-])${variant}:\\s*"([^"]*)"`, 'g')),
  ];
  if (hits.length !== 1) {
    throw new Error(`expected exactly one "${variant}:" variant string, found ${hits.length}`);
  }
  return hits[0]![1]!;
}

/**
 * The resting fill, the hover fill and the text token of one variant string.
 *
 * Each must appear exactly once. A second `hover:bg-*` (say a `dark:hover:`
 * override added later) would mean the dark rows measure the wrong class, so
 * any variant-prefixed hover other than the bare `hover:` is refused rather
 * than silently skipped.
 */
function hoverPair(cls: string): {
  rest: { token: string; alpha: number };
  hover: { token: string; alpha: number; cls: string };
  text: string;
} {
  const tokens = cls.split(/\s+/).filter(Boolean);
  const unprefixed = tokens.filter((t) => !t.includes(':')).join(' ');
  const prefixedBg = tokens.filter((t) => /:bg-/.test(t));
  const hovers = prefixedBg.filter((t) => /^hover:bg-/.test(t));
  if (hovers.length !== 1 || prefixedBg.length !== 1) {
    throw new Error(
      `expected exactly one prefixed bg-* class and it bare "hover:", found ${prefixedBg.join(', ') || 'none'}`,
    );
  }
  const texts = tokens.filter((t) => /^text-[a-z][\w-]*-foreground$/.test(t));
  if (texts.length !== 1) {
    throw new Error(`expected exactly one text-*-foreground class, found ${texts.length} in "${cls}"`);
  }
  return {
    rest: bgFill(unprefixed),
    hover: bgFill(hovers[0]!.slice('hover:'.length)),
    text: `--${texts[0]!.slice('text-'.length)}`,
  };
}

/** Contrast of one hover fill with its text, over one surface, in one theme. */
function hoverContrast(
  tokens: Map<string, string>,
  pair: ReturnType<typeof hoverPair>,
  surface: string,
): number {
  const fill = tokens.get(pair.hover.token);
  const text = tokens.get(pair.text);
  const under = tokens.get(surface);
  expect(fill, `${pair.hover.token} missing`).toBeDefined();
  expect(text, `${pair.text} missing`).toBeDefined();
  expect(under, `${surface} missing`).toBeDefined();
  const painted: Colour = pair.hover.alpha === 1 ? fill! : composite(fill!, pair.hover.alpha, under!);
  return contrast(painted, text!);
}

const hoverCasesRegistered: string[] = [];

describe('filled accent controls clear AA on hover', () => {
  for (const [file, variant] of HOVER_SITES) {
    const pair = hoverPair(variantClasses(readFileSync(join(SRC_ROOT, file), 'utf8'), variant));
    for (const [themeName, selector] of THEMES) {
      hoverCasesRegistered.push(`${themeName}:${file}:${variant}`);
      it(`${themeName}: ${file} ${variant} (${pair.hover.cls}) keeps ${pair.text} above AA on every surface`, () => {
        const tokens = tokensAfter(selector);
        for (const surface of CONTROL_SURFACES) {
          expect(
            hoverContrast(tokens, pair, surface),
            `${pair.hover.cls} over ${surface} in ${selector}`,
          ).toBeGreaterThanOrEqual(AA_NORMAL);
        }
      });
    }
  }

  /**
   * The hover must be the SAME accent family as the resting fill. A variant
   * that hovered to an unrelated token would pass the floor while meaning
   * something else entirely — and, more to the point here, a hover token that
   * is not derived from the rest is the only way the rows above could measure
   * a pair that never renders.
   */
  it('hovers each variant within its own accent family', () => {
    for (const [file, variant] of HOVER_SITES) {
      const pair = hoverPair(variantClasses(readFileSync(join(SRC_ROOT, file), 'utf8'), variant));
      expect(pair.hover.token.startsWith(pair.rest.token), `${file} ${variant}`).toBe(true);
      expect(pair.text, `${file} ${variant}`).toBe(`${pair.rest.token}-foreground`);
    }
  });

  /**
   * Non-vacuity by construction. The stock shadcn class this section exists to
   * reject must measure UNDER the floor with this file's own arithmetic, in
   * both themes, for both accents — otherwise the rows above could be green
   * over a revert. If a future token move lifts the stock `/90` over the floor
   * this goes red, and that is the moment to decide on purpose whether the
   * per-theme hover token is still needed.
   */
  it('keeps the authored hover at least as legible as stock alpha blending', () => {
    for (const accent of ['primary', 'destructive']) {
      const stock = hoverPair(`bg-${accent} text-${accent}-foreground hover:bg-${accent}/90`);
      expect(stock.hover).toMatchObject({ token: `--${accent}`, alpha: 0.9 });
      for (const [, selector] of THEMES) {
        const tokens = tokensAfter(selector);
        expect(hoverContrast(tokens, hoverPair(`bg-${accent} text-${accent}-foreground hover:bg-${accent}-hover`), '--background'), `${accent} in ${selector}`).toBeGreaterThanOrEqual(hoverContrast(tokens, stock, '--background'));
      }
    }
  });

  it('reads the hover class off a variant string, and refuses shapes it cannot measure', () => {
    expect(hoverPair('bg-primary text-primary-foreground hover:bg-primary-hover')).toMatchObject({
      rest: { token: '--primary', alpha: 1 },
      hover: { token: '--primary-hover', alpha: 1 },
      text: '--primary-foreground',
    });
    expect(() => hoverPair('bg-primary text-primary-foreground')).toThrow(/prefixed bg/);
    expect(() =>
      hoverPair('bg-primary text-primary-foreground hover:bg-primary-hover dark:hover:bg-primary/90'),
    ).toThrow(/prefixed bg/);
    expect(() => hoverPair('bg-primary hover:bg-primary-hover')).toThrow(/text-\*-foreground/);
    const cva = (arms: string) => `variant: {\n${arms}\n},\nsize: {\n default: "h-10",\n}`;
    expect(variantClasses(cva(' default: "live",'), 'default')).toBe('live');
    expect(() => variantClasses(cva(' default: "a",\n default: "b",'), 'default')).toThrow(/found 2/);
    expect(variantClasses(cva(' // default: "stale"\n default: "live",'), 'default')).toBe('live');
    expect(() => variantClasses('size: {\n default: "h-10",\n}', 'default')).toThrow(/found 0/);
  });

  it('registers one case per theme per hover site', () => {
    const expected = HOVER_SITES.flatMap(([file, variant]) =>
      THEMES.map(([name]) => `${name}:${file}:${variant}`),
    );
    expect(hoverCasesRegistered).toEqual(expected);
  });
});

/**
 * Class-string readers shared by the component-sourced contrast rows below.
 *
 * They were first written for the chat sidebar's SessionRow (TASK-531 /
 * TASK-538), which TASK-360 deleted along with the rest of the chat screen.
 * The readers outlived it: the Routines rows further down use them, and their
 * own self-tests stay here so a reader that quietly drifts is caught before it
 * makes a contrast row vacuous.
 */

/** The `className="…"` of the one JSX element carrying `marker`, comments stripped. */
function classNameOf(src: string, marker: string): string {
  const code = stripComments(src);
  const hits = [...code.matchAll(/className="([^"]*)"([^>]*)/g)].filter(
    (m) => m[1]!.includes(marker) || m[2]!.includes(marker),
  );
  if (hits.length !== 1) {
    throw new Error(`expected exactly one className carrying "${marker}", found ${hits.length}`);
  }
  return hits[0]![1]!.replace(/\s+/g, ' ').trim();
}

/** State prefixes a menu item may paint a fill under. Any other prefix is refused. */
const ITEM_STATES = ['hover', 'focus', 'focus-visible', 'active'] as const;

/**
 * Every fill a menu item can show — its resting one (if any) and one per
 * state-prefixed `bg-*` — plus its ink: the one bare `text-<token>` that names
 * a colour (arbitrary sizes like `text-[12.5px]` never match the pattern).
 */
function menuItemPaint(cls: string): {
  text: string;
  fills: Array<{ state: string; token: string; alpha: number; cls: string }>;
} {
  const tokens = cls.split(/\s+/).filter(Boolean);
  const texts = tokens.filter(
    (t) => /^text-[a-z][\w-]*$/.test(t) && !/^text-(xs|sm|base|lg|\d?xl|left|right|center|justify|start|end|ellipsis|clip|wrap|nowrap|balance|pretty)$/.test(t),
  );
  if (texts.length !== 1) {
    throw new Error(`expected exactly one bare text colour class, found ${texts.join(', ') || 'none'}`);
  }
  const fills: Array<{ state: string; token: string; alpha: number; cls: string }> = [];
  const unprefixed = tokens.filter((t) => !t.includes(':'));
  if (unprefixed.some((t) => /^bg-/.test(t))) {
    fills.push({ state: 'rest', ...bgFill(unprefixed.join(' ')) });
  }
  for (const t of tokens.filter((x) => /:bg-/.test(x))) {
    const [prefix, ...rest] = t.split(':');
    if (rest.length !== 1 || !(ITEM_STATES as readonly string[]).includes(prefix!)) {
      throw new Error(`unmeasured fill prefix "${t}" — give it a row before painting it`);
    }
    fills.push({ state: prefix!, ...bgFill(rest[0]!) });
  }
  return { text: `--${texts[0]!.slice('text-'.length)}`, fills };
}

describe('menuItemPaint / classNameOf', () => {
  it('reads the item paint off a class string, and refuses shapes it cannot measure', () => {
    expect(menuItemPaint('text-[12.5px] text-destructive hover:bg-destructive-soft')).toEqual({
      text: '--destructive',
      fills: [{ state: 'hover', token: '--destructive-soft', alpha: 1, cls: 'bg-destructive-soft' }],
    });
    expect(menuItemPaint('text-destructive focus-visible:bg-muted/50').fills[0]).toMatchObject({
      state: 'focus-visible',
      alpha: 0.5,
    });
    expect(() => menuItemPaint('text-destructive dark:hover:bg-destructive/15')).toThrow(/unmeasured/);
    expect(() => menuItemPaint('text-destructive group-hover:bg-destructive/15')).toThrow(/unmeasured/);
    expect(() => menuItemPaint('hover:bg-destructive-soft')).toThrow(/text colour/);
    expect(menuItemPaint('text-ellipsis text-nowrap text-destructive text-2xl').text).toBe('--destructive');
    expect(() =>
      classNameOf('<a className="x" data-k="1" /><b className="y" data-k="1" />', 'data-k'),
    ).toThrow(/found 2/);
    expect(classNameOf('{/* className="old" data-k="1" */}\n<a className="new" data-k="1" />', 'data-k')).toBe(
      'new',
    );
  });
});

/** `menuItemPaint`, plus the one `hover:text-*` ink a control may swap to. Other prefixed inks are refused. */
function controlPaint(cls: string): ReturnType<typeof menuItemPaint> & { hoverText?: string } {
  const paint = menuItemPaint(cls);
  const prefixedInks = cls
    .split(/\s+/)
    .filter((t) => /^[\w-]+:text-[a-z][\w-]*$/.test(t) && !/:text-(xs|sm|base|lg|\d?xl|left|right|center|justify|start|end|ellipsis|clip|wrap|nowrap|balance|pretty)$/.test(t));
  const hover = prefixedInks.filter((t) => t.startsWith('hover:'));
  const other = prefixedInks.filter((t) => !t.startsWith('hover:'));
  if (other.length > 0) throw new Error(`unmeasured ink prefix "${other.join(', ')}" — give it a row first`);
  if (hover.length > 1) throw new Error(`expected at most one hover ink, found ${hover.join(', ')}`);
  return hover.length === 1
    ? { ...paint, hoverText: `--${hover[0]!.slice('hover:text-'.length)}` }
    : paint;
}

describe('controlPaint', () => {
  it('reads a hover ink off a class string, and refuses inks it cannot measure', () => {
    expect(controlPaint('text-muted-foreground hover:text-foreground').hoverText).toBe('--foreground');
    expect(controlPaint('text-destructive').hoverText).toBeUndefined();
    expect(() => controlPaint('text-destructive focus:text-foreground')).toThrow(/unmeasured ink/);
    expect(() => controlPaint('text-destructive dark:text-foreground')).toThrow(/unmeasured ink/);
    expect(() => controlPaint('text-x hover:text-y hover:text-z')).toThrow(/at most one/);
    expect(controlPaint('text-destructive hover:text-nowrap').hoverText).toBeUndefined();
  });
});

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
