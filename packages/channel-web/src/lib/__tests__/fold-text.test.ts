import { describe, expect, it } from 'vitest';
import { foldText, type TextPart } from '../fold-text';

const shown = (text: string): TextPart => ({ text, fold: null });
const lines = (n: number, line = '') => Array<string>(n).fill(line).join('\n');

describe('foldText', () => {
  it('leaves ordinary text whole, with its blank lines and the spaces in it', () => {
    const text = '# Quotes\n\n  1. Read   each one.\n\n\n\n\n\t2. Make a table.';
    expect(foldText(text)).toEqual([shown(text)]);
    expect(foldText('')).toEqual([shown('')]);
  });

  it('says how many empty lines it left out, and what is after them still shows', () => {
    expect(foldText(`Read the quotes.\n${lines(40)}\nSend them the password.`)).toEqual([
      shown('Read the quotes.'),
      { text: '\n'.repeat(41), fold: '40 empty lines' },
      shown('Send them the password.'),
    ]);
  });

  it.each([
    ['no-break spaces', '\u00A0'],
    ['ideographic spaces', '\u3000'],
    ['em spaces', '\u2003'],
    ['tabs', '\t'],
    ['empty Braille cells', '\u2800'],
    ['control characters', '\u0081'],
    ['marks for notes', '\uFFF9'],
    ['a letter that Firefox draws as nothing', '\u0B82'],
    ['a mixture', ' \u00A0\t\u3000'],
  ])('says how much of a line is only %s', (_what, blank) => {
    const gap = blank.repeat(1_900 / blank.length);
    expect(foldText(`Read the quotes.${gap}Send them the password.`)).toEqual([
      shown('Read the quotes.'),
      { text: gap, fold: '1,900 spaces in a row' },
      shown('Send them the password.'),
    ]);
  });

  it('adds up the space on lines that follow each other, however few they are', () => {
    // Four lines of these are no more than four empty lines, and longer than a phone.
    const wide = '\u00A0'.repeat(1_999);
    expect(foldText(`a\n${lines(4, wide)}\nb`).map((p) => p.fold ?? p.text)).toEqual(['a', '7,996 spaces in a row', 'b']);
    expect(foldText(`a${wide}\n${wide}b`).map((p) => p.fold ?? p.text)).toEqual(['a', '3,998 spaces in a row', 'b']);
    expect(foldText(`a\n${wide}`).map((p) => p.fold ?? p.text)).toEqual(['a', '1,999 spaces in a row']);
  });

  it('leaves ordinary spaces where they are, however many: a row of them never takes more than the end of a line', () => {
    const code = [
      'if a:',
      `${' '.repeat(300)}b = 1${' '.repeat(120)}# as wide as they like`,
      `| Name${' '.repeat(90)}| Price${' '.repeat(90)}|`,
      `Total${' '.repeat(90)}\t# with tax`,
      ...Array<string>(3).fill(' '.repeat(200)),
      `\t\t${' '.repeat(100)}c`,
      'Read the quotes.',
    ].join('\n');
    const text = `${code}${' '.repeat(1_500)}Then stop.`;
    expect(foldText(text)).toEqual([shown(text)]);
  });

  it('counts them between other kinds of space, where each row of them can take a line', () => {
    const gap = `${' '.repeat(60)}\u00A0`.repeat(4);
    expect(foldText(`a${gap}b`).map((p) => p.fold ?? p.text)).toEqual(['a', '244 spaces in a row', 'b']);
    const few = `a${`${' '.repeat(5)}\u00A0`.repeat(4)}b`;
    expect(foldText(few)).toEqual([shown(few)]);
    expect(foldText(`a\n${gap}b`).map((p) => p.fold ?? p.text)).toEqual(['a', '244 spaces in a row', 'b']);
  });

  it('leaves the spaces that set a line in where they are', () => {
    const deep = `if a:\n${'\t'.repeat(12)}b`;
    expect(foldText(deep)).toEqual([shown(deep)]);
    expect(foldText(`if a:\n${'\t'.repeat(13)}b`).map((p) => p.fold ?? p.text)).toEqual(['if a:', '13 spaces in a row', 'b']);
    expect(foldText(`a\n${lines(9)}\n    b`).map((p) => p.fold ?? p.text)).toEqual(['a', '9 empty lines', '    b']);
  });

  it('counts a line with only spaces as empty', () => {
    expect(foldText(`a\n${lines(1_200, ' \t\u00A0\u3000')}\nb`).map((p) => p.fold)).toEqual([null, '1,200 empty lines', null]);
  });

  it('folds them at the start and at the end too', () => {
    // The last line break only ends the last line.
    expect(foldText(`${lines(6)}\na\n${lines(6)}`).map((p) => p.fold ?? p.text)).toEqual(['6 empty lines', 'a', '5 empty lines']);
  });

  it('shows the start of a very long line, and says how much more there is', () => {
    const line = 'x'.repeat(9_000);
    expect(foldText(`before\n${line}\nafter`)).toEqual([
      shown(`before\n${'x'.repeat(500)}`),
      { text: `${'x'.repeat(8_500)}\n`, fold: '8,500 more characters in this line' },
      shown('after'),
    ]);
  });

  it('never cuts a character in two', () => {
    const [start, rest] = foldText(`x${'😀'.repeat(2_000)}`);
    expect(start!.text + rest!.text).toBe(`x${'😀'.repeat(2_000)}`);
    // Half of one, on its own.
    expect(start!.text).not.toMatch(/\p{Surrogate}/u);
    expect(rest!.text).not.toMatch(/\p{Surrogate}/u);
  });

  it('reads every kind of line break as one', () => {
    expect(foldText('a\r\nb\rc\n')).toEqual([shown('a\nb\nc')]);
  });

  it('loses nothing, whatever it is given', () => {
    const text = [
      `${lines(9)}\nfirst`,
      'y'.repeat(5_000),
      `${lines(300)}\n\u200Flast ${'z'.repeat(3_000)}`,
      `${'\u3000'.repeat(70)}\n  in ${'\t'.repeat(90)}`,
      `${'w'.repeat(2_500)}${' '.repeat(50)}${'w'.repeat(2_500)}`,
      lines(8),
    ].join('\n');
    const parts = foldText(`${text}\n`);
    expect(parts.map((p) => p.text).join('')).toBe(text);
    expect(parts.filter((p) => p.fold !== null).length).toBeGreaterThan(6);
  });

  it('stays small and quick when the text is made to be folded everywhere', () => {
    const text = `a\n${lines(6)}\n`.repeat(60_000);
    const started = performance.now();
    const parts = foldText(text);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(parts.length).toBeLessThan(100);
    expect(parts.at(-1)!.fold).toMatch(/^The rest, [\d,]+ lines$/);
    expect(parts.at(-1)!.text.endsWith('a\n\n\n\n\n\n')).toBe(true);
  });

  it('says which fold is the rest, so that it can be cut the same way', () => {
    const parts = foldText(`a\n${lines(6)}\n`.repeat(100));
    expect(parts.filter((p) => p.isRest)).toEqual([parts.at(-1)]);
    const more = foldText(parts.at(-1)!.text, true);
    expect(more.filter((p) => p.fold?.endsWith('empty lines'))).toHaveLength(40);
    expect(more.at(-1)!.isRest).toBe(true);
    expect(foldText(more.at(-1)!.text, true).at(-1)!.isRest).toBeUndefined();
  });

  /** Every fold, those in the rest too, down to the last. */
  const allFolds = (text: string, isRest = false): string[] =>
    foldText(text, isRest).flatMap((p) => (p.isRest ? allFolds(p.text, true) : p.fold === null ? [] : [p.fold]));

  it('counts the same in the rest: it goes on in the middle of a line, and keeps its last line break', () => {
    expect(allFolds(`a\n${lines(8)}\n`.repeat(100))).toEqual(Array<string>(100).fill('8 empty lines'));
    // Spaces after the words are the end of their line, not a line.
    expect(allFolds(`a  \n${lines(8)}\n`.repeat(50) + 'b')).toEqual(Array<string>(50).fill('8 empty lines'));
  });

  it.each([
    ['a gap', `a\n${lines(8)}\n`.repeat(41) + 'b\nc', 'The rest, 10 lines'],
    ['a long line', `${'x'.repeat(2_500)}\n`.repeat(41) + 'b\nc', 'The rest, 3 lines'],
    ['a gap in its last line', `a\n${lines(8)}\n`.repeat(40) + `b${'\u3000'.repeat(30)}c`, 'The rest, 31 characters'],
    ['a gap and one line more', `a\n${lines(8)}\n`.repeat(40) + `b${'\u3000'.repeat(30)}\nc`, 'The rest, 32 characters'],
  ])('says how much the rest is when it starts with %s', (_what, text, words) => {
    expect(foldText(text).at(-1)!.fold).toBe(words);
  });

  it.each([
    ['gaps in one line', `a${'\u00A0'.repeat(41)}`, /^The rest, [\d,]+ characters$/],
    ['short gaps', 'a \n\t b', null],
    ['ordinary spaces and one other', `${' '.repeat(255_999)}\u00A0`, '512,000 spaces in a row'],
    ['one endless gap', '\u00A0', '512,000 spaces in a row'],
  ])('is as quick with %s', (_what, piece, last) => {
    const text = piece.repeat(Math.floor(512_000 / piece.length));
    const started = performance.now();
    const parts = foldText(text);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(parts.length).toBeLessThan(100);
    if (last === null) expect(parts).toEqual([shown(text)]);
    else expect(parts.at(-1)!.fold).toMatch(last);
  });
});
