// One chat visual: a card holding the agent's HTML in the package Frame, as a
// srcdoc document.
//
// The frame is untrusted, and Frame holds it: scripts only, in an opaque
// origin, no camera, microphone, display capture or geolocation, no referrer.
// Its message gate passes on only what this frame's own window posts (origin
// 'null'), so all the frame can do to us is post messages, and
// parseFrameMessage decides which of those count. Frame posts back with '*'
// because an opaque origin has no name to target; what we send (the theme,
// visibility pings and export requests) is nothing a frame couldn't already
// know.
//
// Anything going wrong ends in one quiet line and the summary, never the
// agent's own error text. An error from the frame unmounts it outright: after
// ready that means its runtime tore the document down, and we don't keep a
// frame around that has said it's compromised.

import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import {
  AsyncState,
  Card,
  Frame,
  IconButton,
  Inline,
  Menu,
  MenuItem,
  Stack,
  Text,
  type FrameHandle,
} from '@project-ax/ui';
import { saveBlob } from '@/lib/file-download';
import { useResolvedTheme } from '@/lib/theme';
import type { ThreadVisual } from '@/lib/workspace-types';
import { isPngBlob, parseFrameMessage } from './frame-messages';
import { DEFAULT_VISUAL_ASSETS } from './visual-assets';
import { VISUAL_DEFAULT_HEIGHT, buildVisualDocument, readThemeTokens, visualFileName } from './visual-doc';
import { loadVisualHtml, recalledHeight, rememberHeight } from './visual-source';

const READY_TIMEOUT_MS = 8_000;
const EXPORT_TIMEOUT_MS = 10_000;

interface Loaded {
  html: string;
  srcdoc: string;
}

export function VisualFrame(props: { conversationId: string; visual: ThreadVisual }): React.JSX.Element {
  const { conversationId, visual } = props;
  const { artifactId, title, summary } = visual;
  const mode = useResolvedTheme();

  // A recalled height means this visual was on screen before: its frame opens
  // at that size. A remount still shows the loading skeleton until the HTML
  // promise resolves (a cached one too), then the frame appears at the
  // recalled height and fades in: one step from the skeleton to frame height,
  // but no flash of the default height and no resize after it.
  const [height, setHeight] = useState(() => recalledHeight(artifactId) ?? VISUAL_DEFAULT_HEIGHT);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);

  const frameRef = useRef<FrameHandle>(null);
  // The srcdoc is the frame's one load: the frame mounts only once its
  // document is built, so it never loads a placeholder first. Any later load
  // means it navigated: the app's frame-src refused it ('none', or only the
  // artifact content origin's /v/ route where one is deployed) and the
  // browser put its own error page — or that route's 404 — in the card. A
  // failure like any other.
  const loads = useRef(0);
  const pendingExports = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // The srcdoc is built once, in the theme of the moment it loads. Later
  // changes go over postMessage; rebuilding would reload the visual.
  const modeRef = useRef(mode);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    let live = true;
    loadVisualHtml(conversationId, artifactId).then(
      (html) => {
        if (!live) return;
        try {
          const srcdoc = buildVisualDocument(
            { html, mode: modeRef.current, tokens: readThemeTokens() },
            DEFAULT_VISUAL_ASSETS,
          );
          loads.current = 0;
          setLoaded({ html, srcdoc });
        } catch {
          setFailed(true);
        }
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [conversationId, artifactId]);

  // The ready budget only runs while someone could be looking: the tab is
  // visible and the card is on screen. A browser may not run a frame it isn't
  // painting, so a visual scrolled out of view (or one that arrived in a
  // background tab) mustn't be failed for being slow. The budget pauses and
  // resumes rather than restarting, so scrolling past a broken visual a few
  // times still ends in the quiet failure after 8 s of it being in view.
  // It starts at mount, not at load, so a fetch that never answers fails too (the fetch
  // has its own timeout as well, for cards that are never seen).
  const cardRef = useRef<HTMLElement>(null);
  const watching = useWatched(cardRef);
  const readyBudget = useRef(READY_TIMEOUT_MS);
  useEffect(() => {
    if (ready || failed || !watching) return;
    const started = Date.now();
    const timer = setTimeout(() => setFailed(true), readyBudget.current);
    return () => {
      clearTimeout(timer);
      readyBudget.current = Math.max(0, readyBudget.current - (Date.now() - started));
    };
  }, [ready, failed, watching]);

  const settleExport = useCallback((requestId: string): boolean => {
    const timer = pendingExports.current.get(requestId);
    if (timer === undefined) return false;
    clearTimeout(timer);
    pendingExports.current.delete(requestId);
    return true;
  }, []);

  // Frame calls this with the data of each message its own window posts (it
  // listens from the commit that mounts the frame, so the first one isn't
  // lost). The data is still the frame's say-so.
  const onFrameMessage = (data: unknown): void => {
    const msg = parseFrameMessage(data, new Set(pendingExports.current.keys()));
    if (!msg) return;
    switch (msg.type) {
      case 'size':
        setHeight(msg.height);
        rememberHeight(artifactId, msg.height);
        return;
      case 'ready':
        // msg.locked is the frame's own claim about itself: never acted on.
        if (!msg.rendered) {
          setFailed(true);
          return;
        }
        setHeight(msg.height);
        rememberHeight(artifactId, msg.height);
        setReady(true);
        return;
      case 'error':
        setFailed(true);
        return;
      case 'export-result': {
        if (!settleExport(msg.requestId)) return;
        const blob = msg.blob;
        void (async () => {
          if (blob && (await isPngBlob(blob))) {
            saveBlob(new Blob([blob], { type: 'image/png' }), visualFileName(title, 'png'));
          } else {
            setExportFailed(true);
          }
        })();
        return;
      }
    }
  };

  const onFrameLoad = (): void => {
    loads.current += 1;
    if (loads.current > 1) setFailed(true);
  };

  // Drop outstanding exports when the frame goes away (failure or unmount).
  useEffect(() => {
    if (failed) clearAll(pendingExports.current);
  }, [failed]);
  useEffect(() => {
    const pending = pendingExports.current;
    return () => clearAll(pending);
  }, []);

  // Covers a theme toggled while loading too: becoming ready posts the current one.
  useEffect(() => {
    if (!ready || failed) return;
    frameRef.current?.post({ type: 'ax-visual:theme', mode, tokens: readThemeTokens() });
  }, [mode, ready, failed]);

  // Tell the frame whenever its card comes into view (and on ready, if it
  // already is). A frame the browser wasn't painting may have built a chart
  // at 0 width; the runtime refits its charts on this.
  useEffect(() => {
    if (!ready || failed || !watching) return;
    frameRef.current?.post({ type: 'ax-visual:visible' });
  }, [ready, failed, watching]);

  const downloadPng = () => {
    const frame = frameRef.current;
    if (!frame || !ready || failed) return;
    setExportFailed(false);
    const requestId = crypto.randomUUID();
    const timer = setTimeout(() => {
      if (settleExport(requestId)) setExportFailed(true);
    }, EXPORT_TIMEOUT_MS);
    pendingExports.current.set(requestId, timer);
    frame.post({ type: 'ax-visual:export', requestId, format: 'png' });
  };

  const downloadHtml = () => {
    if (!loaded) return;
    const doc = buildVisualDocument(
      { html: loaded.html, mode, tokens: readThemeTokens(), standalone: true, title },
      DEFAULT_VISUAL_ASSETS,
    );
    saveBlob(new Blob([doc], { type: 'text/html' }), visualFileName(title, 'html'));
  };

  // The card is what the visibility observer watches (useWatched, through its
  // ref). Until the frame says ready it is transparent, at its size, under
  // Frame's loading overlay; before its document exists there is no frame,
  // only the same loading state.
  return (
    <Card ref={cardRef}>
      <Stack gap="sm">
        <Inline justify="between">
          <Text role="body-strong" truncate>{title}</Text>
          <Menu trigger={<IconButton icon={Download} label="Download visual" intent="quiet" />}>
            <MenuItem disabled={!ready || failed} onSelect={downloadPng}>
              Download as PNG
            </MenuItem>
            <MenuItem disabled={!loaded} onSelect={downloadHtml}>
              Download as HTML
            </MenuItem>
          </Menu>
        </Inline>
        {failed ? (
          <Stack gap="xs">
            <Text role="meta">This visual couldn't be displayed.</Text>
            <Text>{summary}</Text>
          </Stack>
        ) : loaded ? (
          <Frame
            ref={frameRef}
            srcdoc={loaded.srcdoc}
            title={title}
            description={summary}
            height={height}
            loading={!ready}
            loadingLabel="Loading visual"
            onLoad={onFrameLoad}
            onMessage={onFrameMessage}
          />
        ) : (
          <AsyncState status="loading" skeleton="block" loadingLabel="Loading visual" />
        )}
        {exportFailed && (
          <Text role="meta">We couldn't make a picture of this visual. The HTML download still works.</Text>
        )}
      </Stack>
    </Card>
  );
}

/**
 * True while the page is visible and the element intersects the viewport.
 * Without IntersectionObserver the element counts as on screen, so the ready
 * timeout still applies.
 */
function useWatched(ref: React.RefObject<HTMLElement | null>): boolean {
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible');
  const [onScreen, setOnScreen] = useState(() => typeof IntersectionObserver !== 'function');

  useEffect(() => {
    const update = () => setPageVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1];
      if (last) setOnScreen(last.isIntersecting);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return pageVisible && onScreen;
}

function clearAll(pending: Map<string, ReturnType<typeof setTimeout>>): void {
  for (const timer of pending.values()) clearTimeout(timer);
  pending.clear();
}

export default VisualFrame;
