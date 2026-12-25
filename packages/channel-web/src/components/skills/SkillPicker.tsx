/**
 * Picking skills for the message being written, for when somebody wants to be sure. Usually nobody has to: the agent
 * finds the right one by itself.
 *
 * A tick counts at once, so there is nothing to save: the tag is above the message box by the time the dialog closes.
 * The box behind keeps its words and its files.
 */
import { useEffect } from 'react';
import type { SkillItem } from '@ax/skills';
import { AsyncState, Button, Checkbox, Fieldset, FormDialog, Stack, Text } from '@project-ax/ui';
import { focusFirst } from '@/lib/focus-when-ready';
import { HTTP_SESSION_ENDED } from '@/lib/http';
import { useKeepsChat } from '@/lib/kept-chat';
import { readNoticeTone } from '@/lib/read-register';
import { linkOf, openRoute, routeLinkProps } from '@/lib/route-link';
import { isSameSkill } from '@/lib/skill-picks';
import { useSkills } from '@/lib/skills-api';
import { dropSkill, pickSkill, useDraft, type Place } from '@/lib/workspace-draft-store';
import { useSkillSearch } from './SkillSearch';

interface Props {
  /** The draft they are for. */
  place: Place;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Takes the keyboard to the message box. */
  onClosed: () => void;
}

export function SkillPicker({ place, open, onOpenChange, onClosed }: Props) {
  // The picks are for the chat behind it, so that stays.
  useKeepsChat(open);
  return (
    <FormDialog title="Use a skill" size="sm" closeLabel="Done" open={open} onOpenChange={onOpenChange} onClosed={onClosed}>
      <Skills place={place} />
    </FormDialog>
  );
}

function Skills({ place }: { place: Place }) {
  const { state, reload } = useSkills();
  // Until the list is there, the keyboard has only Done to be on.
  useEffect(() => {
    if (state.kind === 'ready') focusFirst(['[role="dialog"] input']);
  }, [state.kind]);
  if (state.kind === 'loading') return <AsyncState status="loading" skeleton="rows" loadingLabel="Loading skills" />;
  if (state.kind === 'failed') {
    return (
      <AsyncState
        status="error"
        skeleton="rows"
        loadingLabel="Loading skills"
        error={{
          message: state.error === 'expired' ? HTTP_SESSION_ENDED : 'We couldn’t load your skills just now.',
          tone: readNoticeTone(state.error),
          ...(state.error === 'failed' ? { onRetry: () => void reload() } : {}),
        }}
      />
    );
  }
  if (state.data.skills.length === 0) {
    return (
      <Stack gap="sm" align="start">
        <Text>No skills yet.</Text>
        <Button intent="secondary" size="sm" {...linkOf(routeLinkProps({ kind: 'skills' }, openRoute))}>
          Go to Skills
        </Button>
      </Stack>
    );
  }
  return <Choices skills={state.data.skills} place={place} />;
}

function Choices({ skills, place }: { skills: readonly SkillItem[]; place: Place }) {
  const { skills: picked } = useDraft(place);
  const { field, mine, team } = useSkillSearch(skills);
  const boxes = (some: SkillItem[]) =>
    some.map((skill) => (
      <Checkbox
        key={skill.id}
        label={skill.title}
        checked={picked.some((p) => isSameSkill(p, skill))}
        onChange={(on) => (on ? pickSkill : dropSkill)(place, skill)}
      />
    ));
  return (
    <Stack gap="md">
      {field}
      {mine.length > 0 && <Fieldset legend="Yours">{boxes(mine)}</Fieldset>}
      {team.length > 0 && <Fieldset legend="From your team">{boxes(team)}</Fieldset>}
    </Stack>
  );
}
