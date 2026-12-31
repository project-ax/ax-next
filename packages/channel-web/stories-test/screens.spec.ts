import { readdirSync, readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';

interface IndexEntry {
  id: string;
  type: 'story' | 'docs';
}

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;

// Built by `storybook build` (stories:test runs it first).
const stories = Object.values(read<{ entries: Record<string, IndexEntry> }>('../storybook-static/index.json').entries).filter(
  (e) => e.type === 'story',
);
interface Problem {
  rule: string;
  html: string;
}
/**
 * Problems the screens already have: an axe rule, or `sideways-scroll`. `element` is part of the element's HTML, so a
 * second problem of the same kind still fails; `story` and `views` keep an entry to one story or size. The list only shrinks: the test
 * named in `seenIn` fails once its problem is gone.
 */
const known = read<{ rule: string; story?: string; views?: string[]; element: string; seenIn: string; problem: string }[]>('./known-problems.json');

const VIEWS = [
  { name: 'phone', width: 390, height: 844, theme: 'light' },
  { name: 'tablet', width: 768, height: 1024, theme: 'light' },
  { name: 'desktop', width: 1440, height: 900, theme: 'light' },
  { name: 'desktop-dark', width: 1440, height: 900, theme: 'dark' },
] as const;

/** Longer than the longest pause a form takes before it looks something up (500ms). */
const QUIET_MS = 700;

/** Waits until the heading shows, the play function is done, and no request has started or finished for a moment. */
async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__axScreen !== undefined);
  const heading = await page.evaluate(() => window.__axScreen!.heading);
  await page.getByRole('heading', { name: heading, exact: true, includeHidden: true }).first().waitFor({ state: 'attached' });
  await page.waitForFunction(() => window.__axScreen!.waiting === 0 && !window.__axScreen!.playing);
  expect(await page.evaluate(() => window.__axScreen!.playFailure), 'the story could not finish its clicks').toBeNull();
  await page.evaluate(() => {
    window.__axScreen!.lastRequestAt = performance.now();
  });
  await page.waitForFunction(
    (quiet) => window.__axScreen!.waiting === 0 && performance.now() - window.__axScreen!.lastRequestAt > quiet,
    QUIET_MS,
  );
  await page.evaluate(() => document.fonts.ready);
}

/** The app scrolls inside its frame, so a full-page shot stops at the fold. Grow the window until the page fits. */
async function showWholePage(page: Page, width: number, height: number): Promise<void> {
  await settled(page);
  const hidden = await page.evaluate(() =>
    Math.max(
      0,
      ...[document.documentElement, ...document.querySelectorAll('main, main *')]
        .filter((el) => el === document.documentElement || /auto|scroll/.test(getComputedStyle(el).overflowY))
        .map((el) => el.scrollHeight - el.clientHeight),
    ),
  );
  if (hidden === 0) return;
  await page.setViewportSize({ width, height: Math.min(height + hidden, 4000) });
  await settled(page);
}

test('the index has stories', () => {
  expect(stories.length).toBeGreaterThan(0);
  const tests = stories.flatMap((s) => VIEWS.map((v) => `${s.id} (${v.name})`));
  expect(known.map((k) => k.seenIn).filter((t) => !tests.includes(t)), 'known-problems.json names a test that is gone').toEqual([]);
  // A screenshot with no story means a screen dropped out of the suite. If you meant that, delete the screenshot.
  const shots = stories.flatMap((s) => VIEWS.map((v) => `${s.id}-${v.name}.png`));
  const kept = readdirSync(new URL('./__screenshots__', import.meta.url)).filter((f) => f.endsWith('.png'));
  expect(kept.filter((f) => !shots.includes(f)), 'screenshots whose story is gone').toEqual([]);
});

// The screenshots stop at three widths; a table can come apart between them, where the sidebar leaves it little room.
test('tables fit at the widths between the screenshots', async ({ page }) => {
  const widths = [600, 640, 900, 1024, 1100, 1200];
  // Memory is a list, not a table, below 768px.
  const screens = { 'admin--slack': widths, 'settings--storage': widths, 'agent-settings--memory': widths.filter((w) => w >= 768) };
  for (const [id, at] of Object.entries(screens)) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/iframe.html?id=${id}&viewMode=story`);
    const table = page.getByRole('table').first();
    await table.waitFor();
    for (const width of at) {
      await page.setViewportSize({ width, height: 900 });
      // Polled: below 768px the app takes its sidebar away in a render after the resize, so the first look can be too early.
      await expect
        .configure({ soft: true })
        .poll(
          () =>
            table.evaluate((t) => {
              const over = t.parentElement!.scrollWidth - t.parentElement!.clientWidth;
              const tallest = Math.max(...[...t.querySelectorAll('tbody tr')].map((r) => r.getBoundingClientRect().height));
              return [...(over > 0 ? [`scrolls ${over}px sideways`] : []), ...(tallest >= 240 ? [`a squeezed column: a row is ${tallest}px tall`] : [])];
            }),
          { message: `${id} at ${width}`, timeout: 3000 },
        )
        .toEqual([]);
    }
  }
});

// With no boxes around things, the eye runs down their edges: a few pixels show.
test('things on the task page line up', async ({ page }) => {
  const middle = async (el: Locator) => {
    const box = (await el.boundingBox())!;
    return box.y + box.height / 2;
  };
  for (const [width, height] of [[390, 844], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/iframe.html?id=workspace-tasks--one-task&viewMode=story');
    await settled(page);
    const steps = page.getByRole('region', { name: 'Steps · 3 of 5 done' });
    // The icon and the count are one line of words.
    const title = steps.getByRole('heading');
    expect.soft((await title.boundingBox())!.height, `the steps' title at ${width}`).toBeLessThan(30);
    await expect(steps.getByRole('listitem')).toHaveCount(5);
    for (const step of await steps.getByRole('listitem').all()) {
      const [box, menu] = [await middle(step.getByRole('checkbox')), await middle(step.getByRole('button'))];
      expect.soft(Math.abs(box - menu), `a step's box and its menu at ${width}`).toBeLessThanOrEqual(3);
    }
    if (width < 768) continue;
    const quote = (await page.getByText('The email is written and the list is checked.').boundingBox())!;
    expect.soft((await title.boundingBox())!.x - (quote.x + quote.width), 'room between the columns').toBeGreaterThanOrEqual(32);
    // The sidebar's own column: the person at the bottom starts where the icons above do.
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    const icon = (await sidebar.getByRole('button', { name: 'Skills' }).locator('svg').boundingBox())!;
    const person = (await sidebar.getByRole('button', { name: /Sam Rivera/ }).locator('> *').first().boundingBox())!;
    expect.soft(Math.abs(icon.x - person.x), 'the person and the icons above').toBeLessThanOrEqual(1);
  }
});

// A screen that takes a list's place has its own way back, over its title.
test("a way back's arrow starts where the title under it does", async ({ page }) => {
  const screens = [
    { id: 'agent-settings--connector-details', back: 'Connectors', title: 'Calendar' },
    { id: 'agent-settings--add-connector', back: 'Connectors', title: 'Add a connector' },
    { id: 'workspace-files--one-file', back: 'Back', title: 'email-draft.md' },
  ];
  for (const { id, back, title } of screens) {
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/iframe.html?id=${id}&viewMode=story`);
      await settled(page);
      // The settings menu beside the screen has a row of the same name, before it.
      const button = page.getByRole('button', { name: back, exact: true }).last();
      // An icon's box is wider than what is drawn in it.
      const arrow = await button
        .locator('svg')
        .evaluate((svg) => Math.min(...[...svg.children].map((shape) => shape.getBoundingClientRect().left)));
      const words = (await page.getByRole('heading', { name: title }).boundingBox())!;
      expect.soft(Math.abs(arrow - words.x), `${id} at ${width}`).toBeLessThanOrEqual(4);
      const above = (await button.boundingBox())!;
      expect.soft(words.y - (above.y + above.height), `${id} at ${width}: the title under it`).toBeGreaterThanOrEqual(0);
    }
  }
});

// The screenshots show the whole page at once, so they can't show that something is under the message box.
test('what has the keyboard on Today is in full view above the message box', async ({ page }) => {
  const id = 'workspace-skill-sharing--today-compare-again';
  for (const [width, height] of [[390, 844], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(`/iframe.html?id=${id}&viewMode=story`);
    await settled(page);
    const { top, bottom, from, to } = await page.evaluate(() => {
      const has = document.activeElement!;
      let box = has.parentElement!;
      while (!/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!;
      const [at, view] = [has.getBoundingClientRect(), box.getBoundingClientRect()];
      return { top: at.top, bottom: at.bottom, from: view.top, to: view.bottom };
    });
    expect.soft(top, `at ${width}`).toBeGreaterThanOrEqual(from);
    expect.soft(bottom, `at ${width}`).toBeLessThanOrEqual(to);
  }
});

for (const { id } of stories) {
  for (const { name, width, height, theme } of VIEWS) {
    test(`${id} (${name})`, async ({ page, baseURL }) => {
      const complaints: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' || m.type() === 'warning') complaints.push(m.text());
      });
      const crashes: string[] = [];
      page.on('pageerror', (e) => crashes.push(String(e)));
      const outside: string[] = [];
      page.on('request', (r) => {
        if (/^https?:/.test(r.url()) && !r.url().startsWith(baseURL!)) outside.push(r.url());
      });

      await page.setViewportSize({ width, height });
      await page.goto(`/iframe.html?id=${id}&globals=theme:${theme}&viewMode=story`);
      // Before the checks: axe can't judge contrast below the fold.
      await showWholePage(page, width, height);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

      // A wide table scrolls inside its own box by design; anything else that scrolls sideways is a mistake.
      const sideways = await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('body *')]
          .filter((el) => el.tagName !== 'PRE' && el.firstElementChild?.tagName !== 'TABLE')
          .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
          .filter((el) => el === document.documentElement || /auto|scroll/.test(getComputedStyle(el).overflowX))
          .map((el) => el.outerHTML.slice(0, 200)),
      );
      const { violations } = await new AxeBuilder({ page }).analyze();
      const found: Problem[] = [
        ...sideways.map((html) => ({ rule: 'sideways-scroll', html })),
        ...violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .flatMap((v) => v.nodes.map((n) => ({ rule: v.id, html: n.html }))),
      ];
      const isKnown = (f: Problem, k: (typeof known)[number]) =>
        f.rule === k.rule && f.html.includes(k.element) && (k.story === undefined || k.story === id) && (k.views === undefined || k.views.includes(name));
      expect
        .soft(found.filter((f) => !known.some((k) => isKnown(f, k))).map((f) => `${f.rule}: ${f.html}`), 'new problems')
        .toEqual([]);
      expect
        .soft(
          known.filter((k) => k.seenIn === `${id} (${name})` && !found.some((f) => isKnown(f, k))).map((k) => k.problem),
          'fixed: remove these from known-problems.json',
        )
        .toEqual([]);

      await expect.soft(page).toHaveScreenshot(`${id}-${name}.png`);

      const report = await page.evaluate(() => window.__axScreen!);
      expect(report.unanswered, 'requests with no sample answer').toEqual([]);
      expect(outside, 'requests that left the page').toEqual([]);
      expect(crashes, 'uncaught errors').toEqual([]);
      if (!report.showsFailure) {
        // Most pages show a failed load without logging it, so look for the notice too.
        const alerts = (await page.getByRole('alert').allTextContents()).filter((t) => t.trim() !== '');
        expect(alerts, 'the page shows an error').toEqual([]);
        expect(complaints, 'the app logged a problem').toEqual([]);
      }
    });
  }
}
