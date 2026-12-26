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

/** A skill's SKILL.md with our lines above its steps. */
export function skillMdWithToldSteps(connectors: readonly string[], skillMd: string): string {
  const steps = splitSkillMd(skillMd)?.bodyMd;
  if (steps === undefined) return skillMd;
  const front = skillMd.slice(0, skillMd.length - steps.length);
  const ids = connectors.filter((id) => CONNECTOR_ID_RE.test(id)).slice(0, CONNECTORS_MAX);
  const lines = [OPEN_AGAIN, ...(ids.length === 0 ? [] : [`${CONNECTORS}${ids.map((id) => `\`${id}\``).join(', ')}${WHEN_MISSING}`])];
  return `${front}${front.endsWith('\n') ? '' : '\n'}${lines.map((line) => `${line}\n\n`).join('')}${steps}`;
}

const inRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const OUR_LINES = new RegExp(
  `^(?:${inRegExp(OPEN_AGAIN)}|${inRegExp(CONNECTORS)}\`[a-z0-9_-]+\`(?:, \`[a-z0-9_-]+\`)*${inRegExp(WHEN_MISSING)})(?:\\r?\\n){0,2}`,
  'gm',
);

/** The steps of a draft without our lines, which the agent copied with the rest. */
export function withoutToldSteps(steps: string): string {
  return steps.replace(OUR_LINES, '');
}
