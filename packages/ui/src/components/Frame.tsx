import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, type ReactElement, type Ref } from 'react';
import { cx } from '../internal/cx.js';
import { AsyncState } from './AsyncState.js';

// THE SAFETY MODEL. Nobody here wrote what a Frame holds: an agent's HTML document (srcdoc) or an artifact page served
// by the content origin (url). The caller picks the content. How it is held belongs to this file, and none of it is a
// prop:
//   - the sandbox: a srcdoc frame may run scripts and nothing else; a url frame may also start downloads. Neither gets
//     the same-origin token, so the document always runs in an opaque origin, with no storage and no reach into this
//     page. Neither may open popups, navigate the top window or submit forms;
//   - the permissions policy: no camera, microphone, display capture or geolocation. Browsers already deny these to a
//     cross-origin frame unless the page delegates them; saying so means a later `allow` can't hand one over by accident;
//   - no referrer;
//   - a url frame loads only an absolute http(s) address. That's a second, generic layer: the caller's own check runs
//     first (channel-web's checkContentOriginUrl: the content origin's /v/ route, never this app's origin);
//   - the message gate. A message reaches onMessage only if its source is this frame's own window and its origin is
//     'null', which is what a frame sandboxed without the same-origin token posts with. Other windows post to this page
//     too (an OAuth popup, an extension, another frame), and none of them gets to speak for this one. With no frame
//     mounted, nothing matches, not even a message whose source is null. Without onMessage there is no listener at all.
// A srcdoc document's own defences travel inside it, and they are the caller's to bring: a CSP meta first thing in its
// <head>, and the WebRTC/child-frame guard (@ax/frame-guard) inlined as a script that runs before any of the agent's
// markup, because CSP doesn't cover WebRTC and a child frame gets fresh constructors. channel-web's visual-doc.ts writes
// both, and the root drift guard keeps every channel-web srcdoc Frame in VisualFrame.tsx, its one caller. The app's
// frame-src limits where any frame can navigate.
//
// Plain literals, one per line, on purpose: the root drift guard (scripts/__tests__/artifact-frame-strings-drift.test.js)
// reads them from this file's source and pins them to the content origin's wrapper page and to visual-doc.ts.
const SRCDOC_SANDBOX = 'allow-scripts';
const URL_SANDBOX = 'allow-scripts allow-downloads';
const FRAME_ALLOW = "camera 'none'; microphone 'none'; display-capture 'none'; geolocation 'none'";
// A srcdoc frame's height in CSS pixels, held to the same range the visual protocol clamps a frame's reports to.
const MIN_HEIGHT = 48;
const MAX_HEIGHT = 1200;
const DEFAULT_HEIGHT = 280;

interface SrcdocSource {
  /** A whole HTML document, prepared by the caller. It must bring its own CSP and inline the WebRTC/child-frame guard
   *  (@ax/frame-guard), which CSP doesn't cover: Frame adds neither. Runs scripts in an opaque origin, and nothing more. */
  srcdoc: string;
  url?: never;
  /** CSS pixels: rounded, then held to 48–1200. Default 280. It is the frame's `height` attribute, never a style. */
  height?: number;
}

interface UrlSource {
  /** An absolute http(s) address. Anything else renders nothing, and development logs it once. The frame fills its
   *  container and is at least 480px tall. */
  url: string;
  srcdoc?: never;
  height?: never;
}

export type FrameProps = (SrcdocSource | UrlSource) & {
  /** Names the frame. */
  title: string;
  /** What the frame shows, in words: its accessible description. */
  description?: string;
  /** While true the frame is transparent but keeps its place and size, under a loading overlay. */
  loading?: boolean;
  /** What the loading overlay announces. Default 'Loading'. */
  loadingLabel?: string;
  /** Called each time the frame finishes loading a document. */
  onLoad?: () => void;
  /** The data of each message this frame's own window posts. Untrusted: validate every field. */
  onMessage?: (data: unknown) => void;
  ref?: Ref<FrameHandle>;
};

export interface FrameHandle {
  /** Posts to this frame's window with target '*', since an opaque origin has no name to target. Whatever document the
   *  frame holds receives it, so send nothing secret. Does nothing while no frame is mounted. */
  post(message: unknown): void;
}

// The srcdoc box is exactly the frame's height, so the loading overlay covers the frame and nothing else.
const SRCDOC_BOX = 'ax-relative';
const SRCDOC_FRAME = 'ax-block ax-w-full ax-border-0';
// A url frame fills its container (it grows in a flex column) and never gets shorter than 480px.
const URL_BOX = 'ax-relative ax-flex ax-flex-1 ax-flex-col ax-min-h-frame';
const URL_FRAME =
  'ax-box-border ax-flex-1 ax-w-full ax-rounded-md ax-border ax-border-solid ax-border-line-border ax-bg-surface';
const OVERLAY = 'ax-absolute ax-inset-none';
const FADE = 'ax-transition-opacity ax-duration-base motion-reduce:ax-transition-none';

const REFUSED = 'Frame: a url frame takes an absolute http(s) address only, so nothing is shown.';

// Absolute http(s) only: a relative path, javascript:, data:, about: or any other scheme never becomes a frame's address.
function httpAddress(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    // Return the parsed href, not `url`: `https:/v/x` parses as https://v/x here, but the browser would resolve the raw
    // string against the app's own origin.
    const { protocol, href } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? href : undefined;
  } catch {
    return undefined;
  }
}

// Rounded, then held to MIN_HEIGHT–MAX_HEIGHT, as the visual protocol's clampHeight does. NaN isn't a height.
function frameHeight(height: number | undefined): number {
  if (height === undefined || Number.isNaN(height)) return DEFAULT_HEIGHT;
  return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(height)));
}

// Dev-only, once per mount, SSR-safe (effects never run on the server): useNestingGuard's pattern. The report leaves the
// address out, since it may carry a token.
function useRefusedReport(refused: boolean): void {
  const reported = useRef(false);
  useEffect(() => {
    if (!refused || reported.current || process.env.NODE_ENV === 'production') return;
    reported.current = true;
    console.error(REFUSED);
  }, [refused]);
}

/**
 * A sandboxed frame for content this app didn't write: `srcdoc` (an agent's HTML document, sized by `height`) or `url`
 * (a page on the content origin, filling its container). The sandbox, permissions policy, referrer policy and message
 * gate are fixed here (see THE SAFETY MODEL above). `ref` gives a `FrameHandle` for posting to the frame.
 */
export function Frame(props: FrameProps): ReactElement | null {
  const { title, description, loading = false, loadingLabel = 'Loading', onLoad, onMessage, ref } = props;
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const descriptionId = useId();
  const { srcdoc } = props;
  const address = srcdoc === undefined ? httpAddress(props.url) : undefined;
  useRefusedReport(srcdoc === undefined && address === undefined);

  // The latest onMessage, read when a message arrives, so a caller's inline arrow doesn't re-add the listener each render.
  const latest = useRef(onMessage);
  useLayoutEffect(() => {
    latest.current = onMessage;
  });
  // A layout effect, not a passive one: the frame is in the page from this commit and can post before React gets to
  // passive effects (the scheduler yields under load), and a first message lost there is never sent again.
  const listening = onMessage !== undefined;
  useLayoutEffect(() => {
    if (!listening) return;
    const onWindowMessage = (event: MessageEvent): void => {
      const win = iframeRef.current?.contentWindow ?? null;
      if (win === null || event.source !== win || event.origin !== 'null') return;
      latest.current?.(event.data);
    };
    window.addEventListener('message', onWindowMessage);
    return () => window.removeEventListener('message', onWindowMessage);
  }, [listening]);

  useImperativeHandle(
    ref,
    () => ({
      post(message: unknown): void {
        // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration -- a sandboxed frame has an opaque origin, so there is no target origin to name; the target is this frame's own contentWindow, and FrameHandle tells callers to send nothing secret
        iframeRef.current?.contentWindow?.postMessage(message, '*');
      },
    }),
    [],
  );

  const shown = cx(loading ? 'ax-opacity-0' : 'ax-opacity-100', FADE);
  const describedBy = description === undefined ? undefined : descriptionId;
  const extras = (
    <>
      {loading ? (
        <div className={OVERLAY}>
          <AsyncState status="loading" skeleton="block" loadingLabel={loadingLabel} />
        </div>
      ) : null}
      {description === undefined ? null : (
        <span id={descriptionId} className="ax-sr-only">
          {description}
        </span>
      )}
    </>
  );

  // Each source keys its own box, so switching sources mounts a fresh frame: no browsing context crosses sandboxes.
  if (srcdoc !== undefined) {
    return (
      <div key="srcdoc" className={SRCDOC_BOX}>
        <iframe
          ref={iframeRef}
          srcDoc={srcdoc}
          sandbox={SRCDOC_SANDBOX}
          allow={FRAME_ALLOW}
          referrerPolicy="no-referrer"
          title={title}
          aria-describedby={describedBy}
          height={frameHeight(props.height)}
          onLoad={onLoad}
          className={cx(SRCDOC_FRAME, shown)}
        />
        {extras}
      </div>
    );
  }
  if (address === undefined) return null;
  return (
    <div key="url" className={URL_BOX}>
      <iframe
        ref={iframeRef}
        src={address}
        sandbox={URL_SANDBOX}
        allow={FRAME_ALLOW}
        referrerPolicy="no-referrer"
        title={title}
        aria-describedby={describedBy}
        onLoad={onLoad}
        className={cx(URL_FRAME, shown)}
      />
      {extras}
    </div>
  );
}
