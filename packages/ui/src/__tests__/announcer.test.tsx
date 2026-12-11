// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Announcer } from '../index.js';

// The region itself, and nothing else: not focusable, no data-*, no label or title built from its words.
function attributeNames(el: Element) {
  return Array.from(el.attributes, (a) => a.name).sort();
}

describe('Announcer', () => {
  // The words are there from the first render: whether a mount speaks is the caller's call, not the package's.
  it('is polite by default: one span with role=status, aria-live=polite and ax-sr-only, its words one text node', () => {
    const { container } = render(<Announcer>Your agent is waiting for your answer.</Announcer>);
    expect(container.children).toHaveLength(1);
    const el = container.firstElementChild!;
    expect(el.tagName).toBe('SPAN');
    expect(el.getAttribute('role')).toBe('status');
    expect(el.getAttribute('aria-live')).toBe('polite');
    expect(el.className).toBe('ax-sr-only');
    expect(attributeNames(el)).toEqual(['aria-live', 'class', 'role']);
    expect(el.childNodes).toHaveLength(1);
    expect(el.firstChild!.nodeType).toBe(Node.TEXT_NODE);
    expect(el.firstChild!.nodeValue).toBe('Your agent is waiting for your answer.');
    expect(screen.getByRole('status')).toBe(el);
  });

  it('interrupt makes it role=alert and aria-live=assertive', () => {
    const { container, unmount } = render(<Announcer interrupt>We couldn’t save your answer.</Announcer>);
    const el = container.firstElementChild!;
    expect(el.tagName).toBe('SPAN');
    expect(el.getAttribute('role')).toBe('alert');
    expect(el.getAttribute('aria-live')).toBe('assertive');
    expect(el.className).toBe('ax-sr-only');
    expect(attributeNames(el)).toEqual(['aria-live', 'class', 'role']);
    expect(el.childNodes).toHaveLength(1);
    expect(el.firstChild!.nodeValue).toBe('We couldn’t save your answer.');
    expect(screen.getByRole('alert')).toBe(el);
    unmount();
    // interrupt={false} is the default: it waits for a pause.
    const polite = render(<Announcer interrupt={false}>Saved.</Announcer>).container.firstElementChild!;
    expect(polite.getAttribute('role')).toBe('status');
    expect(polite.getAttribute('aria-live')).toBe('polite');
  });

  // Only a change is announced, so the region must be the node that was already there when its words change.
  it('a change of words keeps the same node', () => {
    for (const interrupt of [false, true]) {
      const { container, rerender, unmount } = render(<Announcer interrupt={interrupt} />);
      const el = container.firstElementChild!;
      rerender(<Announcer interrupt={interrupt}>Approved. It goes out in 10 seconds.</Announcer>);
      expect(container.firstElementChild, `interrupt=${interrupt}`).toBe(el);
      expect(el.textContent).toBe('Approved. It goes out in 10 seconds.');
      rerender(<Announcer interrupt={interrupt}>Undone. Nothing was sent.</Announcer>);
      expect(container.firstElementChild, `interrupt=${interrupt}`).toBe(el);
      expect(el.textContent).toBe('Undone. Nothing was sent.');
      expect(el.childNodes).toHaveLength(1);
      unmount();
    }
  });

  it('mounted with no words it is still in the document, and empty', () => {
    for (const interrupt of [false, true]) {
      const shapes = [
        ['no children', <Announcer interrupt={interrupt} />],
        ['empty words', <Announcer interrupt={interrupt}>{''}</Announcer>],
      ] as const;
      for (const [shape, element] of shapes) {
        const { container, unmount } = render(element);
        const label = `interrupt=${interrupt}, ${shape}`;
        const el = container.firstElementChild;
        expect(el, label).not.toBeNull();
        expect(el!.isConnected, label).toBe(true);
        expect(el!.getAttribute('role'), label).toBe(interrupt ? 'alert' : 'status');
        expect(el!.textContent, label).toBe('');
        expect(el!.childNodes, label).toHaveLength(0);
        unmount();
      }
    }
  });

  // A receipt can carry a third-party tool's name: its words are read out as text, never parsed into elements or
  // copied into an attribute.
  it('hostile words stay text: no element is built from them, and no attribute carries them', () => {
    const hostile = '<img src=x onerror=alert(1)> [x](javascript:alert(1)) **b**';
    const { container } = render(<Announcer interrupt>{hostile}</Announcer>);
    const el = container.firstElementChild!;
    expect(el.querySelector('*')).toBeNull();
    expect(el.childNodes).toHaveLength(1);
    expect(el.firstChild!.nodeType).toBe(Node.TEXT_NODE);
    expect(el.textContent).toBe(hostile);
    expect(attributeNames(el)).toEqual(['aria-live', 'class', 'role']);
  });
});
