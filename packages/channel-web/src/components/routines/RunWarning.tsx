/**
 * RunWarning — "this run went without a connector", as one quiet line.
 *
 * A routine that went without a connector (its sign-in is missing or has
 * expired) still ran and finished. That is information for the person who owns
 * the agent, not a failure, so it is NOT drawn in the destructive register the
 * `error` line uses: muted text with a small mark in the `warning` tone (the
 * package's `StatusMark`, as the "Asks you first" hold mark uses).
 *
 * UNTRUSTED TEXT. The host builds the sentence from connector names (which an
 * admin or a person authors), strips control / format / bidi characters and
 * caps it at 300 characters — but this still treats it as hostile: it is only
 * ever a React text node, never markup, never markdown. The sentence sits in a
 * `bdi`, so a right-to-left connector or agent name lays out by its own
 * direction without dragging the surrounding line with it. It wraps, so the
 * whole sentence reads.
 *
 * The mark is decorative; a visually hidden "Warning:" keeps the line from
 * reading as ordinary prose to a screen reader.
 */
import { StatusMark, Text } from '@project-ax/ui';

export function RunWarning({ text }: { text: string }) {
  return (
    <Text role="meta" wrap="words">
      <StatusMark tone="warning" />{' '}
      <Text inline visuallyHidden>Warning: </Text>
      <bdi>{text}</bdi>
    </Text>
  );
}
