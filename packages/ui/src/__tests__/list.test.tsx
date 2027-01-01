// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Trash2 } from 'lucide-react';
import { createRef, type MouseEvent } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FileTile, IconButton, List, ListRow, Text } from '../index.js';

afterEach(cleanup);

// IconButton's Radix tooltip measures with ResizeObserver, which jsdom lacks.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

// jsdom replaces the global URL, so resolve from the file path rather than `new URL(..., import.meta.url)`.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../ui.css'), 'utf8');
const classes = (el: Element | null): string[] => (el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
const LONG = 'Quarterly finance export for the leadership offsite — final, really final, version 3';

// Focusable elements in document order (no positive tabindex anywhere), which is the Tab order.
function tabOrder(root: HTMLElement): HTMLElement[] {
  const all = Array.from(root.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]'));
  return all.filter((el) => !(el as HTMLButtonElement).disabled && el.getAttribute('tabindex') !== '-1');
}

describe('List', () => {
  it('renders ul with aria-label and li per row', () => {
    render(
      <List label="Connectors">
        <ListRow title="GitHub" />
        <ListRow title="Linear" />
        <ListRow title="Slack" />
      </List>,
    );
    const list = screen.getByRole('list', { name: 'Connectors' });
    expect(list.tagName).toBe('UL');
    const items = within(list).getAllByRole('listitem');
    expect(items.map((li) => li.tagName)).toEqual(['LI', 'LI', 'LI']);
    expect(items.map((li) => li.textContent)).toEqual(['GitHub', 'Linear', 'Slack']);
  });

  // Preflight is off, so a row resets the browser's own border widths; neither it nor the list draws a line.
  it('draws no line between rows', () => {
    render(
      <List label="Rows">
        <ListRow title="One" />
        <ListRow title="Two" below={<p>Under two</p>} />
        <ListRow title="Three" expandable={{ content: 'Details', defaultOpen: true }} />
      </List>,
    );
    const list = screen.getByRole('list', { name: 'Rows' });
    for (const el of [list, ...list.querySelectorAll('*')]) {
      expect(classes(el).filter((c) => /(^|:)ax-(divide|border)-/.test(c) && c !== 'ax-border-0')).toEqual([]);
    }
    for (const li of within(list).getAllByRole('listitem')) expect(classes(li)).toContain('ax-border-0');
  });

  // The highlight starts before the words and ends after them; the words themselves line up with the heading above.
  it('reaches 12px past its column on both sides, and everything in a row starts 12px in', () => {
    render(
      <List label="Rows">
        <ListRow title="One" below={<p>Under one</p>} />
        <ListRow title="Two" expandable={{ content: 'Details', defaultOpen: true }} />
        <FileTile variant="row" name="report.pdf" />
      </List>,
    );
    const list = screen.getByRole('list', { name: 'Rows' });
    expect(classes(list)).toContain('-ax-mx-md');
    expect(css).toMatch(/\.-ax-mx-md \{[^}]*margin-left: calc\(var\(--ax-space-md\) \* -1\)/);
    const [one, two, file] = within(list).getAllByRole('listitem');
    for (const box of [...one!.children, ...two!.children, ...file!.children]) expect(classes(box)).toContain('ax-px-md');
    expect([one!.children.length, two!.children.length]).toEqual([2, 2]);
  });

  it.each(['comfortable', 'compact'] as const)('a %s row is at least 34px tall, 48px on a phone, with rounded corners', (density) => {
    render(
      <List label="Rows" density={density}>
        <ListRow title="One" />
      </List>,
    );
    const row = classes(screen.getByRole('listitem').firstElementChild);
    expect(row).toEqual(expect.arrayContaining(['ax-min-h-row-touch', 'md:ax-min-h-row', 'ax-rounded-md', 'ax-box-border']));
  });

  it('density changes the row classes', () => {
    const rowClass = (density?: 'comfortable' | 'compact') => {
      const { container, unmount } = render(
        <List label="L" {...(density ? { density } : {})}>
          <ListRow title="Row" />
        </List>,
      );
      const row = container.querySelector('li > div');
      const out = classes(row);
      unmount();
      return out;
    };
    const comfortable = rowClass();
    expect(rowClass('comfortable')).toEqual(comfortable);
    const compact = rowClass('compact');
    expect(compact).not.toEqual(comfortable);
  });
});

describe('ListRow', () => {
  it('a row that opens something is highlighted wherever it is pointed at; a plain row never is', () => {
    render(
      <List label="Skills">
        <ListRow title="Write a brief" onOpen={() => {}} />
        <ListRow title="Read the guide" href="/guide" />
        <ListRow title="Last run" expandable={{ content: 'Details' }} />
        <ListRow title="Just words" />
        <ListRow title="Words to land on" titleRef={() => {}} trailing={<button type="button">Edit</button>} />
      </List>,
    );
    const [opens, links, expands, plain, landing] = screen.getAllByRole('listitem').map((li) => classes(li.firstElementChild));
    for (const row of [opens, links, expands]) {
      // On the row's own box, which also holds the trailing controls, and not on the click layer over it.
      expect(row).toContain('hover:ax-bg-hover');
      expect(row).toEqual(expect.arrayContaining(['ax-transition-colors', 'ax-duration-fast']));
    }
    for (const row of [plain, landing]) expect(row!.filter((c) => c.includes('hover:'))).toEqual([]);
  });

  // The highlight says a row opens, so its title needs no underline. High contrast drops fills: there it does.
  it('a pointed-at title is underlined only in high contrast', () => {
    render(
      <List label="L">
        <ListRow title="GitHub" onOpen={() => {}} />
      </List>,
    );
    const title = classes(screen.getByRole('button', { name: 'GitHub' }));
    expect(title).toContain('forced-colors:hover:ax-underline');
    expect(title).not.toContain('hover:ax-underline');
  });

  it('without onOpen or href the title is plain text', () => {
    const { container } = render(
      <List label="L">
        <ListRow title="GitHub" meta="3 tools" />
      </List>,
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    const title = screen.getByText('GitHub');
    expect(title.textContent).toBe('GitHub');
    // Plain text wraps (nothing to expand it): no one-line truncation, no title attribute standing in for the rest.
    expect(classes(title)).toEqual(expect.arrayContaining(['ax-break-words', 'ax-min-w-none']));
    expect(classes(title)).not.toContain('ax-truncate');
    expect(container.querySelector('[title="GitHub"]')).toBeNull();
  });

  it('actionable titles keep one line and the full text in title', () => {
    render(
      <List label="L">
        <ListRow title="GitHub" onOpen={() => {}} />
      </List>,
    );
    const title = screen.getByRole('button', { name: 'GitHub' });
    expect(classes(title)).toContain('ax-truncate');
    expect(title.getAttribute('title')).toBe('GitHub');
  });

  it('a pressable title wraps when asked', () => {
    render(
      <List label="L">
        <ListRow title={LONG} wrapTitle onOpen={() => {}} />
      </List>,
    );
    const title = screen.getByRole('button', { name: LONG });
    expect(classes(title)).toEqual(expect.arrayContaining(['ax-break-words', 'ax-min-w-none']));
    expect(classes(title)).not.toContain('ax-truncate');
    expect(title.getAttribute('title')).toBeNull();
  });

  // With no line between rows, two sentences of several lines each would read as one.
  it('a title that wraps has as much room above and below as a title with a line under it', () => {
    render(
      <List label="L">
        <ListRow title="Name" onOpen={() => {}} />
        <ListRow title="Name with a line under it" meta="2 days ago" onOpen={() => {}} />
        <ListRow title={LONG} wrapTitle onOpen={() => {}} />
        <ListRow title={LONG} wrapTitle />
      </List>,
    );
    const room = screen.getAllByRole('listitem').map((li) => classes(li.firstElementChild).filter((c) => c.startsWith('ax-py-')));
    expect(room).toEqual([['ax-py-xs'], ['ax-py-sm'], ['ax-py-sm'], ['ax-py-sm']]);
  });

  it.each([
    ['link', { href: '/x' }, 'link'],
    ['expand toggle', { expandable: { content: 'c' } }, 'button'],
  ] as const)('the %s title wraps when asked, like the button', (_n, action, role) => {
    render(
      <List label="L">
        <ListRow title={LONG} wrapTitle {...action} />
      </List>,
    );
    const title = screen.getByRole(role, { name: LONG });
    expect(classes(title)).toEqual(expect.arrayContaining(['ax-break-words', 'ax-min-w-none', 'ax-text-left']));
    expect(classes(title)).not.toContain('ax-truncate');
    expect(title.getAttribute('title')).toBeNull();
    // The whole row is still the target.
    expect(classes(title)).toEqual(expect.arrayContaining(['after:ax-absolute', 'after:ax-inset-none', 'after:ax-content-empty']));
  });

  it.each([
    ['button', { onOpen: () => {} }, 'button'],
    ['link', { href: '/x' }, 'link'],
    ['expand toggle', { expandable: { content: 'c' } }, 'button'],
  ] as const)('the %s title is described by the row meta and description', (_n, action, role) => {
    render(
      <List label="L">
        <ListRow title="Weekly digest" meta="Quill · 3 min ago" description="Two tickets open" {...action} />
        <ListRow title="Weekly digest" description="Only a description" {...action} />
        <ListRow title="Plain" {...action} />
      </List>,
    );
    const [both, only, none] = screen.getAllByRole(role);
    const described = (el: HTMLElement | undefined) =>
      (el?.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .filter(Boolean)
        .map((id) => document.getElementById(id)?.textContent)
        .join(' ');
    expect(both!.textContent).toBe('Weekly digest');
    expect(described(both)).toBe('Quill · 3 min ago Two tickets open');
    expect(described(only)).toBe('Only a description');
    // Absent parts are not referenced.
    expect(none!.getAttribute('aria-describedby')).toBeNull();
    expect(only!.getAttribute('aria-describedby')?.split(' ')).toHaveLength(1);
  });

  it('titleRef reaches the button, the link, the expand toggle and a plain title', () => {
    const refs = [0, 1, 2, 3].map(() => ({ current: null as HTMLElement | null }));
    const { container } = render(
      <List label="L">
        <ListRow title="A" onOpen={() => {}} titleRef={refs[0]!} />
        <ListRow title="B" href="/b" titleRef={refs[1]!} />
        <ListRow title="C" expandable={{ content: 'c' }} titleRef={refs[2]!} />
        <ListRow title="D" titleRef={refs[3]!} />
      </List>,
    );
    expect(refs[0]!.current).toBe(screen.getByRole('button', { name: 'A' }));
    expect(refs[1]!.current).toBe(screen.getByRole('link', { name: 'B' }));
    expect(refs[2]!.current).toBe(screen.getByRole('button', { name: 'C' }));
    expect(refs[3]!.current).toBe(screen.getByText('D'));
    // The controls stay Tab stops, in order; the plain title is a landing, never a Tab stop.
    expect(tabOrder(container).map((el) => refs.findIndex((r) => r.current === el))).toEqual([0, 1, 2]);
  });

  // A landing is where code moves focus when it has an answer to show: here, the row's own words (a receipt). It draws
  // the package's outline ring, which shows on keyboard focus only.
  it('titleRef on a plain title makes it a landing: tabIndex -1 and the ring; without titleRef it has neither', () => {
    const LANDING_RING = [
      'focus-visible:ax-outline',
      'focus-visible:ax-outline-2',
      'focus-visible:ax-outline-offset-2',
      'focus-visible:ax-outline-line-ring',
    ];
    const ref = createRef<HTMLElement>();
    const { container } = render(
      <List label="L">
        <ListRow title="Approved: send the weekly digest" description="Quill sends it now" titleRef={ref} />
        <ListRow title="Plain" description="Quill sends it now" />
      </List>,
    );
    const landing = screen.getByText('Approved: send the weekly digest');
    const plain = screen.getByText('Plain');
    expect(ref.current).toBe(landing);
    expect(landing.tagName).toBe('SPAN');
    expect(landing.getAttribute('tabindex')).toBe('-1');
    // Exactly the plain title's classes (it still wraps), plus the rounded corners and the ring.
    expect(classes(landing).sort()).toEqual([...classes(plain), 'ax-rounded-sm', ...LANDING_RING].sort());
    // Named by its own words, a text node: no title, aria-label or role carries them.
    for (const attr of ['title', 'aria-label', 'role']) expect(landing.hasAttribute(attr), attr).toBe(false);
    expect(Array.from(landing.childNodes).map((n) => n.nodeType)).toEqual([Node.TEXT_NODE]);
    // Focusable by code, and never a Tab stop.
    ref.current!.focus();
    expect(document.activeElement).toBe(landing);
    expect(tabOrder(container)).toEqual([]);
    // Without titleRef: no tabindex, no ring, and code can't focus it.
    landing.blur();
    expect(plain.hasAttribute('tabindex')).toBe(false);
    expect(classes(plain).filter((c) => c.includes('outline') || c === 'ax-rounded-sm')).toEqual([]);
    plain.focus();
    expect(document.activeElement).toBe(document.body);
  });

  // jsdom has no hit-testing, so this clicks the title; the click on the row body (off the title) is proven in
  // stories-test/stories.spec.ts ('row body opens, trailing controls do not').
  it('onOpen: title is the only button named by the title, stretched over the row; clicking it calls onOpen once', () => {
    const onOpen = vi.fn();
    const { container } = render(
      <List label="L">
        <ListRow title="GitHub" meta="3 tools" description="Issues and pull requests" leading={<span>G</span>} onOpen={onOpen} />
      </List>,
    );
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    const title = screen.getByRole('button', { name: 'GitHub' });
    expect(title.tagName).toBe('BUTTON');
    expect(title.getAttribute('type')).toBe('button');
    expect(title.textContent).toBe('GitHub');
    // The stretched layer: the title's ::after covers the positioned row box, so a click anywhere on the row lands on the
    // title. The title itself must not be positioned or the layer would shrink to the title (geometry: stories.spec.ts).
    expect(classes(title)).toEqual(expect.arrayContaining(['after:ax-absolute', 'after:ax-inset-none', 'after:ax-content-empty']));
    expect(classes(title)).not.toContain('ax-relative');
    const row = container.querySelector('li > div');
    expect(classes(row)).toContain('ax-relative');
    expect(row?.contains(title)).toBe(true);
    fireEvent.click(title);
    expect(onOpen).toHaveBeenCalledTimes(1);
    // Meta, description and leading are not controls of their own.
    expect(within(row as HTMLElement).queryAllByRole('link')).toHaveLength(0);
  });

  it('clicking a trailing button calls its handler and NOT onOpen', () => {
    const onOpen = vi.fn();
    const onRemove = vi.fn();
    const onToggle = vi.fn();
    render(
      <List label="L">
        <ListRow
          title="GitHub"
          onOpen={onOpen}
          trailing={
            <>
              <input type="checkbox" role="switch" aria-label="Use GitHub" onChange={onToggle} />
              <IconButton label="Remove GitHub" icon={Trash2} onClick={onRemove} />
            </>
          }
        />
      </List>,
    );
    const remove = screen.getByRole('button', { name: 'Remove GitHub' });
    fireEvent.click(remove);
    fireEvent.keyDown(remove, { key: 'Enter' });
    fireEvent.keyUp(remove, { key: ' ' });
    expect(onRemove).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('switch', { name: 'Use GitHub' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
    // Trailing sits above the stretched layer, so pointer hits reach it in a real browser.
    const trailing = remove.closest('[data-part="trailing"]');
    expect(classes(trailing)).toEqual(expect.arrayContaining(['ax-relative', 'ax-z-10']));
    // ...and that z-index stays inside the row: the row box is its own stacking context, so a sticky header or overlay
    // elsewhere on the page still paints over trailing (elementFromPoint proof in stories.spec.ts).
    expect(classes(remove.closest('li > div'))).toEqual(expect.arrayContaining(['ax-relative', 'ax-isolate']));
    expect(css).toMatch(/\.ax-isolate \{\s*isolation: isolate\s*\}/);
    // Exactly one primary action: the trailing controls are siblings of the title, never inside it.
    expect(screen.getByRole('button', { name: 'GitHub' }).contains(remove)).toBe(false);
  });

  // Where the controls land at each width needs layout: 'controls that leave the name no room' in stories.spec.ts.
  it('trailing may wrap under the words, and stays after them and before the toggle in the document', () => {
    const { container } = render(
      <List label="L">
        <ListRow
          title="GitHub"
          leading={<span>G</span>}
          meta="3 tools"
          trailing={<button type="button">Unlink</button>}
          expandable={{ content: 'Details' }}
        />
      </List>,
    );
    const trailing = container.querySelector('[data-part="trailing"]')!;
    // The leading part and the words are one item of the line, so they stay level when the controls go under them.
    const head = trailing.previousElementSibling!;
    expect(head.contains(screen.getByRole('button', { name: 'GitHub' }))).toBe(true);
    expect(head.contains(screen.getByText('G'))).toBe(true);
    expect(classes(head)).toEqual(expect.arrayContaining(['ax-basis-row-led', 'ax-min-w-row-led', 'ax-grow']));
    expect(classes(head)).not.toContain('ax-basis-row-words');
    expect(classes(head.parentElement)).toEqual(expect.arrayContaining(['ax-flex-wrap', 'ax-justify-end', 'ax-min-w-none']));
    expect(css).toMatch(/\.ax-basis-row-words \{\s*flex-basis: 173px\s*\}/);
    expect(css).toMatch(/\.ax-basis-row-led \{\s*flex-basis: 221px\s*\}/);
    // Too wide even for a line of their own, the controls wrap among themselves instead of pushing the row wide.
    expect(classes(trailing)).toContain('ax-flex-wrap');
    expect(classes(trailing)).not.toContain('ax-shrink-0');
    // The chevron keeps its place at the end of the row, outside the part that wraps.
    const chevron = container.querySelector('[data-part="indicator"]')!;
    expect(head.parentElement!.contains(chevron)).toBe(false);
    expect(trailing.compareDocumentPosition(chevron) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keyboard: Tab order is title button then trailing controls; Enter on the title opens', () => {
    const onOpen = vi.fn();
    const { container } = render(
      <List label="L">
        <ListRow
          title="GitHub"
          onOpen={onOpen}
          trailing={<IconButton label="Remove GitHub" icon={Trash2} />}
          expandable={{ label: 'Show details for GitHub', content: 'Details' }}
        />
      </List>,
    );
    expect(container.querySelector('[tabindex]:not([tabindex="0"]):not([tabindex="-1"])')).toBeNull();
    expect(tabOrder(container).map((el) => el.getAttribute('aria-label') ?? el.textContent)).toEqual([
      'GitHub',
      'Remove GitHub',
      'Show details for GitHub',
    ]);
    // Enter/Space come from the native <button>; jsdom doesn't synthesize the click, so the press is a click here
    // and the real key press is in stories-test/stories.spec.ts.
    const title = screen.getByRole('button', { name: 'GitHub' });
    title.focus();
    expect(document.activeElement).toBe(title);
    fireEvent.click(title);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('href renders a link named by the title', () => {
    render(
      <List label="L">
        <ListRow title="Weekly report" href="/tasks/42" trailing={<IconButton label="Remove Weekly report" icon={Trash2} />} />
      </List>,
    );
    const link = screen.getByRole('link', { name: 'Weekly report' });
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('/tasks/42');
    expect(classes(link)).toEqual(expect.arrayContaining(['after:ax-absolute', 'after:ax-inset-none', 'after:ax-content-empty']));
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Remove Weekly report']);
  });

  it('href + onNavigate: a plain click calls onNavigate with the real event; ListRow never prevents the default', () => {
    const seen: Array<{ meta: boolean; prevented: boolean; target: EventTarget }> = [];
    // routeLinkProps-style caller: route in-app on a plain click, let modifier clicks reach the browser.
    const onNavigate = vi.fn((e: MouseEvent<HTMLAnchorElement>) => {
      seen.push({ meta: e.metaKey, prevented: e.defaultPrevented, target: e.currentTarget });
      if (!e.metaKey) e.preventDefault();
    });
    render(
      <List label="L">
        {/* A hash href: jsdom implements only hash navigation, and the meta-click is deliberately not prevented. */}
        <ListRow title="Weekly report" href="#/tasks/42" onNavigate={onNavigate} />
      </List>,
    );
    const link = screen.getByRole('link', { name: 'Weekly report' });
    // fireEvent returns false when the default was prevented.
    expect(fireEvent.click(link)).toBe(false);
    expect(fireEvent.click(link, { metaKey: true })).toBe(true);
    expect(onNavigate).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([
      { meta: false, prevented: false, target: link },
      { meta: true, prevented: false, target: link },
    ]);
  });

  it('href without onNavigate leaves the click alone (plain link)', () => {
    render(
      <List label="L">
        <ListRow title="Docs" href="#docs" />
      </List>,
    );
    expect(fireEvent.click(screen.getByRole('link', { name: 'Docs' }))).toBe(true);
  });

  // The row above it is highlighted or outlined, so what opens under it needs room from that edge.
  it.each(['comfortable', 'compact'] as const)('what opens under a %s row starts 8px below it', (density) => {
    render(
      <List label="Runs" density={density}>
        <ListRow title="Last run" expandable={{ content: 'Details', defaultOpen: true }} />
      </List>,
    );
    expect(classes(screen.getByText('Details'))).toContain('ax-pt-sm');
  });

  // Expand-only rows behave like a disclosure: the title is the one toggle, stretched over the row (row-body click in
  // stories.spec.ts), and the chevron is a decorative indicator, not a second Tab stop.
  it('expand-only: the title is the toggle (aria-expanded, aria-controls) and shows content below the row', () => {
    const { container } = render(
      <List label="L">
        <ListRow title="About" meta="Created today" expandable={{ content: <p>Full details</p> }} />
        <ListRow title="Next" />
      </List>,
    );
    expect(screen.getAllByRole('button')).toHaveLength(1);
    const toggle = screen.getByRole('button', { name: 'About' });
    expect(toggle.getAttribute('title')).toBe('About');
    expect(classes(toggle)).toEqual(expect.arrayContaining(['after:ax-absolute', 'after:ax-inset-none', 'after:ax-content-empty']));
    const indicator = container.querySelector('[data-part="indicator"]');
    expect(indicator?.getAttribute('aria-hidden')).toBe('true');
    expect(indicator?.closest('button')).toBeNull();
    expect(tabOrder(container)).toEqual([toggle]);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Full details')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const content = screen.getByText('Full details');
    expect(toggle.closest('li')?.contains(content)).toBe(true);
    // Below the row, not inside it (so the stretched layer can't cover it).
    expect(content.closest('li > div')).not.toBe(toggle.closest('li > div'));
    const controls = toggle.getAttribute('aria-controls');
    expect(controls && document.getElementById(controls)?.contains(content)).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Full details')).toBeNull();
  });

  it('openable + expandable: the title opens, a separate chevron button named by label expands', () => {
    const onOpen = vi.fn();
    render(
      <List label="L">
        <ListRow title="Instructions" onOpen={onOpen} expandable={{ label: 'Show details for Instructions', content: 'Every Monday' }} />
      </List>,
    );
    const toggle = screen.getByRole('button', { name: 'Show details for Instructions' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.closest('li > div > *')?.className).toContain('ax-z-10');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Every Monday')).toBeTruthy();
    expect(onOpen).not.toHaveBeenCalled();
    const title = screen.getByRole('button', { name: 'Instructions' });
    expect(title.hasAttribute('aria-expanded')).toBe(false);
    fireEvent.click(title);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('expandable defaultOpen starts open', () => {
    render(
      <List label="L">
        <ListRow title="About" expandable={{ content: 'Open now', defaultOpen: true }} />
        <ListRow title="Link" href="/x" expandable={{ label: 'Show details for Link', content: 'Also open', defaultOpen: true }} />
      </List>,
    );
    expect(screen.getByRole('button', { name: 'About' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Open now')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show details for Link' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Also open')).toBeTruthy();
  });

  it('long title has truncation class and title attribute', () => {
    const { container } = render(
      <List label="L">
        <ListRow title={LONG} meta={`Edited by ${LONG}`} description={`${LONG}. ${LONG}. ${LONG}.`} onOpen={() => {}} />
        <ListRow title={LONG} />
      </List>,
    );
    const button = screen.getByRole('button', { name: LONG });
    expect(button.getAttribute('title')).toBe(LONG);
    expect(classes(button)).toContain('ax-truncate');
    const [, plainLi] = screen.getAllByRole('listitem');
    // A plain-text title wraps instead (C): the whole 80 characters stay visible.
    const plain = within(plainLi!).getByText(LONG);
    expect(classes(plain)).toEqual(expect.arrayContaining(['ax-break-words', 'ax-min-w-none']));
    expect(classes(plain)).not.toContain('ax-truncate');
    // The text column can shrink below its content width (flex items default to min-width:auto).
    const column = button.parentElement;
    expect(classes(column)).toEqual(expect.arrayContaining(['ax-min-w-none', 'ax-flex-1']));
    expect(classes(container.querySelector('[data-part="meta"]'))).toContain('ax-truncate');
    expect(classes(container.querySelector('[data-part="description"]'))).toEqual(
      expect.arrayContaining(['ax-line-clamp-2', 'ax-break-words']),
    );
  });

  // Hidden words are positioned, so they're cut only by a box they hang off. The layer that takes the row's clicks is
  // raised over that box. The browser checks measure the page's width and click the line.
  it('hidden words under the title hang off the line that is cut, which stays under the click layer', () => {
    render(
      <List label="L">
        <ListRow title="Launch" meta={<Text role="meta" spoken="Checked Wed 5:00 AM">Checked Wed</Text>} onOpen={() => {}} />
      </List>,
    );
    const line = screen.getByText('Checked Wed 5:00 AM').closest('[data-part="meta"]');
    expect(classes(line)).toEqual(expect.arrayContaining(['ax-relative', 'ax-truncate']));
    expect(classes(screen.getByRole('button', { name: 'Launch' }))).toContain('after:ax-z-10');
  });

  it('SSR', () => {
    const html = renderToString(
      <List label="Everything" density="compact">
        <ListRow title="Plain" meta="meta" description="desc" leading={<span>L</span>} />
        <ListRow title="Opens" onOpen={() => {}} trailing={<IconButton label="Remove Opens" icon={Trash2} />} />
        <ListRow title="Link" href="/x" />
        <ListRow title="Expands" expandable={{ content: 'More', defaultOpen: true }} />
      </List>,
    );
    expect(html).toContain('<ul');
    expect(html).toContain('aria-label="Everything"');
    expect(html.match(/<li[\s>]/g)).toHaveLength(4);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('More');
    expect(html).not.toContain('style=');
  });
});

describe('ListRow onOpen event and below slot', () => {
  it('onOpen receives the click event; currentTarget is the title button', () => {
    let seen: EventTarget | null = null;
    const onOpen = vi.fn((event: MouseEvent<HTMLButtonElement>) => {
      seen = event.currentTarget;
    });
    render(
      <List label="X">
        <ListRow title="GitHub" onOpen={onOpen} />
      </List>,
    );
    const button = screen.getByRole('button', { name: 'GitHub' });
    fireEvent.click(button);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(seen).toBe(button);
  });

  it('below renders in the same li, one listitem per row, and its controls never fire onOpen', () => {
    const onOpen = vi.fn();
    const onRetry = vi.fn();
    render(
      <List label="X">
        <ListRow title="A" onOpen={onOpen} below={<button type="button" onClick={onRetry}>Try again</button>} />
        <ListRow title="B" />
      </List>,
    );
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(within(items[1]!).queryByRole('button')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('below keeps off the edge of a row that lights up, and only of one', () => {
    render(
      <List label="L">
        <ListRow title="A" onOpen={() => {}} below={<p>under a</p>} />
        <ListRow title="B" href="/b" below={<p>under b</p>} />
        <ListRow title="C" expandable={{ content: 'c' }} below={<p>under c</p>} />
        <ListRow title="D" below={<p>under d</p>} />
      </List>,
    );
    const room = ['a', 'b', 'c', 'd'].map((x) => classes(screen.getByText(`under ${x}`).parentElement).includes('filled:ax-pt-xs'));
    expect(room).toEqual([true, true, true, false]);
  });

  it('a row whose below is nothing adds no box for it', () => {
    render(
      <List label="L">
        <ListRow title="A" below={null} />
      </List>,
    );
    expect(screen.getByRole('listitem').children).toHaveLength(1);
  });

  it('below sits after the row box inside the li, so the divider (between li) never splits them', () => {
    render(
      <List label="X">
        <ListRow title="A" below={<p>detail</p>} />
        <ListRow title="B" />
      </List>,
    );
    const li = screen.getAllByRole('listitem')[0]!;
    expect(li.lastElementChild?.textContent).toBe('detail');
    expect(li.children).toHaveLength(2);
  });
});
