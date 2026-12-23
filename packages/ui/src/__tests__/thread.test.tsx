// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppShell, Thread } from '../index.js';

// The scroll cases are channel-web's AgentConversationAutoscroll suite (TASK-418, TASK-405), ported case for case onto
// Thread with growing children: the hook moved here verbatim, so its tests move with it. The numbers are that walk's.
//
// WHY THE LAYOUT IS STUBBED. jsdom has no layout engine: every element reports scrollHeight and clientHeight 0, so
// nothing can be below the fold. `viewport()` gives the region the three numbers a real scroller has, with scrollTop a
// real read/write property, and the hook's own arithmetic then runs for real. Nothing about the component is mocked.
// What jsdom still can't do (real wheel scrolling, real growth after layout, the welcome's centring) is in
// stories-test/stories.spec.ts.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const key of ['scrollHeight', 'clientHeight', 'scrollTop'] as const) delete (HTMLElement.prototype as Partial<Record<typeof key, number>>)[key];
});

type Props = ComponentProps<typeof Thread>;

const LABEL = 'Conversation with Quill';
/** What the walk's viewport was: a pane 500px tall over a filled thread. */
const FOLD_PX = 500;
/** What the walk measured after the send: the reply, 471px below the fold. */
const BELOW_FOLD_PX = 471;
/** Rounding, not intent: nobody scrolls by six pixels on purpose. */
const A_HAIR_PX = 6;
/** Intent, not rounding: this reader went back to look at something. */
const SCROLLED_UP_PX = 300;

const ASKED = 'can you deploy the site tonight';

/**
 * The thread on screen, one row per line. The growth key is built from what was drawn, as a caller's is: a streaming
 * reply is one row whose text lengthens, so the key follows lengths, not the row count.
 */
function thread(lines: string[], over: Partial<Props> = {}) {
  return (
    <Thread label={LABEL} conversationKey="c1" contentKey={lines.map((l) => l.length).join(':')} {...over}>
      {lines.map((line, i) => (
        <p key={i}>{line}</p>
      ))}
    </Thread>
  );
}

const scroller = (): HTMLElement => screen.getByRole('region', { name: LABEL });

/**
 * Give a jsdom element the three numbers a real scroller has.
 *
 * `scrollTop` is backed by a variable rather than left to jsdom (whose setter is a no-op on an element with no layout),
 * so a write by the component is readable by the test, and a component that writes nothing stays at 0, which is
 * precisely the bug.
 */
function viewport(el: HTMLElement, init: { contentHeight: number; foldHeight: number }) {
  let scrollTop = 0;
  let scrollHeight = init.contentHeight;
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => init.foldHeight });
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollHeight });
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (v: number) => {
      scrollTop = v;
    },
  });
  return {
    /** The reply grew: more content, same pane. */
    grow(by: number) {
      scrollHeight += by;
    },
    /** The reader dragged the bar. Fires the event a real scroll fires. */
    readerScrollsTo(top: number) {
      scrollTop = top;
      fireEvent.scroll(el);
    },
    /**
     * The browser reports a scroll that already happened. Scroll events are dispatched once per frame, after the move,
     * so this reports wherever the scroller is now, which is all a real listener can read either.
     */
    scrollIsReported() {
      fireEvent.scroll(el);
    },
    get scrollTop() {
      return scrollTop;
    },
    get fromBottom() {
      return scrollHeight - scrollTop - init.foldHeight;
    },
  };
}

/**
 * The same three numbers, in place BEFORE the first commit: on the prototype, for the region only (found by its role),
 * so the mount's own layout effect already sees a thread taller than its pane. `viewport()` can only stub an element
 * that exists, which is after the mount has pinned against jsdom's zeros.
 */
function layoutBeforeMount(init: { contentHeight: number; foldHeight: number }) {
  const tops = new WeakMap<HTMLElement, number>();
  const isRegion = (el: HTMLElement): boolean => el.getAttribute('role') === 'region';
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return isRegion(this) ? init.contentHeight : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return isRegion(this) ? init.foldHeight : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) {
      return tops.get(this) ?? 0;
    },
    set(this: HTMLElement, v: number) {
      tops.set(this, v);
    },
  });
}

/** The acceptance sentence: the end of the content is inside the pane. */
const newestIsVisible = (el: HTMLElement): boolean => el.scrollTop + el.clientHeight >= el.scrollHeight;

/**
 * A `ResizeObserver` whose callback the test fires (TASK-405).
 *
 * The package's jsdom has none at all, so the hook's SECOND trigger, the one that catches growth after the commit
 * outside React (a markdown table laying out, an image decoding, a frame reporting its height), would never run. This
 * doesn't simulate layout: it stands in for the browser's "that box got taller" and lets the hook's real arithmetic run
 * against the same stubbed viewport the key path uses.
 */
function observableResize() {
  const callbacks: Array<() => void> = [];
  const observed: Element[] = [];
  let disconnects = 0;
  class Stub {
    constructor(cb: () => void) {
      callbacks.push(cb);
    }
    observe(el: Element) {
      observed.push(el);
    }
    unobserve() {}
    disconnect() {
      disconnects += 1;
    }
  }
  vi.stubGlobal('ResizeObserver', Stub);
  return {
    /** How many observers subscribed: 0 means the branch never ran at all. */
    get subscribers() {
      return callbacks.length;
    },
    /** Every element an observer was asked to watch. */
    get observed() {
      return observed;
    },
    get disconnects() {
      return disconnects;
    },
    /** The box got taller and React was not involved. */
    fire() {
      for (const cb of callbacks) cb();
    },
  };
}

describe('Thread follows the newest line', () => {
  it('opens at the newest line', () => {
    // A long history read back on a reload: taller than the pane from the very first commit.
    layoutBeforeMount({ contentHeight: 2_000, foldHeight: FOLD_PX });
    render(thread([ASKED, 'deploy finished']));
    expect(newestIsVisible(scroller())).toBe(true);
    expect(scroller().scrollTop).toBe(2_000 - FOLD_PX);
  });

  it('follows growth while stuck to the bottom: after a send, the reply is inside the viewport, not below the fold', () => {
    const { rerender } = render(thread([ASKED]));
    const pane = viewport(scroller(), { contentHeight: FOLD_PX, foldHeight: FOLD_PX });

    // The turn lands, putting the end of the thread 471px past the bottom of the pane (the walk's measurement).
    pane.grow(BELOW_FOLD_PX);
    rerender(thread([ASKED, 'deploy finished']));

    expect(newestIsVisible(scroller())).toBe(true);
    expect(pane.fromBottom).toBe(0);
    expect(pane.scrollTop).toBe(BELOW_FOLD_PX);
  });

  it('keeps following while the reply streams in, not only on the first token', () => {
    const { rerender } = render(thread([ASKED]));
    const pane = viewport(scroller(), { contentHeight: FOLD_PX, foldHeight: FOLD_PX });

    // A streaming reply is ONE row whose text lengthens: no row is added after the first token. A key built from the
    // row count pins here and lets every later chunk run off the bottom.
    let text = '';
    for (const chunk of ['deploy ', 'finished ', '— it took 4s']) {
      text += chunk;
      pane.grow(120);
      rerender(thread([ASKED, text]));
      expect(newestIsVisible(scroller())).toBe(true);
    }

    expect(pane.fromBottom).toBe(0);
  });

  it('still follows when the reader is a few pixels short of the bottom', () => {
    const { rerender } = render(thread([ASKED]));
    const pane = viewport(scroller(), { contentHeight: 2_000, foldHeight: FOLD_PX });

    // Sub-pixel rounding and a scrollbar gutter leave a pinned viewport a few pixels short of the end. Someone who
    // never scrolled must not lose the stick to that.
    pane.readerScrollsTo(2_000 - FOLD_PX - A_HAIR_PX);

    pane.grow(BELOW_FOLD_PX);
    rerender(thread([ASKED, 'deploy finished']));

    expect(newestIsVisible(scroller())).toBe(true);
  });

  it('drops the stick once the reader is a screenful-ish above the end', () => {
    const { rerender } = render(thread([ASKED]));
    const pane = viewport(scroller(), { contentHeight: 2_000, foldHeight: FOLD_PX });

    // DELIBERATELY AN ABSOLUTE DISTANCE, not one in terms of the hook's slack. A test written against the constant
    // moves with it, so widening the slack to something enormous would keep passing. With this pair straddling a fixed
    // gap, a slack that swallows SCROLLED_UP_PX reddens here and a slack of 0 reddens the test above.
    pane.readerScrollsTo(2_000 - FOLD_PX - SCROLLED_UP_PX);
    const wasAt = pane.scrollTop;

    pane.grow(BELOW_FOLD_PX);
    rerender(thread([ASKED, 'deploy finished']));

    expect(pane.scrollTop).toBe(wasAt);
  });

  it('counts the last 64px as the end: 64px above it still follows, 65px does not', () => {
    // Added in the move: the pair above straddles the slack loosely (anything from 6 to 299 passes both). These two pin
    // it to today's value from both sides, still in absolute pixels, so a move that changed it would turn one red.
    const followed = render(thread([ASKED]));
    const near = viewport(scroller(), { contentHeight: 2_000, foldHeight: FOLD_PX });
    near.readerScrollsTo(2_000 - FOLD_PX - 64);
    near.grow(BELOW_FOLD_PX);
    followed.rerender(thread([ASKED, 'deploy finished']));
    expect(near.fromBottom).toBe(0);
    followed.unmount();

    const left = render(thread([ASKED]));
    const far = viewport(scroller(), { contentHeight: 2_000, foldHeight: FOLD_PX });
    far.readerScrollsTo(2_000 - FOLD_PX - 65);
    far.grow(BELOW_FOLD_PX);
    left.rerender(thread([ASKED, 'deploy finished']));
    expect(far.scrollTop).toBe(2_000 - FOLD_PX - 65);
  });

  it('stays put when the reader has scrolled up, while content streams', () => {
    const { rerender } = render(thread([ASKED]));
    const pane = viewport(scroller(), { contentHeight: 2_000, foldHeight: FOLD_PX });

    // They went back to re-read the top of the conversation.
    pane.readerScrollsTo(0);

    // The reply streams in underneath them. Three chunks, because "always scroll to the bottom" is wrong on every
    // token, which is what makes reading back impossible rather than annoying.
    let text = '';
    for (const chunk of ['deploy ', 'finished ', '— it took 4s']) {
      text += chunk;
      pane.grow(120);
      rerender(thread([ASKED, text]));
      expect(pane.scrollTop).toBe(0);
    }

    expect(newestIsVisible(scroller())).toBe(false);
  });

  it('re-sticks when the reader scrolls back to the bottom', () => {
    const { rerender } = render(thread([ASKED]));
    const pane = viewport(scroller(), { contentHeight: 2_000, foldHeight: FOLD_PX });

    pane.readerScrollsTo(0);
    pane.grow(120);
    rerender(thread([ASKED, 'deploy ']));
    expect(pane.scrollTop).toBe(0);

    // Scrolling back down to the end is the ONLY thing (besides a new conversation) that re-arms the stick, and it has
    // to, or the reader is stranded off the bottom for the rest of the conversation.
    pane.readerScrollsTo(2_120 - FOLD_PX);

    pane.grow(120);
    rerender(thread([ASKED, 'deploy finished']));

    expect(newestIsVisible(scroller())).toBe(true);
    expect(pane.fromBottom).toBe(0);
  });

  it('never moves the reader on a re-render that adds nothing (a keystroke in the footer)', () => {
    // Added in the move. The pin is keyed on the content, not on renders: the caller re-renders on every keystroke in
    // its composer, and a reader resting 30px above the end (still following) must not be nudged down by each one.
    const { rerender } = render(thread([ASKED], { footer: <p>draft: d</p> }));
    const pane = viewport(scroller(), { contentHeight: 2_000, foldHeight: FOLD_PX });
    pane.readerScrollsTo(2_000 - FOLD_PX - 30);

    rerender(thread([ASKED], { footer: <p>draft: de</p> }));
    rerender(thread([ASKED], { footer: <p>draft: dep</p> }));

    expect(pane.scrollTop).toBe(2_000 - FOLD_PX - 30);
  });

  it('a new conversationKey opens at the newest line again, not at the last one’s offset', () => {
    // A caller swaps the content under a Thread that is mounted ONCE and un-keyed (AgentView's live chat and a past
    // conversation), so the region is the same element across the swap, and its scrollTop is a raw pixel offset with no
    // meaning in the new content.
    const { rerender } = render(thread([ASKED], { conversationKey: 'live:a-quill' }));
    const pane = viewport(scroller(), { contentHeight: 2_000, foldHeight: FOLD_PX });

    // Scrolled up reading the live thread: the stick is off and nothing would otherwise move the region at all.
    pane.readerScrollsTo(300);

    // They open a past conversation. Different content entirely.
    rerender(thread([ASKED, 'that was last week'], { conversationKey: 'past:a-quill:c-17' }));

    expect(newestIsVisible(scroller())).toBe(true);
    expect(pane.scrollTop).not.toBe(300);
  });

  it('re-arms the stick for the conversation it just opened', () => {
    const { rerender } = render(thread([ASKED], { conversationKey: 'live:a-quill' }));
    const pane = viewport(scroller(), { contentHeight: 2_000, foldHeight: FOLD_PX });

    pane.readerScrollsTo(0);
    rerender(thread([ASKED], { conversationKey: 'live:a-scribe' }));

    // Having landed at the end of the new conversation, it must FOLLOW it, or switching mid-reply brings the original
    // bug back for the whole of that conversation.
    pane.grow(BELOW_FOLD_PX);
    rerender(thread([ASKED, 'deploy finished'], { conversationKey: 'live:a-scribe' }));

    expect(newestIsVisible(scroller())).toBe(true);
  });

  it('follows on its key alone where there is no ResizeObserver (the server, an old browser)', () => {
    expect(typeof globalThis.ResizeObserver).toBe('undefined');
    const { rerender } = render(thread([ASKED]));
    const pane = viewport(scroller(), { contentHeight: FOLD_PX, foldHeight: FOLD_PX });
    pane.grow(BELOW_FOLD_PX);
    rerender(thread([ASKED, 'deploy finished']));
    expect(pane.fromBottom).toBe(0);
  });

  /*
    TASK-405: the trigger a render can't see. The same pair as the key tests (follows when pinned, stays put when not),
    driven through the observer instead of a re-render. Both are needed: "re-pin on any resize" passes the first and
    fails the second, and the second is what makes reading back possible.
  */
  describe('growth React cannot predict', () => {
    it('re-pins when content grows after the commit: a rendered table, a decoded image', () => {
      const ro = observableResize();
      const { rerender } = render(thread([ASKED]));
      const pane = viewport(scroller(), { contentHeight: FOLD_PX, foldHeight: FOLD_PX });

      // A reply lands and is followed, the ordinary way.
      pane.grow(120);
      rerender(thread([ASKED, 'deploy finished']));
      expect(newestIsVisible(scroller())).toBe(true);

      // The observer is subscribed, and to the column inside the region: the box whose height IS the content's. If the
      // ref were null when the effect ran, everything below would pass vacuously with the pane already at the bottom.
      expect(ro.subscribers).toBeGreaterThan(0);
      expect(ro.observed).toEqual([scroller().firstElementChild]);

      // NOW the box gets taller with no React commit at all. Nothing re-renders; only the observer can notice.
      pane.grow(BELOW_FOLD_PX);
      expect(newestIsVisible(scroller())).toBe(false);

      ro.fire();

      expect(newestIsVisible(scroller())).toBe(true);
      expect(pane.fromBottom).toBe(0);
    });

    it('leaves a reader who scrolled up where they are when it fires', () => {
      const ro = observableResize();
      render(thread([ASKED]));
      const pane = viewport(scroller(), { contentHeight: 2_000, foldHeight: FOLD_PX });

      pane.readerScrollsTo(0);
      pane.grow(BELOW_FOLD_PX);

      ro.fire();

      expect(pane.scrollTop).toBe(0);
      expect(newestIsVisible(scroller())).toBe(false);
    });

    it('keeps following when the content grows again before the browser reports the pin (a picture decoding in that frame)', () => {
      // Found by the long-thread story in a real browser: a chart at the end of a reply decoded between the pin and the
      // next frame, and the thread stopped 240px short of it. The event for the pin's own scroll arrived after the
      // growth, and read as the reader scrolling up.
      const ro = observableResize();
      const { rerender } = render(thread([ASKED]));
      const pane = viewport(scroller(), { contentHeight: FOLD_PX, foldHeight: FOLD_PX });

      // The reply lands, and the key pins the thread to its end.
      pane.grow(BELOW_FOLD_PX);
      rerender(thread([ASKED, 'deploy finished']));
      expect(pane.fromBottom).toBe(0);

      // In the same frame a picture in it decodes, 240px tall. Then the browser reports the pin's scroll (the reader
      // never touched anything), and the observer reports the growth.
      pane.grow(240);
      pane.scrollIsReported();
      ro.fire();

      expect(pane.fromBottom).toBe(0);
    });

    it('excuses the observer’s own pins the same way: pictures decoding one frame after another are all followed', () => {
      const ro = observableResize();
      render(thread([ASKED]));
      const pane = viewport(scroller(), { contentHeight: FOLD_PX, foldHeight: FOLD_PX });

      // The first picture decodes and the observer pins to it.
      pane.grow(240);
      ro.fire();
      for (const next of [180, 300]) {
        // The next one decodes before that pin is reported.
        pane.grow(next);
        pane.scrollIsReported();
        ro.fire();
        expect(pane.fromBottom).toBe(0);
      }
    });

    it('still hears a reader who scrolls up in the frame the pin was made', () => {
      const ro = observableResize();
      const { rerender } = render(thread([ASKED]));
      const pane = viewport(scroller(), { contentHeight: FOLD_PX, foldHeight: FOLD_PX });
      pane.grow(BELOW_FOLD_PX);
      rerender(thread([ASKED, 'deploy finished']));

      // Their wheel lands before the pin is reported: the event is theirs, so the stick drops.
      pane.readerScrollsTo(100);
      pane.grow(240);
      ro.fire();

      expect(pane.scrollTop).toBe(100);
    });

    it('excuses its own scroll once, not forever: a reader who comes back to exactly where the pin left them is followed', () => {
      const ro = observableResize();
      const { rerender } = render(thread([ASKED]));
      const pane = viewport(scroller(), { contentHeight: FOLD_PX, foldHeight: FOLD_PX });
      pane.grow(BELOW_FOLD_PX);
      rerender(thread([ASKED, 'deploy finished']));
      pane.scrollIsReported();

      // Home, then End: back on the very pixel the pin chose, by their own hand.
      pane.readerScrollsTo(0);
      pane.readerScrollsTo(BELOW_FOLD_PX);
      pane.grow(240);
      ro.fire();

      expect(pane.fromBottom).toBe(0);
    });

    it('keeps watching the same column when the welcome ends', () => {
      // Added in the move. The welcome (centered) and the thread are one element tree with different classes: were the
      // column remounted when the first message arrives, the observer would be left watching a detached box.
      const ro = observableResize();
      const { rerender } = render(thread([], { centered: true, footer: <p>composer</p> }));
      const column = scroller().firstElementChild;
      rerender(thread([ASKED], { footer: <p>composer</p> }));
      expect(scroller().firstElementChild).toBe(column);
      expect(ro.observed).toEqual([column]);

      const pane = viewport(scroller(), { contentHeight: FOLD_PX, foldHeight: FOLD_PX });
      pane.grow(BELOW_FOLD_PX);
      ro.fire();
      expect(pane.fromBottom).toBe(0);
    });

    it('stops watching when the thread unmounts', () => {
      const ro = observableResize();
      const { unmount } = render(thread([ASKED]));
      expect(ro.disconnects).toBe(0);
      unmount();
      expect(ro.disconnects).toBe(1);
    });
  });
});

describe('Thread: the region', () => {
  it('is a focusable named region carrying data-thread and id', () => {
    render(thread([ASKED], { id: 'agent-conversation-a-quill' }));
    const region = scroller();
    // data-thread is public: channel-web's focus returns (after an approval, after creating an agent) find the region by it.
    expect(region.getAttribute('data-thread')).toBe('');
    expect(region.id).toBe('agent-conversation-a-quill');
    // In the Tab order, so a transcript with nothing focusable can still be scrolled from the keyboard.
    expect(region.getAttribute('tabindex')).toBe('0');
    region.focus();
    expect(document.activeElement).toBe(region);
  });

  it('puts the transcript region in the Tab order', () => {
    render(thread([ASKED]));
    expect(scroller().tabIndex).toBe(0);
  });

  it('uses the compact gutter under a compact shell', () => {
    const compact = render(
      <AppShell compact sidebar={<div />} navLabel="Navigation">
        {thread([ASKED])}
      </AppShell>,
    );
    expect(scroller().className).toMatch(/ax-px-lg/);
    expect(scroller().className).not.toMatch(/ax-px-xl/);
    compact.unmount();
    render(thread([ASKED]));
    expect(scroller().className).toMatch(/ax-px-xl/);
  });

  it('has no id unless given one', () => {
    render(thread([ASKED]));
    expect(scroller().hasAttribute('id')).toBe(false);
  });

  it('is not a live region: what to announce stays with the caller', () => {
    // Today's conversation announces through its own status nodes (the composer's announcer, the approval cards); a
    // live or busy region around the whole transcript would read every streamed token aloud.
    render(thread([ASKED]));
    const region = scroller();
    for (const attr of ['aria-live', 'aria-busy', 'aria-atomic', 'aria-relevant']) expect(region.hasAttribute(attr), attr).toBe(false);
    expect(screen.queryByRole('log')).toBeNull();
  });

  it('holds only its children: no text of its own before or after them', () => {
    // channel-web reads the region's text to prove a failed turn's notice is the thread's last word.
    render(thread([ASKED, 'deploy finished']));
    expect(scroller().textContent).toBe(`${ASKED}deploy finished`);
  });

  it('draws its focus ring inside its edge, for keyboard focus', () => {
    render(thread([ASKED]));
    const classes = scroller().classList;
    for (const c of [
      'focus-visible:ax-outline',
      'focus-visible:ax-outline-2',
      'focus-visible:ax-outline-offset-inset',
      'focus-visible:ax-outline-line-ring',
    ])
      expect(classes.contains(c), c).toBe(true);
  });

  it('scrolls, in a column as wide as the chat', () => {
    render(thread([ASKED]));
    const region = scroller();
    expect(region.classList.contains('ax-overflow-y-auto')).toBe(true);
    const column = region.firstElementChild!;
    for (const c of ['ax-mx-auto', 'ax-w-full', 'ax-max-w-wide', 'ax-flex', 'ax-flex-col', 'ax-gap-xl'])
      expect(column.classList.contains(c), c).toBe(true);
    // The side padding is around the column, not in it: padded inside, a chat would be narrower than other pages.
    expect(region.classList.contains('ax-px-xl')).toBe(true);
    expect(column.className).not.toMatch(/ax-px-/);
    expect(column.textContent).toBe(ASKED);
  });
});

describe('Thread: the footer', () => {
  it('renders the footer after the region, inside the column', () => {
    render(thread([ASKED], { footer: <button type="button">Send</button> }));
    const region = scroller();
    const send = screen.getByRole('button', { name: 'Send' });
    // Under the thread, not in it: it never scrolls away with the transcript.
    expect(region.contains(send)).toBe(false);
    expect(region.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The same column as the transcript, so a message and the box under it line up.
    const column = send.parentElement!;
    for (const c of ['ax-mx-auto', 'ax-w-full', 'ax-max-w-wide']) expect(column.classList.contains(c), c).toBe(true);
    expect(column.className).not.toMatch(/ax-px-/);
    const footer = column.parentElement!;
    expect(footer.parentElement).toBe(region.parentElement);
    for (const c of ['ax-px-xl', 'ax-shrink-0', 'ax-pb-lg']) expect(footer.classList.contains(c), c).toBe(true);
    // A block, not a gapped flex column: a caller's empty slot in it (a consent region with nothing waiting) must take no room.
    for (const box of [footer, column]) {
      expect(box.classList.contains('ax-gap-xl')).toBe(false);
      expect(box.classList.contains('ax-flex')).toBe(false);
    }
  });

  it('draws nothing after the region without one', () => {
    render(thread([ASKED]));
    expect(scroller().nextElementSibling).toBeNull();
  });
});

describe('Thread: centered (the welcome)', () => {
  // jsdom can't measure centring; stories.spec.ts does. These pin which box does what.
  it('centres the region and the footer together, and the whole column scrolls when it is taller than the pane', () => {
    render(thread([], { centered: true, footer: <p>composer</p> }));
    const region = scroller();
    const root = region.parentElement!;
    const footer = region.nextElementSibling!;
    // Auto margins, not justify-content: they centre while there is room and fall to 0 when there isn't, so the
    // welcome's top is never cut off above the scroll origin ("safe" centring).
    expect(root.classList.contains('ax-overflow-y-auto')).toBe(true);
    expect(region.classList.contains('ax-mt-auto')).toBe(true);
    expect(region.classList.contains('ax-shrink-0')).toBe(true);
    expect(region.classList.contains('ax-flex-1')).toBe(false);
    expect(footer.classList.contains('ax-mb-auto')).toBe(true);
    expect(root.classList.contains('ax-justify-center')).toBe(false);
  });

  it('centres the region alone when there is no footer', () => {
    render(thread([], { centered: true }));
    const region = scroller();
    expect(region.classList.contains('ax-mt-auto')).toBe(true);
    expect(region.classList.contains('ax-mb-auto')).toBe(true);
  });

  it('is a plain scrolling thread otherwise: the region takes the height, the footer sits under it', () => {
    render(thread([ASKED], { footer: <p>composer</p> }));
    const region = scroller();
    const root = region.parentElement!;
    const footer = region.nextElementSibling!;
    expect(region.classList.contains('ax-flex-1')).toBe(true);
    for (const c of ['ax-mt-auto', 'ax-mb-auto', 'ax-shrink-0']) expect(region.classList.contains(c), c).toBe(false);
    expect(footer.classList.contains('ax-mb-auto')).toBe(false);
    expect(root.classList.contains('ax-overflow-y-auto')).toBe(false);
    for (const c of ['ax-relative', 'ax-flex', 'ax-min-h-none', 'ax-flex-1', 'ax-flex-col']) expect(root.classList.contains(c), c).toBe(true);
  });
});
