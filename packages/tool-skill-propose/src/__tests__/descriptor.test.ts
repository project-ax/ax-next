import { describe, expect, it } from 'vitest';
import { SKILL_PROPOSE_DESCRIPTOR, SKILL_PROPOSE_TOOL_NAME } from '../descriptor.js';

const { name, description = '', inputSchema, executesIn, activityPhrase = '' } = SKILL_PROPOSE_DESCRIPTOR;
const properties = inputSchema.properties as Record<string, { type: string; description: string }>;
const everyWord = [description, ...Object.values(properties).map((p) => p.description)].join('\n');

describe('the skill_propose descriptor', () => {
  it('is short enough to arrive whole', () => {
    // Claude's CLI passes on the first 2,048 characters, and the end of this one says what an answer means.
    expect(description.length).toBeLessThanOrEqual(2048);
  });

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

  it('says that nothing is saved until the person says yes', () => {
    expect(description).toMatch(/nothing is saved unless they say yes/i);
    expect(description).toMatch(/never say .*saved/i);
  });

  // Who else reads the chat decides that, and only the host knows who does.
  it('leaves what to tell them to the answer', () => {
    expect(description).toMatch(/^- offered: .*`next` says what to tell them/m);
    expect(description).not.toMatch(/the card is there|say so|one sentence/i);
  });

  // Someone who wants to teach a job hasn't asked for it to be done: it may send an email.
  it('writes down what the person asks for without doing it, and offers its own idea only after doing it well', () => {
    expect(description).toMatch(/they ask for a skill, or want to teach you one/i);
    expect(description).toMatch(/what they told you/i);
    expect(description).toMatch(/ask about .*missing/i);
    expect(description).toMatch(/don’t do the job just to write it down/i);
    expect(description).toMatch(/your own idea.*corrected how you do a job.*said that it is right.*will come back.*same reply.*without asking in words.*card is the question.*once in a chat/i);
    expect(everyWord).not.toMatch(/job .*first/i);
  });

  it('liking the result is not asking for a skill', () => {
    // What a person asked for waits on them on Today. The agent's own idea is a quiet line there.
    const { asked } = SKILL_PROPOSE_DESCRIPTOR.inputSchema.properties as { asked: { description: string } };
    expect(asked.description).toMatch(/true only if.*asked for a skill.*liked how you did the job.*false/i);
  });

  it('says how to change a card that is waiting, and when to leave it', () => {
    expect(description).toMatch(/if they say no, or say nothing, leave it/i);
    // Changing the draft alone changes nothing that the person sees.
    expect(description).toMatch(/if they want it different, or correct the job again.*call this again with the same title.*card shows it only then/i);
    // Without it, a card that changes a saved skill would become one that adds a second.
    expect(description).toMatch(/same title, and the same `replaces` if it had one/i);
    expect(properties['replaces']?.description).toMatch(/they have saved/i);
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

  // Everyone who can use the agent sees the line, and the offer is one person's.
  it('says nothing of a skill while it runs', () => {
    expect(activityPhrase).toBe('Working');
  });
});
