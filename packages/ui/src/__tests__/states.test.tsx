// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Inbox } from 'lucide-react';
import { createRef } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AsyncState, EmptyState, Notice, Stack } from '../index.js';

afterEach(cleanup);

// Radix popper (IconButton tooltip) measures with ResizeObserver, which jsdom lacks.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

// The accessible description: the text of every element aria-describedby points at.
const describe_ = (el: HTMLElement): string =>
  (el.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

describe('Notice', () => {
  it('only danger has role alert; warning, info and success have role status', () => {
    const { unmount } = render(<Notice tone="danger">Bad</Notice>);
    expect(screen.getByRole('alert').textContent).toBe('Bad');
    unmount();
    render(<Notice tone="warning">Careful</Notice>);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Careful');
    cleanup();
    render(<Notice tone="info">FYI</Notice>);
    expect(screen.getByRole('status').textContent).toBe('FYI');
    cleanup();
    render(<Notice tone="success">Done</Notice>);
    expect(screen.getByRole('status')).toBeTruthy();
  });

  it('action renders a button with the label and calls onClick', () => {
    const onClick = vi.fn();
    render(<Notice tone="info" action={{ label: 'Reconnect', onClick }}>x</Notice>);
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('a busy action keeps its label, stays focusable, and swallows clicks', () => {
    const onClick = vi.fn();
    render(<Notice tone="info" action={{ label: 'Try again', onClick, busy: true }}>x</Notice>);
    const button = screen.getByRole('button', { name: 'Try again' });
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('the action is described by the notice title and body, so look-alike buttons differ', () => {
    render(
      <Notice tone="danger" title="Heads up" action={{ label: 'Try again', onClick: () => {} }}>
        We couldn’t load the list.
      </Notice>,
    );
    expect(describe_(screen.getByRole('button', { name: 'Try again' }))).toBe('Heads up We couldn’t load the list.');
    cleanup();
    render(<Notice tone="danger" action={{ label: 'Try again', onClick: () => {} }}>Body only</Notice>);
    expect(describe_(screen.getByRole('button', { name: 'Try again' }))).toBe('Body only');
  });

  it('onDismiss renders "Dismiss" and calls the handler', () => {
    const onDismiss = vi.fn();
    render(<Notice tone="info" onDismiss={onDismiss}>x</Notice>);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('renders no buttons without action or onDismiss, and shows the title', () => {
    render(<Notice tone="danger" title="Heads up">x</Notice>);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Heads up')).toBeTruthy();
  });
});

describe('Notice as a focus target', () => {
  it('takes an id, a ref and tabIndex={-1} on its live region, so a form can focus and point at its message', () => {
    let target: HTMLDivElement | null = null;
    render(
      <Notice tone="danger" id="form-problem" tabIndex={-1} ref={(el) => { target = el; }}>
        Only a task can say when it’s going well.
      </Notice>,
    );
    const alert = screen.getByRole('alert');
    expect(alert.id).toBe('form-problem');
    expect(alert.getAttribute('tabindex')).toBe('-1');
    expect(target).toBe(alert);
    (target as HTMLDivElement | null)?.focus();
    expect(document.activeElement).toBe(alert);
  });

  it('adds no id or tabindex unless asked', () => {
    render(<Notice tone="danger">Bad</Notice>);
    const alert = screen.getByRole('alert');
    expect(alert.hasAttribute('id')).toBe(false);
    expect(alert.hasAttribute('tabindex')).toBe(false);
  });

  // A Notice that code moves focus to is a landing: it draws the package's outline ring, which shows on keyboard focus
  // only. The ring doesn't depend on the live role, so a notice whose words something else speaks (announce={false})
  // draws it too.
  it('tabIndex={-1} draws the outline focus ring; without it, a Notice draws none', () => {
    const ring = [
      'focus-visible:ax-outline',
      'focus-visible:ax-outline-2',
      'focus-visible:ax-outline-offset-2',
      'focus-visible:ax-outline-line-ring',
    ];
    for (const tone of ['info', 'warning', 'danger', 'success'] as const) {
      for (const announce of [true, false]) {
        const what = `${tone} announce=${announce}`;
        const focusable = render(
          <Notice tone={tone} announce={announce} tabIndex={-1}>
            Answer
          </Notice>,
        );
        expect(focusable.container.firstElementChild!.className.split(' '), what).toEqual(expect.arrayContaining(ring));
        focusable.unmount();
        const plain = render(
          <Notice tone={tone} announce={announce}>
            Answer
          </Notice>,
        );
        expect(plain.container.firstElementChild!.className, what).not.toContain('ax-outline');
        plain.unmount();
      }
    }
  });
});

describe('Notice announce', () => {
  it('announce={false} renders no live role but keeps the content and the action', () => {
    const onClick = vi.fn();
    render(
      <Notice tone="danger" announce={false} action={{ label: 'Undo', onClick }}>
        Quiet words
      </Notice>,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('Quiet words')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onClick).toHaveBeenCalled();
  });
});

describe('Notice body', () => {
  it('caps its title and words at the column, so a long unbroken token wraps instead of widening the page', () => {
    // The words column is `ax-items-start`, which sizes each item to its content. Measured in Chrome with ui.css
    // (S7b-3): a 120-character token in a 300px frame held the body at 809px; capped at the column it wrapped at 248px.
    const token = 'x'.repeat(120);
    render(<Notice tone="danger" title={token}>{token}</Notice>);
    const alert = screen.getByRole('alert');
    const words = Array.from(alert.querySelectorAll('p, div')).filter((n) => n.textContent === token);
    expect(words).toHaveLength(2);
    for (const el of words) {
      expect(el.parentElement?.classList.contains('ax-items-start')).toBe(true);
      expect(['ax-max-w-full', 'ax-break-words'].every((c) => el.classList.contains(c))).toBe(true);
    }
  });

  it('accepts block content without invalid-nesting console errors', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <Notice tone="info">
        <Stack>
          <div data-testid="block">block body</div>
        </Stack>
      </Notice>,
    );
    expect(screen.getByRole('status').contains(screen.getByTestId('block'))).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('EmptyState', () => {
  it('renders the title as text, not a heading', () => {
    render(<EmptyState title="Nothing here" description="Add one" icon={Inbox} />);
    expect(screen.getByText('Nothing here')).toBeTruthy();
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByText('Add one')).toBeTruthy();
  });

  it('action renders a button that calls onClick', () => {
    const onClick = vi.fn();
    render(<EmptyState title="t" action={{ label: 'Create', onClick }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('action.ref reaches the button', () => {
    const ref = createRef<HTMLButtonElement>();
    render(<EmptyState title="t" action={{ label: 'Create', onClick: () => {}, ref }} />);
    expect(ref.current).toBe(screen.getByRole('button', { name: 'Create' }));
  });
});

describe('AsyncState', () => {
  it('loading: role status, aria-busy, sr label, no children rendered', () => {
    render(
      <AsyncState status="loading" skeleton="rows" loadingLabel="Loading sites">
        <p>content</p>
      </AsyncState>,
    );
    const s = screen.getByRole('status');
    expect(s.getAttribute('aria-busy')).toBe('true');
    expect(s.textContent).toBe('Loading sites');
    expect(screen.queryByText('content')).toBeNull();
  });

  it('loading skeletons have the documented bar counts', () => {
    const count = (shape: 'rows' | 'lines' | 'block') => {
      const { container, unmount } = render(<AsyncState status="loading" skeleton={shape} loadingLabel="l" />);
      const n = container.querySelectorAll('.ax-animate-pulse').length;
      unmount();
      return n;
    };
    expect([count('rows'), count('lines'), count('block')]).toEqual([3, 3, 1]);
  });

  it('skeleton bars use the see-through fill (the muted grey is invisible in the light side panel)', () => {
    for (const shape of ['rows', 'lines', 'block'] as const) {
      const { container, unmount } = render(<AsyncState status="loading" skeleton={shape} loadingLabel="l" />);
      const bars = container.querySelectorAll('.ax-animate-pulse');
      expect(bars.length).toBeGreaterThan(0);
      for (const b of bars) {
        expect(b.classList.contains('ax-bg-fill')).toBe(true);
        expect(b.classList.contains('ax-bg-muted')).toBe(false);
      }
      unmount();
    }
  });

  it('error with onRetry shows exactly "Try again"; without onRetry shows no button', () => {
    const onRetry = vi.fn();
    const { unmount } = render(
      <AsyncState status="error" skeleton="rows" loadingLabel="l" error={{ message: 'Nope', onRetry }} />,
    );
    expect(screen.getByRole('alert').textContent).toContain('Nope');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    unmount();
    render(<AsyncState status="error" skeleton="rows" loadingLabel="l" error={{ message: 'Nope' }} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('error tone info renders role status (read-register: expired session)', () => {
    render(
      <AsyncState status="error" skeleton="rows" loadingLabel="l" error={{ message: 'Session expired', tone: 'info' }} />,
    );
    expect(screen.getByRole('status').textContent).toContain('Session expired');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('error without an error object falls back to a generic message', () => {
    render(<AsyncState status="error" skeleton="rows" loadingLabel="l" />);
    expect(screen.getByRole('alert').textContent).toBe('Something went wrong.');
  });

  it('empty renders EmptyState; a missing empty renders nothing', () => {
    const { unmount } = render(
      <AsyncState status="empty" skeleton="rows" loadingLabel="l" empty={{ title: 'No sites yet' }}>
        <p>content</p>
      </AsyncState>,
    );
    expect(screen.getByText('No sites yet')).toBeTruthy();
    expect(screen.queryByText('content')).toBeNull();
    unmount();
    const r = render(<AsyncState status="empty" skeleton="rows" loadingLabel="l" />);
    expect(r.container.innerHTML).toBe('');
  });

  it('ready renders children only', () => {
    render(
      <AsyncState status="ready" skeleton="rows" loadingLabel="Loading" error={{ message: 'e' }} empty={{ title: 't' }}>
        <p>content</p>
      </AsyncState>,
    );
    expect(screen.getByText('content')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('heading')).toBeNull();
  });
});

describe('SSR', () => {
  it('renders every status to a string', () => {
    const base = { skeleton: 'lines', loadingLabel: 'Loading' } as const;
    expect(renderToString(<AsyncState {...base} status="loading" />)).toContain('Loading');
    expect(renderToString(<AsyncState {...base} status="error" error={{ message: 'E', onRetry: () => {} }} />)).toContain('Try again');
    expect(renderToString(<AsyncState {...base} status="empty" empty={{ title: 'Empty', icon: Inbox }} />)).toContain('Empty');
    expect(renderToString(<AsyncState {...base} status="ready">ok</AsyncState>)).toBe('ok');
    expect(renderToString(<Notice tone="warning" title="T" onDismiss={() => {}} action={{ label: 'A', onClick: () => {} }}>b</Notice>)).toContain('Dismiss');
  });
});
