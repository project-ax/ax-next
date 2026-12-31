// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Section, WorkspacePage } from '../index.js';

afterEach(cleanup);

const column = (aside: Record<string, unknown>) => (
  <WorkspacePage title="Quill" body="fill" aside={aside as never}>
    x
  </WorkspacePage>
);

describe('WorkspacePage titled aside', () => {
  it('a titled column draws a level-2 heading with meta beside it; content opens at level 3', () => {
    render(
      column({ label: 'Files', title: 'Files', meta: '3 files', content: <Section title="Reports"><p>r</p></Section> }),
    );
    const aside = screen.getByRole('complementary', { name: 'Files' });
    const h = within(aside).getByRole('heading', { level: 2, name: 'Files' });
    expect(within(aside).getByText('3 files').parentElement).toBe(h.parentElement);
    expect(within(aside).getByRole('heading', { level: 3, name: 'Reports' })).toBeTruthy();
  });

  it('without meta the heading is alone in its row', () => {
    render(column({ label: 'Files', title: 'Files', content: <p>r</p> }));
    const h = within(screen.getByRole('complementary', { name: 'Files' })).getByRole('heading', { level: 2 });
    expect(h.parentElement!.children.length).toBe(1);
  });

  it('an untitled column opens its content at level 2', () => {
    render(column({ label: 'Files', content: <Section title="report.md"><p>r</p></Section> }));
    const aside = screen.getByRole('complementary', { name: 'Files' });
    const hs = within(aside).getAllByRole('heading');
    expect(hs.length).toBe(1);
    expect(within(aside).getByRole('heading', { level: 2, name: 'report.md' })).toBeTruthy();
  });

  it('adds no control of its own', () => {
    render(column({ label: 'Files', title: 'Files', content: <p>r</p> }));
    expect(within(screen.getByRole('complementary', { name: 'Files' })).queryAllByRole('button')).toEqual([]);
  });

  it('the content box is the panel scroller', () => {
    render(column({ label: 'Files', title: 'Files', content: <p>r</p> }));
    const aside = screen.getByRole('complementary', { name: 'Files' });
    const box = screen.getByText('r').closest('.ax-overflow-y-auto');
    expect(box).not.toBeNull();
    expect(aside.contains(box)).toBe(true);
  });
});

describe('WorkspacePage titled sheet', () => {
  const sheet = (extra: Record<string, unknown>) => ({
    label: 'Memory',
    presentation: 'sheet',
    onClose: vi.fn(),
    title: 'Memory',
    ...extra,
  });
  const page = (aside?: Record<string, unknown>) => (
    <WorkspacePage title="Quill" body="fill" actions={<button type="button">Memory</button>} aside={aside as never}>
      <input aria-label="Message" />
    </WorkspacePage>
  );

  it('is named "Memory panel", holds the level-2 heading, and focuses the content control, not Close', async () => {
    const { rerender } = render(page());
    act(() => screen.getByRole('button', { name: 'Memory' }).focus());
    rerender(page(sheet({ content: <button type="button">Fix</button> })));
    const dialog = screen.getByRole('dialog', { name: 'Memory panel' });
    expect(within(dialog).getByRole('heading', { level: 2, name: 'Memory' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Fix' })));
  });

  it('with no control in the content, focus lands on the dialog', async () => {
    render(page(sheet({ content: <p>text</p> })));
    const dialog = screen.getByRole('dialog', { name: 'Memory panel' });
    await waitFor(() => expect(document.activeElement).toBe(dialog));
  });

  it('ownClose drops Close and its room; otherwise the row leaves room for Close', () => {
    const { rerender } = render(page(sheet({ ownClose: true, content: <p>t</p> })));
    let dialog = screen.getByRole('dialog', { name: 'Memory panel' });
    expect(within(dialog).queryByRole('button', { name: 'Close' })).toBeNull();
    let h = within(dialog).getByRole('heading', { level: 2, name: 'Memory' });
    expect(h.parentElement!.parentElement!.children.length).toBe(1);
    rerender(page(sheet({ content: <p>t</p> })));
    dialog = screen.getByRole('dialog', { name: 'Memory panel' });
    h = within(dialog).getByRole('heading', { level: 2, name: 'Memory' });
    expect(h.parentElement!.parentElement!.children.length).toBe(2);
  });
});

describe('WorkspacePage aside: tint and shadow instead of lines', () => {
  const tokens = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);
  // High contrast drops backgrounds and shadows, so the edge is drawn there and only there.
  const HIGH_CONTRAST_EDGE = 'forced-colors:ax-border-l';

  it('a column sits on the rail tint, with no line', () => {
    render(column({ label: 'Files', content: <p>r</p> }));
    const aside = screen.getByRole('complementary', { name: 'Files' });
    expect(tokens(aside)).toContain('ax-bg-canvas');
    expect(tokens(aside).filter((c) => /^ax-border-[tblr]$/.test(c))).toEqual([]);
    expect(tokens(aside)).toContain(HIGH_CONTRAST_EDGE);
  });

  it('a sheet over the page has the shadow only, no line', () => {
    render(column({ label: 'Files', presentation: 'sheet', onClose: vi.fn(), content: <p>r</p> }));
    const dialog = screen.getByRole('dialog', { name: 'Files panel' });
    expect(tokens(dialog)).toEqual(expect.arrayContaining(['ax-bg-surface', 'ax-shadow-overlay']));
    expect(tokens(dialog).filter((c) => /^ax-border-[tblr]$/.test(c))).toEqual([]);
    expect(tokens(dialog)).toContain(HIGH_CONTRAST_EDGE);
  });
});
