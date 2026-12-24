/**
 * Edit one of your own skills: its name, what it's for and how it's done. It works on the copy it was opened with, so
 * nothing that happens to the skill meanwhile changes what's typed here, and a save over a newer version is refused.
 * Every way out asks first while something typed isn't saved.
 *
 * The safety check warns and leaves it to them: it flags ordinary steps too ("send a password reset link").
 */
import { useState } from 'react';
import type { SkillPageData } from '@ax/skills';
import { FormDialog, TextArea, TextField, toast, type DialogFailure } from '@project-ax/ui';
import { HttpError, HTTP_SESSION_ENDED, isSessionEnded, logRequestFailure } from '@/lib/http';
import { leaveThen, useLeaveGuard } from '@/lib/leave-guard';
import { saveSkill, SkillRefused, type SkillRefusal } from '@/lib/skills-api';

type Field = 'title' | 'description' | 'steps';
/** The refusals about one field, shown beside it. */
const FIELD: Partial<Record<SkillRefusal, Field>> = {
  'title-taken': 'title',
  'invalid-title': 'title',
  'invalid-description': 'description',
  'invalid-steps': 'steps',
};

/**
 * A double-click on `Save`, or Enter held down, reaches `Save anyway` before anyone has read the warning. A press this
 * soon is ignored, and the wait starts again.
 */
const TOO_SOON_MS = 500;

interface Props {
  skill: SkillPageData;
  /** The skill is no longer the one the page read. */
  onStale: () => Promise<void>;
  onClose: () => void;
}

export function SkillEditDialog({ skill, onStale, onClose }: Props) {
  const [draft, setDraft] = useState({ title: skill.title, description: skill.description, steps: skill.steps });
  const [refused, setRefused] = useState<{ field: Field; message: string } | null>(null);
  // The warning about exactly this text, and when it came up.
  const [warning, setWarning] = useState<{ refusal: SkillRefused; at: number } | null>(null);
  const guard = useLeaveGuard((['title', 'description', 'steps'] as const).some((name) => draft[name] !== skill[name]));
  const field = (name: Field) => ({
    value: draft[name],
    onChange: (value: string) => {
      setDraft((d) => ({ ...d, [name]: value }));
      setRefused((r) => (r?.field === name ? null : r));
      setWarning(null);
    },
    error: refused?.field === name ? refused.message : undefined,
  });

  async function save() {
    setRefused(null);
    try {
      if (warning !== null && performance.now() - warning.at < TOO_SOON_MS) throw warning.refusal;
      await saveSkill(skill.id, { ...draft, revision: skill.revision, ...(warning !== null ? { anyway: true } : {}) });
    } catch (e) {
      setWarning(e instanceof SkillRefused && e.code === 'unsafe' ? { refusal: e, at: performance.now() } : null);
      const about = e instanceof SkillRefused ? FIELD[e.code] : undefined;
      if (about !== undefined) {
        setRefused({ field: about, message: (e as SkillRefused).message });
        return 'keep-open' as const;
      }
      if (e instanceof HttpError && [403, 404, 409].includes(e.status)) void onStale();
      throw e;
    }
    guard.release();
    toast.show({ title: 'Skill saved' });
    await onStale();
  }

  return (
    <FormDialog
      title="Edit skill"
      size="lg"
      open
      onOpenChange={() => leaveThen(onClose)}
      submitLabel={warning !== null ? 'Save anyway' : 'Save'}
      submitDisabled={Object.values(draft).some((text) => text.trim() === '')}
      onSubmit={save}
      errorMessage={saveFailure}
    >
      <TextField label="Name" maxLength={60} autoComplete="off" {...field('title')} />
      <TextArea label="What it’s for" rows={2} maxLength={240} {...field('description')} />
      <TextArea label="How to do it" rows={12} {...field('steps')} />
    </FormDialog>
  );
}

function saveFailure(e: unknown): DialogFailure {
  logRequestFailure(e, 'skill-save');
  if (isSessionEnded(e)) return { message: HTTP_SESSION_ENDED, tone: 'info' };
  if (e instanceof SkillRefused) return e.message;
  if (e instanceof HttpError && e.status === 404) return 'This skill was deleted. Copy what you wrote if you want to keep it.';
  if (e instanceof HttpError && e.status === 403) return 'You can’t change this skill any more. Copy what you wrote if you want to keep it.';
  return 'We couldn’t save this just now. Try again.';
}
