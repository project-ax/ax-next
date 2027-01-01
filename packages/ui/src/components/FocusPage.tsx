import type { ReactElement, ReactNode } from 'react';
import { ColumnGapContext } from '../internal/column-gap.js';
import { FullScreenFrame } from '../internal/full-screen.js';
import { HeadingLevelContext } from '../internal/heading-level.js';
import { Heading } from './Heading.js';
import { Text } from './Text.js';

export interface FocusPageProps {
  /** The page's one h1. Text, or inline markup: a sentence naming untrusted things puts each name in its own <bdi>. */
  title: string | ReactElement;
  /** Under the title, in meta text. */
  description?: ReactNode | undefined;
  /** Above everything, centred. A slot: operator branding lives in the app (spec §5.3). */
  brand?: ReactNode | undefined;
  /** A numbered flow: "Step {current} of {total}", above the title and outside the h1. */
  step?: { current: number; total: number } | undefined;
  children?: ReactNode;
}

// The auto margins centre the column vertically while it fits; on a taller page they collapse to 0, so the top is never clipped.
const COLUMN = 'ax-mx-auto ax-my-auto ax-flex ax-w-full ax-max-w-form ax-flex-col ax-gap-xl ax-py-section';
const TITLE_BLOCK = 'ax-flex ax-flex-col ax-items-center ax-gap-sm ax-text-center ax-break-anywhere';
const BODY = 'ax-flex ax-flex-col ax-gap-lg';

/**
 * A screen with one job, alone on it: Login, setup, a loading screen, an error, a consent. The whole screen (its own
 * main landmark, never inside AppShell or another page), one centred form-width column, the page's only h1. The body
 * opens at h2. The title takes no focus: a caller that wants it moves it.
 */
export function FocusPage({ title, description, brand, step, children }: FocusPageProps) {
  return (
    <FullScreenFrame name="FocusPage">
      <div className={COLUMN}>
        <div className={TITLE_BLOCK}>
          {brand}
          {step ? <Text role="caption">{`Step ${step.current} of ${step.total}`}</Text> : null}
          <HeadingLevelContext.Provider value={1}>
            <Heading>{title}</Heading>
          </HeadingLevelContext.Provider>
          {description ? <Text role="meta">{description}</Text> : null}
        </div>
        {children ? (
          <HeadingLevelContext.Provider value={2}>
            <div className={BODY}>
              <ColumnGapContext.Provider value="lg">{children}</ColumnGapContext.Provider>
            </div>
          </HeadingLevelContext.Provider>
        ) : null}
      </div>
    </FullScreenFrame>
  );
}
