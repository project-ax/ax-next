// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import type { FormEvent } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Form, FormActions, TextField } from '../index.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const form = () => document.querySelector('form')!;
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('Form', () => {
  it('prevents navigation and calls onSubmit once per submit', () => {
    const seen: boolean[] = [];
    const onSubmit = vi.fn((e: FormEvent<HTMLFormElement>) => void seen.push(e.defaultPrevented));
    render(
      <Form onSubmit={onSubmit}>
        <TextField label="Name" />
      </Form>,
    );
    // fireEvent returns false when the default was prevented: no navigation.
    expect(fireEvent.submit(form())).toBe(false);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    // The default is already prevented when the caller runs ("Called after the browser's default has been prevented").
    expect(seen).toEqual([true]);
    fireEvent.submit(form());
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it('keeps native validation unless noValidate', () => {
    const { unmount } = render(
      <Form onSubmit={() => {}}>
        <TextField label="Name" required />
      </Form>,
    );
    expect(form().noValidate).toBe(false);
    expect(form().checkValidity()).toBe(false);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Juniper' } });
    expect(form().checkValidity()).toBe(true);
    unmount();
    render(
      <Form onSubmit={() => {}} noValidate>
        <TextField label="Name" required />
      </Form>,
    );
    expect(form().noValidate).toBe(true);
  });

  it('a submit button inside it submits it; its children sit in one stack inside the form', () => {
    const onSubmit = vi.fn();
    render(
      <Form onSubmit={onSubmit}>
        <TextField label="Name" />
        <FormActions submitLabel="Save" />
      </Form>,
    );
    const save = button('Save');
    expect(save.type).toBe('submit');
    expect(save.form).toBe(form());
    fireEvent.click(save);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    // One child: the stack holding the fields and the actions.
    expect(form().children).toHaveLength(1);
    expect(form().firstElementChild!.contains(save)).toBe(true);
  });

  it('id, hidden and ref reach the form', () => {
    const ref = createRef<HTMLFormElement>();
    const { rerender } = render(
      <Form onSubmit={() => {}} id="agent-form" ref={ref}>
        x
      </Form>,
    );
    expect(form().id).toBe('agent-form');
    expect(form().hidden).toBe(false);
    expect(ref.current).toBe(form());
    rerender(
      <Form onSubmit={() => {}} id="agent-form" ref={ref} hidden>
        x
      </Form>,
    );
    expect(form().hidden).toBe(true);
  });

  it('onKeyDown sees keys from the fields inside (Escape), and does not change what Enter does', () => {
    const keys: string[] = [];
    render(
      <Form onSubmit={() => {}} onKeyDown={(e) => void keys.push(e.key)}>
        <TextField label="Finish by" />
      </Form>,
    );
    // Ruling 8: jsdom never submits on a synthetic Enter, so read the default instead. Enter in a text field is left
    // alone (a real browser then submits); the T23 walk checks the real submission.
    expect(fireEvent.keyDown(screen.getByLabelText('Finish by'), { key: 'Escape' })).toBe(true);
    expect(fireEvent.keyDown(screen.getByLabelText('Finish by'), { key: 'Enter' })).toBe(true);
    expect(keys).toEqual(['Escape', 'Enter']);
  });
});

describe('FormActions', () => {
  it('orders Cancel then submit, right-aligned; Cancel is a quiet button that never submits', () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(
      <Form onSubmit={onSubmit}>
        <FormActions submitLabel="Save" onCancel={onCancel} />
      </Form>,
    );
    const buttons = screen.getAllByRole('button') as HTMLButtonElement[];
    expect(buttons.map((b) => b.textContent)).toEqual(['Cancel', 'Save']);
    const [cancel, save] = buttons as [HTMLButtonElement, HTMLButtonElement];
    expect(cancel.type).toBe('button');
    expect(save.type).toBe('submit');
    // Cancel is quiet (no fill), the submit is primary: the classes the package's own Button gives each intent.
    expect(cancel.className).toContain('ax-bg-transparent');
    expect(save.className).toContain('ax-bg-action');
    // Right-aligned: the row justifies to the end.
    expect(cancel.parentElement!.className).toContain('ax-justify-end');
    fireEvent.click(cancel);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('renders cancelLabel', () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(
      <Form onSubmit={onSubmit}>
        <FormActions submitLabel="Save" cancelLabel="Skip for now" onCancel={onCancel} />
      </Form>,
    );
    // The quiet button says what it does, as a text node, in Cancel's place; it still never submits.
    expect((screen.getAllByRole('button') as HTMLButtonElement[]).map((b) => b.textContent)).toEqual(['Skip for now', 'Save']);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(button('Skip for now').type).toBe('button');
    expect(button('Skip for now').getAttribute('aria-label')).toBeNull();
    fireEvent.click(button('Skip for now'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('cancelLabel without onCancel draws nothing more', () => {
    render(<FormActions submitLabel="Save" cancelLabel="Skip for now" />);
    expect((screen.getAllByRole('button') as HTMLButtonElement[]).map((b) => b.textContent)).toEqual(['Save']);
  });

  it('without onCancel there is only the submit button', () => {
    render(<FormActions submitLabel="Create agent" />);
    expect((screen.getAllByRole('button') as HTMLButtonElement[]).map((b) => b.textContent)).toEqual(['Create agent']);
  });

  it('busy keeps the label and blocks a second submit', () => {
    const onSubmit = vi.fn();
    const { rerender } = render(
      <Form onSubmit={onSubmit}>
        <FormActions submitLabel="Save" onCancel={() => {}} />
      </Form>,
    );
    fireEvent.click(button('Save'));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    rerender(
      <Form onSubmit={onSubmit}>
        <FormActions submitLabel="Save" onCancel={() => {}} busy />
      </Form>,
    );
    // Found by its unchanged name; busy, still focusable (no native disabled), and a click does not submit again.
    const save = button('Save');
    expect(save.getAttribute('aria-busy')).toBe('true');
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('busy disables Cancel: a request in flight is not dismissed out from under itself (as ConfirmAction)', () => {
    const onCancel = vi.fn();
    const { rerender } = render(<FormActions submitLabel="Save" onCancel={onCancel} busy />);
    expect(button('Cancel').disabled).toBe(true);
    fireEvent.click(button('Cancel'));
    expect(onCancel).not.toHaveBeenCalled();
    rerender(<FormActions submitLabel="Save" onCancel={onCancel} />);
    expect(button('Cancel').disabled).toBe(false);
    fireEvent.click(button('Cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('intent: primary by default, danger for a destructive submit (Cancel stays quiet)', () => {
    const { rerender } = render(<FormActions submitLabel="Pause agents" onCancel={() => {}} />);
    expect(button('Pause agents').className).toContain('ax-bg-action');
    rerender(<FormActions submitLabel="Pause agents" onCancel={() => {}} intent="danger" />);
    expect(button('Pause agents').className).toContain('ax-bg-status-danger');
    expect(button('Pause agents').className).not.toContain('ax-bg-action ');
    expect(button('Pause agents').type).toBe('submit');
    expect(button('Cancel').className).toContain('ax-bg-transparent');
  });

  it('disabled disables the submit button only', () => {
    const onSubmit = vi.fn();
    render(
      <Form onSubmit={onSubmit}>
        <FormActions submitLabel="Save" onCancel={() => {}} disabled />
      </Form>,
    );
    expect(button('Save').disabled).toBe(true);
    expect(button('Cancel').disabled).toBe(false);
  });

  it('form= submits a form it sits outside (a dialog footer)', () => {
    const onSubmit = vi.fn();
    render(
      <>
        <Form onSubmit={onSubmit} id="rename-form">
          <TextField label="Name" />
        </Form>
        <FormActions submitLabel="Rename" onCancel={() => {}} form="rename-form" />
      </>,
    );
    const rename = button('Rename');
    expect(form().contains(rename)).toBe(false);
    expect(rename.getAttribute('form')).toBe('rename-form');
    expect(rename.form).toBe(form());
    fireEvent.click(rename);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    // Cancel stays a plain button: it carries no form= and submits nothing.
    expect(button('Cancel').hasAttribute('form')).toBe(false);
    fireEvent.click(button('Cancel'));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
