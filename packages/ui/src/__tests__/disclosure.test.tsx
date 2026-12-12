// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef, useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Disclosure, Section, Text } from '../index.js';

afterEach(cleanup);

// A Disclosure's summary carries a tool's and a model's words (the chat's activity steps), so it must stay a text node:
// never markup, never an attribute.
const HOSTILE = '<img src=x onerror=alert(1)> [x](javascript:alert(1)) **bold** &lt;b&gt;';

const classesOf = (el: Element): string[] => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

// Every attribute under root whose value holds needle, as "TAG name".
const attributesHolding = (root: Element, needle: string): string[] =>
  [...root.querySelectorAll('*')].flatMap((el) =>
    el.getAttributeNames().filter((name) => (el.getAttribute(name) ?? '').includes(needle)).map((name) => `${el.tagName} ${name}`),
  );

// A caller that holds the state, as TasksPage does: "Show 2 paused" opens the toggle and lands focus on its summary.
function PausedTasks() {
  const [open, setOpen] = useState(false);
  const summaryRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          summaryRef.current?.focus();
        }}
      >
        Show 2 paused
      </button>
      <Disclosure summary={<Text inline>Paused</Text>} open={open} onOpenChange={setOpen} summaryRef={summaryRef}>
        <p>Weekly digest</p>
      </Disclosure>
    </>
  );
}

// A caller that holds the state and gives a note, as LearnedInChat does: its "Memory is paused" is a live region.
function PausedMemory() {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure
      summary={<Text inline>Learned in this chat</Text>}
      note={<p role="status">Memory is paused</p>}
      open={open}
      onOpenChange={setOpen}
    >
      <p>inside</p>
    </Disclosure>
  );
}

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
    expect(attributesHolding(container, 'alert(1)')).toEqual([]);
    fireEvent.click(button);
    expect(screen.getByText('inside')).toBeTruthy();
    expect(attributesHolding(container, 'alert(1)')).toEqual([]);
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

  // A caller that holds the state (ModelCatalogPane holds a provider open while filtering): the prop decides, and a click
  // only asks for the other state. The chevron follows the prop too.
  it('controlled: open follows the prop, and a click only asks', () => {
    const onOpenChange = vi.fn();
    const view = (open: boolean) => (
      <Disclosure summary={<Text inline>Ran 2 commands</Text>} open={open} onOpenChange={onOpenChange}>
        <p>ls -la</p>
      </Disclosure>
    );
    const { rerender } = render(view(false));
    const button = summaryButton();
    const chevron = (): Element => button.lastElementChild!;
    fireEvent.click(button);
    expect(onOpenChange.mock.calls).toEqual([[true]]);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('ls -la')).toBeNull();
    expect(classesOf(chevron())).toContain('lucide-chevron-right');

    rerender(view(true));
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('ls -la')).toBeTruthy();
    expect(classesOf(chevron())).toContain('lucide-chevron-down');
    fireEvent.click(button);
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('ls -la')).toBeTruthy();

    // Closed from elsewhere (the filter cleared), and opened again the same way.
    rerender(view(false));
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('ls -la')).toBeNull();
    expect(classesOf(chevron())).toContain('lucide-chevron-right');
    rerender(view(true));
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('ls -la')).toBeTruthy();
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
  });

  it('controlled: opened from elsewhere with focus on the summary, then closed and opened again', () => {
    render(<PausedTasks />);
    const toggle = screen.getByRole('button', { name: 'Paused' });
    const show = screen.getByRole('button', { name: 'Show 2 paused' });
    const isOpen = (): boolean => {
      const expanded = toggle.getAttribute('aria-expanded') === 'true';
      expect(screen.queryByText('Weekly digest') !== null).toBe(expanded);
      return expanded;
    };
    expect(isOpen()).toBe(false);
    fireEvent.click(show);
    expect(isOpen()).toBe(true);
    expect(document.activeElement).toBe(toggle);
    // From its own summary: closed, and open again.
    fireEvent.click(toggle);
    expect(isOpen()).toBe(false);
    fireEvent.click(toggle);
    expect(isOpen()).toBe(true);
    // And closed once more, then opened from elsewhere again.
    fireEvent.click(toggle);
    expect(isOpen()).toBe(false);
    fireEvent.click(show);
    expect(isOpen()).toBe(true);
  });

  // The WAI-ARIA accordion's header: the button inside a heading, as ConnectorsTab's "Granted by you" is (an h3 under the
  // settings section's h2). The note and the content are outside the heading, so neither joins its name.
  it('heading: the summary button sits in a heading at the level a Heading there gets', () => {
    const { unmount } = render(
      <Section title="Connectors">
        <Disclosure heading summary="Granted by you" note={<p>2 grants</p>}>
          <p>inside</p>
        </Disclosure>
      </Section>,
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Connectors' })).toBeTruthy();
    const heading = screen.getByRole('heading', { level: 3, name: 'Granted by you' });
    const button = screen.getByRole('button', { name: 'Granted by you' });
    expect(heading.contains(button)).toBe(true);
    expect(heading.contains(screen.getByText('2 grants'))).toBe(false);
    fireEvent.click(button);
    expect(heading.contains(screen.getByText('inside'))).toBe(false);
    expect(screen.getByRole('heading', { level: 3, name: 'Granted by you' })).toBe(heading);
    unmount();

    render(
      <Disclosure heading summary="Granted by you">
        <p>inside</p>
      </Disclosure>,
    );
    expect(
      screen.getByRole('heading', { level: 2, name: 'Granted by you' }).contains(screen.getByRole('button', { name: 'Granted by you' })),
    ).toBe(true);
  });

  it('without heading, there is no heading', () => {
    renderCommands();
    expect(screen.queryByRole('heading')).toBeNull();
  });

  // LearnedInChat's "Memory is paused" sits between its toggle and its memories and shows while closed. It is the
  // caller's live region: drawn as given, so it stays a status, outside the button (not part of its name) and outside
  // the content box (which is hidden while closed).
  it('note: shown open or closed, after the summary and before the content, outside the button', () => {
    render(
      <Disclosure summary={<Text inline>Learned in this chat</Text>} note={<p role="status">Memory is paused</p>}>
        <p>inside</p>
      </Disclosure>,
    );
    const button = screen.getByRole('button', { name: 'Learned in this chat' });
    const box = document.getElementById(button.getAttribute('aria-controls')!)!;
    const follows = (a: Node, b: Node): boolean => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    const status = (): HTMLElement => screen.getByRole('status');

    expect(status().textContent).toBe('Memory is paused');
    expect(button.contains(status())).toBe(false);
    expect(box.contains(status())).toBe(false);
    expect(follows(button, status())).toBe(true);
    expect(follows(status(), box)).toBe(true);

    fireEvent.click(button);
    const content = screen.getByText('inside');
    expect(status().textContent).toBe('Memory is paused');
    expect(button.contains(status())).toBe(false);
    expect(box.contains(status())).toBe(false);
    expect(follows(button, status())).toBe(true);
    expect(follows(status(), content)).toBe(true);

    fireEvent.click(button);
    expect(screen.queryByText('inside')).toBeNull();
    expect(status().textContent).toBe('Memory is paused');
  });

  // The note is the caller's node, so a toggle must not remount it. LearnedInChat's is a live region, and one that is put
  // back in the document can be read out again, or miss its next change. Checked both ways, since LearnedInChat holds
  // its state: a remount keyed on the `open` prop alone passes the uncontrolled case.
  it.each([
    [
      'it holds its own state',
      () => (
        <Disclosure summary={<Text inline>Learned in this chat</Text>} note={<p role="status">Memory is paused</p>}>
          <p>inside</p>
        </Disclosure>
      ),
    ],
    ['the caller holds it', () => <PausedMemory />],
  ] as const)('note: the same node open and closed, never remounted (%s)', (_kind, view) => {
    render(view());
    const button = screen.getByRole('button', { name: 'Learned in this chat' });
    const note = screen.getByRole('status');
    for (const expanded of ['true', 'false', 'true', 'false']) {
      fireEvent.click(button);
      expect(button.getAttribute('aria-expanded')).toBe(expanded);
      expect(screen.getByRole('status')).toBe(note);
    }
  });

  it.each([
    ['an element', <p role="status">{HOSTILE}</p>],
    ['a bare string', HOSTILE],
  ] as const)('a hostile note (%s) stays text', (_kind, note) => {
    const { container } = render(
      <Disclosure summary={<Text inline>Learned in this chat</Text>} note={note}>
        <p>inside</p>
      </Disclosure>,
    );
    const button = screen.getByRole('button', { name: 'Learned in this chat' });
    const check = (): void => {
      // Drawn word for word, and nothing built from it: no element, no attribute.
      expect(container.textContent).toContain(HOSTILE);
      expect(container.querySelector('img, a, b, strong, script')).toBeNull();
      expect(attributesHolding(container, 'onerror')).toEqual([]);
    };
    check();
    fireEvent.click(button);
    expect(screen.getByText('inside')).toBeTruthy();
    check();
  });
});
