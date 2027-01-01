import { expect, type Page } from '@playwright/test';

/** Longer than the longest pause a form takes before it looks something up (500ms). */
const QUIET_MS = 700;

/** Waits until the heading shows, the play function is done, and no request has started or finished for a moment. */
export async function settled(page: Page): Promise<void> {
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
