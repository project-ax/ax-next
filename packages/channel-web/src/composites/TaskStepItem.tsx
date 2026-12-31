/**
 * A composite: one step of a task's checklist (TASK-948), a list item of the steps' `List`. In a row: the step's box,
 * its words with whatever goes under them (the hidden "added by" line, the step's editor), and its options.
 *
 * WHO ADDED IT. When the agent added the step, the words carry a package `Tooltip` saying "added by {agent}", so they
 * are a Tab stop (a keyboard user can open it too), with the focus ring. Only then: the Tooltip needs a child that takes
 * focus, and words nobody added, or words hidden while their editor shows, are no Tab stop. The caller says the same in
 * hidden text among `children`, which is what a screen reader hears, so the tooltip repeats nothing.
 *
 * WHILE IT'S REWORDED (`wordsHidden`) the words stay, for screen readers only, and the editor takes their place.
 *
 * WHILE A CHANGE TO IT IS OUT (`busy`) the item is `aria-busy` and dims.
 *
 * AGENT- OR PERSON-WRITTEN TEXT IS DRAWN AS TEXT. `text` is only ever a React text child, in a package `Text`: never
 * markdown, never `dangerouslySetInnerHTML`, and no attribute is built from it.
 *
 * WRAPPING. Each box between the words and the list item sits in a stretching column or sets a zero min-width, so a long
 * unbroken token wraps inside the row on a phone instead of widening the page (`test-utils/flex-shrink.ts` says why).
 */
import type { ReactNode } from 'react';
import { defineComposite, Text, Tooltip } from '@project-ax/ui';

export interface TaskStepItemProps {
  /** The step's box: the package Checkbox, or on a Done task its state as a picture (aria-hidden; the words say it). */
  box: ReactNode;
  /** The step's words, agent- or person-written: one text child, wrapped. */
  text: string;
  /** The words are our stand-in for a step we can't show: muted. */
  missing?: boolean;
  /** Hidden words said before the text ("Done: "), on a Done task. */
  spokenBefore?: string | undefined;
  /** An id for the words (the options menu points at them). */
  textId?: string | undefined;
  /** Who added it. The words become a Tab stop whose package Tooltip says "added by {addedBy}" (side bottom, repeatsName).
   *  The caller says the same in hidden text among `children`, which is what a screen reader hears. */
  addedBy?: string | null | undefined;
  /** The words stay for screen readers only while the step's editor shows in their place; no Tab stop then. */
  wordsHidden?: boolean;
  /** A change to this step is out: aria-busy on the li, and the row dims (the preset's half opacity, keyed to aria-busy). */
  busy?: boolean;
  /** Under the words: the hidden "added by" line and the editor. */
  children?: ReactNode;
  /** At the end of the row: the step's options. */
  options?: ReactNode;
}

// Dimmed while `aria-busy`: the dim follows the state. The bare half-opacity class would be re-emitted after ui.css and
// beat the package's responsive opacity classes (composites-css.test.ts), so it rides on the aria-busy variant.
// It sits straight in a package `List`, which reaches past its column by what a row pads.
const ROW = 'ax-flex ax-min-w-none ax-items-start ax-gap-sm ax-px-md aria-busy:ax-opacity-50';
// As tall as the first line of words with the room above it, so the box sits on it. A picture in it takes the muted
// colour; a checkbox draws in its own. On a phone the options button is 44px tall, so there is more room above: the box,
// the first line and the button share a middle.
const BOX = 'ax-flex ax-h-xl ax-shrink-0 ax-items-center ax-box-content max-md:ax-py-sm md:ax-py-xs ax-text-fg-muted';
const COLUMN = 'ax-flex ax-min-w-none ax-flex-1 ax-flex-col max-md:ax-py-sm md:ax-py-xs';
// The ring and rounding are Text's landing ones (a Tab stop here, not a landing).
const WORDS =
  'ax-rounded-sm focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring';

export const TaskStepItem = defineComposite({
  name: 'TaskStepItem',
  purpose:
    "A step of a task's checklist: its box, its words (a Tab stop for an 'added by' tooltip when the agent added them), an editor and options, dimmed while a change to it is out.",
  render: ({
    box,
    text,
    missing = false,
    spokenBefore,
    textId,
    addedBy,
    wordsHidden = false,
    busy = false,
    children,
    options,
  }: TaskStepItemProps) => {
    const tip = addedBy !== null && addedBy !== undefined && !wordsHidden;
    // Hidden, the words are a package visually hidden Text: its class, re-emitted here, would beat the package's
    // forced-colours borders (composites-css.test.ts).
    const words = wordsHidden ? (
      <Text inline visuallyHidden {...(textId === undefined ? {} : { id: textId })}>
        {spokenBefore}
        {text}
      </Text>
    ) : (
      <span id={textId} tabIndex={tip ? 0 : undefined} className={WORDS}>
        {spokenBefore !== undefined && (
          <Text inline visuallyHidden>
            {spokenBefore}
          </Text>
        )}
        <Text inline wrap="words" role={missing ? 'meta' : 'body'}>
          {text}
        </Text>
      </span>
    );
    return (
      <li aria-busy={busy || undefined} className={ROW}>
        <div className={BOX}>{box}</div>
        <div className={COLUMN}>
          {tip ? (
            <Tooltip label={`added by ${addedBy}`} side="bottom" repeatsName>
              {words}
            </Tooltip>
          ) : (
            words
          )}
          {children}
        </div>
        {options}
      </li>
    );
  },
});
