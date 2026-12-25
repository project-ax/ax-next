/**
 * Edit a skill, one of your own or one an agent offers you: its name, what it's for and how it's done. It works on the
 * copy it was opened with, so nothing that happens meanwhile changes what's typed here, and a save that comes too late
 * is refused. Every way out asks first while something typed isn't saved.
 *
 * The safety check warns and leaves it to them: it flags ordinary steps too ("send a password reset link"). When it
 * couldn't look, that is said only where everyone gets the change at once.
 */
import { useRef, useState } from 'react';
import type { SkillText } from '@ax/skills';
import { FormDialog, Notice, TextArea, TextField, type DialogFailure } from '@project-ax/ui';
import { HTTP_SESSION_ENDED, isSessionEnded, logRequestFailure } from '@/lib/http';
import { leaveThen, useLeaveGuard } from '@/lib/leave-guard';
import { isConcern, SkillRefused, type Concern, type SkillRefusal } from '@/lib/skills-api';
import { TOO_SOON_MS } from '@/lib/stray-press';

type Field = 'title' | 'description' | 'steps';
/** The refusals about one field, shown beside it. */
const FIELD: Partial<Record<SkillRefusal, Field>> = {
  'title-taken': 'title',
  'invalid-title': 'title',
  'invalid-description': 'description',
  'invalid-steps': 'steps',
};

/** To be put after the reason a save can't work any more. */
export const COPY_IT = 'Copy what you wrote if you want to keep it.';

/** What an admin's change to a skill does while everyone has another version of it, which nobody has shown them. */
export const OTHERS_KEEP = 'Everyone else keeps the version they have for now.';

/** `reach`, for a skill everyone has: `this` one, or `another` version of it. */
export function saveReaches(everyoneHas: 'this' | 'another', isAdmin: boolean): string {
  if (!isAdmin) return 'Everyone else gets your change once an admin says yes.';
  return everyoneHas === 'this' ? 'Everyone gets your change as soon as you save.' : OTHERS_KEEP;
}

interface Props {
  /** What they start from. */
  text: SkillText;
  /** Who else a save reaches, when that isn't only their own agents. */
  reach?: string | undefined;
  submitLabel: string;
  /** Save it. `anyway` is the warning they have read about exactly this. */
  save: (draft: SkillText, more: { anyway?: Concern }) => Promise<void>;
  /** After it was saved. The dialog closes once this is done. */
  onSaved: () => void | Promise<void>;
  /** The words for a failure that has none from the server, or whose words aren't enough here. */
  failure: (e: unknown) => string | null;
  onClose: () => void;
}

export function SkillEditDialog({ text, reach, submitLabel, save, onSaved, failure, onClose }: Props) {
  const [draft, setDraft] = useState<SkillText>({ title: text.title, description: text.description, steps: text.steps });
  const [refused, setRefused] = useState<{ field: Field; message: string } | null>(null);
  // The warning about exactly this text, and when it came up. The keyboard goes there, so another Enter saves nothing.
  const [warning, setWarning] = useState<{ code: Concern; message: string; at: number } | null>(null);
  const said = useRef<HTMLDivElement>(null);
  const guard = useLeaveGuard((['title', 'description', 'steps'] as const).some((name) => draft[name] !== text[name]));
  const field = (name: Field) => ({
    value: draft[name],
    onChange: (value: string) => {
      setDraft((d) => ({ ...d, [name]: value }));
      setRefused((r) => (r?.field === name ? null : r));
      setWarning(null);
    },
    error: refused?.field === name ? refused.message : undefined,
  });

  async function submit() {
    setRefused(null);
    // A double-click on `Save`, or Enter held down, gets here before anyone has read the warning. It is ignored, and the
    // wait starts again.
    if (warning !== null && performance.now() - warning.at < TOO_SOON_MS) {
      setWarning({ ...warning, at: performance.now() });
      return 'keep-open' as const;
    }
    try {
      await save(draft, warning !== null ? { anyway: warning.code } : {});
    } catch (e) {
      setWarning(isConcern(e) ? { code: e.code, message: e.message, at: performance.now() } : null);
      if (isConcern(e)) return 'keep-open' as const;
      const about = e instanceof SkillRefused ? FIELD[e.code] : undefined;
      if (about !== undefined) {
        setRefused({ field: about, message: (e as SkillRefused).message });
        return 'keep-open' as const;
      }
      throw e;
    }
    guard.release();
    await onSaved();
  }

  function saveFailure(e: unknown): DialogFailure {
    logRequestFailure(e, 'skill-save');
    if (isSessionEnded(e)) return { message: HTTP_SESSION_ENDED, tone: 'info' };
    return failure(e) ?? (e instanceof SkillRefused ? e.message : 'We couldn’t save this just now. Try again.');
  }

  return (
    <FormDialog
      title="Edit skill"
      {...(reach === undefined ? {} : { description: reach })}
      size="lg"
      open
      onOpenChange={() => leaveThen(onClose)}
      submitLabel={warning !== null ? 'Save anyway' : submitLabel}
      submitDisabled={Object.values(draft).some((written) => written.trim() === '')}
      onSubmit={submit}
      failureFocus={said}
      errorMessage={saveFailure}
    >
      <TextField label="Name" maxLength={60} autoComplete="off" {...field('title')} />
      <TextArea label="What it’s for" rows={2} maxLength={240} {...field('description')} />
      <TextArea label="How to do it" rows={12} {...field('steps')} />
      {warning !== null && (
        <Notice tone="warning" tabIndex={-1} ref={said}>
          {warning.message}
        </Notice>
      )}
    </FormDialog>
  );
}
