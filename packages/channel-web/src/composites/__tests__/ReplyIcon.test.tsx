/** ReplyIcon: a small icon under a reply, whose button hangs out evenly of a box the size of its drawing. */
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

  it('takes the room of its drawing, not of its button', () => {
    const { container } = render(<ReplyIcon icon="copy" label="Copy" />);
    const box = container.querySelector('button')!.parentElement!.parentElement!;
    for (const c of ['ax-h-lg', 'ax-w-lg', 'ax-items-center', 'ax-justify-center']) expect(box).toHaveClass(c);
    const drawing = container.querySelector('svg')!;
    for (const c of ['ax-h-lg', 'ax-w-lg', 'ax-text-fg-muted']) expect(drawing).toHaveClass(c);
    expect(drawing).toHaveAttribute('aria-hidden', 'true');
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
    expect(button.parentElement).toHaveClass('open-within:ax-bg-muted');
  });
});
