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

describe('RunWarning', () => {
  it('reads "Warning: <text>" with the prefix in a visually hidden element', () => {
    render(<RunWarning text={SENTENCE} />);
    const line = screen.getByTestId('routine-warning');
    expect(line).toHaveTextContent(`Warning: ${SENTENCE}`);
    const prefix = screen.getByText('Warning:');
    expect(prefix).toHaveClass('ax-sr-only');
    expect(line).toContainElement(prefix);
  });

  it('puts the full sentence in title and lays the text out with dir="auto"', () => {
    render(<RunWarning text={SENTENCE} />);
    const line = screen.getByTestId('routine-warning');
    expect(line).toHaveAttribute('title', SENTENCE);
    const textEl = screen.getByText(SENTENCE, { exact: false });
    expect(textEl).toHaveAttribute('dir', 'auto');
  });

  it('renders markup-looking text literally', () => {
    const hostile = '<img src=x onerror=alert(1)> **bold**';
    render(<RunWarning text={hostile} />);
    const line = screen.getByTestId('routine-warning');
    expect(line.querySelector('img')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    expect(line.querySelector('strong, b')).toBeNull();
    expect(line).toHaveTextContent(hostile);
    expect(line.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(line.textContent).toContain('**bold**');
  });

  it('truncates to one line when truncate is on, and wraps when off', () => {
    const { rerender } = render(<RunWarning text={SENTENCE} truncate />);
    const textEl = () => screen.getByText(SENTENCE, { exact: false });
    expect(textEl()).toHaveClass('truncate');
    expect(textEl()).not.toHaveClass('break-words');
    rerender(<RunWarning text={SENTENCE} />);
    expect(textEl()).toHaveClass('break-words');
    expect(textEl()).not.toHaveClass('truncate');
  });
});
