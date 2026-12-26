/** Take a skill from everyone but its author, after asking. Whose agents still know it then is in the question. */
import type { CompanySkillItem, SkillPageData } from '@ax/skills';
import { ConfirmAction, type DialogFailure } from '@project-ax/ui';
import { HttpError, HTTP_SESSION_ENDED, isSessionEnded, logRequestFailure } from '@/lib/http';
import { stopSharing } from '@/lib/skills-api';

interface Props {
  skill: SkillPageData;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStopped: () => void | Promise<void>;
}

/**
 * Whose agents forget a skill that is taken from everyone. Its author keeps it, also without a copy of their own until
 * now. `keptBy` is left out when nobody shared it: an admin wrote it for the company.
 *
 * What the author keeps is their own version, which can be another than everyone's: an admin may have changed that one.
 * `isSame` when the page knows that it isn't.
 */
export function whoLosesIt(keptBy: CompanySkillItem['keptBy'], author: string | null, isSame = false): string {
  if (keptBy === undefined) return 'Everyone’s agents will forget it.';
  if (keptBy === 'you') {
    return isSame ? 'Everyone’s agents will forget it, except yours.' : 'Everyone else’s agents will forget it. Yours keep your own version.';
  }
  const keeps =
    keptBy === 'nobody'
      ? 'Whoever shared it has left, so nobody keeps it.'
      : author === null
        ? 'Its author’s agents keep their own version.'
        : `${author}’s agents keep ${author}’s own version.`;
  return `Everyone’s agents will forget it, yours too. ${keeps}`;
}

/** What the question says when it didn't happen. */
export function couldntTakeIt(e: unknown, doing: 'delete' | 'stop sharing'): DialogFailure {
  logRequestFailure(e, `skill-${doing.replace(' ', '-')}`);
  if (isSessionEnded(e)) return { message: HTTP_SESSION_ENDED, tone: 'info' };
  if (e instanceof HttpError && e.status === 403) return `You can’t ${doing} this skill any more.`;
  return `We couldn’t ${doing} this just now. Try again.`;
}

export function StopSharingDialog({ skill, open, onOpenChange, onStopped }: Props) {
  return (
    <ConfirmAction
      open={open}
      onOpenChange={onOpenChange}
      title={`Stop sharing ${skill.title}?`}
      // Left out there, it is this person's, and the line on the page says whether everyone's is another one.
      description={whoLosesIt(skill.share?.keptBy ?? 'you', skill.author, skill.share?.state === 'shared')}
      confirmLabel="Stop sharing"
      onConfirm={async () => {
        try {
          await stopSharing(skill.id);
        } catch (e) {
          // Gone from here is what they asked for.
          if (!(e instanceof HttpError && e.status === 404)) throw e;
        }
        await onStopped();
      }}
      errorMessage={(e) => couldntTakeIt(e, 'stop sharing')}
    />
  );
}
