// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodeBlock, type CodeLine } from '../index.js';

afterEach(cleanup);

// CodeBlock is how untrusted code-shaped text reaches the screen: a held tool call's input in an approval, an agent's
// file or artifact text, an untrusted bundle's diff. Each `it` pins one guarantee its callers rely on.

const HOSTILE = '<img src=x onerror=alert(1)>\n<script>alert(1)</script>\n[x](javascript:alert(1))\n&lt;b&gt; **bold**';

function preOf(container: HTMLElement): HTMLPreElement {
  const pre = container.querySelector('pre');
  if (pre === null) throw new Error('no pre');
  return pre;
}
const classesOf = (el: Element): string[] => el.className.split(/\s+/).filter(Boolean);

describe('CodeBlock: untrusted text', () => {
  it('draws hostile text as one text node', () => {
    const { container } = render(<CodeBlock text={HOSTILE} />);
    const pre = preOf(container);
    expect(pre.childNodes.length).toBe(1);
    expect(pre.firstChild!.nodeType).toBe(Node.TEXT_NODE);
    expect(pre.textContent).toBe(HOSTILE);
    expect(container.querySelector('img, script, a, b, strong')).toBeNull();
    expect(pre.getAttribute('dir')).toBe('ltr');
    // Never an attribute either: no title or label is built from the text.
    for (const name of pre.getAttributeNames()) expect(pre.getAttribute(name), name).not.toContain('alert');
  });

  it('draws hostile diff lines as text nodes, one per line', () => {
    const lines = HOSTILE.split('\n').map((text): CodeLine => ({ text }));
    const { container } = render(<CodeBlock lines={lines} />);
    const pre = preOf(container);
    expect(container.querySelector('img, script, a, b, strong')).toBeNull();
    const spans = [...pre.querySelectorAll('span')];
    expect(spans.map((s) => s.textContent)).toEqual(lines.map((l) => `  ${l.text}`));
    for (const span of spans) {
      expect(span.childNodes.length).toBe(1);
      expect(span.firstChild!.nodeType).toBe(Node.TEXT_NODE);
      for (const name of span.getAttributeNames()) expect(span.getAttribute(name), name).not.toContain('alert');
    }
    expect(pre.getAttribute('dir')).toBe('ltr');
  });

  it('keeps every character of a long input', () => {
    // About what the server lets through (`wireRequest`): 40 lines, about 2,000 characters, with the spacing kept.
    const input = Array.from({ length: 40 }, (_, i) => `${String(i + 1).padStart(2, '0')}  ${'x'.repeat(45)} `).join('\n');
    expect(input.length).toBeGreaterThan(1_950);
    const { container } = render(<CodeBlock text={input} bounded />);
    const pre = preOf(container);
    expect(pre.textContent).toBe(input);
    // Spaces and line breaks stay as written, and a long run wraps inside the box instead of scrolling it sideways.
    expect(classesOf(pre)).toEqual(expect.arrayContaining(['ax-whitespace-pre-wrap', 'ax-break-anywhere']));
    expect(classesOf(pre)).not.toContain('ax-overflow-x-auto');
  });

  it('keeps every line of a long diff', () => {
    const lines = Array.from({ length: 600 }, (_, i): CodeLine => ({ text: `row ${i + 1}`, ...(i % 3 === 0 ? { change: 'added' as const } : {}) }));
    const { container } = render(<CodeBlock lines={lines} bounded />);
    const spans = [...preOf(container).querySelectorAll('[data-line]')];
    expect(spans).toHaveLength(600);
    expect(spans.at(-1)!.textContent).toBe('  row 600');
  });
});

// The request block shows the whole input it was sent (TASK-1046's requestShownInFull assumes it): a bounded block caps
// its height and scrolls; nothing in it ever clips, truncates or clamps.
describe('CodeBlock: bounded', () => {
  const CLIPS = /^ax-(?:overflow(?:-[xy])?-(?:hidden|clip)|truncate|line-clamp(?:-.+)?|text-ellipsis|text-clip)$/;
  const LINES: CodeLine[] = [{ text: 'a', change: 'removed' }, { text: 'b', change: 'added' }, { text: 'c' }];

  it('a bounded block scrolls and never clips', () => {
    for (const block of [<CodeBlock key="text" text={'one\ntwo'} bounded />, <CodeBlock key="lines" lines={LINES} bounded />]) {
      const { container, unmount } = render(block);
      const pre = preOf(container);
      expect(classesOf(pre)).toEqual(expect.arrayContaining(['ax-max-h-code', 'ax-overflow-y-auto']));
      for (const el of [pre, ...pre.querySelectorAll('*')]) {
        for (const cls of classesOf(el)) expect(cls, el.tagName).not.toMatch(CLIPS);
      }
      unmount();
    }
    for (const block of [<CodeBlock key="text" text={'one\ntwo'} />, <CodeBlock key="lines" lines={LINES} />]) {
      const { container, unmount } = render(block);
      const pre = preOf(container);
      expect(classesOf(pre)).not.toContain('ax-overflow-y-auto');
      expect(classesOf(pre).filter((c) => c.startsWith('ax-max-h-'))).toEqual([]);
      for (const el of [pre, ...pre.querySelectorAll('*')]) {
        for (const cls of classesOf(el)) expect(cls, el.tagName).not.toMatch(CLIPS);
      }
      unmount();
    }
  });
});

describe('CodeBlock: diff lines', () => {
  it('marks each diff line in words, not only colour', () => {
    const { container } = render(<CodeBlock lines={[{ text: 'a', change: 'removed' }, { text: 'b', change: 'added' }, { text: '' }]} />);
    const pre = preOf(container);
    const spans = [...pre.querySelectorAll('span')];
    expect(spans.map((s) => s.getAttribute('data-line'))).toEqual(['removed', 'added', 'same']);
    expect(spans.map((s) => s.textContent)).toEqual(['- a', '+ b', '  ']);
    // Nothing but the three lines: no separator text between them, no wrapper.
    expect([...pre.childNodes].map((n) => n.nodeName)).toEqual(['SPAN', 'SPAN', 'SPAN']);
  });
});

// A bounded block that overflows is one Tab stop, so a keyboard can scroll it (axe, scrollable-region-focusable). One
// that fits adds no Tab stop, and an unbounded block never does: a long Today queue gains no Tab stop per request.
describe('CodeBlock: the keyboard', () => {
  const observers: { callback: ResizeObserverCallback; observer: ResizeObserver }[] = [];
  let scrollHeight = 320;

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
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => scrollHeight });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 320 });
  }
  function resize() {
    act(() => {
      for (const { callback, observer } of observers) callback([], observer);
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    observers.length = 0;
    scrollHeight = 320;
  });

  const LONG = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n');

  it('is a Tab stop only while a bounded block overflows', () => {
    fakeLayout();
    scrollHeight = 400;
    const overflowing = preOf(render(<CodeBlock text={LONG} bounded />).container);
    expect(overflowing.getAttribute('tabindex')).toBe('0');
    // The focus ring is on the box.
    expect(overflowing.className).toContain('focus-visible:ax-outline');
    // It stops overflowing (the column got wider): the Tab stop goes. And comes back when it overflows again.
    scrollHeight = 320;
    resize();
    expect(overflowing.hasAttribute('tabindex')).toBe(false);
    scrollHeight = 400;
    resize();
    expect(overflowing.getAttribute('tabindex')).toBe('0');
    cleanup();

    scrollHeight = 320;
    expect(preOf(render(<CodeBlock text={LONG} bounded />).container).hasAttribute('tabindex')).toBe(false);
    cleanup();

    // Unbounded, it never scrolls inside itself, so it is never a Tab stop, whatever the layout reports.
    scrollHeight = 400;
    const unbounded = [
      preOf(render(<CodeBlock text={LONG} />).container),
      preOf(render(<CodeBlock lines={[{ text: 'a' }]} />).container),
    ];
    resize();
    for (const pre of unbounded) expect(pre.hasAttribute('tabindex')).toBe(false);
  });

  it('is no Tab stop with the real jsdom layout (no ResizeObserver, nothing measured)', () => {
    const { container } = render(
      <>
        <CodeBlock text={LONG} bounded />
        <CodeBlock lines={[{ text: 'a' }]} bounded />
        <CodeBlock text={LONG} />
      </>,
    );
    for (const pre of container.querySelectorAll('pre')) expect(pre.hasAttribute('tabindex')).toBe(false);
  });
});
