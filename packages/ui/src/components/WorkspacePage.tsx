import type { ReactNode } from 'react';
import { WorkspaceFrame } from '../internal/page.js';
import type { WorkspaceAside } from '../internal/page.js';
import type { PageHeaderProps } from '../internal/PageHeader.js';

export interface WorkspacePageProps extends PageHeaderProps {
  /** `scroll` (default): the body scrolls in the `wide` column. `fill`: the body is a bounded flex column and its child scrolls itself (a Thread). */
  body?: 'scroll' | 'fill' | undefined;
  /** Above the body, in the `wide` column; never scrolls. Read failures and notes about the body. */
  top?: ReactNode | undefined;
  /** Below the body, in the `wide` column; never scrolls. Today's composer. */
  footer?: ReactNode | undefined;
  /** A side panel. A column beside the whole frame (header to footer) by default; with `presentation: 'sheet'`, a
   *  modal sheet at the right edge that reports Escape, a click outside and Close to `onClose`. The caller picks the
   *  presentation by its own breakpoint (the agent view: a sheet below `lg`). The panel pads its content and scrolls it.
   *  With `title` it draws a heading row (the title at level 2, `meta` beside it, clear of the sheet's Close) and its
   *  content opens at level 3; without one, the content opens at level 2. */
  aside?: WorkspaceAside | undefined;
  /** `compact`: a one-line header bar (the agent view). No description and no `back` (neither is rendered); the
   *  title truncates on one line with its full text in `title`. */
  density?: 'default' | 'compact' | undefined;
  children: ReactNode;
}

export type { WorkspaceAside };

/**
 * A working surface: Today, a task check-in, the agent view. The header (the page's only h1), `top` and `footer` stay
 * put; only the body between them scrolls, or, with `body="fill"`, hands scrolling to its child. Flipping `body`,
 * `aside`, `density` or the shell's `compact` changes only classes and optional slots in fixed positions, so a
 * half-typed message or a streaming reply survives. Never renders inside another page.
 */
export function WorkspacePage({ body = 'scroll', top, footer, ...props }: WorkspacePageProps) {
  return <WorkspaceFrame body={body} top={top} footer={footer} {...props} />;
}
