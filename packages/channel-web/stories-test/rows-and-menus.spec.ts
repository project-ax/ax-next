// Clicks through rows, menus and the message box, in Chromium and in WebKit (Safari's engine). It takes no pictures to
// keep: every colour it checks is read off the screen, so it is what a person sees, whatever part of the page draws it.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { settled } from './settled';

const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

async function open(page: Page, id: string, size: (typeof WIDTHS)[number]): Promise<void> {
  await page.setViewportSize(size);
  await page.goto(`/iframe.html?id=${id}&viewMode=story`);
  await settled(page);
}

interface Point {
  x: number;
  y: number;
}

/** The colours on screen at these points, as `r,g,b`. */
async function painted(page: Page, points: Point[]): Promise<string[]> {
  const shot = (await page.screenshot()).toString('base64');
  return page.evaluate(
    async ([png, at]) => {
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      const picture = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(picture.width, picture.height).getContext('2d')!;
      canvas.drawImage(picture, 0, 0);
      return at.map(({ x, y }) => canvas.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3).join());
    },
    [shot, points] as const,
  );
}

/** The colour these layers make, the first at the bottom, as `r,g,b`. `--ax-…` names in a layer are looked up in the page. */
async function colour(page: Page, ...layers: string[]): Promise<string> {
  return page.evaluate((all) => {
    const canvas = new OffscreenCanvas(1, 1).getContext('2d')!;
    const tokens = getComputedStyle(document.documentElement);
    for (const layer of all) {
      canvas.fillStyle = layer.replace(/--ax-[\w-]+/g, (name) => {
        const value = tokens.getPropertyValue(name).trim();
        if (value === '') throw new Error(`no such token: ${name}`);
        return value;
      });
      canvas.fillRect(0, 0, 1, 1);
    }
    return canvas.getImageData(0, 0, 1, 1).data.slice(0, 3).join();
  }, layers);
}

/** `seen`, or `wanted` when they are one step of rounding apart. */
function near(seen: string, wanted: string): string {
  const [a, b] = [seen.split(',').map(Number), wanted.split(',').map(Number)];
  return a.every((channel, i) => Math.abs(channel - b[i]!) <= 1) ? wanted : seen;
}

/** A point near each end of a row, outside its words and buttons. 17px down is inside the shortest row there is. */
async function ends(row: Locator): Promise<[left: Point, right: Point]> {
  const box = (await row.boundingBox())!;
  const y = box.y + 17;
  return [
    { x: box.x + 4, y },
    { x: box.x + box.width - 4, y },
  ];
}

const ROWS: { what: string; id: string; row: string; opened: (page: Page) => Locator }[] = [
  // The sample data has no answer for this one task, so its page says it couldn't load. It did open.
  { what: 'a task', id: 'workspace-tasks--list', row: 'Launch the new scheduling page', opened: (p) => p.getByRole('link', { name: 'Back to Tasks' }) },
  { what: 'a skill', id: 'workspace-skills--list', row: 'Friday client update', opened: (p) => p.getByRole('heading', { name: 'Friday client update', level: 1 }) },
  // This one ends in a menu button.
  { what: 'a connector', id: 'agent-settings--connectors', row: 'Calendar', opened: (p) => p.getByRole('heading', { name: 'Calendar' }) },
  // What it opens is under it, in the same list.
  { what: 'a row that unfolds', id: 'settings--storage', row: 'Storage limits', opened: (p) => p.getByRole('button', { name: 'Storage limits', expanded: true }) },
  { what: 'a file in the side panel', id: 'workspace-files--folder', row: 'email-draft.md', opened: (p) => p.getByText('Hi all,') },
];

for (const size of WIDTHS) {
  for (const { what, id, row: name, opened } of ROWS) {
    test(`${what} lights up and opens from its empty end, at ${size.width}`, async ({ page }) => {
      await open(page, id, size);
      await expect(opened(page)).toHaveCount(0);
      const rows = page.getByRole('listitem');
      const row = rows.filter({ has: page.getByRole('link', { name, exact: true }).or(page.getByRole('button', { name, exact: true })) });
      await row.scrollIntoViewIfNeeded();
      const hover = await colour(page, 'hsl(--ax-bg-hover)');
      const [left, right] = await ends(row);
      expect((await painted(page, [left, right])).map((c) => near(c, hover)), 'before anything points at it').not.toContain(hover);

      await page.mouse.move(right.x, right.y);
      // Polled: the colour fades in.
      await expect
        .poll(async () => (await painted(page, [left, right])).map((c) => near(c, hover)), { message: 'both ends of the row' })
        .toEqual([hover, hover]);

      // The other rows that are on screen.
      const others: Point[] = [];
      for (const other of await rows.all()) {
        const at = await ends(other);
        if (at[1].y !== right.y && at[1].y > 0 && at[1].y < size.height) others.push(...at);
      }
      expect(others.length, 'other rows to look at').toBeGreaterThan(0);
      expect((await painted(page, others)).map((c) => near(c, hover)), 'the other rows').not.toContain(hover);

      await page.mouse.click(right.x, right.y);
      await expect(opened(page)).toBeVisible();
    });
  }
}

/**
 * Where a row on screen is cut off at a side, or something around it scrolls sideways. Looks at everything around the row
 * that clips (`around` counts them), and last at the window. A `clip-path` counts as its element's whole box.
 */
function cutOff(rows: Locator): Promise<{ row: string; around: number; problems: string[] }[]> {
  return rows.evaluateAll((all) =>
    all.map((row) => {
      // The highlight may be on the row or on a box inside it: take the widest.
      const boxes = [row, ...row.children].map((el) => el.getBoundingClientRect()).filter((box) => box.width > 0);
      const left = Math.min(...boxes.map((box) => box.left));
      const right = Math.max(...boxes.map((box) => box.right));
      const problems: string[] = [];
      let around = 0;
      for (let el = row.parentElement; el !== null; el = el.parentElement) {
        const { overflowX, clipPath } = getComputedStyle(el);
        const isPage = el === document.documentElement;
        if (overflowX === 'visible' && clipPath === 'none' && !isPage) continue;
        around += 1;
        const start = isPage ? 0 : el.getBoundingClientRect().left + el.clientLeft;
        const what = `${el.tagName.toLowerCase()} "${el.className}"`;
        // Half a pixel: a box can start between two.
        if (left < start - 0.5) problems.push(`${start - left}px cut off on the left by ${what}`);
        if (right > start + el.clientWidth + 0.5) problems.push(`${right - start - el.clientWidth}px cut off on the right by ${what}`);
        if (el.scrollWidth > el.clientWidth) problems.push(`${el.scrollWidth - el.clientWidth}px of sideways scroll in ${what}`);
      }
      return { row: row.textContent.slice(0, 40), around, problems };
    }),
  );
}

const PLACES: { where: string; id: string; list: string; press?: string }[] = [
  { where: 'Tasks', id: 'workspace-tasks--list', list: 'On track' },
  { where: 'Skills', id: 'workspace-skills--list', list: 'Your skills' },
  { where: 'the approvals in a chat', id: 'workspace-chat--connector-asked', list: 'Waiting on you in this chat' },
  { where: 'a dialog', id: 'agent-settings--sharing', press: 'Change', list: 'Who can use it' },
  { where: 'the side panel', id: 'workspace-chat--memory-panel', list: 'Learned in this chat' },
];

for (const size of WIDTHS) {
  for (const { where, id, list, press } of PLACES) {
    test(`no row is cut off in ${where}, at ${size.width}`, async ({ page }) => {
      await open(page, id, size);
      if (press !== undefined) {
        await page.getByRole('button', { name: press, exact: true }).click();
        await settled(page);
      }
      await expect(page.getByRole('list', { name: list, exact: true }).getByRole('listitem').first()).toBeVisible();
      const found = await cutOff(page.getByRole('listitem'));
      for (const { row, around } of found) expect(around, `what clips “${row}”, with the window`).toBeGreaterThan(1);
      expect(found.flatMap(({ row, problems }) => problems.map((p) => `“${row}”: ${p}`))).toEqual([]);
    });
  }
}

const MENUS = [
  // It opens upwards, over the chat.
  { what: 'the message box’s menu', id: 'workspace-chat--empty', button: 'Add to your message' },
  { what: 'a row’s menu', id: 'agent-settings--connectors', button: 'Actions for Calendar' },
];

for (const size of WIDTHS) {
  for (const { what, id, button: name } of MENUS) {
    test(`${what} shows where you are, and Escape goes back to its button, at ${size.width}`, async ({ page }) => {
      await open(page, id, size);
      const button = page.getByRole('button', { name, exact: true });
      await button.click();
      const items = page.getByRole('menu').getByRole('menuitem');
      await expect(items.first()).toBeVisible();
      const menu = await colour(page, 'hsl(--ax-bg-overlay)');
      const highlight = await colour(page, 'hsl(--ax-bg-overlay)', 'hsl(--ax-fg-default / --ax-fill)');
      expect(highlight).not.toBe(menu);
      // Between an item's words and the ring around it.
      const seen = async () => {
        const at: Point[] = [];
        for (const item of await items.all()) {
          const box = (await item.boundingBox())!;
          at.push({ x: box.x + box.width - 5, y: box.y + box.height / 2 });
        }
        return (await painted(page, at)).map((c) => near(near(c, highlight), menu));
      };
      const none = Array<string>((await items.all()).length).fill(menu);
      // The mouse stays on the button, so only the keys move the highlight.
      for (const index of [0, 1]) {
        await page.keyboard.press('ArrowDown');
        await expect(items.nth(index)).toBeFocused();
        await expect.poll(seen, { message: 'the backgrounds of the items, after the arrow key' }).toEqual(none.with(index, highlight));
      }

      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(button).toBeFocused();
    });
  }
}

const BOXES = [
  { where: 'a chat', id: 'workspace-chat--empty', box: 'Message Juniper' },
  { where: 'Today', id: 'workspace-today--empty', box: 'Message an agent' },
];

for (const size of WIDTHS) {
  for (const { where, id, box } of BOXES) {
    test(`the keyboard reaches + before the text in ${where}, at ${size.width}`, async ({ page, browserName }) => {
      await open(page, id, size);
      // On a Mac, Safari's Tab key goes to text fields and skips buttons unless you change a setting. Option+Tab goes to
      // everything, and is what Mac users press for it. On Linux, where CI runs, WebKit's Tab goes to everything.
      const tab = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
      const message = page.getByRole('group', { name: box });
      const [plus, text] = [message.getByRole('button', { name: 'Add to your message' }), message.getByRole('textbox', { name: box })];
      const has = (el: Locator) => el.evaluate((node) => node === document.activeElement);
      const stops: string[] = [];
      // From the top of the page, as somebody who just opened it.
      while (stops.at(-1) !== 'text' && stops.length < 60) {
        await page.keyboard.press(tab);
        stops.push((await has(plus)) ? '+' : (await has(text)) ? 'text' : 'something else');
      }
      expect(stops.filter((stop) => stop !== 'something else')).toEqual(['+', 'text']);
    });
  }
}
