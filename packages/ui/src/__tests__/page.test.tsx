// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell, DetailPage, ListPage, NavItem, NavSection, Section, SettingsPage, StatusBadge, WorkspacePage } from '../index.js';
import { HeadingLevelContext } from '../internal/heading-level.js';
import { navTriggerLabel } from '../internal/shell.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SettingsPage nav', () => {
  const menu = (label = 'Settings sections') => (
    <NavSection label={label} hideLabel>
      <NavItem label="Model" onSelect={() => {}} />
    </NavSection>
  );

  it('puts the nav beside the body, after the header', () => {
    render(
      <SettingsPage title="Quill settings" nav={menu()}>
        <Section title="Model">x</Section>
      </SettingsPage>,
    );
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Model', level: 2 })).toBeTruthy();
  });

  it('keeps the body mounted, with its unsaved value, when nav comes and goes', () => {
    const page = (withNav: boolean) => (
      <SettingsPage title="Quill settings" nav={withNav ? menu('S') : undefined}>
        <textarea aria-label="Instructions" />
      </SettingsPage>
    );
    const { rerender } = render(page(true));
    const box = screen.getByRole('textbox', { name: 'Instructions' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'unsaved' } });
    rerender(page(false));
    expect(screen.getByRole('textbox', { name: 'Instructions' })).toBe(box);
    expect(box.value).toBe('unsaved');
    rerender(page(true));
    expect(screen.getByRole('textbox', { name: 'Instructions' })).toBe(box);
    expect(box.value).toBe('unsaved');
  });

  it('is the same width with and without nav', () => {
    const { container, rerender } = render(<SettingsPage title="A" nav={menu()}>x</SettingsPage>);
    expect(container.querySelector('.ax-max-w-wide')?.contains(container.querySelector('h1'))).toBe(true);
    expect(container.querySelector('.ax-max-w-content')).toBeNull();
    rerender(<SettingsPage title="A">x</SettingsPage>);
    expect(container.querySelector('.ax-max-w-wide')?.contains(container.querySelector('h1'))).toBe(true);
    expect(container.querySelector('.ax-max-w-content')).toBeNull();
  });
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

  it('uses the one page width for each page type', () => {
    const { container: list } = render(<ListPage title="Skills">x</ListPage>);
    expect(list.querySelector('.ax-max-w-wide')?.contains(list.querySelector('h1'))).toBe(true);
    const { container: settings } = render(<SettingsPage title="Storage">x</SettingsPage>);
    expect(settings.querySelector('.ax-max-w-wide')?.contains(settings.querySelector('h1'))).toBe(true);
  });
});

describe('DetailPage and WorkspacePage', () => {
  it('DetailPage renders the one h1 and the back', () => {
    render(
      <DetailPage title="Ship it" back={{ label: 'Tasks', onBack: () => {} }}>
        <Section title="Steps">x</Section>
      </DetailPage>,
    );
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Ship it']);
    expect(screen.getByRole('heading', { name: 'Steps' }).tagName).toBe('H2');
    expect(screen.getByRole('button', { name: 'Back to Tasks' })).toBeTruthy();
  });

  it('DetailPage uses the wide column', () => {
    const { container } = render(
      <DetailPage title="Ship it" back={{ label: 'Tasks', onBack: () => {} }}>
        x
      </DetailPage>,
    );
    expect(container.querySelector('.ax-max-w-wide')?.contains(container.querySelector('h1'))).toBe(true);
  });

  // Review Focus 2: a page-level scroller around a Thread would break stick-to-bottom.
  it('WorkspacePage fill puts no scroller around its body', () => {
    render(
      <WorkspacePage title="Check-in" body="fill">
        <div data-testid="thread" />
      </WorkspacePage>,
    );
    for (let el = screen.getByTestId('thread').parentElement; el; el = el.parentElement) {
      expect(el.className).not.toMatch(/overflow-y-auto/);
    }
  });

  it('WorkspacePage scroll scrolls the body and never the header, top or footer', () => {
    render(
      <WorkspacePage title="Today" top={<p>top</p>} footer={<p>composer</p>}>
        <p>queue</p>
      </WorkspacePage>,
    );
    const scroller = screen.getByText('queue').closest('.ax-overflow-y-auto');
    expect(scroller).not.toBeNull();
    for (const t of ['top', 'composer']) expect(scroller!.contains(screen.getByText(t))).toBe(false);
    expect(scroller!.contains(screen.getByRole('heading', { level: 1 }))).toBe(false);
  });

  it('WorkspacePage puts the header, top, body and footer in that order, header not sticky', () => {
    const { container } = render(
      <WorkspacePage title="Today" top={<p>top</p>} footer={<p>composer</p>}>
        <Section title="Queue">queue</Section>
      </WorkspacePage>,
    );
    const order = [container.querySelector('h1')!, screen.getByText('top'), screen.getByText('queue'), screen.getByText('composer')];
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(container.querySelector('header')!.className).not.toContain('ax-sticky');
    expect(screen.getByRole('heading', { name: 'Queue' }).tagName).toBe('H2');
    for (const t of ['top', 'queue', 'composer']) {
      const column = screen.getByText(t).closest('.ax-max-w-wide');
      expect(column).not.toBeNull();
      // The side padding is around the column, not in it: padded inside, the content would be narrower than other pages'.
      expect(column!.className).not.toMatch(/ax-px-/);
      expect(column!.parentElement!.classList.contains('ax-px-xl')).toBe(true);
    }
  });

  it('draws no band for an empty-string top or footer', () => {
    const a = render(
      <WorkspacePage title="T" top="" footer="">
        x
      </WorkspacePage>,
    );
    const b = render(<WorkspacePage title="T">x</WorkspacePage>);
    expect(a.container.querySelectorAll('div').length).toBe(b.container.querySelectorAll('div').length);
  });

  // Review Focus 3
  it('WorkspacePage keeps footer and body mounted when compact or body flips', () => {
    const page = (fill: boolean) => (
      <WorkspacePage title="Today" body={fill ? 'fill' : 'scroll'} footer={<input aria-label="Message" />}>
        <input aria-label="Draft" />
      </WorkspacePage>
    );
    const { rerender } = render(
      <AppShell sidebar={<div />} navLabel="Navigation">
        {page(false)}
      </AppShell>,
    );
    const msg = screen.getByRole('textbox', { name: 'Message' }) as HTMLInputElement;
    const draft = screen.getByRole('textbox', { name: 'Draft' });
    fireEvent.change(msg, { target: { value: 'half a sentence' } });
    rerender(
      <AppShell compact sidebar={<div />} navLabel="Navigation">
        {page(true)}
      </AppShell>,
    );
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(msg);
    expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(draft);
    expect(msg.value).toBe('half a sentence');
  });

  // The bands sit outside the body, so they open at level 2 themselves, not by the context's default.
  it('WorkspacePage opens top and footer at h2, even under a deeper heading level', () => {
    render(
      <HeadingLevelContext.Provider value={4}>
        <WorkspacePage
          title="Today"
          top={<Section title="Notice">n</Section>}
          footer={<Section title="Reply">r</Section>}
        >
          <Section title="Queue">q</Section>
        </WorkspacePage>
      </HeadingLevelContext.Provider>,
    );
    for (const name of ['Notice', 'Queue', 'Reply']) {
      expect(screen.getByRole('heading', { name }).tagName).toBe('H2');
    }
  });

  // Today's read failure arrives in `top` while a message is half-typed in the footer.
  it('WorkspacePage keeps the footer mounted when top comes and goes', () => {
    const page = (failed: boolean) => (
      <WorkspacePage title="Today" top={failed ? <p>failed</p> : null} footer={<input aria-label="Message" />}>
        x
      </WorkspacePage>
    );
    const { rerender } = render(page(false));
    const msg = screen.getByRole('textbox', { name: 'Message' });
    rerender(page(true));
    expect(screen.getByText('failed')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(msg);
    rerender(page(false));
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(msg);
  });

  it('a WorkspacePage inside a page throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() =>
      render(
        <ListPage title="A">
          <WorkspacePage title="B">x</WorkspacePage>
        </ListPage>,
      ),
    ).toThrow('WorkspacePage: a page cannot render inside another page');
  });

  it('a page inside a WorkspacePage throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() =>
      render(
        <WorkspacePage title="A">
          <DetailPage title="B" back={{ label: 'A', onBack: () => {} }}>
            x
          </DetailPage>
        </WorkspacePage>,
      ),
    ).toThrow('DetailPage: a page cannot render inside another page');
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

  // The real-layout half (the word is never cut beside a long title) is a story test:
  // components-detailpage--long-title-and-status.
  it('keeps the status right after the title in a box that never shrinks, in the same node when compact flips', () => {
    const page = (compact: boolean) => (
      <AppShell compact={compact} sidebar={<div />} navLabel="Navigation">
        <DetailPage
          title="Ship it"
          back={{ label: 'Tasks', onBack: () => {} }}
          status={<StatusBadge tone="warning">Needs you</StatusBadge>}
        >
          x
        </DetailPage>
      </AppShell>
    );
    const { rerender } = render(page(false));
    const box = screen.getByRole('heading', { level: 1 }).nextElementSibling!;
    expect(box.classList.contains('ax-shrink-0')).toBe(true);
    expect(box.textContent).toBe('Needs you');
    rerender(page(true));
    expect(screen.getByRole('heading', { level: 1 }).nextElementSibling).toBe(box);
  });

  // The real-layout half (nothing scrolls sideways at 390px) is a story test:
  // components-detailpage--long-unbroken-title-and-status-phone.
  it('lets the title group shrink and the title break inside a long token', () => {
    render(<ListPage title="https://reports.example.com/finance/2026/q1/vendor-invoices/march/export">x</ListPage>);
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.parentElement!.classList.contains('ax-min-w-none')).toBe(true);
    expect(h1.classList.contains('ax-break-anywhere')).toBe(true);
  });

  it('adds no status box when there is no status', () => {
    render(<ListPage title="Ship it">x</ListPage>);
    expect(screen.getByRole('heading', { level: 1 }).nextElementSibling).toBeNull();
  });
});

describe('WorkspacePage aside and compact header', () => {
  it('puts the aside beside the frame, named', () => {
    render(
      <WorkspacePage title="Quill" body="fill" aside={{ label: 'Files', content: <p>files</p> }}>
        <div data-testid="thread" />
      </WorkspacePage>,
    );
    const aside = screen.getByRole('complementary', { name: 'Files' });
    expect(aside.contains(screen.getByRole('heading', { level: 1 }))).toBe(false);
    expect(aside.contains(screen.getByTestId('thread'))).toBe(false);
  });

  /*
    The root is a flex item of whatever holds the page (main, or a caller's
    flex wrapper). Without a zero min-width, a long code line or a wide table
    in the body sets the root's minimum to its content's width, and on a phone
    the header's controls and the composer's right edge are pushed off-screen.
    jsdom can't measure, so the class is pinned.
  */
  it('its root may shrink below its content (min-width zero)', () => {
    const { container } = render(
      <WorkspacePage title="Quill" body="fill">
        <div data-testid="thread" />
      </WorkspacePage>,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.contains(screen.getByTestId('thread'))).toBe(true);
    expect(root.classList.contains('ax-min-w-none')).toBe(true);
  });

  it('keeps its column mounted when aside comes and goes', () => {
    const page = (open: boolean) => (
      <WorkspacePage title="Quill" body="fill" aside={open ? { label: 'Files', content: <p>files</p> } : undefined}>
        <input aria-label="Message" />
      </WorkspacePage>
    );
    const { rerender } = render(page(false));
    const msg = screen.getByRole('textbox', { name: 'Message' }) as HTMLInputElement;
    fireEvent.change(msg, { target: { value: 'half a sentence' } });
    rerender(page(true));
    rerender(page(false));
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(msg);
    expect(msg.value).toBe('half a sentence');
  });

  describe('sheet aside', () => {
    const sheet = (onClose: () => void, extra: { ownClose?: boolean } = {}) =>
      ({ label: 'Memory', presentation: 'sheet', onClose, content: <p>what I learned</p>, ...extra }) as const;
    const page = (aside?: ReturnType<typeof sheet>) => (
      <WorkspacePage title="Quill" body="fill" actions={<button type="button">Memory</button>} aside={aside}>
        <input aria-label="Message" />
      </WorkspacePage>
    );

    it('is a dialog named "Memory panel", with Close', () => {
      const onClose = vi.fn();
      render(page(sheet(onClose)));
      const dialog = screen.getByRole('dialog', { name: 'Memory panel' });
      expect(dialog.textContent).toContain('what I learned');
      // No description: the name says what it is.
      expect(dialog.hasAttribute('aria-describedby')).toBe(false);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('Escape calls onClose and focus returns to the opener', async () => {
      const onClose = vi.fn();
      const { rerender } = render(page());
      const opener = screen.getByRole('button', { name: 'Memory' });
      act(() => opener.focus());
      rerender(page(sheet(onClose)));
      const dialog = screen.getByRole('dialog', { name: 'Memory panel' });
      await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
      rerender(page());
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(opener));
    });

    it('focus starts on the first control in the content; with none, on the sheet, never on Close', async () => {
      const { rerender } = render(page({ ...sheet(() => {}), content: <button type="button">Forget</button> }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Forget' })));
      rerender(page());
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      rerender(page(sheet(() => {})));
      const dialog = screen.getByRole('dialog', { name: 'Memory panel' });
      await waitFor(() => expect(document.activeElement).toBe(dialog));
    });

    it('ownClose hides Close', () => {
      render(page(sheet(() => {}, { ownClose: true })));
      const dialog = screen.getByRole('dialog', { name: 'Memory panel' });
      expect(within(dialog).queryByRole('button', { name: 'Close' })).toBeNull();
    });

    it('renders no complementary landmark', () => {
      render(page(sheet(() => {})));
      expect(screen.getByRole('dialog', { name: 'Memory panel' })).toBeTruthy();
      // `hidden: true`: the modal sheet hides the page from the a11y tree, so without it this would pass vacuously.
      expect(screen.queryByRole('complementary', { hidden: true })).toBeNull();
    });

    it('keeps the column mounted when the sheet comes and goes', () => {
      const { rerender } = render(page());
      const msg = screen.getByRole('textbox', { name: 'Message' }) as HTMLInputElement;
      fireEvent.change(msg, { target: { value: 'half a sentence' } });
      rerender(page(sheet(() => {})));
      rerender(page());
      expect(screen.getByRole('textbox', { name: 'Message' })).toBe(msg);
      expect(msg.value).toBe('half a sentence');
    });
  });

  it('a column aside is unchanged: a complementary landmark, no dialog, no Close', () => {
    render(
      <WorkspacePage title="Quill" body="fill" aside={{ label: 'Files', presentation: 'column', content: <p>files</p> }}>
        x
      </WorkspacePage>,
    );
    const aside = screen.getByRole('complementary', { name: 'Files' });
    expect(aside.textContent).toBe('files');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  });

  it('a compact header keeps a long title on one line with its full text', () => {
    const long = 'Quarterly revenue reconciliation assistant for the finance and operations teams';
    render(
      <WorkspacePage title={long} density="compact" actions={<button type="button">Files</button>}>
        x
      </WorkspacePage>,
    );
    const h1 = screen.getByRole('heading', { level: 1, name: long });
    expect(h1.getAttribute('title')).toBe(long);
    expect(h1.className).toMatch(/ax-truncate/);
  });

  it('a compact header has no line under it; it keeps the page colour', () => {
    const { container } = render(
      <WorkspacePage title="Quill" body="fill" density="compact">
        x
      </WorkspacePage>,
    );
    const header = container.querySelector('header')!;
    expect(header.className).not.toMatch(/ax-border/);
    expect(header.classList.contains('ax-bg-surface')).toBe(true);
  });

  it('a compact header shows no description', () => {
    render(
      <WorkspacePage title="Q" density="compact" description="hidden">
        x
      </WorkspacePage>,
    );
    expect(screen.queryByText('hidden')).toBeNull();
  });

  it.each(['default', 'compact'] as const)('a %s header never wraps its actions in display: contents', (density) => {
    const { container } = render(
      <WorkspacePage title="Quill" density={density} actions={<button type="button">Files</button>}>
        x
      </WorkspacePage>,
    );
    const offenders = [...container.querySelectorAll('header, header *')].filter((el) => /(^|\s)ax-contents(\s|$)/.test(el.getAttribute('class') ?? ''));
    expect(offenders).toEqual([]);
  });
});
