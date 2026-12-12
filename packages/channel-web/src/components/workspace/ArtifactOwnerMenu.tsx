/**
 * The viewer's ⋯ menu: rename, the share link's off switch and reset, and
 * delete. Everything that takes something away from someone asks first, in
 * plain words, and says what happens to people already holding the link.
 */
import { useState } from 'react';
import { Ellipsis } from 'lucide-react';
import { ARTIFACT_TITLE_MAX } from '@ax/ipc-protocol/content-blocks';
import {
  ConfirmAction,
  FormDialog,
  IconButton,
  Menu,
  MenuGroup,
  MenuItem,
  MenuRadioGroup,
  TextField,
  toast,
} from '@project-ax/ui';
import { copyLinkFrom } from '@/lib/copy-share-link';
import { HttpError, logRequestFailure } from '@/lib/http';
import { workspaceApi } from '@/lib/workspace-api';
import { versionLabel } from '@/lib/artifact-labels';
import type { ArtifactDetail, ArtifactSummary } from '@/lib/workspace-types';
import { ShareLinkDialog } from './ShareLinkDialog';

type Pending = 'rename' | 'link-off' | 'link-new' | 'delete';

const FAILED = 'That didn’t work, so nothing changed. Try again in a moment.';
const BAD_NAME = `That name won’t work. Use up to ${ARTIFACT_TITLE_MAX} characters, on one line.`;
const OLD_LINK = 'Anyone using the old link will lose access right away.';

const CONFIRM: Record<Exclude<Pending, 'rename'>, { title: string; description: string; action: string }> = {
  'link-off': {
    title: 'Turn off the link?',
    description: `${OLD_LINK} You can make a new one later with Copy link.`,
    action: 'Turn off link',
  },
  'link-new': {
    title: 'Get a new link?',
    description: `${OLD_LINK} We’ll copy the new one for you.`,
    action: 'Get a new link',
  },
  delete: {
    title: 'Delete this artifact?',
    description: 'Its link stops working and every version is gone. This can’t be undone.',
    action: 'Delete artifact',
  },
};

export function ArtifactOwnerMenu({
  artifact,
  version,
  onPickVersion,
  onChanged,
}: {
  artifact: ArtifactDetail;
  /** The version on screen. */
  version: number;
  /** Show another version; the newest one is `artifact.currentVersion`. */
  onPickVersion(version: number): void;
  /** The artifact as it is now, or `null` once it's deleted. */
  onChanged(next: ArtifactSummary | null): void;
}) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [manualUrl, setManualUrl] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);

  function open(next: Pending) {
    setPending(next);
    if (next === 'rename') {
      setTitle(artifact.title);
      setNameError(null);
    }
  }

  // A 400 is the name's fault: the field says so and the dialog stays open. Anything else shows `FAILED` inside it.
  async function rename() {
    setNameError(null);
    try {
      onChanged(await workspaceApi.renameArtifact(artifact.artifactId, title.trim()));
    } catch (e) {
      logRequestFailure(e, 'artifact-rename');
      if (e instanceof HttpError && e.status === 400) {
        setNameError(BAD_NAME);
        return 'keep-open' as const;
      }
      throw e;
    }
  }

  // The three confirmations. A failure is shown inside the dialog (`FAILED`) and nothing changed.
  async function confirmAct(kind: Exclude<Pending, 'rename'>) {
    if (kind === 'link-off') {
      await workspaceApi.setArtifactLink(artifact.artifactId, 'off').catch((e: unknown) => {
        logRequestFailure(e, 'artifact-link-off');
        throw e;
      });
      onChanged({ ...artifact, linkOn: false });
      toast.show({ title: 'Link turned off' });
    } else if (kind === 'link-new') {
      // Started in the click, before any await, so Safari allows the copy.
      const outcome = await copyLinkFrom(() => workspaceApi.setArtifactLink(artifact.artifactId, 'rotate'));
      if (outcome.kind === 'failed') throw new Error('new link failed');
      onChanged({ ...artifact, linkOn: true });
      if (outcome.kind === 'copied') toast.show({ title: 'New link copied' });
      else setManualUrl(outcome.url);
    } else {
      await workspaceApi.deleteArtifact(artifact.artifactId).catch((e: unknown) => {
        logRequestFailure(e, 'artifact-delete');
        throw e;
      });
      toast.show({ title: 'Artifact deleted' });
      onChanged(null);
    }
  }

  return (
    <>
      <Menu trigger={<IconButton icon={Ellipsis} label="More actions" intent="quiet" />}>
        {artifact.versions.length > 1 && (
          <MenuRadioGroup
            label="Versions"
            value={String(version)}
            onValueChange={(v) => onPickVersion(Number(v))}
            options={[...artifact.versions]
              .sort((a, b) => b.version - a.version)
              .map((v) => ({
                value: String(v.version),
                label: v.version === artifact.currentVersion ? `${versionLabel(v)} (latest)` : versionLabel(v),
              }))}
          />
        )}
        <MenuGroup>
          <MenuItem onSelect={() => open('rename')}>Rename…</MenuItem>
          {artifact.linkOn && (
            <>
              <MenuItem onSelect={() => open('link-off')}>Turn off link…</MenuItem>
              <MenuItem onSelect={() => open('link-new')}>Get a new link…</MenuItem>
            </>
          )}
        </MenuGroup>
        <MenuGroup>
          <MenuItem tone="danger" onSelect={() => open('delete')}>
            Delete artifact…
          </MenuItem>
        </MenuGroup>
      </Menu>

      <FormDialog
        open={pending === 'rename'}
        onOpenChange={(isOpen) => {
          if (!isOpen) setPending(null);
        }}
        size="sm"
        title="Rename artifact"
        description="Give it a name that’s easy to find later."
        submitLabel="Save"
        submitDisabled={title.trim() === ''}
        onSubmit={rename}
        errorMessage={() => FAILED}
      >
        <TextField
          label="Name"
          value={title}
          maxLength={ARTIFACT_TITLE_MAX}
          error={nameError ?? undefined}
          onChange={(next) => {
            setTitle(next);
            setNameError(null);
          }}
        />
      </FormDialog>
      {/* Mounted per opening: neither dialog animates shut, so a closing confirm has no copy to hold. */}
      {pending !== null && pending !== 'rename' && (
        <ConfirmAction
          open
          onOpenChange={(isOpen) => {
            if (!isOpen) setPending(null);
          }}
          title={CONFIRM[pending].title}
          description={CONFIRM[pending].description}
          confirmLabel={CONFIRM[pending].action}
          tone={pending === 'delete' ? 'danger' : 'neutral'}
          errorMessage={() => FAILED}
          onConfirm={() => confirmAct(pending)}
        />
      )}
      <ShareLinkDialog url={manualUrl} onClose={() => setManualUrl(null)} />
    </>
  );
}
