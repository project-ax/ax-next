// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell, ListPage, Section, SettingsPage, StatusBadge } from '../index.js';
import { navTriggerLabel } from '../internal/shell.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ListPage and SettingsPage', () => {
  it('renders the one h1 and opens the body at h2', () => {
    render(
      <ListPage title="Skills">
        <Section title="Installed">x</Section>
      </ListPage>,
    );
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Skills']);
    expect(screen.getByRole('heading', { name: 'Installed' }).tagName).toBe('H2');
  });

  it('never takes focus on its own', () => {
    render(<SettingsPage title="Storage">x</SettingsPage>);
    expect(document.activeElement).toBe(document.body);
  });

  it('hands the caller a focusable title', () => {
    const ref = createRef<HTMLHeadingElement>();
    render(
      <ListPage title="Skills" titleRef={ref}>
        x
      </ListPage>,
    );
    ref.current!.focus();
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Skills' }));
  });

  it('throws when a page renders inside a page', () => {
    // React logs the thrown render error; the throw itself is what's under test.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() =>
      render(
        <ListPage title="A">
          <SettingsPage title="B">x</SettingsPage>
        </ListPage>,
      ),
    ).toThrow('SettingsPage: a page cannot render inside another page');
  });

  it('shows back with a "Back to …" name and calls onBack', () => {
    const onBack = vi.fn();
    render(
      <SettingsPage title="Skills" back={{ label: 'chat', onBack }}>
        x
      </SettingsPage>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('shows the scope marker and description', () => {
    render(
      <SettingsPage title="Slack" description="Connect your Slack workspace." scope="workspace">
        x
      </SettingsPage>,
    );
    expect(screen.getByText('Connect your Slack workspace.')).toBeTruthy();
    expect(screen.getByText('Workspace setting — applies to everyone')).toBeTruthy();
  });

  // Same order as Section: description, then the scope marker.
  it('puts the description before the scope marker', () => {
    render(
      <SettingsPage title="Slack" description="Connect your Slack workspace." scope="workspace">
        x
      </SettingsPage>,
    );
    const description = screen.getByText('Connect your Slack workspace.');
    const marker = screen.getByText('Workspace setting — applies to everyone');
    expect(description.compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('places the nav trigger only in a compact shell, named from navLabel', () => {
    const page = <ListPage title="Tasks">x</ListPage>;
    const { rerender } = render(
      <AppShell sidebar={<div />} navLabel="Settings navigation">
        {page}
      </AppShell>,
    );
    expect(screen.queryByRole('button', { name: 'Open settings navigation' })).toBeNull();
    rerender(
      <AppShell compact sidebar={<div />} navLabel="Settings navigation">
        {page}
      </AppShell>,
    );
    expect(screen.getByRole('button', { name: 'Open settings navigation' })).toBeTruthy();
  });

  // Review Focus 2
  it('keeps the body mounted when compact flips', () => {
    const body = (
      <ListPage title="Agents">
        <input aria-label="Draft" />
      </ListPage>
    );
    const { rerender } = render(
      <AppShell sidebar={<div />} navLabel="Navigation">
        {body}
      </AppShell>,
    );
    const input = screen.getByRole('textbox', { name: 'Draft' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'half a sentence' } });
    rerender(
      <AppShell compact sidebar={<div />} navLabel="Navigation">
        {body}
      </AppShell>,
    );
    expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(input);
    expect(input.value).toBe('half a sentence');
  });

  it('keeps the header in view on desktop and lets it scroll away when compact', () => {
    const page = <SettingsPage title="Storage">x</SettingsPage>;
    const { container, rerender } = render(
      <AppShell sidebar={<div />} navLabel="Navigation">
        {page}
      </AppShell>,
    );
    const header = container.querySelector('header')!;
    expect(header.className).toContain('ax-sticky');
    rerender(
      <AppShell compact sidebar={<div />} navLabel="Navigation">
        {page}
      </AppShell>,
    );
    expect(container.querySelector('header')).toBe(header);
    expect(header.className).not.toContain('ax-sticky');
  });

  // Final review Important 1: a page's direct children are spaced by the frame, not by a wrapper at each call site.
  it('spaces the body\'s direct children at the section gap', () => {
    render(
      <SettingsPage title="Slack">
        <p>First block</p>
        <p>Second block</p>
      </SettingsPage>,
    );
    const first = screen.getByText('First block');
    const body = first.parentElement!;
    expect(screen.getByText('Second block').parentElement).toBe(body);
    expect(body.className.split(' ')).toEqual(expect.arrayContaining(['ax-flex', 'ax-flex-col', 'ax-gap-section']));
  });

  it('uses the width token for each page type', () => {
    const { container: list } = render(<ListPage title="Skills">x</ListPage>);
    expect(list.querySelector('.ax-max-w-wide')?.contains(list.querySelector('h1'))).toBe(true);
    const { container: settings } = render(<SettingsPage title="Storage">x</SettingsPage>);
    expect(settings.querySelector('.ax-max-w-content')?.contains(settings.querySelector('h1'))).toBe(true);
  });
});

describe('navTriggerLabel', () => {
  it('opens the drawer by its name, lower-cased', () => {
    expect(navTriggerLabel('Navigation')).toBe('Open navigation');
    expect(navTriggerLabel('Settings navigation')).toBe('Open settings navigation');
  });
});

// Final review Important 2 (WCAG 2.4.11): on desktop the sticky header must not hide the focused control.
describe('scroll padding under the sticky header', () => {
  let observed: Array<() => void> = [];
  const originalObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    observed = [];
    globalThis.ResizeObserver = class {
      private readonly cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        observed.push(this.cb);
      }
      unobserve() {}
      disconnect() {
        observed = observed.filter((cb) => cb !== this.cb);
      }
    } as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalObserver;
  });

  function stubHeaderHeight(height: () => number) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const h = this.tagName === 'HEADER' ? height() : 0;
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: h, width: 0, height: h, toJSON: () => ({}) } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.tagName === 'HEADER' ? height() : 0;
    });
  }

  function scrollerOf(container: HTMLElement): HTMLElement {
    // The scroller is the frame's outermost element: it holds the column, which holds the header.
    return container.querySelector('header')!.parentElement!.parentElement!;
  }

  it('sets scroll-padding-top to the header height on desktop and follows its size', () => {
    let height = 96;
    stubHeaderHeight(() => height);
    const { container } = render(
      <AppShell sidebar={<div />} navLabel="Navigation">
        <SettingsPage title="Storage">x</SettingsPage>
      </AppShell>,
    );
    const scroller = scrollerOf(container);
    expect(scroller.className).toContain('ax-overflow-y-auto');
    expect(scroller.style.scrollPaddingTop).toBe('96px');
    height = 140;
    act(() => observed.forEach((cb) => cb()));
    expect(scroller.style.scrollPaddingTop).toBe('140px');
  });

  it('clears it when compact, where the header scrolls away', () => {
    stubHeaderHeight(() => 96);
    const page = <SettingsPage title="Storage">x</SettingsPage>;
    const { container, rerender } = render(
      <AppShell sidebar={<div />} navLabel="Navigation">
        {page}
      </AppShell>,
    );
    const scroller = scrollerOf(container);
    expect(scroller.style.scrollPaddingTop).toBe('96px');
    rerender(
      <AppShell compact sidebar={<div />} navLabel="Navigation">
        {page}
      </AppShell>,
    );
    expect(scrollerOf(container)).toBe(scroller);
    expect(scroller.style.scrollPaddingTop).toBe('');
    expect(observed).toEqual([]);
  });

  it('works without ResizeObserver', () => {
    // @ts-expect-error jsdom has none; the frame must not need it.
    delete globalThis.ResizeObserver;
    stubHeaderHeight(() => 80);
    const { container } = render(<SettingsPage title="Storage">x</SettingsPage>);
    expect(scrollerOf(container).style.scrollPaddingTop).toBe('80px');
  });

  it('renders a link back that keeps its href and hands plain clicks to the caller', () => {
    const onNavigate = vi.fn((e: React.MouseEvent) => e.preventDefault());
    render(<ListPage title="Ship it" back={{ label: 'Tasks', href: '/workspace/tasks', onNavigate }}>x</ListPage>);
    const link = screen.getByRole('link', { name: 'Back to Tasks' });
    expect(link.getAttribute('href')).toBe('/workspace/tasks');
    expect(link.hasAttribute('style')).toBe(false);
    fireEvent.click(link);
    expect(onNavigate).toHaveBeenCalledOnce();
  });

  it('hands the caller a focusable back', () => {
    const ref = createRef<HTMLElement>();
    render(<ListPage title="x" back={{ label: 'Tasks', onBack: () => {} }} backRef={ref}>x</ListPage>);
    ref.current!.focus();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back to Tasks' }));
  });

  it('hands the caller a focusable link back', () => {
    const ref = createRef<HTMLElement>();
    render(<ListPage title="x" back={{ label: 'Tasks', href: '/t' }} backRef={ref}>x</ListPage>);
    ref.current!.focus();
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Back to Tasks' }));
  });

  it('keeps a long back label whole in its name and title', () => {
    const long = 'Summarise every customer call from last quarter into one page for the board';
    render(<ListPage title="Check-in" back={{ label: long, onBack: () => {} }}>x</ListPage>);
    const back = screen.getByRole('button', { name: `Back to ${long}` });
    expect(back.getAttribute('title')).toBe(long);
    expect(back.hasAttribute('style')).toBe(false);
  });

  it('puts the status beside the title', () => {
    render(<ListPage title="Ship it" status={<StatusBadge tone="warning">Needs you</StatusBadge>}>x</ListPage>);
    expect(screen.getByRole('heading', { level: 1 }).parentElement!.textContent).toContain('Needs you');
  });
});
