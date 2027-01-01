import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../contrast.js';
import { accent, action, bg, fg, fill, line, status } from '../tokens.js';

describe('contrastRatio', () => {
  it('black on white is 21, identical is 1', () => {
    expect(Math.abs(contrastRatio('0 0% 0%', '0 0% 100%') - 21)).toBeLessThan(0.01);
    expect(contrastRatio('220 40% 50%', '220 40% 50%')).toBeCloseTo(1, 5);
  });
});

function rgb(triplet: string): [number, number, number] {
  const [h, s, l] = triplet.split(' ').map((v) => parseFloat(v)) as [number, number, number];
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    return 255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [f(0), f(8), f(4)];
}
// The inverse of rgb, so a blended colour can go back into contrastRatio.
function triplet([r, g, b]: [number, number, number]): string {
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const [max, min] = [Math.max(x, y, z), Math.min(x, y, z)];
  const d = max - min;
  const l = (max + min) / 2;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const sector = d === 0 ? 0 : max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return `${(sector * 60).toFixed(4)} ${(sat * 100).toFixed(4)}% ${(l * 100).toFixed(4)}%`;
}

// `over` laid on `under` at this opacity, mixed in sRGB as a browser does.
function blend(over: string, opacity: string, under: string): string {
  const [a, b, k] = [rgb(over), rgb(under), Number(opacity)];
  return triplet([0, 1, 2].map((i) => a[i]! * k + b[i]! * (1 - k)) as [number, number, number]);
}

const themes = ['light', 'dark'] as const;
const surfaces = ['canvas', 'surface', 'surface-raised', 'overlay', 'muted', 'hover', 'selected'] as const;
// Where a text field can sit: not on a hovered or selected row.
const FIELD_BACKGROUNDS = ['canvas', 'surface', 'surface-raised', 'overlay', 'muted'] as const;

describe.each(themes)('contrast (%s)', (t) => {
  const check = (name: string, a: string, b: string, min: number) => {
    const r = contrastRatio(a, b);
    expect(r, `${name}: ${a} on ${b} = ${r.toFixed(2)} (< ${min})`).toBeGreaterThanOrEqual(min);
  };

  const checkOver = (name: string, a: string, opacity: string, background: string, min: number) => {
    check(name, a, blend(fg[t].default, opacity, background), min);
  };

  it('a text field outline is 3:1 wherever a field sits', () => {
    for (const s of FIELD_BACKGROUNDS) check(`line.input on bg.${s}`, line[t].input, bg[t][s], 3);
  });

  it('the focus ring is 3:1 on every background', () => {
    for (const s of surfaces) check(`line.ring on bg.${s}`, line[t].ring, bg[t][s], 3);
  });

  // A filled button is the text colour laid over whatever is behind it, so it is measured over each background.
  it('button words on a filled button, over every background', () => {
    for (const s of surfaces) {
      for (const k of ['base', 'hover'] as const) checkOver(`fg on fill.${k} over bg.${s}`, fg[t].default, fill[t][k], bg[t][s], 4.5);
    }
    for (const s of surfaces) checkOver(`danger on fill over bg.${s}`, status.danger[t].base, fill[t].base, bg[t][s], 4.5);
  });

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

  // NavItem's one active style: the text colour on the selected fill. A current row's count is an amber badge with its
  // own fill, and a current rail square carries the waiting diamond (3:1 non-text).
  it('NavItem current: its words, and the warning mark, on bg.selected', () => {
    check('fg.default on bg.selected (NavItem current)', fg[t].default, bg[t].selected, 4.5);
    check('warning.base on bg.selected (NavItem current, attention)', status.warning[t].base, bg[t].selected, 3.0);
  });

  // No part draws accent.soft. Agents' charts read it as --accent, beside --primary and --accent-foreground
  // (channel-web's index.css), so what they may write on it is checked here.
  it("words on the soft accent of agents' charts", () => {
    check('fg.default on accent.soft (--accent-foreground on --accent)', fg[t].default, accent[t].soft, 4.5);
    check('accent.base on accent.soft (--primary on --accent)', accent[t].base, accent[t].soft, 4.5);
  });

  // Switch: the track (fg.subtle off, action on) against every surface it sits on, and the raised-surface thumb against
  // the track, all 3:1 non-text.
  it('Switch track and thumb', () => {
    for (const s of surfaces) {
      check(`fg.subtle on bg.${s} (Switch off)`, fg[t].subtle, bg[t][s], 3.0);
      check(`action.base on bg.${s} (Switch on)`, action[t].base, bg[t][s], 3.0);
    }
    check('surface-raised thumb on fg.subtle (Switch off)', bg[t]['surface-raised'], fg[t].subtle, 3.0);
    check('surface-raised thumb on action.base (Switch on)', bg[t]['surface-raised'], action[t].base, 3.0);
  });

  // What is drawn in the accent, all 3:1 non-text: Icon and ToggleGroup's dot on whatever they sit on (the dot also on an
  // item that is on), and Progress's bar on its track.
  it('Icon, ToggleGroup\'s dot and Progress\'s bar', () => {
    for (const s of surfaces) {
      check(`accent.base on bg.${s} (Icon, ToggleGroup dot)`, accent[t].base, bg[t][s], 3.0);
      checkOver(`accent.base on fill.base over bg.${s} (Progress bar on its track)`, accent[t].base, fill[t].base, bg[t][s], 3.0);
      checkOver(`accent.base on fill.hover over bg.${s} (ToggleGroup dot, item on)`, accent[t].base, fill[t].hover, bg[t][s], 3.0);
    }
  });

  // "Close to limit" and "At limit" sit side by side, so amber and red have to be told apart at a glance.
  it.each(['base', 'soft'] as const)('warning and danger are at least 30 degrees apart on the colour wheel (%s)', (k) => {
    const hue = (triplet: string) => parseFloat(triplet);
    const around = Math.abs(hue(status.warning[t][k]) - hue(status.danger[t][k]));
    const apart = Math.min(around, 360 - around);
    expect(apart, `warning ${status.warning[t][k]} and danger ${status.danger[t][k]} are ${apart} apart`).toBeGreaterThanOrEqual(30);
  });

  // A toast has no tint: its words, in their tone's colour, sit on the overlay background.
  it('toast words', () => {
    for (const tone of ['info', 'success', 'warning', 'danger'] as const) {
      check(`status.${tone}.base on bg.overlay (Toast)`, status[tone][t].base, bg[t].overlay, 4.5);
    }
  });

  it('Button tone="danger" text', () => {
    for (const s of surfaces) check(`status.danger.base on bg.${s}`, status.danger[t].base, bg[t][s], 4.5);
  });

  it.each(Object.keys(status) as (keyof typeof status)[])('status %s', (tone) => {
    const s = status[tone][t];
    check(`${tone}.fg on ${tone}.base`, s.fg, s.base, 4.5);
    check(`${tone}.base on ${tone}.soft`, s.base, s.soft, 4.5);
    check(`${tone}.base on bg.surface`, s.base, bg[t].surface, 4.5);
    // StatusMark lands on every row surface (sidebar, switcher menu, queue rows, selected and muted rows): 3:1 non-text.
    for (const surface of surfaces) check(`${tone}.base on bg.${surface}`, s.base, bg[t][surface], 3.0);
  });
});

// The grey bars shown while something loads. They are the only sign that a panel isn't empty, so they must show on every
// background something loads on: the side panel is `canvas`, a page is `surface`, a dialog `overlay`. Bars in the `muted`
// colour were 1.02 to 1 on the side panel, and nobody could see them. The class is read from the component itself.
describe('the bars shown while something loads (Skeleton)', () => {
  const bar = /const BAR = '[^']*\bax-bg-([\w-]+)/.exec(readFileSync(new URL('../../internal/Skeleton.tsx', import.meta.url), 'utf8'))?.[1];
  const MIN_BAR = 1.1;

  it.each(themes.flatMap((t) => (['canvas', 'surface', 'overlay'] as const).map((s) => [t, s] as const)))('%s: can be seen on bg.%s', (t, s) => {
    const r = contrastRatio(colorOf(t, bar!, bg[t][s]), bg[t][s]);
    expect(r, `ax-bg-${bar} on bg.${s} = ${r.toFixed(3)} (< ${MIN_BAR})`).toBeGreaterThanOrEqual(MIN_BAR);
  });
});

// The highlighted item in an overlay (Menu's focused item and open submenu trigger, Combobox's active option) is the only
// sign of where the keyboard is, so its fill must be a different colour from the overlay in both themes. The highlight is
// `fill`, the text colour laid lightly over the overlay. A menu once used a fill that was the overlay's own colour in
// dark, and showed nothing: the classes are read from the components themselves, so that fails here. The two colours are
// close on purpose (about 1.2 to 1), too close for a contrast ratio to judge, so the floor is a distance in sRGB
// (0 = same colour, 441 = black/white).
const HIGHLIGHT_SOURCES = ['Menu.tsx', 'Combobox.tsx'];
const HIGHLIGHT_CLASS = /\b(?:focus|aria-selected|aria-expanded):ax-bg-([\w-]+)/g;
const MIN_HIGHLIGHT_DISTANCE = 10;
// A line on one side only, so not a field's outline.
const LINE_CLASS = /\bax-border-[tb] ax-border-solid ax-border-(line-[\w-]+)/g;

const distance = (x: string, y: string): number => {
  const [a, b] = [rgb(x), rgb(y)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
};

// The highlighted item also carries an inset ring: the fill alone is faint, and forced colours repaint it.
const RING_CLASS = /\b(?:focus|aria-selected):ax-outline-((?:accent|line|fg|action|status)[\w-]*)/g;

// A bg-* color key (the preset's naming) to its token, per theme.
function colorOf(theme: 'light' | 'dark', key: string, behind: string = bg[theme].overlay): string {
  // `fill` is see-through: what you see is the text colour mixed into what is behind it.
  if (key === 'fill') return blend(fg[theme].default, fill[theme].base, behind);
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

  // The line between a menu's groups and under a combobox's search box.
  const lines = HIGHLIGHT_SOURCES.flatMap((file) => {
    const text = readFileSync(new URL(`../../components/${file}`, import.meta.url), 'utf8');
    return [...text.matchAll(LINE_CLASS)].map((m) => ({ file, key: m[1]! }));
  });

  it('every overlay component has a line', () => {
    expect(new Set(lines.map((f) => f.file))).toEqual(new Set(HIGHLIGHT_SOURCES));
  });

  it('every overlay component has a highlight fill', () => {
    expect(new Set(found.map((f) => f.file))).toEqual(new Set(HIGHLIGHT_SOURCES));
  });

  it('every overlay component rings its highlighted item', () => {
    expect(new Set(rings.map((f) => f.file))).toEqual(new Set(HIGHLIGHT_SOURCES));
  });

  // An item's description is muted, and muted words on the dark theme's `fill` are under 4.5:1. So while its item is
  // highlighted, the description takes the label's colour.
  it.each([
    ['Menu.tsx', 'group-focus:ax-text-fg'],
    ['Combobox.tsx', 'group-aria-selected:ax-text-fg'],
  ])('%s: a highlighted item\'s description is not muted', (file, variant) => {
    const text = readFileSync(new URL(`../../components/${file}`, import.meta.url), 'utf8');
    expect(/const DESCRIPTION =[^;]*;/.exec(text)?.[0]).toContain(variant);
    // The variant needs the item to say it is the group.
    expect(/const ITEM =[^;]*;/.exec(text)?.[0]).toMatch(/\bax-group\b/);
  });

  describe.each(themes)('%s', (t) => {
    it.each(found.map((f) => [f.file, f.key] as const))('%s ax-bg-%s is a different colour from the overlay', (_file, key) => {
      const d = distance(colorOf(t, key), bg[t].overlay);
      expect(d, `ax-bg-${key} vs bg.overlay = ${d.toFixed(1)} (< ${MIN_HIGHLIGHT_DISTANCE})`).toBeGreaterThanOrEqual(MIN_HIGHLIGHT_DISTANCE);
    });

    it.each(lines.map((f) => [f.file, f.key] as const))('%s ax-border-%s can be seen on the overlay', (_file, key) => {
      const d = distance(colorOf(t, key), bg[t].overlay);
      expect(d, `ax-border-${key} vs bg.overlay = ${d.toFixed(1)} (< ${MIN_HIGHLIGHT_DISTANCE})`).toBeGreaterThanOrEqual(MIN_HIGHLIGHT_DISTANCE);
    });

    // The ring is a non-text indicator: 3:1 against the overlay around the item and the highlight fill inside it.
    it.each(rings.map((f) => [f.file, f.key] as const))('%s ax-outline-%s meets 3:1 on the overlay and the highlight', (_file, key) => {
      for (const [name, on] of [['bg.overlay', bg[t].overlay] as const, ...found.map((f) => [`ax-bg-${f.key}`, colorOf(t, f.key)] as const)]) {
        const r = contrastRatio(colorOf(t, key), on);
        expect(r, `ax-outline-${key} on ${name} = ${r.toFixed(2)}`).toBeGreaterThanOrEqual(3);
      }
    });

    // On the highlight: labels (fg.default) and a danger item's label. Muted words don't make it (see below).
    it.each([...new Set(found.map((f) => f.key))])('text on ax-bg-%s meets 4.5:1', (key) => {
      const on = colorOf(t, key);
      for (const [name, color] of [
        ['fg.default', fg[t].default],
        ['status.danger.base', status.danger[t].base],
      ] as const) {
        const r = contrastRatio(color, on);
        expect(r, `${name} on ax-bg-${key} = ${r.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  });
});
