/** How a stored memory reads to a person. Nothing here asks a model: these are the words we stored, tidied. */
import { describe, expect, it } from 'vitest';
import { clip, memoryText } from '../memory-text';

const read = (aboutText: string, relation: string, value: string) => memoryText({ aboutText, relation, value });

describe('memoryText', () => {
  it.each([
    ['you', 'lives_in', 'Boston', 'Lives in: Boston'],
    ['you', 'prefers', 'The user prefers short answers.', 'You prefer short answers.'],
    ['you', 'has_pet', "User's dog is called Miso", 'Your dog is called Miso'],
    ['you', 'decided', 'Moved the launch to March because of the audit', 'Moved the launch to March because of the audit'],
    ['you', 'owns', 'user story mapping for Orbit', 'Owns: user story mapping for Orbit'],
    ['you', 'tracks', 'User stories live in Orbit, not in the wiki', 'User stories live in Orbit, not in the wiki'],
    ['you', 'lives_in', 'You live in Denver.', 'You live in Denver.'],
    ['priya', 'prefers', 'craft beer', 'Priya prefers: craft beer'],
    ['harrow', 'renewal', 'The contract renews on March 3, 2027', 'Harrow: The contract renews on March 3, 2027'],
    ['harrow', 'contract_value', 'Harrow pays £52,000 a year.', 'Harrow pays £52,000 a year.'],
    ['assistant', 'told_user', 'suggested three hotels in Porto', 'Suggested three hotels in Porto'],
  ])('%s | %s | %s', (aboutText, relation, value, reads) => {
    expect(read(aboutText, relation, value)).toBe(reads);
  });

  it.each([
    ['is', 'are'], ['has', 'have'], ['was', 'were'], ['does', 'do'], ['goes', 'go'],
    ["isn't", 'aren’t'], ['hasn’t', 'haven’t'], ["wasn't", 'weren’t'], ['doesn’t', 'don’t'],
    ['prefers', 'prefer'], ['wants', 'want'], ['likes', 'like'], ['works', 'work'], ['lives', 'live'], ['uses', 'use'], ['knows', 'know'], ['thinks', 'think'],
    ['said', 'said'], ['told', 'told'], ['asked', 'asked'], ['had', 'had'], ['went', 'went'], ['got', 'got'], ['made', 'made'], ['decided', 'decided'], ['wanted', 'wanted'],
  ])('"User %s" reads "You %s"', (verb, yours) => {
    for (const user of ['User', 'The user', 'the user']) expect(read('you', 'noted', `${user} ${verb} it.`)).toBe(`You ${yours} it.`);
  });

  it('only a verb it knows makes the user you, and only at the start', () => {
    expect(read('you', 'tracks', 'User stories')).toBe('Tracks: User stories');
    expect(read('you', 'owns', 'The user guide')).toBe('Owns: The user guide');
    expect(read('you', 'owns', 'user is a table name')).toBe('Owns: user is a table name');
    expect(read('you', 'likes', 'User isolation')).toBe('Likes: User isolation');
    expect(read('you', 'keeps', 'User works-council notes live in Orbit')).toBe('User works-council notes live in Orbit');
    expect(read('you', 'told', 'Ask what the user wants first')).toBe('Ask what the user wants first');
  });

  it.each(["User's", 'User’s', "The user's", 'the user’s'])('"%s" reads "Your"', (whose) => {
    expect(read('you', 'has', `${whose} sister`)).toBe('Your sister');
  });

  it('a verb or a "User’s" with nothing after it', () => {
    expect(read('you', 'exists', 'User is')).toBe('You are');
    expect(read('you', 'keeps', "User's")).toBe("Keeps: User's");
  });

  // On an agent that several people use, "the user" of a memory about something else can be any of them.
  it.each([
    ['Harrow', 'The user wants the contract renewed', 'Harrow: The user wants the contract renewed'],
    ['Bob Smith', 'The user prefers short answers.', 'Bob Smith: The user prefers short answers.'],
    ['assistant', "User's calendar for Tuesday", "User's calendar for Tuesday"],
  ])('"the user" is only you in a memory about you: %s', (aboutText, value, reads) => {
    expect(read(aboutText, 'noted', value)).toBe(reads);
  });

  // Alice reads an agent that Bob uses too. Only what is about the reader may call them "you".
  it.each([
    ['Bob Smith', 'lives_in', 'You live in Denver.', 'Bob Smith: You live in Denver.'],
    ['Bob Smith', 'has_pet', 'Your dog is called Miso', 'Bob Smith: Your dog is called Miso'],
    ['Bob Smith', 'prefers', 'The user prefers short answers.', 'Bob Smith: The user prefers short answers.'],
    ['Harrow', 'meetings', 'You meet them on Mondays.', 'Harrow: You meet them on Mondays.'],
    ['Harrow', 'plan', 'you decide', 'Harrow plan: you decide'],
    ['assistant', 'told_user', 'You asked for three hotels', 'You asked for three hotels'],
    ['you', 'lives_in', 'You live in Denver.', 'You live in Denver.'],
    ['you', 'has_pet', 'Your dog is called Miso', 'Your dog is called Miso'],
  ])('"you" is only the reader in a memory about them: %s | %s | %s', (aboutText, relation, value, reads) => {
    expect(read(aboutText, relation, value)).toBe(reads);
  });

  it('a value that starts with its subject is a sentence, whatever its capitals', () => {
    expect(read('Harbor Dental', 'pays', 'harbor dental pays late')).toBe('Harbor dental pays late');
    expect(read('Harrow', 'renewal', 'Harrow’s renewal')).toBe('Harrow’s renewal');
    expect(read('Rex', 'moved', 'Rexford moved')).toBe('Rex moved: Rexford moved');
    expect(read('harrow', 'grade', 'A+')).toBe('Harrow grade: A+');
  });

  it('a thing says what kind of value it is while that is under five words', () => {
    // The space around a value is no word.
    expect(read('priya', 'prefers', ' craft beer from Maine ')).toMatch(/^Priya prefers: /);
    expect(read('Orbit', 'launch_date', 'the third of March')).toBe('Orbit launch date: the third of March');
    expect(read('Orbit', 'launch_date', 'the third of March 2027')).toBe('Orbit: the third of March 2027');
  });

  it('something you did reads on its own from 21 characters, and never with a label in it', () => {
    expect(read('you', 'did', `M${'a'.repeat(20)}`)).toBe(`M${'a'.repeat(20)}`);
    expect(read('you', 'did', `M${'a'.repeat(19)}`)).toBe(`Did: M${'a'.repeat(19)}`);
    expect(read('you', 'visited', 'Évora with the whole team')).toBe('Évora with the whole team');
    expect(read('you', 'packs', 'Monday: shoes, Tuesday: a coat')).toBe('Packs: Monday: shoes, Tuesday: a coat');
  });

  it.each(['assistant', 'agent', 'the assistant', 'The agent', 'AI assistant', 'the AI agent'])('%s is the agent itself', (aboutText) => {
    expect(read(aboutText, 'told_user', 'suggested Porto')).toBe('Suggested Porto');
  });
  it.each(['agent smith', 'travel agent', 'ai'])('%s isn’t', (aboutText) => {
    expect(read(aboutText, 'sells', 'flats')).toMatch(/sells: flats$/);
  });

  it('without a name for the subject there is none, and never its id', () => {
    const row = { about: 'user:u2', relation: 'lives_in', value: 'Boston' };
    expect(memoryText(row)).toBe('Lives in: Boston');
    expect(memoryText({ ...row, value: 'You live in Boston.' })).toBe('Lives in: You live in Boston.');
  });

  it('markup is text like any other', () => {
    expect(read('Footer', 'says', '<b>Hi</b> [x](https://e.com)')).toBe('Footer says: <b>Hi</b> [x](https://e.com)');
  });

  // It runs for each row at each draw, and a value can be this long.
  it('the longest values take no time', () => {
    const long = ['a'.repeat(8192), ' '.repeat(8192), 'User '.repeat(1638), 'The user'.repeat(1024), 'A '.repeat(4096), ':'.repeat(8192), `User's${' '.repeat(8186)}`];
    const start = performance.now();
    for (let i = 0; i < 50; i++) for (const value of long) for (const about of ['you', 'Harrow', 'assistant']) read(about, 'noted', value);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('clip', () => {
  it('leaves what fits', () => {
    expect(clip('a'.repeat(150))).toBe('a'.repeat(150));
    expect(clip('Harbor Dental', 13)).toBe('Harbor Dental');
  });
  it('ends at the last whole word', () => {
    expect(clip('Harbor Dental and partners', 13)).toBe('Harbor Dental…');
    expect(clip('Harbor Dental and partners', 12)).toBe('Harbor…');
    expect(clip('Harbor\nDental', 10)).toBe('Harbor…');
    expect(clip('Harbor   Dental', 8)).toBe('Harbor…');
  });
  it('cuts a word that alone is too long, and never a character in two', () => {
    expect(clip('Donaudampfschifffahrt', 5)).toBe('Donau…');
    expect(clip(' Donaudampfschifffahrt', 5)).toBe(' Dona…');
    expect(clip('abcd🦊fox', 5)).toBe('abcd…');
    expect(clip('abc🦊fox', 5)).toBe('abc🦊…');
  });
});
