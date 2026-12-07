// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Markdown } from '../index.js';

// Markdown syntax can't put `target` or `rel` on a link (raw HTML stays text), but a parser plugin can: remark-rehype
// copies a link's `data.hProperties` onto the <a>. This file wraps remark-gfm in one that does, so the source's own
// attributes reach the link component, and pins that the safe ones are written after them and win.
vi.mock('remark-gfm', async (importOriginal) => {
  const real = (await importOriginal<typeof import('remark-gfm')>()).default;
  interface Node {
    type: string;
    data?: { hProperties?: Record<string, unknown> };
    children?: Node[];
  }
  function mark(node: Node) {
    if (node.type === 'link') {
      node.data = { ...node.data, hProperties: { target: '_self', rel: 'opener', title: 'from the source' } };
    }
    node.children?.forEach(mark);
  }
  function gfmThatSetsLinkAttributes(this: unknown, ...args: unknown[]) {
    (real as (...a: unknown[]) => void).apply(this, args);
    return (tree: Node) => mark(tree);
  }
  return { default: gfmThatSetsLinkAttributes };
});

afterEach(cleanup);

describe('Markdown: link attributes from the source', () => {
  it('cannot override target or rel', () => {
    const { container } = render(<Markdown text={'[a](https://x.test "t") <https://y.test> www.z.test'} />);
    const links = Array.from(container.querySelectorAll('a'));
    expect(links).toHaveLength(3);
    for (const a of links) {
      expect(a.getAttribute('target'), a.textContent!).toBe('_blank');
      expect(a.getAttribute('rel'), a.textContent!).toBe('noopener noreferrer');
      // The plugin's attributes did reach the link (it's the spread's order that keeps target and rel safe).
      expect(a.getAttribute('title'), a.textContent!).toBe('from the source');
    }
  });
});
