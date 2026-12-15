// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell, ConfirmAction, Form, SaveBar, SettingsPage, TextField } from '../index.js';

// As page.test.tsx: a ResizeObserver that hands every observed callback to the test, and a layout where the bar root
// is `barHeight` tall (56 unless a test changes it) and the page header 96.
let observed: Array<() => void> = [];
const originalObserver = globalThis.ResizeObserver;
let barHeight = 56;
const heights = new Map<Element, number>();

beforeEach(() => {
  observed = [];
  barHeight = 56;
  heights.clear();
  globalThis.ResizeObserver = class {
    private readonly cb: () => void;
    constructor(cb: () => void) {
      this.cb = cb;
    }
    observe() {
      observed.push(this.cb);
    }
    unobserve() {}
    disconnect() {
      observed = observed.filter((cb) => cb !== this.cb);
    }
  } as unknown as typeof ResizeObserver;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    let h = 0;
    if (heights.has(this)) h = heights.get(this)!;
    else if (this.dataset['part'] === 'save-bar') h = barHeight;
    else if (this.tagName === 'HEADER') h = 96;
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: h, width: 0, height: h, toJSON: () => ({}) } as DOMRect;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  globalThis.ResizeObserver = originalObserver;
});

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const bars = () => Array.from(document.querySelectorAll<HTMLElement>('[data-part="save-bar"]'));
// The scroller is the frame's outermost element: it holds the column, which holds the header.
const scroller = () => document.querySelector('header')!.parentElement!.parentElement!;
const noop = () => {};

describe('SaveBar', () => {
  it('renders nothing while dirty is false', () => {
    const { container } = render(<SaveBar dirty={false} onDiscard={noop} onSave={noop} />);
    expect(container.innerHTML).toBe('');
  });

  it('shows "Unsaved changes", then Discard, then Save', () => {
    render(<SaveBar dirty onDiscard={noop} onSave={noop} />);
    const [bar] = bars();
    const words = screen.getByText('Unsaved changes');
    const discard = button('Discard');
    const save = button('Save');
    expect(bar!.contains(words) && bar!.contains(discard) && bar!.contains(save)).toBe(true);
    expect(words.compareDocumentPosition(discard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(discard.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // A text node, not a label or a live region.
    expect(words.closest('[aria-live],[role="status"],[role="region"]')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });

  it('click mode: Save is type=button and calls onSave once; Discard calls onDiscard', () => {
    const onSave = vi.fn();
    const onDiscard = vi.fn();
    render(<SaveBar dirty onDiscard={onDiscard} onSave={onSave} />);
    expect(button('Save').type).toBe('button');
    fireEvent.click(button('Save'));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onDiscard).not.toHaveBeenCalled();
    fireEvent.click(button('Discard'));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("submit mode: without onSave, Save submits the enclosing package Form once, and Discard doesn't submit", () => {
    const onSubmit = vi.fn();
    const onDiscard = vi.fn();
    render(
      <Form onSubmit={onSubmit}>
        <TextField label="Name" />
        <SaveBar dirty onDiscard={onDiscard} />
      </Form>,
    );
    expect(button('Save').type).toBe('submit');
    expect(button('Discard').type).toBe('button');
    fireEvent.click(button('Save'));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Discard'));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('busy: Save is aria-busy and aria-disabled, keeps focus, and a click or Enter calls nothing; Discard is disabled', () => {
    const onSave = vi.fn();
    const onSubmit = vi.fn();
    const { rerender } = render(<SaveBar dirty onDiscard={noop} onSave={onSave} />);
    button('Save').focus();
    rerender(<SaveBar dirty busy onDiscard={noop} onSave={onSave} />);
    const save = button('Save');
    expect(save.getAttribute('aria-busy')).toBe('true');
    expect(save.getAttribute('aria-disabled')).toBe('true');
    expect(save.disabled).toBe(false);
    expect(document.activeElement).toBe(save);
    expect(button('Discard').disabled).toBe(true);
    // Enter on a button is a keydown and then its click (jsdom doesn't synthesise the click).
    fireEvent.keyDown(save, { key: 'Enter' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(save);

    // Submit mode: Enter in a field submits through a click on the form's first submit button (the browser's implicit
    // submission; jsdom doesn't perform it, so the click stands in for it), and busy swallows that click.
    rerender(
      <Form onSubmit={onSubmit}>
        <TextField label="Name" />
        <SaveBar dirty busy onDiscard={noop} />
      </Form>,
    );
    fireEvent.click(button('Save'));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('disabled: Save is disabled, Discard is not', () => {
    render(<SaveBar dirty disabled onDiscard={noop} onSave={noop} />);
    expect(button('Save').disabled).toBe(true);
    expect(button('Discard').disabled).toBe(false);
  });
});

describe('SaveBar inside a page frame', () => {
  const page = (children: ReactNode, compact = false) => (
    <AppShell compact={compact} sidebar={<div />} navLabel="Navigation">
      <SettingsPage title="Storage">{children}</SettingsPage>
    </AppShell>
  );

  it("inside a SettingsPage: the scroller's scroll-padding-bottom is 56px while the bar shows, follows its size, and clears when it hides", () => {
    const { rerender } = render(page(<SaveBar dirty={false} onDiscard={noop} onSave={noop} />));
    expect(scroller().style.scrollPaddingBottom).toBe('');
    rerender(page(<SaveBar dirty onDiscard={noop} onSave={noop} />));
    expect(scroller().style.scrollPaddingBottom).toBe('56px');
    barHeight = 104;
    act(() => observed.forEach((cb) => cb()));
    expect(scroller().style.scrollPaddingBottom).toBe('104px');
    rerender(page(<SaveBar dirty={false} onDiscard={noop} onSave={noop} />));
    expect(scroller().style.scrollPaddingBottom).toBe('');
    // The header's padding is the frame's own, untouched.
    expect(scroller().style.scrollPaddingTop).toBe('96px');
  });

  it('a bar that mounts dirty sets the padding on the first render', () => {
    render(page(<SaveBar dirty onDiscard={noop} onSave={noop} />));
    expect(scroller().style.scrollPaddingBottom).toBe('56px');
  });

  it("two bars: the padding is the taller one's, and the other's once that one hides", () => {
    function Two({ tallDirty }: { tallDirty: boolean }) {
      return (
        <>
          <SaveBar dirty onDiscard={noop} onSave={noop} />
          <SaveBar dirty={tallDirty} onDiscard={noop} onSave={noop} />
        </>
      );
    }
    // The second bar to mount is the taller one.
    const { rerender } = render(page(<Two tallDirty={false} />));
    expect(scroller().style.scrollPaddingBottom).toBe('56px');
    rerender(page(<Two tallDirty />));
    const [, tall] = bars();
    heights.set(tall!, 120);
    act(() => observed.forEach((cb) => cb()));
    expect(scroller().style.scrollPaddingBottom).toBe('120px');
    rerender(page(<Two tallDirty={false} />));
    expect(scroller().style.scrollPaddingBottom).toBe('56px');
  });

  it('compact: the padding still applies, and a compact flip keeps the bar, the field and its draft (the same DOM nodes)', () => {
    const body = (
      <>
        <TextField label="Name" />
        <SaveBar dirty onDiscard={noop} onSave={noop} />
      </>
    );
    const { rerender } = render(page(body));
    const field = screen.getByLabelText('Name') as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'Quill' } });
    const [bar] = bars();
    const frame = scroller();
    rerender(page(body, true));
    expect(scroller()).toBe(frame);
    expect(bars()[0]).toBe(bar);
    expect(screen.getByLabelText('Name')).toBe(field);
    expect(field.value).toBe('Quill');
    expect(frame.style.scrollPaddingBottom).toBe('56px');
    rerender(page(body));
    expect(frame.style.scrollPaddingBottom).toBe('56px');
  });

  it('outside a page frame: it renders and sets no padding anywhere', () => {
    const { container } = render(
      <div>
        <SaveBar dirty onDiscard={noop} onSave={noop} />
      </div>,
    );
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    expect(container.innerHTML).not.toContain('scroll-padding');
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('*'))) expect(el.style.scrollPaddingBottom).toBe('');
  });
});

// A field with a saved value, and the bar. `lockWhileBusy` disables the field during a save (Instructions does).
function Editor({
  onSave,
  lockWhileBusy = false,
  keepFieldDisabled = false,
  removeFieldOnSave = false,
  confirm = false,
}: {
  onSave?: (finish: () => void) => void;
  lockWhileBusy?: boolean;
  keepFieldDisabled?: boolean;
  removeFieldOnSave?: boolean;
  confirm?: boolean;
}) {
  const [saved, setSaved] = useState('Juniper');
  const [draft, setDraft] = useState('Juniper');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [gone, setGone] = useState(false);
  const finish = () => {
    setSaved(draft);
    setBusy(false);
    if (removeFieldOnSave) setGone(true);
  };
  const save = () => {
    if (confirm) {
      setAsking(true);
      return;
    }
    setBusy(true);
    if (onSave) onSave(finish);
    else finish();
  };
  return (
    <div>
      {gone ? null : (
        <TextField label="Name" value={draft} onChange={setDraft} disabled={keepFieldDisabled || (lockWhileBusy && busy)} />
      )}
      <TextField label="Elsewhere" />
      <SaveBar dirty={draft !== saved} busy={busy} onDiscard={() => setDraft(saved)} onSave={save} />
      {confirm ? (
        <ConfirmAction
          open={asking}
          onOpenChange={setAsking}
          tone="neutral"
          title="Save these changes?"
          confirmLabel="Save"
          onConfirm={() => finish()}
        />
      ) : null}
    </div>
  );
}

const field = (name = 'Name') => screen.getByLabelText(name) as HTMLInputElement;

// Tab from the field to a bar button: focus moves with the field as the related target.
function tabInto(name: 'Save' | 'Discard') {
  const target = button(name);
  act(() => target.focus());
  return target;
}

function edit(value: string) {
  act(() => field().focus());
  fireEvent.change(field(), { target: { value } });
}

describe('SaveBar focus', () => {
  it('Save lands with focus on Save: focus goes back to the field the person tabbed from', async () => {
    render(<Editor />);
    edit('Quill');
    fireEvent.click(tabInto('Save'));
    expect(bars()).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  it('Discard from the keyboard: focus goes back to the field', async () => {
    render(<Editor />);
    edit('Quill');
    const discard = tabInto('Discard');
    fireEvent.keyDown(discard, { key: 'Enter' });
    fireEvent.click(discard);
    expect(field().value).toBe('Juniper');
    expect(bars()).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  it('a field the save had disabled, enabled again in the render that hides the bar, gets focus back', async () => {
    let land = noop;
    render(<Editor lockWhileBusy onSave={(finish) => (land = finish)} />);
    edit('Quill');
    fireEvent.click(tabInto('Save'));
    expect(field().disabled).toBe(true);
    expect(document.activeElement).toBe(button('Save'));
    act(() => land());
    expect(field().disabled).toBe(false);
    expect(bars()).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  it('Save opens a controlled ConfirmAction, and confirming hides the bar: focus lands on the field, not <body>', async () => {
    render(<Editor confirm />);
    edit('Quill');
    fireEvent.click(tabInto('Save'));
    const dialog = await screen.findByRole('dialog', { name: 'Save these changes?' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    const confirm = screen.getAllByRole('button', { name: 'Save' }).find((b) => dialog.contains(b))!;
    act(() => confirm.focus());
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bars()).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  it('the person tabbed elsewhere before the bar hid: focus stays where they put it', async () => {
    let land = noop;
    render(<Editor onSave={(finish) => (land = finish)} />);
    edit('Quill');
    fireEvent.click(tabInto('Save'));
    const elsewhere = field('Elsewhere');
    act(() => elsewhere.focus());
    act(() => land());
    expect(bars()).toHaveLength(0);
    // Two timer ticks: the check would have run by now.
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(document.activeElement).toBe(elsewhere);

    // Again, but after tabbing elsewhere they click on nothing (focus goes to <body>): it stays there.
    edit('Fern');
    fireEvent.click(tabInto('Save'));
    act(() => field('Elsewhere').focus());
    act(() => field('Elsewhere').blur());
    expect(document.activeElement).toBe(document.body);
    act(() => land());
    expect(bars()).toHaveLength(0);
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(document.activeElement).toBe(document.body);
  });

  it('focus never entered the bar (they typed back to the saved value): nothing moves', async () => {
    render(<Editor />);
    edit('Quill');
    expect(bars()).toHaveLength(1);
    const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus');
    fireEvent.change(field(), { target: { value: 'Juniper' } });
    expect(bars()).toHaveLength(0);
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(focusSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field());
  });

  it('they clicked on nothing, then into another field while the save was out: focus stays in that field', async () => {
    let land = noop;
    render(<Editor onSave={(finish) => (land = finish)} />);
    edit('Quill');
    fireEvent.click(tabInto('Save'));
    // To <body>: a null related target keeps the claim. Then body → Elsewhere fires no focusout on the bar.
    act(() => button('Save').blur());
    act(() => field('Elsewhere').focus());
    act(() => land());
    expect(bars()).toHaveLength(0);
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(document.activeElement).toBe(field('Elsewhere'));
  });

  it('a new visit from <body> forgets where an earlier visit came from: focus stays on <body>', async () => {
    let land = noop;
    render(<Editor onSave={(finish) => (land = finish)} />);
    edit('Quill');
    tabInto('Save');
    act(() => field('Elsewhere').focus());
    // Typed back to the saved value: the bar hides with no claim. Then they edit again and reach Save from <body>.
    fireEvent.change(field(), { target: { value: 'Juniper' } });
    expect(bars()).toHaveLength(0);
    fireEvent.change(field(), { target: { value: 'Quill' } });
    act(() => field('Elsewhere').blur());
    expect(document.activeElement).toBe(document.body);
    act(() => button('Save').focus());
    fireEvent.click(button('Save'));
    act(() => land());
    expect(bars()).toHaveLength(0);
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(document.activeElement).toBe(document.body);
  });

  it('a bar inside a dialog: focus goes back to the field in that dialog it came from', async () => {
    render(
      <div role="dialog" aria-label="Edit">
        <Editor />
      </div>,
    );
    edit('Quill');
    fireEvent.click(tabInto('Save'));
    expect(bars()).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  it('the field they came from is gone, or still disabled: focus is left alone', async () => {
    const { unmount } = render(<Editor removeFieldOnSave />);
    edit('Quill');
    fireEvent.click(tabInto('Save'));
    expect(screen.queryByLabelText('Name')).toBeNull();
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(document.activeElement).toBe(document.body);
    unmount();

    let lock = noop;
    function Locking() {
      const [draft, setDraft] = useState('Juniper');
      const [saved, setSaved] = useState('Juniper');
      const [locked, setLocked] = useState(false);
      lock = () => {
        setLocked(true);
        setSaved(draft);
      };
      return (
        <div>
          <TextField label="Name" value={draft} onChange={setDraft} disabled={locked} />
          <SaveBar dirty={draft !== saved} onDiscard={noop} onSave={() => lock()} />
        </div>
      );
    }
    render(<Locking />);
    edit('Quill');
    fireEvent.click(tabInto('Save'));
    expect(field().disabled).toBe(true);
    expect(bars()).toHaveLength(0);
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(document.activeElement).toBe(document.body);
  });
});

describe('SaveBar fallbackFocus', () => {
  // The S6-walk case: Discard puts back a list whose rows held the control the person came from (a Detach button).
  function Rows({ fallback = 'add' }: { fallback?: 'add' | 'none' | 'disabled' }) {
    const [saved] = useState<string[]>([]);
    const [rows, setRows] = useState<string[]>([]);
    const addRef = useRef<HTMLButtonElement>(null);
    const lockedRef = useRef<HTMLButtonElement>(null);
    return (
      <div>
        <button type="button" ref={addRef} onClick={() => setRows((r) => [...r, `Row ${r.length + 1}`])}>
          Add
        </button>
        <button type="button" ref={lockedRef} disabled>
          Locked
        </button>
        {rows.map((row) => (
          <button key={row} type="button">{`Remove ${row}`}</button>
        ))}
        <SaveBar
          dirty={rows.length !== saved.length}
          onDiscard={() => setRows(saved)}
          onSave={noop}
          {...(fallback === 'none' ? {} : { fallbackFocus: () => (fallback === 'add' ? addRef.current : lockedRef.current) })}
        />
      </div>
    );
  }

  function discardFromRow() {
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    act(() => screen.getByRole('button', { name: 'Remove Row 1' }).focus());
    fireEvent.click(tabInto('Discard'));
    expect(screen.queryByRole('button', { name: 'Remove Row 1' })).toBeNull();
  }

  it('the control they came from is gone: focus goes to the fallback, never <body>', async () => {
    render(<Rows />);
    discardFromRow();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add' })));
  });

  it('without a fallback, or with a disabled one, focus is left alone', async () => {
    for (const fallback of ['none', 'disabled'] as const) {
      const { unmount } = render(<Rows fallback={fallback} />);
      discardFromRow();
      await act(() => new Promise((r) => setTimeout(r, 10)));
      expect(document.activeElement).toBe(document.body);
      unmount();
    }
  });

  it('the control they came from is still there: it wins over the fallback', async () => {
    function Kept() {
      const [draft, setDraft] = useState('Juniper');
      const addRef = useRef<HTMLButtonElement>(null);
      return (
        <div>
          <button type="button" ref={addRef}>
            Add
          </button>
          <TextField label="Name" value={draft} onChange={setDraft} />
          <SaveBar dirty={draft !== 'Juniper'} onDiscard={() => setDraft('Juniper')} onSave={noop} fallbackFocus={() => addRef.current} />
        </div>
      );
    }
    render(<Kept />);
    edit('Quill');
    fireEvent.click(tabInto('Discard'));
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });
});

describe('SaveBar warning', () => {
  // jest-dom isn't a dependency of this package: read the description the way the browser does.
  const describedBy = (el: HTMLElement) =>
    (el.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');

  it('shows the text in the bar and Save is described by it', () => {
    render(<SaveBar dirty warning="Saving cancels updates." onDiscard={vi.fn()} />);
    const bar = document.querySelector('[data-part="save-bar"]') as HTMLElement;
    expect(bar.textContent).toContain('Saving cancels updates.');
    expect(describedBy(screen.getByRole('button', { name: 'Save' }))).toBe('Saving cancels updates.');
  });

  it('no warning, no description', () => {
    render(<SaveBar dirty onDiscard={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('aria-describedby')).toBe(false);
  });
});
