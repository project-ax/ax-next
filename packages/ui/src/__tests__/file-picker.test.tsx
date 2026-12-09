// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Paperclip } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilePicker } from '../index.js';

afterEach(cleanup);

const file = (name: string): File => new File(['x'], name, { type: 'image/png' });

function input(button: HTMLElement): HTMLInputElement {
  const el = button.parentElement?.querySelector('input[type=file]');
  if (!(el instanceof HTMLInputElement)) throw new Error('no file input beside the button');
  return el;
}

// The browser's side of a file input, on one instance. `files` is live: clearing `value` empties it, as a browser does,
// so a picker that clears before it copies hands over nothing. The dialog fires `change` only when the selection differs
// from what the input already holds, so a picker that never clears misses the same file chosen twice. Every write to
// `value` is recorded.
function browserInput(el: HTMLInputElement) {
  let selected: File[] = [];
  const writes: string[] = [];
  Object.defineProperty(el, 'files', { configurable: true, get: () => selected });
  Object.defineProperty(el, 'value', {
    configurable: true,
    get: () => (selected.length > 0 ? `C:\\fakepath\\${selected[0]!.name}` : ''),
    set: (v: string) => {
      writes.push(v);
      if (v === '') selected.length = 0; // empties the list already handed out, as a browser's FileList does
    },
  });
  const choose = (files: File[]) => {
    const same = files.length === selected.length && files.every((f, i) => f === selected[i]);
    selected = [...files];
    if (!same) fireEvent.change(el);
  };
  return { choose, writes };
}

describe('FilePicker', () => {
  it('opens the hidden input from the button', () => {
    render(<FilePicker label="Upload" accept="image/png" onFiles={() => {}} />);
    const button = screen.getByRole('button', { name: 'Upload' });
    const spy = vi.spyOn(input(button), 'click');
    fireEvent.click(button);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('hands over the chosen files, then resets the input', () => {
    const onFiles = vi.fn();
    render(<FilePicker label="Upload" accept="image/png" multiple onFiles={onFiles} />);
    const el = input(screen.getByRole('button', { name: 'Upload' }));
    const browser = browserInput(el);
    const a = file('a.png');
    const b = file('b.png');
    browser.choose([a, b]);
    // Copied before the reset: the reset empties the live list, so a picker that cleared first would hand over nothing.
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles).toHaveBeenCalledWith([a, b]);
    expect(browser.writes).toEqual(['']);
    expect(el.value).toBe('');
  });

  it('ignores a change with no files', () => {
    const onFiles = vi.fn();
    render(<FilePicker label="Upload" accept="image/png" onFiles={onFiles} />);
    fireEvent.change(input(screen.getByRole('button', { name: 'Upload' })), { target: { files: [] } });
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('chooses the same file twice: the input is reset, so the second pick still fires a change', () => {
    const onFiles = vi.fn();
    render(<FilePicker label="Upload" accept="image/png" onFiles={onFiles} />);
    const browser = browserInput(input(screen.getByRole('button', { name: 'Upload' })));
    const a = file('a.png');
    browser.choose([a]);
    browser.choose([a]);
    expect(onFiles).toHaveBeenCalledTimes(2);
    expect(onFiles).toHaveBeenNthCalledWith(1, [a]);
    expect(onFiles).toHaveBeenNthCalledWith(2, [a]);
  });

  it('keeps the input out of reach', () => {
    render(<FilePicker label="Upload" accept="image/png,image/jpeg" multiple onFiles={() => {}} />);
    const el = input(screen.getByRole('button', { name: 'Upload' }));
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.tabIndex).toBe(-1);
    expect(el.classList.contains('ax-sr-only')).toBe(true);
    expect(el.getAttribute('accept')).toBe('image/png,image/jpeg');
    expect(el.multiple).toBe(true);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('is a single-file picker unless told otherwise', () => {
    render(<FilePicker label="Upload" accept="image/png" onFiles={() => {}} />);
    expect(input(screen.getByRole('button', { name: 'Upload' })).multiple).toBe(false);
  });

  it('the input sits beside its button, after it, in one wrapper', () => {
    render(<FilePicker label="Upload" accept="image/png" onFiles={() => {}} />);
    const button = screen.getByRole('button', { name: 'Upload' });
    const wrapper = button.parentElement as HTMLElement;
    expect(wrapper.children).toHaveLength(2);
    expect(wrapper.children[0]).toBe(button);
    expect(wrapper.children[1]).toBe(input(button));
  });

  it('a fuller aria-label still contains the visible label', () => {
    render(<FilePicker label="Replace" aria-label="Replace light logo" accept="image/png" onFiles={() => {}} />);
    const button = screen.getByRole('button', { name: 'Replace light logo' });
    expect(button.textContent).toContain('Replace');
  });

  it('is icon-only with hideLabel', () => {
    render(<FilePicker label="Attach a file" hideLabel icon={Paperclip} accept="image/png" onFiles={() => {}} />);
    const button = screen.getByRole('button', { name: 'Attach a file' });
    expect(button.textContent).toBe('');
    expect(button.querySelector('svg')).not.toBeNull();
  });

  it('disabled disables both, and a click opens nothing', () => {
    render(<FilePicker label="Upload" accept="image/png" disabled onFiles={() => {}} />);
    const button = screen.getByRole('button', { name: 'Upload' });
    const el = input(button);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(el.disabled).toBe(true);
    const spy = vi.spyOn(el, 'click');
    fireEvent.click(button);
    expect(spy).not.toHaveBeenCalled();
  });

  it('disabled applies to the icon-only picker too', () => {
    render(<FilePicker label="Attach a file" hideLabel icon={Paperclip} accept="image/png" disabled onFiles={() => {}} />);
    const button = screen.getByRole('button', { name: 'Attach a file' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(input(button).disabled).toBe(true);
  });

  it('forwards intent and size to the button', () => {
    render(<FilePicker label="Upload" accept="image/png" intent="primary" size="sm" onFiles={() => {}} />);
    const button = screen.getByRole('button', { name: 'Upload' });
    expect(button.classList.contains('ax-bg-action')).toBe(true);
    expect(button.classList.contains('ax-h-control-sm')).toBe(true);
  });
});
