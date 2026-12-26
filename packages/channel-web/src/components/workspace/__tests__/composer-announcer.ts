/**
 * Where the composer's LIVE REGION is, asked in a way that does not depend on how it is drawn (S7b-4).
 *
 * The composer says what it is waiting for on one polite `status` node: an approval (TASK-275), a file (TASK-353), a
 * Stop on its way and the stop that landed (TASK-688). The node stays mounted and changes its words in place, because a
 * region inserted with its words already in it is the announcement screen readers drop. Tests used to find it by a test
 * id on the node (`composer-announcer`). That id can't survive the move onto the package `Announcer`, because no
 * package part passes `data-*` through.
 *
 * So these ask for what the composer's voice IS: a `status` that draws nothing on the page, in the conversation's
 * footer. Each part of that question rules out a real neighbour:
 *
 *   - IN THE CONVERSATION. The package `Thread`'s root holds the transcript (`[data-thread]`) and, under it in the same
 *     column, the footer where the composer lives. A page around it has voices of its own: AgentView mounts the
 *     "Learned 2 things from this chat" announcer beside the conversation, also polite and visually hidden.
 *   - NOT IN THE TRANSCRIPT, A CONSENT REGION OR A NOTE. Each approval card in the transcript mounts its own polite
 *     status (TASK-540), the grants above the composer sit in a consent region, and the read-only Slack note carries the
 *     composer announcer's twin (TASK-1093).
 *   - DRAWS NOTHING: `.sr-only` today, the package's `.ax-sr-only` after the move. An attachment chip's second line is a
 *     `status` too, beside the field. Those are the chip's own words ("Ready to send", or why the upload failed), drawn
 *     on the page, and they are not the composer's.
 *
 * The composer has one voice, so more than one is a bug, and these throw on it rather than guess. They say nothing about
 * a second voice that IS drawn on the page: a test that pins "said once" counts the statuses itself.
 */
import { within } from '@testing-library/react';

/** Where the other voices live, inside the conversation: the transcript, a consent region, a note. */
const OWN_VOICES = '[data-thread], [data-consent-region], [role="note"]';
/** Drawn for screen readers only. */
const UNDRAWN = '.sr-only, .ax-sr-only';

/** The same query as `composerAnnouncer`, or null when there is none (a Slack thread, whose note has it). Throws on more than one. */
export function queryComposerAnnouncer(): HTMLElement | null {
  // The package `Thread` renders the transcript and its footer as the two children of one root.
  const conversations = Array.from(document.querySelectorAll('[data-thread]'), (t) => t.parentElement);
  const found = conversations
    .flatMap((root) => (root instanceof HTMLElement ? within(root).queryAllByRole('status') : []))
    .filter((el) => el.closest(OWN_VOICES) === null && el.closest(UNDRAWN) !== null);
  if (found.length > 1) {
    throw new Error(
      `the composer has ${found.length} live regions; it speaks through one: ${found.map(formatVoice).join(', ')}`,
    );
  }
  return found[0] ?? null;
}

/**
 * The composer's live region: the one visually hidden `status` in the conversation, outside `[data-thread]`,
 * `[data-consent-region]` and `[role="note"]`. Throws unless exactly one.
 */
export function composerAnnouncer(): HTMLElement {
  const node = queryComposerAnnouncer();
  if (node === null) {
    throw new Error(
      'no composer announcer: no visually hidden status in the conversation outside the transcript, a consent region or a note',
    );
  }
  return node;
}

/** One live region, for the error that lists them: its tag and its words. */
function formatVoice(el: Element): string {
  return `<${el.tagName.toLowerCase()}> "${(el.textContent ?? '').replace(/\s+/g, ' ').trim()}"`;
}
