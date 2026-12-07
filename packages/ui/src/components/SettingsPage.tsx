import type { ReactNode } from 'react';
import { PageFrame } from '../internal/page.js';
import type { PageHeaderProps } from '../internal/PageHeader.js';

export interface SettingsPageProps extends PageHeaderProps {
  children: ReactNode;
}

/**
 * A page of settings to read and change: Storage, Models, Slack. The `content` column (a reading width), one header
 * (the page's only h1) and a body that opens at h2. Never renders inside another page.
 */
export function SettingsPage(props: SettingsPageProps) {
  return <PageFrame name="SettingsPage" width="content" {...props} />;
}
