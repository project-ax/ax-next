/**
 * The page of a skill the company has, for admins: add one at `/workspace/settings/skills/workspace/new`, edit one at
 * `…/skills/workspace/<skillId>/edit`. `AdminShell` shows it to nobody else: they get the Skills page.
 *
 * A save that lands leaves for where this was opened from, and for Admin › Skills after a pasted link. One that lands
 * after the admin has left moves nobody.
 */
import { useEffect, useState } from 'react';
import type { CompanySkill } from '@ax/skills';
import { AsyncState, toast } from '@project-ax/ui';
import { EditorPage, useEditorExit } from '@/components/editor/EditorPage';
import { saveReaches } from '@/components/skills/SkillEditDialog';
import { HTTP_SESSION_ENDED, logRequestFailure } from '@/lib/http';
import { readNoticeTone, toReadOutcome, type ReadOutcome } from '@/lib/read-register';
import { settingsRoutePath, type SettingsRoute } from '@/lib/settings-route';
import { getSkill } from '@/lib/skills';
import { CompanySkillForm } from './CompanySkillForm';

export type CompanySkillEditorRoute = Extract<SettingsRoute, { kind: 'workspace-skill-new' | 'workspace-skill-edit' }>;

const SKILLS = settingsRoutePath({ kind: 'settings', tab: 'skills' });
const ADD = 'Add a skill';
const EVERY_AGENT = 'Every agent will know it.';

export function CompanySkillEditorPage({ route }: { route: CompanySkillEditorRoute }) {
  return route.kind === 'workspace-skill-new' ? (
    <EditorPage title={ADD} description={EVERY_AGENT} fallback={SKILLS}>
      <Editor skill={null} />
    </EditorPage>
  ) : (
    <EditPage id={route.skillId} />
  );
}

const COULDNT_OPEN: Record<ReadOutcome, string> = {
  expired: HTTP_SESSION_ENDED,
  gone: 'We couldn’t find this skill. Someone may have deleted it or stopped sharing it.',
  failed: 'We couldn’t open this skill just now. Try again.',
};

function EditPage({ id }: { id: string }) {
  const [skill, setSkill] = useState<CompanySkill | null>(null);
  const [isGone, setIsGone] = useState(false);
  const [failed, setFailed] = useState<ReadOutcome | null>(null);
  const [tries, setTries] = useState(1);
  useEffect(() => {
    let over = false;
    getSkill(id)
      .then((read) => {
        if (!over) setSkill(read);
      })
      .catch((e: unknown) => {
        if (over) return;
        logRequestFailure(e, 'company-skill');
        setFailed(toReadOutcome(e));
      });
    return () => {
      over = true;
    };
  }, [id, tries]);

  return (
    <EditorPage
      // Once it is gone, a save adds a new one.
      title={isGone ? ADD : skill === null ? 'Edit skill' : `Edit ${skill.title}`}
      description={skill === null ? undefined : isGone ? EVERY_AGENT : whoGetsIt(skill)}
      fallback={SKILLS}
    >
      {skill !== null ? (
        <Editor skill={skill} onNewer={setSkill} onGone={() => setIsGone(true)} />
      ) : (
        <AsyncState
          status={failed === null ? 'loading' : 'error'}
          skeleton="lines"
          loadingLabel="Loading skill"
          error={{
            message: COULDNT_OPEN[failed ?? 'failed'],
            tone: readNoticeTone(failed ?? 'failed'),
            ...(failed === 'failed'
              ? {
                  onRetry: () => {
                    setFailed(null);
                    setTries((n) => n + 1);
                  },
                }
              : {}),
          }}
        />
      )}
    </EditorPage>
  );
}

/** Whoever shared it may have a version of their own by now, and that is the one their agents use. */
function whoGetsIt({ authorHasOwn, keptBy, author }: CompanySkill): string {
  if (authorHasOwn === true && keptBy === 'you') return `${saveReaches('this', true).slice(0, -1)}, except you. You have your own version.`;
  if (authorHasOwn === true && keptBy === 'author') {
    return `${saveReaches('this', true).slice(0, -1)}, except ${author ?? 'its author'}, who has their own version.`;
  }
  return saveReaches('this', true);
}

interface EditorProps {
  skill: CompanySkill | null;
  onNewer?: (skill: CompanySkill) => void;
  onGone?: () => void;
}

function Editor({ skill, onNewer = () => {}, onGone = () => {} }: EditorProps) {
  const exit = useEditorExit();
  return (
    <CompanySkillForm
      skill={skill}
      onNewer={onNewer}
      onGone={onGone}
      onSaved={(how) => {
        toast.show({ title: how === 'added' ? 'Skill added' : 'Skill saved' });
        exit.done();
      }}
      onCancel={exit.cancel}
    />
  );
}
