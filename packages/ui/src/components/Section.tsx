import { useContext, useId, type ReactNode, type Ref } from 'react';
import type { SpaceToken } from '../foundation/tokens.js';
import { ColumnGapContext } from '../internal/column-gap.js';
import { cx } from '../internal/cx.js';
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
  /** A caller that moves focus to the title (a removal fallback). The heading takes `tabIndex={-1}` only when this is given; Section never focuses itself. */
  titleRef?: Ref<HTMLHeadingElement> | undefined;
  children: ReactNode;
}

// What a section adds above itself so its title has 24px or more over it, by the gap its column already leaves. A title
// sits nearer to its own lines than to the block before it. The first thing in its column adds nothing.
const ROOM: Record<SpaceToken, string | false> = {
  none: 'not-first:ax-mt-xl',
  xs: 'not-first:ax-mt-xl',
  sm: 'not-first:ax-mt-lg',
  md: 'not-first:ax-mt-md',
  lg: 'not-first:ax-mt-sm',
  xl: false,
  section: false,
};

// A titled region. Its heading sits at the level the context gives; everything inside sees the next level down.
export function Section({ title, description, action, scope, titleHidden, titleRef, children }: SectionProps) {
  const headingId = useId();
  const level = useContext(HeadingLevelContext);
  const gap = useContext(ColumnGapContext);
  const heading = (
    <Heading
      id={headingId}
      visuallyHidden={titleHidden ?? false}
      {...(titleRef !== undefined ? { ref: titleRef, tabIndex: -1 as const } : {})}
    >
      {title}
    </Heading>
  );
  const body = <HeadingLevelContext.Provider value={level + 1}>{children}</HeadingLevelContext.Provider>;
  // A hidden title with nothing beside or under it sits outside the Stack: inside it, even a 0px-tall wrapper is a
  // flex item, and the Stack draws its gap between that and the body. Out here the (absolute) heading costs no space.
  if (titleHidden && !action && !description && scope !== 'workspace') {
    return (
      <section aria-labelledby={headingId}>
        {heading}
        <Stack gap="md">{body}</Stack>
      </section>
    );
  }
  return (
    <section aria-labelledby={headingId} className={cx(!titleHidden && ROOM[gap]) || undefined}>
      <Stack gap="md">
        <Stack gap="xs">
          {titleHidden && !action ? (
            heading
          ) : (
            <Inline justify={titleHidden ? 'end' : 'between'} wrap>
              {heading}
              {action}
            </Inline>
          )}
          {description ? <Text role="meta">{description}</Text> : null}
          {scope === 'workspace' ? <ScopeMarker /> : null}
        </Stack>
        {body}
      </Stack>
    </section>
  );
}
