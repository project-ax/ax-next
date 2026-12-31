// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Copy, Search } from 'lucide-react';
import { createRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TextArea, TextField } from '../index.js';
import { describeFieldContract } from './field-contract.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describeFieldContract('TextField', 'INPUT', (p) => <TextField {...p} />);
describeFieldContract('TextArea', 'TEXTAREA', (p) => <TextArea {...p} />);

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const textarea = (label: string) => screen.getByLabelText(label) as HTMLTextAreaElement;

describe('FieldFrame layout', () => {
  it('label, then the control, then the description (a caption), then the error', () => {
    const { container } = render(<TextField label="Name" description="Shown to your team." error="Required." />);
    const order = Array.from(container.querySelectorAll('label, input, p')).map((n) =>
      n.tagName === 'P' ? (n.getAttribute('role') ?? 'description') : n.tagName,
    );
    expect(order).toEqual(['LABEL', 'INPUT', 'description', 'alert']);
    const description = screen.getByText('Shown to your team.').closest('p')!;
    // Text role="caption": muted, never fg-subtle at 12px.
    expect(description.className).toContain('ax-text-caption');
    expect(description.className).toContain('ax-text-fg-muted');
  });
});

describe('TextField', () => {
  it('onChange gets the value; an uncontrolled field keeps defaultValue, and its ref reads it', () => {
    const onChange = vi.fn();
    const ref = createRef<HTMLInputElement>();
    render(<TextField label="Name" defaultValue="Juniper" onChange={onChange} ref={ref} />);
    expect(input('Name').value).toBe('Juniper');
    expect(ref.current).toBe(input('Name'));
    fireEvent.change(input('Name'), { target: { value: 'Fern' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0]).toBe('Fern');
    expect(onChange.mock.calls[0]![1].target).toBe(input('Name'));
    expect(ref.current!.value).toBe('Fern');
  });

  it('a controlled field shows its value', () => {
    function Controlled() {
      const [value, setValue] = useState('a');
      return <TextField label="Controlled" value={value} onChange={(v) => setValue(v.toUpperCase())} />;
    }
    render(<Controlled />);
    fireEvent.change(input('Controlled'), { target: { value: 'ab' } });
    expect(input('Controlled').value).toBe('AB');
  });

  it('passes the native input attributes through', () => {
    const onBlur = vi.fn();
    const onFocus = vi.fn();
    const onKeyDown = vi.fn();
    render(
      <TextField
        label="Port"
        type="number"
        name="port"
        placeholder="8080"
        inputMode="numeric"
        min={1}
        max={65535}
        step={1}
        required
        readOnly
        onBlur={onBlur}
        onFocus={onFocus}
        onKeyDown={onKeyDown}
      />,
    );
    const el = input('Port');
    expect(el.type).toBe('number');
    expect(el.name).toBe('port');
    expect(el.placeholder).toBe('8080');
    expect(el.inputMode).toBe('numeric');
    expect([el.min, el.max, el.step]).toEqual(['1', '65535', '1']);
    expect(el.required).toBe(true);
    expect(el.readOnly).toBe(true);
    fireEvent.focus(el);
    fireEvent.keyDown(el, { key: 'a' });
    fireEvent.blur(el);
    expect([onFocus, onKeyDown, onBlur].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
  });

  it('a password field with autocomplete off is left alone by password managers', () => {
    render(<TextField label="Bot token" type="password" autoComplete="off" />);
    const el = input('Bot token');
    expect(el.hasAttribute('data-1p-ignore')).toBe(true);
    expect(el.getAttribute('data-lpignore')).toBe('true');
    expect(el.hasAttribute('data-bwignore')).toBe(true);
    expect(el.getAttribute('spellcheck')).toBe('false');
    expect(el.getAttribute('autocomplete')).toBe('off');
  });

  it('an ordinary password, or a text field with autocomplete off, keeps password managers', () => {
    render(
      <>
        <TextField label="Password" type="password" autoComplete="current-password" />
        <TextField label="Nickname" autoComplete="off" />
      </>,
    );
    for (const el of [input('Password'), input('Nickname')]) {
      for (const attr of ['data-1p-ignore', 'data-lpignore', 'data-bwignore']) expect(el.hasAttribute(attr)).toBe(false);
    }
  });

  it('code fields skip spellcheck, autocapitalize and autocorrect', () => {
    render(
      <>
        <TextField label="Command" code spellCheck />
        <TextField label="Title" />
      </>,
    );
    const code = input('Command');
    expect(code.getAttribute('spellcheck')).toBe('false');
    expect(code.getAttribute('autocapitalize')).toBe('off');
    expect(code.getAttribute('autocorrect')).toBe('off');
    expect(code.className).toContain('ax-font-mono');
    const plain = input('Title');
    expect(plain.hasAttribute('spellcheck')).toBe(false);
    expect(plain.hasAttribute('autocapitalize')).toBe(false);
    expect(plain.className).toContain('ax-font-sans');
  });

  it('icon is decorative; action is a named button after the input', () => {
    const onClick = vi.fn();
    render(<TextField label="Webhook URL" icon={Search} action={{ label: 'Copy address', icon: Copy, onClick }} />);
    const el = input('Webhook URL');
    const svgs = Array.from(document.querySelectorAll('svg'));
    expect(svgs.length).toBe(2);
    for (const svg of svgs) expect(svg.getAttribute('aria-hidden')).toBe('true');
    // The decorative icon comes before the input; the action after it, in tab order too.
    expect(svgs[0]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const action = screen.getByRole('button', { name: 'Copy address' });
    expect(el.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(action.getAttribute('type')).toBe('button');
    // Outside the label: clicking the action neither focuses nor activates the input.
    expect(action.closest('label')).toBeNull();
    const focus = vi.spyOn(el, 'focus');
    fireEvent.click(action);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(el);
    // The action never joins the field's own description.
    expect(el.hasAttribute('aria-describedby')).toBe(false);
  });

  it('an action may submit, or be disabled; a read-only or disabled field leaves its action alone', () => {
    render(
      <>
        <TextField label="Search" type="search" action={{ label: 'Go', icon: Search, type: 'submit' }} />
        <TextField label="Address" readOnly disabled action={{ label: 'Copy', icon: Copy }} />
        <TextField label="Secret" action={{ label: 'Reveal', icon: Search, disabled: true }} />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Go' }).getAttribute('type')).toBe('submit');
    expect((screen.getByRole('button', { name: 'Copy' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'Reveal' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('Enter in a TextField submits its form', () => {
    // jsdom has no implicit submission for synthetic keys (ruling 8): the honest proxy is that the field leaves
    // Enter's default action alone, so the browser's implicit submission runs. The walk checks the real submit.
    render(
      <form>
        <TextField label="Task" />
      </form>,
    );
    expect(input('Task').form).not.toBeNull();
    expect(fireEvent.keyDown(input('Task'), { key: 'Enter' })).toBe(true);
  });

  it('a search field is a searchbox, without the browser clear glyph beside an action', () => {
    render(<TextField label="Search chats" type="search" hideLabel />);
    const el = screen.getByRole('searchbox', { name: 'Search chats' });
    // The rule itself (::-webkit-search-cancel-button, appearance none) is preset.test's; classes.test keeps it in ui.css.
    expect(el.className).toContain('ax-search-no-cancel');
  });

  it('the field box shows focus only for its input, never for its action', () => {
    render(<TextField label="URL" action={{ label: 'Copy', icon: Copy }} />);
    const box = input('URL').parentElement!;
    // A focus-within ring would light up again around the action's own ring.
    expect(box.className).toContain('focus-control:ax-outline');
    expect(box.className).not.toContain('focus-within:');
  });

  it('has an outline that says you can type here, and md corners', () => {
    render(<TextField label="Good" />);
    const box = input('Good').parentElement!.className.split(' ');
    expect(box).toEqual(expect.arrayContaining(['ax-rounded-md', 'ax-border', 'ax-border-solid', 'ax-border-line-input']));
  });

  it('an invalid field shows a danger border', () => {
    render(
      <>
        <TextField label="Bad" error="No." />
        <TextField label="Flagged" invalid />
        <TextField label="Good" />
      </>,
    );
    expect(input('Bad').parentElement!.className).toContain('ax-border-status-danger');
    expect(input('Flagged').parentElement!.className).toContain('ax-border-status-danger');
    expect(input('Good').parentElement!.className).not.toContain('ax-border-status-danger');
  });
});

describe('TextArea', () => {
  it('has the same outline and corners as a TextField', () => {
    render(<TextArea label="Notes" value="" onChange={() => {}} />);
    expect(textarea('Notes').className.split(' ')).toEqual(expect.arrayContaining(['ax-rounded-md', 'ax-border-line-input']));
  });

  it('rows defaults to 3', () => {
    render(
      <>
        <TextArea label="Notes" />
        <TextArea label="Prompt" rows={8} />
      </>,
    );
    expect(textarea('Notes').rows).toBe(3);
    expect(textarea('Prompt').rows).toBe(8);
  });

  it('onChange gets the value; an uncontrolled field keeps defaultValue, and its ref reads it', () => {
    const onChange = vi.fn();
    const ref = createRef<HTMLTextAreaElement>();
    render(<TextArea label="Notes" defaultValue="first" onChange={onChange} ref={ref} maxLength={50} />);
    expect(textarea('Notes').value).toBe('first');
    expect(textarea('Notes').maxLength).toBe(50);
    expect(ref.current).toBe(textarea('Notes'));
    fireEvent.change(textarea('Notes'), { target: { value: 'second' } });
    expect(onChange.mock.calls[0]![0]).toBe('second');
    expect(onChange.mock.calls[0]![1].target).toBe(textarea('Notes'));
    expect(ref.current!.value).toBe('second');
  });

  it('code text areas skip spellcheck, autocapitalize and autocorrect', () => {
    render(<TextArea label="Script" code />);
    const el = textarea('Script');
    expect(el.getAttribute('spellcheck')).toBe('false');
    expect(el.getAttribute('autocapitalize')).toBe('off');
    expect(el.getAttribute('autocorrect')).toBe('off');
    expect(el.className).toContain('ax-font-mono');
  });

  it('an invalid text area shows a danger border', () => {
    render(<TextArea label="Body" error="Too long." />);
    expect(textarea('Body').className).toContain('ax-border-status-danger');
  });
});
