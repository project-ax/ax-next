/**
 * Who has this skill, in one line on its page, with what can be done about that. Nobody but its author sees it, and the
 * admins once everyone has it. A skill that only its author's agents know has no line: the page offers to share it.
 */
import { useState, type Ref } from 'react';
import type { SkillPageData, SkillShare } from '@ax/skills';
import { Button, ConfirmAction, Inline, Stack, Text, type DialogFailure } from '@project-ax/ui';
import { useCompanyName } from '@/lib/branding-context';
import { HttpError, HTTP_SESSION_ENDED, isSessionEnded, logRequestFailure } from '@/lib/http';
import { stopSharing } from '@/lib/skills-api';
import { NameTakenText } from './NameTakenText';

type State = Exclude<SkillShare['state'], 'private'>;

const words = (company: string): Record<State, string> => ({
  waiting: 'Waiting for an admin',
  shared: `Everyone at ${company} has this.`,
  'change-waiting': 'Your change is waiting for an admin. Everyone else has the earlier version.',
  differs: 'Everyone else has another version.',
});

interface Props {
  skill: SkillPageData;
  share: SkillShare & { state: State };
  /** The words, for code to move focus to. */
  lineRef: Ref<HTMLElement>;
  onShare: () => void;
  onRename: () => void;
  onTakeBack: () => Promise<void>;
  onStopped: () => void | Promise<void>;
}

export function SharingLine({ skill, share: { state, nameTaken }, lineRef, onShare, onRename, onTakeBack, onStopped }: Props) {
  const line = words(useCompanyName())[state];
  const [takingBack, setTakingBack] = useState(false);
  const [stopping, setStopping] = useState(false);
  const waits = state === 'waiting' || state === 'change-waiting';

  async function takeBack(): Promise<void> {
    setTakingBack(true);
    await onTakeBack();
    setTakingBack(false);
  }

  return (
    <Stack gap="xs">
      <Text landing ref={lineRef}>{line}</Text>
      {nameTaken !== null && (
        <Text role="meta" wrap="words">
          <NameTakenText taken={nameTaken} then="Rename yours to share it." />
        </Text>
      )}
      <Inline gap="sm" wrap>
        {nameTaken !== null && skill.canTeach && <Button size="sm" onClick={onRename}>Rename</Button>}
        {state === 'differs' && nameTaken === null && skill.canTeach && <Button size="sm" onClick={onShare}>Share this version</Button>}
        {waits && <Button size="sm" busy={takingBack} onClick={() => void takeBack()}>Take it back</Button>}
        {state !== 'waiting' && <Button size="sm" onClick={() => setStopping(true)}>Stop sharing</Button>}
      </Inline>
      <ConfirmAction
        open={stopping}
        onOpenChange={setStopping}
        title={`Stop sharing ${skill.title}?`}
        description={skill.mine ? 'Everyone’s agents will forget it, except yours.' : `Everyone’s agents will forget it, except ${skill.author ?? 'its author'}’s.`}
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
        errorMessage={stopFailure}
      />
    </Stack>
  );
}

function stopFailure(e: unknown): DialogFailure {
  logRequestFailure(e, 'skill-stop-sharing');
  if (isSessionEnded(e)) return { message: HTTP_SESSION_ENDED, tone: 'info' };
  if (e instanceof HttpError && e.status === 403) return 'You can’t stop sharing this skill any more.';
  return 'We couldn’t stop sharing this just now. Try again.';
}
