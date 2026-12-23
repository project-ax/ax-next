import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

interface IndexEntry {
  id: string;
  type: 'story' | 'docs';
}

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;

// Built by `storybook build` (stories:test runs it first).
const stories = Object.values(read<{ entries: Record<string, IndexEntry> }>('../storybook-static/index.json').entries).filter(
  (e) => e.type === 'story',
);
/**
 * Accessibility problems the screens already have. `element` is part of the element's HTML, so a second problem of the
 * same kind still fails. It only shrinks: the test named in `seenIn` fails once its problem is gone.
 */
const knownA11y = read<{ rule: string; element: string; seenIn: string; problem: string }[]>('./known-a11y.json');

const VIEWS = [
  { name: 'phone', width: 390, height: 844, theme: 'light' },
  { name: 'tablet', width: 768, height: 1024, theme: 'light' },
  { name: 'desktop', width: 1440, height: 900, theme: 'light' },
  { name: 'desktop-dark', width: 1440, height: 900, theme: 'dark' },
] as const;

/** Waits until the heading shows and every request has been answered, and stays so for a moment. */
async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__axScreen !== undefined);
  const heading = await page.evaluate(() => window.__axScreen!.heading);
  await page.getByRole('heading', { name: heading, exact: true, includeHidden: true }).first().waitFor({ state: 'attached' });
  // Quiet: no request waiting and the play function (which opens a dialog, say) done.
  await page.waitForFunction(() => {
    const w = window as { __axQuietSince?: number | undefined };
    if (window.__axScreen!.waiting > 0 || window.__axScreen!.playing) w.__axQuietSince = undefined;
    else w.__axQuietSince ??= performance.now();
    return w.__axQuietSince !== undefined && performance.now() - w.__axQuietSince > 400;
  });
  await page.evaluate(() => document.fonts.ready);
}

/** The app scrolls inside its frame, so a full-page shot stops at the fold. Grow the window until the page fits. */
async function showWholePage(page: Page, width: number, height: number): Promise<void> {
  const hidden = await page.evaluate(() =>
    Math.max(
      0,
      ...[document.documentElement, ...document.querySelectorAll('main, main *')]
        .filter((el) => el === document.documentElement || /auto|scroll/.test(getComputedStyle(el).overflowY))
        .map((el) => el.scrollHeight - el.clientHeight),
    ),
  );
  if (hidden > 0) await page.setViewportSize({ width, height: Math.min(height + hidden, 4000) });
}

test('the index has stories', () => {
  expect(stories.length).toBeGreaterThan(0);
  const tests = stories.flatMap((s) => VIEWS.map((v) => `${s.id} (${v.name})`));
  expect(knownA11y.map((k) => k.seenIn).filter((t) => !tests.includes(t)), 'known-a11y.json names a test that is gone').toEqual([]);
});

for (const { id } of stories) {
  for (const { name, width, height, theme } of VIEWS) {
    test(`${id} (${name})`, async ({ page, baseURL }) => {
      const complaints: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' || m.type() === 'warning') complaints.push(m.text());
      });
      page.on('pageerror', (e) => complaints.push(String(e)));
      const outside: string[] = [];
      page.on('request', (r) => {
        if (/^https?:/.test(r.url()) && !r.url().startsWith(baseURL!)) outside.push(r.url());
      });

      await page.setViewportSize({ width, height });
      await page.goto(`/iframe.html?id=${id}&globals=theme:${theme}&viewMode=story`);
      await settled(page);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

      const sideways = await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('main, main *')]
          .filter((el) => el.tagName !== 'PRE' && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
          .filter((el) => el === document.documentElement || /auto|scroll/.test(getComputedStyle(el).overflowX))
          .map((el) => el.outerHTML.slice(0, 120)),
      );
      expect.soft(sideways, 'scrolls sideways').toEqual([]);

      const { violations } = await new AxeBuilder({ page }).analyze();
      const found = violations
        .filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .flatMap((v) => v.nodes.map((n) => ({ rule: v.id, help: v.help, html: n.html })));
      const isKnown = (f: (typeof found)[number], k: (typeof knownA11y)[number]) => f.rule === k.rule && f.html.includes(k.element);
      expect
        .soft(
          found.filter((f) => !knownA11y.some((k) => isKnown(f, k))).map((f) => `${f.rule}: ${f.help}\n  ${f.html}`),
          'serious or critical accessibility problems',
        )
        .toEqual([]);
      expect
        .soft(
          knownA11y.filter((k) => k.seenIn === `${id} (${name})` && !found.some((f) => isKnown(f, k))).map((k) => k.problem),
          'fixed: remove these from known-a11y.json',
        )
        .toEqual([]);

      await showWholePage(page, width, height);
      await settled(page);
      await expect.soft(page).toHaveScreenshot(`${id}-${name}.png`);

      const report = await page.evaluate(() => window.__axScreen!);
      expect(report.unanswered, 'requests with no sample answer').toEqual([]);
      expect(outside, 'requests that left the page').toEqual([]);
      if (!report.showsFailure) expect(complaints, 'the app logged a problem').toEqual([]);
    });
  }
}
