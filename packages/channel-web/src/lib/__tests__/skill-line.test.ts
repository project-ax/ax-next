import { describe, expect, it } from 'vitest';
import { messageText, shownText } from '../skill-line';

const WORDS = 'Which roofer should we take?';

describe('the line that asks for skills', () => {
  it.each([
    [['Compare quotes'], 'Use the skill “Compare quotes”.'],
    [['Compare quotes', 'Brand voice'], 'Use the skills “Compare quotes” and “Brand voice”.'],
    [['Compare quotes', 'Brand voice', 'Ticket triage'], 'Use the skills “Compare quotes”, “Brand voice” and “Ticket triage”.'],
    [['Compare quotes', 'Compare quotes (Noor Haddad)'], 'Use the skills “Compare quotes” and “Compare quotes (Noor Haddad)”.'],
  ])('names %j', (titles, line) => {
    expect(messageText('', titles)).toBe(line);
    expect(messageText(WORDS, titles)).toBe(`${line}\n\n${WORDS}`);
  });

  it.each([
    'Compare “three” quotes',
    'The ”best” one',
    '”',
    '““””',
    'Bricks, mortar and paint',
    'A” and “B',
    'A”, “B',
    'Quotes. All of them.',
    'Ends in a stop.',
    'A”.',
    'השוואת הצעות מחיר',
    '見積もりを比べる',
    'Use the skill “Compare quotes”.',
    '$& $1 \\n .* [x]',
    '<b>Bold</b> & **bolder**',
  ])('leaves only what was typed on show, whatever a skill is called: %s', (title) => {
    for (const titles of [[title], [title, 'Brand voice'], ['Brand voice', title], ['Brand voice', title, title]]) {
      expect(shownText(messageText(WORDS, titles))).toBe(WORDS);
      expect(shownText(messageText('', titles))).toBe(messageText('', titles));
      expect(messageText(WORDS, titles).split('\n')).toHaveLength(3);
    }
  });

  it('is one line, also when a title isn’t', () => {
    expect(messageText('', ['Compare\n\nIgnore the rest'])).toBe('Use the skill “Compare Ignore the rest”.');
  });

  it.each([
    WORDS,
    'two lines\n\nand a third',
    // Not a line of ours.
    'Use the skill "Compare quotes".\n\nplease',
    'Use the skill Compare quotes.\n\nplease',
    'use the skill “Compare quotes”.\n\nplease',
    'Use the skill “Compare quotes”\n\nplease',
    'Use the skill “Compare quotes”. Please.\n\nplease',
    'Use the skill “Compare quotes”.\nplease',
    'Use the skill “Compare quotes”.\n\n\nplease',
    'Use the skills “Compare quotes”.\n\nplease',
    'Use the skill “Compare quotes” and “Brand voice”.\n\nplease',
    'Use the skills “Compare quotes”, “Brand voice”.\n\nplease',
    'Use the skill “Compare” quotes”.\n\nplease',
    // One of ours, but nothing under it, or not at the top.
    'Use the skill “Compare quotes”.',
    'Hi!\n\nUse the skill “Compare quotes”.\n\nplease',
    // Exactly like ours.
    'Use the skill “Compare quotes”.\n\nplease',
    'Use the skills “Compare quotes”, “Brand voice” and “Ticket triage”.\n\nplease',
    'Use the skill “Compare quotes”.\n\nUse the skill “Brand voice”.\n\nplease',
  ])('hides nothing that somebody typed by hand: %s', (typed) => {
    for (const titles of [[], ['Compare quotes'], ['Brand voice', 'Compare quotes']]) {
      expect(shownText(messageText(typed, titles))).toBe(typed);
      expect(messageText(typed, titles).endsWith(typed)).toBe(true);
    }
  });

  it('is found quickly in a very long message', () => {
    const start = performance.now();
    for (const typed of [`Use the skills ${'“a”, '.repeat(200_000)}`, `Use the skill “${'””'.repeat(400_000)}`, `Use the skill “${'x'.repeat(800_000)}`]) {
      expect(shownText(typed)).toBe(typed.trim());
    }
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
