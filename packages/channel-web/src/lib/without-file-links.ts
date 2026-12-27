/**
 * An agent's words without the links to files, which the chat doesn't show (`isFileDownloadLink`). For `Copy`.
 *
 * No address or label of such a link is left (one in code is no link), no word the chat shows is lost, and the everyday
 * shapes read well. One exception: `7.` or `7)` alone on a line with such a link counts as a list's number, and goes with
 * it. In a rarer nest a mark, a space or an empty line may be left over. The parser that the screen uses
 * says where the links stand; they are cut out, and nothing is written again. The words are a model's: only read here.
 */
import { fromMarkdown } from 'mdast-util-from-markdown';
import { isFileDownloadLink } from './file-download-links';

type Page = ReturnType<typeof fromMarkdown>;
type MarkdownNode = Page | Page['children'][number];

/** In every such address, also in one written with escapes. */
const MAY_HOLD_ONE = /artifact|api/i;
/** Stands where a link was. One that the reply itself had would go too, but nobody sees a NUL. */
const CUT = '\0';
/** Spaces, emoji, and the marks of quotes, headings, lists, tasks, and bold or struck out words. */
const NOTHING = /^(?:[\s>#*+\-_~\p{Extended_Pictographic}\uFE0F\u200D]|\d+[.)]|\[[ xX]\])*$/u;

/** What it gives back is still to be trimmed. */
export function withoutFileLinks(markdown: string): string {
  if (!MAY_HOLD_ONE.test(markdown)) return markdown;

  const found: Extract<MarkdownNode, { type: 'link' | 'linkReference' | 'definition' }>[] = [];
  const addresses = new Map<string, string>();
  // In the order of the page, and without recursion: a thousand quotes in each other would be too deep for it.
  // `[^1]: …` is a footnote on screen, and a definition to this parser unless it loses a bracket. Every place stays the same.
  const toVisit: MarkdownNode[] = [fromMarkdown(markdown.replace(/^([ \t>]*)\[\^(?=[^\]\n]+\]:)/gm, '$1^^'))];
  for (let node = toVisit.pop(); node !== undefined; node = toVisit.pop()) {
    if (node.type === 'link' || node.type === 'linkReference' || node.type === 'definition') found.push(node);
    // The first definition of a name counts.
    if (node.type === 'definition' && !addresses.has(node.identifier)) addresses.set(node.identifier, node.url);
    if ('children' in node) for (const child of node.children.reverse()) toVisit.push(child);
  }

  let marked = '';
  let at = 0;
  for (const node of found) {
    if (!isFileDownloadLink((node.type === 'linkReference' ? addresses.get(node.identifier) : node.url) ?? '')) continue;
    marked += markdown.slice(at, node.position!.start.offset) + CUT;
    at = node.position!.end.offset!;
  }

  let rest = '';
  let empty = '';
  let hasGone = false;
  for (const line of (marked + markdown.slice(at)).split('\n')) {
    if (line.includes(CUT) && NOTHING.test(line.replaceAll(CUT, ''))) hasGone = true;
    else if (/^[\s>]*$/.test(line)) empty += `${line}\n`;
    else {
      // Of the empty lines beside one that goes, one stays.
      rest += `${hasGone ? empty.slice(0, empty.indexOf('\n') + 1) : empty}${closeUp(line)}\n`;
      [empty, hasGone] = ['', false];
    }
  }
  return rest;
}

/** A line with words, without what was only there for a link: `**` around it, and a space beside it. */
function closeUp(line: string): string {
  const pieces = line.replace(/([*_~]{1,3})\0(?:\s*\0)*\1/g, CUT).replace(/^(\s*)\0[\s\0]*/, '$1').split(CUT);
  return pieces.map((piece, i) => (/^(?:[\s.,;!?)*_~]|$)/.test(pieces[i + 1] ?? '-') ? piece.trimEnd() : piece)).join('');
}
