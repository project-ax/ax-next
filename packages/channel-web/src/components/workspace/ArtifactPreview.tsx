/**
 * One artifact version, drawn for reading. The owner's viewer and the share
 * page both use it.
 *
 * WHAT IT DRAWS IS UNTRUSTED (I5, spec §6.5). An agent wrote these bytes, and
 * an agent can be talked into anything by what it read. So:
 *
 *   - HTML is never put into this document. It loads in the package `Frame`,
 *     by url, from a minted address on the CONTENT origin — a different site.
 *     How the frame holds it is Frame's, not a prop: scripts and downloads
 *     and nothing else (§6.5). Never the same-origin token (the page would
 *     get an origin it could use), never top navigation (it could navigate
 *     this tab to a look-alike sign-in page). No camera, microphone, display
 *     capture or geolocation, and no referrer. Those strings live in the
 *     package's Frame.tsx. The root drift guard
 *     (scripts/__tests__/artifact-frame-strings-drift.test.js) pins its
 *     sandbox and `allow` strings to the content origin's own wrapper page,
 *     which restates them. No `onMessage` here at all:
 *     there is no channel for the page to talk back on. The page is also
 *     guarded server-side (WebRTC locked, child frames cut: @ax/frame-guard,
 *     applied by the content origin), because CSP doesn't cover WebRTC.
 *   - Images load from the same kind of address, through the package
 *     `Image`, with no referrer.
 *   - Markdown goes through `Markdown`: no raw HTML, images as alt text,
 *     unsafe links blanked.
 *   - Text is text, in a `<pre>`.
 *   - PDFs and anything else are not previewed (D11) — Download only.
 *
 * Tokens live five minutes, so one is minted every time this mounts (or the
 * version changes, which hands us a new `loadToken`): a frame opened later
 * never reuses an expired address.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AsyncState, EmptyState, Frame, Image, Markdown, Stack, Text } from '@project-ax/ui';
import { checkContentOriginUrl } from '@/lib/file-download';
import { logRequestFailure } from '@/lib/http';
import type { ArtifactPreviewKind } from '@/lib/workspace-types';

type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'failed' };

/** Run `load` on mount and whenever it changes; the latest call wins. */
function useLoad<T>(load: () => Promise<T>, context: string): [Load<T>, () => void] {
  const [result, setResult] = useState<Load<T>>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const request = useRef(0);
  useEffect(() => {
    const id = ++request.current;
    setResult({ state: 'loading' });
    load().then(
      (value) => {
        if (request.current === id) setResult({ state: 'ready', value });
      },
      (e: unknown) => {
        if (request.current !== id) return;
        logRequestFailure(e, context);
        setResult({ state: 'failed' });
      },
    );
    return () => {
      request.current++;
    };
  }, [load, attempt, context]);
  return [result, useCallback(() => setAttempt((n) => n + 1), [])];
}

function DownloadOnly({ title, description, onDownload }: { title: string; description: string; onDownload(): void }) {
  return (
    <div className="flex flex-1 items-center justify-center">
      <EmptyState title={title} description={description} action={{ label: 'Download', onClick: onDownload }} />
    </div>
  );
}

function FromContentOrigin({
  preview,
  title,
  loadToken,
}: {
  preview: 'html' | 'image';
  title: string;
  loadToken(purpose: 'view'): Promise<{ url: string }>;
}) {
  // A minted address is checked before it is used: content origin, /v/, never
  // the app's own origin. Anything else fails closed into the error state.
  // What loads is the checked address's parsed href, not the raw string, so
  // the image and the frame load exactly what was checked. Frame checks
  // again, generically: an absolute http(s) address or nothing.
  const load = useCallback(async () => {
    const token = await loadToken('view');
    return checkContentOriginUrl(token.url, 'view').href;
  }, [loadToken]);
  const [address, retry] = useLoad(load, 'artifact-view-token');
  if (address.state === 'loading') return <AsyncState status="loading" skeleton="block" loadingLabel="Loading preview" />;
  if (address.state === 'failed') return (
      <AsyncState
        status="error"
        skeleton="block"
        loadingLabel="Loading preview"
        error={{ message: 'We couldn’t open this just now. Nothing was lost.', onRetry: retry }}
      />
    );
  if (preview === 'image') {
    // The picture, centered: Stack aligns across its column (Inline's `justify` has no center).
    return (
      <Stack align="center">
        <Image src={address.value} alt={title} size="fit" />
      </Stack>
    );
  }
  return <Frame url={address.value} title={title} />;
}

function AsText({
  preview,
  loadText,
}: {
  preview: 'markdown' | 'text';
  loadText(): Promise<{ text: string; truncated: boolean }>;
}) {
  const [text, retry] = useLoad(loadText, 'artifact-text');
  if (text.state === 'loading') return <AsyncState status="loading" skeleton="block" loadingLabel="Loading preview" />;
  if (text.state === 'failed') return (
      <AsyncState
        status="error"
        skeleton="block"
        loadingLabel="Loading preview"
        error={{ message: 'We couldn’t open this just now. Nothing was lost.', onRetry: retry }}
      />
    );
  return (
    <div className="flex flex-col gap-2 py-2">
      {text.value.truncated && (
        <Text role="meta">Showing the beginning of this file.</Text>
      )}
      {preview === 'markdown' ? (
        <Markdown text={text.value.text} />
      ) : (
        <pre className="whitespace-pre-wrap break-words font-mono text-[12px] text-foreground">{text.value.text}</pre>
      )}
    </div>
  );
}

export function ArtifactPreview({
  preview,
  title,
  loadToken,
  loadText,
  onDownload,
}: {
  preview: ArtifactPreviewKind;
  title: string;
  loadToken(purpose: 'view' | 'download'): Promise<{ url: string }>;
  loadText(): Promise<{ text: string; truncated: boolean }>;
  onDownload(): void;
}) {
  switch (preview) {
    case 'html':
    case 'image':
      return <FromContentOrigin preview={preview} title={title} loadToken={loadToken} />;
    case 'markdown':
    case 'text':
      return <AsText preview={preview} loadText={loadText} />;
    case 'pdf':
      return (
        <DownloadOnly
          title="Download to open"
          description="PDFs open in your own viewer, not in here."
          onDownload={onDownload}
        />
      );
    default:
      return (
        <DownloadOnly
          title="We can’t preview this one yet"
          description="Download it to open it in the app it was made for."
          onDownload={onDownload}
        />
      );
  }
}
