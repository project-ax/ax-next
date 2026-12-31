import { Children, type ReactElement, type ReactNode, type Ref } from 'react';
import { toDate } from '../internal/time.js';
import { Text } from './Text.js';
import { Timestamp } from './Timestamp.js';

export type MessageProps =
  | {
      from: 'person';
      /**
       * What the person wrote, drawn as one text node: never parsed, never markup. Their own line breaks show. Empty for
       * a turn that only carried files: then no bubble is drawn.
       */
      text: string;
      /**
       * The files they sent with it (chips), above the words, aligned to the end. Only a nullish value or a flat list
       * (an empty array, or one holding only nulls and booleans) counts as empty and draws no strip. A fragment, or a
       * component that renders nothing, is one child: the strip is drawn, empty. Flatten before passing.
       */
      attachments?: ReactNode;
    }
  | {
      from: 'agent';
      /**
       * The agent's name. It isn't drawn: a screen reader hears "Fern said:" before the turn, since the only thing to see
       * is which side it is on. `null` when the words are the app's own ("Thinking…", a turn that failed): then nobody is
       * said to be speaking.
       */
      author: string | null;
      /**
       * When the turn was committed (an ISO instant). Drawn as a clock under the content. A missing, empty (a reply still
       * streaming) or unparseable value draws no clock row at all.
       */
      time?: string | undefined;
      /** The turn's content, as the caller renders it (`Markdown` for the agent's words, cards, files, a notice). */
      children: ReactNode;
      /**
       * Reaches the turn's root, which holds the content and the clock. For a caller that has to know whether focus is
       * inside the turn: an approval in the thread, which hands focus back when it goes.
       */
      ref?: Ref<HTMLDivElement> | undefined;
    };

// Who is speaking, for someone who can't see which side a turn is on. Hidden words are positioned, so each turn is the box
// they hang off: with none, they'd hang off one outside the thread's scroller, which would then not clip them, and a long
// chat would make the page itself scroll. They can't be selected: copying a stretch of chat takes what is on screen.
const SPEAKER = 'ax-sr-only ax-select-none';
// The person's side: one column at the end of the thread, the files and then the words, each capped at 80% of it.
const PERSON = 'ax-relative ax-flex ax-flex-col ax-items-end ax-gap-xs';
const ATTACHMENTS = 'ax-box-border ax-flex ax-min-w-none ax-max-w-bubble ax-flex-col ax-items-end ax-gap-xs';
// The cap and the wrap escape sit on the box that holds the text: capped text with no escape paints a long token (an id,
// a URL, a path) outside the box, where nothing scrolls to it. `break-words` splits only such a run, never ordinary
// words (`break-all` would). `pre-wrap` draws the person's own line breaks and indents.
// Its fill is see-through, laid over what is behind it, so it still shows while a turn a memory points at is highlighted.
const BUBBLE =
  'ax-box-border ax-min-w-none ax-max-w-bubble ax-break-words ax-whitespace-pre-wrap ' +
  'ax-rounded-lg ax-bg-fill ax-px-md ax-py-sm ax-text-body ax-text-fg ax-font-sans';
// The agent's side: one column from the start of the thread, the content and, close under it, the clock.
const AGENT = 'ax-relative ax-flex ax-min-w-none ax-flex-col ax-gap-xs';
// min-w-none (min-width: 0): wide content (a table, a code block, a frame) scrolls inside the turn instead of widening the thread.
const BODY = 'ax-flex ax-min-w-none ax-flex-col ax-gap-md';

/**
 * One turn of a conversation, inside a `Thread`.
 *
 * - `from="person"`: the files they sent, then their words in a bubble at the end of the thread. The words are a text node
 *   in a `dir="auto"` box (a right-to-left message reads right to left), with their line breaks kept. They are never
 *   markup: `**b**` and `<img>` show as typed.
 * - `from="agent"`: `children` from the start of the thread, with no picture and no box (the content is a slot; the caller
 *   renders the agent's words through `Markdown`), then the turn's clock.
 *
 * The side is all there is to see, so each turn begins with hidden words: "You said:", or the agent's name and "said:"
 * (not with `author={null}`, where the words are the app's own).
 *
 * No role and no name: a turn is flow content in the thread region. Ids a caller needs on a turn (a jump target) go on a
 * wrapper the caller owns. An agent turn's `ref` reaches its root.
 */
export function Message(props: MessageProps): ReactElement {
  if (props.from === 'person') {
    const { text, attachments } = props;
    // toArray drops null, undefined and booleans and flattens arrays: an empty list of chips draws no strip.
    const hasAttachments = Children.toArray(attachments).length > 0;
    const hasWords = text.length > 0;
    return (
      <div className={PERSON}>
        {(hasAttachments || hasWords) && <span className={SPEAKER}>You said:</span>}
        {hasAttachments && <div className={ATTACHMENTS}>{attachments}</div>}
        {hasWords && (
          <div dir="auto" className={BUBBLE}>
            {text}
          </div>
        )}
      </div>
    );
  }

  const { author, time, children, ref } = props;
  // The same test Timestamp makes: it would render nothing, and an empty row would leave a sliver under a streaming reply.
  const hasClock = time !== undefined && toDate(time) !== null;
  return (
    <div ref={ref} className={AGENT}>
      {author !== null && (
        <span className={SPEAKER}>
          <bdi>{author}</bdi> said:
        </span>
      )}
      <div className={BODY}>{children}</div>
      {hasClock && (
        <Text role="caption">
          <Timestamp value={time} format="clock" />
        </Text>
      )}
    </div>
  );
}
