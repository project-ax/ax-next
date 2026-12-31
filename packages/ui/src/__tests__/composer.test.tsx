// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Plus } from 'lucide-react';
import postcss from 'postcss';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button, Composer, IconButton } from '../index.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Props = ComponentProps<typeof Composer>;
const none = (): void => {};

function renderComposer(over: Partial<Props> = {}) {
  const props: Props = { label: 'Message Quill', hideLabel: true, value: 'hello', onChange: none, onSend: none, ...over };
  const utils = render(<Composer {...props} />);
  return { ...utils, props };
}

const textbox = () => screen.getByRole('textbox', { name: 'Message Quill' }) as HTMLTextAreaElement;
const group = () => screen.getByRole('group', { name: 'Message Quill' });
const send = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
const stop = () => screen.getByRole('button', { name: 'Stop' }) as HTMLButtonElement;
const describedBy = (el: Element): string[] =>
  (el.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
const descriptionText = (el: Element): string[] =>
  describedBy(el).map((id) => document.getElementById(id)?.textContent ?? `<missing ${id}>`);
const fileInput = (button: HTMLElement): HTMLInputElement => {
  const el = button.parentElement?.querySelector('input[type=file]');
  if (!(el instanceof HTMLInputElement)) throw new Error('no file input beside the button');
  return el;
};
const uiCss = postcss.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../ui.css'), 'utf8'));
// The declarations of one rule in ui.css, and the media query it sits in ('' at the top level).
function cssRule(selector: string): { media: string; decls: Record<string, string> } | undefined {
  let found: { media: string; decls: Record<string, string> } | undefined;
  uiCss.walkRules((r) => {
    if (r.selector !== selector) return;
    const decls: Record<string, string> = {};
    r.walkDecls((d) => {
      decls[d.prop] = d.value;
    });
    const parent = r.parent;
    found = { media: parent?.type === 'atrule' ? (parent as postcss.AtRule).params : '', decls };
  });
  return found;
}
const before = (a: Node, b: Node): boolean => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

describe('Composer', () => {
  it('names the group and the textarea by label', () => {
    renderComposer();
    expect(group().contains(textbox())).toBe(true);
    expect(textbox().tagName).toBe('TEXTAREA');
    // hideLabel keeps the <label> for screen readers only; it is the textarea's name.
    const label = document.querySelector(`label[for="${textbox().id}"]`)!;
    expect(label.className).toBe('ax-sr-only');
    expect(label.querySelector('bdi')!.textContent).toBe('Message Quill');
  });

  it('a visible label sits outside the group; an id becomes the textarea id', () => {
    renderComposer({ hideLabel: false, id: 'reply-text' });
    expect(textbox().id).toBe('reply-text');
    const label = document.querySelector('label[for="reply-text"]')!;
    expect(label.className).not.toContain('ax-sr-only');
    expect(group().contains(label)).toBe(false);
  });

  it('one line, in the order Tab follows: +, the tools, the text, Send', () => {
    renderComposer({ value: '', attach: { accept: 'image/*', onFiles: none }, tools: <button type="button">Fern</button> });
    const inOrder = Array.from(group().querySelectorAll('button, textarea'));
    expect(inOrder.map((el) => el.getAttribute('aria-label') ?? el.textContent)).toEqual(['Attach a file', 'Fern', '', 'Send']);
    // What you see is the document's own order, so Tab follows it too: nothing is moved by a class or a tabindex.
    for (const el of [group(), ...group().querySelectorAll('*')]) {
      expect(el.className.toString()).not.toMatch(/ax-(-?order-|flex-row-reverse|flex-wrap-reverse|absolute)/);
    }
    for (const el of inOrder) expect(el.hasAttribute('tabindex')).toBe(false);
  });

  it('Attach is a plus', () => {
    renderComposer({ attach: { accept: 'image/*', onFiles: none } });
    expect(screen.getByRole('button', { name: 'Attach a file' }).querySelector('svg.lucide-plus')).not.toBeNull();
  });

  it('onChange gets the value; the placeholder shows', () => {
    const onChange = vi.fn();
    renderComposer({ value: '', onChange, placeholder: 'Message Quill…' });
    expect(textbox().placeholder).toBe('Message Quill…');
    fireEvent.change(textbox(), { target: { value: 'hi' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('hi');
  });

  it('a controlled composer shows its value', () => {
    function Controlled() {
      const [value, setValue] = useState('');
      return <Composer label="Message Quill" value={value} onChange={setValue} onSend={none} />;
    }
    render(<Controlled />);
    fireEvent.change(textbox(), { target: { value: 'line one' } });
    expect(textbox().value).toBe('line one');
  });

  it('Enter sends and Shift+Enter does not', () => {
    const onSend = vi.fn();
    renderComposer({ onSend });
    // fireEvent returns false when the handler called preventDefault: Enter never also inserts a line.
    expect(fireEvent.keyDown(textbox(), { key: 'Enter' })).toBe(false);
    expect(onSend).toHaveBeenCalledTimes(1);
    // Shift+Enter is left to the browser, which adds the line.
    expect(fireEvent.keyDown(textbox(), { key: 'Enter', shiftKey: true })).toBe(true);
    expect(onSend).toHaveBeenCalledTimes(1);
    // Other keys pass through.
    expect(fireEvent.keyDown(textbox(), { key: 'a' })).toBe(true);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('Ctrl, Cmd and Alt+Enter send too: only Shift makes Enter a new line', () => {
    // A product decision: Enter with any modifier but Shift is still the send key.
    const onSend = vi.fn();
    renderComposer({ onSend });
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      expect(fireEvent.keyDown(textbox(), { key: 'Enter', ...modifier })).toBe(false);
    }
    expect(onSend).toHaveBeenCalledTimes(3);
  });

  it('holding Enter sends once: the repeats are prevented and ignored', () => {
    const onSend = vi.fn();
    renderComposer({ onSend });
    expect(fireEvent.keyDown(textbox(), { key: 'Enter' })).toBe(false);
    // Auto-repeat while the key is held: no second send, and no stray line either.
    expect(fireEvent.keyDown(textbox(), { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(textbox(), { key: 'Enter', repeat: true })).toBe(false);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('Enter that commits an IME composition never sends (Review Focus 3)', () => {
    const onSend = vi.fn();
    renderComposer({ onSend, value: 'にほんご' });
    // Chrome and Firefox: the committing Enter's keydown says isComposing.
    expect(fireEvent.keyDown(textbox(), { key: 'Enter', isComposing: true })).toBe(true);
    // Safari fires compositionend first, then a keydown whose keyCode is 229.
    expect(fireEvent.keyDown(textbox(), { key: 'Enter', keyCode: 229 })).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('the send key straight after a composition ends sends, in the same task (Android keyboards)', () => {
    vi.useFakeTimers();
    const onSend = vi.fn();
    renderComposer({ onSend, value: 'hello' });
    // Gboard, SwiftKey, Samsung: every word is a composition. The send key ends it, and its keydown (keyCode 13, not
    // composing) arrives in the same task as compositionend. It is the person's Enter: it sends, at once.
    fireEvent.compositionStart(textbox(), { data: '' });
    expect(fireEvent.keyDown(textbox(), { key: 'Enter', keyCode: 13, isComposing: true })).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.compositionEnd(textbox(), { data: 'hello' });
    expect(fireEvent.keyDown(textbox(), { key: 'Enter', keyCode: 13 })).toBe(false);
    expect(onSend).toHaveBeenCalledTimes(1);
    // No deferral is left waiting to change the next Enter.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('compositionend closes the composition: Send after it sends without blurring the field', () => {
    const order: string[] = [];
    renderComposer({ onSend: () => order.push('send') });
    const area = textbox();
    act(() => area.focus());
    area.addEventListener('blur', () => order.push('blur'));
    fireEvent.compositionStart(area, { data: '' });
    fireEvent.compositionEnd(area, { data: 'hello' });
    fireEvent.click(send());
    expect(order).toEqual(['send']);
    expect(document.activeElement).toBe(area);
  });

  it('a composition whose end never arrives is cleared by blur: Send no longer blurs', () => {
    const order: string[] = [];
    renderComposer({ onSend: () => order.push('send') });
    const area = textbox();
    act(() => area.focus());
    fireEvent.compositionStart(area, { data: '' });
    // compositionend never reaches the textarea (the value was reset under it, say); focus leaves and comes back.
    act(() => area.blur());
    act(() => area.focus());
    area.addEventListener('blur', () => order.push('blur'));
    fireEvent.click(send());
    expect(order).toEqual(['send']);
  });

  it('a composition whose end never arrives is cleared when the field is disabled: Send no longer blurs', () => {
    const order: string[] = [];
    const { rerender, props } = renderComposer({ onSend: () => order.push('send') });
    fireEvent.compositionStart(textbox(), { data: '' });
    // Disabled mid-composition (an approval hold): compositionend never comes, and no blur reaches the field.
    rerender(<Composer {...props} disabled />);
    rerender(<Composer {...props} disabled={false} />);
    const area = textbox();
    act(() => area.focus());
    area.addEventListener('blur', () => order.push('blur'));
    fireEvent.click(send());
    expect(order).toEqual(['send']);
  });

  it('Send pressed mid-composition commits the text first: the textarea blurs and takes focus back, then it sends', () => {
    const order: string[] = [];
    renderComposer({ onSend: () => order.push('send') });
    const area = textbox();
    act(() => area.focus());
    area.addEventListener('blur', () => order.push('blur'));
    area.addEventListener('focus', () => order.push('focus'));
    const focus = vi.spyOn(area, 'focus');
    fireEvent.compositionStart(area, { data: '' });
    // A tap on a phone: Send doesn't take focus, so the composition is still open in the field.
    fireEvent.click(send());
    expect(order).toEqual(['blur', 'focus', 'send']);
    expect(document.activeElement).toBe(area);
    // Taking focus back doesn't scroll the page (a phone with the keyboard up).
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('Send pressed with no composition leaves focus where it is', () => {
    const order: string[] = [];
    renderComposer({ onSend: () => order.push('send') });
    const area = textbox();
    act(() => area.focus());
    area.addEventListener('blur', () => order.push('blur'));
    fireEvent.click(send());
    expect(order).toEqual(['send']);
    expect(document.activeElement).toBe(area);
    // Nor when focus is on Send itself (a mouse click, or the keyboard): Send keeps it.
    act(() => send().focus());
    fireEvent.click(send());
    expect(document.activeElement).toBe(send());
  });

  it('Enter does nothing while Send is disabled or busy, or while Stop is shown', () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    const { rerender, props } = renderComposer({ onSend, sendDisabled: true });
    // Still prevented: Enter is the send key, so it never falls back to adding a line.
    expect(fireEvent.keyDown(textbox(), { key: 'Enter' })).toBe(false);
    rerender(<Composer {...props} sendDisabled sendDisabledReason="Write something first." />);
    fireEvent.keyDown(textbox(), { key: 'Enter' });
    rerender(<Composer {...props} sendDisabled={false} busy />);
    fireEvent.keyDown(textbox(), { key: 'Enter' });
    rerender(<Composer {...props} sendDisabled={false} onStop={onStop} />);
    fireEvent.keyDown(textbox(), { key: 'Enter' });
    rerender(<Composer {...props} sendDisabled={false} onStop={onStop} stopping />);
    fireEvent.keyDown(textbox(), { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    // Enter is never a way to stop a reply either.
    expect(onStop).not.toHaveBeenCalled();
  });

  it('a click on Send sends; a click on Stop stops', () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    const { rerender, props } = renderComposer({ onSend });
    fireEvent.click(send());
    expect(onSend).toHaveBeenCalledTimes(1);
    rerender(<Composer {...props} onStop={onStop} />);
    fireEvent.click(stop());
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(stop().type).toBe('button');
  });

  it('Send becomes Stop on the same button, so focus stays (Review Focus 5)', () => {
    const { rerender, props } = renderComposer();
    const before = send();
    act(() => before.focus());
    expect(document.activeElement).toBe(before);

    rerender(<Composer {...props} onStop={none} />);
    expect(stop()).toBe(before);
    expect(document.activeElement).toBe(before);

    rerender(<Composer {...props} onStop={none} stopping />);
    expect(stop()).toBe(before);
    expect(document.activeElement).toBe(before);

    // And back: the turn ended, Stop is Send again, still the same node.
    rerender(<Composer {...props} />);
    expect(send()).toBe(before);
    expect(document.activeElement).toBe(before);
  });

  it('stopping makes Stop busy, not a new label, and never disabled', () => {
    const onStop = vi.fn();
    renderComposer({ onStop, stopping: true });
    const button = stop();
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Stopping' })).toBeNull();
    // A second press while the stop is on its way does nothing.
    fireEvent.click(button);
    expect(onStop).not.toHaveBeenCalled();
  });

  it('Stop is offered even while the textarea is disabled (an approval hold)', () => {
    const onStop = vi.fn();
    renderComposer({ onStop, disabled: true, sendDisabled: true });
    expect(textbox().disabled).toBe(true);
    expect(stop().disabled).toBe(false);
    fireEvent.click(stop());
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('sendDisabled with no reason is a disabled Send', () => {
    const onSend = vi.fn();
    renderComposer({ onSend, sendDisabled: true });
    expect(send().disabled).toBe(true);
    fireEvent.click(send());
    expect(onSend).not.toHaveBeenCalled();
  });

  it('sendDisabledReason keeps Send focusable and described', () => {
    const onSend = vi.fn();
    renderComposer({ onSend, value: '', sendDisabled: true, sendDisabledReason: 'Write a reply first.' });
    const button = send();
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    expect(descriptionText(button)).toContain('Write a reply first.');
    fireEvent.click(button);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('a reason is read only while Send is disabled', () => {
    renderComposer({ sendDisabledReason: 'Write a reply first.' });
    expect(descriptionText(send())).not.toContain('Write a reply first.');
    expect(send().hasAttribute('aria-disabled')).toBe(false);
  });

  it('busy makes the textarea read-only and Send busy; focus can stay on Send', () => {
    const onSend = vi.fn();
    // A caller may hold Send disabled while it sends, too: busy still wins, so the button never drops focus.
    renderComposer({ onSend, busy: true, sendDisabled: true });
    expect(textbox().readOnly).toBe(true);
    expect(textbox().disabled).toBe(false);
    const button = send();
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.disabled).toBe(false);
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('a read-only (busy) textarea carries the muted read-only cue', () => {
    renderComposer({ busy: true });
    expect(textbox().readOnly).toBe(true);
    // The cue is a `:read-only` variant, so it needs no state of its own: it applies whenever the field can't be edited.
    expect(Array.from(textbox().classList)).toContain('read-only:ax-text-fg-muted');
  });

  it('disabled disables the textarea and Attach, and leaves Send to sendDisabled', () => {
    renderComposer({ disabled: true, attach: { accept: 'image/*', onFiles: none } });
    expect(textbox().disabled).toBe(true);
    const attach = screen.getByRole('button', { name: 'Attach a file' }) as HTMLButtonElement;
    expect(attach.disabled).toBe(true);
    expect(fileInput(attach).disabled).toBe(true);
    expect(send().disabled).toBe(false);
  });

  it('attach opens a FilePicker named "Attach a file", before the textarea in DOM order', () => {
    const onFiles = vi.fn();
    renderComposer({ attach: { accept: 'image/png,.pdf', multiple: true, onFiles } });
    const attach = screen.getByRole('button', { name: 'Attach a file' });
    expect(before(attach, textbox())).toBe(true);
    const input = fileInput(attach);
    expect(input.getAttribute('accept')).toBe('image/png,.pdf');
    expect(input.multiple).toBe(true);
    expect(input.getAttribute('aria-hidden')).toBe('true');
    const click = vi.spyOn(input, 'click');
    fireEvent.click(attach);
    expect(click).toHaveBeenCalledTimes(1);
    const a = new File(['a'], 'a.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [a] } });
    expect(onFiles).toHaveBeenCalledWith([a]);
  });

  it('attach.disabled disables only Attach', () => {
    renderComposer({ attach: { accept: 'image/*', onFiles: none, disabled: true } });
    expect((screen.getByRole('button', { name: 'Attach a file' }) as HTMLButtonElement).disabled).toBe(true);
    expect(textbox().disabled).toBe(false);
  });

  it('with no attach there is no Attach and no file input', () => {
    renderComposer();
    expect(screen.queryByRole('button', { name: 'Attach a file' })).toBeNull();
    expect(document.querySelector('input[type=file]')).toBeNull();
  });

  it('with no attach and no tools, the text and the action are all there is in the box', () => {
    renderComposer();
    expect(textbox().parentElement).toBe(group());
    const slot = send().parentElement!;
    expect(slot.parentElement).toBe(group());
    expect(Array.from(group().children)).toEqual([textbox(), slot]);
  });

  it('with attach or tools, they come first, together, in the same row as the text and the action', () => {
    for (const over of [
      { attach: { accept: 'image/*', onFiles: none } },
      { tools: <span>tool</span> },
      { attach: { accept: 'image/*', onFiles: none }, tools: <span>tool</span> },
    ] satisfies Partial<Props>[]) {
      renderComposer(over);
      // The textarea still sits directly in the group: its focus ring reads it there.
      expect(textbox().parentElement).toBe(group());
      const slot = send().parentElement!;
      expect(Array.from(group().children)).toEqual([group().firstElementChild, textbox(), slot]);
      cleanup();
    }
  });

  it('is one row that wraps, with the buttons at the bottom as the text grows', () => {
    renderComposer({ attach: { accept: 'image/*', onFiles: none }, tools: <span>tool</span> });
    expect(Array.from(group().classList)).toEqual(expect.arrayContaining(['ax-flex', 'ax-flex-wrap', 'ax-items-end']));
    // The text fills what is left of its line, and never gets less than the room a row's words keep: with less it takes
    // the next line. stories.spec.ts measures it at 320px.
    expect(Array.from(textbox().classList)).toEqual(expect.arrayContaining(['ax-flex-1', 'ax-min-w-row-words']));
  });

  it('the tools are never wider than the box', () => {
    renderComposer({ tools: <span data-testid="tool">tool</span> });
    const slot = screen.getByTestId('tool').parentElement!;
    expect(slot.parentElement).toBe(group());
    expect(Array.from(slot.classList)).toEqual(expect.arrayContaining(['ax-min-w-none', 'ax-max-w-full']));
  });

  it('a long button among the tools is cut off with an ellipsis, and keeps its whole name', () => {
    const name = 'Customer onboarding and renewals assistant';
    renderComposer({
      tools: (
        <>
          <IconButton label="Add" icon={Plus} />
          <Button>
            <svg data-testid="face" />
            {name}
            <svg data-testid="arrow" />
          </Button>
        </>
      ),
    });
    const button = screen.getByRole('button', { name });
    expect(Array.from(button.classList)).not.toContain('ax-shrink-0');
    const words = within(button).getByText(name);
    expect(Array.from(words.classList)).toEqual(expect.arrayContaining(['ax-min-w-none', 'ax-truncate']));
    // Only the words give way: what is beside them is still there, in order, and so is an icon button's square.
    expect(Array.from(button.children)).toEqual([screen.getByTestId('face'), words, screen.getByTestId('arrow')]);
    expect(Array.from(button.classList)).toContain('own-icons:ax-shrink-0');
    expect(Array.from(screen.getByRole('button', { name: 'Add' }).classList)).toContain('ax-shrink-0');
  });

  it('words and a name in one label are cut as one', () => {
    renderComposer({ tools: <Button>Ask {'Fern'}</Button> });
    const button = screen.getByRole('button', { name: 'Ask Fern' });
    expect(button.children).toHaveLength(1);
    expect(button.firstElementChild!.textContent).toBe('Ask Fern');
  });

  it('error is announced and invalid is separate', () => {
    const { rerender, props } = renderComposer({ error: 'We couldn’t send that.' });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('We couldn’t send that.');
    expect(describedBy(textbox())).toContain(alert.id);
    expect(textbox().getAttribute('aria-invalid')).toBe('true');
    // The message sits below the box, not inside the group.
    expect(group().contains(alert)).toBe(false);

    // A send that failed isn't the text's fault: said, described, not invalid.
    rerender(<Composer {...props} invalid={false} />);
    expect(screen.getByRole('alert').textContent).toBe('We couldn’t send that.');
    expect(textbox().hasAttribute('aria-invalid')).toBe(false);
    expect(describedBy(textbox())).toContain(screen.getByRole('alert').id);

    // No error: no alert and no aria-invalid.
    rerender(<Composer {...props} error={undefined} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(textbox().hasAttribute('aria-invalid')).toBe(false);
  });

  it('has round corners and a faint outline of its own; an invalid one has a danger outline', () => {
    const outline = () => Array.from(group().classList).filter((c) => c.startsWith('ax-border-') && c !== 'ax-border-solid');
    renderComposer();
    expect(outline()).toEqual(['ax-border-line-message']);
    expect(Array.from(group().classList)).toEqual(expect.arrayContaining(['ax-border', 'ax-border-solid', 'ax-rounded-lg']));
    cleanup();
    renderComposer({ error: 'Too long.' });
    expect(outline()).toEqual(['ax-border-status-danger']);
  });

  it('merges a caller aria-describedby after its own', () => {
    render(
      <>
        <p id="hidden-helper">Quill reads your replies.</p>
        <Composer
          label="Message Quill"
          hideLabel
          value=""
          onChange={none}
          onSend={none}
          description="It’s paused."
          error="Too long."
          aria-describedby="hidden-helper"
        />
      </>,
    );
    expect(descriptionText(textbox())).toEqual(['It’s paused.', 'Too long.', 'Quill reads your replies.']);
    // The description, like the error, sits below the box.
    expect(group().contains(document.getElementById(describedBy(textbox())[0]!))).toBe(false);
  });

  it('forwards fieldRef and actionRef; actionRef keeps its node across Send and Stop', () => {
    const fieldRef = createRef<HTMLTextAreaElement>();
    const actionRef = createRef<HTMLButtonElement>();
    const { rerender, props } = renderComposer({ fieldRef, actionRef });
    expect(fieldRef.current).toBe(textbox());
    expect(actionRef.current).toBe(send());
    const node = actionRef.current;
    rerender(<Composer {...props} onStop={none} />);
    expect(actionRef.current).toBe(node);
    expect(actionRef.current).toBe(stop());
  });

  it('grows with its text without an inline style: field-sizing, capped height, and rows from the line count', () => {
    const { rerender, props } = renderComposer({ value: '' });
    const el = textbox();
    expect(el.classList.contains('ax-field-sizing-content')).toBe(true);
    expect(el.classList.contains('md:ax-max-h-composer')).toBe(true);
    expect(el.classList.contains('ax-overflow-y-auto')).toBe(true);
    expect(el.classList.contains('ax-resize-none')).toBe(true);
    // The fallback where field-sizing is unsupported: one row per line the person typed.
    expect(el.rows).toBe(1);
    rerender(<Composer {...props} value={'one\ntwo\nthree'} />);
    expect(el.rows).toBe(3);
    rerender(<Composer {...props} value="one" />);
    expect(el.rows).toBe(1);
    expect(document.querySelector('[style]')).toBeNull();
  });

  it('caps its height lower on a phone: a quarter of the viewport or 200px below md, 40% or 320px from md', () => {
    renderComposer();
    const cls = Array.from(textbox().classList);
    expect(cls).toContain('ax-max-h-composer-phone');
    expect(cls).toContain('md:ax-max-h-composer');
    // The unprefixed desktop cap would override the phone one below md.
    expect(cls).not.toContain('ax-max-h-composer');
  });

  it('its text is 16px below md, so focusing it never zooms the page in iOS Safari, and body size from md', () => {
    renderComposer();
    const cls = Array.from(textbox().classList);
    expect(cls).toContain('ax-text-body-touch');
    // The body role would set 15px below md too.
    expect(cls).not.toContain('ax-text-body');
    // One class, one rule, no @media in ui.css: the size is a theme variable that changes at md (theme-css.test). A
    // ui.css @media font-size rule would lose to a text class composites.css re-emits (channel-web composites-css.test).
    expect(cssRule('.ax-text-body-touch')).toEqual({
      media: '',
      decls: {
        'font-size': 'var(--ax-text-body-touch-size)',
        'line-height': 'var(--ax-text-body-line)',
        'font-weight': 'var(--ax-text-body-weight)',
      },
    });
  });

  it('the return key on a phone keyboard reads "send"', () => {
    renderComposer();
    expect(textbox().getAttribute('enterkeyhint')).toBe('send');
  });

  it('is one box everywhere: only its text makes it taller', () => {
    renderComposer({ attach: { accept: 'image/*', onFiles: none }, tools: <span>tool</span> });
    for (const el of [group(), ...Array.from(group().children)]) {
      expect(Array.from(el.classList).filter((c) => /(^|:)ax-(min-)?h-/.test(c)), el.tagName).toEqual([]);
    }
    expect(cssRule('.ax-min-h-composer-roomy')).toBeUndefined();
  });

  // The field is as tall as what is in it, and a hint counts: on a phone a long one would make an empty box three lines.
  it('a long hint is cut off with an ellipsis, not wrapped', () => {
    renderComposer({ value: '', placeholder: 'Ask for something — or just say hi to get started' });
    expect(Array.from(textbox().classList)).toContain('placeholder:ax-truncate');
    // Chromium reads the ellipsis from the field, Safari from the hint.
    expect(Array.from(textbox().classList)).toContain('ax-text-ellipsis');
  });

  it('rings the box only while the textarea has focus, never around a focused button', () => {
    renderComposer({ attach: { accept: 'image/*', onFiles: none } });
    const cls = Array.from(group().classList);
    expect(cls).toContain('focus-control:ax-outline');
    expect(cls.some((c) => c.startsWith('focus-within:'))).toBe(false);
  });

  it('the label is isolated, inert text', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    render(<Composer label={hostile} value="" onChange={none} onSend={none} />);
    expect(document.querySelector('img')).toBeNull();
    const area = screen.getByRole('textbox', { name: hostile });
    const bdi = document.querySelector(`label[for="${area.id}"] bdi`)!;
    expect(bdi.textContent).toBe(hostile);
    expect(within(screen.getByRole('group', { name: hostile })).getByRole('textbox')).toBe(area);
  });
});
