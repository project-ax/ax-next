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

/**
 * A point near each end of a row, outside its words and buttons. 17px down is inside the shortest row there is. 16px from
 * the right, because on a phone WebKit's scrollbar covers the last 11px of a row once the page has scrolled.
 */
async function ends(row: Locator, fromRight = 16): Promise<[left: Point, right: Point]> {
  const box = (await row.boundingBox())!;
  const y = box.y + 17;
  return [
    { x: box.x + 4, y },
    { x: box.x + box.width - fromRight, y },
  ];
}

/** The points where the row is what you see and click: not off the screen, and not under a sheet or a bar. */
async function onTop(row: Locator, points: Point[]): Promise<Point[]> {
  const on = await row.evaluate((el, at) => at.map(({ x, y }) => el.contains(document.elementFromPoint(x, y))), points);
  return points.filter((_, i) => on[i]);
}

const ROWS: { what: string; id: string; row: string; fromRight?: number; opened: (page: Page) => Locator }[] = [
  // The sample data has no answer for this one task, so its page says it couldn't load. It did open.
  { what: 'a task', id: 'workspace-tasks--list', row: 'Launch the new scheduling page', opened: (p) => p.getByRole('link', { name: 'Back to Tasks' }) },
  { what: 'a skill', id: 'workspace-skills--list', row: 'Friday client update', opened: (p) => p.getByRole('heading', { name: 'Friday client update', level: 1 }) },
  // This one ends in a menu button on a phone, which begins 12px from the end. It is the page's first row, so nothing has to scroll.
  { what: 'a connector', id: 'agent-settings--connectors', row: 'Calendar', fromRight: 4, opened: (p) => p.getByRole('heading', { name: 'Calendar' }) },
  // What it opens is under it, in the same list.
  { what: 'a row that unfolds', id: 'settings--storage', row: 'Storage limits', opened: (p) => p.getByRole('button', { name: 'Storage limits', expanded: true }) },
  { what: 'a file in the side panel', id: 'workspace-files--folder', row: 'email-draft.md', opened: (p) => p.getByText('Hi all,') },
  // Its title is a sentence that takes several lines, all of them part of the row.
  {
    what: 'a sentence in memory',
    id: 'workspace-memory--customers',
    row: 'They asked for one contract at one price instead of eight separate site licences, and want an answer before the end of January so their board can vote on it at its first meeting of the year.',
    opened: (p) => p.getByRole('dialog', { name: 'Is this right?' }),
  },
  { what: 'a memory under a reply', id: 'workspace-under-a-reply--some-memories', row: 'Harbor Dental main contact: Theo Okafor', opened: (p) => p.getByRole('dialog', { name: 'Is this right?' }) },
];

for (const size of WIDTHS) {
  for (const { what, id, row: name, fromRight, opened } of ROWS) {
    test(`${what} lights up and opens from its empty end, at ${size.width}`, async ({ page }) => {
      await open(page, id, size);
      await expect(opened(page)).toHaveCount(0);
      const rows = page.getByRole('listitem');
      const row = rows.filter({ has: page.getByRole('link', { name, exact: true }).or(page.getByRole('button', { name, exact: true })) });
      await row.scrollIntoViewIfNeeded();
      const hover = await colour(page, 'hsl(--ax-bg-hover)');
      const [left, right] = await ends(row, fromRight);
      expect((await painted(page, [left, right])).map((c) => near(c, hover)), 'before anything points at it').not.toContain(hover);

      await page.mouse.move(right.x, right.y);
      // Polled: the colour fades in.
      await expect
        .poll(async () => (await painted(page, [left, right])).map((c) => near(c, hover)), { message: 'both ends of the row' })
        .toEqual([hover, hover]);

      // The other rows, where they can be seen. A covered one would pass whatever it did.
      const others: Point[] = [];
      for (const other of await rows.all()) {
        const at = await ends(other);
        if (at[1].y !== right.y) others.push(...(await onTop(other, at)));
      }
      expect(others.length, 'other rows to look at').toBeGreaterThan(0);
      expect((await painted(page, others)).map((c) => near(c, hover)), 'the other rows').not.toContain(hover);

      await page.mouse.click(right.x, right.y);
      await expect(opened(page)).toBeVisible();
    });
  }
}

// The hidden words of the line under a title hang off that line, which must not lift it over the row's own click.
for (const size of [WIDTHS[0]!, { width: 320, height: 568 }]) {
  test(`a task opens from the line under its title, at ${size.width}`, async ({ page }) => {
    await open(page, 'workspace-tasks--list', size);
    const row = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Launch the new scheduling page', exact: true }) });
    const kind = (await row.getByText('Get something done', { exact: true }).boundingBox())!;
    await page.mouse.click(kind.x + 4, kind.y + kind.height / 2);
    await expect(page.getByRole('link', { name: 'Back to Tasks' })).toBeVisible();
  });
}

// The chat you're in, against a page's row above it: one highlight, one width, and the chat's own menu on top of it.
for (const size of WIDTHS) {
  test(`the current chat is marked the whole width of the sidebar, its menu included, at ${size.width}`, async ({ page }) => {
    await open(page, 'workspace-chat--conversation', size);
    // On a phone the sidebar is behind a button.
    if (size.width < 768) await page.getByRole('button', { name: 'Open navigation' }).click();
    const rowOf = (name: string) => page.getByRole('listitem').filter({ has: page.getByRole('button', { name, exact: true }) });
    const [chat, tasks] = [rowOf('Launch email draft'), rowOf('Tasks')];
    const [selected, hover] = [await colour(page, 'hsl(--ax-bg-selected)'), await colour(page, 'hsl(--ax-bg-hover)')];
    const chatEnds = async () => (await painted(page, await ends(chat))).map((c) => near(near(c, selected), hover));
    await expect.poll(chatEnds, { message: 'both ends of the current chat' }).toEqual([selected, selected]);

    await tasks.hover();
    const at = await ends(tasks);
    await expect.poll(async () => (await painted(page, at)).map((c) => near(c, hover)), { message: 'both ends of Tasks' }).toEqual([hover, hover]);
    const [a, b] = [(await chat.boundingBox())!, (await tasks.boundingBox())!];
    expect([a.x, a.width], 'where the two highlights start, and how wide they are').toEqual([b.x, b.width]);

    // Its menu is still a button of its own.
    await chat.getByRole('button', { name: 'Options for Launch email draft' }).click();
    await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
    // On a phone, going to a chat would have closed the sidebar.
    await expect(chat).toBeVisible();
  });
}

test('selecting a stretch of chat takes the words you see, and a screen reader still hears who said them', async ({ page }) => {
  await open(page, 'workspace-chat--conversation', WIDTHS[0]!);
  const [from, to] = [page.getByText('send it to the first group today'), page.getByText('Wants to send the launch email to 214 customers')];
  const [start, end] = [(await from.boundingBox())!, (await to.boundingBox())!];
  await page.mouse.move(start.x + 1, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + 200, end.y + end.height / 2, { steps: 8 });
  await page.mouse.up();
  // What Copy puts on the clipboard. The clipboard itself is left alone: outside CI it is somebody's.
  const taken = await page.evaluate(() => getSelection()!.toString());
  expect(taken).toContain('Looks good. Send it to the first group.');
  expect(taken).toContain('Wants to send');
  expect(taken).not.toContain('said:');
  expect(await page.getByRole('main').ariaSnapshot()).toMatch(/You said:[^]*Looks good\. Send it to the first group\.[^]*Juniper said:/);
});

/**
 * Where a row on screen is cut off at a side, or something around it scrolls sideways. Looks at everything around the row
 * that clips (`around` counts them), and last at the window. A `clip-path` counts as its element's whole box.
 *
 * It measures the row and its direct children, no deeper: something further in that sticks out of them isn't noticed.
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
  { where: 'what opens under a reply', id: 'workspace-under-a-reply--some-memories', list: 'Memories used' },
  { where: 'the dialog for a memory', id: 'workspace-memory--is-this-right', list: 'What this is based on' },
];

// Also the narrowest phone, which is what a page zoomed in a lot gets too.
for (const size of [...WIDTHS, { width: 320, height: 568 }]) {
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

// It opens beside its icon, and a phone hasn't the room for that.
for (const size of [WIDTHS[1]!, { width: 320, height: 568 }]) {
  test(`what opens under a reply keeps off the edges of the screen, at ${size.width}`, async ({ page }) => {
    for (const id of ['workspace-under-a-reply--some-memories', 'workspace-under-a-reply--used-and-changed']) {
      await open(page, id, size);
      const box = (await page.getByRole('dialog').boundingBox())!;
      const room = { left: box.x, top: box.y, right: size.width - box.x - box.width, bottom: size.height - box.y - box.height };
      for (const [side, left] of Object.entries(room)) expect.soft(left, `${id}: ${side}`).toBeGreaterThanOrEqual(8);
    }
  });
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
