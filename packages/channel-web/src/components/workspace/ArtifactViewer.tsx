/**
 * One artifact, open beside the chat: its preview, its versions, and the
 * owner's controls. `AgentView` owns which artifact is open (P7); this draws it.
 *
 * A toolbar row: ‹ Back, then Download, Copy link, the ⋯ menu and ✕. Under it
 * the name (the agent wrote it, so it gets a line of its own, never a squeezed
 * cell in a row) and its type. Versions live in the ⋯ menu; while an older one
 * is on screen a slim bar says so and offers "Back to latest" and "Restore this
 * version". The parts are a fragment: the panel's content box is the column
 * they sit in, and the preview's frame grows to fill what is left of it.
 *
 * No `message` listener and no `postMessage` anywhere here (§6.5): the page in
 * the frame has nobody to talk to.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, Download, Link as LinkIcon, X } from 'lucide-react';
import { artifactTypeLine, versionLabel } from '@/lib/artifact-labels';
import { copyShareLink } from '@/lib/copy-share-link';
import { saveFromContentOrigin } from '@/lib/file-download';
import { logRequestFailure } from '@/lib/http';
import { AsyncState, Button, Heading, IconButton, Inline, InsetBlock, Stack, Text, toast } from '@project-ax/ui';
import { useResolvedTheme } from '@/lib/theme';
import { useArtifact } from '@/lib/use-artifact';
import { workspaceApi } from '@/lib/workspace-api';
import { artifactPreviewKind, type ArtifactTokenPurpose } from '@/lib/workspace-types';
import { ArtifactOwnerMenu } from './ArtifactOwnerMenu';
import { ArtifactPreview } from './ArtifactPreview';
import { ShareLinkDialog } from './ShareLinkDialog';

export const DOWNLOAD_FAILED = 'That download didn’t start, so nothing was saved. Try again in a moment.';
const RESTORE_FAILED = 'We couldn’t restore that version just now. Nothing changed.';

export function ArtifactViewer({
  artifactId,
  agentName,
  onBack,
  onClose,
  recheckKey = 0,
}: {
  artifactId: string;
  agentName: string;
  onBack(): void;
  onClose(): void;
  /**
   * Moves when a new version may have landed (a thread re-read, a failed turn,
   * Open on this same card): the viewer re-reads quietly. With no version
   * picked it shows whatever is current, so a new version takes the frame; an
   * older one the person picked stays picked.
   */
  recheckKey?: number;
}) {
  const { status, artifact, reload, refresh, apply } = useArtifact(artifactId, recheckKey);
  // null: whichever version is current.
  const [picked, setPicked] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [copying, setCopying] = useState(false);
  const [manualUrl, setManualUrl] = useState<string | null>(null);
  const downloadInFlight = useRef(false);
  useEffect(() => setPicked(null), [artifactId]);

  const current = artifact?.currentVersion ?? null;
  const version = picked ?? current;

  // A page that uses the app's `--ax-*` colors follows the theme; flipping it re-mints the view address.
  const theme = useResolvedTheme();
  const loadToken = useCallback(
    async (purpose: ArtifactTokenPurpose) => {
      if (version === null) throw new Error('no version yet');
      return purpose === 'view'
        ? workspaceApi.artifactToken(artifactId, version, purpose, theme)
        : workspaceApi.artifactToken(artifactId, version, purpose);
    },
    [artifactId, version, theme],
  );
  const loadText = useCallback(async () => {
    if (version === null) throw new Error('no version yet');
    return workspaceApi.artifactText(artifactId, version);
  }, [artifactId, version]);

  const download = useCallback(() => {
    if (downloadInFlight.current) return;
    downloadInFlight.current = true;
    setDownloading(true);
    void (async () => {
      try {
        saveFromContentOrigin((await loadToken('download')).url);
      } catch (e) {
        logRequestFailure(e, 'artifact-download');
        toast.show({ title: DOWNLOAD_FAILED, tone: 'danger' });
      } finally {
        downloadInFlight.current = false;
        setDownloading(false);
      }
    })();
  }, [loadToken]);

  async function copyLink() {
    if (copying) return;
    setCopying(true);
    // No await before this call: the clipboard write must start in the click.
    const outcome = await copyShareLink(artifactId);
    setCopying(false);
    if (outcome.kind === 'manual') setManualUrl(outcome.url);
    // The link may have just been turned on: the ⋯ menu should know.
    refresh();
  }

  async function restore() {
    if (picked === null || restoring) return;
    setRestoring(true);
    try {
      await workspaceApi.restoreArtifact(artifactId, picked);
      toast.show({ title: `Restored v${picked}` });
      setPicked(null);
      refresh();
    } catch (e) {
      logRequestFailure(e, 'artifact-restore');
      toast.show({ title: RESTORE_FAILED, tone: 'danger' });
    } finally {
      setRestoring(false);
    }
  }

  const back = <IconButton icon={ChevronLeft} label="Back" intent="quiet" onClick={onBack} />;
  const close = <IconButton icon={X} label="Close" intent="quiet" onClick={onClose} />;

  if (status !== 'ready' || artifact === null) {
    return (
      <Stack gap="sm">
        <Inline justify="between" gap="sm">
          {back}
          {close}
        </Inline>
        <AsyncState
          status={status === 'loading' ? 'loading' : 'error'}
          skeleton="block"
          loadingLabel="Loading artifact"
          error={{
            message:
              status === 'gone'
                ? 'We couldn’t find this artifact. It may have been deleted.'
                : `We couldn’t open ${agentName}’s artifact just now. Nothing was lost.`,
            ...(status === 'gone' ? {} : { onRetry: reload }),
          }}
        />
      </Stack>
    );
  }

  const versions = [...artifact.versions].sort((a, b) => b.version - a.version);
  /*
    The preview word describes the CURRENT version. An older version saved as a
    different type could be anything, so it gets Download only rather than a
    preview chosen for some other kind of file.
  */
  const shownVersion = versions.find((v) => v.version === version);
  const preview =
    shownVersion !== undefined && shownVersion.mediaType !== artifact.mediaType
      ? 'none'
      : artifactPreviewKind(artifact.preview);

  return (
    <>
      <Inline justify="between" gap="xs">
        {back}
        <Inline gap="xs">
          <IconButton
            icon={Download}
            label="Download"
            intent="quiet"
            disabled={downloading}
            disabledReason="Getting your download ready…"
            onClick={download}
          />
          <IconButton
            icon={LinkIcon}
            label="Copy link"
            intent="quiet"
            disabled={copying}
            disabledReason="Copying the link…"
            onClick={() => void copyLink()}
          />
          <ArtifactOwnerMenu
            artifact={artifact}
            version={version ?? artifact.currentVersion}
            onPickVersion={(n) => setPicked(n === artifact.currentVersion ? null : n)}
            onChanged={(next) => {
              if (next === null) onBack();
              else apply(next);
            }}
          />
          {close}
        </Inline>
      </Inline>
      <Stack gap="none">
        <Heading>{artifact.title}</Heading>
        <Text role="meta" wrap="words">
          {artifactTypeLine(artifact)}
        </Text>
      </Stack>
      {picked !== null && shownVersion !== undefined && (
        <InsetBlock>
          <Inline justify="between" gap="sm" wrap>
            <Text role="meta">Viewing {versionLabel(shownVersion)}</Text>
            <Inline gap="xs">
              <Button type="button" size="sm" intent="quiet" onClick={() => setPicked(null)}>
                Back to latest
              </Button>
              <Button intent="secondary" size="sm" busy={restoring} onClick={() => void restore()}>
                Restore this version
              </Button>
            </Inline>
          </Inline>
        </InsetBlock>
      )}
      <ArtifactPreview
        // A new version is a new preview: fresh token, fresh text.
        key={version}
        preview={preview}
        title={artifact.title}
        loadToken={loadToken}
        loadText={loadText}
        onDownload={download}
      />
      <ShareLinkDialog url={manualUrl} onClose={() => setManualUrl(null)} />
    </>
  );
}
