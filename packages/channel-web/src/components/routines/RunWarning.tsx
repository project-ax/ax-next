/**
 * RunWarning — "this run went without a connector", as one quiet line.
 *
 * A routine that went without a connector (its sign-in is missing or has
 * expired) still ran and finished. That is information for the person who owns
 * the agent, not a failure, so it is NOT drawn in the destructive register the
 * `error` line uses: muted text with a small mark in the project's `warning`
 * token — the token `components/workspace/bits.tsx` gives its "Asks you
 * first" hold mark, and `RoutineEditor.tsx`'s invalid-cron hint (:528).
 *
 * UNTRUSTED TEXT. The host builds the sentence from connector names (which an
 * admin or a person authors), strips control / format / bidi characters and
 * caps it at 300 characters — but this still treats it as hostile: it is only
 * ever a React text node, never markup, never markdown. The full sentence is
 * also in `title`, because a list row truncates it to one line. `dir="auto"`
 * lets a right-to-left connector or agent name lay out by its own direction
 * without dragging the surrounding row with it.
 *
 * The mark is decorative (`aria-hidden`); a visually hidden "Warning:" keeps
 * the line from reading as ordinary prose to a screen reader.
 */
import { TriangleAlert } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Text } from '@project-ax/ui';

export function RunWarning({
  text,
  truncate = false,
  className,
}: {
  text: string;
  /** One line with an ellipsis (a list row). Off: wrap, so the whole sentence reads. */
  truncate?: boolean;
  /** Layout only. */
  className?: string;
}) {
  return (
    <span
      data-testid="routine-warning"
      title={text}
      className={cn(
        'flex min-w-0 items-start gap-1 text-[11.5px] text-muted-foreground',
        className,
      )}
    >
      <TriangleAlert aria-hidden="true" className="mt-[2px] size-3 shrink-0 text-warning" />
      <span dir="auto" className={cn('min-w-0', truncate ? 'truncate' : 'break-words')}>
        <Text inline visuallyHidden>Warning: </Text>
        {text}
      </span>
    </span>
  );
}
