import type { ReactNode } from 'react';
import { AsyncState } from './AsyncState.js';
import type { EmptyStateProps } from './EmptyState.js';
import { cx } from '../internal/cx.js';

export interface DataTableColumn<R> {
  key: string;
  header: string;
  cell: (row: R) => ReactNode;
  align?: 'start' | 'end';
  /** Read by screen readers, not shown (an actions column). */
  hideHeader?: boolean;
  /** Takes the spare width and wraps; other columns size to content and keep each cell on one line. */
  grow?: boolean;
  /** Lets a column that doesn't grow wrap once it is 240px wide: for text of any length, such as a person's name. */
  wrap?: boolean;
}

export interface DataTableProps<R> {
  /** Names the table. Package-rendered text: isolated and wrapping. */
  caption: string;
  hideCaption?: boolean;
  /** Rows become blocks when the table has less than this much room: 560px, or 'wide' for 800px. For a table whose short columns alone nearly fill a page. */
  stack?: 'narrow' | 'wide';
  columns: readonly DataTableColumn<R>[];
  rows: readonly R[];
  rowKey: (row: R) => string;
  loading: boolean;
  loadingLabel: string;
  error: { message: string; onRetry?: () => void } | null;
  empty: EmptyStateProps;
}

// Short of room of its own (a phone, or a tablet beside a sidebar), each row is a block instead: the first
// column is its heading, the growing one its text, and every other column a line that starts with its header (`cell-label`,
// drawn from data-label by CSS, so the header isn't in the document twice). A `display` other
// than table's own makes browsers drop the table semantics, so every role is written out.
//
// Every class that differs by width says so on both sides (`stacked:` and `tabular:`), never a bare class with a `tabular:` one
// over it. The app loads its composites' stylesheet after this one, and a bare class repeated there would beat the prefixed one.
//
// The container scrolls sideways on its own, so the page never does. It is also the containing block (relative) for the
// absolutely positioned screen-reader-only caption and headers: without it they escape its clip and push the page wide.
const ROOM = { narrow: 'ax-room-narrow', wide: 'ax-room-wide' };
// Full width written out: a measured box takes no width from its content, so an aligned Stack would shrink it to nothing.
const SCROLLER = 'ax-relative ax-w-full ax-min-w-none ax-max-w-full ax-overflow-x-auto';
const TABLE = 'stacked:ax-block ax-w-full ax-border-collapse ax-text-left ax-font-sans ax-text-body ax-text-fg';
const CAPTION = 'stacked:ax-block ax-pb-sm ax-text-left ax-font-sans ax-text-body-strong ax-text-fg';
const TEXT = 'ax-min-w-none ax-break-words';
// Only the grow column gets break-anywhere: it lowers min-content width to one character, so a 200-character word wraps
// there instead of widening the table. Other columns keep their words whole (a short date or ID is never split) and the
// container scrolls sideways if they cannot fit.
const GROW = 'tabular:ax-w-full ax-break-anywhere';
const HEAD =
  'ax-break-words ax-align-top ax-px-sm ax-py-sm ax-border-0 ax-border-b ax-border-solid ax-border-line-border ' +
  'ax-text-meta ax-font-normal ax-text-fg-muted';
// The row draws the divider while it is a block, the cells once they are cells.
const ROW = 'stacked:ax-block stacked:ax-py-sm stacked:ax-border-0 stacked:ax-border-b ax-border-solid ax-border-line-border tabular:ax-border-0';
const CELL =
  'ax-break-words ax-align-top ax-px-sm ax-border-solid ax-border-line-border ' +
  'stacked:ax-flex stacked:ax-items-baseline stacked:ax-gap-sm stacked:ax-py-xs stacked:ax-border-0 tabular:ax-py-sm tabular:ax-border-0 tabular:ax-border-b';

const labelled = <R,>(c: DataTableColumn<R>, i: number): boolean => i > 0 && !c.hideHeader && !c.grow;

/**
 * Rows of facts under column headers. `grow` goes on the one column with free text: it takes the spare width. Other
 * columns fit their content on one line, or wrap at 240px with `wrap`. Short of room, each row becomes a block: the first
 * column is its heading (so make it the row's name), the growing one its text, and the others lines that start with their
 * header.
 */
export function DataTable<R>({ caption, hideCaption, stack = 'narrow', columns, rows, rowKey, loading, loadingLabel, error, empty }: DataTableProps<R>) {
  const status = error ? 'error' : rows.length === 0 ? (loading ? 'loading' : 'empty') : 'ready';
  return (
    <AsyncState status={status} skeleton="rows" loadingLabel={loadingLabel} {...(error ? { error } : {})} empty={empty}>
      <div className={cx(ROOM[stack], SCROLLER)}>
        <table role="table" className={TABLE} aria-busy={loading ? 'true' : undefined}>
          <caption className={hideCaption ? 'ax-sr-only' : CAPTION}>
            <bdi className={TEXT}>{caption}</bdi>
          </caption>
          <thead role="rowgroup" className="stacked:ax-sr-only">
            <tr role="row">
              {columns.map((c) => (
                <th key={c.key} role="columnheader" scope="col" className={`${HEAD} ${c.align === 'end' ? 'ax-text-right' : 'ax-text-left'}${c.grow ? ` ${GROW}` : ''}`}>
                  {c.hideHeader ? (
                    <span className="ax-sr-only">
                      <bdi className={TEXT}>{c.header}</bdi>
                    </span>
                  ) : (
                    <bdi className={c.grow ? TEXT : `${TEXT} tabular:ax-cell-fit`}>{c.header}</bdi>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup" className="stacked:ax-block">
            {rows.map((row) => (
              <tr key={rowKey(row)} role="row" className={ROW}>
                {columns.map((c, i) => (
                  <td
                    key={c.key}
                    role="cell"
                    data-label={labelled(c, i) ? c.header : undefined}
                    className={cx(
                      CELL,
                      labelled(c, i) && 'ax-cell-label',
                      c.align === 'end' && 'tabular:ax-text-right',
                      c.grow ? GROW : !c.wrap && 'tabular:ax-whitespace-nowrap',
                    )}
                  >
                    <div className={cx('ax-min-w-none ax-flex-1', !c.grow && c.wrap && 'tabular:ax-cell-fit')}>{c.cell(row)}</div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AsyncState>
  );
}
