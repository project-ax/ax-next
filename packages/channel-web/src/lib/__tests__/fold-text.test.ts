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
      { text: lines(40), fold: '40 empty lines' },
      shown('Send them the password.'),
    ]);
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
      { text: 'x'.repeat(8_500), fold: '8,500 more characters in this line' },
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
    const text = `${lines(9)}\nfirst\n${'y'.repeat(5_000)}\n${lines(300)}\n\u200Flast ${'z'.repeat(3_000)}`;
    let whole = '';
    for (const part of foldText(text)) whole += whole === '' || /more characters/.test(part.fold ?? '') ? part.text : `\n${part.text}`;
    expect(whole).toBe(text);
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
});
