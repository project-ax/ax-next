/**
 * The share page, `/a/<code>` (spec §6.1): one artifact, full page, for a
 * signed-in teammate holding its link.
 *
 * The name, who made it and when, the same preview the owner sees
 * (`ArtifactPreview`, fed by the link's own routes), Download, and a small
 * "Made with AI by a teammate". Deliberately nothing else: no version picker
 * (a link shows the current version only), no chat, no list, no owner menu.
 *
 * What it draws is untrusted (I5): the title is text, and the preview carries
 * its own rules (sandboxed frame from the content origin, no referrer). The
 * code is a capability (§6.3): it is only ever in a request address here, and
 * `shared-artifacts-api` keeps it out of every error and log line.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { AsyncState, BasePage, Button, formatTimestamp, Stack, Text, Timestamp } from '@project-ax/ui';
import { saveFromContentOrigin } from '@/lib/file-download';
import { HttpError, logRequestFailure } from '@/lib/http';
import { sharedArtifactsApi } from '@/lib/shared-artifacts-api';
import { useResolvedTheme } from '@/lib/theme';
import { toast } from '@project-ax/ui';
import { artifactPreviewKind, type ArtifactTokenPurpose, type SharedArtifactView } from '@/lib/workspace-types';
import { ArtifactPreview } from './workspace/ArtifactPreview';
import { DOWNLOAD_FAILED } from './workspace/ArtifactViewer';

// The page's h1 until the artifact loads, and whenever the link turns out not to work.
export const SHARED_PAGE_TITLE = 'Shared with you';
export const LINK_DEAD = "This link doesn't work anymore — ask whoever sent it for a fresh one.";
export const LINK_RATE_LIMITED = 'Too many tries — wait a minute and try again.';
const LINK_FAILED = 'We couldn’t open this just now. Nothing was lost.';

type PageState =
  | { status: 'loading' }
  | { status: 'ready'; artifact: SharedArtifactView }
  | { status: 'dead' }
  | { status: 'rate-limited' }
  | { status: 'failed' };

function useSharedArtifact(code: string): [PageState, () => void] {
  const [state, setState] = useState<PageState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const request = useRef(0);
  useEffect(() => {
    const id = ++request.current;
    setState({ status: 'loading' });
    sharedArtifactsApi.artifact(code).then(
      (artifact) => {
        if (request.current === id) setState({ status: 'ready', artifact });
      },
      (e: unknown) => {
        if (request.current !== id) return;
        logRequestFailure(e, 'shared-artifact');
        if (e instanceof HttpError && e.status === 404) setState({ status: 'dead' });
        else if (e instanceof HttpError && e.status === 429) setState({ status: 'rate-limited' });
        else setState({ status: 'failed' });
      },
    );
    return () => {
      request.current++;
    };
  }, [code, attempt]);
  return [state, useCallback(() => setAttempt((n) => n + 1), [])];
}

function Shared({ code, artifact }: { code: string; artifact: SharedArtifactView }) {
  const [downloading, setDownloading] = useState(false);
  const inFlight = useRef(false);

  const theme = useResolvedTheme();
  const loadToken = useCallback(
    (purpose: ArtifactTokenPurpose) =>
      purpose === 'view' ? sharedArtifactsApi.token(code, purpose, theme) : sharedArtifactsApi.token(code, purpose),
    [code, theme],
  );
  const loadText = useCallback(() => sharedArtifactsApi.text(code), [code]);

  const download = useCallback(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    setDownloading(true);
    void (async () => {
      try {
        saveFromContentOrigin((await loadToken('download')).url);
      } catch (e) {
        logRequestFailure(e, 'shared-artifact-download');
        toast.show({ title: DOWNLOAD_FAILED, tone: 'danger' });
      } finally {
        inFlight.current = false;
        setDownloading(false);
      }
    })();
  }, [loadToken]);

  return (
    <BasePage
      title={artifact.title}
      description={
        <>
          Made by {artifact.agentName ?? 'an agent'} · updated{' '}
          {formatTimestamp(artifact.updatedAt) === null ? 'a while ago' : <Timestamp value={artifact.updatedAt} />}
        </>
      }
      primaryAction={
        <Button intent="primary" icon={Download} busy={downloading} disabled={downloading} onClick={download}>
          Download
        </Button>
      }
    >
      <ArtifactPreview
        preview={artifactPreviewKind(artifact.preview)}
        title={artifact.title}
        loadToken={loadToken}
        loadText={loadText}
        onDownload={download}
      />
      <Stack align="center">
        <Text role="caption">Made with AI by a teammate</Text>
      </Stack>
    </BasePage>
  );
}

export function SharedArtifactPage({ code }: { code: string }) {
  const [state, retry] = useSharedArtifact(code);
  if (state.status === 'ready') return <Shared code={code} artifact={state.artifact} />;
  return (
    <BasePage title={SHARED_PAGE_TITLE}>
      {state.status === 'loading' && (
        <AsyncState status="loading" skeleton="block" loadingLabel="Loading this shared page" />
      )}
      {state.status === 'dead' && (
        <AsyncState
          status="error"
          skeleton="block"
          loadingLabel="Loading this shared page"
          error={{ message: LINK_DEAD, tone: 'info' }}
        />
      )}
      {state.status === 'rate-limited' && (
        <AsyncState
          status="error"
          skeleton="block"
          loadingLabel="Loading this shared page"
          error={{ message: LINK_RATE_LIMITED, onRetry: retry }}
        />
      )}
      {state.status === 'failed' && (
        <AsyncState
          status="error"
          skeleton="block"
          loadingLabel="Loading this shared page"
          error={{ message: LINK_FAILED, onRetry: retry }}
        />
      )}
    </BasePage>
  );
}
