import type { ReactNode } from 'react';
import { PageFrame } from '../internal/page.js';
import type { PageHeaderProps } from '../internal/PageHeader.js';

export interface ListPageProps extends PageHeaderProps {
  children: ReactNode;
}

/**
 * A page of things to scan: Skills, Agents, Routines, Tasks. The `wide` column, one header (the page's only h1) and a
 * body that opens at h2. Never renders inside another page.
 */
export function ListPage(props: ListPageProps) {
  return <PageFrame name="ListPage" width="wide" {...props} />;
}
