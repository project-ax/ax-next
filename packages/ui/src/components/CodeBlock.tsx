import type { ReactElement } from 'react';
import { cx } from '../internal/cx.js';
import { useTabStopWhileScrolling } from '../internal/scroll-stop.js';

export interface CodeLine {
  /** The line's text, without its line break. */
  text: string;
  /** What happened to the line. Leave it out for an unchanged one. */
  change?: 'added' | 'removed';
}

export type CodeBlockProps =
  | {
      /** The text, drawn whole: every space and line break as written. */
      text: string;
      lines?: never;
      /** Grow to 20rem, then scroll. Never clips. */
      bounded?: boolean;
    }
  | {
      /** A diff, one entry per line. Each line starts with `+ `, `- ` or two spaces, so a change is never colour alone. */
      lines: readonly CodeLine[];
      text?: never;
      /** Grow to 20rem, then scroll. Never clips. */
      bounded?: boolean;
    };

// THE SAFETY MODEL. Nobody here wrote what a CodeBlock shows: a held tool call's input in an approval, an agent's file
// or artifact text, an untrusted share's diff. So:
//   - it is text, never markup. `text` is the pre's one text node, and each line is one text node in its own span. No
//     element, attribute or URL is ever built from it (no title, no label, no link), and on the server React escapes it;
//   - it is whole. Nothing here drops a character or a line. A bounded block caps its height and scrolls, with no line
//     cap, no ellipsis and no clip, so a consent block shows all it was sent: TASK-1046's requestShownInFull (the host
//     replays a held call only when the card showed it whole) rests on that. A caller that passes less than it has
//     says so in words, beside the box;
//   - it reads left to right (dir="ltr"), isolated from the text around it;
//   - it wraps anywhere, so a long unbroken run (base64, a URL, a path) wraps inside the box instead of scrolling it, or
//     the page, sideways.
// Bidi controls and invisible characters are drawn the way the browser draws them: nothing here reveals them.

const BASE = 'ax-m-none ax-min-w-none ax-font-mono ax-text-code ax-text-fg ax-whitespace-pre-wrap ax-break-anywhere';
const FOCUS = 'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring';
// While a bounded block overflows it is one Tab stop (useTabStopWhileScrolling), so a keyboard can scroll it, with the
// ring on the box. One that fits adds no Tab stop, so a long queue of requests doesn't gain one per block.
const BOUNDED = `ax-max-h-code ax-overflow-y-auto ${FOCUS}`;
const LINE = 'ax-block ax-px-xs';

type LineKind = 'added' | 'removed' | 'same';
const MARKER: Record<LineKind, string> = { added: '+ ', removed: '- ', same: '  ' };
const TONE: Record<LineKind, string> = {
  added: 'ax-bg-status-success-soft ax-text-status-success',
  removed: 'ax-bg-status-danger-soft ax-text-status-danger',
  same: 'ax-text-fg-muted',
};

function DiffLine({ line }: { line: CodeLine }): ReactElement {
  // Anything but the two changes draws as unchanged, so a stray value can't lose a line or its marker.
  const kind: LineKind = line.change === 'added' || line.change === 'removed' ? line.change : 'same';
  return (
    <span data-line={kind} className={cx(LINE, TONE[kind])}>
      {MARKER[kind] + line.text}
    </span>
  );
}

export function CodeBlock(props: CodeBlockProps): ReactElement {
  // Always called (it is a hook); only a bounded block uses it. An unbounded block never scrolls inside itself, so it is
  // never a Tab stop, whatever a measurement says.
  const [ref, tabStop] = useTabStopWhileScrolling<HTMLPreElement>('y');
  const bounded = props.bounded === true;
  // `text` is the pre's only child, a string, so it is one text node. Lines have no identity beyond their place (the
  // same text can repeat), so each is keyed by its index.
  return (
    <pre ref={ref} tabIndex={bounded ? tabStop : undefined} dir="ltr" className={cx(BASE, bounded && BOUNDED)}>
      {props.lines === undefined ? props.text : props.lines.map((line, i) => <DiffLine key={i} line={line} />)}
    </pre>
  );
}
