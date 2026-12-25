/**
 * Someone else's text, cut so that nothing in it is out of sight without a word. Hundreds of empty lines, a row of
 * spaces as wide as a page, or one line that goes on for pages, would push what comes after them past where anyone
 * looks. Each is folded away instead, and the fold says in words what is in it. Everything else is left exactly as
 * written.
 *
 * The number of parts has a limit too, so that text made to be folded everywhere can't fill a page with folds.
 */
export interface TextPart {
  text: string;
  /** What is folded away here, in words. Null for text that shows. */
  fold: string | null;
  /** This fold is all that was left after enough folds. `foldText(text, true)` cuts what is in it the same way. */
  isRest?: true;
}

/** More empty lines than this in a row are folded. */
const EMPTY_LINES_SHOWN = 4;
/**
 * So are spaces that take more room than this many, on one line or over several. Together with the empty lines they
 * stay shorter than the box they are read in, on a small phone too, where the widest ones can take a line for every 8.
 */
const SPACES_SHOWN = 24;
const WIDEST_IN_A_LINE = 15;
/** A longer line is folded after its start. */
const LINE_MAX = 2_000;
const LINE_START = 500;
const FOLDS_MAX = 40;

/** Whatever leaves a place on the page empty, in one browser or another. */
const BLANK = /[\s\u0B82\u2800\uFFF9-\uFFFB\p{Cc}\p{Default_Ignorable_Code_Point}]+/gu;

interface Fold {
  from: number;
  to: number;
  words: string;
}

const count = (n: number) => n.toLocaleString('en-US');

/**
 * The parts, in order. Put together they are the text again, but for its last line break. `isRest` is for what is in a
 * part that is the rest: it goes on in the middle of a line, and its last line break is gone already.
 */
export function foldText(text: string, isRest = false): TextPart[] {
  const whole = isRest ? text : text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const parts: TextPart[] = [];
  let at = 0;
  const add = (to: number, fold: string | null) => {
    if (to > at) parts.push({ text: whole.slice(at, to), fold });
    at = to;
  };
  let left = FOLDS_MAX;
  for (const { from, to, words } of foldsIn(whole, isRest)) {
    add(from, null);
    if (left === 0) {
      const rest = whole.slice(from);
      const [end = '', ...after] = rest.split('\n');
      // Nothing but the end of the line that shows isn't a line more.
      const lines = after.length + (end.replace(BLANK, '') === '' ? 0 : 1);
      const fold = lines < 2 ? `The rest, ${count(rest.length)} characters` : `The rest, ${count(lines)} lines`;
      return [...parts, { text: rest, fold, isRest: true }];
    }
    left -= 1;
    add(to, words);
  }
  add(whole.length, null);
  return parts.length === 0 ? [{ text: '', fold: null }] : parts;
}

function* foldsIn(text: string, isRest: boolean): Generator<Fold> {
  let at = 0;
  for (const gap of gapsIn(text, isRest)) {
    yield* longLinesIn(text, at, gap.from);
    yield gap;
    at = gap.to;
  }
  yield* longLinesIn(text, at, text.length);
}

function* gapsIn(text: string, isRest: boolean): Generator<Fold> {
  for (const { 0: blank, index: from } of text.matchAll(BLANK)) {
    const isLast = from + blank.length === text.length;
    const lastBreak = blank.lastIndexOf('\n');
    // The spaces before the next words belong to their line: they set it in.
    const setIn = lastBreak === -1 || isLast ? 0 : blank.length - lastBreak - 1;
    const before = blank.slice(0, blank.length - setIn);
    const gap = roomOf(blank.slice(before.length)) > SPACES_SHOWN ? blank : before;
    const breaks = gap.split('\n').length - 1;
    // Between two lines with words there is one break more than there are empty lines.
    const isFirst = from === 0 && !isRest;
    const emptyLines = breaks - 1 + (isFirst ? 1 : 0) + (isLast ? 1 : 0);
    const to = from + gap.length;
    if (emptyLines > EMPTY_LINES_SHOWN) yield { from, to, words: `${count(emptyLines)} empty lines` };
    else if (roomOf(gap) > SPACES_SHOWN) yield { from, to, words: `${count(gap.length - breaks)} spaces in a row` };
  }
}

/**
 * How much room a gap takes, in spaces, its line breaks aside. No browser goes on to the next line with ordinary spaces:
 * a row of them ends where its line does, however long it is. So it takes a line at most, and only when another kind of
 * space comes after it. A tab is as wide as a few.
 */
function roomOf(gap: string): number {
  let room = 0;
  for (const { 0: row, index } of gap.matchAll(/ +|\t+|[^ \t\n]+/g)) {
    const next = gap[index + row.length];
    if (row[0] !== ' ') room += row[0] === '\t' ? 2 * row.length : row.length;
    else if (next !== undefined && next !== '\n') room += Math.min(row.length, WIDEST_IN_A_LINE);
  }
  return room;
}

function* longLinesIn(text: string, from: number, to: number): Generator<Fold> {
  for (let start = from; start < to; ) {
    const lineBreak = text.indexOf('\n', start);
    const end = lineBreak === -1 || lineBreak > to ? to : lineBreak;
    // The line break goes with what it ends.
    const next = Math.min(end + 1, to);
    if (end - start > LINE_MAX) {
      const cut = wholeCharacters(text, start + LINE_START);
      yield { from: cut, to: next, words: `${count(end - cut)} more characters in this line` };
    }
    start = next;
  }
}

/** Up to `end`, or one less when that would cut a character in two. */
function wholeCharacters(text: string, end: number): number {
  const last = text.charCodeAt(end - 1);
  return last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}
