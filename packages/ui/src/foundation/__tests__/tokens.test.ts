import { describe, expect, it, expectTypeOf } from 'vitest';
import {
  accent,
  action,
  bg,
  brand,
  elevation,
  fg,
  fill,
  font,
  line,
  radius,
  scrim,
  status,
  text,
  textPhone,
  type BgToken,
  type ElevationToken,
  type FgToken,
  type MotionToken,
  type RadiusToken,
  type SpaceToken,
  type StatusTone,
  type TextRole,
  type WidthToken,
} from '../tokens.js';

const groups = { bg, fg, accent, action, line, brand };
const triplet = /^\d+(\.\d+)? \d+(\.\d+)?% \d+(\.\d+)?%$/;

describe('tokens', () => {
  it('every color group has the same keys in light and dark', () => {
    for (const g of Object.values(groups)) {
      expect(Object.keys(g.light)).toEqual(Object.keys(g.dark));
    }
    for (const g of Object.values(status)) {
      expect(Object.keys(g.light)).toEqual(Object.keys(g.dark));
    }
  });

  it('colors are bare HSL triplets', () => {
    const all = [...Object.values(groups), ...Object.values(status)];
    for (const g of all) {
      for (const v of [...Object.values(g.light), ...Object.values(g.dark)]) {
        expect(v).toMatch(triplet);
      }
    }
  });

  it("token unions are exactly the spec's names", () => {
    expectTypeOf<SpaceToken>().toEqualTypeOf<'none' | 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'section'>();
    expectTypeOf<TextRole>().toEqualTypeOf<
      'display' | 'title' | 'heading' | 'subheading' | 'body' | 'body-strong' | 'meta' | 'caption' | 'code'
    >();
    expectTypeOf<StatusTone>().toEqualTypeOf<'neutral' | 'info' | 'success' | 'warning' | 'danger'>();
    expectTypeOf<RadiusToken>().toEqualTypeOf<'none' | 'sm' | 'md' | 'lg' | 'full'>();
    expectTypeOf<ElevationToken>().toEqualTypeOf<'flat' | 'raised' | 'overlay'>();
    expectTypeOf<MotionToken>().toEqualTypeOf<'instant' | 'fast' | 'base'>();
    expectTypeOf<WidthToken>().toEqualTypeOf<'narrow' | 'form' | 'content' | 'wide'>();
    expectTypeOf<BgToken>().toEqualTypeOf<'canvas' | 'surface' | 'surface-raised' | 'overlay' | 'muted' | 'hover' | 'selected'>();
    expectTypeOf<FgToken>().toEqualTypeOf<'default' | 'muted' | 'subtle' | 'inverse' | 'link'>();
  });

  it('the values are the approved look', () => {
    expect(bg.light).toEqual({
      canvas: '150 16% 97.6%',
      surface: '0 0% 100%',
      'surface-raised': '0 0% 100%',
      overlay: '0 0% 100%',
      muted: '155 16% 96.5%',
      hover: '155 14% 94.5%',
      selected: '155 18% 91.5%',
    });
    expect(bg.dark).toEqual({
      canvas: '165 14% 6.3%',
      surface: '165 12% 8%',
      'surface-raised': '165 12% 8%',
      overlay: '160 9% 16%',
      muted: '160 10% 11.5%',
      hover: '160 9% 12%',
      selected: '160 12% 15.5%',
    });
    expect(fg.light).toEqual({
      default: '165 22% 10%',
      muted: '165 7% 38%',
      subtle: '165 6% 50%',
      inverse: '0 0% 100%',
      link: '164 62% 23%',
    });
    expect(fg.dark).toEqual({
      default: '150 10% 90%',
      muted: '155 6% 62%',
      subtle: '155 5% 50%',
      inverse: '165 40% 8%',
      link: '158 46% 70%',
    });
    expect(accent.light).toEqual({ base: '164 62% 23%', soft: '155 18% 91.5%', hover: '164 66% 16%', fg: '0 0% 100%' });
    expect(accent.dark).toEqual({ base: '158 46% 70%', soft: '160 12% 15.5%', hover: '158 48% 76%', fg: '165 40% 8%' });
    expect(action.light).toEqual({ base: '164 62% 21%', hover: '164 66% 16%' });
    expect(action.dark).toEqual({ base: '158 42% 68%', hover: '158 48% 76%' });
    // The product's name is plain text beside its logo, whatever colours the logo has.
    expect(brand).toEqual({ light: { base: '165 22% 10%' }, dark: { base: '150 10% 90%' } });
    expect(line.light).toEqual({
      border: '160 10% 90%',
      soft: '160 10% 93%',
      input: '160 8% 54%',
      message: '160 8% 78%',
      overlay: '160 10% 90%',
      ring: '164 55% 34%',
    });
    expect(line.dark).toEqual({
      border: '160 8% 17%',
      soft: '160 8% 14%',
      input: '160 8% 44%',
      message: '160 7% 29%',
      overlay: '160 8% 23%',
      ring: '158 45% 58%',
    });
    expect(status.danger.light).toEqual({ base: '8 68% 42%', soft: '10 60% 96%', hover: '8 70% 36%', fg: '0 0% 100%' });
    expect(status.danger.dark).toEqual({ base: '10 78% 70%', soft: '10 40% 15%', hover: '10 82% 76%', fg: '165 40% 8%' });
    expect(status.success.light).toEqual({ base: '152 55% 28%', soft: '152 45% 94%', fg: '0 0% 100%' });
    expect(status.success.dark).toEqual({ base: '152 50% 62%', soft: '152 35% 16%', fg: '165 40% 8%' });
    expect(status.warning.light).toEqual({ base: '15 85% 36%', soft: '15 100% 94%', fg: '0 0% 100%' });
    expect(status.warning.dark).toEqual({ base: '15 100% 70%', soft: '15 50% 18%', fg: '165 40% 8%' });
    // Info has no colour of its own.
    expect(status.info).toEqual(status.neutral);
    expect(fill).toEqual({ light: { base: '0.06', hover: '0.11' }, dark: { base: '0.09', hover: '0.15' } });
    // What darkens the page behind a dialog, dark in both themes: its opacity is part of it.
    expect(scrim).toEqual({ light: { base: '165 22% 10% / 0.32' }, dark: { base: '165 30% 3% / 0.6' } });
    expect(elevation.light.raised).toBe('none');
    expect(elevation.dark.raised).toBe('none');
    expect(elevation.light.overlay).toBe('0 4px 20px hsl(165 22% 6% / 0.18)');
    expect(elevation.dark.overlay).toBe('0 4px 20px hsl(0 0% 0% / 0.5)');
  });

  it('corners and the sans font', () => {
    expect([radius.sm, radius.md, radius.lg]).toEqual(['4px', '6px', '10px']);
    expect(font.sans).toBe('"Libre Franklin", ui-sans-serif, system-ui, -apple-system, sans-serif');
  });

  it('type sizes, wide and phone', () => {
    const wide = Object.fromEntries(Object.entries(text).map(([k, r]) => [k, `${r.size}/${r.line} ${r.weight}`]));
    expect(wide).toEqual({
      display: '24px/32px 650',
      title: '18px/24px 650',
      heading: '15px/20px 600',
      subheading: '13px/18px 500',
      body: '13px/20px 400',
      'body-strong': '13px/20px 500',
      meta: '12px/18px 400',
      caption: '12px/16px 400',
      code: '12px/18px 400',
    });
    expect(textPhone).toEqual({
      heading: { size: '16px', line: '22px' },
      subheading: { size: '14px', line: '20px' },
      body: { size: '14px', line: '20px' },
      'body-strong': { size: '14px', line: '20px' },
      meta: { size: '13px', line: '18px' },
      code: { size: '13px', line: '20px' },
    });
  });
});
