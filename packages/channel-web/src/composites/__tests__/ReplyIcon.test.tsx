/** ReplyIcon: a small icon under a reply, with a word or without, whose button hangs out evenly of what it draws. */
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ReplyIcon } from '../ReplyIcon';

describe('ReplyIcon', () => {
  it('is one button with our words for a name, and tells a press', () => {
    const onClick = vi.fn();
    render(<ReplyIcon icon="copy" label="Copy" onClick={onClick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('takes the room of what it draws, not of its button', () => {
    const { container } = render(<ReplyIcon icon="copy" label="Copy" />);
    const button = container.querySelector('button')!;
    for (const c of ['ax-h-lg', 'ax-items-center']) expect(button.parentElement).toHaveClass(c);
    // What it is padded by, it hangs out by.
    for (const c of ['ax-px-sm', '-ax-mx-sm', 'max-md:ax-px-md', 'max-md:-ax-mx-md', 'max-md:ax-min-h-touch']) expect(button).toHaveClass(c);
    const drawing = container.querySelector('svg')!;
    for (const c of ['ax-h-lg', 'ax-w-lg']) expect(drawing).toHaveClass(c);
    expect(drawing).toHaveAttribute('aria-hidden', 'true');
  });

  it('has one word beside its drawing, in the same grey, and one name for both', () => {
    render(<ReplyIcon icon="memories" label="Memory forgotten" word="Forgotten" />);
    const button = screen.getByRole('button', { name: 'Memory forgotten' });
    expect(button).toHaveTextContent(/^Forgotten$/);
    expect(button).toHaveClass('ax-text-fg-muted');
    expect(screen.getByText('Forgotten')).toHaveClass('ax-text-fg-muted');
  });

  it('is the same button when the word comes', () => {
    const { rerender } = render(<ReplyIcon icon="memories" label="Memories used" />);
    const button = screen.getByRole('button');
    rerender(<ReplyIcon icon="memories" label="Memory updated" word="Updated" />);
    expect(screen.getByRole('button')).toBe(button);
  });

  it('has a drawing of its own for each', () => {
    const drawings = (['copy', 'copied', 'memories'] as const).map((icon) => {
      const { container, unmount } = render(<ReplyIcon icon={icon} label={icon} />);
      const drawn = container.querySelector('svg')!.innerHTML;
      unmount();
      return drawn;
    });
    expect(new Set(drawings).size).toBe(3);
  });

  it('gives its button what a popover gives its trigger', () => {
    const trigger = { 'aria-expanded': true, 'data-state': 'open', ref: createRef<HTMLButtonElement>() };
    render(<ReplyIcon icon="memories" label="Memories used" {...trigger} />);
    const button = screen.getByRole('button', { name: 'Memories used' });
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveAttribute('data-state', 'open');
    expect(button).toHaveClass('enabled:aria-expanded:ax-bg-muted');
  });
});
