/**
 * Share a skill with everyone. Anyone but an admin asks for it here, and the page then waits with them. An admin asks
 * nobody, so the safety check's warning comes up here instead, and leaves it to them.
 *
 * What goes out is the skill as they read it: one that changed since is refused, and stays refused until they have read
 * the page again.
 */
import { useState } from 'react';
import type { SkillPageData } from '@ax/skills';
import { ConfirmAction, type DialogFailure } from '@project-ax/ui';
import { useCompanyName } from '@/lib/branding-context';
import { HttpError, HTTP_SESSION_ENDED, isSessionEnded, logRequestFailure } from '@/lib/http';
import { shareSkill, SkillRefused } from '@/lib/skills-api';
import { useIsAdmin } from '@/lib/user-context';
import { TOO_SOON_MS } from './SkillEditDialog';

interface Props {
  /** As it was when they pressed Share. */
  skill: SkillPageData;
  onShared: (how: 'waiting' | 'shared') => void | Promise<void>;
  /** They want to give it another name first. */
  onRename: () => void;
  /** It isn't the one they read any more. */
  onChanged: () => void;
  onClose: () => void;
}

export function ShareSkillDialog({ skill, onShared, onRename, onChanged, onClose }: Props) {
  const company = useCompanyName();
  const isAdmin = useIsAdmin();
  // Why the last try was refused, and when.
  const [refused, setRefused] = useState<{ why: SkillRefused; at: number } | null>(null);
  const code = refused?.why.code;
  const replaces = skill.share?.state === 'differs';
  const what = replaces ? 'It takes the place of the one everyone else has' : `Every agent at ${company} will know it`;

  async function share(): Promise<void> {
    if (code === 'name-taken') return onRename();
    try {
      if (code === 'unsafe' && performance.now() - refused!.at < TOO_SOON_MS) throw refused!.why;
      await onShared(await shareSkill(skill.id, { revision: skill.revision, ...(code === 'unsafe' ? { anyway: true } : {}) }));
    } catch (e) {
      setRefused(e instanceof SkillRefused ? { why: e, at: performance.now() } : null);
      if (e instanceof HttpError && [403, 404].includes(e.status)) onChanged();
      else if (e instanceof SkillRefused && e.code === 'changed') onChanged();
      throw e;
    }
  }

  return (
    <ConfirmAction
      open
      onOpenChange={onClose}
      title={replaces ? 'Share this version?' : 'Share with everyone?'}
      description={isAdmin ? `${what}.` : `${what}, once an admin says yes.`}
      tone="neutral"
      confirmLabel={code === 'unsafe' ? 'Share anyway' : code === 'name-taken' ? 'Rename' : 'Share'}
      onConfirm={share}
      errorMessage={failure}
    />
  );
}

function failure(e: unknown): DialogFailure {
  logRequestFailure(e, 'skill-share');
  if (isSessionEnded(e)) return { message: HTTP_SESSION_ENDED, tone: 'info' };
  if (e instanceof SkillRefused) return e.message;
  if (e instanceof HttpError && e.status === 404) return 'This skill was deleted.';
  if (e instanceof HttpError && e.status === 403) return 'You can’t share this skill any more.';
  return 'We couldn’t share this just now. Try again.';
}
