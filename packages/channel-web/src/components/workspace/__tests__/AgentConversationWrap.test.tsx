/**
 * TASK-503 — the user's own bubble may not lose the user's own words.
 *
 * WHAT THIS TEST CAN AND CANNOT PROVE, stated up front because the honest
 * answer is narrower than the bug. jsdom has no CSS engine and no layout:
 * `getBoundingClientRect` returns zeros, no stylesheet is applied, and media
 * queries never evaluate. So an assertion that the text "overflows", "is
 * clipped" or "wraps at 390px" is vacuous BY CONSTRUCTION — it passes just as
 * happily against the unfixed component, which is worse than no test. What
 * jsdom does hold honestly is the class list (the pattern #642 established),
 * the DOM text, and the attributes. Those are what this file asserts.
 *
 * The layout claim itself was settled where layout exists — MEASURED in Chrome
 * at a 390px viewport, on a page reproducing this bubble's box (`max-w-[80%]`
 * inside a `flex flex-col items-end` column). Bubble overflow
 * (`scrollWidth - clientWidth`), before → after `break-words`:
 *
 *     bare 101-char path                     77px → 0
 *     URL with a query string               178px → 0
 *     70-char unbroken token                238px → 0
 *     long snake_case run                   252px → 0
 *     short slash-separated path              0  → 0   (unchanged, no new line)
 *     path with one long slash-delimited seg  0  → 0   (unchanged, no new line)
 *
 * Note the last two, because the card's own repro was one of them: Chrome's
 * UAX-14 line breaking already offers an opportunity around `/`, so a plain
 * slash-separated path was never the casualty. What loses characters is any
 * long run the breaker cannot split. The samples below are those.
 *
 * So the division of labour is: the browser measurement says `break-words` is
 * the right fix and costs nothing elsewhere; this test stops the class from
 * being dropped again, and pins the two decisions that came with it — the
 * class sits on the SAME box that carries the width cap, and the bubble keeps
 * the whole string as readable text rather than a `title=` (TASK-436's
 * distinction: a `title` is the remedy for a CSS CLAMP, and this bubble clamps
 * nothing once it wraps).
 *
 * S7-4: the bubble is the package `Message` (`from="person"`), so the classes
 * asserted are its preset ones — the cap `ax-max-w-bubble` (80%), the escape
 * `ax-break-words`, the line breaks `ax-whitespace-pre-wrap`. The package's
 * own `message.test.tsx` pins the same three on the same box, and its
 * `long-word-phone` story measures the wrap in a real browser at 390px.
 */
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AgentConversation } from '../AgentConversation';
import type { ThreadMessage, WorkspaceAgent } from '@/lib/workspace-api';
import { rowItemsThatWontShrink } from '@/test-utils/flex-shrink';
import { decisionFixture } from './decision-fixture';
import { cardLanding } from './decision-landing';

const quill: WorkspaceAgent = {
  id: 'a-quill',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

const userTurn = (text: string): ThreadMessage => ({
  kind: 'user',
  id: 'u1',
  text,
});

function conversation(
  over: Partial<ComponentProps<typeof AgentConversation>> = {},
) {
  return (
    <AgentConversation
      agent={quill}
      thread={[userTurn('hello')]}
      conversationId="c1"
      decisions={[]}
      readOnly={false}
      onSend={vi.fn()}
      onApprove={vi.fn()}
      onDismiss={vi.fn()}
      onUndo={vi.fn()}
      approvalRead="ok"
      onRetryApprovals={vi.fn()}
      grants={[]}
      onGrantResolved={vi.fn()}
      onGranted={vi.fn(async () => true)}
      {...over}
    />
  );
}

/**
 * The bubble, resolved by what it CONTAINS rather than by a test id or a style
 * class: the innermost box whose entire text is this message.
 *
 * Deliberately NOT "the box carrying `max-w-`", which was the first draft and
 * was wrong twice. It would have made the cap assertion below tautological —
 * the helper's own filter re-asserted as a finding — and it does not survive a
 * turn that has an attachment AND a caption, because the attachment strip is
 * capped too and its chips carry the filename as text. Matching the whole
 * message text tells those apart: the strip's text is the filename, and any
 * ancestor of the bubble also holds the strip's text, so neither is an exact
 * match. The bubble renders its text as a bare string, so the innermost such
 * box is the bubble itself.
 */
function bubble(text: string): HTMLElement {
  const turn = screen.getByTestId('workspace-user-message');
  const exact = Array.from(turn.querySelectorAll<HTMLElement>('div')).filter(
    (el) => el.textContent === text,
  );
  // Innermost = the one containing no other match.
  const innermost = exact.filter(
    (el) => !exact.some((other) => other !== el && el.contains(other)),
  );
  expect(
    innermost,
    'expected exactly one innermost box holding the whole message text',
  ).toHaveLength(1);
  return innermost[0]!;
}

/** Runs with no break opportunity a browser will take on its own. */
const UNBREAKABLE = {
  'a long unbroken token':
    'ThisIsOneVeryLongUnbrokenTokenThatHasNoSlashesOrSpacesAnywhereInItAtAll',
  'a snake_case run':
    'the_quick_brown_fox_jumps_over_the_lazy_dog_and_keeps_on_going_forever_v2',
  'a URL with a query string':
    'https://ax-next-std.example.com/workspace/agents/agt_RM7T7ZuHsdu32Lu5wAn2FQ?tab=activity&find=deploy',
} as const;

describe('the user bubble lets long text wrap', () => {
  it('puts a wrap escape on the same box that carries the width cap', () => {
    const text = UNBREAKABLE['a snake_case run'];
    render(conversation({ thread: [userTurn(text)] }));

    const el = bubble(text);

    // The cap is what makes the escape necessary, and the two have to be on
    // ONE box: a cap without an escape is this bug, and an escape on some
    // other box is a fix aimed at the wrong place. Both are asserted of the
    // element resolved by its text, so neither restates how it was found.
    expect(el.className).toMatch(/(^|\s)ax-max-w-/);
    expect(el.className).toContain('ax-break-words');

    // And NOT the escape's evil twin. `break-all` breaks every line at the
    // box edge, including ordinary prose mid-word, which would be a new bug
    // wearing this fix's clothes.
    expect(el.className).not.toContain('break-all');
  });

  it.each(Object.entries(UNBREAKABLE))(
    'keeps every character of %s as readable text, with no title= stand-in',
    (_label, text) => {
      render(conversation({ thread: [userTurn(text)] }));

      const el = bubble(text);

      // The whole string, character for character — nothing elided, nothing
      // replaced by an ellipsis. (jsdom can say the text is THERE; only the
      // browser measurement above can say it is on screen.)
      expect(el.textContent).toBe(text);

      // TASK-436's distinction, pinned: a `title` is what a CLAMP owes the
      // reader. Wrapped text owes nothing — a tooltip here would be a
      // hover-only duplicate of visible text, and touch cannot open it.
      expect(el).not.toHaveAttribute('title');
      expect(el.querySelector('[title]')).toBeNull();
    },
  );

  it('wraps the caption on a turn that also carries a file', () => {
    /*
      The turn with TWO capped boxes. The attachment strip above the bubble is
      capped at the bubble's 80% as well and its chip carries the filename as text, so this
      is the case that tells the bubble apart from a lookalike — and the case a
      helper keyed on the cap alone would have failed on rather than resolved.
    */
    const text = UNBREAKABLE['a long unbroken token'];
    render(
      conversation({
        thread: [
          {
            kind: 'user',
            id: 'u1',
            text,
            attachments: [
              { attachmentId: null, displayName: 'notes.txt', mediaType: 'text/plain' },
            ],
          },
        ],
      }),
    );

    expect(screen.getByTitle('notes.txt')).toBeInTheDocument();
    expect(bubble(text).className).toContain('ax-break-words');
  });
});

/*
  S7b-3 — the in-thread approval is an agent turn, the package `Message`, and that is what lets its card narrow to the
  thread's column. The row it replaced was a bare flex row of the avatar and the card, and a flex row never makes an
  item narrower than its min-content width: a long token in the card (an `mcp.` tool name in its question) held the
  card, and the transcript, at the token's full width. `Message` sets a zero min-width on the column holding the card.
*/
describe('the in-thread approval lets a long token wrap', () => {
  it('nothing between its question and the transcript holds it at the token’s width', () => {
    const d = decisionFixture({ summary: `Wants to use mcp.${'c'.repeat(116)}` });
    render(conversation({ thread: [{ kind: 'approval', id: `m-${d.id}`, decisionId: d.id }], decisions: [d] }));

    const question = cardLanding(d.id);
    expect(question.textContent).toBe(d.summary);
    const transcript = screen.getByRole('region', { name: `Conversation with ${quill.name}` });
    expect(rowItemsThatWontShrink(question, transcript)).toEqual([]);
  });
});

/*
  S7-3 — the composer is a textarea now, so a message can have more than one
  line, and the person's line breaks are theirs: they reach the send intact and
  the bubble draws them. Enter still sends; Shift+Enter adds a line; and the
  Enter that commits an input-method composition (Japanese, Chinese) belongs to
  the IME, never to Send. Today's one-line input sent on ANY Enter, so it sent
  a half-composed message mid-word.
*/
describe('the composer keeps the person\'s lines', () => {
  const box = () => screen.getByRole('textbox', { name: 'Message Quill' });

  it('sends a multi-line message with its line breaks intact', () => {
    const onSend = vi.fn();
    render(conversation({ thread: [], onSend }));
    fireEvent.change(box(), { target: { value: 'first line\nsecond line' } });
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith('first line\nsecond line');
  });

  it('Shift+Enter adds a line rather than sending', () => {
    const onSend = vi.fn();
    render(conversation({ thread: [], onSend }));
    fireEvent.change(box(), { target: { value: 'first line' } });
    // fireEvent returns false when the handler prevented the default: the new
    // line is the browser's default, so it must be left alone.
    expect(fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true })).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('an Enter that commits an input-method composition never sends', () => {
    const onSend = vi.fn();
    render(conversation({ thread: [], onSend }));
    fireEvent.change(box(), { target: { value: 'にほんご' } });
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true });
    // Safari ends the composition before the keydown and marks it keyCode 229.
    fireEvent.keyDown(box(), { key: 'Enter', keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('にほんご');
  });

  it('sends nothing for a message that is only spaces and line breaks', () => {
    const onSend = vi.fn();
    render(conversation({ thread: [], onSend }));
    fireEvent.change(box(), { target: { value: '  \n \n ' } });
    fireEvent.keyDown(box(), { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).not.toHaveBeenCalled();
    // Nothing was sent, so nothing was cleared.
    expect(box()).toHaveValue('  \n \n ');
  });

  it('keeps the keyboard in the field while the reply it sent is running', () => {
    const onSend = vi.fn();
    const { rerender } = render(conversation({ thread: [], onSend }));
    box().focus();
    fireEvent.change(box(), { target: { value: 'hello' } });
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('hello');
    rerender(conversation({ thread: [userTurn('hello')], onSend, busy: true }));
    // Read-only, not disabled: a disabled field would drop focus on <body>.
    expect(box()).toHaveAttribute('readonly');
    expect(box()).not.toBeDisabled();
    expect(document.activeElement).toBe(box());
    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('aria-busy', 'true');
  });

  it('keeps the line breaks of a sent message in its bubble', () => {
    const text = 'first line\nsecond line';
    render(conversation({ thread: [userTurn(text)] }));
    const el = bubble(text);
    expect(el.textContent).toBe(text);
    // A text node keeps its "\n"; only pre-wrap draws it as a line break.
    expect(el.className).toContain('ax-whitespace-pre-wrap');
  });
});
