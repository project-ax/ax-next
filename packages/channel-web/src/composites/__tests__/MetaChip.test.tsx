/**
 * MetaChip: an icon and a couple of words, with the whole sentence in a tooltip and said once to a screen reader.
 * The words are only ever text children.
 */
import { describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { Clock } from 'lucide-react';
import { MetaChip } from '../MetaChip';

const SENTENCE = 'Quill checks in every hour.';

describe('MetaChip', () => {
  it('says its sentence once: its hidden text, not again as its open tooltip’s description', async () => {
    render(<MetaChip icon={Clock} label="1 hr" description={SENTENCE} />);
    const chip = screen.getByText(SENTENCE, { selector: '.ax-sr-only' }).closest('[tabindex="0"]') as HTMLElement;
    act(() => chip.focus());
    expect(await screen.findByRole('tooltip')).toHaveTextContent(SENTENCE);
    expect(chip).not.toHaveAttribute('aria-describedby');
    expect(chip).toHaveAccessibleDescription('');
    expect(chip).toHaveTextContent(SENTENCE);
  });

  it('shows the short label, hidden from a screen reader, in the muted colour', () => {
    render(<MetaChip icon={Clock} label="1 hr" description={SENTENCE} />);
    const label = screen.getByText('1 hr');
    expect(label.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(label.parentElement).toHaveClass('ax-text-fg-muted');
  });

  it('without a label, the sentence is hidden text and the icon is a picture', () => {
    const { container } = render(<MetaChip icon={Clock} description={SENTENCE} />);
    expect(screen.getByText(SENTENCE)).toHaveClass('ax-sr-only');
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('draws hostile words as text', () => {
    const hostile = '<img src=x onerror=alert(1)> **bold**';
    const { container } = render(<MetaChip icon={Clock} label={hostile} description={hostile} />);
    expect(container.querySelector('img, strong')).toBeNull();
    expect(screen.getAllByText(hostile).length).toBeGreaterThan(0);
  });
});
