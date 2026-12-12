// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Popover, StatusBadge, Text } from '../index.js';

afterEach(cleanup);

// Radix's popper measures with ResizeObserver, which jsdom lacks.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

// A popover's summary and content carry a third party's words (a connector's name, a tool's description), so they must
// stay text nodes: never markup, never an attribute.
const HOSTILE = '<img src=x onerror=alert(1)> [x](javascript:alert(1)) **bold** &lt;b&gt;';

const classesOf = (el: Element): string[] => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

const NAME = 'What Linear says it does';

function renderLinear() {
  return render(
    <Popover summary={<Text inline>{NAME}</Text>}>
      <Text>Finds issues.</Text>
    </Popover>,
  );
}

const trigger = (): HTMLElement => screen.getByRole('button', { name: NAME });

describe('Popover', () => {
  it('closed: one button named by its summary, and nothing else rendered', () => {
    renderLinear();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    const button = trigger();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Finds issues.')).toBeNull();
  });

  it('opens on click into a dialog named by its trigger, and focus moves into it', async () => {
    const { container } = renderLinear();
    const button = trigger();
    // jsdom doesn't move focus on click: put it on the trigger first, where a keyboard or pointer user's focus is.
    button.focus();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: NAME });
    expect(button.id).not.toBe('');
    expect(dialog.getAttribute('aria-labelledby')).toBe(button.id);
    expect(button.getAttribute('aria-controls')).toBe(dialog.id);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(dialog.contains(screen.getByText('Finds issues.'))).toBe(true);
    // In a portal, not beside the trigger.
    expect(container.contains(dialog)).toBe(false);
    // Focus leaves the trigger for the dialog.
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(document.activeElement).not.toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  it('Escape closes it and puts focus back on the trigger', async () => {
    renderLinear();
    const button = trigger();
    button.focus();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: NAME });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Finds issues.')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    // Radix gives focus back from a setTimeout(0).
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('the trigger closes it again', () => {
    renderLinear();
    const button = trigger();
    fireEvent.click(button);
    expect(screen.getByRole('dialog', { name: NAME })).toBeTruthy();
    fireEvent.click(button);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Finds issues.')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('aria-label names the trigger, and so the dialog', () => {
    const label = 'Costs money — every use makes a paid request. Details.';
    render(
      <Popover
        summary={
          <StatusBadge tone="neutral" size="sm">
            Costs money
          </StatusBadge>
        }
        aria-label={label}
      >
        <Text role="meta">Every use makes a paid request.</Text>
      </Popover>,
    );
    const button = screen.getByRole('button', { name: label });
    expect(button.textContent).toBe('Costs money');
    fireEvent.click(button);
    expect(screen.getByRole('dialog', { name: label })).toBeTruthy();
  });

  // A summary is a ReactNode: an element (as the callers pass it) or a bare string. Neither, nor the content, may become
  // markup or reach an attribute.
  it.each([
    ['an element', <Text inline>{`What ${HOSTILE} says it does`}</Text>],
    ['a bare string', `What ${HOSTILE} says it does`],
  ] as const)('third-party words stay text: no element, and no attribute holds them (summary: %s)', (_kind, summary) => {
    render(
      <Popover summary={summary}>
        <Text>{HOSTILE}</Text>
      </Popover>,
    );
    const button = screen.getByRole('button');
    expect(button.textContent).toBe(`What ${HOSTILE} says it does`);
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog');
    // Drawn, word for word: without this, a dialog that drew nothing would pass every check below.
    expect(dialog.textContent).toBe(HOSTILE);
    expect(document.body.querySelector('img, a, b, strong, script')).toBeNull();
    const holding = [button, dialog, ...button.querySelectorAll('*'), ...dialog.querySelectorAll('*')].flatMap((el) =>
      el
        .getAttributeNames()
        .filter((name) => /onerror|javascript:/.test(el.getAttribute(name) ?? ''))
        .map((name) => `${el.tagName} ${name}`),
    );
    expect(holding).toEqual([]);
  });

  it('the trigger wraps instead of cutting, is a touch target below md, and shows the outline ring', () => {
    renderLinear();
    const classes = classesOf(trigger());
    expect(classes).toEqual(
      expect.arrayContaining([
        'ax-break-anywhere',
        'ax-min-h-touch',
        'md:ax-min-h-none',
        'ax-min-w-touch',
        'md:ax-min-w-none',
        'focus-visible:ax-outline',
        'focus-visible:ax-outline-line-ring',
      ]),
    );
    expect(classes.filter((c) => /^ax-(truncate|line-clamp|overflow-hidden|whitespace-nowrap)/.test(c))).toEqual([]);
  });

  // Measured in Chromium: on the button, a flex row, the underline also reaches into a badge's words, because a flex item
  // is a block box and a text decoration carries into it. Inside one span of inline content, a badge is an atomic inline
  // box, which a text decoration doesn't enter.
  it('the dotted underline sits on the summary’s one box of inline content, not on the button, so it never reaches a badge’s words', () => {
    render(
      <Popover
        summary={
          <StatusBadge tone="neutral" size="sm">
            Costs money
          </StatusBadge>
        }
        aria-label="Costs money. Details."
      >
        <Text>Every use makes a paid request.</Text>
      </Popover>,
    );
    const button = screen.getByRole('button', { name: 'Costs money. Details.' });
    expect(classesOf(button)).not.toContain('ax-underline');
    expect(button.children).toHaveLength(1);
    const box = button.firstElementChild!;
    expect(box.tagName).toBe('SPAN');
    expect(box.textContent).toBe('Costs money');
    expect(classesOf(box)).toEqual(expect.arrayContaining(['ax-underline', 'ax-decoration-dotted', 'ax-min-w-none']));
    expect(classesOf(box).filter((c) => /^ax-(flex|inline-flex|grid|inline-grid|contents)$/.test(c))).toEqual([]);
  });

  it('the dialog is capped to the screen and wraps what it holds', () => {
    renderLinear();
    fireEvent.click(trigger());
    const classes = classesOf(screen.getByRole('dialog', { name: NAME }));
    expect(classes).toEqual(expect.arrayContaining(['ax-max-w-popover', 'ax-max-h-popover', 'ax-overflow-y-auto', 'ax-break-anywhere']));
  });
});
