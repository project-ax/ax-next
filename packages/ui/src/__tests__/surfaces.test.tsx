// @vitest-environment jsdom
import { StrictMode, createRef } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Avatar, Card, InsetBlock, KeyValueList } from '../index.js';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const CARD_MSG = 'Card: cards do not nest — use InsetBlock for quoted or preview content (§6.3 rule 10).';

describe('Avatar', () => {
  it('takes the first letters of the first two words, uppercase', () => {
    const { container, unmount } = render(<Avatar name="Quill Bot" />);
    expect(container.textContent).toBe('QB');
    unmount();
    const r2 = render(<Avatar name="juniper" />);
    expect(r2.container.textContent).toBe('J');
    r2.unmount();
    expect(render(<Avatar name="a b c" />).container.textContent).toBe('AB');
  });

  it('is aria-hidden by default and an image named by name with label', () => {
    const { container, unmount } = render(<Avatar name="Quill Bot" />);
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('img')).toBeNull();
    unmount();
    render(<Avatar name="Quill Bot" label />);
    expect(screen.getByRole('img', { name: 'Quill Bot' })).toBeTruthy();
  });

  it('maps the four sizes to four distinct size classes', () => {
    const sizes = (['xs', 'sm', 'md', 'lg'] as const).map((size) => {
      const { container, unmount } = render(<Avatar name="Q" size={size} />);
      const cls = container.firstElementChild?.className.split(' ').find((c) => c.startsWith('ax-w-avatar-'));
      unmount();
      return cls;
    });
    expect(new Set(sizes).size).toBe(4);
    expect(sizes.every(Boolean)).toBe(true);
  });

  // Muted words on this fill are under 4.5:1 on a dark menu, so the initials take the text colour.
  it('has one look: the fill, the text colour, no outline', () => {
    const { container } = render(<Avatar name="Quill Bot" />);
    const cls = container.firstElementChild!.className.split(' ');
    expect(cls).toEqual(expect.arrayContaining(['ax-bg-fill', 'ax-text-fg']));
    expect(cls.filter((c) => c.startsWith('ax-border'))).toEqual([]);
  });
});

describe('KeyValueList', () => {
  it('renders a dl with dt/dd pairs in order, wrapped values included', () => {
    const { container } = render(
      <KeyValueList
        items={[
          { label: 'Owner', value: 'Vinay' },
          { label: 'Created', value: <b>Today</b> },
        ]}
      />,
    );
    const dl = container.querySelector('dl');
    expect(dl).not.toBeNull();
    const kids = Array.from(dl!.querySelectorAll('dt, dd')).map((e) => `${e.tagName}:${e.textContent}`);
    expect(kids).toEqual(['DT:Owner', 'DD:Vinay', 'DT:Created', 'DD:Today']);
  });

  it('draws no line between rows', () => {
    const { container } = render(
      <KeyValueList
        items={[
          { label: 'a', value: '1' },
          { label: 'b', value: '2' },
        ]}
      />,
    );
    const rows = Array.from(container.querySelectorAll('dl > div'));
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.className).not.toContain('ax-border');
  });

  it('lets a long label wrap too', () => {
    const { container } = render(<KeyValueList items={[{ label: 'L'.repeat(80), value: 'v' }]} />);
    const dt = container.querySelector('dt')!;
    expect(dt.className).toContain('ax-break-words');
    expect(dt.className).not.toContain('ax-shrink-0');
  });

  it('lets long values wrap in both layouts', () => {
    for (const layout of ['rows', 'stacked'] as const) {
      const { container, unmount } = render(<KeyValueList layout={layout} items={[{ label: 'k', value: 'x'.repeat(200) }]} />);
      const dd = container.querySelector('dd')!;
      expect(dd.className).toContain('ax-break-words');
      expect(dd.className).toContain('ax-min-w-none');
      unmount();
    }
  });
});

describe('Card and InsetBlock', () => {
  it('Card inside Card reports once, even under StrictMode, and still renders', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <StrictMode>
        <Card>
          <Card>inner</Card>
        </Card>
      </StrictMode>,
    );
    expect(screen.getByText('inner')).toBeTruthy();
    const mine = err.mock.calls.filter((c) => c[0] === CARD_MSG);
    expect(mine).toHaveLength(1);
  });

  it('Card inside Card reports once without StrictMode, and not again on re-render', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ui = (
      <Card>
        <Card>inner</Card>
      </Card>
    );
    const { rerender } = render(ui);
    rerender(ui);
    expect(err).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledWith(CARD_MSG);
  });

  it('Card + InsetBlock is allowed, silently', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <Card>
        <InsetBlock>quote</InsetBlock>
      </Card>,
    );
    expect(err).not.toHaveBeenCalled();
  });

  it('InsetBlock inside InsetBlock reports and still renders', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <InsetBlock>
        <InsetBlock>deep</InsetBlock>
      </InsetBlock>,
    );
    expect(screen.getByText('deep')).toBeTruthy();
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0]?.[0])).toContain('InsetBlock');
  });

  it('stays quiet in production', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('NODE_ENV', 'production');
    render(
      <Card>
        <Card>x</Card>
      </Card>,
    );
    expect(err).not.toHaveBeenCalled();
  });

  it('Card label names a region; without it there is no region', () => {
    const { unmount } = render(<Card label="Details">x</Card>);
    expect(within(screen.getByRole('region', { name: 'Details' })).getByText('x')).toBeTruthy();
    unmount();
    render(<Card>x</Card>);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('Card forwards ref to its root', () => {
    // VisualFrame watches the card itself (IntersectionObserver) through this ref, with no wrapper element.
    const plain = createRef<HTMLElement>();
    const a = render(<Card ref={plain}>x</Card>);
    expect(plain.current).not.toBeNull();
    expect(plain.current).toBe(a.container.firstElementChild);
    a.unmount();
    expect(plain.current).toBeNull();
    const named = createRef<HTMLElement>();
    render(
      <Card label="Details" ref={named}>
        x
      </Card>,
    );
    expect(named.current).toBe(screen.getByRole('region', { name: 'Details' }));
  });

  it('a card has no box: no fill, corners, outline, shadow or side padding', () => {
    for (const flush of [false, true]) {
      const { container, unmount } = render(<Card flush={flush}>x</Card>);
      const cls = container.firstElementChild!.className.split(' ');
      expect(cls.filter((c) => /ax-(bg|rounded|border|shadow|px|pl|pr|p)(-|$)/.test(c))).toEqual([]);
      unmount();
    }
  });

  it('a padded card keeps 8px above and below; flush has none', () => {
    const a = render(<Card flush>x</Card>);
    expect(a.container.firstElementChild!.className).not.toMatch(/ax-p[tby]?-/);
    a.unmount();
    const b = render(<Card>x</Card>);
    expect(b.container.firstElementChild!.className.split(' ')).toContain('ax-py-sm');
  });

  it('a flush card cuts nothing off', () => {
    const { container } = render(<Card flush>rows</Card>);
    expect(container.firstElementChild!.className).not.toContain('ax-overflow-hidden');
  });
});

describe('SSR', () => {
  it('renders all four on the server without inline style or errors', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const html = renderToString(
      <Card label="C" flush>
        <Avatar name="Quill Bot" label />
        <KeyValueList items={[{ label: 'a', value: 'b' }]} layout="stacked" />
        <InsetBlock label="I">
          <InsetBlock>nested on the server</InsetBlock>
        </InsetBlock>
        <Card>nested card</Card>
      </Card>,
    );
    expect(html).toContain('QB');
    expect(html).toContain('<dl');
    expect(html).not.toContain('style=');
    expect(err).not.toHaveBeenCalled();
  });
});
