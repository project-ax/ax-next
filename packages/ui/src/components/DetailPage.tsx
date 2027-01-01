import type { ReactNode } from 'react';
import { PageFrame } from '../internal/page.js';
import type { PageBack } from '../internal/BackLink.js';
import type { PageHeaderProps } from '../internal/PageHeader.js';

export interface DetailPageProps extends Omit<PageHeaderProps, 'back'> {
  /** Where this thing lives: a detail page is always reached from somewhere, so back is required. */
  back: PageBack;
  children: ReactNode;
}

/**
 * One thing, in full: a task, a skill, a connector. The `wide` column, one header (the page's only h1) with its back
 * and status, and a body that opens at h2. Never renders inside another page.
 */
export function DetailPage(props: DetailPageProps) {
  return <PageFrame name="DetailPage" {...props} />;
}
