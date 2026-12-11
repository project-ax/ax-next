// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, render, screen } from '@testing-library/react';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { Heading, Text } from '../index.js';
import { HeadingLevelContext } from '../internal/heading-level.js';

describe('Text', () => {
  it('renders p / span / code', () => {
    const a = render(<Text>x</Text>);
    expect(a.container.firstElementChild!.tagName).toBe('P');
    a.unmount();
    const b = render(<Text inline>x</Text>);
    expect(b.container.firstElementChild!.tagName).toBe('SPAN');
    b.unmount();
    const c = render(<Text role="code">x</Text>);
    expect(c.container.firstElementChild!.tagName).toBe('CODE');
  });
  it('meta colors', () => {
    const { container } = render(<Text role="meta">x</Text>);
    const cls = container.firstElementChild!.className;
    expect(cls).toContain('ax-text-meta');
    expect(cls).toContain('ax-text-fg-muted');
  });
  it('caption uses fg-muted: fg-subtle is below 4.5:1 for 12px text on light surfaces', () => {
    const cls = render(<Text role="caption">x</Text>).container.firstElementChild!.className;
    expect(cls).toContain('ax-text-fg-muted');
    expect(cls).not.toContain('ax-text-fg-subtle');
  });
  it('sets the font family per role: mono for code, sans for everything else', () => {
    for (const role of ['body', 'body-strong', 'meta', 'caption'] as const) {
      const r = render(<Text role={role}>x</Text>);
      const cls = r.container.firstElementChild!.className.split(' ');
      expect(cls, role).toContain('ax-font-sans');
      expect(cls, role).not.toContain('ax-font-mono');
      r.unmount();
    }
    const code = render(<Text role="code">x</Text>).container.firstElementChild!.className.split(' ');
    expect(code).toContain('ax-font-mono');
    expect(code).not.toContain('ax-font-sans');
  });
  it('truncate', () => {
    const { container } = render(<Text truncate>x</Text>);
    expect(container.firstElementChild!.className).toContain('ax-truncate');
  });
  // Block code wraps anywhere: a long path or token is often one unbroken run, and in a flex row it then shrinks and
  // wraps instead of pushing the row wider than the screen. Inline code keeps its words whole (break-words): anywhere
  // would drop its min-content width to one character, so a DataTable column holding a name (sized to content) could
  // collapse and split the name mid-word. truncate still wins where a caller asks for it (nowrap leaves nothing to wrap).
  it('block code wraps anywhere; inline code breaks only a word too long for its line', () => {
    const block = render(<Text role="code">x</Text>).container.firstElementChild!.className.split(' ');
    expect(block).toContain('ax-break-anywhere');
    expect(block).not.toContain('ax-break-words');
    cleanup();
    const inline = render(<Text role="code" inline>x</Text>).container.firstElementChild!.className.split(' ');
    expect(inline).toContain('ax-break-words');
    expect(inline).not.toContain('ax-break-anywhere');
    cleanup();
    const truncated = render(<Text role="code" truncate>x</Text>).container.firstElementChild!.className.split(' ');
    expect(truncated).toContain('ax-break-anywhere');
    expect(truncated).toContain('ax-truncate');
  });
  // Code is what a person reads exactly (an approval's tool name): browser page translation must not rewrite it.
  it('code is never translated; other roles are', () => {
    for (const inline of [false, true]) {
      const r = render(<Text role="code" inline={inline}>x</Text>);
      expect(r.container.firstElementChild!.getAttribute('translate'), `inline=${inline}`).toBe('no');
      r.unmount();
    }
    const hidden = render(<Text role="code" visuallyHidden>x</Text>);
    expect(hidden.container.firstElementChild!.getAttribute('translate')).toBe('no');
    hidden.unmount();
    for (const role of ['body', 'body-strong', 'meta', 'caption'] as const) {
      const r = render(<Text role={role}>x</Text>);
      expect(r.container.firstElementChild!.hasAttribute('translate'), role).toBe(false);
      r.unmount();
    }
  });
  // The shimmer alone says "working" (Vinay, 2026-11-08). Both classes are motion-safe: with reduced motion nothing is
  // painted through the words and nothing moves. The browser tests check what each media setting paints.
  it('working sweeps a band across the words, only where motion is allowed', () => {
    const { container } = render(<Text role="meta" working>Thinking…</Text>);
    const text = container.firstElementChild!;
    // The Text element keeps its tag and its role's classes.
    expect(text.tagName).toBe('P');
    expect(text.className.split(' ')).toContain('ax-text-fg-muted');
    expect(text.className).not.toContain('working');
    // An inline span around the words carries the band. Its gradient is twice the width of the box it paints, and a
    // block paragraph (or a stretched flex item) is far wider than its words, so the band is sized to the words instead.
    const band = screen.getByText('Thinking…');
    expect(band.tagName).toBe('SPAN');
    expect(band.parentElement).toBe(text);
    expect(band.className.split(' ')).toEqual(['motion-safe:ax-text-working', 'motion-safe:ax-animate-working']);
    cleanup();
    const off = render(<Text role="meta">Thinking…</Text>).container.firstElementChild!;
    expect(off.className).not.toContain('working');
    expect(off.children).toHaveLength(0);
  });
});

describe('Heading', () => {
  it('defaults to h2/heading', () => {
    const { container } = render(<Heading>x</Heading>);
    const el = container.firstElementChild!;
    expect(el.tagName).toBe('H2');
    expect(el.className).toContain('ax-text-heading');
  });
  it('level 1 is title', () => {
    const { container } = render(
      <HeadingLevelContext.Provider value={1}><Heading>x</Heading></HeadingLevelContext.Provider>,
    );
    const el = container.firstElementChild!;
    expect(el.tagName).toBe('H1');
    expect(el.className).toContain('ax-text-title');
  });
  it('sets the sans font family for every role', () => {
    for (const role of ['display', 'title', 'heading', 'subheading'] as const) {
      const r = render(<Heading role={role}>x</Heading>);
      expect(r.container.firstElementChild!.className.split(' '), role).toContain('ax-font-sans');
      r.unmount();
    }
  });
  it('caps at h6', () => {
    const { container } = render(
      <HeadingLevelContext.Provider value={9}><Heading>x</Heading></HeadingLevelContext.Provider>,
    );
    expect(container.firstElementChild!.tagName).toBe('H6');
  });
  it('level 3 is subheading', () => {
    const { container } = render(
      <HeadingLevelContext.Provider value={3}><Heading>x</Heading></HeadingLevelContext.Provider>,
    );
    expect(container.firstElementChild!.className).toContain('ax-text-subheading');
  });
});

describe('visuallyHidden', () => {
  it('Text keeps its tag and id, and its only class is ax-sr-only', () => {
    const a = render(<Text id="t" role="meta" truncate visuallyHidden>x</Text>);
    const pEl = a.container.firstElementChild!;
    expect(pEl.tagName).toBe('P');
    expect(pEl.id).toBe('t');
    expect(pEl.className).toBe('ax-sr-only');
    a.unmount();
    const b = render(<Text id="t" inline visuallyHidden>x</Text>);
    const spanEl = b.container.firstElementChild!;
    expect(spanEl.tagName).toBe('SPAN');
    expect(spanEl.id).toBe('t');
    expect(spanEl.className).toBe('ax-sr-only');
    b.unmount();
    const c = render(<Text id="t" role="code" visuallyHidden>x</Text>);
    const codeEl = c.container.firstElementChild!;
    expect(codeEl.tagName).toBe('CODE');
    expect(codeEl.id).toBe('t');
    expect(codeEl.className).toBe('ax-sr-only');
  });
  it('a visually hidden Text ignores working', () => {
    const { container } = render(<Text role="meta" visuallyHidden working>x</Text>);
    expect(container.firstElementChild!.className).toBe('ax-sr-only');
    expect(container.firstElementChild!.children).toHaveLength(0);
  });
  it('Heading keeps its level, name and id, and its only class is ax-sr-only', () => {
    render(<Heading id="h" visuallyHidden>Latest update</Heading>);
    const h = screen.getByRole('heading', { level: 2, name: 'Latest update' });
    expect(h.id).toBe('h');
    expect(h.className).toBe('ax-sr-only');
  });
  it('a hidden Heading still takes its level from context', () => {
    const { container } = render(
      <HeadingLevelContext.Provider value={3}><Heading visuallyHidden>x</Heading></HeadingLevelContext.Provider>,
    );
    const el = container.firstElementChild!;
    expect(el.tagName).toBe('H3');
    expect(el.className).toBe('ax-sr-only');
  });

  it("keeps the author's line breaks with wrap=\"lines\"", () => {
    render(<Text wrap="lines">{'a\nb'}</Text>);
    expect(screen.getByText(/a\s+b/).className).toMatch(/ax-whitespace-pre-wrap/);
    expect(screen.getByText(/a\s+b/).className).toMatch(/ax-break-words/);
  });

  it('breaks only long tokens with wrap="words"', () => {
    render(<Text wrap="words">hello</Text>);
    const cls = screen.getByText('hello').className;
    expect(cls).toMatch(/ax-break-words/);
    expect(cls).not.toMatch(/ax-whitespace-pre-wrap/);
  });
});

// Text working paints untrusted words with a transparent glyph fill, so its fallbacks are part of its contract. The fill
// may turn transparent only in the rule that clips the band to those glyphs, and only inside all three gates: motion
// allowed, forced colours off (Chromium keeps a transparent fill there), and text clipping supported. The browser tests
// can't see the last gate, because every engine they run clips text.
describe('Text working in ui.css', () => {
  it('turns the glyph fill transparent only inside all three gates, in the rule that clips the band to the words', () => {
    const css = postcss.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../ui.css'), 'utf8'));
    const fills: unknown[] = [];
    css.walkDecls('-webkit-text-fill-color', (fill) => {
      const rule = fill.parent as postcss.Rule;
      const gates: string[] = [];
      for (let p = rule.parent; p && p.type !== 'root'; p = p.parent) {
        if (p.type === 'atrule') gates.unshift(`@${(p as postcss.AtRule).name} ${(p as postcss.AtRule).params}`);
      }
      const value = (prop: string): string | undefined =>
        rule.nodes.find((n): n is postcss.Declaration => n.type === 'decl' && n.prop === prop)?.value;
      fills.push({
        selector: rule.selector,
        fill: fill.value,
        gates,
        clip: [value('-webkit-background-clip'), value('background-clip')],
        band: value('background-image')?.startsWith('linear-gradient(') ?? false,
        // Never `color`: composites.css re-emits text colours after ui.css, which would paint solid words over the band.
        color: value('color'),
      });
    });
    expect(fills).toEqual([
      {
        selector: '.motion-safe\\:ax-text-working',
        fill: 'transparent',
        gates: [
          '@media (prefers-reduced-motion: no-preference)',
          '@media (forced-colors: none)',
          '@supports ((-webkit-background-clip: text) or (background-clip: text))',
        ],
        clip: ['text', 'text'],
        band: true,
        color: undefined,
      },
    ]);
  });
});
