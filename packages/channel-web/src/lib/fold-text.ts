/**
 * Someone else's text, cut so that nothing in it is out of sight without a word. Hundreds of empty lines, or one line
 * that goes on for pages, would push what comes after them past where anyone looks. Each is folded away instead, and
 * the fold says in words what is in it. Everything else is left exactly as written.
 *
 * The number of parts has a limit too, so that text made to be folded everywhere can't fill a page with folds.
 */
export interface TextPart {
  text: string;
  /** What is folded away here, in words. Null for text that shows. */
  fold: string | null;
}

/** More empty lines than this in a row are folded. */
const EMPTY_LINES_SHOWN = 4;
/** A longer line is folded after its start. */
const LINE_MAX = 2_000;
const LINE_START = 500;
const FOLDS_MAX = 40;

const count = (n: number) => n.toLocaleString('en-US');

export function foldText(text: string): TextPart[] {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
  const parts: TextPart[] = [];
  let plain: string[] = [];
  const fold = (hidden: string, words: string) => {
    if (plain.length > 0) parts.push({ text: plain.join('\n'), fold: null });
    plain = [];
    parts.push({ text: hidden, fold: words });
  };

  let folds = 0;
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    let next = i;
    while (next < lines.length && lines[next]!.trim() === '') next += 1;
    const empty = next - i;
    if (empty > EMPTY_LINES_SHOWN || line.length > LINE_MAX) {
      folds += 1;
      if (folds > FOLDS_MAX) {
        fold(lines.slice(i).join('\n'), `The rest, ${count(lines.length - i)} lines`);
        return parts;
      }
    }
    if (empty > EMPTY_LINES_SHOWN) {
      fold(lines.slice(i, next).join('\n'), `${count(empty)} empty lines`);
      i = next;
      continue;
    }
    if (line.length > LINE_MAX) {
      const start = wholeCharacters(line, LINE_START);
      plain.push(line.slice(0, start));
      fold(line.slice(start), `${count(line.length - start)} more characters in this line`);
    } else {
      plain.push(line);
    }
    i += 1;
  }
  if (plain.length > 0) parts.push({ text: plain.join('\n'), fold: null });
  return parts;
}

/** Up to `end`, or one less when that would cut a character in two. */
function wholeCharacters(line: string, end: number): number {
  const last = line.charCodeAt(end - 1);
  return last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}
