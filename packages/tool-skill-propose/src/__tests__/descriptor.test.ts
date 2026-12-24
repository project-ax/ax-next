import { describe, expect, it } from 'vitest';
import { SKILL_PROPOSE_DESCRIPTOR, SKILL_PROPOSE_TOOL_NAME } from '../descriptor.js';

const { name, description = '', inputSchema, executesIn, activityPhrase = '' } = SKILL_PROPOSE_DESCRIPTOR;
const properties = inputSchema.properties as Record<string, { type: string; description: string }>;
const everyWord = [description, ...Object.values(properties).map((p) => p.description)].join('\n');

describe('the skill_propose descriptor', () => {
  it('is a sandbox tool that takes a draft, whether it was asked for, and what it replaces', () => {
    expect([name, SKILL_PROPOSE_TOOL_NAME]).toEqual(['skill_propose', 'skill_propose']);
    expect(executesIn).toBe('sandbox');
    expect(inputSchema).toMatchObject({
      type: 'object',
      properties: { path: { type: 'string' }, asked: { type: 'boolean' }, replaces: { type: 'string' } },
      required: ['path', 'asked'],
      additionalProperties: false,
    });
  });

  it('says that nothing is saved until the person says yes, and what to do meanwhile', () => {
    expect(description).toMatch(/nothing is saved unless they say yes/i);
    expect(description).toMatch(/do the job .*first/i);
    expect(description).toMatch(/offer .*once/i);
    expect(description).toMatch(/the card is there/i);
    expect(description).toMatch(/carry on/i);
    expect(description).toMatch(/never say .*saved/i);
  });

  it('shows how a draft looks: a title, a description and the steps, and nothing else', () => {
    expect(description).toMatch(/^title: /m);
    expect(description).toMatch(/^description: /m);
    expect(description).toMatch(/60 characters/);
    expect(description).toMatch(/240 characters/);
    // What the card doesn't show isn't saved, so nobody is taught to write it.
    expect(everyWord).not.toMatch(/connector|version|capabilit|^name:/im);
    // A skill it offers can only be used later, and by every agent of the person.
    expect(everyWord).not.toMatch(/next turn/i);
  });

  it('tells the agent to change a skill, not to add a near-copy', () => {
    expect(description).toMatch(/`replaces`/);
    expect(properties['replaces']?.description).toMatch(/id/);
  });

  // The home is a setting of the sandbox. Its path is in the agent's operating notes.
  it('names the draft folder but not the home it is in', () => {
    expect(description).toMatch(/\.skill-draft\/<id>\/SKILL\.md/);
    expect(everyWord).toMatch(/operating notes/);
    expect(everyWord).not.toMatch(/\/(files|ephemeral|tmp)\b/);
  });

  it('has a short line for the chat while it runs', () => {
    expect(activityPhrase).toBe('Offering a skill');
  });
});
