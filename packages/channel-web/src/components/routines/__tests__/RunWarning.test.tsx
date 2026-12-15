/**
 * RunWarning — the hidden "Warning: " prefix and the untrusted sentence.
 *
 * The text is built from connector names, so it is hostile input: it must
 * only ever be a React text node. The visually hidden prefix is what keeps
 * the line from reading as ordinary prose to a screen reader.
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RunWarning } from '../RunWarning';

const SENTENCE = 'This run went without Slack: its sign-in has expired.';
const line = (text: string) => screen.getByText(text).closest('p') as HTMLElement;

describe('RunWarning', () => {
  it('reads "Warning: <text>" with the prefix in a visually hidden element', () => {
    render(<RunWarning text={SENTENCE} />);
    expect(line(SENTENCE)).toHaveTextContent(`Warning: ${SENTENCE}`);
    const prefix = screen.getByText('Warning:');
    expect(prefix).toHaveClass('ax-sr-only');
    expect(line(SENTENCE)).toContainElement(prefix);
  });

  it('the sentence is isolated in a bdi', () => {
    render(<RunWarning text={SENTENCE} />);
    const sentence = screen.getByText(SENTENCE);
    expect(sentence.tagName).toBe('BDI');
    expect(sentence.textContent).toBe(SENTENCE);
  });

  it('renders markup-looking text literally', () => {
    const hostile = '<img src=x onerror=alert(1)> **bold**';
    render(<RunWarning text={hostile} />);
    const el = line(hostile);
    expect(el.querySelector('img')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    expect(el.querySelector('strong, b')).toBeNull();
    expect(el).toHaveTextContent(hostile);
    expect(el.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(el.textContent).toContain('**bold**');
  });

  it('wraps long words', () => {
    render(<RunWarning text={SENTENCE} />);
    expect(line(SENTENCE)).toHaveClass('ax-break-words');
  });
});
