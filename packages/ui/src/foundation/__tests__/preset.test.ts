import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import { describe, expect, it } from 'vitest';
import { renderUiCss } from '../../../scripts/build-css.js';
import { axPreset } from '../../tailwind/preset.js';

const content =
  'ax-p-md ax-p-4 ax-gap-sm ax-text-meta ax-text-sm ax-bg-surface ax-bg-white ax-text-fg-muted ax-rounded-lg md:ax-grid-cols-2 ax-w-sidebar ax-w-sidebar-collapsed';
const out = (await postcss([tailwindcss({ presets: [axPreset], content: [{ raw: content }] })]).process(
  '@tailwind utilities;',
  { from: undefined },
)).css;
const flat = out.replace(/\s+/g, '');

describe('axPreset', () => {
  it('token-backed utilities exist', () => {
    expect(flat).toContain('.ax-p-md{padding:var(--ax-space-md)}');
    expect(flat).toContain('.ax-gap-sm{gap:var(--ax-space-sm)}');
    expect(flat).toContain('.ax-rounded-lg{border-radius:var(--ax-radius-lg)}');
    expect(flat).toContain('.ax-text-fg-muted');
  });

  it('default-scale utilities do not', () => {
    expect(out).not.toMatch(/\.ax-p-4\b/);
    expect(out).not.toMatch(/\.ax-text-sm\b/);
    expect(out).not.toMatch(/\.ax-bg-white\b/);
  });

  it('text roles and colors read theme variables', () => {
    expect(flat).toMatch(/\.ax-text-meta\{font-size:var\(--ax-text-meta-size\)/);
    expect(flat).toContain('line-height:var(--ax-text-meta-line)');
    expect(flat).toMatch(/\.ax-bg-surface\{[^}]*hsl\(var\(--ax-bg-surface\)/);
  });

  it('has no preflight', () => {
    expect(out).not.toMatch(/\*,\s*::before/);
  });

  // One width serves the workspace and Settings sidebars, and the drawer (DESIGN.md's 258px expanded sidebar).
  it('sidebar widths are component sizes', () => {
    expect(flat).toContain('.ax-w-sidebar{width:258px}');
    expect(flat).toContain('.ax-w-sidebar-collapsed{width:56px}');
  });

  it('screens are md and lg only', () => {
    expect(flat).toContain('@media(min-width:768px)');
  });

  // NavItem's trailing row control stays visible while it holds an open menu: Radix marks the open trigger
  // data-state="open", and the menu itself is portaled away, so hover and focus-within have both left the row.
  it('open-within matches an element holding an open Radix trigger, with no arbitrary variant', async () => {
    const css = (
      await postcss([tailwindcss({ presets: [axPreset], content: [{ raw: 'md:open-within:ax-opacity-100' }] })]).process(
        '@tailwind utilities;',
        { from: undefined },
      )
    ).css.replace(/\s+/g, '');
    expect(css).toContain('@media(min-width:768px){.md\\:open-within\\:ax-opacity-100:has([data-state="open"]){opacity:1}}');
  });

  // A turn the memory rail points at: thread-jump sets data-highlight on it, and the highlight: variant paints it.
  it('highlight matches an element carrying data-highlight, with no arbitrary variant', async () => {
    const css = (
      await postcss([
        tailwindcss({ presets: [axPreset], content: [{ raw: 'highlight:ax-ring-1 highlight:ax-bg-status-warning-soft' }] }),
      ]).process('@tailwind utilities;', { from: undefined })
    ).css.replace(/\s+/g, '');
    expect(css).toContain('.highlight\\:ax-bg-status-warning-soft[data-highlight]{');
    expect(css).toMatch(/\.highlight\\:ax-ring-1\[data-highlight\]\{[^}]*box-shadow:/);
  });

  // TextField's box rings only for its own input, not for the action button inside it (which rings itself).
  it('focus-control matches a box whose direct input or textarea has visible focus, and search-no-cancel hides the native clear button', async () => {
    const css = (
      await postcss([
        tailwindcss({ presets: [axPreset], content: [{ raw: 'focus-control:ax-outline ax-search-no-cancel' }] }),
      ]).process('@tailwind utilities;', { from: undefined })
    ).css.replace(/\s+/g, '');
    expect(css).toContain('.focus-control\\:ax-outline:has(>:is(input,textarea):focus-visible){outline-style:solid}');
    expect(css).toContain('.ax-search-no-cancel::-webkit-search-cancel-button{-webkit-appearance:none;appearance:none}');
  });
});

// Forced colours repaint author fills and borders; a system colour an author names survives. The system keys exist for
// forced-colors: variants (Switch, segmented RadioGroup), and the variant is Tailwind's own media query.
describe('system colours under forced-colors', () => {
  it('forced-colors:ax-bg-system-highlight is a Highlight fill inside the forced-colors media query', async () => {
    const css = (
      await postcss([
        tailwindcss({ presets: [axPreset], content: [{ raw: 'forced-colors:ax-bg-system-highlight forced-colors:ax-border-system-text' }] }),
      ]).process('@tailwind utilities;', { from: undefined })
    ).css.replace(/\s+/g, '');
    expect(css).toMatch(/^@media\(forced-colors:active\)\{[^@]*\}$/);
    expect(css).toContain('.forced-colors\\:ax-bg-system-highlight{background-color:Highlight}');
    expect(css).toContain('.forced-colors\\:ax-border-system-text{border-color:CanvasText}');
  });
});

describe('renderUiCss', () => {
  it('committed file is current', async () => {
    const file = readFileSync(fileURLToPath(new URL('../../../ui.css', import.meta.url)), 'utf8');
    expect(file, 'run pnpm --filter @project-ax/ui gen').toBe(await renderUiCss());
  });

  // The header once said `src/**/*.{ts,tsx}`: its `*/` closed the comment early, the rest of the
  // header became the selector of the first rule, and browsers dropped `.ax-m-none` entirely.
  it('parses cleanly and every rule is an ax- rule (the header comment closes only once)', async () => {
    const css = await renderUiCss();
    const root = postcss.parse(css);
    const selectors: string[] = [];
    root.walkRules((r) => {
      // Keyframe steps (`to`, `50%`) are not utility selectors.
      if (r.parent?.type === 'atrule' && (r.parent as postcss.AtRule).name === 'keyframes') return;
      selectors.push(r.selector);
    });
    expect(selectors.length).toBeGreaterThan(0);
    // Variants may stack (ListRow's `focus-visible:after:` focus ring), but every selector still starts with an ax- class.
    for (const sel of selectors) expect(sel, sel).toMatch(/^\.(?:[a-z-]+\\:)*ax-/);
    expect(selectors).toContain('.ax-m-none');
  });
});
