// @vitest-environment node
/**
 * One page frame (S5b): a page file renders a page type from @project-ax/ui
 * (`ListPage`, `SettingsPage`, `DetailPage`, `WorkspacePage`, `FocusPage`,
 * `BasePage`), and the page type owns the width, the title and the header.
 * In a page file these fail:
 *   - a page-width token: `max-w-[...]`, `max-w-{sm..7xl,screen-*,prose}`, any variant prefix
 *   - `font-brand`
 *   - a raw `<h1`
 *   - a raw `<header`
 *
 * Comments are stripped before scanning. `components/ui/` and tests are skipped.
 * The allow-list is by exact file and exact token, each with the reason it is
 * not a page frame (a dialog, a sheet, a popover, a row). A page-width token on
 * a page is removed from the page, not allow-listed.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_DIR = join(import.meta.dirname, '..');

function sources(): Array<{ file: string; src: string }> {
  const out: Array<{ file: string; src: string }> = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__' && full !== join(SRC_DIR, 'components', 'ui')) walk(full);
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

const PAGE_TYPE = /<(?:ListPage|SettingsPage|DetailPage|WorkspacePage|FocusPage|BasePage)\b/;
// A token starts at a quote, whitespace or a backtick and ends at one; `\S*:` takes any variant prefix.
const PAGE_WIDTH =
  /(?<![\w-])(?:[\w[\]=&>*-]+:)*max-w-(?:\[[^\]\s]+\]|(?:sm|md|lg|xl|[2-7]xl|prose|screen-\w+))(?![\w-])/g;
const FONT_BRAND = /(?<![\w-])(?:[\w[\]=&>*-]+:)*font-brand(?![\w-])/g;
const RAW_H1 = /<h1[\s>]/g;
const RAW_HEADER = /<header[\s>]/g;

/** Exact file → [token, reason it is not a page frame]. Anything else fails. */
const ALLOWED: Record<string, Array<[string, string]>> = {
  'components/settings/SkillsAppStore.tsx': [['max-w-[640px]', 'the skill editor dialog (S6b)']],
  'components/admin/AuthProvidersTab.tsx': [['sm:max-w-[424px]', 'the provider sheet (S6b)']],
  'components/workspace/AgentView.tsx': [
    ['max-w-sm', 'the loading pane\'s centred placeholder measure, not the page width'],
    ['max-w-[calc(100vw-24px)]', 'the panel drawer\'s width below lg (a Sheet), not the page width'],
  ],
};

const MUST_SWEEP = [
  'LoginPage', 'BootScreen', 'SetupShell', 'WorkspaceLoadError', 'AppsApprovePage', 'SharedArtifactPage',
  'TasksPage', 'SkillsAppStore', 'SitesTab', 'ConnectorsTab', 'AgentForm', 'RoutinesTab', 'TeamList',
  'ProvidersPanel', 'AuthProvidersTab', 'ModelsTab', 'ModelConfigTab', 'SlackTab', 'BrandingTab', 'UsageTab',
  'StorageTab', 'TodayView', 'TaskPage', 'TaskCheckinPage',
  'AgentView', 'AgentSettings',
];

const pageFiles = sources().filter(({ src }) => PAGE_TYPE.test(src));

function hits(src: string, pattern: RegExp, file: string): string[] {
  const allowed = new Set((ALLOWED[file] ?? []).map(([token]) => token));
  return [...src.matchAll(pattern)].map((m) => m[0]).filter((t) => !allowed.has(t));
}

describe('one page frame', () => {
  it('sweeps a real tree, so an empty sweep cannot pass', () => {
    const names = new Set(pageFiles.map(({ file }) => basename(file).replace(/\.tsx?$/, '')));
    expect(MUST_SWEEP.filter((n) => !names.has(n))).toEqual([]);
  });

  it('sets no page width in a page file: the page type owns it', () => {
    const bad = pageFiles.flatMap(({ file, src }) => hits(src, PAGE_WIDTH, file).map((t) => `${file}: ${t}`));
    expect(bad).toEqual([]);
  });

  it('makes no title by hand in a page file: no font-brand, no raw h1, no raw header', () => {
    const bad = pageFiles.flatMap(({ file, src }) =>
      [FONT_BRAND, RAW_H1, RAW_HEADER].flatMap((p) => hits(src, p, file).map((t) => `${file}: ${t}`)),
    );
    expect(bad).toEqual([]);
  });

  it('keeps no stale allow-list entries', () => {
    const files = new Map(pageFiles.map((s) => [s.file, s.src]));
    for (const [file, entries] of Object.entries(ALLOWED)) {
      for (const [token] of entries) expect(files.get(file)?.includes(token), `${file}: ${token}`).toBe(true);
    }
  });

  it('the patterns bite', () => {
    const wide = ['max-w-[760px]', 'max-w-3xl', 'max-w-prose', 'sm:max-w-[424px]', 'md:max-w-screen-lg', 'max-w-sm'];
    for (const bad of wide) expect(new RegExp(PAGE_WIDTH.source).test(`"mx-auto ${bad} p-4"`), bad).toBe(true);
    for (const ok of ['max-w-full', 'max-w-none', 'min-w-0', 'max-w-fit']) {
      expect(new RegExp(PAGE_WIDTH.source).test(`"${ok}"`), ok).toBe(false);
    }
    expect(new RegExp(FONT_BRAND.source).test('"font-brand text-xl"')).toBe(true);
    expect(new RegExp(RAW_H1.source).test('<h1 className="x">')).toBe(true);
    expect(new RegExp(RAW_HEADER.source).test('<header>')).toBe(true);
  });
});
