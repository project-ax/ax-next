// The label, description and error contract every field shares through the internal FieldFrame.
// Not a *.test file on purpose: vitest would run it on its own, and a test file that imported a *.test file would
// register that file's cases again. Each field's test file calls describeFieldContract once (TextField, TextArea here;
// Select, Checkbox, Switch and Combobox later).
import { cleanup, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FieldBaseProps } from '../index.js';

/**
 * @param tag the control's tagName (`INPUT`, `TEXTAREA`, …): `getByLabelText(label)` must be that element.
 * @param renderField renders the field with exactly these base props, plus whatever the field itself requires.
 */
export function describeFieldContract(name: string, tag: string, renderField: (props: FieldBaseProps) => ReactElement): void {
  describe(`${name}: the field contract`, () => {
    afterEach(() => {
      cleanup();
      vi.restoreAllMocks();
    });

    it('is found by its label, with or without hideLabel', () => {
      render(renderField({ label: 'Agent name' }));
      const control = screen.getByLabelText('Agent name');
      expect(control.tagName).toBe(tag);
      const label = document.querySelector(`label[for="${control.id}"]`)!;
      expect(label.className).not.toContain('ax-sr-only');
      cleanup();

      render(renderField({ label: 'Search chats', hideLabel: true }));
      const hidden = screen.getByLabelText('Search chats');
      expect(hidden.tagName).toBe(tag);
      // Visually hidden, still the accessible name: the bare sr-only class, like Text visuallyHidden.
      expect(document.querySelector(`label[for="${hidden.id}"]`)!.className).toBe('ax-sr-only');
    });

    it('an id becomes the control id; without one, each field gets its own', () => {
      render(
        <>
          {renderField({ label: 'Named', id: 'routine-name' })}
          {renderField({ label: 'First' })}
          {renderField({ label: 'Second' })}
        </>,
      );
      expect(screen.getByLabelText('Named').id).toBe('routine-name');
      const first = screen.getByLabelText('First').id;
      const second = screen.getByLabelText('Second').id;
      expect(first).not.toBe('');
      expect(first).not.toBe(second);
    });

    it("an error sets aria-invalid, lists description then error then the caller's ids in aria-describedby, and is role=alert", () => {
      render(
        <>
          <p id="shared-hint">Shared hint</p>
          {renderField({
            label: 'Webhook URL',
            description: 'Where we send events.',
            error: 'That is not a URL.',
            'aria-describedby': 'shared-hint',
          })}
        </>,
      );
      const control = screen.getByLabelText('Webhook URL');
      expect(control.getAttribute('aria-invalid')).toBe('true');
      const ids = control.getAttribute('aria-describedby')!.split(' ');
      expect(ids).toHaveLength(3);
      expect(document.getElementById(ids[0]!)!.textContent).toBe('Where we send events.');
      expect(document.getElementById(ids[1]!)!.textContent).toBe('That is not a URL.');
      expect(ids[2]).toBe('shared-hint');
      const alert = screen.getByRole('alert');
      expect(alert.id).toBe(ids[1]);
      expect(alert.textContent).toBe('That is not a URL.');
    });

    it('with no error there is no alert and no aria-invalid; a description alone describes the control', () => {
      render(renderField({ label: 'Name', description: 'Shown to your team.' }));
      const control = screen.getByLabelText('Name');
      expect(control.hasAttribute('aria-invalid')).toBe(false);
      expect(screen.queryByRole('alert')).toBeNull();
      const ids = control.getAttribute('aria-describedby')!.split(' ');
      expect(ids).toHaveLength(1);
      expect(document.getElementById(ids[0]!)!.textContent).toBe('Shown to your team.');
      cleanup();

      render(renderField({ label: 'Plain', description: undefined, error: undefined }));
      expect(screen.getByLabelText('Plain').hasAttribute('aria-describedby')).toBe(false);
    });

    it("invalid sets aria-invalid with no message of its own; the caller's ids still describe it", () => {
      render(
        <>
          <p id="form-error">Fix the highlighted fields.</p>
          {renderField({ label: 'Schedule', invalid: true, 'aria-describedby': 'form-error' })}
        </>,
      );
      const control = screen.getByLabelText('Schedule');
      expect(control.getAttribute('aria-invalid')).toBe('true');
      expect(control.getAttribute('aria-describedby')).toBe('form-error');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it("invalid={false} keeps an error that isn't about the value off aria-invalid; it still says it and describes the control", () => {
      render(renderField({ label: 'Reply', description: 'We read it next.', error: 'We couldn’t send that. Try again.', invalid: false }));
      const control = screen.getByLabelText('Reply');
      expect(control.hasAttribute('aria-invalid')).toBe(false);
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toBe('We couldn’t send that. Try again.');
      expect(control.getAttribute('aria-describedby')!.split(' ')).toContain(alert.id);
      cleanup();

      // An error alone still marks the control invalid.
      render(renderField({ label: 'Reply', error: 'Write something first.' }));
      expect(screen.getByLabelText('Reply').getAttribute('aria-invalid')).toBe('true');
    });

    it('a blank label warns once', () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { rerender } = render(<StrictMode>{renderField({ label: '   ' })}</StrictMode>);
      rerender(<StrictMode>{renderField({ label: '   ' })}</StrictMode>);
      expect(error).toHaveBeenCalledTimes(1);
      expect(String(error.mock.calls[0]![0])).toMatch(/label/i);
      cleanup();
      error.mockClear();

      render(<StrictMode>{renderField({ label: 'Name', hideLabel: true })}</StrictMode>);
      expect(error).not.toHaveBeenCalled();
    });

    it('the label, description and error are isolated, inert text that wraps (Review Focus 4)', () => {
      const hostile = '<img src=x onerror=alert(1)>';
      const rlo = '‮gnp.exe';
      const long = 'x'.repeat(200);
      render(
        <>
          {renderField({ label: hostile, description: rlo, error: long })}
          {renderField({ label: rlo })}
          {renderField({ label: long })}
        </>,
      );
      expect(document.querySelector('img')).toBeNull();
      for (const text of [hostile, rlo, long]) {
        const control = screen.getByLabelText(text);
        const bdi = document.querySelector(`label[for="${control.id}"] bdi`)!;
        expect(bdi.textContent).toBe(text);
        expect(bdi.className).toContain('ax-min-w-none');
        expect(bdi.className).toContain('ax-break-words');
      }
      const described = screen.getByLabelText(hostile).getAttribute('aria-describedby')!.split(' ');
      const [description, error] = described.map((id) => document.getElementById(id)!.querySelector('bdi')!);
      expect(description!.textContent).toBe(rlo);
      expect(error!.textContent).toBe(long);
      expect(error!.className).toContain('ax-break-words');
    });
  });
}
