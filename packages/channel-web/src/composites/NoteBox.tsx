/**
 * A composite: a note in the thread (`role="note"`, not an assertive alert) (S7b-4).
 *
 * Two places draw one. The read-only note sits in the composer's slot ("This conversation is in Slack. Reply there.").
 * The "you stopped this reply" line sits at the foot of the thread (TASK-688). Both are notes about the conversation,
 * so they say so to assistive tech, and neither is news that interrupts.
 *
 * The read-only note is `focusable`. Stop rides in it while a reply runs, and the button goes when the turn ends. If
 * the reader pressed it and is still on it, focus lands on New chat, or on the note itself when there is no New chat
 * (TASK-1093). So code can focus the note, Tab never stops on it, and keyboard focus draws the package's outline ring
 * around it, so a sighted keyboard user sees where they landed. The stopped line is never a focus target.
 *
 * No package part takes `role="note"`. It draws nothing else: no frame, no spacing.
 */
import type { ReactNode, Ref } from 'react';
import { defineComposite } from '@project-ax/ui';

export interface NoteBoxProps {
  /** Code can focus it (tabIndex=-1, outline ring): the read-only note, where focus lands after Stop. */
  focusable?: boolean;
  noteRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export const NoteBox = defineComposite({
  name: 'NoteBox',
  purpose:
    'A note about the thread (role=note, never an alert); with focusable, the place code hands focus to after Stop when there is no New chat.',
  render: ({ focusable = false, noteRef, children }: NoteBoxProps) => (
    <div
      ref={noteRef}
      role="note"
      tabIndex={focusable ? -1 : undefined}
      className={
        focusable
          ? 'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring'
          : undefined
      }
    >
      {children}
    </div>
  ),
});
