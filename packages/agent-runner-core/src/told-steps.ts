// ---------------------------------------------------------------------------
// What the agent reads above a skill's steps, in the copy it opens.
//
// Always: to open the skill again next time. Every chat follows a changed skill from
// its next message, but the old steps are still in the chat, and an agent that finds
// them there doesn't look for others. The prompt says so too (`skillFreshNote`), and
// that wasn't enough: right beside the old steps is where it is heeded.
//
// When the skill names any: the connectors it works with. A skill never brings them
// along: an agent has the ones its people gave it. When one is missing, it asks
// (`request_connector`), and the person adds it with one tap. The steps call a connector
// by the name people use, if they name it at all. An agent that wasn't told went to the
// same service by itself, was stopped there, and said that the service was down. The
// host sends none on an outsider's turn: that agent can't ask for one.
//
// What an agent writes down from its copy goes to the host without these.
// ---------------------------------------------------------------------------

import { splitSkillMd } from '@ax/skills-parser';

const OPEN_AGAIN =
  'This is the skill as it is right now. People change their skills, so these steps are only for this one reply. ' +
  'Next time, also later in this chat, open the skill again with the Skill tool before you answer.';

/** A connector's id, as @ax/connectors takes one. Somebody wrote these, so nothing else gets into our line. */
const CONNECTOR_ID_RE = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const CONNECTORS_MAX = 20;
const CONNECTORS = 'Connectors this skill works with: ';
const WHEN_MISSING =
  ". If you don't have one of them, ask for it with `request_connector` before you start. " +
  "Don't do its part of the job another way.";

/** The line about these connectors, or null when there is nothing to say. */
function connectorsLine(connectors: readonly string[]): string | null {
  const ids = connectors.filter((id) => CONNECTOR_ID_RE.test(id)).slice(0, CONNECTORS_MAX);
  return ids.length === 0 ? null : `${CONNECTORS}${ids.map((id) => `\`${id}\``).join(', ')}${WHEN_MISSING}`;
}

/** A skill's SKILL.md with our lines above its steps. */
export function skillMdWithToldSteps(connectors: readonly string[], skillMd: string): string {
  const steps = splitSkillMd(skillMd)?.bodyMd;
  if (steps === undefined) return skillMd;
  const front = skillMd.slice(0, skillMd.length - steps.length);
  const ours = [OPEN_AGAIN, connectorsLine(connectors)].map((line) => (line === null ? '' : `${line}\n\n`)).join('');
  return `${front}${front.endsWith('\n') ? '' : '\n'}${ours}${steps}`;
}

/**
 * The steps of a draft without our lines, which the agent copied with the rest. `told` is
 * the list this agent was given. Only a line just as we wrote it comes off: a changed one
 * is the agent trying to say something (`stillHasToldSteps`).
 */
export function withoutToldSteps(steps: string, told: readonly { connectors: readonly string[] }[]): string {
  const ours = new Set([OPEN_AGAIN, ...told.map((skill) => connectorsLine(skill.connectors))]);
  // A line, and the empty one after it: every even part is a line, every odd one its ending.
  const parts = steps.split(/(\r?\n)/);
  const kept: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    if (!ours.has(parts[i]!)) kept.push(parts[i]!, parts[i + 1] ?? '');
    else if (parts[i + 2] === '' && i + 3 < parts.length) i += 2;
  }
  return kept.join('');
}

/** How each of our lines starts, up to where a person's own could no longer be the same. */
const OURS_ALONE = [OPEN_AGAIN.slice(0, OPEN_AGAIN.indexOf(',')), `${CONNECTORS}\``];

/** Whether a draft has a line of ours that isn't as we wrote it: in a list, in bold, with another connector in it. */
export function stillHasToldSteps(steps: string): boolean {
  return OURS_ALONE.some((start) => steps.includes(start));
}
