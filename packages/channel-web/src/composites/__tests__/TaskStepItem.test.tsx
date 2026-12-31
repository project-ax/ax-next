/**
 * TaskStepItem: one step of a task's checklist, as a list item holding its box, its words and its options.
 *
 * The words are agent- or person-written: a text child only, and no attribute is built from them. They are a Tab stop
 * with an "added by" tooltip exactly when someone else added the step and the words are showing, and the package
 * Tooltip (which logs when its child takes no focus) wraps them only then.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { rowItemsThatWontShrink } from '@/test-utils/flex-shrink';
import { TaskStepItem, type TaskStepItemProps } from '../TaskStepItem';

const HOSTILE = '<img src=x onerror=alert(1)> **bold** _open_';

function renderItem(over: Partial<TaskStepItemProps> = {}) {
  return render(
    <ul>
      <TaskStepItem
        box={<input type="checkbox" aria-label="the box" />}
        text="Export every article"
        options={<button type="button">Step options</button>}
        {...over}
      />
    </ul>,
  );
}

afterEach(() => vi.restoreAllMocks());

describe('TaskStepItem', () => {
  it('is a list item holding the box, the words and the options, in that order', () => {
    renderItem({ textId: 'w1', children: <span>under the words</span> });
    const li = screen.getByRole('listitem');
    const boxEl = within(li).getByRole('checkbox', { name: 'the box' });
    const words = document.getElementById('w1')!;
    const under = within(li).getByText('under the words');
    const options = within(li).getByRole('button', { name: 'Step options' });
    expect(li).toContainElement(words);
    expect(words).toHaveTextContent('Export every article');
    const follows = (a: Node, b: Node) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(follows(boxEl, words)).toBeTruthy();
    expect(follows(words, under)).toBeTruthy();
    expect(follows(under, options)).toBeTruthy();
    expect(li).not.toHaveAttribute('aria-busy');
  });

  // A List reaches 12px past its column on both sides, so what sits straight in one pads as much.
  it('pads its sides as a ListRow does', () => {
    renderItem({});
    expect(screen.getByRole('listitem')).toHaveClass('ax-px-md');
  });

  it('draws hostile words as text: no markup, and no attribute built from them', () => {
    const { container } = renderItem({ text: HOSTILE, addedBy: 'Quill', textId: 'w1' });
    const shown = screen.getByText(HOSTILE);
    expect(shown.textContent).toBe(HOSTILE);
    expect(container.querySelector('img, strong, em, b')).toBeNull();
    for (const el of Array.from(container.querySelectorAll('*'))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.value).not.toContain('onerror');
        expect(attr.value).not.toContain('bold');
      }
    }
  });

  it('words someone else added are a Tab stop whose tooltip says who; no error either way', async () => {
    const error = vi.spyOn(console, 'error');
    const view = renderItem({ textId: 'w1', addedBy: 'Quill' });
    const words = document.getElementById('w1')!;
    expect(words).toHaveAttribute('tabindex', '0');
    act(() => words.focus());
    const tip = await screen.findByRole('tooltip');
    expect(tip).toHaveTextContent('added by Quill');
    // The caller says it in hidden text: the open tooltip adds no description to the words.
    expect(words).not.toHaveAttribute('aria-describedby');
    view.unmount();

    renderItem({ textId: 'w2', addedBy: null });
    expect(document.getElementById('w2')).not.toHaveAttribute('tabindex');
    expect(error).not.toHaveBeenCalled();
  });

  it('hidden words stay for a screen reader only, and are no Tab stop, even when someone else added them', () => {
    const error = vi.spyOn(console, 'error');
    renderItem({ textId: 'w1', addedBy: 'Quill', wordsHidden: true });
    const words = document.getElementById('w1')!;
    expect(words).toHaveTextContent('Export every article');
    // Its only class, so no later rule cancels the hiding.
    expect(words).toHaveAttribute('class', 'ax-sr-only');
    expect(words).not.toHaveAttribute('tabindex');
    expect(error).not.toHaveBeenCalled();
  });

  it('says its hidden words before the text', () => {
    renderItem({ textId: 'w1', spokenBefore: 'Done: ' });
    const words = document.getElementById('w1')!;
    expect(words.textContent).toBe('Done: Export every article');
    expect(within(words).getByText('Done:')).toHaveClass('ax-sr-only');
  });

  it('a stand-in for words we can’t show is muted; real words are not', () => {
    const view = renderItem({ text: 'We can’t show this step’s text.', missing: true });
    expect(screen.getByText('We can’t show this step’s text.')).toHaveClass('ax-text-fg-muted');
    view.unmount();
    renderItem();
    expect(screen.getByText('Export every article')).not.toHaveClass('ax-text-fg-muted');
  });

  it('while a change to it is out it is aria-busy', () => {
    renderItem({ busy: true });
    expect(screen.getByRole('listitem')).toHaveAttribute('aria-busy', 'true');
  });

  it('a long unbroken step never holds the row wider than the screen', () => {
    // jsdom lays nothing out: this pins that no flex row between the words and the list item holds them at their
    // min-content width (`rowItemsThatWontShrink` says why), so a 120-character token wraps on a phone.
    const long = 'x'.repeat(120);
    renderItem({ text: long, addedBy: 'Quill', textId: 'w1', children: <span>{'y'.repeat(120)}</span> });
    const li = screen.getByRole('listitem');
    expect(rowItemsThatWontShrink(screen.getByText(long), li)).toEqual([]);
    expect(rowItemsThatWontShrink(screen.getByText('y'.repeat(120)), li)).toEqual([]);
    expect(screen.getByText(long)).toHaveClass('ax-break-words');
  });
});
