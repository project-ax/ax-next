import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../contrast.js';
import { accent, action, bg, fg, line, status } from '../tokens.js';

describe('contrastRatio', () => {
  it('black on white is 21, identical is 1', () => {
    expect(Math.abs(contrastRatio('0 0% 0%', '0 0% 100%') - 21)).toBeLessThan(0.01);
    expect(contrastRatio('220 40% 50%', '220 40% 50%')).toBeCloseTo(1, 5);
  });
});

const themes = ['light', 'dark'] as const;
const surfaces = ['canvas', 'surface', 'surface-raised', 'overlay', 'muted'] as const;

describe.each(themes)('contrast (%s)', (t) => {
  const check = (name: string, a: string, b: string, min: number) => {
    const r = contrastRatio(a, b);
    expect(r, `${name}: ${a} on ${b} = ${r.toFixed(2)} (< ${min})`).toBeGreaterThanOrEqual(min);
  };

  it('text on surfaces', () => {
    for (const s of surfaces) {
      for (const k of ['default', 'muted', 'link'] as const) check(`fg.${k} on bg.${s}`, fg[t][k], bg[t][s], 4.5);
      check(`fg.subtle on bg.${s}`, fg[t].subtle, bg[t][s], 3.0);
    }
  });

  it('inverse on action, accent fg on accent', () => {
    check('fg.inverse on action.base', fg[t].inverse, action[t].base, 4.5);
    check('accent.fg on accent.base', accent[t].fg, accent[t].base, 4.5);
  });

  // Filled Button hover (ButtonBase: primary hovers to action.hover under fg.inverse, danger to danger.hover under
  // danger.fg; both solid, so no surface bleeds through). S8-1 moved this measurement here from channel-web's
  // theme-contrast test, which read it off the deleted shadcn button; TASK-511 is why a hover answers to AA.
  it('filled Button hover', () => {
    check('fg.inverse on action.hover (Button primary hover)', fg[t].inverse, action[t].hover, 4.5);
    check('danger.fg on danger.hover (Button danger hover)', status.danger[t].fg, status.danger[t].hover, 4.5);
  });

  // NavItem's one active style: accent text on the accent-soft fill. Checked as its own pair, so it doesn't rest on
  // status.info happening to alias accent. A current rail square can also carry the waiting diamond (3:1 non-text).
  it('NavItem current: accent and the warning mark on accent.soft', () => {
    check('accent.base on accent.soft (NavItem current)', accent[t].base, accent[t].soft, 4.5);
    check('warning.base on accent.soft (NavItem current, attention)', status.warning[t].base, accent[t].soft, 3.0);
  });

  // Switch: the track (fg.subtle off, action on) against every surface it sits on, and the raised-surface thumb against
  // the track, all 3:1 non-text. A checked segmented RadioGroup option: accent border (3:1) and caption text (4.5:1).
  it('Switch track and thumb; segmented RadioGroup checked option', () => {
    for (const s of surfaces) {
      check(`fg.subtle on bg.${s} (Switch off)`, fg[t].subtle, bg[t][s], 3.0);
      check(`action.base on bg.${s} (Switch on)`, action[t].base, bg[t][s], 3.0);
      check(`accent.base on bg.${s} (segmented checked border)`, accent[t].base, bg[t][s], 3.0);
    }
    check('surface-raised thumb on fg.subtle (Switch off)', bg[t]['surface-raised'], fg[t].subtle, 3.0);
    check('surface-raised thumb on action.base (Switch on)', bg[t]['surface-raised'], action[t].base, 3.0);
    check('fg.muted on accent.soft (segmented checked description)', fg[t].muted, accent[t].soft, 4.5);
  });

  it('Button tone="danger" text', () => {
    for (const s of surfaces) check(`status.danger.base on bg.${s}`, status.danger[t].base, bg[t][s], 4.5);
    check('status.danger.base on status.danger.soft (hover)', status.danger[t].base, status.danger[t].soft, 4.5);
  });

  it.each(Object.keys(status) as (keyof typeof status)[])('status %s', (tone) => {
    const s = status[tone][t];
    check(`${tone}.fg on ${tone}.base`, s.fg, s.base, 4.5);
    check(`${tone}.base on ${tone}.soft`, s.base, s.soft, 4.5);
    check(`${tone}.base on bg.surface`, s.base, bg[t].surface, 4.5);
    // StatusBadge: the mark sits on the plain raised fill (neutral, success), where non-text contrast needs 3:1.
    check(`${tone}.base on bg.surface-raised`, s.base, bg[t]['surface-raised'], 3.0);
    // StatusMark lands on every row surface (sidebar, switcher menu, queue rows, selected and muted rows): 3:1 non-text.
    for (const surface of surfaces) check(`${tone}.base on bg.${surface}`, s.base, bg[t][surface], 3.0);
  });
});

// The highlighted item in an overlay (Menu's focused item and open submenu trigger, Combobox's active option) is the only
// sign of where the keyboard is. Its fill must be a different colour from the overlay in both themes: in dark, bg.muted
// IS bg.overlay, and a Menu highlighted with it showed nothing (S6a-2 review). The highlight classes are read from the
// components themselves, so a change back to muted fails here. Luminance contrast can't judge this: dark accent.soft
// differs from the overlay by hue (ratio 1.01), so the floor is a distance in sRGB (0 = same colour, 441 = black/white).
const HIGHLIGHT_SOURCES = ['Menu.tsx', 'Combobox.tsx'];
const HIGHLIGHT_CLASS = /\b(?:focus|aria-selected|aria-expanded):ax-bg-([\w-]+)/g;
const MIN_HIGHLIGHT_DISTANCE = 10;

function rgb(triplet: string): [number, number, number] {
  const [h, s, l] = triplet.split(' ').map((v) => parseFloat(v)) as [number, number, number];
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    return 255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [f(0), f(8), f(4)];
}
const distance = (x: string, y: string): number => {
  const [a, b] = [rgb(x), rgb(y)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
};

// The highlighted item also carries an inset ring (the fill alone is hue-only in dark, and forced colours repaint it).
const RING_CLASS = /\b(?:focus|aria-selected):ax-outline-((?:accent|line|fg|action|status)[\w-]*)/g;

// A bg-* color key (the preset's naming) to its token, per theme.
function fill(theme: 'light' | 'dark', key: string): string {
  if (key in bg[theme]) return bg[theme][key as keyof (typeof bg)['light']];
  const lineKey = /^line-(.+)$/.exec(key)?.[1];
  if (lineKey && lineKey in line[theme]) return line[theme][lineKey as keyof (typeof line)['light']];
  if (key === 'accent') return accent[theme].base;
  const soft = /^accent-(.+)$/.exec(key)?.[1];
  if (soft && soft in accent[theme]) return accent[theme][soft as keyof (typeof accent)['light']];
  throw new Error(`no token for ax-bg-${key}`);
}

describe('the highlighted item in an overlay (Menu, Combobox)', () => {
  const found = HIGHLIGHT_SOURCES.flatMap((file) => {
    const text = readFileSync(new URL(`../../components/${file}`, import.meta.url), 'utf8');
    return [...text.matchAll(HIGHLIGHT_CLASS)].map((m) => ({ file, key: m[1]! }));
  });

  const rings = HIGHLIGHT_SOURCES.flatMap((file) => {
    const text = readFileSync(new URL(`../../components/${file}`, import.meta.url), 'utf8');
    return [...text.matchAll(RING_CLASS)].map((m) => ({ file, key: m[1]! }));
  });

  it('every overlay component has a highlight fill', () => {
    expect(new Set(found.map((f) => f.file))).toEqual(new Set(HIGHLIGHT_SOURCES));
  });

  it('every overlay component rings its highlighted item', () => {
    expect(new Set(rings.map((f) => f.file))).toEqual(new Set(HIGHLIGHT_SOURCES));
  });

  describe.each(themes)('%s', (t) => {
    it.each(found.map((f) => [f.file, f.key] as const))('%s ax-bg-%s is a different colour from the overlay', (_file, key) => {
      const d = distance(fill(t, key), bg[t].overlay);
      expect(d, `ax-bg-${key} vs bg.overlay = ${d.toFixed(1)} (< ${MIN_HIGHLIGHT_DISTANCE})`).toBeGreaterThanOrEqual(MIN_HIGHLIGHT_DISTANCE);
    });

    // The ring is a non-text indicator: 3:1 against the overlay around the item and the highlight fill inside it.
    it.each(rings.map((f) => [f.file, f.key] as const))('%s ax-outline-%s meets 3:1 on the overlay and the highlight', (_file, key) => {
      for (const [name, on] of [['bg.overlay', bg[t].overlay] as const, ...found.map((f) => [`ax-bg-${f.key}`, fill(t, f.key)] as const)]) {
        const r = contrastRatio(fill(t, key), on);
        expect(r, `ax-outline-${key} on ${name} = ${r.toFixed(2)}`).toBeGreaterThanOrEqual(3);
      }
    });

    // On the highlight: labels (fg.default), descriptions and group/quiet lines (fg.muted), and a danger item's label.
    it.each([...new Set(found.map((f) => f.key))])('text on ax-bg-%s meets 4.5:1', (key) => {
      const on = fill(t, key);
      for (const [name, color] of [
        ['fg.default', fg[t].default],
        ['fg.muted', fg[t].muted],
        ['status.danger.base', status.danger[t].base],
      ] as const) {
        const r = contrastRatio(color, on);
        expect(r, `${name} on ax-bg-${key} = ${r.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  });
});
