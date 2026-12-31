import type { ReactNode } from 'react';
import { ColumnGapContext } from '../internal/column-gap.js';
import { FullScreenFrame } from '../internal/full-screen.js';
import { HeadingLevelContext } from '../internal/heading-level.js';
import { PageHeader, type PageHeaderProps } from '../internal/PageHeader.js';

export interface BasePageProps extends Pick<PageHeaderProps, 'title' | 'description' | 'primaryAction'> {
  children: ReactNode;
}

const COLUMN = 'ax-mx-auto ax-flex ax-w-full ax-max-w-wide ax-flex-1 ax-flex-col';
// A flex column that grows, so a preview in the body fills the window instead of collapsing to its minimum.
const BODY = 'ax-flex ax-flex-1 ax-flex-col ax-gap-lg ax-pb-section';

/**
 * A page that shows one thing outside the app: a shared artifact. The whole screen (its own main landmark, never inside
 * AppShell or another page), the `wide` column, one header (the page's only h1, no nav trigger) and a body that grows
 * to fill the screen and opens at h2.
 */
export function BasePage({ title, description, primaryAction, children }: BasePageProps) {
  return (
    <FullScreenFrame name="BasePage">
      <div className={COLUMN}>
        <PageHeader title={title} description={description} primaryAction={primaryAction} sticky={false} />
        <HeadingLevelContext.Provider value={2}>
          <div className={BODY}>
            <ColumnGapContext.Provider value="lg">{children}</ColumnGapContext.Provider>
          </div>
        </HeadingLevelContext.Provider>
      </div>
    </FullScreenFrame>
  );
}
