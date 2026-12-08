// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StrictMode, createRef, useLayoutEffect } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Frame, type FrameHandle } from '../index.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// Frame holds content nobody here wrote: an agent's HTML (srcdoc) or an artifact page on the content origin (url).
// Every string and number below is written out rather than imported, so a change to the component fails here. Where
// each one's twin lives (the root drift guard, scripts/__tests__/artifact-frame-strings-drift.test.js, keeps the
// sandbox and `allow` strings and the height range equal to Frame.tsx's):
//   - the srcdoc sandbox and the `allow` policy: channel-web's visual-doc.ts (VISUAL_IFRAME_SANDBOX, UNTRUSTED_FRAME_ALLOW);
//   - the url sandbox and no-referrer: the content origin's wrapper page restates both (content-origin.ts
//     WRAPPER_FRAME_SANDBOX); ArtifactPreview.tsx held the app's copy (IFRAME_SANDBOX) until it moved onto Frame;
//   - the message gate: moved here from channel-web's visual/frame-messages.ts, whose parseFrameMessage now checks
//     only the data;
//   - the 48–1200 clamp: that file's clampHeight, on visual-doc.ts's VISUAL_MIN_HEIGHT and VISUAL_MAX_HEIGHT.
const FRAME_ALLOW = "camera 'none'; microphone 'none'; display-capture 'none'; geolocation 'none'";
const DOC = '<!doctype html><p>chart</p>';
const ADDRESS = 'https://content.example/v/tok';
const REFUSED = 'Frame: a url frame takes an absolute http(s) address only, so nothing is shown.';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../ui.css'), 'utf8');
const classes = (el: Element | null): string[] => (el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
const frameIn = (container: HTMLElement): HTMLIFrameElement | null => container.querySelector('iframe');
const windowOf = (title: string): Window => (screen.getByTitle(title) as HTMLIFrameElement).contentWindow!;

function fromWindow(source: Window | null, origin: string, data: unknown): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { source, origin, data }));
  });
}

const messageListeners = (spy: { mock: { calls: unknown[][] } }): unknown[] =>
  spy.mock.calls.filter(([type]) => type === 'message').map(([, listener]) => listener);

describe('Frame: the sandbox', () => {
  it('sandboxes a srcdoc frame with scripts only', () => {
    const { container } = render(<Frame srcdoc={DOC} title="Issues per cycle" />);
    const f = screen.getByTitle('Issues per cycle');
    expect(f.tagName).toBe('IFRAME');
    expect(f.getAttribute('sandbox')).toBe('allow-scripts');
    expect(f.getAttribute('allow')).toBe(FRAME_ALLOW);
    expect(f.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(f.getAttribute('srcdoc')).toBe(DOC);
    expect(f.hasAttribute('src')).toBe(false);
    expect(container.innerHTML).not.toContain('allow-same-origin');
  });

  it('sandboxes a url frame with scripts and downloads, never same-origin', () => {
    const { container } = render(<Frame url={ADDRESS} title="Q3 report" />);
    const f = screen.getByTitle('Q3 report');
    expect(f.getAttribute('sandbox')).toBe('allow-scripts allow-downloads');
    expect(f.getAttribute('allow')).toBe(FRAME_ALLOW);
    expect(f.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(f.getAttribute('src')).toBe(ADDRESS);
    expect(f.hasAttribute('srcdoc')).toBe(false);
    // It fills its container instead: no height of its own.
    expect(f.hasAttribute('height')).toBe(false);
    expect(f.outerHTML).not.toContain('allow-same-origin');
    expect(container.innerHTML).not.toContain('allow-same-origin');
  });

  it('renders nothing for a url that is not absolute http(s)', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refused = [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' javascript:alert(1)',
      '/v/x',
      '//content.example/v/x',
      'data:text/html,x',
      'ftp://x.test/a',
      'about:blank',
      'http://',
      '',
    ];
    for (const url of refused) {
      const { container, unmount } = render(<Frame url={url} title="Report" description="d" loading />);
      expect(container.innerHTML, url).toBe('');
      expect(err, url).toHaveBeenCalledTimes(1);
      expect(err, url).toHaveBeenCalledWith(REFUSED);
      err.mockClear();
      unmount();
    }
    // http and https are the two it takes.
    for (const url of ['http://127.0.0.1:9091/v/tok', ADDRESS]) {
      const { container, unmount } = render(<Frame url={url} title="Report" />);
      expect(frameIn(container)?.getAttribute('src'), url).toBe(url);
      unmount();
    }
    // The frame loads the parsed, absolute address, never the raw string: `https:/v/x` parses as https://v/x, but a
    // browser would resolve the raw string against the app's own origin.
    for (const [url, href] of [
      ['https:/v/x', 'https://v/x'],
      ['https:foo', 'https://foo/'],
      [' https://content.example/v/tok', 'https://content.example/v/tok'],
    ] as const) {
      const { container, unmount } = render(<Frame url={url} title="Report" />);
      expect(frameIn(container)?.getAttribute('src'), url).toBe(href);
      unmount();
    }
    expect(err).not.toHaveBeenCalled();
  });

  it('reports a refused url once per mount, even under StrictMode, and never in production', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ui = (
      <StrictMode>
        <Frame url="javascript:alert(1)" title="Report" />
      </StrictMode>
    );
    const { rerender, unmount } = render(ui);
    rerender(ui);
    expect(err).toHaveBeenCalledTimes(1);
    unmount();
    err.mockClear();
    vi.stubEnv('NODE_ENV', 'production');
    render(<Frame url="javascript:alert(1)" title="Report" />);
    expect(err).not.toHaveBeenCalled();
  });

  it('gives a fresh frame when the source switches between srcdoc and url', () => {
    // No browsing context is carried from one sandbox to the other.
    const { container, rerender } = render(<Frame srcdoc={DOC} title="Preview" />);
    const first = frameIn(container);
    rerender(<Frame url={ADDRESS} title="Preview" />);
    const second = frameIn(container);
    expect(second).not.toBe(first);
    expect(second?.getAttribute('sandbox')).toBe('allow-scripts allow-downloads');
    rerender(<Frame srcdoc={DOC} title="Preview" />);
    expect(frameIn(container)).not.toBe(second);
    expect(frameIn(container)?.getAttribute('sandbox')).toBe('allow-scripts');
  });
});

describe('Frame: size and state', () => {
  it('clamps the height and sets it as an attribute, never a style', () => {
    const at = (height?: number): string | null => {
      const { container, unmount } = render(<Frame srcdoc={DOC} title="Chart" {...(height === undefined ? {} : { height })} />);
      const f = frameIn(container);
      expect(f?.getAttribute('style'), String(height)).toBeNull();
      expect(container.querySelector('[style]'), String(height)).toBeNull();
      const value = f?.getAttribute('height') ?? null;
      unmount();
      return value;
    };
    expect(at(10)).toBe('48');
    expect(at(50_000)).toBe('1200');
    expect(at()).toBe('280');
    // Rounded first, as clampHeight does: 300.4 is 300 and 47.5 rounds up to the floor.
    expect(at(300.4)).toBe('300');
    expect(at(47.5)).toBe('48');
    expect(at(-5)).toBe('48');
    expect(at(Infinity)).toBe('1200');
    expect(at(Number.NaN)).toBe('280');

    // A new height lands on the same frame (VisualFrame grows as its visual reports its size).
    const { container, rerender } = render(<Frame srcdoc={DOC} title="Chart" height={300} />);
    const f = frameIn(container);
    rerender(<Frame srcdoc={DOC} title="Chart" height={400} />);
    expect(frameIn(container)).toBe(f);
    expect(f?.getAttribute('height')).toBe('400');
  });

  it('hides the frame while loading but keeps its size', () => {
    const { container, rerender } = render(<Frame srcdoc={DOC} title="Chart" height={400} loading loadingLabel="Loading visual" />);
    const f = frameIn(container)!;
    expect(f.isConnected).toBe(true);
    expect(classes(f)).toContain('ax-opacity-0');
    // In flow, at its height: the box keeps the frame's size while the overlay covers it.
    expect(classes(f)).not.toContain('ax-absolute');
    expect(f.getAttribute('height')).toBe('400');
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('Loading visual');
    expect(status.getAttribute('aria-busy')).toBe('true');

    // Loading ends on the same frame: a remount would load the document again.
    rerender(<Frame srcdoc={DOC} title="Chart" height={400} />);
    expect(frameIn(container)).toBe(f);
    expect(classes(f)).not.toContain('ax-opacity-0');
    expect(classes(f)).toContain('ax-opacity-100');
    expect(screen.queryByRole('status')).toBeNull();
    cleanup();

    render(<Frame url={ADDRESS} title="Report" loading />);
    expect(classes(screen.getByTitle('Report'))).toContain('ax-opacity-0');
    expect(screen.getByRole('status').textContent).toBe('Loading');
  });

  it('a url frame fills its container, at least 480px tall', () => {
    const { container } = render(<Frame url={ADDRESS} title="Report" />);
    const box = container.firstElementChild!;
    expect(classes(box)).toEqual(expect.arrayContaining(['ax-flex', 'ax-flex-1', 'ax-flex-col', 'ax-min-h-frame']));
    expect(classes(frameIn(container))).toContain('ax-flex-1');
    expect(css).toMatch(/\.ax-min-h-frame\s*\{\s*min-height:\s*480px;?\s*\}/);
  });

  it('describes the frame', () => {
    render(<Frame srcdoc={DOC} title="Chart" description="Down 12%." />);
    const id = screen.getByTitle('Chart').getAttribute('aria-describedby');
    expect(id).toBeTruthy();
    const description = document.getElementById(id!);
    expect(description?.textContent).toBe('Down 12%.');
    expect(classes(description)).toEqual(['ax-sr-only']);
    cleanup();

    render(<Frame url={ADDRESS} title="Report" description="The Q3 numbers." />);
    expect(document.getElementById(screen.getByTitle('Report').getAttribute('aria-describedby')!)?.textContent).toBe('The Q3 numbers.');
    cleanup();

    render(<Frame srcdoc={DOC} title="Chart" />);
    expect(screen.getByTitle('Chart').hasAttribute('aria-describedby')).toBe(false);
  });

  it('calls onLoad when the frame loads', () => {
    const onLoad = vi.fn();
    render(<Frame srcdoc={DOC} title="Chart" onLoad={onLoad} />);
    const before = onLoad.mock.calls.length;
    fireEvent.load(screen.getByTitle('Chart'));
    expect(onLoad).toHaveBeenCalledTimes(before + 1);
  });
});

describe('Frame: messages', () => {
  it('passes on only messages from its own window with origin null', () => {
    const onMessage = vi.fn();
    render(
      <>
        <Frame srcdoc={DOC} title="Mine" onMessage={onMessage} />
        <Frame srcdoc={DOC} title="Other" />
      </>,
    );
    const mine = windowOf('Mine');
    fromWindow(mine, 'null', { type: 'ax-visual:size', height: 300 });
    expect(onMessage).toHaveBeenCalledTimes(1);
    // The data, not the event: who sent it is the gate's business.
    expect(onMessage).toHaveBeenCalledWith({ type: 'ax-visual:size', height: 300 });

    fromWindow(window, 'null', { n: 1 }); // this window: the app itself, an extension
    fromWindow(windowOf('Other'), 'null', { n: 2 }); // another frame on the page
    fromWindow(mine, 'https://x.test', { n: 3 }); // the right window with a named origin: not a sandboxed frame
    fromWindow(mine, window.location.origin, { n: 4 });
    fromWindow(mine, '', { n: 5 });
    expect(onMessage).toHaveBeenCalledTimes(1);
    cleanup();

    // A url frame keeps the same gate.
    const onArtifact = vi.fn();
    render(<Frame url={ADDRESS} title="Report" onMessage={onArtifact} />);
    fromWindow(window, 'null', { n: 6 });
    fromWindow(windowOf('Report'), 'https://content.example', { n: 7 });
    expect(onArtifact).not.toHaveBeenCalled();
    fromWindow(windowOf('Report'), 'null', { n: 8 });
    expect(onArtifact).toHaveBeenCalledWith({ n: 8 });
  });

  it('listens from the commit that mounts the frame, before any passive effect runs', () => {
    // The frame is in the page from that commit, so it can post before React gets to its passive effects (the scheduler
    // yields under load); a first message lost there is a visual that never says it's ready. VisualFrame used to listen
    // before its frame existed. The probe posts from a layout effect: after Frame's own, before any passive one.
    const onMessage = vi.fn();
    function Probe() {
      useLayoutEffect(() => {
        const win = (document.querySelector('iframe[title="Chart"]') as HTMLIFrameElement).contentWindow;
        window.dispatchEvent(new MessageEvent('message', { source: win, origin: 'null', data: { type: 'ready' } }));
      }, []);
      return null;
    }
    render(
      <>
        <Frame srcdoc={DOC} title="Chart" onMessage={onMessage} />
        <Probe />
      </>,
    );
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage).toHaveBeenCalledWith({ type: 'ready' });
  });

  it('accepts nothing once the frame is gone, even a null source', () => {
    const onMessage = vi.fn();
    const { unmount } = render(<Frame srcdoc={DOC} title="Chart" onMessage={onMessage} />);
    const win = windowOf('Chart');
    unmount();
    fromWindow(win, 'null', { n: 1 });
    fromWindow(null, 'null', { n: 2 });
    expect(onMessage).not.toHaveBeenCalled();

    // A frame with no window (a refused url mounts none) has nothing a null source could match.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<Frame url="javascript:alert(1)" title="Report" onMessage={onMessage} />);
    fromWindow(null, 'null', { n: 3 });
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('adds no message listener without onMessage', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    render(
      <>
        <Frame srcdoc={DOC} title="Chart" loading />
        <Frame url={ADDRESS} title="Report" description="d" />
      </>,
    );
    expect(messageListeners(add)).toHaveLength(0);
    cleanup();

    // With onMessage: exactly one, and unmounting removes that same one.
    const live = render(<Frame srcdoc={DOC} title="Live" onMessage={() => {}} />);
    expect(messageListeners(add)).toHaveLength(1);
    live.unmount();
    expect(messageListeners(remove)).toEqual(messageListeners(add));
  });

  it('stops listening when onMessage goes away, and keeps one listener under StrictMode', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const { rerender } = render(<Frame srcdoc={DOC} title="Chart" onMessage={() => {}} />);
    expect(messageListeners(add)).toHaveLength(1);
    rerender(<Frame srcdoc={DOC} title="Chart" />);
    expect(messageListeners(remove)).toEqual(messageListeners(add));
    cleanup();
    add.mockClear();
    remove.mockClear();

    // StrictMode mounts, unmounts and mounts again: whatever it added, all but one is removed, and that one still works.
    const got = vi.fn();
    const strict = render(
      <StrictMode>
        <Frame srcdoc={DOC} title="Chart" onMessage={got} />
      </StrictMode>,
    );
    const live = messageListeners(add).filter((l) => !messageListeners(remove).includes(l));
    expect(live).toHaveLength(1);
    const win = frameIn(strict.container)!.contentWindow;
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'x' }, origin: 'null', source: win }));
    expect(got).toHaveBeenCalledTimes(1);
  });

  it('reads the latest onMessage without listening again', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<Frame srcdoc={DOC} title="Chart" onMessage={first} />);
    rerender(<Frame srcdoc={DOC} title="Chart" onMessage={second} />);
    expect(messageListeners(add)).toHaveLength(1);
    fromWindow(windowOf('Chart'), 'null', { n: 1 });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith({ n: 1 });
  });

  it('post() sends to the frame window', () => {
    const ref = createRef<FrameHandle>();
    const { unmount } = render(<Frame srcdoc={DOC} title="Chart" ref={ref} />);
    const post = vi.spyOn(windowOf('Chart'), 'postMessage').mockImplementation(() => {});
    ref.current!.post({ t: 1 });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith({ t: 1 }, '*');

    // A handle kept past unmount sends nothing.
    const kept = ref.current!;
    unmount();
    expect(ref.current).toBeNull();
    kept.post({ t: 2 });
    expect(post).toHaveBeenCalledTimes(1);
  });
});
