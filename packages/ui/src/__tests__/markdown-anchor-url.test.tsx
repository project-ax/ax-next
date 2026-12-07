// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { createElement, type ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Markdown } from '../index.js';

// react-markdown runs every href through Markdown's urlTransform, but which attributes count as URLs comes from a
// transitive package (html-url-attributes) on a caret range. This file wraps react-markdown so its urlTransform passes
// everything through, as it would if that list ever stopped naming href, and pins that the link component still blanks
// an unsafe one on its own.
vi.mock('react-markdown', async (importOriginal) => {
  const real = await importOriginal<typeof import('react-markdown')>();
  function MarkdownWithoutUrlPolicy(props: ComponentProps<typeof real.default>) {
    return createElement(real.default, { ...props, urlTransform: (url: string) => url });
  }
  return { ...real, default: MarkdownWithoutUrlPolicy };
});

afterEach(cleanup);

describe('Markdown: the link component re-checks its href', () => {
  it('blanks a javascript:, data: or vbscript: href that reaches it', () => {
    const { container } = render(
      <Markdown text={'[a](javascript:alert(1)) [b](data:text/html,hi) [c](vbscript:x) [d](https://x.test)'} />,
    );
    const hrefs = Array.from(container.querySelectorAll('a')).map((a) => [a.textContent, a.getAttribute('href')]);
    expect(hrefs).toEqual([
      ['a', ''],
      ['b', ''],
      ['c', ''],
      ['d', 'https://x.test'],
    ]);
  });
});
