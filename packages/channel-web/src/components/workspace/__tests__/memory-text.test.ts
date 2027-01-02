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

  // What the relation says is lost without it: "Neil: public-facing dashboards" was about what he vetoed.
  describe('the relation is only left out before a sentence', () => {
    it.each([
      ['five words, three of them small', 'Moved the launch date again', true],
      ['four words', 'Moved the launch date', false],
      ['two of them small', 'Moved Orbit Beta to March again', false],
      ['a name, however long', 'Northwestern Memorial Hospital of Greater Chicago', false],
      ['a small letter first', 'the third of March 2027', false],
      ['a small letter first, and a sentence', 'public-facing status dashboards while a trust is down', false],
      ['a capital with an accent', 'Évaluer chaque offre avant de signer', true],
      ['the space around it is no word', '  Moved the launch date  ', false],
      ['nor is the space before it a first letter', ' Moved the launch date again', true],
      ['a digit first', '10 people from the whole team', false],
      ['a script without capitals', 'हर सोमवार को टीम की बैठक होती है', false],
    ])('%s', (_what, value, isSentence) => {
      expect(read('you', 'noted', value)).toBe(isSentence ? value : `Noted: ${value}`);
      expect(read('neil', 'noted', value)).toBe(isSentence ? `Neil: ${value}` : `Neil noted: ${value}`);
      expect(read('', 'noted', value)).toBe(`Noted: ${value}`);
    });
  });

  // "Neil: Tarnhow personally if ClinicDesk falls over" is about whom he answers to, and nobody likes the stools.
  describe('nor before a sentence, when the relation needs what follows or says no', () => {
    const value = 'The stools by the dishwasher upstairs';
    it.each(['about', 'as', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'to', 'with'])('ends in "%s"', (last) => {
      expect(read('you', `goes_${last}`, value)).toBe(`Goes ${last}: ${value}`);
      expect(read('neil', `goes_${last}`, value)).toBe(`Neil goes ${last}: ${value}`);
      // Its object is there already.
      expect(read('you', `goes_${last}_monday`, value)).toBe(value);
    });
    it.each([
      'not', 'cannot', 'no', 'never', 'against', 'allergic', 'quit', 'lost', 'dislikes', 'disliking', 'hates', 'avoids', 'refuses',
      'refusing', 'refused', 'rejected', 'declined', 'declining', 'vetoed', 'cancelled', 'canceled', 'stopped', 'opposes', 'opposing',
      'blocked', 'blocking', 'excludes', 'excluding', 'removed', 'removing', 'missed', 'missing', 'doubted',
    ])('says "%s"', (word) => {
      for (const relation of [word, `${word}_seats`, `really_${word}`, `Really-${word}-seats`]) {
        const label = relation.replace(/_/g, ' ');
        expect(read('neil', relation, value)).toBe(`Neil ${label}: ${value}`);
        expect(read('you', relation, value)).toBe(`${label.charAt(0).toUpperCase()}${label.slice(1)}: ${value}`);
      }
    });
    it('in capitals too', () => {
      expect(read('you', 'Works At', value)).toBe(`Works At: ${value}`);
      expect(read('you', 'Dislikes', value)).toBe(`Dislikes: ${value}`);
    });
    it.each(['noted', 'notes', 'nominated', 'told_user', 'login', 'basis', 'photo', 'glossary', 'quite_likes', 'nonstop', 'dismissed'])('not "%s"', (relation) => {
      expect(read('you', relation, value)).toBe(value);
    });
    it('but what names the one it is about says it all', () => {
      expect(read('you', 'lives_in', 'You live in Denver.')).toBe('You live in Denver.');
      expect(read('you', 'lives_in', 'I live in Denver')).toBe('I live in Denver');
      expect(read('you', 'avoids_jira', 'The user goes without Jira')).toBe('You go without Jira');
      expect(read('Theo', 'avoids_jira', 'Theo won’t touch Jira')).toBe('Theo won’t touch Jira');
      expect(read('Theo', 'works_at', 'You work at Acme.')).toBe('Theo: You work at Acme.');
    });
  });

  // It is what somebody typed over the label that stood there: "Works at: Acme" became "Worked at: Acme".
  describe('no label before one that a person wrote', () => {
    const saved = (aboutText: string | undefined, relation: string, value: string, savedBy?: 'person' | 'agent') =>
      memoryText({ relation, value, ...(aboutText === undefined ? {} : { aboutText }), ...(savedBy === undefined ? {} : { savedBy }) });

    it.each([
      ['you', 'works_at', 'Worked at: Acme'],
      ['you', 'prefers', 'Dislikes: tea'],
      ['you', 'prefers', 'Prefers: reports in two parts: summary and details'],
      ['harrow', 'contract_value', 'Renewal: March 3'],
      ['harrow', 'contract_value', 'Harrow contract value: £52,000: paid monthly'],
      [undefined, 'lives_in', 'Moved to: Denver'],
      ['you', 'meets', 'At 10:30: standup'],
    ])('%s | %s | %s', (aboutText, relation, value) => {
      expect(saved(aboutText, relation, value, 'person')).toBe(value);
    });

    it('any other value that has one says what it is', () => {
      expect(saved('you', 'prefers', 'Dislikes: tea')).toBe('Prefers: Dislikes: tea');
      expect(saved('you', 'prefers', 'Dislikes: tea', 'agent')).toBe('Prefers: Dislikes: tea');
      expect(saved('harrow', 'note', 'Renewal: March 3', 'agent')).toBe('Harrow note: Renewal: March 3');
    });

    it('up to 40 characters, a colon and a space', () => {
      const label = 'a'.repeat(39);
      expect(saved('you', 'noted', `A${label}: b`, 'person')).toBe(`A${label}: b`);
      expect(saved('you', 'noted', `Aa${label}: b`, 'person')).toBe(`Noted: Aa${label}: b`);
      for (const value of ['10:30', 'https://e.com/a b', 'Boston', ': tea', 'Two\nlines: here']) {
        expect(saved('you', 'noted', value, 'person')).toBe(`Noted: ${value}`);
      }
    });
  });

  it('what the reader wrote about themselves is a sentence, however short', () => {
    for (const value of ['I live in Denver', 'I’m in Leeds', "I'm in Leeds", 'I’ve moved', 'I’ll move', 'I’d rather not', 'My manager is Ines', 'My 3 cats']) {
      expect(read('you', 'noted', value)).toBe(value);
      expect(read('Bob Smith', 'noted', value)).toBe(`Bob Smith noted: ${value}`);
    }
    // A title, a road, a name.
    for (const value of ['My Fair Lady', 'I Am Legend', 'I, Robot', 'I-95', 'I', 'My', 'Iris', 'Myanmar']) {
      expect(read('you', 'likes', value)).toBe(`Likes: ${value}`);
    }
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

  // It runs for each row at each draw, and a value can be this long. Five rounds take about 12 ms, and with one pattern that
  // has more than one way to match they take seconds. So the limit is far from both, also on a machine that is busy.
  it('the longest values take no time', () => {
    const long = ['a'.repeat(8192), ' '.repeat(8192), 'User '.repeat(1638), 'The user'.repeat(1024), 'A '.repeat(4096), ':'.repeat(8192), `User's${' '.repeat(8186)}`, 'I '.repeat(4096), `I${' '.repeat(8191)}`];
    const start = performance.now();
    for (let i = 0; i < 5; i++) for (const value of long) for (const aboutText of ['you', 'Harrow', 'assistant']) for (const relation of ['noted', value]) memoryText({ aboutText, relation, value, savedBy: 'person' });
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
