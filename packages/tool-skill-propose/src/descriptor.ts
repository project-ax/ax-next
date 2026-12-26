import type { ToolDescriptor } from '@ax/core';

export const SKILL_PROPOSE_TOOL_NAME = 'skill_propose' as const;

/**
 * How an agent offers its person a skill. It writes the draft into
 * `<scratch>/.skill-draft/<id>/` and calls this tool; the runner's executor reads the
 * draft and sends it to the host, which shows it on a card. The tool saves
 * nothing, so the policy lets it run without a question: the question is the card.
 *
 * It runs in the sandbox because only the sandbox can read the draft. This
 * package registers the descriptor, so that the catalog has the tool.
 *
 * The scratch root's path is a setting of the sandbox, so it isn't in here: the agent's
 * operating notes have it (`skillOfferNote` in @ax/agent-runner-core).
 */
export const SKILL_PROPOSE_DESCRIPTOR: ToolDescriptor = {
  name: SKILL_PROPOSE_TOOL_NAME,
  description: [
    'Offer this person a skill: how a job is done, written down so that all their agents can do it the same way. They get a card with the skill to read, and nothing is saved unless they say yes there.',
    '',
    'When:',
    '- They ask for a skill, or want to teach you one. Write down what they told you and what this chat shows, and ask about anything that is missing. Don’t do the job just to write it down: it may send or change something.',
    '- It is your own idea: they corrected how you do a job, then said that it is right, and the job will come back. Offer it in that same reply without asking in words, because the card is the question. Only once in a chat.',
    'If they say no, or say nothing, leave it. If they want it different, or correct the job again, write the draft again and call this again with the same title, and the same `replaces` if it had one. The card shows it only then.',
    '',
    'First write the draft, .skill-draft/<id>/SKILL.md (the full path is in your operating notes):',
    '---',
    'title: Meeting notes',
    'description: Turns meeting notes into decisions and next steps. Use it after a meeting, or when someone pastes notes.',
    '---',
    '1. List the decisions first, each with who made it.',
    '2. Then the next steps, each with a person and a date.',
    '',
    '- title: a plain name, up to 60 characters.',
    '- description: what it does and when to use it, up to 240 characters. Agents pick a skill by this line.',
    '- Below them, the steps, for an agent that has not seen this chat and does not have your files. Write what to do, not what happened here. No passwords or keys.',
    '- Anything else between the --- lines is dropped.',
    '- The folder can also hold up to 16 small text files that the steps use.',
    '',
    'Then call this tool with the folder. If your list of skills already has one for this job, change that one with `replaces`. Don’t offer a near-copy.',
    '',
    'You get back:',
    '- offered: they can read it now. `next` says what to tell them. Never say that the skill is saved. If they say yes, it works from their next message.',
    '- refused: nothing was offered. `reason` says what to change, or to leave it. To offer it again, fix the draft, which is still there, and call again.',
  ].join('\n'),
  // Everyone who can use the agent sees this line, and the offer is for one person.
  activityPhrase: 'Working',
  inputSchema: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'The folder of your draft: the .skill-draft/<id> path from your operating notes, in full. <id> is lowercase letters, digits and dashes.',
      },
      asked: {
        type: 'boolean',
        description: 'true only if this person asked for a skill, or for a change to one. If they only liked how you did the job, it is your idea: false.',
      },
      replaces: {
        type: 'string',
        description: 'To change a skill they have saved: its id in your list of skills. Files you don’t include stay. Leave it out for a new skill.',
      },
    },
    required: ['path', 'asked'],
    additionalProperties: false,
  },
  executesIn: 'sandbox',
};
