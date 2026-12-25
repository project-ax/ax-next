/** The words `Copy` takes: what the chat shows of a reply, as the Markdown it was written in. */
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { Markdown } from '@project-ax/ui';
import * as parser from 'mdast-util-from-markdown';
import { isFileDownloadLink } from '../file-download-links';
import { replyWords, type ReplyGroup } from '../reply-groups';

vi.mock('mdast-util-from-markdown', async (original) => {
  const actual = await original<typeof parser>();
  return { ...actual, fromMarkdown: vi.fn(actual.fromMarkdown) };
});

const FILE = 'ax://artifact/abc123';
const API = '/api/files?conversationId=c1&id=0123456789abcdef';

/** A reply of these stretches. The words are taken from nothing else. */
const wordsOf = (...stretches: string[]) =>
  replyWords({ parts: stretches.map((text, i) => ({ kind: 'text', turnId: `t${i}`, text })) } as unknown as ReplyGroup);

describe('a link to a file, which the chat hides', () => {
  it.each<[what: string, written: string, copied: string]>([
    ['between words, leaving one space', `Your poem is ready. [Download poem.pdf](${FILE}) Enjoy it.`, 'Your poem is ready. Enjoy it.'],
    ['at the end of a line', `Ready. [Download](${FILE})\nEnjoy.`, 'Ready.\nEnjoy.'],
    ['at the end of a line that breaks', `Ready. [Download](${FILE})  \nEnjoy.`, 'Ready.  \nEnjoy.'],
    ['at the start of a line', `[Download](${FILE}) Enjoy.`, 'Enjoy.'],
    ['with a line to itself', `Ready.\n[Download](${FILE})\nEnjoy.`, 'Ready.\nEnjoy.'],
    ['with the first line to itself', `[Download](${FILE})\nEnjoy.`, 'Enjoy.'],
    ['with the last line to itself, after a break', `Ready.  \n[Download](${FILE})\n\nEnjoy.`, 'Ready.\n\nEnjoy.'],
    ['after a backslash break', `Ready.\\\n[Download](${FILE})\n\nEnjoy.`, 'Ready.\n\nEnjoy.'],
    ['on a line of its own, whose break shows', `Ready.\n[Download](${FILE})  \nEnjoy.`, 'Ready.  \nEnjoy.'],
    ['on a line of its own between two breaks', `Ready.\\\n[Download](${FILE})\\\nEnjoy.`, 'Ready.\\\nEnjoy.'],
    ['at the end of one line and the start of the next', `Ready. [a.pdf](${FILE})\n[b.pdf](${FILE}) Enjoy.`, 'Ready.\nEnjoy.'],
    ['with a paragraph to itself', `Ready.\n\n[Download](${FILE})\n\nEnjoy.`, 'Ready.\n\nEnjoy.'],
    ['with the last line to itself, in lines that end as on Windows', `Ready.\r\n[Download](${FILE})\r\n\r\nEnjoy.`, 'Ready.\r\n\r\nEnjoy.'],
    ['with a paragraph to itself, first', `[Download](${FILE})\n\nEnjoy.`, 'Enjoy.'],
    ['with a paragraph to itself, last', `Ready.\n\n[Download](${FILE})\n`, 'Ready.'],
    ['with an emoji of its own', `Ready.\n\n📎 [Download](${FILE})\n\nEnjoy.`, 'Ready.\n\nEnjoy.'],
    ['with an emoji in bold', `Ready.\n\n**📎 [Download](${FILE})**`, 'Ready.'],
    ['touching the words', `(see[the file](${FILE}))`, '(see)'],
    ['from the files route', `Here: [Download via API](${API})`, 'Here:'],
    ['in capitals', '[Download](AX://ARTIFACT/1) Enjoy.', 'Enjoy.'],
    ['in angle brackets', `Ready. <${FILE}> Enjoy.`, 'Ready. Enjoy.'],
    ['with a title', `Ready. [Download](${FILE} "The poem") Enjoy.`, 'Ready. Enjoy.'],
    ['two in a row', `Files: [a.pdf](${FILE}) [b.pdf](${FILE}) done.`, 'Files: done.'],
    ['two in a row, on lines of their own', `Files:\n[a.pdf](${FILE})\n[b.pdf](${FILE})\nDone.`, 'Files:\nDone.'],
    ['two paragraphs in a row', `Files:\n\n[a.pdf](${FILE})\n\n[b.pdf](${FILE})\n\nDone.`, 'Files:\n\nDone.'],
    ['in bold', `Ready: **[Download](${FILE})** Enjoy.`, 'Ready: Enjoy.'],
    ['at the end of bold words', `**Ready [Download](${FILE})** now`, '**Ready** now'],
    ['at the start of bold words', `Now **[Download](${FILE}) ready**`, 'Now **ready**'],
    ['struck out', `~~[old.pdf](${FILE})~~ Gone.\n\nYes.`, 'Gone.\n\nYes.'],
    ['two, struck out', `~~[a.pdf](${FILE}) [b.pdf](${FILE})~~ Gone.`, 'Gone.'],
    ['at the end of struck out words', `~~Old [old.pdf](${FILE})~~ Gone.`, '~~Old~~ Gone.'],
    ['before struck out words in bold', `**[old.pdf](${FILE}) ~~old~~**`, '**~~old~~**'],
    ['at the start of struck out words', `So ~~[old.pdf](${FILE}) old~~`, 'So ~~old~~'],
    ['in a heading of its own', `Ready.\n\n## [Download](${FILE})\n\nEnjoy.`, 'Ready.\n\nEnjoy.'],
    ['in a heading with words', `## The poem [Download](${FILE})\n\nEnjoy.`, '## The poem\n\nEnjoy.'],
    ['in a heading that alone keeps two paragraphs apart', `One\n# [x](${FILE})\nTwo`, 'One\n\nTwo'],
    ['in a list, in an item of its own', `- one\n- [Download](${FILE})\n- two`, '- one\n- two'],
    ['in the first item', `- [Download](${FILE})\n- two`, '- two'],
    ['in the last item', `- one\n- 📎 [Download](${FILE})\n\nEnjoy.`, '- one\n\nEnjoy.'],
    ['in an item with words', `1. Poem [Download](${FILE})\n2. two`, '1. Poem\n2. two'],
    ['in every item', `Files:\n\n- [a](${FILE})\n- [b](${FILE})\n\nEnjoy.`, 'Files:\n\nEnjoy.'],
    ['in a task', `- [ ] [Download](${FILE})\n- [x] Read it`, '- [x] Read it'],
    ['in an item that goes on', `- [Download](${FILE})\n\n  Read it.\n- two`, '- Read it.\n- two'],
    ['in an item with a list in it', `- [Download](${FILE})\n    - a\n    - b`, '-   - a\n    - b'],
    ['in an item in an item', `- one\n  - [Download](${FILE})\n- two`, '- one\n- two'],
    ['in a quote', `> Ready. [Download](${FILE}) Enjoy.`, '> Ready. Enjoy.'],
    ['in a quote, on a line of its own', `> Ready.\n> [Download](${FILE})\n> Enjoy.`, '> Ready.\n> Enjoy.'],
    ['in a quote, in a paragraph of its own', `> Ready.\n>\n> [Download](${FILE})\n>\n> Enjoy.`, '> Ready.\n>\n> Enjoy.'],
    ['in a quote in an item, first', `- [a](${FILE})\n\n  > ## [b](${FILE})\n  >\n  > Read it.`, '- > Read it.'],
    ['in the first item of a list in an item', `1. 📎 [a](${FILE})\n\n   1. [b](${FILE})\n   2. Read it.`, '1. 2. Read it.'],
    ['in the last item of a list in a quote', `> - one\n> - - [Download](${FILE})\n>\n> > two`, '> - one\n>\n> > two'],
    ['in a quote that is the last item of a list in a quote', `> - one\n> - > [Download](${FILE})\n> * two`, '> - one\n> * two'],
    ['on the first line of an item in a quote, with a break', `> - [Download](${FILE})  \n>   Read it.`, '> - Read it.'],
    ['on the first lines of an item in a quote', `> - [a](${FILE})\n>   [b](${FILE})\n>   Read it.`, '> - Read it.'],
    ['in a quote of its own', `Ready.\n\n> [Download](${FILE})\n\nEnjoy.`, 'Ready.\n\nEnjoy.'],
    ['in a table row', `| Poem | File |\n| --- | --- |\n| Ode | [Download](${FILE}) |\n| Elegy | none |`, '| Poem | File |\n| --- | --- |\n| Ode | |\n| Elegy | none |'],
    ['by reference, with its definition', `Ready. [Download][poem] Enjoy.\n\n[poem]: ${FILE}\n\nBye.`, 'Ready. Enjoy.\n\nBye.'],
    ['by reference, an emoji before it', `Ready.\n\n📄 [Download reference][poem]\n\n[poem]: ${FILE}`, 'Ready.'],
    ['by a short reference', `[Poem] and [poem][] here.\n\n[poem]: ${FILE}`, 'and here.'],
    ['in a footnote', `See the note[^1].\n\n[^1]: [Poem](${FILE})`, 'See the note[^1].\n\n[^1]:'],
  ])('%s', (_what, written, copied) => {
    expect(wordsOf(written)).toBe(copied);
  });
});

describe('everything else', () => {
  it.each([
    ['a link in code', `\`[Download](${FILE})\``],
    ['a link in a block of code', `\`\`\`md\n[Download](${FILE})  \n\n\n[poem]: ${FILE}\n\`\`\``],
    ['a link in indented code', `Like so:\n\n    [Download](${FILE})`],
    ['a link that breaks off', 'Your poem is ready. [Download poem.pdf](ax://artifact/abc'],
    ['a link that breaks off before its address', 'See ax://artifact/abc123 or [Download poem.pdf]('],
    ['the address as words', `It is at ${FILE}, and at ${API}.`],
    ['emoji on two lines, beside no link', `📎  \n📎 \`${FILE}\``],
    ['another path, and another site', '[a](/api/filesystem) [b](https://example.com/api/files) [c](https://example.com/?u=ax://artifact/1)'],
    ['a picture, whose words the chat shows', `![A map](${FILE}) and ![one more][map]\n\n[map]: ${FILE}`],
    ['HTML, which the chat shows as written', `<a href="${FILE}">Download</a>`],
    ['a reference to nothing', `[Download reference][poem] ${FILE}`],
    ['a footnote that is an address', `Note[^1].\n\n[^1]: ${FILE}`],
  ])('stays letter for letter: %s', (_what, written) => {
    expect(wordsOf(written)).toBe(written);
  });

  it('stays letter for letter beside a link that goes', () => {
    const odd = '*  odd   list*\n\n\n+ a\n+   b  \n\n***\n\nA\tB &amp; C \\* D\n\n~~~js\nx\n~~~\n\n1) one\n1) two';
    expect(wordsOf(`${odd}\n\n[Download](${FILE})`)).toBe(odd);
    expect(wordsOf(`[Download](${FILE})\n\n${odd}`)).toBe(odd);
  });

  it('keeps an emoji that the chat keeps', () => {
    // With a break in it the chat doesn't take the paragraph for a link's decoration.
    expect(wordsOf(`Ready.\n\n📎  \n[Download](${FILE})`)).toBe('Ready.\n\n📎');
    // Nor one that no link stood in.
    expect(wordsOf(`Ready.\n\n🎉\n\n[Download](${FILE})`)).toBe('Ready.\n\n🎉');
  });

  it('keeps the other links, and their definitions', () => {
    expect(wordsOf(`[Read more][more] or [Download][poem].\n\n[more]: https://example.com\n[poem]: ${FILE}`)).toBe(
      '[Read more][more] or .\n\n[more]: https://example.com',
    );
  });

  it('goes by the first definition of a name, as the chat does', () => {
    expect(wordsOf(`a [x][n] b\n\n[n]: ${FILE}\n[n]: https://example.com`)).toBe('a b\n\n[n]: https://example.com');
    expect(wordsOf(`a [x][n] b\n\n[n]: https://example.com\n[n]: ${FILE}`)).toBe('a [x][n] b\n\n[n]: https://example.com');
  });
});

describe('a whole reply', () => {
  it('is nothing when it is only such a link, so there is nothing to copy', () => {
    expect(wordsOf(`[Download poem.pdf](${FILE})`)).toBe('');
    expect(wordsOf(`📎 [Download][poem]\n\n[poem]: ${FILE}\n`)).toBe('');
    expect(wordsOf(`> - **[Download](${FILE})**`)).toBe('');
  });

  it('has no gap where a stretch was only such a link', () => {
    expect(wordsOf('Let me write it.', `[Download](${FILE})`, 'Done.')).toBe('Let me write it.\n\nDone.');
  });

  it('is drawn stretch by stretch, so a definition doesn’t reach into another', () => {
    // On screen the first is words in brackets and the second is nothing.
    expect(wordsOf('[Download reference][poem]', `[poem]: ${FILE}`)).toBe('[Download reference][poem]');
  });

  it('is parsed only when it can hold such a link, and once however often it is drawn', () => {
    const parse = vi.mocked(parser.fromMarkdown).mockClear();
    wordsOf('[Read more](https://example.com) about `ax:`');
    expect(parse).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) wordsOf(`Only once. [Download](${FILE})`, 'Done.');
    expect(parse).toHaveBeenCalledTimes(1);
  });
});

/** What a reader sees: tags and words, without the empty boxes a hidden link leaves and without spaces nobody sees. */
function drawn(text: string): string {
  const { container, unmount } = render(<Markdown text={text} hideLink={isFileDownloadLink} />);
  const outline = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\s+/g, ' ');
    const el = node as Element;
    const inner = [...el.childNodes].map(outline).join('').replace(/ {2,}/g, ' ').replace(/(?:<br> ?)+/g, '<br>').replace(/^(?: |<br>)+|(?: |<br>)+$/g, '');
    const tag = el.tagName.toLowerCase();
    if (tag === 'br' || tag === 'hr') return `<${tag}>`;
    if (tag === 'input') return (el as HTMLInputElement).checked ? '[x]' : '[ ]';
    if (tag === 'td' || tag === 'th') return `<${tag}>${inner}</${tag}>`;
    if (inner === '' || inner === '[ ]' || inner === '[x]') return '';
    // Whether a list stands loose or tight is only its spacing.
    if (tag === 'p' && el.parentElement?.tagName === 'LI') return inner;
    return `<${tag}${tag === 'a' ? ` ${el.getAttribute('href')}` : ''}>${inner}</${tag}>`;
  };
  const seen = [...container.childNodes].map(outline).join('');
  unmount();
  return seen;
}

describe('the copy and the screen', () => {
  const L = `[Download](${FILE})`;
  it.each([
    `Your poem is ready. ${L} Enjoy it.\n\n📄 [Download reference][poem]\n\n[poem]: ${FILE}\n\n[Download via API](${API})\n\n[Read more](https://example.com/poetry)\n\n\`[Download example](ax://artifact/example)\``,
    `# Files\n${L}\n## Next\n\n- one ${L}\n- ${L}\n- **two** ${L}, and ${L} three\n\n${L}\n\nBye.`,
    `> **Note** ${L}\n>\n> ${L}\n>\n> - a\n> - ${L}\n>\n> b`,
    `| Poem | File |\n| :-- | --: |\n| Ode | ${L} |\n| ${L} | **b** ${L} |\n| Elegy | 📎 ${L} |\n\nafter`,
    `1. ${L}\n2. two\n\n   ${L}\n\n   more\n3. three\n   ${L}`,
    `- [ ] ${L}\n- [x] Read ${L}\n- ${L}\n\n  after`,
    `~~${L}~~ and ~~old ${L}~~ and ~~${L} old~~`,
    `Note[^1] and [^b].\n\n[^1]: [Poem](${FILE})\n\n[^b]: See ${L} there.`,
    `**${L}**: a *poem ${L}* and _${L} more_ ${L}`,
    `a  \n${L}  \nb\\\n${L}\\\nc\n${L}\n\nd  \n${L}`,
    `Setext ${L}\n===\n\n${L}\n---\n\nend`,
    `${L}\n\n    code ${L}\n\n\`\`\`\n${L}\n\`\`\`\n\n${L}`,
    `- ${L}\n\n  > ${L}\n  >\n  > quoted\n\n- - ${L}\n  - deep`,
    `[![alt](${FILE})](https://example.com) and [\`code\` and **bold**](${FILE}) and [![alt](https://example.com/a.png)](${FILE}) here`,
    `*** \n${L}\n***\n\n<b>${L}</b> &amp; \\[x](${FILE})`,
  ])('show the same: %#', (written) => {
    const copied = wordsOf(written);
    expect(drawn(copied)).toBe(drawn(written));
    expect(copied).not.toBe(written);
    // No hole: nowhere two empty lines together, nor a space at the end of a line that had none.
    expect(copied).not.toMatch(/\n[ \t>]*\n[ \t>]*\n/);
    expect(copied.split('\n').filter((line) => /\S[ \t]+$/.test(line)).every((line) => written.includes(`${line}\n`) || line.endsWith('  '))).toBe(true);
  });
});
