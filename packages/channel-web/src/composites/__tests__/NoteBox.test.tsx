/**
 * NoteBox: a note in the conversation (`role="note"`), not an alert. The read-only note in the composer's slot is one,
 * and focus lands on it after Stop when there is no New chat (TASK-1093), so code can focus it and Tab never stops on
 * it. The "you stopped this reply" line is one too, and it is never where focus goes.
 */
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NoteBox } from '../NoteBox';

/** The package's outline ring, the one its buttons and landings draw on keyboard focus. */
const OUTLINE_RING = [
  'focus-visible:ax-outline',
  'focus-visible:ax-outline-2',
  'focus-visible:ax-outline-offset-2',
  'focus-visible:ax-outline-line-ring',
];

/** A class without its variants: `focus-visible:ring-2` is `ring-2`. */
const utility = (cls: string): string => cls.slice(cls.lastIndexOf(':') + 1);

describe('NoteBox', () => {
  it('is a note around what it holds', () => {
    render(
      <NoteBox>
        <p>You stopped this reply.</p>
      </NoteBox>,
    );
    expect(screen.getByRole('note')).toContainElement(screen.getByText('You stopped this reply.'));
  });

  it('with focusable, only code can focus it, and it draws the outline ring', () => {
    render(
      <NoteBox focusable>
        <p>This conversation is in Slack. Reply there.</p>
      </NoteBox>,
    );
    const note = screen.getByRole('note');
    // Never a Tab stop, but code can put focus here: after Stop, when there's no New chat.
    expect(note).toHaveAttribute('tabindex', '-1');
    note.focus();
    expect(document.activeElement).toBe(note);
    expect(note).toHaveClass(...OUTLINE_RING);
    // The outline, not a box-shadow ring: no `ring` utility, the app's or the preset's.
    expect([...note.classList].filter((c) => /^(ax-)?ring(-|$)/.test(utility(c)))).toEqual([]);
  });

  it('without focusable, it is no focus target and draws no ring', () => {
    render(
      <NoteBox>
        <p>You stopped this reply.</p>
      </NoteBox>,
    );
    const note = screen.getByRole('note');
    expect(note).not.toHaveAttribute('tabindex');
    note.focus();
    expect(document.activeElement).not.toBe(note);
    expect([...note.classList].filter((c) => c.startsWith('focus-visible:'))).toEqual([]);
  });

  it('hands its node to noteRef', () => {
    const noteRef = createRef<HTMLDivElement>();
    render(
      <NoteBox focusable noteRef={noteRef}>
        <p>This conversation is in Slack. Reply there.</p>
      </NoteBox>,
    );
    expect(noteRef.current).toBe(screen.getByRole('note'));
  });
});
