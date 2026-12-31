// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataTable, type DataTableProps } from '../index.js';

afterEach(cleanup);

interface Row {
  id: string;
  name: string;
  note: string;
}
const rows: Row[] = [
  { id: '1', name: 'Alpha', note: 'first' },
  { id: '2', name: 'Beta', note: 'second' },
];

function table(over: Partial<DataTableProps<Row>> = {}) {
  const props: DataTableProps<Row> = {
    caption: 'Facts',
    columns: [
      { key: 'name', header: 'Name', cell: (r) => r.name },
      { key: 'note', header: 'Note', cell: (r) => r.note, grow: true },
      { key: 'actions', header: 'Actions', cell: () => <button type="button">Edit</button>, hideHeader: true, align: 'end' },
    ],
    rows,
    rowKey: (r) => r.id,
    loading: false,
    loadingLabel: 'Loading facts…',
    error: null,
    empty: { title: 'No facts yet' },
    ...over,
  };
  return render(<DataTable {...props} />);
}

describe('DataTable', () => {
  it('a captioned table: headers in column order, header row first', () => {
    table();
    const t = screen.getByRole('table', { name: 'Facts' });
    expect(within(t).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Name', 'Note', 'Actions']);
    const rowEls = screen.getAllByRole('row');
    expect(within(rowEls[0]!).getAllByRole('columnheader')).toHaveLength(3);
    expect(rowEls).toHaveLength(3);
    for (const h of screen.getAllByRole('columnheader')) expect(h.getAttribute('scope')).toBe('col');
    expect(within(rowEls[1]!).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Alpha', 'first', 'Edit']);
  });

  it('draws no lines, as a table or as stacked rows', () => {
    table();
    for (const el of [document.querySelector('table')!, ...document.querySelectorAll('table *')]) {
      expect((el.getAttribute('class') ?? '').split(/\s+/).filter((c) => /(^|:)ax-(border|divide)-(?!collapse)/.test(c))).toEqual([]);
    }
  });

  // The words start, and the last column ends, where the heading above the table does.
  it('pads between columns, never outside the first and last', () => {
    table();
    const sides = (el: Element) =>
      (el.getAttribute('class') ?? '').split(/\s+/).filter((c) => /(^|:)ax-(p|px|pl|pr)-/.test(c) && !c.startsWith('stacked:'));
    for (const role of ['columnheader', 'cell']) {
      const [first, middle, last] = screen.getAllByRole(role);
      expect(sides(first!)).toEqual(['tabular:ax-pl-none', 'tabular:ax-pr-sm']);
      expect(sides(middle!)).toEqual(['tabular:ax-pl-sm', 'tabular:ax-pr-sm']);
      expect(sides(last!)).toEqual(['tabular:ax-pl-sm', 'tabular:ax-pr-none']);
    }
    for (const cell of screen.getAllByRole('cell')) expect(cell.className.split(/\s+/)).toContain('stacked:ax-px-none');
  });

  it('its scroller leaves room for the focus ring of a button at the end of a row', () => {
    table();
    const scroller = screen.getByRole('table').parentElement!.className.split(/\s+/);
    expect(scroller).toEqual(expect.arrayContaining(['ax-box-content', '-ax-mx-xs', 'ax-px-xs']));
  });

  it('stacked rows are 24px apart', () => {
    table();
    const body = document.querySelector('tbody')!.className.split(/\s+/);
    expect(body).toEqual(expect.arrayContaining(['stacked:ax-flex', 'stacked:ax-flex-col', 'stacked:ax-gap-xl']));
    // The gap is all there is between two rows: neither pads itself.
    for (const row of screen.getAllByRole('row').slice(1)) expect(row.className).not.toMatch(/ax-p[ytb]?-/);
  });

  it('hideCaption keeps the name; hideHeader keeps the header for screen readers', () => {
    table({ hideCaption: true });
    expect(screen.getByRole('table', { name: 'Facts' })).toBeTruthy();
    const cap = document.querySelector('caption')!;
    expect(cap.className).toContain('ax-sr-only');
    const actions = screen.getByRole('columnheader', { name: 'Actions' });
    expect(actions.querySelector('.ax-sr-only')?.textContent).toBe('Actions');
    expect(screen.getByRole('columnheader', { name: 'Name' }).querySelector('.ax-sr-only')).toBeNull();
  });

  it('the scroll container is the containing block for its screen-reader-only caption and headers', () => {
    // They are absolutely positioned; a static scroller lets them escape its clip and the page scrolls sideways at 390.
    table({ hideCaption: true });
    const scroller = screen.getByRole('table', { name: 'Facts' }).parentElement!;
    expect(scroller.className).toContain('ax-overflow-x-auto');
    expect(scroller.className.split(/\s+/)).toContain('ax-relative');
  });

  it('a visible caption is not screen-reader-only', () => {
    table();
    expect(document.querySelector('caption')!.className).not.toContain('ax-sr-only');
  });

  it('loading without rows shows a status with the loading label; loading with rows keeps the rows with aria-busy', () => {
    const { rerender } = table({ rows: [], loading: true });
    expect(screen.getByRole('status').textContent).toContain('Loading facts…');
    expect(screen.queryByRole('table')).toBeNull();
    cleanup();
    table({ loading: true });
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('table').getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText('Alpha')).toBeTruthy();
    void rerender;
  });

  it('a table that is not loading has no aria-busy', () => {
    table();
    expect(screen.getByRole('table').getAttribute('aria-busy')).toBeNull();
  });

  it('error shows a danger notice whose Try again calls onRetry', () => {
    const onRetry = vi.fn();
    table({ error: { message: 'Could not load facts', onRetry } });
    expect(screen.getByText('Could not load facts')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('error wins over loading and rows; without onRetry there is no Try again', () => {
    table({ loading: true, error: { message: 'Nope' } });
    expect(screen.getByText('Nope')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('empty shows the EmptyState', () => {
    table({ rows: [], empty: { title: 'No facts yet', description: 'Add one.' } });
    expect(screen.getByText('No facts yet')).toBeTruthy();
    expect(screen.getByText('Add one.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('cell text stays text and a long word wraps in a grow column', () => {
    const long = 'J'.repeat(200);
    table({ rows: [{ id: '1', name: '<img src=x onerror=alert(1)>', note: long }] });
    const cell = screen.getByText(long).closest('td')!;
    expect(cell.className).toContain('ax-break-words');
    expect(cell.className).toContain('ax-w-full');
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(screen.getByRole('table').parentElement!.className).toContain('ax-overflow-x-auto');
    expect(cell.className).toContain('ax-align-top');
  });

  it('only the grow column breaks anywhere; other cells and headers keep words whole', () => {
    table();
    const cells = (name: string) => {
      const idx = ['Name', 'Note', 'Actions'].indexOf(name);
      return [screen.getAllByRole('columnheader')[idx]!, ...screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[idx]!)];
    };
    for (const el of cells('Note')) expect(el.className).toContain('ax-break-anywhere');
    for (const el of [...cells('Name'), ...cells('Actions')]) {
      expect(el.className).not.toContain('ax-break-anywhere');
      expect(el.className).toContain('ax-break-words');
    }
  });

  it('as blocks: roles are written out, and the first, growing and hidden-header columns have no label', () => {
    const { container } = table({
      columns: [
        { key: 'name', header: 'Name', cell: (r) => r.name },
        { key: 'note', header: 'Note', cell: (r) => r.note, grow: true },
        { key: 'by', header: 'By', cell: () => 'Sam' },
        { key: 'actions', header: 'Actions', cell: () => 'Edit', hideHeader: true },
      ],
    });
    // jsdom applies no CSS, so it would find these roles anyway: check they are written, for when display isn't a table's.
    expect(container.querySelector('table')!.getAttribute('role')).toBe('table');
    expect([...container.querySelectorAll('thead, tbody')].map((g) => g.getAttribute('role'))).toEqual(['rowgroup', 'rowgroup']);
    expect([...container.querySelectorAll('th')].every((h) => h.getAttribute('role') === 'columnheader')).toBe(true);
    expect([...container.querySelectorAll('tr')].every((r) => r.getAttribute('role') === 'row')).toBe(true);
    const cells = [...container.querySelectorAll('tbody tr:first-child td')];
    expect(cells.every((c) => c.getAttribute('role') === 'cell')).toBe(true);
    expect(cells.map((c) => c.getAttribute('data-label'))).toEqual([null, null, 'By', null]);
  });

  it('a cell keeps to one line unless its column grows or wraps', () => {
    table({
      columns: [
        { key: 'name', header: 'Name', cell: (r) => r.name },
        { key: 'by', header: 'By', cell: () => 'Someone', wrap: true },
        { key: 'note', header: 'Note', cell: (r) => r.note, grow: true },
      ],
    });
    const cells = within(screen.getAllByRole('row')[1]!).getAllByRole('cell');
    expect(cells.map((c) => c.className.includes('ax-whitespace-nowrap'))).toEqual([true, false, false]);
  });

  it('the caption and column headers are bdi-isolated and wrap', () => {
    table({ caption: 'K'.repeat(200) });
    const cap = document.querySelector('caption')!;
    const bdi = cap.querySelector('bdi')!;
    expect(bdi.className).toContain('ax-break-words');
    expect(bdi.textContent).toBe('K'.repeat(200));
    const th = screen.getByRole('columnheader', { name: 'Name' });
    expect(th.querySelector('bdi')?.className).toContain('ax-break-words');
  });
});
