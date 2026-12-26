/**
 * `/workspace/skills/:id`: one skill, with how it's done. Your own can be shared with everyone, and edited and deleted
 * from its menu. There an admin can take a colleague's from everyone too.
 *
 * The steps are somebody's markdown: `Markdown` draws them without running anything in them. Its files open as plain text.
 */
import { useEffect, useRef, useState } from 'react';
import { MoreHorizontal, Pencil, Trash2, UserMinus } from 'lucide-react';
import type { SkillPageData, SkillSaveInput } from '@ax/skills';
import {
  AsyncState, Button, Card, ConfirmAction, DetailPage, IconButton, Markdown, Menu, MenuItem, Notice, Section, Stack, Text, toast,
  type DialogFailure,
} from '@project-ax/ui';
import { afterDialogCloses, focusAfterRemoval } from '@/lib/focus-after-removal';
import { HttpError, HTTP_SESSION_ENDED, isSessionEnded, logRequestFailure } from '@/lib/http';
import { readNoticeTone, type ReadOutcome } from '@/lib/read-register';
import { linkOf, routeLinkProps } from '@/lib/route-link';
import { deleteSkill, readSkillFiles, saveSkill, SkillRefused, takeBackRequest, useSkill } from '@/lib/skills-api';
import { useIsAdmin } from '@/lib/user-context';
import type { WorkspaceRoute } from '@/lib/workspace-route';
import { ShareSkillDialog } from './ShareSkillDialog';
import { SharingLine } from './SharingLine';
import { COPY_IT, saveReaches, SkillEditDialog } from './SkillEditDialog';
import { SkillFiles } from './SkillFiles';
import { StopSharingDialog } from './StopSharingDialog';
import { WorksWith } from './WorksWith';

const LOAD_COPY: Record<ReadOutcome, string> = {
  expired: HTTP_SESSION_ENDED,
  gone: 'We couldn’t find this skill. It may have been deleted, or it isn’t shared any more.',
  failed: 'We couldn’t load this skill just now. Nothing was lost.',
};

interface Props {
  id: string;
  onNavigate: (route: WorkspaceRoute, opts?: { replace?: boolean }) => void;
  /** Starts a chat with it picked. Left out when there is no agent to use it. */
  onUse?: ((skill: SkillPageData) => void) | undefined;
}

export function SkillPage({ id, onNavigate, onUse }: Props) {
  const { state, reload } = useSkill(id);
  const skill = state.kind === 'ready' ? state.data : null;
  // The skill as it was when Edit was pressed. The page behind can move on, or lose it, without touching the dialog.
  const [editing, setEditing] = useState<SkillPageData | null>(null);
  // So is the one they are sharing.
  const [sharing, setSharing] = useState<SkillPageData | null>(null);
  const [stopping, setStopping] = useState(false);
  const [deleting, setDeleting] = useState(false);
  /** Why something they asked for didn't happen, when the page itself has changed since. */
  const [notice, setNotice] = useState<{ message: string; tone: 'info' | 'danger' } | null>(null);
  const said = useRef<HTMLDivElement>(null);
  /** What says who has it: the line, or the button that shares it. */
  const whoHasIt = useRef<HTMLElement | null>(null);
  const share = skill?.share ?? null;
  // Whoever is shown who has it, its author and the admins, can take it from everyone.
  const canStop = share !== null && skill?.sharing === 'shared';
  const isAdmin = useIsAdmin();
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  async function save({ id, revision }: SkillPageData, changes: Omit<SkillSaveInput, 'revision'>) {
    try {
      await saveSkill(id, { ...changes, revision });
    } catch (e) {
      // It is no longer the one this page read.
      if (e instanceof HttpError && [403, 404, 409].includes(e.status)) void reload();
      throw e;
    }
  }

  /** To the list, from a skill that isn't theirs any more. */
  function leave(done: string) {
    toast.show({ title: done });
    // Someone who left meanwhile stays where they went.
    if (!open.current) return;
    onNavigate({ kind: 'skills' }, { replace: true });
    focusAfterRemoval('h1');
  }

  /** `sharing` is what the question said. */
  async function remove(sharing: SkillPageData['sharing']) {
    setNotice(null);
    try {
      await deleteSkill(id, sharing);
    } catch (e) {
      if (e instanceof SkillRefused && e.code === 'sharing-changed') return sayAgain(e.message, 'info');
      // Already gone is what they asked for.
      if (!(e instanceof HttpError && e.status === 404)) throw e;
    }
    leave('Skill deleted');
  }

  /** Nothing happened. Say why, above the page as it is now. A page with nothing left to show says so itself. */
  async function sayAgain(message: string | null, tone: 'info' | 'danger') {
    await reload();
    setNotice(message === null ? null : { message, tone });
    afterDialogCloses(() => (said.current ?? document.querySelector<HTMLElement>('h1'))?.focus());
  }

  /** Who has it is another matter now. */
  async function sharingChanged(done: string) {
    setNotice(null);
    toast.show({ title: done });
    await reload();
    if (open.current) focusAfterRemoval(() => whoHasIt.current, 'h1');
  }

  async function takeBack() {
    setNotice(null);
    try {
      await takeBackRequest(id);
    } catch (e) {
      logRequestFailure(e, 'skill-take-back');
      if (isSessionEnded(e)) return sayAgain(HTTP_SESSION_ENDED, 'info');
      if (e instanceof SkillRefused) return sayAgain(e.message, 'info');
      return sayAgain('We couldn’t take this back just now. Try again.', 'danger');
    }
    await sharingChanged('Taken back');
  }

  return (
    <>
      <DetailPage
        title={skill?.title ?? 'Skill'}
        description={skill?.description}
        back={{ label: 'Skills', ...linkOf(routeLinkProps({ kind: 'skills' }, onNavigate)) }}
        primaryAction={skill !== null && onUse && <Button intent="primary" onClick={() => onUse(skill)}>Use it</Button>}
        actions={
          skill !== null && (skill.mine || canStop) && (
            <>
              {skill.mine && skill.canTeach && share?.state === 'private' && (
                <Button intent="secondary" ref={(node) => void (whoHasIt.current = node)} onClick={() => setSharing(skill)}>
                  Share
                </Button>
              )}
              <Menu align="end" trigger={<IconButton icon={MoreHorizontal} label="More actions" intent="quiet" />}>
                {skill.mine && skill.canTeach && <MenuItem icon={Pencil} onSelect={() => setEditing(skill)}>Edit</MenuItem>}
                {canStop && <MenuItem icon={UserMinus} onSelect={() => setStopping(true)}>Stop sharing</MenuItem>}
                {skill.mine && <MenuItem icon={Trash2} tone="danger" onSelect={() => setDeleting(true)}>Delete</MenuItem>}
              </Menu>
            </>
          )
        }
      >
        {state.kind === 'loading' && <AsyncState status="loading" skeleton="block" loadingLabel="Loading skill" />}
        {state.kind === 'failed' && (
          <AsyncState
            status="error"
            skeleton="block"
            loadingLabel="Loading skill"
            error={{
              message: LOAD_COPY[state.error],
              tone: readNoticeTone(state.error),
              ...(state.error === 'failed' ? { onRetry: () => void reload() } : {}),
            }}
          />
        )}
        {skill !== null && (
          <Stack gap="md">
            {notice !== null && (
              <Notice tone={notice.tone} tabIndex={-1} ref={said}>
                {notice.message}
              </Notice>
            )}
            {share !== null && share.state !== 'private' && (
              <SharingLine
                skill={skill}
                share={{ ...share, state: share.state }}
                lineRef={(node) => void (whoHasIt.current = node)}
                onShare={() => setSharing(skill)}
                onRename={() => setEditing(skill)}
                onTakeBack={takeBack}
              />
            )}
            {skill.author !== null && <Text role="meta">From <bdi>{skill.author}</bdi></Text>}
            <Card>
              <Markdown text={skill.steps} />
            </Card>
            {skill.files.length > 0 && (
              // Read again for a new version of the skill.
              <Section key={skill.revision} title="Files">
                <SkillFiles files={skill.files.map((path) => ({ path }))} read={async () => ({ files: await readSkillFiles(id) })} onGone={() => void reload()} />
              </Section>
            )}
            {skill.worksWith.length > 0 && <WorksWith names={skill.worksWith.map((c) => c.name)} />}
          </Stack>
        )}
      </DetailPage>
      {editing !== null && (
        <SkillEditDialog
          text={editing}
          reach={reachOf(editing, isAdmin)}
          submitLabel="Save"
          save={(draft, more) => save(editing, { ...draft, ...more })}
          onSaved={() => {
            setNotice(null);
            toast.show({ title: 'Skill saved' });
            return reload();
          }}
          failure={saveFailure}
          onClose={() => {
            setEditing(null);
            // Opened from the question whether to share, it has nothing left to go back to.
            focusAfterRemoval(() => whoHasIt.current, 'h1');
          }}
        />
      )}
      {sharing !== null && (
        <ShareSkillDialog
          skill={sharing}
          onShared={(how) => sharingChanged(how === 'shared' ? 'Shared with everyone' : 'Sent to an admin')}
          onRename={() => setEditing(sharing)}
          onChanged={(why) => sayAgain(why, 'info')}
          onClose={() => setSharing(null)}
        />
      )}
      {skill !== null && (
        <StopSharingDialog
          skill={skill}
          open={stopping}
          onOpenChange={setStopping}
          // An admin who took a colleague's from everyone hasn't got it either. An author without a copy until now finds
          // theirs in the list, maybe under another name.
          onStopped={() => (skill.mine ? sharingChanged('Sharing stopped') : leave('Sharing stopped'))}
        />
      )}
      {skill !== null && (
        <ConfirmAction
          open={deleting}
          onOpenChange={setDeleting}
          title={`Delete ${skill.title}?`}
          description={skill.sharing === 'shared' ? 'Everyone’s agents will forget it.' : 'Your agents will forget it.'}
          confirmLabel="Delete"
          onConfirm={() => remove(skill.sharing)}
          errorMessage={deleteFailure}
        />
      )}
    </>
  );
}

/** Who a save reaches, besides their own agents. */
function reachOf({ sharing, share }: SkillPageData, isAdmin: boolean): string | undefined {
  if (sharing === 'shared') return saveReaches(share?.state === 'shared' ? 'this' : 'another', isAdmin);
  return share?.state === 'waiting' ? 'An admin will get this version to read instead.' : undefined;
}

function saveFailure(e: unknown): string | null {
  if (e instanceof SkillRefused || !(e instanceof HttpError)) return null;
  if (e.status === 404) return `This skill was deleted. ${COPY_IT}`;
  if (e.status === 403) return `You can’t change this skill any more. ${COPY_IT}`;
  return null;
}

function deleteFailure(e: unknown): DialogFailure {
  logRequestFailure(e, 'skill-delete');
  if (isSessionEnded(e)) return { message: HTTP_SESSION_ENDED, tone: 'info' };
  if (e instanceof HttpError && e.status === 403) return 'You can’t delete this skill any more.';
  return 'We couldn’t delete this skill just now. Try again.';
}
