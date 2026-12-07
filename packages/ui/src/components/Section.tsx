import { useContext, useId, type ReactNode } from 'react';
import { HeadingLevelContext } from '../internal/heading-level.js';
import { ScopeMarker } from '../internal/ScopeMarker.js';
import { Inline } from '../layout/Inline.js';
import { Stack } from '../layout/Stack.js';
import { Heading } from './Heading.js';
import { Text } from './Text.js';

export interface SectionProps {
  title: ReactNode;
  description?: ReactNode | undefined;
  /** Secondary or quiet controls, to the right of the title. */
  action?: ReactNode | undefined;
  scope?: 'workspace' | undefined;
  /** Keep the heading for screen readers only. */
  titleHidden?: boolean | undefined;
  children: ReactNode;
}

// A titled region. Its heading sits at the level the context gives; everything inside sees the next level down.
export function Section({ title, description, action, scope, titleHidden, children }: SectionProps) {
  const headingId = useId();
  const level = useContext(HeadingLevelContext);
  const heading = (
    <Heading id={headingId} visuallyHidden={titleHidden ?? false}>
      {title}
    </Heading>
  );
  return (
    <section aria-labelledby={headingId}>
      <Stack gap="md">
        <Stack gap="xs">
          <Inline justify={titleHidden ? 'end' : 'between'} wrap>
            {heading}
            {action}
          </Inline>
          {description ? <Text role="meta">{description}</Text> : null}
          {scope === 'workspace' ? <ScopeMarker /> : null}
        </Stack>
        <HeadingLevelContext.Provider value={level + 1}>{children}</HeadingLevelContext.Provider>
      </Stack>
    </section>
  );
}
