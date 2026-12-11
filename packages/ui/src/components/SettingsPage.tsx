import type { ReactNode } from 'react';
import { PageFrame } from '../internal/page.js';
import type { PageHeaderProps } from '../internal/PageHeader.js';

export interface SettingsPageProps extends PageHeaderProps {
  /** A section menu (a NavSection) beside the body. The caller passes it only where there is room; below that it
   *  shows the menu as the page's body instead. With nav, the column is `wide`. */
  nav?: ReactNode | undefined;
  children: ReactNode;
}

/**
 * A page of settings to read and change: Storage, Models, Slack. The `content` column (a reading width; `wide` when
 * `nav` sits beside the body), one header (the page's only h1) and a body that opens at h2. `nav` is an optional slot
 * in a fixed place, so the body keeps its DOM, and an unsaved field its value, when `nav` comes and goes.
 * Never renders inside another page.
 */
export function SettingsPage({ nav, ...props }: SettingsPageProps) {
  return <PageFrame name="SettingsPage" width={nav ? 'wide' : 'content'} nav={nav} {...props} />;
}
