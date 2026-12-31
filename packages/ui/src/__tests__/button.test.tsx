// @vitest-environment jsdom
import { isInaccessible } from '@testing-library/dom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Plus } from 'lucide-react';
import { createRef, type MouseEvent as ReactMouseEvent } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Button, IconButton } from '../index.js';
import type { ButtonIntent, ButtonSize } from '../index.js';

afterEach(cleanup);

// Radix popper measures with ResizeObserver, which jsdom lacks.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

describe('Button', () => {
  it('renders a <button type="button"> by default', () => {
    render(<Button>Save</Button>);
    const b = screen.getByRole('button', { name: 'Save' });
    expect(b.tagName).toBe('BUTTON');
    expect(b.getAttribute('type')).toBe('button');
  });

  it('a secondary button keeps a border that only high contrast shows', () => {
    render(<Button intent="secondary">Edit</Button>);
    const cls = screen.getByRole('button').className.split(' ');
    expect(cls).toEqual(expect.arrayContaining(['ax-border', 'ax-border-solid', 'ax-border-transparent']));
    expect(cls).toEqual(expect.arrayContaining(['ax-bg-fill', 'hover:ax-bg-fill-hover', 'ax-text-fg']));
  });

  // Muted words on the fill are under 4.5:1 on a dark menu or dialog.
  it('a quiet button is muted words, which are not muted on the fill it gets when pointed at', () => {
    render(<Button intent="quiet">Cancel</Button>);
    const cls = screen.getByRole('button').className.split(' ');
    expect(cls).toEqual(expect.arrayContaining(['ax-text-fg-muted', 'ax-bg-transparent', 'hover:ax-bg-fill', 'hover:ax-text-fg']));
    expect(cls).not.toContain('ax-text-fg');
  });

  it('a button gives a little when pressed, unless the person asked for less motion or it can\'t be pressed', () => {
    const PRESS = 'motion-safe:active:ax-scale-press';
    render(
      <>
        <Button intent="primary">Go</Button>
        <IconButton label="Add" icon={Plus} />
        <Button href="/x">Open</Button>
        <Button busy>Saving</Button>
        <Button disabled>Off</Button>
        <IconButton label="Blocked" icon={Plus} disabled disabledReason="Not yet." />
      </>,
    );
    const pressed = (el: HTMLElement) => el.className.split(' ').filter((c) => c.includes('scale'));
    for (const name of ['Go', 'Add']) expect(pressed(screen.getByRole('button', { name })), name).toEqual([PRESS]);
    expect(pressed(screen.getByRole('link', { name: 'Open' }))).toEqual([PRESS]);
    for (const name of ['Saving', 'Off', 'Blocked']) expect(pressed(screen.getByRole('button', { name })), name).toEqual([]);
  });

  it('forwards aria-expanded and aria-controls to the button', () => {
    render(
      <Button aria-expanded={false} aria-controls="x">
        Reply
      </Button>,
    );
    const b = screen.getByRole('button', { name: 'Reply' });
    expect(b.getAttribute('aria-expanded')).toBe('false');
    expect(b.getAttribute('aria-controls')).toBe('x');
  });

  it('aria-label names a row of look-alike buttons while the visible label stays', () => {
    render(<Button aria-label="Decline Quill Bot">Decline</Button>);
    const b = screen.getByRole('button', { name: 'Decline Quill Bot' });
    expect(b.textContent).toBe('Decline');
  });

  it('busy: aria-busy and aria-disabled (not disabled), keeps the label, ignores clicks', () => {
    const onClick = vi.fn();
    render(<Button busy onClick={onClick}>Save</Button>);
    const b = screen.getByRole('button', { name: 'Save' });
    expect(b.getAttribute('aria-busy')).toBe('true');
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect((b as HTMLButtonElement).disabled).toBe(false);
    expect(b.textContent).toBe('Save');
    expect(b.querySelector('svg.ax-animate-spin')).not.toBeNull();
    fireEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('busy keeps focus when it becomes busy', () => {
    const { rerender } = render(<Button>Save</Button>);
    const b = screen.getByRole('button', { name: 'Save' });
    b.focus();
    expect(document.activeElement).toBe(b);
    rerender(<Button busy>Save</Button>);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save' }));
  });

  it('busy submit button does not submit its form', () => {
    const onSubmit = vi.fn((e: { preventDefault(): void }) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit" busy>Save</Button>
      </form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('idle submit button does submit its form', () => {
    const onSubmit = vi.fn((e: { preventDefault(): void }) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit">Save</Button>
      </form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('real disabled still uses the disabled attribute', () => {
    render(<Button disabled>Save</Button>);
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  // A busy button also drops the press effect: a press does nothing to it.
  const PRESSED = 'motion-safe:active:ax-scale-press';

  it('busy without an icon differs from idle only in padding and gap classes (width stays identical)', () => {
    const PAD = /^ax-(gap|px|pl|pr)-/;
    for (const size of ['sm', 'md'] as const) {
      const idle = render(<Button size={size}>Save</Button>);
      const idleCls = idle.container.firstElementChild!.getAttribute('class')!.split(' ');
      idle.unmount();
      const busy = render(<Button size={size} busy>Save</Button>);
      const busyCls = busy.container.firstElementChild!.getAttribute('class')!.split(' ');
      busy.unmount();
      const removed = idleCls.filter((c) => !busyCls.includes(c) && c !== PRESSED).sort();
      const added = busyCls.filter((c) => !idleCls.includes(c)).sort();
      expect(removed, size).toEqual(['ax-gap-sm', 'ax-px-lg']);
      expect(added, size).toEqual(['ax-gap-xs', 'ax-pl-sm', 'ax-pr-sm']);
      for (const c of [...removed, ...added]) expect(c).toMatch(PAD);
    }
  });

  it('busy with an icon keeps the idle spacing classes', () => {
    const a = render(<Button icon={Plus}>Add</Button>);
    const idle = a.container.firstElementChild!.getAttribute('class')!.split(' ');
    a.unmount();
    const b = render(<Button icon={Plus} busy>Add</Button>);
    expect(b.container.firstElementChild!.getAttribute('class')!.split(' ')).toEqual(idle.filter((c) => c !== PRESSED));
  });

  it('is not aria-busy when idle, and clicks fire', () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Save</Button>);
    const b = screen.getByRole('button', { name: 'Save' });
    expect(b.hasAttribute('aria-busy')).toBe(false);
    fireEvent.click(b);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('intent/size map to distinct class sets', () => {
    const intents: ButtonIntent[] = ['primary', 'secondary', 'quiet'];
    const sizes: ButtonSize[] = ['sm', 'md'];
    const matrix: Record<string, string> = {};
    for (const intent of intents) {
      for (const size of sizes) {
        const r = render(<Button intent={intent} size={size}>x</Button>);
        matrix[`${intent}/${size}`] = r.container.firstElementChild!.getAttribute('class')!;
        r.unmount();
      }
    }
    expect(new Set(Object.values(matrix)).size).toBe(6);
    expect(matrix).toMatchSnapshot();
  });

  it('the leading icon is aria-hidden', () => {
    render(<Button icon={Plus}>Add</Button>);
    const svg = screen.getByRole('button', { name: 'Add' }).querySelector('svg')!;
    expect(svg.getAttribute('aria-hidden')).toBe('true');
  });

  it('ssr: renderToString does not throw and emits no inline style', () => {
    const html = renderToString(<Button busy>Save</Button>);
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('style=');
  });
});

describe('IconButton', () => {
  it('has the label as its accessible name and the icon is aria-hidden', () => {
    render(<IconButton label="Add item" icon={Plus} />);
    const b = screen.getByRole('button', { name: 'Add item' });
    expect(b.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows the label in a tooltip on focus', async () => {
    render(<IconButton label="Add item" icon={Plus} />);
    expect(screen.queryByRole('tooltip')).toBeNull();
    await act(async () => {
      screen.getByRole('button', { name: 'Add item' }).focus();
    });
    expect((await screen.findByRole('tooltip')).textContent).toBe('Add item');
  });

  it('busy: aria-busy and aria-disabled', () => {
    render(<IconButton label="Add item" icon={Plus} busy />);
    const b = screen.getByRole('button', { name: 'Add item' });
    expect(b.getAttribute('aria-busy')).toBe('true');
    expect(b.getAttribute('aria-disabled')).toBe('true');
  });

  it('ssr: renderToString does not throw', () => {
    expect(() => renderToString(<IconButton label="Add item" icon={Plus} />)).not.toThrow();
  });
});


// jest-dom isn't a dependency of this package, so read the description the way the browser does: the text of each aria-describedby target.
function description(el: HTMLElement): string {
  return (el.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim();
}

describe('IconButton description', () => {
  it("description: the button's accessible description is the text, held in a hidden node", () => {
    render(<IconButton label="Open" icon={Plus} description="Opens the Monday report." />);
    const b = screen.getByRole('button', { name: 'Open', description: 'Opens the Monday report.' });
    const node = document.getElementById(b.getAttribute('aria-describedby') ?? '');
    expect(node?.textContent).toBe('Opens the Monday report.');
    expect(node?.hasAttribute('hidden')).toBe(true);
    expect(isInaccessible(node!)).toBe(true);
  });

  it("with the caller's aria-describedby and a disabledReason, the ids are caller, description, reason", () => {
    render(
      <>
        <p id="hint">Hint.</p>
        <IconButton label="More" icon={Plus} aria-describedby="hint" description="Desc." disabled disabledReason="Reason." />
      </>,
    );
    const b = screen.getByRole('button', { name: 'More' });
    const ids = (b.getAttribute('aria-describedby') ?? '').split(/\s+/);
    expect(ids).toHaveLength(3);
    expect(ids[0]).toBe('hint');
    expect(description(b)).toBe('Hint. Desc. Reason.');
  });

  it('the tooltip still shows only the label', async () => {
    render(<IconButton label="Open" icon={Plus} description="Opens the Monday report." />);
    await act(async () => {
      screen.getByRole('button', { name: 'Open' }).focus();
    });
    expect((await screen.findByRole('tooltip')).textContent).toBe('Open');
  });
});

describe('IconButton disabled reasons', () => {
  const REASON = "Only the task's owner can change it.";

  it('an IconButton that becomes disabled with a reason keeps focus and says each thing once', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<IconButton label="More actions" icon={Plus} onClick={onClick} />);
    const b = screen.getByRole('button', { name: 'More actions' });
    b.focus();
    rerender(<IconButton label="More actions" icon={Plus} onClick={onClick} disabled disabledReason={REASON} />);
    const b2 = screen.getByRole('button', { name: 'More actions' });
    expect(b2).toBe(b);
    expect(document.activeElement).toBe(b);
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect((b as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
    expect(b.getAttribute('aria-label')).toBe('More actions');
    expect(description(b)).toBe(REASON);
    const tip = await screen.findByRole('tooltip');
    expect(tip.textContent).toContain('More actions');
    expect(tip.textContent).toContain(REASON);
  });

  it('the reason is read once, as the description: its node is hidden, so reading the page line by line skips it', () => {
    render(<IconButton label="More actions" icon={Plus} disabled disabledReason={REASON} />);
    // Accessible description computed the way assistive tech does (dom-accessibility-api), not by reading textContent.
    const b = screen.getByRole('button', { name: 'More actions', description: REASON });
    const reasonNode = document.getElementById(b.getAttribute('aria-describedby') ?? '');
    expect(reasonNode?.textContent).toBe(REASON);
    expect(reasonNode?.hasAttribute('hidden')).toBe(true);
    expect(isInaccessible(reasonNode!)).toBe(true);
    // Outside the button's description, the reason is not on the page for assistive tech at all.
    expect(screen.getAllByText(REASON).filter((el) => !isInaccessible(el))).toHaveLength(0);
  });

  it("a caller's aria-describedby comes first", () => {
    render(
      <>
        <p id="hint">Owner only</p>
        <IconButton label="More" icon={Plus} aria-describedby="hint" disabled disabledReason="Not yours." />
      </>,
    );
    expect(description(screen.getByRole('button', { name: 'More' }))).toBe('Owner only Not yours.');
  });

  it('a caller cannot override aria-disabled while a reason is shown', () => {
    render(<IconButton label="More" icon={Plus} disabled disabledReason="No." {...({ 'aria-disabled': false } as object)} />);
    expect(screen.getByRole('button', { name: 'More' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('disabled without a reason is natively disabled', () => {
    render(<IconButton label="More" icon={Plus} disabled />);
    expect((screen.getByRole('button', { name: 'More' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a reason without disabled is ignored', () => {
    render(<IconButton label="More" icon={Plus} disabledReason="No." />);
    const b = screen.getByRole('button', { name: 'More' });
    expect(b.hasAttribute('aria-disabled')).toBe(false);
    expect(description(b)).toBe('');
  });

  it('type="submit" submits its form, and busy does not', () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    const { rerender } = render(
      <form onSubmit={onSubmit}>
        <IconButton label="Send" icon={Plus} type="submit" intent="primary" />
      </form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    rerender(
      <form onSubmit={onSubmit}>
        <IconButton label="Send" icon={Plus} type="submit" intent="primary" busy />
      </form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('aria-expanded and aria-controls reach the button', () => {
    render(<IconButton label="More" icon={Plus} aria-expanded={true} aria-controls="panel" />);
    const b = screen.getByRole('button', { name: 'More' });
    expect(b.getAttribute('aria-expanded')).toBe('true');
    expect(b.getAttribute('aria-controls')).toBe('panel');
  });

  it('the same node survives enabled, disabled with a reason, and busy', () => {
    const { rerender } = render(<IconButton label="More" icon={Plus} />);
    const b = screen.getByRole('button', { name: 'More' });
    rerender(<IconButton label="More" icon={Plus} disabled disabledReason="No." />);
    expect(screen.getByRole('button', { name: 'More' })).toBe(b);
    rerender(<IconButton label="More" icon={Plus} busy />);
    expect(screen.getByRole('button', { name: 'More' })).toBe(b);
  });
});

describe('buttons never shrink below their label', () => {
  it('Button and IconButton carry ax-shrink-0', () => {
    render(
      <>
        <Button>Add file</Button>
        <IconButton label="Add item" icon={Plus} />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Add file' }).classList.contains('ax-shrink-0')).toBe(true);
    expect(screen.getByRole('button', { name: 'Add item' }).classList.contains('ax-shrink-0')).toBe(true);
  });
});

describe('Button and IconButton link form', () => {
  it('link form renders <a href> with the button look; a plain click calls onNavigate', () => {
    const onNavigate = vi.fn((e: ReactMouseEvent<HTMLAnchorElement>) => e.preventDefault());
    render(
      <>
        <Button intent="primary" size="sm" href="#/tasks/42" onNavigate={onNavigate}>
          Open task
        </Button>
        <Button intent="primary" size="sm">
          Same look
        </Button>
      </>,
    );
    const link = screen.getByRole('link', { name: 'Open task' });
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('#/tasks/42');
    expect(link.hasAttribute('type')).toBe(false);
    // The button look: every class the same-intent button carries, plus no underline.
    const buttonClasses = screen.getByRole('button', { name: 'Same look' }).getAttribute('class')!.split(' ');
    expect(link.getAttribute('class')!.split(' ')).toEqual(expect.arrayContaining([...buttonClasses, 'ax-no-underline']));
    // fireEvent returns false when the default was prevented: here by the caller's handler.
    expect(fireEvent.click(link)).toBe(false);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("a click with metaKey still calls onNavigate, and the caller's routeLinkProps decides", () => {
    const seen: Array<{ meta: boolean; prevented: boolean; target: EventTarget }> = [];
    const onNavigate = vi.fn((e: ReactMouseEvent<HTMLAnchorElement>) => {
      seen.push({ meta: e.metaKey, prevented: e.defaultPrevented, target: e.currentTarget });
      if (!e.metaKey) e.preventDefault();
    });
    render(
      <Button href="#/tasks/42" onNavigate={onNavigate}>
        Open task
      </Button>,
    );
    const link = screen.getByRole('link', { name: 'Open task' });
    expect(fireEvent.click(link, { metaKey: true })).toBe(true);
    expect(fireEvent.click(link)).toBe(false);
    expect(seen).toEqual([
      { meta: true, prevented: false, target: link },
      { meta: false, prevented: false, target: link },
    ]);
  });

  it('download passes through', () => {
    render(
      <>
        <Button href="/files/report.csv" download="report.csv">
          Download report
        </Button>
        <Button href="/files/all.zip" download>
          Download all
        </Button>
      </>,
    );
    expect(screen.getByRole('link', { name: 'Download report' }).getAttribute('download')).toBe('report.csv');
    expect(screen.getByRole('link', { name: 'Download all' }).getAttribute('download')).toBe('');
  });

  it('busy link: aria-disabled="true", and a click is prevented and doesn\'t call onNavigate', () => {
    const onNavigate = vi.fn();
    render(
      <Button href="/files/all.zip" download busy onNavigate={onNavigate}>
        Download all
      </Button>,
    );
    const link = screen.getByRole('link', { name: 'Download all' });
    expect(link.getAttribute('aria-disabled')).toBe('true');
    expect(link.getAttribute('aria-busy')).toBe('true');
    expect(link.querySelector('svg.ax-animate-spin')).not.toBeNull();
    expect(fireEvent.click(link)).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('disabled link: aria-disabled="true" (not busy), still an <a href>, and a click is prevented and doesn\'t call onNavigate', () => {
    const onNavigate = vi.fn();
    render(
      <>
        <Button href="/tasks/42" disabled onNavigate={onNavigate}>
          Open task
        </Button>
        <IconButton label="Open routine" icon={Plus} href="/routines/7" disabled onNavigate={onNavigate} />
      </>,
    );
    for (const name of ['Open task', 'Open routine']) {
      const link = screen.getByRole('link', { name });
      expect(link.getAttribute('href'), name).not.toBeNull();
      expect(link.getAttribute('aria-disabled'), name).toBe('true');
      expect(link.hasAttribute('aria-busy'), name).toBe(false);
      expect(fireEvent.click(link), name).toBe(false);
    }
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('a link ref reaches the <a>', () => {
    const ref = createRef<HTMLAnchorElement>();
    render(
      <Button href="/x" ref={ref}>
        Go
      </Button>,
    );
    expect(ref.current).toBe(screen.getByRole('link', { name: 'Go' }));
  });

  it('IconButton link form: <a> named by label, tooltip as today', async () => {
    const onNavigate = vi.fn((e: ReactMouseEvent<HTMLAnchorElement>) => e.preventDefault());
    render(<IconButton label="Open task" icon={Plus} href="#/tasks/42" onNavigate={onNavigate} />);
    const link = screen.getByRole('link', { name: 'Open task' });
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('#/tasks/42');
    expect(link.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(fireEvent.click(link)).toBe(false);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    await act(async () => {
      link.focus();
    });
    expect((await screen.findByRole('tooltip')).textContent).toBe('Open task');
  });

  it('IconButton link form: download passes through', () => {
    render(<IconButton label="Download file" icon={Plus} href="/f.txt" download="f.txt" />);
    expect(screen.getByRole('link', { name: 'Download file' }).getAttribute('download')).toBe('f.txt');
  });
});
