/**
 * A composite: the box one prose field of a task brief sits in (TASK-906, S7b-3).
 *
 * A brief's two prose fields, what the agent will do and how they'll know it's going well, keep the agent's own line
 * breaks: the words are a package `Text` that keeps them and wraps a long run. The server sends every valid brief
 * whole, however long, because the person is approving all of it. So past a screenful the box scrolls, the way the
 * request block's input does, and the buttons stay near the question they answer.
 *
 * On systems that hide scrollbars nothing in the box says it scrolls. The caller measures the box through its ref and
 * says so under it, as the box's next sibling, when the text runs past what the box shows. Tests find each field by
 * its test id. The box sets no tabindex of its own.
 *
 * Its height cap is about the cascade, not the look (`composites-css.test.ts`; Tailwind scans this comment too, so the
 * classes are described here, not named). The box grows to the height a composer grows to, 320px or 40% of a short
 * screen, and then scrolls. The code block's 20rem cap would do the same job, but composites.css loads after ui.css,
 * and that class re-emitted here would beat the composer's own cap from the md breakpoint up.
 *
 * The words are agent-authored, and they are one text child, never markup: `<img>` stays those five characters.
 */
import type { Ref } from 'react';
import { defineComposite, Text } from '@project-ax/ui';

export interface TaskProseBoxProps {
  /** The box, for the caller to measure. */
  boxRef: Ref<HTMLDivElement>;
  /** What tests find the field by. */
  testId: string;
  /** The field's text, as the agent wrote it. */
  children: string;
}

export const TaskProseBox = defineComposite({
  name: 'TaskProseBox',
  purpose:
    "A run of a task brief's prose in a box that scrolls past a screenful and keeps the agent's line breaks, leaving its overflow note to the caller.",
  render: ({ boxRef, testId, children }: TaskProseBoxProps) => (
    <div ref={boxRef} data-testid={testId} className="ax-max-h-composer ax-overflow-y-auto">
      <Text wrap="lines">{children}</Text>
    </div>
  ),
});
