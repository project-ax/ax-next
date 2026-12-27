/**
 * The line that asks the agent for the skills a person picked for a message:
 *
 *   Use the skills “Compare quotes”, “Brand voice” and “Ticket triage”.
 *
 * It goes above what they typed, with an empty line between. The agent gets all of it; the person's own message shows
 * what they typed. The page writes the line and the server reads it back, both from here, so they can't disagree on
 * what is a line of ours and what is somebody's own words.
 *
 * Only text comes out of this: a title is other people's words, and in the line it is never more than a name in quotes.
 */

/** A title in quotes. Its own closing quote is written twice, so where it ends is never in doubt. */
const quoted = (title: string): string => `“${title.replace(/\s+/g, ' ').trim().replaceAll('”', '””')}”`;

function skillLine(titles: readonly string[]): string {
  const names = titles.map(quoted);
  if (names.length === 1) return `Use the skill ${names[0]}.`;
  return `Use the skills ${names.slice(0, -1).join(', ')} and ${names.at(-1)}.`;
}

const NAME = '“[^”\\n]*(?:””[^”\\n]*)*”';
/** The line as {@link skillLine} writes it, with an empty line and more after it. */
const LINE_ABOVE = new RegExp(`^Use the (?:skill ${NAME}|skills ${NAME}(?:, ${NAME})* and ${NAME})\\.\\n\\n(?=\\S)`);

/** All the agent gets: `words` as they were typed, without the space around them, and the skills to use. */
export function messageText(words: string, titles: readonly string[]): string {
  if (titles.length > 0) return words === '' ? skillLine(titles) : `${skillLine(titles)}\n\n${words}`;
  // Somebody typed what our line looks like. The empty line in front says that these are their words, all of them.
  return LINE_ABOVE.test(words) ? `\n${words}` : words;
}

/** What the person who sent `text` is shown of it: what they typed, or the line itself when they typed nothing. */
export function shownText(text: string): string {
  return text.replace(LINE_ABOVE, '').trim();
}
