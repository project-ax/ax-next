/**
 * An agent's words without the links to files, which the chat doesn't show (`isFileDownloadLink`). For `Copy`.
 *
 * What goes is what the package's `Markdown` hides with `hideLink` (`packages/ui/src/internal/remark-hide-links.ts`):
 * such a link with its label, a reference whose definition is such a link, and a paragraph left with only its emoji.
 * That definition's own line goes too.
 *
 * NOTHING IS WRITTEN AGAIN. The parser the screen uses says where those stand, and they are cut out of the words, with
 * the spaces, lines and empty boxes (a list item, bold with nothing in it) they would leave. The rest stays letter for
 * letter. The words come from a model: they are only read here, and what comes out is text.
 *
 * The screen also reads GFM, which this parser alone doesn't. Three things of it matter here, each marked GFM below. The
 * cells of a table are words to this parser, and the same links are cut from them.
 */
import { fromMarkdown } from 'mdast-util-from-markdown';
import { isFileDownloadLink } from './file-download-links';

interface Point {
  line: number;
  column: number;
  offset?: number | undefined;
}
interface MarkdownNode {
  type: string;
  url?: string;
  identifier?: string;
  value?: string;
  children?: MarkdownNode[];
  position?: { start: Point; end: Point } | undefined;
  newStart?: Point;
}

/** Where a block starts once its own first parts are cut out. */
const startOf = (node: MarkdownNode): Point => node.newStart ?? node.position!.start;
const from = (node: MarkdownNode): number => startOf(node).offset!;
const BOXES = ['blockquote', 'list', 'listItem'];
/** In a quote the parser lets a list go on up to the next words, over the lines between. So the end of its last part counts. */
const to = (node: MarkdownNode): number => {
  const last = BOXES.includes(node.type) ? node.children!.at(-1) : undefined;
  return last === undefined ? node.position!.end.offset! : to(last);
};

const MAY_HOLD_ONE = /ax:\/\/artifact\/|\/api\/files/i;

// Every reply on the page is drawn again with each letter typed under it, so an answer is kept.
const answers = new Map<string, string>();
const ANSWERS_KEPT = 500;

export function withoutFileLinks(markdown: string): string {
  if (!MAY_HOLD_ONE.test(markdown)) return markdown;
  let answer = answers.get(markdown);
  if (answer === undefined) {
    if (answers.size >= ANSWERS_KEPT) answers.clear();
    answer = cutFileLinks(markdown);
    answers.set(markdown, answer);
  }
  return answer;
}

function cutFileLinks(source: string): string {
  // GFM: `[^1]: words` is a footnote, whose words the chat shows. Without its brackets it isn't taken for a definition.
  // No letter is added or lost, so every place is still the same.
  const tree = fromMarkdown(source.replace(/^([ \t>]*)\[\^(?=[^\]\n]+\]:)/gm, '$1^^')) as MarkdownNode;

  const addresses = new Map<string, string>();
  const pictures = new Set<string>();
  const collect = (node: MarkdownNode) => {
    const { type, identifier = '', url = '' } = node;
    // The first definition of a name counts.
    if (type === 'definition' && !addresses.has(identifier)) addresses.set(identifier, url);
    if (type === 'imageReference') pictures.add(identifier);
    node.children?.forEach(collect);
  };
  collect(tree);

  const cuts: [from: number, to: number][] = [];

  const isFileLink = ({ type, url, identifier = '' }: MarkdownNode): boolean =>
    isFileDownloadLink((type === 'link' ? url : type === 'linkReference' ? addresses.get(identifier) : undefined) ?? '');

  /** Cuts file links out of words. What went: `all` of them, so the whole has to go, `some`, or `none`. */
  function cutWords(node: MarkdownNode): 'all' | 'some' | 'none' {
    const all = node.children!;
    const went = all.map((child) => (isFileLink(child) ? 'all' : child.children !== undefined ? cutWords(child) : 'none'));
    const goes = went.map((what) => what === 'all');
    if (!goes.includes(true)) return went.includes('some') ? 'some' : 'none';
    // The spaces between two that go, go with them. At the edges the line breaks do too.
    const isBlank = all.map((child) => child.type === 'break' || (child.type === 'text' && child.value!.trim() === ''));
    for (const [start, end] of runsOf(goes.map((is, k) => is || isBlank[k]!))) {
      if (!goes.slice(start, end + 1).includes(true)) continue;
      const isEdge = start === 0 || end === all.length - 1;
      for (let k = start; k <= end; k++) goes[k] ||= isEdge || (goes[k - 1] === true && goes[k + 1] === true && !/\n/.test(source.slice(from(all[k]!), to(all[k]!))));
    }

    const [first, last] = [from(all[0]!), to(all[all.length - 1]!)];
    for (const [i, j] of runsOf(goes)) {
      let [a, b] = [from(all[i]!), to(all[j]!)];
      const [before, after] = [all[i - 1], all[j + 1]];
      // GFM: `~~` strikes words out. Around nothing it would be the fence of a block of code.
      if (before?.type === 'text' && after?.type === 'text' && before.value!.endsWith('~~') && after.value!.startsWith('~~')) {
        [a, b] = [a - 2, b + 2];
        before.value = before.value!.slice(0, -2);
        after.value = after.value!.slice(2);
      }
      cuts.push(widen(a, b, first, last));
    }
    node.children = all.filter((child, k) => !goes[k] && child.value !== '');
    return node.children.length === 0 ? 'all' : 'some';
  }

  /** What to cut for a run of `[a, b)` in words that go from `first` to `last`, so that it leaves no hole. */
  function widen(a: number, b: number, first: number, last: number): [number, number] {
    const isSpace = (at: number) => ' \t'.includes(source.charAt(at) || '-');
    let left = a;
    while (left > first && isSpace(left - 1)) left--;
    let right = b;
    while (right < last && isSpace(right)) right++;
    // A line starts with the marks of the quote and the indent of the list that the words are in.
    let margin = left;
    while (margin > first && (isSpace(margin - 1) || source[margin - 1] === '>')) margin--;
    const startsLine = margin > first && source[margin - 1] === '\n';
    // GFM: words are struck out after an odd number of `~~`.
    const isStruck = () => source.slice(first, a).split('~~').length % 2 === 0;
    const lineEnd = /^\\?\r?(?=\n)/.exec(source.slice(right, right + 3));

    // At the end of the words, or of those `~~` strikes out: nothing before it is left hanging.
    if (right === last || (source.startsWith('~~', b) && isStruck())) return [startsLine ? endOfLine(margin - 1, first) : left, right === last ? last : b];
    if (left === first || (source.startsWith('~~', a - 2) && isStruck())) {
      // A next line moves up into its place, without its margin.
      let next = lineEnd === null ? right : right + lineEnd[0].length + 1;
      if (lineEnd !== null || source[b - 1] === '\n') while (next < last && (isSpace(next) || source[next] === '>')) next++;
      return [a, next];
    }
    if (startsLine) {
      if (lineEnd === null) return [a, right];
      // Alone on its line. Of the two breaks around it one stays, and it's the one that shows.
      const lineBefore = endOfLine(margin - 1, first);
      const isHard = lineEnd[0].startsWith('\\') || right - b > 1;
      return isHard && source[lineBefore - 1] !== '\\' ? [lineBefore, b] : [margin - 1, right + lineEnd[0].length];
    }
    return lineEnd !== null || right > b ? [left, b] : [a, b];
  }

  /** The end of the line whose break stands at `at`, without spaces. */
  function endOfLine(at: number, first: number): number {
    while (at > first && ' \t\r'.includes(source[at - 1]!)) at--;
    return at;
  }

  /** The same for blocks: lists, quotes and the page itself. `item` is the line on which the list item around it starts. */
  function cutBlocks(node: MarkdownNode, item: number): boolean {
    const all = node.children!;
    const goes = all.map((child): boolean => {
      switch (child.type) {
        case 'definition':
          // A picture's words are shown, so its definition stays.
          return isFileDownloadLink(child.url ?? '') && !pictures.has(child.identifier ?? '');
        case 'paragraph':
          return cutParagraph(child, node.type === 'listItem' && child === all[0]);
        case 'heading':
          return cutWords(child) === 'all';
        case 'blockquote':
        case 'list':
        case 'listItem':
          return cutBlocks(child, child.type === 'listItem' ? child.position!.start.line : item);
        default:
          return false;
      }
    });
    if (all.length > 0 && !goes.includes(false)) return true;
    for (const [i, j] of runsOf(goes)) {
      const [a, b] = [from(all[i]!), to(all[j]!)];
      const [before, after] = [all[i - 1], all[j + 1]];
      if (after === undefined) cuts.push([to(before!), node === tree ? source.length : b]);
      else if (before === undefined && all[i]!.position!.start.line === item) {
        // Beside the mark of its list item: what follows moves up to the mark, with any indent it has beyond that.
        cuts.push([a, from(after) - Math.max(0, startOf(after).column - all[i]!.position!.start.column)]);
      } else if (before === undefined || node.type === 'list' || hasEmptyLine(to(before), a)) cuts.push([lineOf(a), lineOf(from(after))]);
      else if (hasEmptyLine(b, from(after))) cuts.push([lineOf(a), source.indexOf('\n', b) + 1]);
      // It alone kept the two apart, so its line stays, empty.
      else cuts.push([endOfLine(a, lineOf(a)), b]);
    }
    const { line, column } = node.position!.start;
    const start = startOf(all[goes.indexOf(false)] ?? node);
    // Its first lines are gone, so it starts further down. A list item doesn't: what's left moves up to its mark.
    if (line !== item && all[0]?.position!.start.line === line && start.line !== line) {
      node.newStart = { line: start.line, column, offset: lineOf(start.offset!) + column - 1 };
    }
    return false;
  }

  function cutParagraph(node: MarkdownNode, isItem: boolean): boolean {
    // Seen before anything is cut, as the screen sees it.
    const [first, ...others] = node.children!;
    // GFM: a task's box.
    const box = isItem && first?.type === 'text' ? /^\[[ \txX]\](?=\s|$)/.exec(first.value!) : null;
    const seen = box === null ? node.children! : [{ ...first!, value: first!.value!.slice(box[0].length) }, ...others];
    const isDecoration = seen.every(showsOnlyDecoration);
    const went = cutWords(node);
    return went === 'all' || (went === 'some' && isDecoration);
  }

  /** Whitespace, emoji, or bold ones, beside a link that goes. As in the package's rule. */
  function showsOnlyDecoration(node: MarkdownNode): boolean {
    if (node.type === 'text') return node.value!.replace(/[\s\p{Extended_Pictographic}\uFE0F\u200D]/gu, '') === '';
    return isFileLink(node) || ((node.type === 'emphasis' || node.type === 'strong') && node.children!.every(showsOnlyDecoration));
  }

  const lineOf = (at: number): number => source.lastIndexOf('\n', at - 1) + 1;
  const hasEmptyLine = (a: number, b: number): boolean => /\n[ \t>\r]*\n/.test(source.slice(a, b));

  if (cutBlocks(tree, 0)) return '';
  let rest = '';
  let at = 0;
  for (const [a, b] of cuts.sort((one, other) => one[0] - other[0])) {
    rest += source.slice(at, Math.max(at, a));
    at = Math.max(at, b);
  }
  return rest + source.slice(at);
}

/** The first and last place of each run of `true`. */
function runsOf(goes: readonly boolean[]): [number, number][] {
  const runs: [number, number][] = [];
  goes.forEach((is, i) => {
    if (!is) return;
    if (goes[i - 1] === true) runs[runs.length - 1]![1] = i;
    else runs.push([i, i]);
  });
  return runs;
}
