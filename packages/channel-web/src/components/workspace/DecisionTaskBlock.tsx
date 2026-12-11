/**
 * DecisionTaskBlock — the brief a held call writes, in its own fields
 * (TASK-906).
 *
 * When an agent asks to start a task (either kind, TASK-948), or to change
 * a routine's name, instructions or going-well-when, the request block shows
 * the whole call as JSON, cut short past 2000 characters. That isn't how a
 * person reads a brief, and it isn't all of it. This block shows what they're
 * really agreeing to, whole: the task's name, what the agent will do, how
 * they'll know it's going well, and when it checks in. A change shows only the
 * fields it changes, under "What changes", whatever the routine is (the server
 * can't tell an existing task from a repeat routine).
 *
 * It sits ABOVE the request block, never instead of it: the fields it leaves
 * out (description, enabled, active hours) are approved too. Both renderers of
 * an open decision, the in-thread `ApprovalCard` and the Today queue's
 * `DecisionRow`, draw this one block, so they can't disagree.
 *
 * EVERY VALUE HERE IS AGENT-AUTHORED DATA, not our voice. The server fenced and
 * capped each one (`wireTask` in `server/routes-workspace.ts`), and this draws
 * them as plain React text: no markdown, no HTML, and no attribute built from
 * them. `**bold**` stays two asterisks either side, and `<img>` stays text.
 */
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { CustomSection, InsetBlock, KeyValueList, Text } from '@project-ax/ui';
import { DecisionScope } from '@/composites/DecisionScope';
import { TaskProseBox } from '@/composites/TaskProseBox';
import { TASK_KIND_LABELS } from '@/lib/task-kinds';
import type { DecisionTask } from '@/lib/workspace-types';
import { DECISION_REQUEST_PROVENANCE } from './DecisionRequestBlock';

export const DECISION_TASK_HEADING_START = 'The task';
export const DECISION_TASK_HEADING_CHANGE = 'What changes';
export const DECISION_TASK_KIND_LABEL = 'Kind';
export const DECISION_TASK_NAME_LABEL = 'Name';
export function decisionTaskInstructionsLabel(agentName: string): string {
  return `What ${agentName} will do`;
}
export const DECISION_TASK_GOOD_WHEN_LABEL = 'Going well when';
export const DECISION_TASK_CHECKS_IN_LABEL = 'Checks in';
export const DECISION_TASK_TRUNCATED = 'This is only the beginning. The full text is longer.';
/**
 * How many lines the prose box shows before it scrolls, at most: it grows to
 * 320px (`ax-max-h-composer`: less on a short screen, where it's 40% of the
 * viewport) and a line of body text (`ax-text-body`) is 22px, so fourteen fit
 * and the fifteenth doesn't.
 */
export const DECISION_TASK_VISIBLE_LINES = 14;
/**
 * Where a line is taken to wrap, in columns, when the text alone has to say
 * whether a field fits its box. The note shows when the box measurably
 * overflows (`useOverflows`) OR the estimate says it would, so a wide screen
 * can show the note over a box that doesn't scroll (the harmless direction);
 * where nothing is laid out the estimate alone decides. Prose in 15px Inter averages about 7.5px
 * a character, so a line of 28 columns is about 210px of text.
 */
export const DECISION_TASK_LINE_COLUMNS = 28;
export const DECISION_TASK_SCROLL_NOTE = 'Scroll to read all of it.';

/**
 * Code points a renderer draws two columns wide: East Asian wide and fullwidth
 * (Hangul, CJK, kana, Yi, fullwidth forms) and emoji. Whole blocks are counted
 * where only part of one is wide, which errs wide.
 */
const WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23f3], [0x25fd, 0x25fe],
  [0x2600, 0x27bf], [0x2b00, 0x2bff], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf],
  [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3], [0xf900, 0xfaff],
  [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x16fe0, 0x18aff],
  [0x1b000, 0x1b2ff], [0x1f000, 0x1faff], [0x20000, 0x3fffd],
];
function columns(codePoint: number): number {
  return codePoint >= 0x1100 && WIDE_RANGES.some(([low, high]) => codePoint >= low && codePoint <= high) ? 2 : 1;
}

/**
 * Whether a field is taller than its box by an estimate from the text alone:
 * CR, LF and CRLF each start a line, and a line wraps every
 * `DECISION_TASK_LINE_COLUMNS` columns. It errs toward "taller", and it holds
 * where nothing is laid out (tests), so the note never rests on layout alone.
 * Stops counting once the answer is known.
 */
function estimatedTallerThanBox(text: string): boolean {
  let lines = 0;
  for (const line of text.split(/\r\n|\r|\n/)) {
    let width = 0;
    for (const char of line) width += columns(char.codePointAt(0)!);
    lines += Math.max(1, Math.ceil(width / DECISION_TASK_LINE_COLUMNS));
    if (lines > DECISION_TASK_VISIBLE_LINES) return true;
  }
  return false;
}

/**
 * Whether the box's content is taller than the box, as the browser laid it
 * out: checked when the text changes and whenever the box resizes, as a
 * narrower window wraps the text sooner. A pixel of rounding isn't overflow.
 * False where nothing is laid out (jsdom reads every height as 0), and
 * measured once where `ResizeObserver` is missing.
 */
function useOverflows(box: RefObject<HTMLElement | null>, text: string): boolean {
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const node = box.current;
    if (node === null) return;
    const check = () => setOverflows(node.scrollHeight > node.clientHeight + 1);
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(check);
    observer.observe(node);
    return () => observer.disconnect();
  }, [box, text]);
  return overflows;
}

/**
 * One prose field's value: the text in its box (`TaskProseBox`, which keeps
 * the agent's line breaks and scrolls past a screenful), and what a person
 * needs to know to read all of it. On systems that hide scrollbars nothing
 * else says the box scrolls, so a field the box can't show whole says so under
 * it: when the browser's layout says so, or the text's own estimate does. The
 * contract keeps a task's padding short (no more than two blank lines or 16
 * spaces in a row, no marks without a character), so what fills the box is
 * text.
 */
function TaskProse({ value, testId }: { value: { text: string; truncated: boolean }; testId: string }) {
  const box = useRef<HTMLDivElement>(null);
  const overflows = useOverflows(box, value.text);
  return (
    <>
      <CustomSection reason="No package block bounds a run of prose and leaves its overflow note to the caller.">
        <TaskProseBox boxRef={box} testId={testId}>
          {value.text}
        </TaskProseBox>
      </CustomSection>
      {(overflows || estimatedTallerThanBox(value.text)) && <Text role="meta">{DECISION_TASK_SCROLL_NOTE}</Text>}
      {value.truncated && <Text role="meta">{DECISION_TASK_TRUNCATED}</Text>}
    </>
  );
}

export function DecisionTaskBlock({ task, agentName }: { task: DecisionTask; agentName: string }) {
  const items: { label: string; value: ReactNode }[] = [];
  // Absent from an older host, or a kind this page has no words for: no row.
  if (task.kind !== null && Object.hasOwn(TASK_KIND_LABELS, task.kind)) {
    items.push({ label: DECISION_TASK_KIND_LABEL, value: TASK_KIND_LABELS[task.kind] });
  }
  if (task.name !== null) {
    items.push({ label: DECISION_TASK_NAME_LABEL, value: <Text role="body-strong" inline>{task.name}</Text> });
  }
  if (task.instructions !== null) {
    items.push({
      label: decisionTaskInstructionsLabel(agentName),
      value: <TaskProse value={task.instructions} testId="decision-task-instructions" />,
    });
  }
  if (task.goodWhen !== null) {
    items.push({
      label: DECISION_TASK_GOOD_WHEN_LABEL,
      value: <TaskProse value={task.goodWhen} testId="decision-task-good-when" />,
    });
  }
  if (task.checksIn !== null) items.push({ label: DECISION_TASK_CHECKS_IN_LABEL, value: task.checksIn });
  return (
    <CustomSection reason="No package part carries data attributes: tests find this decision part, and read its status, by them.">
      <DecisionScope testId="decision-task">
        <InsetBlock>
          <Text role="meta">{task.action === 'start' ? DECISION_TASK_HEADING_START : DECISION_TASK_HEADING_CHANGE}</Text>
          <KeyValueList layout="stacked" items={items} />
          <Text role="meta">{DECISION_REQUEST_PROVENANCE}</Text>
        </InsetBlock>
      </DecisionScope>
    </CustomSection>
  );
}
