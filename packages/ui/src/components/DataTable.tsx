import type { ReactNode } from 'react';
import { AsyncState } from './AsyncState.js';
import type { EmptyStateProps } from './EmptyState.js';

export interface DataTableColumn<R> {
  key: string;
  header: string;
  cell: (row: R) => ReactNode;
  align?: 'start' | 'end';
  /** Read by screen readers, not shown (an actions column). */
  hideHeader?: boolean;
  /** Takes the spare width and wraps; other columns size to content. */
  grow?: boolean;
}

export interface DataTableProps<R> {
  /** Names the table. Package-rendered text: isolated and wrapping. */
  caption: string;
  hideCaption?: boolean;
  columns: readonly DataTableColumn<R>[];
  rows: readonly R[];
  rowKey: (row: R) => string;
  loading: boolean;
  loadingLabel: string;
  error: { message: string; onRetry?: () => void } | null;
  empty: EmptyStateProps;
}

// The container scrolls sideways on its own, so the page never does. It is also the containing block (relative) for the
// absolutely positioned screen-reader-only caption and headers: without it they escape its clip and push the page wide.
const SCROLLER = 'ax-relative ax-min-w-none ax-max-w-full ax-overflow-x-auto';
const TABLE = 'ax-w-full ax-border-collapse ax-text-left ax-font-sans ax-text-body ax-text-fg';
const CAPTION = 'ax-pb-sm ax-text-left ax-font-sans ax-text-body-strong ax-text-fg';
const TEXT = 'ax-min-w-none ax-break-words';
// Only the grow column gets break-anywhere: it lowers min-content width to one character, so a 200-character word wraps
// there instead of widening the table. Other columns keep their words whole (a short date or ID is never split) and the
// container scrolls sideways if they cannot fit.
const GROW = 'ax-w-full ax-break-anywhere';
const CELL = 'ax-break-words ax-align-top ax-px-sm ax-py-sm ax-border-0 ax-border-b ax-border-solid ax-border-line-border';
const HEAD = `${CELL} ax-text-meta ax-font-normal ax-text-fg-muted`;

export function DataTable<R>({ caption, hideCaption, columns, rows, rowKey, loading, loadingLabel, error, empty }: DataTableProps<R>) {
  const status = error ? 'error' : rows.length === 0 ? (loading ? 'loading' : 'empty') : 'ready';
  return (
    <AsyncState status={status} skeleton="rows" loadingLabel={loadingLabel} {...(error ? { error } : {})} empty={empty}>
      <div className={SCROLLER}>
        <table className={TABLE} aria-busy={loading ? 'true' : undefined}>
          <caption className={hideCaption ? 'ax-sr-only' : CAPTION}>
            <bdi className={TEXT}>{caption}</bdi>
          </caption>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.key} scope="col" className={`${HEAD} ${c.align === 'end' ? 'ax-text-right' : 'ax-text-left'}${c.grow ? ` ${GROW}` : ''}`}>
                  {c.hideHeader ? (
                    <span className="ax-sr-only">
                      <bdi className={TEXT}>{c.header}</bdi>
                    </span>
                  ) : (
                    <bdi className={TEXT}>{c.header}</bdi>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={rowKey(row)}>
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={`${CELL} ${c.align === 'end' ? 'ax-text-right' : 'ax-text-left'}${c.grow ? ` ${GROW}` : ''}`}
                  >
                    {c.cell(row)}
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
