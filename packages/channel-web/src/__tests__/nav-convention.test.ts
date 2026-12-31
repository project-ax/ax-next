// @vitest-environment node
/**
 * One active-row style (S5a): every navigation row is `NavItem` from
 * @project-ax/ui, and `NavItem current` is the only way to mark the page on
 * screen. It sets `aria-current="page"` and draws the one selected style, the
 * same in the column, the icon rail and the drawer.
 *
 * This is the wall that keeps the old hand-rolled rows from creeping back:
 *   - `aria-current`  a row marking the current page itself
 *   - `data-active`  a row keying its own active style off a data attribute
 *   - `bg-primary-soft` with `text-primary` in one quoted class string  the
 *     selected style painted by hand
 *
 * The class check matches exact tokens, so a variant-prefixed token such as
 * `data-[state=on]:bg-primary-soft` doesn't match: that is a pressed toggle
 * (ChatPanelToggles, ConnectorToolPermissions), not a row.
 *
 * Comments are stripped before scanning. Tests are skipped (S8-1 deleted the
 * shadcn `components/ui/` this sweep used to skip too).
 * Allow-lists are by exact file, each with the reason it is not a row. Add to
 * them only for a real exception. `aria-current` and `data-active` have none.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_DIR = join(import.meta.dirname, '..');

function sources(): Array<{ file: string; src: string }> {
  const out: Array<{ file: string; src: string }> = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__') walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
      const raw = readFileSync(full, 'utf-8');
      const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
      out.push({ file: relative(SRC_DIR, full), src });
    }
  };
  walk(SRC_DIR);
  return out;
}

const ARIA_CURRENT = /aria-current/;
const DATA_ACTIVE = /data-active/;
// Both exact tokens, in either order, inside one quoted class string. A token starts at the opening quote or after
// whitespace and ends at whitespace or the closing quote, so `data-[state=on]:bg-primary-soft`, `hover:text-primary`
// and `text-primary-foreground` are other tokens.
const SELECTED_BY_HAND =
  /(['"`])(?:(?:(?!\1)[^])*?\s)?(?:bg-primary-soft(?=\s|\1)(?:(?!\1)[^])*?\stext-primary(?=\s|\1)|text-primary(?=\s|\1)(?:(?!\1)[^])*?\sbg-primary-soft(?=\s|\1))/;

/**
 * Exact files that may hold both tokens in one class string — and why. Anything else fails. Empty since S7b-1: the
 * last keeper, a diff's added-line tint, moved to the package's `CodeBlock`.
 */
const SELECTED_KEEPERS: Record<string, string> = {};

function offenders(pattern: RegExp, allow: Record<string, string>): string[] {
  return sources()
    .filter(({ file, src }) => pattern.test(src) && !(file in allow))
    .map(({ file }) => file);
}

describe('one active-row style', () => {
  it('sweep a real tree, so an empty sweep cannot pass', () => {
    expect(sources().length).toBeGreaterThan(50);
  });

  it('has no aria-current: the current page comes from NavItem current', () => {
    expect(offenders(ARIA_CURRENT, {})).toEqual([]);
  });

  it('has no data-active: a row is active through NavItem current', () => {
    expect(offenders(DATA_ACTIVE, {})).toEqual([]);
  });

  it('paints no selected row by hand: bg-primary-soft with text-primary is NavItem current', () => {
    expect(offenders(SELECTED_BY_HAND, SELECTED_KEEPERS)).toEqual([]);
  });

  it('keeps no stale allow-list entries', () => {
    const files = new Map(sources().map((s) => [s.file, s.src]));
    for (const f of Object.keys(SELECTED_KEEPERS)) expect(SELECTED_BY_HAND.test(files.get(f) ?? ''), f).toBe(true);
  });

  it('the patterns bite', () => {
    for (const bad of ["aria-current={current ? 'page' : undefined}", 'aria-current="page"', "{ 'aria-current': 'page' }"]) {
      expect(ARIA_CURRENT.test(bad), bad).toBe(true);
    }
    for (const bad of ['data-active={active || undefined}', "data-active={route === 'today'}", '[data-active]']) {
      expect(DATA_ACTIVE.test(bad), bad).toBe(true);
    }
    for (const bad of [
      "'bg-primary-soft text-primary'",
      '"text-primary bg-primary-soft"',
      "cn(ROW, openId === c.id && 'bg-primary-soft text-primary')",
      '`h-9 rounded-md bg-primary-soft px-2  text-primary`',
      '`${base} text-primary font-medium bg-primary-soft`',
      '`\n  bg-primary-soft\n  text-primary\n`',
    ]) {
      expect(SELECTED_BY_HAND.test(bad), bad).toBe(true);
    }
    for (const ok of [
      "'data-[state=on]:bg-primary-soft data-[state=on]:text-primary'",
      '"text-muted-foreground hover:bg-accent data-[state=on]:bg-primary-soft data-[state=on]:text-primary"',
      '"bg-primary-soft text-primary-foreground"',
      '"bg-primary-soft hover:text-primary"',
      '"bg-primary-soft ring-2 ring-primary-soft"',
      '<Link className="text-primary underline" /><Pill className="bg-primary-soft ring-2" />',
    ]) {
      expect(SELECTED_BY_HAND.test(ok), ok).toBe(false);
    }
  });
});

// The one sidebar row the package doesn't draw. It follows NavItem's fills: pointed at, and the open one.
describe('SidebarMenu looks like a nav item', () => {
  const src = () => sources().find((s) => s.file === join('composites', 'SidebarMenu.tsx'))?.src ?? '';

  it('pointed at is the hover fill, and the fill stays selected while its menu is open', () => {
    expect(src()).toContain('enabled:hover:ax-bg-hover');
    expect(src()).toContain('enabled:aria-expanded:ax-bg-selected');
    expect(src()).not.toMatch(/ax-bg-(muted|accent)/);
  });

  it('is a row tall at md and up', () => {
    expect(src()).toContain('md:ax-min-h-row');
  });
});
