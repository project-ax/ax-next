import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { SkillTags } from '../SkillTags';

const TITLES = ['Compare quotes', 'Compare quotes (Noor)', 'השוואת הצעות'];

function Tags({ titles = TITLES, onLastRemoved = () => {}, disabled = false }: { titles?: string[]; onLastRemoved?: () => void; disabled?: boolean }) {
  const [tags, setTags] = useState(titles.map((title) => ({ key: title, title })));
  return <SkillTags label="Skills to use" tags={tags} disabled={disabled} onLastRemoved={onLastRemoved} onRemove={(key) => setTags((now) => now.filter((t) => t.key !== key))} />;
}
const remove = (title: string) => screen.getByRole('button', { name: `Remove ${title}` });

describe('SkillTags', () => {
  it('is a list with a name, with one button for each, named for it', () => {
    render(<Tags />);
    const items = within(screen.getByRole('list', { name: 'Skills to use' })).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual(TITLES);
    for (const title of TITLES) expect(remove(title)).toBeEnabled();
  });

  // An outline means you can type there.
  it('marks a tag with a fill, not an outline', () => {
    render(<Tags />);
    for (const tag of screen.getAllByRole('listitem')) {
      expect(tag.className).toMatch(/(^| )ax-bg-muted/);
      expect(tag.className).not.toMatch(/ax-(ring|border)/);
    }
  });

  it('keeps the keyboard among the tags for as long as there are any', () => {
    const onLastRemoved = vi.fn();
    render(<Tags onLastRemoved={onLastRemoved} />);
    fireEvent.click(remove(TITLES[1]!));
    expect(remove(TITLES[2]!)).toHaveFocus();
    fireEvent.click(remove(TITLES[2]!));
    expect(remove(TITLES[0]!)).toHaveFocus();
    expect(onLastRemoved).not.toHaveBeenCalled();
    fireEvent.click(remove(TITLES[0]!));
    expect(onLastRemoved).toHaveBeenCalledOnce();
  });

  it('shows a name as text, each in its own direction', () => {
    const markup = '<img src=x onerror=alert(1)>';
    render(<Tags titles={[markup]} />);
    expect(screen.getByText(markup).tagName).toBe('BDI');
    expect(document.querySelector('img')).toBeNull();
  });

  it('takes none off while the message is on its way', () => {
    render(<Tags disabled />);
    for (const title of TITLES) expect(remove(title)).toBeDisabled();
  });
});
