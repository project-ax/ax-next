/** Finding a skill in a list of them: on the Skills page, and where one is picked for a message. */
import { useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import type { SkillItem } from '@ax/skills';
import { Text, TextField } from '@project-ax/ui';

/** With more skills than this, the list gets a search field. */
const A_LOT = 8;

/** Each word is looked for by itself, so they can be of its name, what it's for and whose it is. */
function matches(skill: SkillItem, words: readonly string[]): boolean {
  const texts = [skill.title, skill.description, skill.author ?? ''].map((text) => text.toLowerCase());
  return words.every((word) => texts.some((text) => text.includes(word)));
}

export interface FoundSkills {
  /** Goes above the list. */
  field: ReactNode;
  /** Always in the server's order, which is the agents' own: A to Z. */
  mine: SkillItem[];
  team: SkillItem[];
}

export function useSkillSearch(skills: readonly SkillItem[]): FoundSkills {
  const [search, setSearch] = useState('');
  const many = skills.length > A_LOT;
  const found = many ? skills.filter((s) => matches(s, search.trim().toLowerCase().split(/\s+/))) : skills;
  return {
    field: many && (
      <>
        <TextField label="Search skills" hideLabel type="search" icon={Search} placeholder="Search" value={search} onChange={setSearch} />
        <Text role="meta" live="polite">
          {found.length === 0 && <>Nothing called “{search.trim()}”.</>}
        </Text>
      </>
    ),
    mine: found.filter((s) => s.mine),
    team: found.filter((s) => !s.mine),
  };
}
