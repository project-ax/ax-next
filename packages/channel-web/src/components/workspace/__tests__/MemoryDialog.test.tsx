/** The one dialog to correct or forget a memory. What a correction or a Forget then does is its caller's. */
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HttpError } from '@/lib/http';
import { freezeClock, thawClock } from '@/test-utils/time';
import { MemoryDialog, type MemoryTarget } from '../MemoryDialog';

const boston = { id: 'm1', aboutText: 'you', relation: 'lives_in', value: 'Boston', when: '2026-09-01T12:00:00.000Z' };
const move = { id: 'm2', aboutText: 'you', relation: 'plans', value: 'The user wants to move to Denver', when: '2026-08-15T12:00:00.000Z' };
const one: MemoryTarget = { text: 'Lives in: Boston', memories: [boston] };
const two: MemoryTarget = { text: 'You live in Boston, and want to move to Denver.', memories: [boston, move] };
const harbor = { id: 'harbor', name: 'Harbor Dental' };

const onSave = vi.fn<(text: string) => Promise<void>>();
const onForget = vi.fn<() => Promise<void>>();
const onForgetThing = vi.fn<() => Promise<void>>();
const onClose = vi.fn();

type Extra = Partial<Pick<Parameters<typeof MemoryDialog>[0], 'onForgetThing'>>;
/** A page with two things to open it on. A save or a forget takes the opener away, and draws what came of it. */
function Host({ targets, ...extra }: { targets: MemoryTarget[] } & Extra) {
  const [target, setTarget] = useState<MemoryTarget | null>(null);
  const [came, setCame] = useState('');
  const line = useRef<HTMLParagraphElement>(null);
  const done = <A extends unknown[]>(say: string, run: (...args: A) => Promise<void>) => async (...args: A) => {
    await run(...args);
    setCame(say);
  };
  return (
    <>
      {came === '' && targets.map((t, i) => <button key={i} onClick={() => setTarget(t)}>{`Open ${i}`}</button>)}
      {came !== '' && <p ref={line} tabIndex={-1}>{came}</p>}
      <MemoryDialog
        agentName="Juniper"
        // A caller may well build it anew each time it draws.
        target={target === null ? null : { ...target }}
        onClose={() => {
          onClose();
          setTarget(null);
        }}
        onSave={done('Saved', onSave)}
        onForget={done('Forgotten', onForget)}
        outcomeLine={line}
        {...extra}
        {...(extra.onForgetThing !== undefined ? { onForgetThing: done('All forgotten', extra.onForgetThing) } : {})}
      />
    </>
  );
}

const open = (i = 0) => {
  const opener = screen.getByRole('button', { name: `Open ${i}` });
  opener.focus();
  fireEvent.click(opener);
};
const show = (target: MemoryTarget, extra: Extra = {}) => {
  render(<Host targets={[target]} {...extra} />);
  open();
};
const dialog = () => screen.getByRole('dialog', { name: 'Is this right?' });
const queryDialog = () => screen.queryByRole('dialog');
const field = () => within(dialog()).getByRole('textbox', { name: 'What Juniper should remember' });
const button = (name: string) => within(dialog()).getByRole('button', { name });
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const press = (name: string) => act(async () => void fireEvent.click(button(name)));
/** Something that takes until it is told how it went. */
const later = () => {
  let settle!: { resolve: () => void; reject: (e: Error) => void };
  const promise = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
  return { promise, resolve: () => act(async () => settle.resolve()), reject: () => act(async () => settle.reject(new Error('down'))) };
};

const NOT_SAVED = 'We couldn’t save this. Your words are still here.';
const NOT_FORGOTTEN = 'We couldn’t forget this. Try again.';

beforeEach(() => {
  freezeClock();
  vi.resetAllMocks();
  onSave.mockResolvedValue();
  onForget.mockResolvedValue();
  onForgetThing.mockResolvedValue();
});
afterEach(thawClock);

describe('correcting a memory', () => {
  it('starts with what is there now, and with the keyboard in it', () => {
    show(one);
    expect(field()).toHaveValue('Lives in: Boston');
    expect(field()).toHaveFocus();
    expect(field()).toHaveAttribute('rows', '3');
  });

  it('there is nothing to save until the words are others, and some', () => {
    show(one);
    expect(button('Save')).toBeDisabled();
    for (const same of ['', '  \n ', ' Lives in: Boston ']) {
      type(same);
      expect(button('Save')).toBeDisabled();
    }
    type('Lives in: Denver');
    expect(button('Save')).toBeEnabled();
  });

  it('saves the words without the space around them, closes, and lands on what came of it', async () => {
    show(one);
    type('  You live in Denver.\n');
    await press('Save');
    expect(onSave.mock.calls).toEqual([['You live in Denver.']]);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(queryDialog()).toBeNull();
    await waitFor(() => expect(screen.getByText('Saved')).toHaveFocus());
    expect(onForget).not.toHaveBeenCalled();
  });

  it('when it can’t be saved, the words stay, and it can be tried again', async () => {
    onSave.mockRejectedValueOnce(new HttpError('/x', 500));
    show(one);
    type('Lives in: Denver');
    await press('Save');
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(NOT_SAVED);
    expect(field()).toHaveValue('Lives in: Denver');
    expect(onClose).not.toHaveBeenCalled();
    const again = later();
    onSave.mockReturnValueOnce(again.promise);
    await press('Save');
    expect(within(dialog()).queryByRole('alert')).toBeNull();
    await again.resolve();
    expect(queryDialog()).toBeNull();
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  // Trying the same again would never work, so it says what would. By the status alone: a message is for whoever reads a log.
  // The words live nowhere else, so it doesn't send anybody to reload the page without them.
  const NOT_YOURS =
    'We couldn’t save this. You may not be able to change this memory any more. Copy your words, then reload the page to see what’s there now.';
  it.each([
    [409, 'This memory has changed in the meantime, so we couldn’t save this. Copy your words, then reload the page to see what’s there now.'],
    [403, NOT_YOURS],
    [404, NOT_YOURS],
    [400, 'We couldn’t save this. It’s too long, or it has a character we can’t store. Your words are still here.'],
    [401, NOT_SAVED],
    [429, NOT_SAVED],
    [503, NOT_SAVED],
  ])('refused with %s, it says why, and keeps the words', async (status, said) => {
    onSave.mockRejectedValueOnce(new HttpError('/x', status, 'memory-changed: 409 400 403'));
    show(one);
    type('Lives in: Denver');
    await press('Save');
    expect(within(dialog()).getByRole('alert').textContent).toBe(said);
    expect(field()).toHaveValue('Lives in: Denver');
  });
  it('no answer at all may work the next time', async () => {
    onSave.mockRejectedValueOnce(Object.assign(new Error('down'), { status: 409 }));
    show(one);
    type('Lives in: Denver');
    await press('Save');
    expect(within(dialog()).getByRole('alert').textContent).toBe(NOT_SAVED);
  });

  it('while it saves, nothing else can be pressed', async () => {
    const save = later();
    onSave.mockReturnValueOnce(save.promise);
    show({ ...one, thing: harbor }, { onForgetThing });
    type('Lives in: Denver');
    await press('Save');
    for (const name of ['Forget this', 'Forget all of “Harbor Dental”', 'Cancel']) expect(button(name)).toBeDisabled();
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    await save.resolve();
    expect(queryDialog()).toBeNull();
  });

  it('the space around what was there is no change', () => {
    show({ ...one, text: 'Lives in: Boston \n' });
    expect(button('Save')).toBeDisabled();
  });

  it('a save that came through after its caller closed it doesn’t move the keyboard later', async () => {
    const save = later();
    onSave.mockReturnValueOnce(save.promise);
    const line = { current: null as HTMLElement | null };
    const page = (target: MemoryTarget | null) => (
      <>
        <p ref={(el) => void (line.current = el)} tabIndex={-1}>Saved before</p>
        <MemoryDialog agentName="Juniper" onClose={onClose} onSave={onSave} onForget={onForget} outcomeLine={line} target={target} />
      </>
    );
    const { rerender } = render(page(one));
    type('Lives in: Denver');
    await press('Save');
    const focusHasGoneBack = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    rerender(page(null));
    await focusHasGoneBack();
    await save.resolve();
    rerender(page(two));
    rerender(page(null));
    await focusHasGoneBack();
    expect(queryDialog()).toBeNull();
    expect(screen.getByText('Saved before')).not.toHaveFocus();
  });

  it('Cancel and Escape change nothing, and give the keyboard back', async () => {
    show(one);
    for (const leave of [() => fireEvent.click(button('Cancel')), () => fireEvent.keyDown(dialog(), { key: 'Escape' })]) {
      type('Something else');
      leave();
      expect(queryDialog()).toBeNull();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Open 0' })).toHaveFocus());
      open();
      // What was typed and left isn't what is there now.
      expect(field()).toHaveValue('Lives in: Boston');
    }
    expect(onSave).not.toHaveBeenCalled();
    expect(onForget).not.toHaveBeenCalled();
  });

  it('keeps what somebody types while the page around it draws again', () => {
    const props = { agentName: 'Juniper', onClose, onSave, onForget };
    const { rerender } = render(<MemoryDialog {...props} target={{ ...one }} />);
    type('Lives in: Den');
    rerender(<MemoryDialog {...props} target={{ ...one }} />);
    expect(field()).toHaveValue('Lives in: Den');
  });
});

describe('given another memory while it is open', () => {
  const page = (target: MemoryTarget | null) => (
    <MemoryDialog agentName="Juniper" onClose={onClose} onSave={onSave} onForget={onForget} target={target} />
  );
  const denver: MemoryTarget = { text: 'Lives in: Denver', memories: [{ ...boston, id: 'm3', value: 'Denver' }] };

  it('starts afresh', async () => {
    onForget.mockRejectedValueOnce(new Error('down'));
    const { rerender } = render(page(one));
    type('Lives in: Leeds');
    await press('Forget this');
    expect(within(dialog()).getByRole('alert')).toBeInTheDocument();

    rerender(page(denver));
    expect(field()).toHaveValue('Lives in: Denver');
    expect(field()).toHaveFocus();
    expect(within(dialog()).queryByRole('alert')).toBeNull();
    expect(button('Save')).toBeDisabled();
  });

  it.each(['Save', 'Forget this'])('what comes of the one before doesn’t touch it: %s', async (name) => {
    for (const how of ['resolve', 'reject'] as const) {
      const answer = later();
      (name === 'Save' ? onSave : onForget).mockReturnValueOnce(answer.promise);
      const { rerender, unmount } = render(page(one));
      type('Lives in: Leeds');
      await press(name);
      rerender(page(denver));
      type('Lives in: Denver, Colorado');
      await answer[how]();
      expect(field()).toHaveValue('Lives in: Denver, Colorado');
      expect(within(dialog()).queryByRole('alert')).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      unmount();
    }
  });
});

describe('forgetting a memory', () => {
  it('is one press, without a question, and lands on what came of it', async () => {
    show(one);
    await press('Forget this');
    expect(onForget).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(queryDialog()).toBeNull();
    await waitFor(() => expect(screen.getByText('Forgotten')).toHaveFocus());
    expect(onSave).not.toHaveBeenCalled();
  });

  it('while it forgets, nothing else can be pressed, and it can’t be left', async () => {
    const forget = later();
    onForget.mockReturnValueOnce(forget.promise);
    show({ ...one, thing: harbor }, { onForgetThing });
    type('Lives in: Denver');
    await press('Forget this');
    expect(button('Forget this')).toHaveAttribute('aria-busy', 'true');
    expect(button('Forget all of “Harbor Dental”')).toBeDisabled();
    expect(button('Forget all of “Harbor Dental”')).not.toHaveAttribute('aria-busy');
    expect(button('Save')).toBeDisabled();
    expect(field()).toBeDisabled();
    await press('Forget this');
    await press('Cancel');
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    await forget.resolve();
    expect(onForget).toHaveBeenCalledTimes(1);
    expect(queryDialog()).toBeNull();
  });

  it('when that fails, it says so, keeps the words and the keyboard, and can be tried again', async () => {
    onForget.mockRejectedValueOnce(new HttpError('/x', 500));
    show(one);
    type('Lives in: Denver');
    button('Forget this').focus();
    await press('Forget this');
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(NOT_FORGOTTEN);
    expect(button('Forget this')).toHaveFocus();
    expect(field()).toHaveValue('Lives in: Denver');
    expect(button('Save')).toBeEnabled();

    const forget = later();
    onForget.mockReturnValueOnce(forget.promise);
    await press('Forget this');
    expect(within(dialog()).queryByRole('alert')).toBeNull();
    await forget.resolve();
    expect(queryDialog()).toBeNull();
  });

  const NOT_YOURS = 'We couldn’t forget this. You may not be able to change this memory any more. Reload the page to see what’s there now.';
  it.each([
    [403, NOT_YOURS],
    [404, NOT_YOURS],
    [400, NOT_FORGOTTEN],
    [409, 'This memory has changed in the meantime, so we couldn’t forget it. Reload the page to see what’s there now.'],
    [500, NOT_FORGOTTEN],
  ])('refused with %s, it says what can be done, and keeps the words', async (status, said) => {
    onForgetThing.mockRejectedValueOnce(new HttpError('/x', status));
    onForget.mockRejectedValueOnce(new HttpError('/x', status));
    show({ ...one, thing: harbor }, { onForgetThing });
    type('Lives in: Denver');
    for (const name of ['Forget this', 'Forget all of “Harbor Dental”']) {
      await press(name);
      expect(within(dialog()).getByRole('alert').textContent).toBe(said);
      expect(field()).toHaveValue('Lives in: Denver');
    }
  });

  it('it says so in sight, however much there is above it', async () => {
    const seen = vi.fn();
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { seen(this.textContent); });
    onForget.mockRejectedValueOnce(new Error('down'));
    show(two);
    await press('Forget this');
    expect(seen.mock.calls).toEqual([[NOT_FORGOTTEN]]);
  });

  it('says only how the last one failed, whichever that was', async () => {
    onForget.mockRejectedValue(new Error('down'));
    onSave.mockRejectedValue(new Error('down'));
    show(one);
    type('Lives in: Denver');
    const said = () => within(dialog()).getAllByRole('alert').map((el) => el.textContent);
    for (const [name, failure] of [['Forget this', NOT_FORGOTTEN], ['Save', NOT_SAVED], ['Forget this', NOT_FORGOTTEN]] as const) {
      button(name).focus();
      await press(name);
      expect(said()).toEqual([failure]);
      // Where it can be tried again.
      expect(button(name)).toHaveFocus();
    }
  });

  it('a save that failed after its caller closed it is about nothing on screen either', async () => {
    const save = later();
    onSave.mockReturnValueOnce(save.promise);
    const props = { agentName: 'Juniper', onClose, onSave, onForget };
    const { rerender } = render(<MemoryDialog {...props} target={one} />);
    type('Lives in: Denver');
    await press('Save');
    rerender(<MemoryDialog {...props} target={null} />);
    rerender(<MemoryDialog {...props} target={two} />);
    await save.reject();
    expect(within(dialog()).queryByRole('alert')).toBeNull();
  });

  it('opened again, it has forgotten that it failed', async () => {
    onForget.mockRejectedValueOnce(new Error('down'));
    show(one);
    await press('Forget this');
    fireEvent.click(button('Cancel'));
    open();
    expect(within(dialog()).queryByRole('alert')).toBeNull();
  });

  it('an answer that comes after its caller closed it is about nothing on screen', async () => {
    const forget = later();
    const props = { agentName: 'Juniper', onClose, onSave, onForget };
    onForget.mockReturnValueOnce(forget.promise);
    const { rerender } = render(<MemoryDialog {...props} target={one} />);
    await press('Forget this');
    rerender(<MemoryDialog {...props} target={null} />);
    rerender(<MemoryDialog {...props} target={two} />);
    expect(button('Forget this')).not.toHaveAttribute('aria-busy');
    await forget.resolve();
    expect(onClose).not.toHaveBeenCalled();

    const again = later();
    onForget.mockReturnValueOnce(again.promise);
    await press('Forget this');
    rerender(<MemoryDialog {...props} target={null} />);
    rerender(<MemoryDialog {...props} target={one} />);
    await again.reject();
    expect(within(dialog()).queryByRole('alert')).toBeNull();
  });
});

describe('forgetting all of one thing', () => {
  it('is only there for a thing that can be', () => {
    show({ ...one, thing: harbor });
    expect(within(dialog()).queryByRole('button', { name: /^Forget all/ })).toBeNull();
  });
  it('isn’t there without a thing', () => {
    show(one, { onForgetThing });
    expect(within(dialog()).queryByRole('button', { name: /^Forget all/ })).toBeNull();
  });

  it('is one press too, for all of it', async () => {
    const forget = later();
    onForgetThing.mockReturnValueOnce(forget.promise);
    show({ ...one, thing: harbor }, { onForgetThing });
    await press('Forget all of “Harbor Dental”');
    expect(button('Forget all of “Harbor Dental”')).toHaveAttribute('aria-busy', 'true');
    expect(button('Forget this')).toBeDisabled();
    expect(button('Forget this')).not.toHaveAttribute('aria-busy');
    await forget.resolve();
    expect(onForgetThing).toHaveBeenCalledTimes(1);
    expect(onForget).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText('All forgotten')).toHaveFocus());
  });

  it('a long name is cut on the button, and whole to a screen reader', () => {
    const name = 'Harbor Dental and its partners in the towns along the northern coast of the island';
    show({ ...one, thing: { id: 'h', name } }, { onForgetThing });
    expect(button(`Forget all of “${name}”`)).toHaveTextContent(/^Forget all of “Harbor Dental and…”$/);
  });

  // These characters are twice as wide.
  it.each([
    ['Han and Hiragana', '港歯科医院とその提携先の北海岸の町々', '港歯科医院とその提携…'],
    ['Katakana, with its long vowels', 'ハーバーデンタルクリニック', 'ハーバーデンタルクリ…'],
    ['Hangul, at a word', '하버 치과와 북쪽 해안 마을의 협력 병원', '하버 치과와 북쪽…'],
    ['ten of them, all there is', '港歯科医院予約受付係', '港歯科医院予約受付係'],
    ['with Latin after them', '港歯科 booking and more', '港歯科 booking and…'],
  ])('a long name in a wide script is cut sooner: %s', (_script, name, shown) => {
    show({ ...one, thing: { id: 'h', name } }, { onForgetThing });
    expect(button(`Forget all of “${name}”`).textContent).toBe(`Forget all of “${shown}”`);
  });
});

describe('what it came from', () => {
  it('one memory, word for word: only how and when', () => {
    show(one);
    expect(dialog()).toHaveTextContent('From a chat · Sep 1 (');
    expect(within(dialog()).queryByRole('list')).toBeNull();
  });
  it('one that a person wrote', () => {
    show({ ...one, memories: [{ ...boston, savedBy: 'person' }] });
    expect(dialog()).toHaveTextContent('Saved by a person · Sep 1 (');
  });
  it('one that the agent noted came from a chat', () => {
    show({ ...one, memories: [{ ...boston, savedBy: 'agent' }] });
    expect(dialog()).toHaveTextContent('From a chat · Sep 1 (');
  });
  it('without a date it can read, it says how', () => {
    show({ ...one, memories: [{ ...boston, when: 'soon' }] });
    expect(within(dialog()).getByText('From a chat')).toBeInTheDocument();
  });

  it('a day to come is what it is about, not when it was noted', () => {
    show({ ...one, memories: [{ ...boston, when: '2999-02-26T00:00:00.000Z' }] });
    expect(within(dialog()).getByText('From a chat')).toBeInTheDocument();
  });
  it('a day without a time is that day, wherever one is', () => {
    show({ ...one, memories: [{ ...boston, when: '2020-02-26T00:00:00.000Z' }] });
    expect(within(dialog()).getByText('From a chat · Feb 26, 2020')).toBeInTheDocument();
  });
  it('several, one of them about a day to come: nothing under that one', () => {
    show({ ...two, memories: [boston, { ...move, when: '2999-02-26T00:00:00.000Z' }] });
    const [first, second] = within(within(dialog()).getByRole('list')).getAllByRole('listitem');
    expect(first).toHaveTextContent('Sep 1');
    expect(second!.textContent).toBe('You want to move to Denver');
  });

  it('several: each with its date', () => {
    show(two);
    const list = within(dialog()).getByRole('list', { name: 'What this is based on' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => [row.textContent?.includes('Sep 1'), row.textContent?.includes('Aug 15')])).toEqual([[true, false], [false, true]]);
    expect(within(rows[0]!).getByText('Lives in: Boston')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('You want to move to Denver')).toBeInTheDocument();
    expect(within(dialog()).getByText('What this is based on')).toBeInTheDocument();
  });
  it('two that say the same are two', () => {
    show({ ...one, memories: [boston, { ...boston, id: 'm3' }] });
    expect(within(dialog()).getAllByRole('listitem')).toHaveLength(2);
  });
  it('one that reads otherwise is listed, up to 200 characters', () => {
    const value = `Moved ${'and moved '.repeat(30)}`.trim();
    show({ text: 'You moved a lot.', memories: [{ ...move, value }] });
    const [row] = within(within(dialog()).getByRole('list')).getAllByRole('listitem');
    const text = within(row!).getByText(/^Moved/).textContent!;
    expect(text).toHaveLength(200);
    expect(text).toMatch(/ moved and…$/);
  });
  it('typed by hand, or from who knows whose chat: it says neither', () => {
    show({ ...two, memories: [{ ...boston, savedBy: 'person' }, move] });
    expect(within(dialog()).getByRole('list', { name: 'What this is based on' })).toBeInTheDocument();
    expect(dialog()).not.toHaveTextContent('chat');
  });
  it('nothing to go by, nothing said', () => {
    show({ text: 'You live in Boston.', memories: [] });
    expect(dialog()).not.toHaveTextContent('chat');
    expect(within(dialog()).queryByRole('list')).toBeNull();
  });

  it('markup in a memory is text', () => {
    const value = '<b>Boston</b><img src=x onerror=alert(1)>';
    show({ text: 'x', memories: [{ ...boston, value }] });
    expect(within(dialog()).getByText(`Lives in: ${value}`)).toBeInTheDocument();
    expect(within(dialog()).queryByRole('img')).toBeNull();
  });
});
