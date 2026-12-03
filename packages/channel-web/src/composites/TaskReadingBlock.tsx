/**
 * A composite: the agent's reading on a task's own page (TASK-952): the latest number the
 * agent reported, with its label, then a small line of the earlier readings
 * under that label, with the same values in words for screen readers. Since
 * the minimal redesign (2026-10-29) it is one row under the latest update:
 * the number, its label, muted, and the line at the end.
 *
 * ALWAYS THE AGENT'S. The (hidden) heading says "{agent}’s reading": a number the agent
 * reported at a check-in, never one ax measured or checked. Design §3 allows
 * counting, not progress bars or time estimates, so there is no fill, axis,
 * target line, percentage or forecast. The label is agent-written: the server
 * fenced it to one line of at most 40 code points (`server/routes-workspace.ts`),
 * and here it is only ever a React text child, so `<img>` shows as those
 * characters.
 *
 * The line is decorative (`aria-hidden`): "Earlier: …", a small muted row
 * under it, prints the same values for everyone, and stands in for a hover
 * layer.
 */
import { useId } from 'react';
import { defineComposite, Heading, Inline, Stack, Text } from '@project-ax/ui';
import { formatReading, readingTrend, sparklinePoints } from '@/lib/task-reading';
import type { TaskDetailReport, TaskUpdate } from '@/lib/workspace-types';

const SPARK_W = 96;
const SPARK_H = 24;
const SPARK_PAD = 2;

/** The trend as a picture: one muted line, no axes, fill, target or forecast (house rules, §3). Decorative: the same values are printed as text. */
function ReadingSparkline({ values }: { values: readonly number[] }) {
  return (
    <svg
      width={SPARK_W}
      height={SPARK_H}
      viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
      aria-hidden="true"
      focusable="false"
      className="ax-shrink-0 ax-text-fg-muted"
    >
      <polyline
        points={sparklinePoints(values, SPARK_W, SPARK_H, SPARK_PAD)}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface TaskReadingBlockProps {
  agentName: string;
  task: TaskDetailReport | null;
  updates: readonly TaskUpdate[];
}

/** TASK-952. The agent's latest reading and the earlier ones under its label. Always "{agent}’s reading": a number the agent reported, never one ax measured. Nothing when the latest report has none. */
export const TaskReadingBlock = defineComposite({
  name: 'TaskReadingBlock',
  purpose: 'An agent-reported number and its label, with a decorative trend line and the earlier values in words.',
  render: ({ agentName, task, updates }: TaskReadingBlockProps) => {
    const headingId = useId();
    const noteId = useId();
    const reading = task?.reading ?? null;
    if (task === null || reading === null) return null;
    const trend = readingTrend(task, updates);
    const earlier = trend.slice(0, -1);
    const note = `These are the numbers ${agentName} reported at each check-in.`;
    return (
      <section aria-labelledby={headingId} aria-describedby={noteId}>
        <Heading id={headingId} visuallyHidden>
          {`${agentName}’s reading`}
        </Heading>
        <Stack gap="xs">
          <Inline wrap gap="md">
            {/* Not Inline: this group must shrink (min-width 0) so a long unbroken label wraps instead of widening the page. */}
            <p className="ax-flex ax-min-w-none ax-items-baseline ax-gap-sm">
              <span className="ax-text-title ax-text-fg ax-tabular-nums">{formatReading(reading.value)}</span>
              <span className="ax-min-w-none ax-break-words">
                <Text role="meta" inline>
                  {reading.label}
                </Text>
              </span>
            </p>
            {trend.length >= 2 && (
              <span className="ax-ml-auto">
                <ReadingSparkline values={trend} />
              </span>
            )}
          </Inline>
          {/* The trend's values in words, seen and heard: the line above is only its picture. */}
          {earlier.length > 0 && (
            <Text role="caption">{`Earlier: ${earlier.map((value) => formatReading(value)).join(' · ')}`}</Text>
          )}
        </Stack>
        <Text id={noteId} visuallyHidden>
          {note}
        </Text>
      </section>
    );
  },
});
