// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Markdown } from '../index.js';
import { HeadingLevelContext } from '../internal/heading-level.js';

afterEach(cleanup);

// Markdown renders model output and file bodies: untrusted text. Each `it` below pins one guarantee the channel-web
// renderer it replaces already had (or, where noted, one this package adds).

describe('Markdown: untrusted input', () => {
  it('renders raw HTML as text', () => {
    const { container } = render(<Markdown text={'<script>alert(1)</script> <img src=x onerror=alert(2)>'} />);
    expect(container.querySelector('script, img')).toBeNull();
    expect(container.textContent).toContain('alert(1)');
    // Inline HTML inside a paragraph stays text too, and no attribute from it reaches the DOM.
    const inline = render(<Markdown text={'Hi <img src=x onerror=alert(2)> there <b>bold</b>'} />);
    expect(inline.container.querySelector('img, b, [onerror]')).toBeNull();
    expect(inline.container.textContent).toContain('<img src=x onerror=alert(2)>');
  });

  it('blanks every link whose scheme is not on the safe list', () => {
    const hostile = [
      '[a](javascript:alert(1))',
      '[a](JaVaScRiPt:alert(1))',
      '[a](java&#x73;cript:alert(1))',
      '<javascript:alert(1)>',
      '[a](vbscript:x)',
      '[a](data:text/html,x)',
      '[a](ax://artifact/1)',
    ];
    for (const text of hostile) {
      const { container, unmount } = render(<Markdown text={text} />);
      const links = container.querySelectorAll('a');
      expect(links, text).toHaveLength(1);
      expect(links[0]!.getAttribute('href'), text).toBe('');
      unmount();
    }
  });

  it('blanks a reference-style link whose definition is hostile', () => {
    const { container } = render(<Markdown text={'[a][r]\n\n[r]: javascript:alert(1)'} />);
    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute('href')).toBe('');
    expect(links[0]!.textContent).toBe('a');
  });

  it('shows a reference-style image as its alt text and fetches nothing', () => {
    const { container } = render(<Markdown text={'![x][i]\n\n[i]: https://tracker.example/p.png'} />);
    expect(container.querySelector('img, [src]')).toBeNull();
    expect(container.textContent).toBe('x');
    expect(container.innerHTML).not.toContain('tracker.example');
  });

  it('keeps relative, fragment, mailto and https links', () => {
    for (const url of ['/docs', '#part', 'mailto:a@b.test', 'https://x.test/a?b#c', 'docs/a:b']) {
      const { container, unmount } = render(<Markdown text={`[a](${url})`} />);
      expect(container.querySelector('a')!.getAttribute('href'), url).toBe(url);
      unmount();
    }
  });

  it('opens every link in a new tab with no opener or referrer', () => {
    const { container } = render(
      <Markdown text={'[a](https://x.test "t") [b](/docs) <https://y.test> [c][r] www.z.test\n\n[r]: https://r.test'} />,
    );
    const links = Array.from(container.querySelectorAll('a'));
    expect(links).toHaveLength(5);
    for (const a of links) {
      expect(a.getAttribute('target'), a.textContent!).toBe('_blank');
      expect(a.getAttribute('rel'), a.textContent!).toBe('noopener noreferrer');
    }
    // The title survives the spread; the safe attributes are written after it.
    expect(screen.getByRole('link', { name: 'a' }).getAttribute('title')).toBe('t');
  });

  it('shows an image as its alt text and fetches nothing', () => {
    const a = render(<Markdown text="![a cat](https://tracker.example/p.png)" />);
    expect(a.container.querySelector('img, [src]')).toBeNull();
    expect(a.container.textContent).toBe('a cat');
    expect(a.container.innerHTML).not.toContain('tracker.example');
    a.unmount();
    const b = render(<Markdown text="![](https://tracker.example/p.png)" />);
    expect(b.container.querySelector('img, [src]')).toBeNull();
    expect(b.container.textContent).toBe('image');
  });

  it('hideLink removes matching links, their definitions and leftover decoration', () => {
    const { container } = render(
      <Markdown
        text={[
          'Here: [report](ax://artifact/1)',
          '📎 [file](ax://artifact/2)',
          // Emoji that are sequences, not one code point: a variation selector (U+FE0F) and a zero-width joiner (U+200D).
          '\u2B07\uFE0F [file](ax://artifact/4)',
          '\u{1F469}\u200D\u{1F4BB} [file](ax://artifact/5)',
          '[r]',
          '[r]: ax://artifact/3',
          '[keep](https://x.test)',
        ].join('\n\n')}
        hideLink={(u) => u.startsWith('ax://')}
      />,
    );
    expect(screen.queryByText('report')).toBeNull();
    expect(screen.queryByText('file')).toBeNull();
    expect(screen.queryByText('r')).toBeNull();
    expect(container.textContent).not.toContain('report');
    expect(container.textContent).not.toContain('file');
    expect(container.textContent).not.toContain('[r]');
    expect(Array.from(container.querySelectorAll('p')).some((p) => p.textContent!.trim() === '📎')).toBe(false);
    expect(container.textContent).not.toContain('📎');
    // No paragraph is left holding a variation selector or half of a joined emoji.
    expect(Array.from(container.querySelectorAll('p')).map((p) => p.textContent!.trim())).toEqual(['Here:', 'keep']);
    expect(screen.getByText('Here:')).toBeTruthy();
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]!.textContent).toBe('keep');
    expect(links[0]!.getAttribute('href')).toBe('https://x.test');
  });

  it('hideLink sees the raw URL, before the URL policy', () => {
    const seen: string[] = [];
    render(
      <Markdown
        text={'[a](ax://artifact/1) [b][d]\n\n[d]: ax://artifact/2'}
        hideLink={(u) => {
          seen.push(u);
          return false;
        }}
      />,
    );
    expect(seen).toContain('ax://artifact/1');
    expect(seen).toContain('ax://artifact/2');
    expect(seen).not.toContain('');
  });

  it('hideLink keeps prose, other links and code that only mentions a hidden link', () => {
    const { container } = render(
      <Markdown text={'Ready. [Download](ax://artifact/1) Enjoy.\n\n`[x](ax://artifact/2)`'} hideLink={(u) => u.startsWith('ax://')} />,
    );
    expect(container.textContent).toContain('Ready.');
    expect(container.textContent).toContain('Enjoy.');
    expect(container.textContent).not.toContain('Download');
    expect(container.querySelector('code')!.textContent).toBe('[x](ax://artifact/2)');
  });

  it('without hideLink, an ax:// link keeps its text and loses its href', () => {
    const { container } = render(<Markdown text="[report](ax://artifact/1)" />);
    // Testing Library gives `href=""` no link role, so query the anchor itself.
    const a = container.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('');
    expect(a.textContent).toBe('report');
    expect(container.textContent).toBe('report');
  });
});

describe('Markdown: rendering', () => {
  it('renders GFM', () => {
    const { container } = render(
      <Markdown text={'| h1 | h2 |\n| --- | --- |\n| a | b |\n\n~~gone~~\n\n- [x] done\n\na[^1]\n\n[^1]: note'} />,
    );
    const table = screen.getByRole('table');
    expect(table).toBeTruthy();
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['h1', 'h2']);
    expect(container.querySelector('del')!.textContent).toBe('gone');
    const box = screen.getByRole('checkbox') as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(true);
    const ref = container.querySelector('a[href="#user-content-fn-1"]');
    expect(ref).not.toBeNull();
    // The link has somewhere to land: the footnote's list item keeps its id.
    expect(container.querySelector('#user-content-fn-1')?.tagName).toBe('LI');
    expect(screen.getByRole('heading', { name: 'Footnotes' }).className).toBe('ax-sr-only');
  });

  it('jumps to a footnote and back on the same page, while every other link opens a new tab', () => {
    const { container } = render(<Markdown text={'a[^1] and [part](#part)\n\n[^1]: note'} />);
    const ref = container.querySelector('a[href="#user-content-fn-1"]')!;
    const back = container.querySelector('a[href="#user-content-fnref-1"]')!;
    for (const a of [ref, back]) {
      expect(a.hasAttribute('target')).toBe(false);
      expect(a.hasAttribute('rel')).toBe(false);
    }
    const part = screen.getByRole('link', { name: 'part' });
    expect(part.getAttribute('target')).toBe('_blank');
    expect(part.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('names each task-list checkbox by its item text (added: an unnamed checkbox fails axe)', () => {
    render(<Markdown text={'- [x] Book the room\n- [ ] Send **the** invite\n  - nested step'} />);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.map((b) => [b.getAttribute('aria-label'), b.checked, b.disabled])).toEqual([
      ['Book the room', true, true],
      ['Send the invite', false, true],
    ]);
  });

  it('a table has no grid; its header is medium weight', () => {
    const { container } = render(<Markdown text={'| a | b |\n|---|---|\n| 1 | 2 |'} />);
    const cls = (el: Element) => el.className.split(' ');
    for (const el of container.querySelectorAll('table, th, td')) {
      expect(cls(el).filter((c) => /^ax-border(-|$)/.test(c) && c !== 'ax-border-collapse')).toEqual([]);
    }
    for (const th of container.querySelectorAll('th')) expect(cls(th)).toContain('ax-text-body-strong');
    for (const td of container.querySelectorAll('td')) expect(cls(td)).not.toContain('ax-text-body-strong');
  });

  it('a code block has an outline only in high contrast, which drops its fill', () => {
    const { container } = render(<Markdown text={'```\nx\n```'} />);
    const cls = container.querySelector('pre')!.className.split(' ');
    expect(cls).toEqual(expect.arrayContaining(['ax-bg-muted', 'ax-border', 'ax-border-solid', 'ax-border-transparent']));
  });

  it('a quote keeps its mark and a rule its line', () => {
    const { container } = render(<Markdown text={'> said\n\n---\n\nafter'} />);
    expect(container.querySelector('blockquote')!.className).toContain('ax-border-s-2');
    expect(container.querySelector('hr')!.className).toContain('ax-border-t');
  });

  // The words of the first column start where the paragraph above does, whichever way the reply reads.
  it('the outer cells of a table pad nothing on their outer side', () => {
    const { container } = render(<Markdown text={'| a | b |\n| - | - |\n| 1 | 2 |'} />);
    const cells = [...container.querySelectorAll('th, td')];
    expect(cells).toHaveLength(4);
    for (const cell of cells) {
      expect(cell.className.split(' ')).toEqual(expect.arrayContaining(['ax-px-sm', 'first:ax-ps-none', 'last:ax-pe-none']));
    }
  });

  it('puts no style attribute on aligned table cells', () => {
    const { container } = render(<Markdown text={'| a |\n|:-:|\n| b |'} />);
    expect(container.querySelector('[style]')).toBeNull();
    expect(container.querySelector('th')!.className.split(' ')).toContain('ax-text-center');
    expect(container.querySelector('td')!.className.split(' ')).toContain('ax-text-center');
    const lr = render(<Markdown text={'| a | b | c |\n|:--|--:|---|\n| 1 | 2 | 3 |'} />);
    const cells = Array.from(lr.container.querySelectorAll('th'));
    expect(cells[0]!.className.split(' ')).toContain('ax-text-left');
    expect(cells[1]!.className.split(' ')).toContain('ax-text-right');
    expect(cells[2]!.className.split(' ')).toContain('ax-text-start');
    expect(lr.container.querySelector('[style]')).toBeNull();
  });

  it('starts headings at the surrounding level', () => {
    const { container } = render(<Markdown text={'# a\n\n## b\n\n##### c\n\n###### d'} />);
    expect(Array.from(container.querySelectorAll('h1, h2, h3, h4, h5, h6')).map((h) => [h.tagName, h.textContent])).toEqual([
      ['H2', 'a'],
      ['H3', 'b'],
      ['H6', 'c'],
      ['H6', 'd'],
    ]);
    const nested = render(
      <HeadingLevelContext.Provider value={3}>
        <Markdown text="# a" />
      </HeadingLevelContext.Provider>,
    );
    expect(nested.container.querySelector('h3')!.textContent).toBe('a');
    expect(nested.container.querySelector('h1, h2')).toBeNull();
  });

  it('wraps long words and scrolls wide blocks', () => {
    const { container } = render(<Markdown text={'```\nconst a = 1;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |'} />);
    const root = container.firstElementChild!;
    expect(root.className.split(' ')).toContain('ax-break-anywhere');
    expect(container.querySelector('pre')!.className.split(' ')).toContain('ax-overflow-x-auto');
    const wrapper = container.querySelector('table')!.parentElement!;
    expect(wrapper).not.toBe(root);
    expect(wrapper.className.split(' ')).toContain('ax-overflow-x-auto');
    // A cell keeps its words whole, so a wide table scrolls instead of breaking every word to fit.
    expect(container.querySelector('td')!.className.split(' ')).toContain('ax-break-words');
  });

  it('keeps a 300-character URL in a table cell from breaking the table', () => {
    const url = `https://example.com/${'a'.repeat(280)}`;
    const { container } = render(<Markdown text={`| link | note |\n| - | - |\n| ${url} | ok |`} />);
    const cell = container.querySelector('td')!;
    expect(cell.textContent).toBe(url);
    expect(cell.className.split(' ')).toContain('ax-break-words');
    expect(container.querySelectorAll('td')).toHaveLength(2);
    expect(container.querySelector('table')!.parentElement!.className.split(' ')).toContain('ax-overflow-x-auto');
  });

  it('keeps inline-code styling off block code', () => {
    const { container } = render(<Markdown text={'Run `ls` now.\n\n```sh\nls -la\n```'} />);
    const [inline, block] = Array.from(container.querySelectorAll('code'));
    expect(inline!.className.split(' ')).toContain('ax-bg-muted');
    expect(block!.className.split(' ')).not.toContain('ax-bg-muted');
    // The fence's language never becomes a class.
    expect(block!.className).not.toContain('language-');
  });

  it('uses flow layout so a caller can clamp lines across paragraphs', () => {
    const { container } = render(<Markdown text={'One\n\nTwo\n\n- a\n- b\n\n> quote\n\n```\ncode\n```\n\n---\n\n| a |\n| - |\n| 1 |'} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.className.split(' ')).not.toContain('ax-flex');
    expect(root.className.split(' ')).not.toContain('ax-grid');
    expect(root.className).not.toMatch(/(^|\s)ax-gap-/);
    const blocks = Array.from(root.children);
    expect(blocks.map((b) => b.tagName)).toEqual(['P', 'P', 'UL', 'BLOCKQUOTE', 'PRE', 'HR', 'DIV']);
    for (const block of blocks) {
      const cls = block.className.split(' ');
      expect(cls, block.tagName).toContain('ax-mb-md');
      expect(cls, block.tagName).toContain('last:ax-mb-none');
    }
  });

  it('reads as body text', () => {
    const { container } = render(<Markdown text={'One\n\nTwo'} />);
    const root = container.firstElementChild!.className.split(' ');
    expect(root).toContain('ax-text-body');
    expect(root).toContain('ax-text-fg');
  });

  it('does not parse again when its parent re-renders with the same text (a finished message while the next streams)', () => {
    const hideLink = vi.fn((url: string) => url.startsWith('ax://'));
    const { rerender, container } = render(<Markdown text="[a](ax://artifact/1) b" hideLink={hideLink} />);
    expect(hideLink).toHaveBeenCalledTimes(1);
    rerender(<Markdown text="[a](ax://artifact/1) b" hideLink={hideLink} />);
    expect(hideLink).toHaveBeenCalledTimes(1);
    rerender(<Markdown text="[a](ax://artifact/1) c" hideLink={hideLink} />);
    expect(hideLink).toHaveBeenCalledTimes(2);
    expect(container.textContent!.trim()).toBe('c');
  });

  it('isolates the direction of the text it renders', () => {
    const { container } = render(<Markdown text="مرحبا" />);
    expect(container.firstElementChild!.getAttribute('dir')).toBe('auto');
  });

  it('picks a direction per text block, so an Arabic paragraph in an English reply reads right to left', () => {
    const { container } = render(
      <Markdown
        text={[
          'Hello there.',
          '',
          'مرحبا بالعالم',
          '',
          '# عنوان',
          '',
          '###### h6',
          '',
          '- one',
          '1. two',
          '',
          '> quote',
          '',
          '| h |',
          '| - |',
          '| c |',
          '',
          '```',
          'مرحبا = 1',
          '```',
        ].join('\n')}
      />,
    );
    const blocks = Array.from(container.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, blockquote, th, td'));
    expect(blocks.map((b) => b.tagName).sort()).toEqual(['BLOCKQUOTE', 'H2', 'H6', 'LI', 'LI', 'P', 'P', 'P', 'TD', 'TH']);
    for (const block of blocks) expect(block.getAttribute('dir'), block.tagName).toBe('auto');
    // Code always reads left to right, whatever language its first letter is in.
    expect(container.querySelector('pre')!.getAttribute('dir')).toBe('ltr');
  });

  it('keeps an ordered list’s start number', () => {
    const { container } = render(<Markdown text={'3. three\n4. four'} />);
    expect(container.querySelector('ol')!.getAttribute('start')).toBe('3');
  });
});

// A block that can be wider than the reader's column scrolls inside itself. While it does, it is a Tab stop, so a keyboard
// can scroll it (axe, scrollable-region-focusable); while it doesn't, it isn't, so a long transcript gains no Tab stop per
// code block or table.
describe('Markdown: scrolling blocks and the keyboard', () => {
  const observers: { callback: ResizeObserverCallback; observer: ResizeObserver }[] = [];
  let scrollWidth = 100;

  function fakeLayout() {
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        observers.push({ callback, observer: this as unknown as ResizeObserver });
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => scrollWidth });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 100 });
  }
  function resize() {
    act(() => {
      for (const { callback, observer } of observers) callback([], observer);
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (HTMLElement.prototype as { scrollWidth?: number }).scrollWidth;
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    observers.length = 0;
    scrollWidth = 100;
  });

  const DOC = '```\nconst a = 1;\n```\n\n| a |\n| - |\n| 1 |';
  const scrollers = (container: HTMLElement) => [container.querySelector('pre')!, container.querySelector('table')!.parentElement!];

  it('is no Tab stop while nothing overflows', () => {
    fakeLayout();
    const { container } = render(<Markdown text={DOC} />);
    resize();
    for (const el of scrollers(container)) expect(el.hasAttribute('tabindex'), el.tagName).toBe(false);
  });

  it('is no Tab stop without a ResizeObserver (jsdom, an old browser)', () => {
    const { container } = render(<Markdown text={DOC} />);
    for (const el of scrollers(container)) expect(el.hasAttribute('tabindex'), el.tagName).toBe(false);
  });

  it('lets a keyboard reach every block that scrolls, and only while it scrolls (added: a scroller with nothing focusable in it fails axe)', () => {
    fakeLayout();
    scrollWidth = 400;
    const { container } = render(<Markdown text={DOC} />);
    for (const el of scrollers(container)) expect(el.getAttribute('tabindex'), el.tagName).toBe('0');
    // It stops overflowing (the column got wider): the Tab stop goes.
    scrollWidth = 100;
    resize();
    for (const el of scrollers(container)) expect(el.hasAttribute('tabindex'), el.tagName).toBe(false);
    // And comes back when it overflows again.
    scrollWidth = 400;
    resize();
    for (const el of scrollers(container)) expect(el.getAttribute('tabindex'), el.tagName).toBe('0');
    // The focus ring stays on the box.
    for (const el of scrollers(container)) expect(el.className, el.tagName).toContain('focus-visible:ax-outline');
  });

  // Dropping the tabindex of the focused element sends focus to <body>, so a focused block that stops overflowing (the
  // window got wider) stays a Tab stop until focus leaves it. Only the block's own focus counts: a link inside a table
  // doesn't hold its scroller's Tab stop.
  it('keeps a focused block a Tab stop until focus leaves it, so focus never falls to the page', () => {
    fakeLayout();
    scrollWidth = 400;
    const { container } = render(
      <>
        <Markdown text={'```\nconst a = 1;\n```\n\n| [docs](https://example.com/docs) |\n| - |\n| 1 |'} />
        <button type="button">Next</button>
      </>,
    );
    const [pre, table] = scrollers(container);
    const link = table!.querySelector('a')!;
    act(() => pre!.focus());
    scrollWidth = 100;
    resize();
    expect(pre!.getAttribute('tabindex')).toBe('0');
    expect(document.activeElement).toBe(pre);
    expect(table!.hasAttribute('tabindex')).toBe(false);

    act(() => link.focus());
    expect(pre!.hasAttribute('tabindex')).toBe(false);
    scrollWidth = 400;
    resize();
    scrollWidth = 100;
    resize();
    expect(table!.hasAttribute('tabindex')).toBe(false);
    expect(document.activeElement).toBe(link);
  });
});
