/** Take a skill from everyone but its author, after asking. Whose agents still know it then is in the question. */
import type { SkillPageData } from '@ax/skills';
import { ConfirmAction, type DialogFailure } from '@project-ax/ui';
import { HttpError, HTTP_SESSION_ENDED, isSessionEnded, logRequestFailure } from '@/lib/http';
import { stopSharing } from '@/lib/skills-api';

interface Props {
  skill: SkillPageData;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStopped: () => void | Promise<void>;
}

/** Its author keeps it, also without a copy of their own until now. */
function whoLosesIt({ share, author }: SkillPageData): string {
  if (share?.keptBy === undefined) return 'Everyone’s agents will forget it, except yours.';
  const keeps = share.keptBy === 'nobody' ? 'Whoever shared it has left, so nobody keeps it.' : `Only ${author ?? 'its author'}’s keep it.`;
  return `Everyone’s agents will forget it, yours too. ${keeps}`;
}

export function StopSharingDialog({ skill, open, onOpenChange, onStopped }: Props) {
  return (
    <ConfirmAction
      open={open}
      onOpenChange={onOpenChange}
      title={`Stop sharing ${skill.title}?`}
      description={whoLosesIt(skill)}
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
      errorMessage={failure}
    />
  );
}

function failure(e: unknown): DialogFailure {
  logRequestFailure(e, 'skill-stop-sharing');
  if (isSessionEnded(e)) return { message: HTTP_SESSION_ENDED, tone: 'info' };
  if (e instanceof HttpError && e.status === 403) return 'You can’t stop sharing this skill any more.';
  return 'We couldn’t stop sharing this just now. Try again.';
}
