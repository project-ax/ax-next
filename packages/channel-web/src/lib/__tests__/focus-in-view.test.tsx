/**
 * jsdom lays nothing out, so the box and what is in it say where they are themselves. Today's stories check the same
 * page in a real browser.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useFocusInView } from '../focus-in-view';

let resized: () => void;
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        resized = cb;
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

/** A box from 100 to 500, with things at these places in what it scrolls. */
let places: Record<string, [top: number, height: number]>;
function Page({ withDialog = false }) {
  useFocusInView();
  return (
    <>
      <div data-testid="box" style={{ overflowY: 'auto' }}>
        {Object.keys(places).map((name) => (
          <button key={name}>{name}</button>
        ))}
        {withDialog && <div role="dialog"><button>in a dialog</button></div>}
      </div>
      <button>message box</button>
    </>
  );
}
function show(at: typeof places, props = {}) {
  places = at;
  render(<Page {...props} />);
  const box = screen.getByTestId('box');
  Object.defineProperty(box, 'scrollHeight', { value: 2000 });
  Object.defineProperty(box, 'clientHeight', { value: 400 });
  box.getBoundingClientRect = () => new DOMRect(0, 100, 300, 400);
  for (const el of box.querySelectorAll('button')) {
    el.getBoundingClientRect = () => {
      const [top, height] = places[el.textContent!] ?? [900, 40];
      return new DOMRect(0, 100 + top - box.scrollTop, 300, height);
    };
  }
  return box;
}
const focus = (name: string) => act(() => screen.getByRole('button', { name }).focus({ preventScroll: true }));

it('brings what has the keyboard into full view, with room for its ring', () => {
  const box = show({ first: [0, 40], half: [380, 40], far: [900, 40] });
  focus('half');
  expect(box.scrollTop).toBe(28); // 380 + 40 + 8 - 400
  focus('far');
  expect(box.scrollTop).toBe(548);
  focus('half');
  expect(box.scrollTop).toBe(372); // up again, to just above it
});

it('leaves the page where it is for what is in view already, or outside the box', () => {
  const box = show({ first: [100, 40], second: [200, 40] });
  box.scrollTop = 30;
  focus('first');
  focus('second');
  focus('message box');
  expect(box.scrollTop).toBe(30);
});

it('shows the beginning of what is taller than the box', () => {
  const box = show({ tall: [600, 700] });
  focus('tall');
  expect(box.scrollTop).toBe(592);
});

it('keeps it in view when something above it grows, unless the person has scrolled away from it', () => {
  const box = show({ notice: [300, 40] });
  focus('notice');
  expect(box.scrollTop).toBe(0);
  places['notice'] = [500, 40];
  act(resized);
  expect(box.scrollTop).toBe(148);
  box.scrollTop = 0;
  fireEvent.scroll(box);
  places['notice'] = [600, 40];
  act(resized);
  expect(box.scrollTop).toBe(0);
});

it('moves nothing under a press, and again once the press is over', async () => {
  const box = show({ half: [380, 40] });
  fireEvent.mouseDown(screen.getByRole('button', { name: 'half' }));
  focus('half');
  expect(box.scrollTop).toBe(0);
  await act(() => new Promise((r) => setTimeout(r, 0)));
  act(() => screen.getByRole('button', { name: 'half' }).blur());
  focus('half');
  expect(box.scrollTop).toBe(28);
});

it('leaves a dialog to itself', () => {
  const box = show({ first: [0, 40] }, { withDialog: true });
  focus('in a dialog');
  expect(box.scrollTop).toBe(0);
});
