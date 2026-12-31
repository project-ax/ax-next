/**
 * A composite: one task's block on Today (TASK-933). A list item of the "Waiting on you" queue that holds a labelled
 * group, named by its own level-2 heading: the task's mark, its name (and the mark's word, for screen readers), and
 * "Task · {agent}". Under the heading: the claim, the body line and the held ask, then the caller's actions, then the
 * approvals raised during its check-ins, indented under the name.
 *
 * A labelled group, not a `<section>`: a labelled section is a region landmark, and Today can hold many blocks. It pads
 * its sides as the list's other rows do. The group is where `returnFocusToConsentRegion` starts walking up
 * from, so it takes the caller's ref.
 *
 * AGENT-WRITTEN TEXT IS DRAWN AS TEXT. The name, the body and the held ask were written by a model or a person; the
 * server fenced each to one line and capped it before it left (`server/routes-workspace.ts`). Here each is only a React
 * text child: never markdown, never `dangerouslySetInnerHTML`. The only attribute built from one is a `title` holding
 * the same words, so a line cut short (the name to one line, the body and the held ask to two) can still be read whole
 * (TASK-436).
 *
 * WRAPPING. Every box between a line and the list item either sits in a stretching column or sets a zero min-width, so a
 * long unbroken token wraps (or, the name, truncates) inside the block on a phone instead of widening the page
 * (`test-utils/flex-shrink.ts` says why).
 */
import type { ReactNode, Ref } from 'react';
import { defineComposite, Text } from '@project-ax/ui';

export interface TodayTaskBlockProps {
  /** The named group, the block's root: returnFocusToConsentRegion walks up from it. */
  groupRef: Ref<HTMLDivElement>;
  /** The heading's id; it names the group. */
  headingId: string;
  /** A StatusMark, or null. Kept on the heading's first line. */
  mark: ReactNode;
  /** The task's name: one line, truncated, with the whole name in its title. */
  name: string;
  /** Said after the name for screen readers only (the mark's word), e.g. ", needs you". */
  state?: string | undefined;
  /** "Task · {agent}": one muted line, truncated, with the whole line in its title. */
  meta: string;
  /** "{agent} thinks this is done.": a strong line under the heading. */
  claim?: string | undefined;
  /** The first line under the heading, clamped to two lines with its whole text in its title; quiet = muted, meta-sized. */
  body?: { text: string; quiet: boolean } | undefined;
  /** The ask held under a miss or a claim: muted, clamped to two lines, with its whole text in its title. */
  held?: string | undefined;
  /** The actions and the reply box (package parts). */
  children: ReactNode;
  /** The approvals' List, indented under the name. */
  approvals?: ReactNode;
}

// A line cut to two, its words in a package Text inside. Text has no title and no clamp, and the preset's meta size
// can't be re-emitted here (composites.css comes after ui.css and would override package elements' font weight).
const CLAMPED = 'ax-pl-xl ax-line-clamp-2 ax-break-words';

export const TodayTaskBlock = defineComposite({
  name: 'TodayTaskBlock',
  purpose:
    'A queue row holding a group named by its own heading (mark, truncated name, meta), with clamped agent-written lines that keep their whole text in a title.',
  render: ({ groupRef, headingId, mark, name, state, meta, claim, body, held, children, approvals }: TodayTaskBlockProps) => (
    <li>
      <div ref={groupRef} role="group" aria-labelledby={headingId} className="ax-min-w-none">
        <div className="ax-flex ax-min-w-none ax-flex-col ax-gap-xs ax-px-md ax-py-md">
          <h2 id={headingId} className="ax-flex ax-min-w-none ax-items-start ax-gap-md">
            {/* As tall as the name's line, so the mark stays on the first line however the heading wraps. */}
            <span className="ax-flex ax-h-xl ax-shrink-0 ax-items-center">{mark}</span>
            {/* At phone width the meta wraps under the name instead of squeezing it. */}
            <span className="ax-flex ax-min-w-none ax-flex-wrap ax-items-center ax-gap-x-sm">
              <span className="ax-min-w-none ax-max-w-full ax-truncate" title={name}>
                <Text role="body-strong" inline>
                  {name}
                </Text>
              </span>
              {/* The mark is `aria-hidden`, so the state is said here (`StatusMark`'s rule). */}
              {state !== undefined && (
                <Text inline visuallyHidden>
                  {state}
                </Text>
              )}
              <span className="ax-min-w-none ax-max-w-full ax-truncate" title={meta}>
                <Text role="meta" inline>
                  {meta}
                </Text>
              </span>
            </span>
          </h2>
          {claim !== undefined && (
            <div className="ax-pl-xl">
              <Text role="body-strong" wrap="words">
                {claim}
              </Text>
            </div>
          )}
          {body !== undefined && (
            <p className={CLAMPED} title={body.text}>
              <Text role={body.quiet ? 'meta' : 'body'} inline>
                {body.text}
              </Text>
            </p>
          )}
          {held !== undefined && (
            <p className={CLAMPED} title={held}>
              <Text role="meta" inline>
                {held}
              </Text>
            </p>
          )}
          {children}
        </div>
        {/* The block's own side padding, then the indent: a List reaches past its column, into the padding. */}
        {approvals !== undefined && (
          <div className="ax-min-w-none ax-px-md">
            <div className="ax-pl-xl">{approvals}</div>
          </div>
        )}
      </div>
    </li>
  ),
});
