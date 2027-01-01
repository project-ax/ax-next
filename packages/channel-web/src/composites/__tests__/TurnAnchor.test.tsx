/**
 * TurnAnchor: the box a conversation turn sits in, so a memory can point at it from outside the thread (TASK-627,
 * TASK-642). `lib/thread-jump.ts` finds it by `data-turn-id` / `data-turn-ids` and sets `data-highlight` on it;
 * the `highlight:` preset variant paints that.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  HIGHLIGHT_ATTR,
  jumpToSource,
  previewSource,
  SOURCE_FLASH_MS,
  TURN_ID_ATTR,
  TURN_IDS_ATTR,
} from '@/lib/thread-jump';
import { TurnAnchor } from '../TurnAnchor';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('TurnAnchor', () => {
  it('renders the turn id, the folded turn ids, the test id and its children', () => {
    render(
      <TurnAnchor turnId="t2" turnIds="t2 t3" testId="workspace-user-message">
        <p>hello</p>
      </TurnAnchor>,
    );
    const anchor = screen.getByTestId('workspace-user-message');
    expect(anchor.getAttribute('data-turn-id')).toBe('t2');
    expect(anchor.getAttribute('data-turn-ids')).toBe('t2 t3');
    expect(anchor).toHaveTextContent('hello');
  });

  it('draws no turn-ids or test id attribute when none is given', () => {
    const { container } = render(
      <TurnAnchor turnId="t1">
        <p>x</p>
      </TurnAnchor>,
    );
    const anchor = container.firstElementChild as HTMLElement;
    expect(anchor.hasAttribute('data-turn-ids')).toBe(false);
    expect(anchor.hasAttribute('data-testid')).toBe(false);
  });

  it('names the attributes thread-jump looks up', () => {
    expect(TURN_ID_ATTR).toBe('data-turn-id');
    expect(TURN_IDS_ATTR).toBe('data-turn-ids');
    expect(HIGHLIGHT_ATTR).toBe('data-highlight');
  });

  it('carries the highlight: classes and the transition', () => {
    render(
      <TurnAnchor turnId="t1" testId="a">
        <p>x</p>
      </TurnAnchor>,
    );
    const anchor = screen.getByTestId('a');
    anchor.setAttribute('data-highlight', 'flash');
    const classes = anchor.className.split(/\s+/);
    for (const c of [
      'highlight:ax-bg-selected',
      'ax-rounded-md',
      'motion-safe:ax-transition-colors',
    ]) {
      expect(classes, c).toContain(c);
    }
    // The warning colours say something is wrong. Nothing is, here.
    expect(anchor.className).not.toMatch(/warning|ring/);
  });

  it('bleeds the highlight past the row without moving the row', () => {
    render(
      <TurnAnchor turnId="t1" testId="a">
        <p>x</p>
      </TurnAnchor>,
    );
    const classes = screen.getByTestId('a').className.split(/\s+/);
    // The same pair on each side: the box grows by the padding and the margin takes it back.
    expect(classes).toContain('-ax-mx-md');
    expect(classes).toContain('ax-px-md');
  });
});

describe('thread-jump on a TurnAnchor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  function mount(): HTMLElement {
    render(
      <TurnAnchor turnId="t7" turnIds="t7 t8" testId="turn">
        <p>x</p>
      </TurnAnchor>,
    );
    return screen.getByTestId('turn');
  }

  it('previewSource sets data-highlight="preview" and clears it again', () => {
    const anchor = mount();
    previewSource('t7', true);
    expect(anchor.getAttribute('data-highlight')).toBe('preview');
    previewSource('t7', false);
    expect(anchor.hasAttribute('data-highlight')).toBe(false);
  });

  it('finds a folded reply by any of its turn ids', () => {
    const anchor = mount();
    previewSource('t8', true);
    expect(anchor.getAttribute('data-highlight')).toBe('preview');
  });

  it('jumpToSource scrolls the anchor to the centre, sets "flash", and clears it after SOURCE_FLASH_MS', () => {
    const anchor = mount();
    const scroll = vi.fn();
    anchor.scrollIntoView = scroll;
    expect(jumpToSource('t7')).toBe(true);
    expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
    expect(anchor.getAttribute('data-highlight')).toBe('flash');
    vi.advanceTimersByTime(SOURCE_FLASH_MS - 1);
    expect(anchor.getAttribute('data-highlight')).toBe('flash');
    vi.advanceTimersByTime(1);
    expect(anchor.hasAttribute('data-highlight')).toBe(false);
    expect(jumpToSource('not-on-screen')).toBe(false);
  });

  it('jumps without animation under reduced motion', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q }));
    const anchor = mount();
    const scroll = vi.fn();
    anchor.scrollIntoView = scroll;
    jumpToSource('t7');
    expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: 'auto' });
  });

  it('a second jump restarts the flash instead of clearing it early', () => {
    const anchor = mount();
    jumpToSource('t7');
    vi.advanceTimersByTime(SOURCE_FLASH_MS - 500);
    jumpToSource('t7');
    vi.advanceTimersByTime(600);
    expect(anchor.getAttribute('data-highlight')).toBe('flash');
    vi.advanceTimersByTime(SOURCE_FLASH_MS);
    expect(anchor.hasAttribute('data-highlight')).toBe(false);
  });

  it('hover never cancels a flash in progress, and leaving never clears one', () => {
    const anchor = mount();
    jumpToSource('t7');
    previewSource('t7', true);
    expect(anchor.getAttribute('data-highlight')).toBe('flash');
    previewSource('t7', false);
    expect(anchor.getAttribute('data-highlight')).toBe('flash');
  });
});
