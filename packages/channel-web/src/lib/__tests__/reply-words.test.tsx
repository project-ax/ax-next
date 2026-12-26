/** The words `Copy` takes: what the chat shows of a reply, as the Markdown it was written in. */
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { Markdown } from '@project-ax/ui';
import { isFileDownloadLink } from '../file-download-links';
import { replyWords, type ReplyGroup } from '../reply-groups';

const FILE = 'ax://artifact/abc123';
const API = '/api/files?conversationId=c1&id=0123456789abcdef';
const L = `[Download](${FILE})`;

/** A reply of these stretches. The words are taken from nothing else. */
const wordsOf = (...stretches: string[]) =>
  replyWords({ parts: stretches.map((text, i) => ({ kind: 'text', turnId: `t${i}`, text })) } as unknown as ReplyGroup);

describe('a link to a file, which the chat hides', () => {
  it.each<[what: string, written: string, copied: string]>([
    ['between words', `Your poem is ready. ${L} Enjoy it.`, 'Your poem is ready. Enjoy it.'],
    ['before a full stop', `Your poem is ready ${L}.`, 'Your poem is ready.'],
    ['before other marks', `I made ${L}, and ${L}; look! Did you get ${L}? Here is ${L}!`, 'I made, and; look! Did you get? Here is!'],
    ['in brackets', `Your poem is ready (see ${L}).`, 'Your poem is ready (see).'],
    ['at the start of a line', `${L} Enjoy.`, 'Enjoy.'],
    ['at the end of a line', `Ready. ${L}\nEnjoy.`, 'Ready.\nEnjoy.'],
    ['at the end of a line that breaks', `Ready. ${L}  \nEnjoy.`, 'Ready.  \nEnjoy.'],
    ['with a line to itself', `Ready.\n${L}\nEnjoy.`, 'Ready.\nEnjoy.'],
    ['with a line to itself, in lines that end as on Windows', `Ready.\r\n${L}\r\n\r\nEnjoy.`, 'Ready.\r\n\r\nEnjoy.'],
    ['with a paragraph to itself', `Ready.\n\n${L}\n\nEnjoy.`, 'Ready.\n\nEnjoy.'],
    ['with a paragraph to itself and more room around it', `Ready.\n\n\n${L}\n\n\nEnjoy.`, 'Ready.\n\nEnjoy.'],
    ['with a paragraph to itself, first', `${L}\n\nEnjoy.`, 'Enjoy.'],
    ['with a paragraph to itself, last', `Ready.\n\n${L}\n`, 'Ready.'],
    ['after an emoji', `Ready.\n\n📎 ${L}\n\nEnjoy.`, 'Ready.\n\nEnjoy.'],
    ['after an emoji, all in bold', `Ready.\n\n**📎 ${L}**\n\nEnjoy.`, 'Ready.\n\nEnjoy.'],
    ['in a list, in an item of its own', `- one\n- ${L}\n- two`, '- one\n- two'],
    ['in a list, in an item of its own after an emoji', `1. one\n2. 📎 ${L}\n\nEnjoy.`, '1. one\n\nEnjoy.'],
    ['in a list, alone in other marks', `Ready.\n\n+ _🖼️ ~~${L}~~_\n\nEnjoy.`, 'Ready.\n\nEnjoy.'],
    ['in a list, in every item', `Files:\n\n- [a](${FILE})\n- [b](${FILE})\n\nEnjoy.`, 'Files:\n\nEnjoy.'],
    ['in a list, in an item with words', `1. Poem ${L}\n2. two`, '1. Poem\n2. two'],
    ['in a task', `- [ ] ${L}\n- [x] Read it`, '- [x] Read it'],
    ['two in a row', `Files: [a.pdf](${FILE}) [b.pdf](${FILE}) done.`, 'Files: done.'],
    ['two in a row, first', `[a.pdf](${FILE}) [b.pdf](${FILE}) Enjoy.`, 'Enjoy.'],
    ['two in a row, on lines of their own', `Files:\n[a.pdf](${FILE})\n[b.pdf](${FILE})\nDone.`, 'Files:\nDone.'],
    ['two in a row, in paragraphs of their own', `Files:\n\n[a.pdf](${FILE})\n\n[b.pdf](${FILE})\n\nDone.`, 'Files:\n\nDone.'],
    ['by reference, with its definition', `Ready. [Download][poem] Enjoy.\n\n[poem]: ${FILE}\n\nBye.`, 'Ready. Enjoy.\n\nBye.'],
    ['by reference, after an emoji', `Ready.\n\n📄 [Download reference][poem]\n\n[poem]: ${FILE}`, 'Ready.'],
    ['in bold, in a sentence', `I made **${L}** for you.`, 'I made for you.'],
    ['at the end of bold words', `**Your poem: ${L}** Enjoy.`, '**Your poem:** Enjoy.'],
    ['in a heading of its own', `Ready.\n\n## ${L}\n\nEnjoy.`, 'Ready.\n\nEnjoy.'],
    ['in a quote', `> Ready. ${L} Enjoy.\n>\n> ${L}\n>\n> Bye.`, '> Ready. Enjoy.\n>\n> Bye.'],
    ['from the files route, with a title', `Ready. [Download via API](${API} "The poem") Enjoy.`, 'Ready. Enjoy.'],
    ['with its address escaped', 'Ready. [Download](ax:\\/\\/artifact/1) Enjoy.', 'Ready. Enjoy.'],
    ['in capitals, in angle brackets', 'Ready. <AX://ARTIFACT/1> Enjoy.', 'Ready. Enjoy.'],
  ])('goes: %s', (_what, written, copied) => {
    expect(wordsOf(written)).toBe(copied);
  });

  it('goes by the first definition of a name, as in the chat', () => {
    expect(wordsOf(`a [x][n] b\n\n> [n]: ${FILE}\n\n[n]: https://example.com`)).toBe('a b\n\n[n]: https://example.com');
    expect(wordsOf(`a [x][n] b\n\n> [n]: https://example.com\n\n[n]: ${FILE}`)).toBe('a [x][n] b\n\n> [n]: https://example.com');
  });
});

describe('everything else', () => {
  it.each([
    ['a link in code', `\`${L}\``],
    ['a link in a block of code', `\`\`\`md\n${L}  \n\n\n[poem]: ${FILE}\n\`\`\``],
    ['a link in indented code', `Like so:\n\n    ${L}`],
    ['a link that breaks off', 'Your poem is ready. [Download poem.pdf](ax://artifact/abc'],
    ['a link that breaks off before its address', 'See ax://artifact/abc123 or [Download poem.pdf]('],
    ['the address as words', `It is at ${FILE}, and at ${API}.`],
    ['another path, and another site', '[a](/api/filesystem) [b](https://example.com/api/files) [c](https://example.com/?u=ax://artifact/1)'],
    ['HTML, which the chat shows as written', `<a href="${FILE}">Download</a>`],
    ['a reference to nothing', `[Download reference][poem] ${FILE}`],
  ])('stays letter for letter: %s', (_what, written) => {
    expect(wordsOf(written)).toBe(written);
  });

  it('stays letter for letter beside a link that goes', () => {
    const odd = '*  odd   list*\n\n\n+ a\n+   b  \n\n***\n\nA\tB &amp; C \\* D ****\n\n📎\n\n~~~js\nx\n~~~\n\n1) one\n1) two';
    expect(wordsOf(`${odd}\n\n${L}`)).toBe(odd);
    expect(wordsOf(`${L}\n\n${odd}`)).toBe(odd);
  });
});

describe('a whole reply', () => {
  it('is nothing when it is only such a link, so there is nothing to copy', () => {
    expect(wordsOf(L)).toBe('');
    expect(wordsOf(`📎 [Download][poem]\n\n[poem]: ${FILE}\n`)).toBe('');
    expect(wordsOf(`> - **${L}**\n>\n`)).toBe('');
  });

  it('has no gap where a stretch was only such a link', () => {
    expect(wordsOf('Let me write it.', L, 'Done.')).toBe('Let me write it.\n\nDone.');
  });

  it('is taken stretch by stretch, as it is drawn: a definition doesn’t reach into another', () => {
    expect(wordsOf('[Download reference][poem]', `[poem]: ${FILE}`)).toBe('[Download reference][poem]');
  });

  it('can be a link in thousands of quotes in each other', () => {
    expect(wordsOf(`${'> '.repeat(5_000)}${L} deep`)).toMatch(/^[> ]+deep$/);
  });
});

/** The words in a drawing: no spaces, no marks, no emoji. */
function wordsIn(text: string, hideLink?: (url: string) => boolean): string {
  const { container, unmount } = render(<Markdown text={text} {...(hideLink && { hideLink })} />);
  const words = container.textContent!.replace(/[\s\p{Extended_Pictographic}\uFE0F\u200D*_~`#>|+\-=\\]/gu, '');
  unmount();
  return words;
}
/** A picture's is not a link's. */
const addressesIn = (text: string) => text.replace(/!\[\w*\]\([^)]*\)/g, '').match(/ax:\/\/artifact\/|\/api\/files/gi)?.length ?? 0;

describe('the copy and the screen', () => {
  // A mark, a space or an empty line may be left over in these. No word may be lost, and no link may stay.
  it.each([
    `Your poem is ready. ${L} Enjoy it.\n\n📄 [Download reference][poem]\n\n[poem]: ${FILE}\n\n[Download via API](${API})\n\n[Read more](https://example.com/poetry)\n\n\`[Download example](ax://artifact/example)\``,
    `# Files\n${L}\n## Next\n\n- one ${L}\n- ${L}\n- **two** ${L}, and ${L} three\n\n${L}\n\nBye.`,
    `> **Note** ${L}\n>\n> ${L}\n>\n> - a\n> - ${L}\n>\n> b`,
    `| Poem | File |\n| :-- | --: |\n| Ode | ${L} |\n| ${L} | **b** ${L} |\n| Elegy | 📎 ${L} |\n\nafter`,
    `1. ${L}\n2. two\n\n   ${L}\n\n   more\n3. three\n   ${L}`,
    `- [ ] ${L}\n- [x] Read ${L}\n- ${L}\n\n  after`,
    `~~${L}~~ and ~~old ${L}~~ and ~~${L} old~~`,
    `Note[^1] and [^b].\n\n[^1]: [Poem](${FILE})\n\n[^b]: See ${L} there.`,
    `Note[^1]. ${L}\n\n[^1]: ${FILE}`,
    `**${L}**: a *poem ${L}* and _${L} more_ ${L}`,
    `a  \n${L}  \nb\\\n${L}\\\nc\n${L}\n\nd  \n${L}`,
    `Setext ${L}\n===\n\n${L}\n---\n\nend`,
    `${L}\n\n    code ${L}\n\n\`\`\`\n${L}\n\`\`\`\n\n${L}`,
    `- ${L}\n\n  > ${L}\n  >\n  > quoted\n\n- - ${L}\n  - deep`,
    `[![alt](${FILE})](https://example.com) and [\`code\` and **bold**](${FILE}) and [![alt](https://example.com/a.png)](${FILE}) here`,
    `*** \n${L}\n***\n\n<b>${L}</b> &amp; \\[x](${FILE})`,
    // What made-up replies have broken before.
    `~~${L} ${L}~~ Gone.\n\nYes.`,
    `~~${L}~~ Gone.\n\nYes.`,
    `**${L} ~~old~~** and **bold**${L} **bold**`,
    `One\n# ${L}\nTwo`,
    `- ${L}\n    - a\n    - b\n- one\n  - ${L}\n- two`,
    `1. 📎 ${L}\n\n   1. ${L}\n   2. Read it.`,
    `> - one\n> - - ${L}\n>\n> > two`,
    `> - one\n> - > ${L}\n> * two`,
    `> - ${L}  \n>   Read it.\n> - ${L}\n>   ${L}\n>   Read it.`,
    `Ready. ${L}\n${L} Enjoy.\n${L}  \n**${L}**\\\nBye.`,
    `Ready.\n\n📎  \n${L}\n\n🎉\n\n${L}`,
  ])('have the same words: %#', (written) => {
    const copied = wordsOf(written);
    const shown = wordsIn(written, isFileDownloadLink);
    expect(copied).not.toBe(written);
    // Drawn with nothing hidden, so a link left in the copy would show its label.
    expect(wordsIn(copied)).toBe(shown);
    expect(addressesIn(copied)).toBe(addressesIn(shown));
  });
});
