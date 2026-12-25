/** Take a skill from everyone but its author, after asking. */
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

export function StopSharingDialog({ skill: { id, title, mine, author }, open, onOpenChange, onStopped }: Props) {
  return (
    <ConfirmAction
      open={open}
      onOpenChange={onOpenChange}
      title={`Stop sharing ${title}?`}
      description={mine ? 'Everyone’s agents will forget it, except yours.' : `Everyone’s agents will forget it, except ${author ?? 'its author'}’s.`}
      confirmLabel="Stop sharing"
      onConfirm={async () => {
        try {
          await stopSharing(id);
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
