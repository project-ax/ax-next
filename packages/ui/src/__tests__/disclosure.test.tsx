// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { Disclosure, Text } from '../index.js';

afterEach(cleanup);

// A Disclosure's summary carries a tool's and a model's words (the chat's activity steps), so it must stay a text node:
// never markup, never an attribute.
const HOSTILE = '<img src=x onerror=alert(1)> [x](javascript:alert(1)) **bold** &lt;b&gt;';

const classesOf = (el: Element): string[] => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

function renderCommands() {
  return render(
    <Disclosure summary={<Text inline>Ran 2 commands</Text>}>
      <p>ls -la</p>
    </Disclosure>,
  );
}

const summaryButton = (): HTMLElement => screen.getByRole('button', { name: 'Ran 2 commands' });

describe('Disclosure', () => {
  it('starts closed, with nothing inside rendered', () => {
    renderCommands();
    expect(summaryButton().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('ls -la')).toBeNull();
  });

  it('opens and closes on click, and aria-controls names what it opened', () => {
    renderCommands();
    const button = summaryButton();
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const controls = button.getAttribute('aria-controls');
    expect(controls).toBeTruthy();
    expect(document.getElementById(controls!)?.contains(screen.getByText('ls -la'))).toBe(true);
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('ls -la')).toBeNull();
  });

  it('swaps a decorative chevron: right when closed, down when open', () => {
    renderCommands();
    const button = summaryButton();
    // After the summary: the button's last element.
    const chevron = (): Element => button.lastElementChild!;
    expect(chevron().tagName.toLowerCase()).toBe('svg');
    expect(chevron().getAttribute('aria-hidden')).toBe('true');
    expect(chevron().getAttribute('focusable')).toBe('false');
    expect(classesOf(chevron())).toContain('lucide-chevron-right');
    fireEvent.click(button);
    expect(chevron().getAttribute('aria-hidden')).toBe('true');
    expect(classesOf(chevron())).toContain('lucide-chevron-down');
    expect(classesOf(chevron())).not.toContain('lucide-chevron-right');
  });

  // A summary is a ReactNode: an element (as the callers pass it) or a bare string. Neither may reach an attribute.
  it.each([
    ['an element', <Text inline>{HOSTILE}</Text>],
    ['a bare string', HOSTILE],
  ] as const)('draws a hostile summary (%s) as text, and builds no attribute from it', (_kind, summary) => {
    const { container } = render(
      <Disclosure summary={summary}>
        <p>inside</p>
      </Disclosure>,
    );
    const button = screen.getByRole('button');
    expect(button.textContent).toBe(HOSTILE);
    expect(container.querySelector('img, a, b, strong, script')).toBeNull();
    expect(button.hasAttribute('title')).toBe(false);
    expect(button.hasAttribute('aria-label')).toBe(false);
    // Nowhere in the disclosure, closed or open: no attribute anywhere holds any of the summary.
    const attributesHoldingIt = (): string[] =>
      [...container.querySelectorAll('*')].flatMap((el) =>
        el.getAttributeNames().filter((name) => (el.getAttribute(name) ?? '').includes('alert(1)')).map((name) => `${el.tagName} ${name}`),
      );
    expect(attributesHoldingIt()).toEqual([]);
    fireEvent.click(button);
    expect(screen.getByText('inside')).toBeTruthy();
    expect(attributesHoldingIt()).toEqual([]);
  });

  it('wraps a long summary instead of cutting it', () => {
    renderCommands();
    const button = summaryButton();
    expect(classesOf(button)).toContain('ax-break-anywhere');
    expect(classesOf(button).filter((c) => /^ax-(truncate|line-clamp|overflow-hidden)/.test(c))).toEqual([]);
  });

  it('is a 44px touch target below md, with the outline focus ring', () => {
    renderCommands();
    expect(classesOf(summaryButton())).toEqual(
      expect.arrayContaining(['ax-min-h-touch', 'md:ax-min-h-none', 'focus-visible:ax-outline', 'focus-visible:ax-outline-line-ring']),
    );
  });

  it('hands the summary button to summaryRef', () => {
    const ref = createRef<HTMLButtonElement>();
    render(
      <Disclosure summary={<Text inline>Ran 2 commands</Text>} summaryRef={ref}>
        <p>ls -la</p>
      </Disclosure>,
    );
    expect(ref.current).toBe(summaryButton());
  });
});
