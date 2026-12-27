import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { FileInput } from '../FileInput';

function show() {
  const inputRef = createRef<HTMLInputElement>();
  const onFiles = vi.fn();
  const { container } = render(<FileInput inputRef={inputRef} accept=".pdf" onFiles={onFiles} />);
  return { input: inputRef.current!, onFiles, container };
}

describe('FileInput', () => {
  it('is out of the way of everyone, and takes several files of the kinds asked for', () => {
    const { input, container } = show();
    expect(input).not.toBeVisible();
    expect(input).toHaveAttribute('aria-hidden', 'true');
    expect(input.tabIndex).toBe(-1);
    expect(input).toHaveAttribute('accept', '.pdf');
    expect(input.multiple).toBe(true);
    expect(container.querySelectorAll('*')).toHaveLength(1);
  });

  it('hands over what was chosen, and is ready for the same file again', () => {
    const { input, onFiles } = show();
    const file = new File(['x'], 'notes.pdf', { type: 'application/pdf' });
    // As a browser has it: the list empties when the input is cleared.
    const live = [file];
    Object.defineProperty(input, 'files', { get: () => live });
    Object.defineProperty(input, 'value', { set: () => live.splice(0), get: () => '' });
    fireEvent.change(input);
    expect(onFiles).toHaveBeenCalledExactlyOnceWith([file]);
    expect(live).toEqual([]);
    // The dialog was closed without choosing.
    fireEvent.change(input);
    expect(onFiles).toHaveBeenCalledOnce();
  });
});
