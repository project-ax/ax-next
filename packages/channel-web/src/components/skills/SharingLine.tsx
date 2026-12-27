/**
 * Who has this skill, in one line on its page, with what its author can do about a question that waits or a version
 * nobody else has. Only they see it, and the admins once everyone has it. A skill that only its author's agents know has
 * no line: the page offers to share it. To stop sharing it is in the page's menu.
 */
import { useState, type Ref } from 'react';
import type { SkillPageData, SkillShare } from '@ax/skills';
import { Button, Inline, Stack, Text } from '@project-ax/ui';
import { useCompanyName } from '@/lib/branding-context';
import { useIsAdmin } from '@/lib/user-context';
import { NameTakenText } from './NameTakenText';

type State = Exclude<SkillShare['state'], 'private'>;

const words = (company: string): Record<State, string> => ({
  waiting: 'Waiting for an admin',
  shared: `Everyone at ${company} has this.`,
  'change-waiting': 'Your change is waiting for an admin. Everyone else has the earlier version.',
  differs: 'Everyone else has another version.',
});

/** What waits is a change, and `Take back the change` is next to it. */
const SHARE: Record<State, string> = {
  waiting: 'Share',
  shared: 'Share',
  'change-waiting': 'Share the change',
  differs: 'Share this version',
};

interface Props {
  skill: SkillPageData;
  share: SkillShare & { state: State };
  /** The words, for code to move focus to. */
  lineRef: Ref<HTMLElement>;
  onShare: () => void;
  onRename: () => void;
  onTakeBack: () => Promise<void>;
}

export function SharingLine({ skill, share: { state, nameTaken }, lineRef, onShare, onRename, onTakeBack }: Props) {
  const line = words(useCompanyName())[state];
  const [takingBack, setTakingBack] = useState(false);
  const waits = state === 'waiting' || state === 'change-waiting';
  // Whoever asked and is an admin by now needs nobody's answer.
  const canShare = useIsAdmin() ? state !== 'shared' : state === 'differs';
  const canAct = skill.mine && skill.canTeach;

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
      {(waits || (canAct && (canShare || nameTaken !== null))) && (
        <Inline gap="sm" wrap>
          {canAct && nameTaken !== null && <Button size="sm" onClick={onRename}>Rename</Button>}
          {canAct && nameTaken === null && canShare && (
            <Button size="sm" onClick={onShare}>{SHARE[state]}</Button>
          )}
          {waits && (
            <Button size="sm" busy={takingBack} onClick={() => void takeBack()}>
              {state === 'waiting' ? 'Take it back' : 'Take back the change'}
            </Button>
          )}
        </Inline>
      )}
    </Stack>
  );
}
