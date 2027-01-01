// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { Message } from '../index.js';

afterEach(cleanup);

const classes = (el: Element | null | undefined): string[] => (el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

/** The one element whose own text is exactly `text`: the box that holds a person's words. */
function holder(container: HTMLElement, text: string): HTMLElement {
  const hits = Array.from(container.querySelectorAll<HTMLElement>('*')).filter(
    (el) => el.textContent === text && Array.from(el.childNodes).every((n) => n.nodeType === Node.TEXT_NODE),
  );
  expect(hits).toHaveLength(1);
  return hits[0]!;
}

// A fixed instant in a past year (the clock is not today's): a past-year clock prints the year and the time, and the
// instant sits mid-day UTC so the date is the same in every zone.
const AT = '2025-10-23T19:13:00.000Z';

// With no picture and no box, left and right are all there is to see. A screen reader gets words instead.
describe('who is speaking', () => {
  it('says who is speaking, for someone who cannot see left from right', () => {
    render(
      <>
        <Message from="person" text="Any news?" />
        <Message from="agent" author="Fern">
          Two things.
        </Message>
      </>,
    );
    const you = screen.getByText('You said:');
    // Heard, not seen, and not taken along when someone copies a stretch of chat.
    expect(classes(you)).toEqual(['ax-sr-only', 'ax-select-none']);
    const fern = screen.getByText('Fern');
    // A name someone wrote, inside a sentence: isolated, and a text node.
    expect(fern.tagName).toBe('BDI');
    const said = fern.closest('.ax-sr-only');
    expect(said?.textContent).toBe('Fern said:');
    // Said before what they said.
    expect(you.compareDocumentPosition(screen.getByText('Any news?')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(said!.compareDocumentPosition(screen.getByText('Two things.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("puts no words in the agent's mouth: with no author, nobody is said to be speaking", () => {
    const { container } = render(
      <Message from="agent" author={null} time="2026-09-20T16:12:00.000Z">
        Thinking…
      </Message>,
    );
    expect(container.querySelector('.ax-sr-only')).toBeNull();
    expect(container.textContent).not.toContain('said');
    // The rest of the turn is drawn as ever.
    expect(container.querySelector('time')).not.toBeNull();
  });

  it('says it before the files too, and never for a turn with nothing in it', () => {
    const { rerender } = render(<Message from="person" text="" attachments={<span data-testid="chip">notes.txt</span>} />);
    const you = screen.getByText('You said:');
    expect(you.compareDocumentPosition(screen.getByTestId('chip')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    rerender(<Message from="person" text="" />);
    expect(screen.queryByText('You said:')).toBeNull();
  });

  // Hidden words are positioned. Without a positioned turn around them they'd hang off a box outside the thread's
  // scroller, which would then not clip them, and a long chat would make the page itself scroll.
  it('keeps the hidden words inside their turn', () => {
    const { container } = render(
      <>
        <Message from="person" text="Any news?" />
        <Message from="agent" author="Fern">
          Two things.
        </Message>
      </>,
    );
    for (const turn of container.children) expect(classes(turn)).toContain('ax-relative');
  });

  it('a hostile agent name stays text', () => {
    const name = '<img src=x onerror=alert(1)>';
    const { container } = render(
      <Message from="agent" author={name}>
        Hi
      </Message>,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText(name).tagName).toBe('BDI');
  });
});

describe('Message from a person', () => {
  it('draws the words in a soft bubble: see-through grey, round corners, at most 80% wide, at the end', () => {
    const { container } = render(<Message from="person" text="Any news?" />);
    const bubble = holder(container, 'Any news?');
    // `fill` is laid over what's behind it, so the bubble still shows while the turn is highlighted. Words on it take the
    // default colour: muted ones would be too faint there.
    expect(classes(bubble)).toEqual(expect.arrayContaining(['ax-bg-fill', 'ax-rounded-lg', 'ax-max-w-bubble', 'ax-text-fg']));
    expect(classes(bubble).filter((c) => c.startsWith('ax-bg-'))).toEqual(['ax-bg-fill']);
    expect(classes(bubble)).not.toContain('ax-text-fg-muted');
    expect(classes(bubble.parentElement)).toContain('ax-items-end');
  });

  it('renders person text as a text node, never markup', () => {
    const text = '**b** <img src=x> [link](javascript:alert(1)) <script>alert(1)</script>';
    const { container } = render(<Message from="person" text={text} />);
    const box = holder(container, text);
    // One child, and it is the text itself: no element was built from the person's words.
    expect(box.childNodes).toHaveLength(1);
    expect(box.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    for (const tag of ['strong', 'img', 'a', 'script']) expect(container.querySelector(tag), tag).toBeNull();
  });

  it('keeps line breaks', () => {
    const text = 'first line\nsecond line\n\n  indented third';
    const { container } = render(<Message from="person" text={text} />);
    const box = holder(container, text);
    // A text node keeps its "\n"; only pre-wrap on the box that holds it draws the break (and keeps the indent).
    expect(box.textContent).toBe(text);
    expect(classes(box)).toContain('ax-whitespace-pre-wrap');
  });

  it('puts the width cap and the wrap on the box that holds the text', () => {
    const text = 'agt_RM7T7ZuHsdu32Lu5wAn2FQ_'.repeat(6);
    const { container } = render(<Message from="person" text={text} />);
    const box = holder(container, text);
    // The cap is what makes the escape necessary: both on ONE box, and never break-all (which splits ordinary words).
    expect(classes(box)).toContain('ax-max-w-bubble');
    expect(classes(box)).toContain('ax-box-border');
    expect(classes(box)).toContain('ax-break-words');
    expect(classes(box)).toContain('ax-min-w-none');
    expect(classes(box).some((c) => c.includes('break-all'))).toBe(false);
    // Every character is on screen once it wraps, so no hover-only duplicate.
    expect(container.querySelector('[title]')).toBeNull();
  });

  it('isolates bidi text', () => {
    const text = 'مرحبا، can you check the deploy?';
    const { container } = render(<Message from="person" text={text} />);
    expect(holder(container, text).getAttribute('dir')).toBe('auto');
  });

  it('draws no bubble for empty text', () => {
    const { container } = render(
      <Message from="person" text="" attachments={<span data-testid="chip">notes.txt</span>} />,
    );
    // The attachment-only turn keeps its file and draws no empty box under it.
    expect(screen.getByTestId('chip')).toBeTruthy();
    expect(container.querySelector('[dir="auto"]')).toBeNull();
    expect(container.querySelector('.ax-bg-fill')).toBeNull();
  });

  it('puts the attachments above the words, under the same width cap, aligned to the end', () => {
    const { container } = render(
      <Message
        from="person"
        text="Here are the notes"
        attachments={[<span key="a" data-testid="chip-a">a.txt</span>, <span key="b" data-testid="chip-b">b.txt</span>]}
      />,
    );
    const a = screen.getByTestId('chip-a');
    const strip = a.parentElement!;
    expect(screen.getByTestId('chip-b').parentElement).toBe(strip);
    expect(classes(strip)).toEqual(expect.arrayContaining(['ax-max-w-bubble', 'ax-items-end']));
    const bubble = holder(container, 'Here are the notes');
    // Document order: the files, then the words.
    expect(a.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // One column, aligned to the end of the thread.
    expect(strip.parentElement).toBe(bubble.parentElement);
    expect(classes(strip.parentElement)).toEqual(expect.arrayContaining(['ax-flex', 'ax-flex-col', 'ax-items-end']));
  });

  it('draws no attachment strip when there are none', () => {
    for (const attachments of [undefined, null, false, []] as const) {
      const { container, unmount } = render(<Message from="person" text="hi" attachments={attachments} />);
      const column = holder(container, 'hi').parentElement!;
      // Who is speaking, then the words.
      expect(Array.from(column.children, (c) => c.textContent), String(attachments)).toEqual(['You said:', 'hi']);
      unmount();
    }
  });

  it('draws the strip for a fragment or a component that renders nothing: only a nullish value or a flat empty list is empty', () => {
    const Nothing = (): null => null;
    for (const [name, attachments] of [
      ['fragment', <></>],
      ['empty component', <Nothing />],
    ] as const) {
      const { container, unmount } = render(<Message from="person" text="hi" attachments={attachments} />);
      const column = holder(container, 'hi').parentElement!;
      // The strip is there (empty), above the words: the caller flattens before passing, or accepts the box.
      expect(column.children, name).toHaveLength(3);
      const strip = column.children[1];
      expect(classes(strip)).toContain('ax-max-w-bubble');
      expect(strip?.childNodes, name).toHaveLength(0);
      unmount();
    }
  });

  it('draws an empty column for empty text and no attachments', () => {
    const { container } = render(<Message from="person" text="" />);
    // Nothing at all inside: no strip, no bubble. The column itself stays (it is the turn's box in the thread).
    expect(container.children).toHaveLength(1);
    expect(container.firstElementChild?.outerHTML).toBe(
      '<div class="ax-relative ax-flex ax-flex-col ax-items-end ax-gap-xs"></div>',
    );
  });

  it('draws no avatar and no clock', () => {
    const { container } = render(<Message from="person" text="hi" />);
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
    expect(container.querySelector('time')).toBeNull();
  });
});

describe('Message from the agent', () => {
  it('draws no picture, no initials and no name: the content starts at the left edge', () => {
    const { container } = render(
      <Message from="agent" author="Quill" time={AT}>
        <p data-testid="reply">Done.</p>
        <p data-testid="more">Anything else?</p>
      </Message>,
    );
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
    // The name is there to hear, not to see.
    expect(screen.getByText('Quill').closest('.ax-sr-only')).not.toBeNull();
    const reply = screen.getByTestId('reply');
    const body = reply.parentElement!;
    expect(screen.getByTestId('more').parentElement).toBe(body);
    // The body can shrink, so wide content (a table, a code block) scrolls inside it instead of widening the row.
    expect(classes(body)).toEqual(expect.arrayContaining(['ax-min-w-none', 'ax-flex', 'ax-flex-col', 'ax-gap-md']));
    // Nothing beside the content: the turn is one column, and nothing in it is pushed in from the start.
    const turn = container.firstElementChild!;
    expect(classes(turn)).toEqual(expect.arrayContaining(['ax-flex', 'ax-flex-col']));
    for (let el: Element | null = body; el !== null && el !== container; el = el.parentElement) {
      expect(classes(el).filter((c) => /(^|:)-?ax-(p|px|ps|pl|m|mx|ms|ml)-/.test(c)), el.outerHTML.slice(0, 80)).toEqual([]);
    }
  });

  // For a caller that has to know whether focus is inside the turn: an approval in the thread hands focus back as it
  // goes.
  it('ref reaches the turn root, which holds the content and the clock', () => {
    const ref = createRef<HTMLDivElement>();
    const { container } = render(
      <Message from="agent" author="Quill" time={AT} ref={ref}>
        <p data-testid="reply">Done.</p>
      </Message>,
    );
    expect(ref.current).toBe(container.firstElementChild);
    expect(ref.current!.contains(screen.getByTestId('reply'))).toBe(true);
    expect(ref.current!.contains(container.querySelector('time'))).toBe(true);
    // A handle, not a stop or a landmark: the root gains no tabindex, role or name.
    for (const attr of ['tabindex', 'role', 'aria-label']) expect(ref.current!.hasAttribute(attr), attr).toBe(false);
  });

  it('never turns its children into anything else: the content is a slot', () => {
    const { container } = render(
      <Message from="agent" author="Quill">
        {'**not markdown** <b>x</b>'}
      </Message>,
    );
    expect(container.querySelector('strong')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).toContain('**not markdown** <b>x</b>');
  });

  it('shows the clock after the content, in caption, muted', () => {
    const { container } = render(
      <Message from="agent" author="Quill" time={AT}>
        <p data-testid="reply">Done.</p>
      </Message>,
    );
    const time = container.querySelector('time');
    expect(time?.getAttribute('datetime')).toBe(AT);
    // A clock always says when in the day, even weeks later.
    expect(time?.textContent).toMatch(/\d{1,2}:\d{2}/);
    expect(screen.getByTestId('reply').compareDocumentPosition(time!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Not inside the gapped body: the clock sits close under the reply.
    expect(screen.getByTestId('reply').parentElement!.contains(time)).toBe(false);
    expect(classes(time!.parentElement)).toEqual(expect.arrayContaining(['ax-text-caption', 'ax-text-fg-muted']));
  });

  it('shows the agent clock only for a parseable time', () => {
    // '' is the reply still streaming (no committed instant); an unparseable one is drawn without a time.
    for (const time of [undefined, '', 'nope']) {
      const { container, unmount } = render(
        <Message from="agent" author="Quill" {...(time === undefined ? {} : { time })}>
          <p data-testid="reply">Working on it</p>
        </Message>,
      );
      expect(container.querySelector('time'), String(time)).toBeNull();
      // No empty clock row either: the row ends at the content.
      const column = screen.getByTestId('reply').parentElement!.parentElement!;
      expect(column.lastElementChild, String(time)).toBe(screen.getByTestId('reply').parentElement);
      unmount();
    }
  });
});
