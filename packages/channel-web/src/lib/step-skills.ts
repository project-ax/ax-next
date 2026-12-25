/**
 * What the page calls the skills a reply used. A thread has only their ids. What each is called, who wrote it and
 * whether the reader can open it is up to the list of their skills now (`GET /api/skills`).
 */
import { useEffect, useRef, useState } from 'react';
import type { SkillItem } from '@ax/skills';
import { fenceLine } from './fence-line';
import { logRequestFailure } from './http';
import { openRoute, routeLinkProps } from './route-link';
import { readSkills } from './skills-api';
import { skillTitleFromId, STEP_NAME_MAX_CHARS } from './workspace-steps';
import type { ThreadMessage } from './workspace-types';

export interface StepSkill {
  title: string;
  /** Who wrote it, when that is somebody else and the title doesn't say so. */
  author?: string;
  /** To its page. */
  link?: ReturnType<typeof routeLinkProps>;
}

/** By id. One that isn't in it goes by its id, as plain text. */
export type StepSkills = ReadonlyMap<string, StepSkill>;

const NONE: StepSkills = new Map();

/** `Meeting notes (Noor Haddad)`, or `(Noor Had…)`: how the server tells two skills with one title apart. */
function saysWho(title: string, author: string): boolean {
  if (title.endsWith(` (${author})`)) return true;
  const at = title.lastIndexOf(' (');
  return at !== -1 && title.endsWith('…)') && author.startsWith(title.slice(at + 2, -2));
}

/** People choose these names, so each is one line with nothing hidden in it. */
function toStepSkill({ id, title, author, mine }: SkillItem): StepSkill {
  const shown = fenceLine(title, STEP_NAME_MAX_CHARS) ?? skillTitleFromId(id);
  const by = mine ? null : fenceLine(author, STEP_NAME_MAX_CHARS);
  return {
    title: shown,
    ...(by !== null && !saysWho(shown, by) ? { author: by } : {}),
    link: routeLinkProps({ kind: 'skill', id }, openRoute),
  };
}

/**
 * The skills in this thread's steps. The list is read when the first one shows up, and again only for an id it doesn't
 * have, like a skill that was taught a moment ago. Without the list the steps still make sense, so nobody is told when
 * it can't be read, and the next chat asks again.
 *
 * Nothing is read for a thread that isn't `ours`, because somebody else may have asked for it: in Slack, or in a task.
 * Its ids are from their list, and may stand for other skills in the reader's.
 */
export function useStepSkills(thread: readonly ThreadMessage[], conversationId: string | null, ours: boolean): StepSkills {
  const [{ skills, ended }, setRead] = useState({ skills: NONE, ended: 0 });
  const started = useRef(0);
  const asked = useRef({ in: conversationId, ids: new Set<string>() });
  // One string, so that a reply that only gets longer changes nothing here.
  const ids = ours
    ? [...new Set(thread.flatMap((m) => (m.kind === 'steps' ? m.steps.flatMap((s) => s.skill ?? []) : [])))].join(' ')
    : '';
  useEffect(() => {
    if (asked.current.in !== conversationId) asked.current = { in: conversationId, ids: new Set() };
    // One at a time: the answer on its way may have the new one too.
    if (ids === '' || started.current > ended) return;
    const all = ids.split(' ');
    if (all.every((id) => skills.has(id) || asked.current.ids.has(id))) return;
    all.forEach((id) => asked.current.ids.add(id));
    started.current += 1;
    readSkills().then(
      (list) => setRead((r) => ({ skills: new Map(list.skills.map((s) => [s.id, toStepSkill(s)])), ended: r.ended + 1 })),
      (e: unknown) => {
        logRequestFailure(e, 'skills-in-steps');
        setRead((r) => ({ ...r, ended: r.ended + 1 }));
      },
    );
  }, [ids, conversationId, skills, ended]);
  return ours ? skills : NONE;
}
