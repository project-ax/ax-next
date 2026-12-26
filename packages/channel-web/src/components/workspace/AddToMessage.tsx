/**
 * What goes with a message besides its words, in every message box: the + with its menu, and the skills that were
 * picked, as tags above the box.
 */
import { useRef, useState, type RefObject } from 'react';
import { Paperclip, Plus, Sparkles } from 'lucide-react';
import { CustomSection, IconButton, Menu, MenuItem } from '@project-ax/ui';
import { FileInput } from '@/composites/FileInput';
import { SkillTags } from '@/composites/SkillTags';
import { ATTACHMENT_ACCEPT } from '@/lib/attachment-upload';
import { dropSkill, useDraft, type Place } from '@/lib/workspace-draft-store';
import { SkillPicker } from '../skills/SkillPicker';

interface Props {
  /** The draft of this message box. */
  place: Place;
  /** The box's text field, where the keyboard goes when there is nothing left to do here. */
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  /** The message can't be changed right now. */
  disabled: boolean;
}

export function AddToMessage({ place, fieldRef, disabled, onFiles }: Props & { onFiles: (files: File[]) => void }) {
  const files = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState(false);
  return (
    <>
      <Menu align="start" trigger={<IconButton icon={Plus} label="Add to your message" disabled={disabled} />}>
        <MenuItem icon={Paperclip} disabled={disabled} onSelect={() => files.current?.click()}>
          Upload a file
        </MenuItem>
        <MenuItem icon={Sparkles} disabled={disabled} onSelect={() => setPicking(true)}>
          Use a skill
        </MenuItem>
      </Menu>
      <CustomSection reason="The package's file input comes with a button of its own, and here a menu item opens the file dialog.">
        <FileInput inputRef={files} accept={ATTACHMENT_ACCEPT} disabled={disabled} onFiles={onFiles} />
      </CustomSection>
      <SkillPicker place={place} open={picking} onOpenChange={setPicking} onClosed={() => fieldRef.current?.focus()} />
    </>
  );
}

export function PickedSkills({ place, fieldRef, disabled }: Props) {
  const { skills } = useDraft(place);
  if (skills.length === 0) return null;
  const keyOf = (skill: (typeof skills)[number]) => `${skill.mine}:${skill.id}`;
  return (
    <CustomSection reason="No package part is a tag that wraps and can be taken off again.">
      <SkillTags
        label="Skills to use"
        tags={skills.map((skill) => ({ key: keyOf(skill), title: skill.title }))}
        disabled={disabled}
        onRemove={(key) => {
          const skill = skills.find((s) => keyOf(s) === key);
          if (skill !== undefined) dropSkill(place, skill);
        }}
        onLastRemoved={() => fieldRef.current?.focus()}
      />
    </CustomSection>
  );
}
