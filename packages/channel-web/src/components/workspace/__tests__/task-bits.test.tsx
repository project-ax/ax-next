/**
 * The Tasks surfaces' shared icon pieces (2026-10-29): every icon keeps its
 * words, once. A chip's or an action's words are read once, from one source,
 * not again from its open tooltip; a disabled icon action still says what it is
 * and why it's off.
 */
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Clock, RefreshCw } from 'lucide-react';
import { IconButton } from '@project-ax/ui';
import { MetaChip } from '../task-bits';

describe('IconButton (the Tasks icon action)', () => {
  it('an enabled action is named by its label, and its open tooltip adds no second description', async () => {
    render(<IconButton icon={RefreshCw} label="Check now" />);
    const button = screen.getByRole('button', { name: 'Check now' });
    act(() => button.focus());
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Check now');
    expect(button).not.toHaveAttribute('aria-describedby');
    expect(button).toHaveAccessibleDescription('');
  });

  it('keeps the caller’s description through an open tooltip', async () => {
    render(
      <>
        <p id="why">Paused.</p>
        <IconButton icon={RefreshCw} label="Check now" aria-describedby="why" />
      </>,
    );
    const button = screen.getByRole('button', { name: 'Check now' });
    act(() => button.focus());
    await screen.findByRole('tooltip');
    expect(button).toHaveAccessibleDescription('Paused.');
  });

  it('a disabled action with a reason stays focusable, says why once, and its tooltip says the label and why', async () => {
    const why = 'Paused. It won’t check in until you resume it.';
    render(<IconButton icon={RefreshCw} label="Check now" disabled disabledReason={why} />);
    const button = screen.getByRole('button', { name: 'Check now' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAccessibleDescription(why);
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    const tip = await screen.findByRole('tooltip');
    expect(tip).toHaveTextContent('Check now');
    expect(tip).toHaveTextContent(why);
  });

  it('a disabled action’s tooltip opens on hover too', async () => {
    render(<IconButton icon={RefreshCw} label="Send" disabled disabledReason="Write something first." />);
    fireEvent.pointerMove(screen.getByRole('button', { name: 'Send' }), { pointerType: 'mouse' });
    expect(await screen.findByRole('tooltip', {}, { timeout: 2000 })).toHaveTextContent('Write something first.');
  });
});

describe('MetaChip', () => {
  it('says its sentence once: its hidden text, not again as its open tooltip’s description', async () => {
    render(<MetaChip icon={Clock} label="1 hr" description="Quill checks in every hour." />);
    const chip = screen.getByText('Quill checks in every hour.', { selector: '.ax-sr-only' }).parentElement!;
    act(() => chip.focus());
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Quill checks in every hour.');
    expect(chip).not.toHaveAttribute('aria-describedby');
    expect(chip).toHaveAccessibleDescription('');
  });
});

describe('IconButton link form (the Tasks icon link, "See what it did")', () => {
  it('is a real link named by its label once, not again as its open tooltip’s description', async () => {
    const onNavigate = vi.fn();
    render(<IconButton icon={RefreshCw} label="See what it did" href="#x" onNavigate={onNavigate} />);
    const link = screen.getByRole('link', { name: 'See what it did' });
    expect(link).toHaveAttribute('href', '#x');
    act(() => link.focus());
    expect(await screen.findByRole('tooltip')).toHaveTextContent('See what it did');
    expect(link).not.toHaveAttribute('aria-describedby');
    expect(link).toHaveAccessibleDescription('');
    fireEvent.click(link);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });
});
