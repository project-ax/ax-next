/**
 * `/workspace/skills/:id`: one skill, with how it's done. Your own can be edited and deleted from its menu.
 *
 * The steps are somebody's markdown: `Markdown` draws them without running anything in them. Its files open as plain text.
 */
import { Fragment, useEffect, useRef, useState } from 'react';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import type { SkillPageData, SkillSaveInput } from '@ax/skills';
import {
  AsyncState, Card, ConfirmAction, DetailPage, IconButton, Markdown, Menu, MenuItem, Section, Stack, Text, toast, type DialogFailure,
} from '@project-ax/ui';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { HttpError, HTTP_SESSION_ENDED, isSessionEnded, logRequestFailure } from '@/lib/http';
import { readNoticeTone, type ReadOutcome } from '@/lib/read-register';
import { linkOf, routeLinkProps } from '@/lib/route-link';
import { deleteSkill, readSkillFiles, saveSkill, SkillRefused, useSkill } from '@/lib/skills-api';
import type { WorkspaceRoute } from '@/lib/workspace-route';
import { COPY_IT, SkillEditDialog } from './SkillEditDialog';
import { SkillFiles } from './SkillFiles';

const LOAD_COPY: Record<ReadOutcome, string> = {
  expired: HTTP_SESSION_ENDED,
  gone: 'We couldn’t find this skill. It may have been deleted.',
  failed: 'We couldn’t load this skill just now. Nothing was lost.',
};
const NAMES = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

interface Props {
  id: string;
  onNavigate: (route: WorkspaceRoute, opts?: { replace?: boolean }) => void;
}

export function SkillPage({ id, onNavigate }: Props) {
  const { state, reload } = useSkill(id);
  const skill = state.kind === 'ready' ? state.data : null;
  // The skill as it was when Edit was pressed. The page behind can move on, or lose it, without touching the dialog.
  const [editing, setEditing] = useState<SkillPageData | null>(null);
  const [deleting, setDeleting] = useState(false);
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

  async function remove() {
    try {
      await deleteSkill(id);
    } catch (e) {
      // Already gone is what they asked for.
      if (!(e instanceof HttpError && e.status === 404)) throw e;
    }
    toast.show({ title: 'Skill deleted' });
    // Someone who left meanwhile stays where they went.
    if (!open.current) return;
    onNavigate({ kind: 'skills' }, { replace: true });
    focusAfterRemoval('h1');
  }

  return (
    <>
      <DetailPage
        title={skill?.title ?? 'Skill'}
        description={skill?.description}
        back={{ label: 'Skills', ...linkOf(routeLinkProps({ kind: 'skills' }, onNavigate)) }}
        actions={
          skill?.mine === true && (
            <Menu align="end" trigger={<IconButton icon={MoreHorizontal} label="More actions" intent="quiet" />}>
              {skill.canTeach && <MenuItem icon={Pencil} onSelect={() => setEditing(skill)}>Edit</MenuItem>}
              <MenuItem icon={Trash2} tone="danger" onSelect={() => setDeleting(true)}>Delete</MenuItem>
            </Menu>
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
            {skill.author !== null && <Text role="meta">From <bdi>{skill.author}</bdi></Text>}
            <Card>
              <Markdown text={skill.steps} />
            </Card>
            {skill.files.length > 0 && (
              // Read again for a new version of the skill.
              <Section key={skill.revision} title="Files">
                <SkillFiles files={skill.files.map((path) => ({ path }))} read={() => readSkillFiles(id)} onGone={() => void reload()} />
              </Section>
            )}
            {skill.worksWith.length > 0 && <WorksWith connectors={skill.worksWith} />}
          </Stack>
        )}
      </DetailPage>
      {editing !== null && (
        <SkillEditDialog
          text={editing}
          submitLabel="Save"
          save={(draft, more) => save(editing, { ...draft, ...more })}
          onSaved={() => {
            toast.show({ title: 'Skill saved' });
            return reload();
          }}
          failure={saveFailure}
          onClose={() => setEditing(null)}
        />
      )}
      {skill !== null && (
        <ConfirmAction
          open={deleting}
          onOpenChange={setDeleting}
          title={`Delete ${skill.title}?`}
          description={skill.sharing === 'shared' ? 'Everyone’s agents will forget it.' : 'Your agents will forget it.'}
          confirmLabel="Delete"
          onConfirm={remove}
          errorMessage={deleteFailure}
        />
      )}
    </>
  );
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

/** "Works with Mail and Calendar". */
function WorksWith({ connectors }: { connectors: SkillPageData['worksWith'] }) {
  return (
    <Text role="meta">
      Works with{' '}
      {NAMES.formatToParts(connectors.map((c) => c.name)).map((part, i) =>
        part.type === 'element' ? <bdi key={i}>{part.value}</bdi> : <Fragment key={i}>{part.value}</Fragment>,
      )}
    </Text>
  );
}
