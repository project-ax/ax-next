// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Button, Composer, Form, FormDialog, TextArea, TextField, type DialogFailure, type FormDialogProps } from '../index.js';
import { useDialogRequest } from '../internal/DialogShell.js';

afterEach(cleanup);

// Radix popper (an IconButton trigger's tooltip) measures with ResizeObserver, which jsdom lacks.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

// A promise the test settles by hand, so the pending state can be observed.
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Submit = () => Promise<void | 'keep-open'> | void | 'keep-open';

const TITLE = 'Rename agent';
const DESCRIPTION = 'People see the new name everywhere.';

// While the modal is open Radix hides the rest of the page from the accessibility tree, so include hidden elements.
const rowActions = () => screen.getByRole('button', { name: 'Row actions', hidden: true });
const dialog = () => screen.getByRole('dialog');
const nameField = () => screen.getByLabelText('Name') as HTMLInputElement;
const notesField = () => screen.getByLabelText('Notes') as HTMLTextAreaElement;
const submitButton = () => screen.getByRole('button', { name: 'Save' });
const cancelButton = () => screen.getByRole('button', { name: 'Cancel' });

// jsdom never submits on a synthetic Enter (Form's ruling 8). This is the browser's implicit submission: an Enter the
// field doesn't cancel, in a single-line field of a form, submits it through its default button, unless that is disabled.
function pressEnter(field: HTMLInputElement) {
  const notCancelled = fireEvent.keyDown(field, { key: 'Enter' });
  const form = field.form;
  if (!notCancelled || !form) return;
  // Every form in a submit-mode dialog has the footer's submit button: implicit submission goes through it.
  const submitter = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  expect(submitter, 'the form has a submit button for Enter to go through').not.toBeNull();
  if (submitter!.disabled) return;
  act(() => form.requestSubmit(submitter));
}

interface HarnessProps {
  onSubmit?: Submit;
  onOpenChange?: (open: boolean) => void;
  onClosed?: () => void;
  extra?: Partial<FormDialogProps>;
  noDescription?: boolean;
  children?: ReactNode;
  /** The test's own handle on the open state, to close or reopen from the parent. */
  control?: { setOpen?: (open: boolean) => void };
}

const defaultBody = (
  <>
    <TextField label="Name" defaultValue="Juniper" />
    <TextArea label="Notes" />
  </>
);

// Controlled, opened from a "Row actions" button the way a row menu opens a dialog.
function Harness({ onSubmit = () => {}, onOpenChange, onClosed, extra, noDescription, children = defaultBody, control }: HarnessProps) {
  const [isOpen, setOpen] = useState(false);
  if (control) control.setOpen = setOpen;
  const props = {
    title: TITLE,
    ...(noDescription ? {} : { description: DESCRIPTION }),
    size: 'md',
    submitLabel: 'Save',
    onSubmit,
    open: isOpen,
    onOpenChange: (next: boolean) => {
      onOpenChange?.(next);
      setOpen(next);
    },
    ...(onClosed ? { onClosed } : {}),
    children,
    ...extra,
  } as FormDialogProps;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Row actions
      </button>
      <FormDialog {...props} />
    </>
  );
}

function openFromRow() {
  rowActions().focus();
  fireEvent.click(rowActions());
  expect(dialog()).toBeTruthy();
}

describe('FormDialog', () => {
  it('opens with the title as its name and the description as its description', () => {
    render(<Harness />);
    openFromRow();
    expect(screen.getByRole('dialog', { name: TITLE })).toBe(dialog());
    expect(document.getElementById(dialog().getAttribute('aria-describedby')!)?.textContent).toBe(DESCRIPTION);
  });

  it('without a description, the dialog has no aria-describedby', () => {
    render(<Harness noDescription />);
    openFromRow();
    expect(dialog().hasAttribute('aria-describedby')).toBe(false);
  });

  it('size maps to the width tokens', () => {
    const widths = { sm: 'ax-max-w-narrow', md: 'ax-max-w-form', lg: 'ax-max-w-content' } as const;
    for (const [size, token] of Object.entries(widths)) {
      render(<FormDialog title={TITLE} size={size as 'sm'} closeLabel="Done" open onOpenChange={() => {}}>body</FormDialog>);
      const classes = dialog().className.split(' ');
      expect(classes).toContain(token);
      for (const other of Object.values(widths)) if (other !== token) expect(classes).not.toContain(other);
      cleanup();
    }
  });

  it('initial focus is the first field', () => {
    render(<Harness />);
    openFromRow();
    expect(document.activeElement).toBe(nameField());
  });

  it('initial focus skips a control with tabindex="-1" and lands on the next focusable one', () => {
    render(
      <FormDialog title={TITLE} size="sm" closeLabel="Done" open onOpenChange={() => {}}>
        <button type="button" tabIndex={-1}>Skipped</button>
        <button type="button">Reachable</button>
      </FormDialog>,
    );
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reachable' }));
  });

  it('initial focus passes a link in the words above a field', () => {
    render(
      <FormDialog title={TITLE} size="sm" closeLabel="Done" open onOpenChange={() => {}}>
        <a href="https://example.com/">Where to find it</a>
        <input aria-label="Token" />
      </FormDialog>,
    );
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Token' }));
  });

  it('initial focus is a link when the body has nothing else', () => {
    render(
      <FormDialog title={TITLE} size="sm" closeLabel="Done" open onOpenChange={() => {}}>
        <a href="https://example.com/">Read more</a>
      </FormDialog>,
    );
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Read more' }));
  });

  it('Enter in a single-line field submits once', async () => {
    const onSubmit = vi.fn<Submit>(() => {});
    render(<Harness onSubmit={onSubmit} />);
    openFromRow();
    pressEnter(nameField());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('Enter twice in a field submits once', async () => {
    const d = deferred();
    const onSubmit = vi.fn<Submit>(() => d.promise);
    render(<Harness onSubmit={onSubmit} />);
    openFromRow();
    pressEnter(nameField());
    pressEnter(nameField());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await act(async () => d.resolve());
  });

  it('a same-tick second submit is a no-op', async () => {
    const d = deferred();
    const onSubmit = vi.fn<Submit>(() => d.promise);
    render(<Harness onSubmit={onSubmit} />);
    openFromRow();
    const form = nameField().form!;
    act(() => {
      // Both land before React re-renders the dialog as busy, so only the dialog's own guard can stop the second.
      form.requestSubmit();
      submitButton().click();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await act(async () => d.resolve());
  });

  it('while pending: Escape and an overlay click do nothing, Cancel is disabled, submit is busy, and the fields are disabled', async () => {
    const d = deferred();
    const onOpenChange = vi.fn();
    render(<Harness onSubmit={() => d.promise} onOpenChange={onOpenChange} />);
    openFromRow();
    // Radix starts listening for outside presses a tick after the layer mounts.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    pressEnter(nameField());
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    const overlay = dialog().parentElement!;
    fireEvent.pointerDown(overlay);
    fireEvent.click(cancelButton());
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(dialog()).toBeTruthy();
    expect((cancelButton() as HTMLButtonElement).disabled).toBe(true);
    expect(submitButton().getAttribute('aria-busy')).toBe('true');
    expect(nameField().matches(':disabled')).toBe(true);
    expect(notesField().matches(':disabled')).toBe(true);
    // Once it settles (here: fails), the same overlay press closes it: the press above was really ignored.
    await act(async () => d.reject(new Error('x')));
    expect(nameField().matches(':disabled')).toBe(false);
    fireEvent.pointerDown(overlay);
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('pending parks focus on submit, and a failure puts focus back in the field the person submitted from', async () => {
    const d = deferred();
    render(<Harness onSubmit={() => d.promise} />);
    openFromRow();
    notesField().focus();
    act(() => nameField().form!.requestSubmit());
    expect(document.activeElement).toBe(submitButton());
    await act(async () => d.reject(new Error('x')));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(document.activeElement).toBe(notesField());
  });

  it('resolve closes, calls onOpenChange(false) once, and returns focus to the opener', async () => {
    const d = deferred();
    const onOpenChange = vi.fn();
    render(<Harness onSubmit={() => d.promise} onOpenChange={onOpenChange} />);
    openFromRow();
    pressEnter(nameField());
    expect(onOpenChange).not.toHaveBeenCalled();
    await act(async () => d.resolve());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await waitFor(() => expect(document.activeElement).toBe(rowActions()));
  });

  it('reject shows errorMessage(err) as role=alert and stays open', async () => {
    const boom = new Error('boom');
    const errorMessage = vi.fn((err: unknown): DialogFailure => `Could not rename: ${(err as Error).message}`);
    render(<Harness onSubmit={() => Promise.reject(boom)} extra={{ errorMessage }} />);
    openFromRow();
    await act(async () => pressEnter(nameField()));
    expect(errorMessage).toHaveBeenCalledWith(boom);
    expect(screen.getByRole('alert').textContent).toBe('Could not rename: boom');
    expect(dialog()).toBeTruthy();
    expect(submitButton().getAttribute('aria-busy')).toBeNull();
  });

  it('the default copy is "That didn\'t work. Try again." and never the thrown message', async () => {
    render(<Harness onSubmit={() => Promise.reject(new Error('secret internal detail'))} />);
    openFromRow();
    await act(async () => pressEnter(nameField()));
    expect(screen.getByRole('alert').textContent).toBe("That didn't work. Try again.");
    expect(document.body.textContent).not.toContain('secret internal detail');
  });

  it('errorMessage returning { message, tone: "info" } draws role=status, not alert', async () => {
    render(
      <Harness
        onSubmit={() => Promise.reject(new Error('401'))}
        extra={{ errorMessage: () => ({ message: 'Your session ended. Sign in again.', tone: 'info' }) }}
      />,
    );
    openFromRow();
    await act(async () => pressEnter(nameField()));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Your session ended. Sign in again.');
  });

  it('an errorMessage that throws shows the default copy', async () => {
    const errorMessage = () => {
      throw new Error('mapper broke');
    };
    render(<Harness onSubmit={() => Promise.reject(new Error('x'))} extra={{ errorMessage }} />);
    openFromRow();
    await act(async () => pressEnter(nameField()));
    expect(screen.getByRole('alert').textContent).toBe("That didn't work. Try again.");
    expect(document.body.textContent).not.toContain('mapper broke');
  });

  it("'keep-open' stays open with no Notice and focuses the first aria-invalid field", async () => {
    function FieldError() {
      const [error, setError] = useState<string | undefined>(undefined);
      return (
        <Harness
          onSubmit={async () => {
            setError('That name is taken.');
            return 'keep-open' as const;
          }}
        >
          <TextArea label="Notes" />
          <TextField label="Name" defaultValue="Juniper" {...(error ? { error } : {})} />
        </Harness>
      );
    }
    render(<FieldError />);
    openFromRow();
    notesField().focus();
    await act(async () => notesField().form!.requestSubmit());
    expect(dialog()).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    // The field's own error is the only alert: there is no dialog Notice.
    expect(screen.getAllByRole('alert').map((n) => n.textContent)).toEqual(['That name is taken.']);
    expect(nameField().getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(nameField());
  });

  it('failureFocus takes focus after a thrown failure when no field is invalid', async () => {
    function Token() {
      const token = useRef<HTMLInputElement>(null);
      return (
        <Harness onSubmit={() => Promise.reject(new Error('x'))} extra={{ failureFocus: token }}>
          <TextField label="Name" defaultValue="Juniper" />
          <TextField label="Token" type="password" ref={token} />
        </Harness>
      );
    }
    render(<Token />);
    openFromRow();
    await act(async () => pressEnter(nameField()));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Token'));
  });

  it('submitDisabled disables submit, and Enter does not submit', () => {
    const onSubmit = vi.fn<Submit>(() => {});
    render(<Harness onSubmit={onSubmit} extra={{ submitDisabled: true }} />);
    openFromRow();
    expect((submitButton() as HTMLButtonElement).disabled).toBe(true);
    pressEnter(nameField());
    // Even a submit that gets past the disabled button (requestSubmit with no submitter) is refused.
    act(() => nameField().form!.requestSubmit());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(dialog()).toBeTruthy();
  });

  it('the error clears on close and on the next submit', async () => {
    const attempts: ReturnType<typeof deferred<void>>[] = [];
    const onSubmit = () => {
      const d = deferred();
      attempts.push(d);
      return d.promise;
    };
    render(<Harness onSubmit={onSubmit} />);
    openFromRow();
    pressEnter(nameField());
    await act(async () => attempts[0]!.reject(new Error('x')));
    expect(screen.getByRole('alert')).toBeTruthy();
    // The next submit clears it while the request is in flight.
    pressEnter(nameField());
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => attempts[1]!.reject(new Error('x')));
    expect(screen.getByRole('alert')).toBeTruthy();
    // Closing clears it: the next opening starts clean.
    fireEvent.click(cancelButton());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    openFromRow();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a settle from an earlier opening is ignored', async () => {
    const d = deferred();
    const control: HarnessProps['control'] = {};
    const onOpenChange = vi.fn();
    render(<Harness onSubmit={() => d.promise} onOpenChange={onOpenChange} control={control} />);
    openFromRow();
    pressEnter(nameField());
    expect(submitButton().getAttribute('aria-busy')).toBe('true');
    // The parent closes it mid-request, then reopens it.
    act(() => control.setOpen!(false));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    openFromRow();
    await act(async () => d.reject(new Error('old')));
    expect(dialog()).toBeTruthy();
    expect(submitButton().getAttribute('aria-busy')).toBeNull();
    expect(nameField().matches(':disabled')).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('a resolve from an earlier opening does not close the new one', async () => {
    const d = deferred();
    const control: HarnessProps['control'] = {};
    const onOpenChange = vi.fn();
    render(<Harness onSubmit={() => d.promise} onOpenChange={onOpenChange} control={control} />);
    openFromRow();
    pressEnter(nameField());
    act(() => control.setOpen!(false));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    openFromRow();
    await act(async () => d.resolve());
    expect(dialog()).toBeTruthy();
    expect(submitButton().getAttribute('aria-busy')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('a reopen after a closed-while-pending reject shows no Notice, whatever the ordering', async () => {
    // 1. The settle lands before the close has rendered. 2. It lands while the dialog is closed.
    for (const order of ['before-close-renders', 'while-closed'] as const) {
      const d = deferred();
      const control: HarnessProps['control'] = {};
      render(<Harness onSubmit={() => d.promise} control={control} />);
      openFromRow();
      pressEnter(nameField());
      if (order === 'before-close-renders') {
        await act(async () => {
          control.setOpen!(false);
          d.reject(new Error('old'));
        });
      } else {
        act(() => control.setOpen!(false));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await act(async () => d.reject(new Error('old')));
      }
      expect(screen.queryByRole('dialog')).toBeNull();
      openFromRow();
      expect(screen.queryByRole('alert'), order).toBeNull();
      expect(submitButton().getAttribute('aria-busy'), order).toBeNull();
      cleanup();
    }
  });

  // The close's render commits, and the request settles before React flushes its passive effects: a default-lane
  // update outside act runs those effects in a later task, and the settle's microtask runs first. (Inside the full
  // dialog, Radix's layout-effect updates make React flush them in the commit, so this drives the request hook alone.)
  // The opening must already be over: a reject leaves nothing for the reopen, and a resolve doesn't close again.
  for (const outcome of ['reject', 'resolve'] as const) {
    it(`a ${outcome} between the close's commit and its effects is stale`, async () => {
      const d = deferred();
      const onOpenChange = vi.fn();
      let settleOnClose = false;
      let setOpenFromParent: (open: boolean) => void = () => {};
      let run: (() => void) | undefined;
      // Settles the request from a layout effect of the close's commit: after the commit, before passive effects.
      function Settler({ open }: { open: boolean }) {
        useLayoutEffect(() => {
          if (open || !settleOnClose) return;
          settleOnClose = false;
          if (outcome === 'reject') d.reject(new Error('old'));
          else d.resolve();
        }, [open]);
        return null;
      }
      function Probe({ open }: { open: boolean }) {
        const request = useDialogRequest({ controlled: { open, onOpenChange } });
        run = () => request.run(() => d.promise);
        return <output>{`${request.pending ? 'pending' : 'idle'} ${request.failure === null ? 'clean' : 'failed'}`}</output>;
      }
      function Page() {
        const [isOpen, setOpen] = useState(true);
        setOpenFromParent = setOpen;
        return (
          <>
            <Settler open={isOpen} />
            <Probe open={isOpen} />
          </>
        );
      }
      render(<Page />);
      const state = () => screen.getByRole('status').textContent;
      act(() => run!());
      expect(state()).toBe('pending clean');
      settleOnClose = true;
      const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
      const before = env.IS_REACT_ACT_ENVIRONMENT;
      env.IS_REACT_ACT_ENVIRONMENT = false;
      try {
        // From a timer: a default-lane update, rendered and committed by React's scheduler, not inside act.
        setTimeout(() => setOpenFromParent(false), 0);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(settleOnClose).toBe(false);
        setTimeout(() => setOpenFromParent(true), 0);
        await new Promise((resolve) => setTimeout(resolve, 50));
      } finally {
        env.IS_REACT_ACT_ENVIRONMENT = before;
      }
      expect(state()).toBe('idle clean');
      expect(onOpenChange).not.toHaveBeenCalled();
    });
  }

  it('unmounted while pending, a late settle calls nothing', async () => {
    const d = deferred();
    const onOpenChange = vi.fn();
    const onClosed = vi.fn();
    const errorSpy = vi.spyOn(console, 'error');
    const { unmount } = render(
      <FormDialog title={TITLE} size="md" submitLabel="Save" onSubmit={() => d.promise} open onOpenChange={onOpenChange} onClosed={onClosed}>
        <TextField label="Name" />
      </FormDialog>,
    );
    pressEnter(nameField());
    unmount();
    await act(async () => d.resolve());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onClosed).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('view-only: one button named closeLabel closes it; there is no form, and Enter in a field submits nothing', async () => {
    const onOpenChange = vi.fn();
    render(
      <FormDialog title="Share link" size="sm" closeLabel="Done" open onOpenChange={onOpenChange}>
        <TextField label="Name" value="https://example.com/s/abc" readOnly />
      </FormDialog>,
    );
    const buttons = screen.getAllByRole('button').filter((b) => dialog().contains(b));
    expect(buttons.map((b) => b.textContent)).toEqual(['Done']);
    expect(dialog().querySelector('form')).toBeNull();
    expect(nameField().form).toBeNull();
    pressEnter(nameField());
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('trigger mode: the trigger opens it, and Cancel returns focus to the trigger', async () => {
    render(
      <FormDialog title={TITLE} size="md" submitLabel="Save" onSubmit={() => {}} trigger={{ label: 'Rename' }}>
        <TextField label="Name" />
      </FormDialog>,
    );
    const trigger = () => screen.getByRole('button', { name: 'Rename', hidden: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(trigger());
    expect(screen.getByRole('dialog', { name: TITLE })).toBeTruthy();
    fireEvent.click(cancelButton());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
  });

  it('onClosed runs after close, with focus already on the opener', async () => {
    let focusedAtClosed: Element | null = null;
    const onClosed = vi.fn(() => {
      focusedAtClosed = document.activeElement;
    });
    render(<Harness onClosed={onClosed} />);
    openFromRow();
    fireEvent.click(cancelButton());
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
    expect(focusedAtClosed).toBe(rowActions());
  });

  it('onClosed runs after close when the dialog is mounted per opening', async () => {
    // The main caller pattern: {open && <FormDialog open …/>}, so the dialog unmounts with its close.
    function PerOpening({ onClosed, onSubmit }: { onClosed: () => void; onSubmit: Submit }) {
      const [isOpen, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Row actions
          </button>
          {isOpen ? (
            <FormDialog title={TITLE} size="md" submitLabel="Save" onSubmit={onSubmit} open onOpenChange={setOpen} onClosed={onClosed}>
              <TextField label="Name" />
            </FormDialog>
          ) : null}
        </>
      );
    }
    for (const close of ['Cancel', 'submit'] as const) {
      const focusedAtClosed: (Element | null)[] = [];
      const onClosed = vi.fn(() => focusedAtClosed.push(document.activeElement));
      render(<PerOpening onClosed={onClosed} onSubmit={async () => {}} />);
      openFromRow();
      if (close === 'Cancel') fireEvent.click(cancelButton());
      else await act(async () => pressEnter(nameField()));
      await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(focusedAtClosed, close).toEqual([rowActions()]);
      cleanup();
    }
  });

  it('submitting the dialog does not submit a form around it', async () => {
    // React bubbles synthetic events through portals, so the dialog's submit would otherwise reach the outer form.
    const outer = vi.fn();
    const inner = vi.fn<Submit>(() => {});
    render(
      <Form onSubmit={outer}>
        <FormDialog title={TITLE} size="sm" submitLabel="Save" onSubmit={inner} open onOpenChange={() => {}}>
          <TextField label="Name" />
        </FormDialog>
      </Form>,
    );
    await act(async () => pressEnter(nameField()));
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it('focus that moved elsewhere before the restore stays there', async () => {
    // Like TaskPage's Pause instead: the close also renders another control, which takes focus itself.
    function Swap() {
      const [isOpen, setOpen] = useState(false);
      const [done, setDone] = useState(false);
      return (
        <>
          {done ? <Resume /> : null}
          <button type="button" onClick={() => setOpen(true)}>
            Row actions
          </button>
          <FormDialog
            title={TITLE}
            size="md"
            submitLabel="Save"
            onSubmit={async () => {}}
            open={isOpen}
            onOpenChange={(next) => {
              setOpen(next);
              if (!next) setDone(true);
            }}
          >
            <TextField label="Name" />
          </FormDialog>
        </>
      );
    }
    function Resume() {
      const ref = useRef<HTMLButtonElement>(null);
      useEffect(() => ref.current?.focus(), []);
      return (
        <button type="button" ref={ref}>
          Resume
        </button>
      );
    }
    render(<Swap />);
    openFromRow();
    await act(async () => pressEnter(nameField()));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Past the restore's tick: focus is still where Resume put it.
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Resume' }));
  });

  describe('the body is a Tab stop only while it overflows', () => {
    const observers: { callback: ResizeObserverCallback; observer: ResizeObserver }[] = [];
    let scrollHeight = 320;

    afterEach(() => {
      vi.unstubAllGlobals();
      delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
      observers.length = 0;
      scrollHeight = 320;
    });

    it('the body is a Tab stop only while it overflows', () => {
      class FakeResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          observers.push({ callback, observer: this as unknown as ResizeObserver });
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
      vi.stubGlobal('ResizeObserver', FakeResizeObserver);
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => scrollHeight });
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 320 });
      const resize = () =>
        act(() => {
          for (const { callback, observer } of observers) callback([], observer);
        });

      scrollHeight = 400;
      render(<Harness />);
      openFromRow();
      // The scrolling region holds the description and the body.
      const region = () => screen.getByText(DESCRIPTION).parentElement!;
      expect(region().contains(nameField())).toBe(true);
      expect(region().getAttribute('tabindex')).toBe('0');
      scrollHeight = 320;
      resize();
      expect(region().hasAttribute('tabindex')).toBe(false);
    });
  });

  it('the only buttons are Cancel and the submit', () => {
    render(<Harness />);
    openFromRow();
    const buttons = screen.getAllByRole('button').filter((b) => dialog().contains(b));
    expect(buttons.map((b) => b.textContent)).toEqual(['Cancel', 'Save']);
  });

  // A message box cuts off a button that is too long for it. That is about its own row, not a dialog opened from there.
  it('opened from a message box, its buttons keep their whole words', () => {
    render(
      <Composer
        label="Message Quill"
        value=""
        onChange={() => {}}
        onSend={() => {}}
        tools={
          <FormDialog title="Skills" trigger={{ label: 'Use a skill' }} submitLabel="Use it" onSubmit={() => {}} size="sm">
            <Button>Look again</Button>
          </FormDialog>
        }
      />,
    );
    const opener = screen.getByRole('button', { name: 'Use a skill' });
    expect(Array.from(opener.classList)).not.toContain('ax-shrink-0');
    fireEvent.click(opener);
    for (const name of ['Look again', 'Cancel', 'Use it']) {
      const button = screen.getByRole('button', { name });
      expect(Array.from(button.classList), name).toContain('ax-shrink-0');
      expect(button.children, name).toHaveLength(0);
    }
  });
});
