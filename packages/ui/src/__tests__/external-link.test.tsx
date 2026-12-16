// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { ExternalLink, Markdown } from '../index.js';

afterEach(cleanup);

describe('ExternalLink', () => {
  it('links an https URL in a new tab with no opener and no referrer, named by its words', () => {
    render(<ExternalLink href="https://api.slack.com/apps">Slack's app settings</ExternalLink>);
    const link = screen.getByRole('link', { name: "Slack's app settings" });
    expect(link.getAttribute('href')).toBe('https://api.slack.com/apps');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('links an http URL too', () => {
    render(<ExternalLink href="http://example.com/x">Example</ExternalLink>);
    expect(screen.getByRole('link', { name: 'Example' }).getAttribute('href')).toBe('http://example.com/x');
  });

  it('writes the parsed URL, not the raw input', () => {
    render(<ExternalLink href="HTTPS://API.SLACK.COM/apps">Slack</ExternalLink>);
    expect(screen.getByRole('link', { name: 'Slack' }).getAttribute('href')).toBe('https://api.slack.com/apps');
  });

  it('writes the parsed URL when the input has whitespace around it', () => {
    render(<ExternalLink href={'  https://example.com/a b\n'}>Example</ExternalLink>);
    expect(screen.getByRole('link', { name: 'Example' }).getAttribute('href')).toBe('https://example.com/a%20b');
  });

  it('still links a URL with an @ in its path', () => {
    render(<ExternalLink href="https://example.com/@foo">Profile</ExternalLink>);
    expect(screen.getByRole('link', { name: 'Profile' }).getAttribute('href')).toBe('https://example.com/@foo');
  });

  it.each([
    ['javascript:', 'javascript:alert(1)'],
    ['mixed-case javascript:', 'JaVaScRiPt:alert(1)'],
    ['javascript: with a tab inside the scheme', 'java\tscript:alert(1)'],
    ['data:', 'data:text/html,x'],
    ['a relative path', '/relative'],
    ['a bare relative path', 'relative/path'],
    ['protocol-relative', '//evil.example'],
    ['mailto:', 'mailto:a@b.c'],
    ['a space before javascript:', ' javascript:alert(1)'],
    ['a control character before javascript:', '\u0001javascript:alert(1)'],
    ['a newline before javascript:', '\njavascript:alert(1)'],
    ['a NUL before javascript:', '\u0000javascript:alert(1)'],
    ['an empty string', ''],
    ['a username that looks like a host', 'https://api.slack.com@evil.example/'],
    ['a username and password', 'https://user:pw@example.com/'],
  ])('refuses a link for %s and shows the words', (_name, href) => {
    const { container } = render(<ExternalLink href={href}>The words</ExternalLink>);
    expect(container.querySelector('a')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.textContent).toBe('The words');
    expect(container.innerHTML).not.toContain('href');
  });

  it.each([
    ['empty', ''],
    ['whitespace-only', ' \n\t'],
  ])('draws no nameless link when the words are %s', (_name, words) => {
    const { container } = render(<ExternalLink href="https://example.com">{words}</ExternalLink>);
    expect(container.querySelector('a')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('keeps markup in the words as text', () => {
    const words = '<img src=x onerror=alert(1)>';
    const { container } = render(<ExternalLink href="https://example.com">{words}</ExternalLink>);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('link').textContent).toBe(words);
  });

  it('isolates the words in a bdi, with or without a link', () => {
    const { container, rerender } = render(<ExternalLink href="https://example.com">שלום</ExternalLink>);
    expect(container.querySelector('a > bdi')?.textContent).toBe('שלום');
    rerender(<ExternalLink href="javascript:alert(1)">שלום</ExternalLink>);
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('bdi')?.textContent).toBe('שלום');
  });

  it("has Markdown's link look", () => {
    const { container } = render(
      <>
        <ExternalLink href="https://example.com">x</ExternalLink>
        <Markdown text="[y](https://example.com)" />
      </>,
    );
    const [mine, markdowns] = Array.from(container.querySelectorAll('a'));
    expect(mine!.textContent).toBe('x');
    expect(markdowns!.textContent).toBe('y');
    expect(mine!.className).not.toBe('');
    expect(mine!.className).toBe(markdowns!.className);
  });

  it('server-renders with no style attribute', () => {
    const html = renderToString(<ExternalLink href="https://example.com">x</ExternalLink>);
    expect(html).toContain('<a ');
    expect(html).not.toContain('style=');
  });
});
