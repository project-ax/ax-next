/**
 * The leave guard (S6b-3a): a page with unsaved edits asks "Discard unsaved changes?" before any way out — an in-app
 * move through `leaveThen`, browser Back through `app-history`, and a reload or tab close through `beforeunload`.
 */
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { subscribePath } from '../app-history';
import { isLeaveGuarded, leaveThen, LeaveGuardHost, releaseAllLeaveGuards, useLeaveGuard } from '../leave-guard';

const TITLE = 'Discard unsaved changes?';
const DESCRIPTION = 'You have changes that haven’t been saved. If you leave now, they’re lost.';

function Probe({
  active,
  go,
  goOther,
  releaseFirst = false,
}: {
  active: boolean;
  go: () => void;
  goOther?: () => void;
  releaseFirst?: boolean;
}) {
  const guard = useLeaveGuard(active);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          if (releaseFirst) guard.release();
          leaveThen(go);
        }}
      >
        Leave
      </button>
      {goOther ? (
        <button type="button" onClick={() => leaveThen(goOther)}>
          Leave elsewhere
        </button>
      ) : null}
      <LeaveGuardHost />
    </>
  );
}

const dialog = () => screen.getByRole('dialog', { name: TITLE });
const leave = () => fireEvent.click(screen.getByRole('button', { name: 'Leave' }));

function beforeUnloadPrevented(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

let unsubscribe: (() => void) | null = null;

beforeEach(() => {
  window.history.replaceState(null, '', '/workspace');
});

afterEach(() => {
  unsubscribe?.();
  unsubscribe = null;
  cleanup();
});

describe('leave guard', () => {
  it('no guard: leaveThen runs at once, no dialog', () => {
    const go = vi.fn();
    render(<Probe active={false} go={go} />);

    leave();

    expect(go).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(isLeaveGuarded()).toBe(false);
  });

  it('guarded: leaveThen asks with the fixed copy; Cancel keeps; Discard runs go once', async () => {
    const go = vi.fn();
    render(<Probe active go={go} />);
    expect(isLeaveGuarded()).toBe(true);

    leave();
    const asked = dialog();
    expect(within(asked).getByText(DESCRIPTION)).toBeInTheDocument();
    // tone="danger": the package exposes it only as the danger fill (its own confirm-action test reads the same class).
    expect(within(asked).getByRole('button', { name: 'Discard' }).className).toContain('ax-bg-status-danger');
    expect(go).not.toHaveBeenCalled();

    fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(go).not.toHaveBeenCalled();
    expect(isLeaveGuarded()).toBe(true);

    leave();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('Cancel returns focus to the control that tried to leave', async () => {
    render(<Probe active go={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Leave' });
    trigger.focus();

    fireEvent.click(trigger);
    const cancel = within(dialog()).getByRole('button', { name: 'Cancel' });
    await waitFor(() => expect(document.activeElement).toBe(cancel));

    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  // S6-walk: a pick in a compact nav drawer asks, and the drawer (with the pick) goes. Cancel then lands on the drawer's
  // trigger that is on screen, skipping one a hidden page keeps mounted, as AppShell's close restore does.
  it('Cancel after the control that asked has gone: focus goes to the shown nav trigger, never <body>', async () => {
    function Drawer() {
      const [open, setOpen] = useState(true);
      useLeaveGuard(true);
      return (
        <>
          <div hidden>
            <button type="button" data-nav-trigger="">
              Hidden page's trigger
            </button>
          </div>
          <button type="button" data-nav-trigger="">
            Open navigation
          </button>
          {open ? (
            <button
              type="button"
              onClick={() => {
                leaveThen(vi.fn());
                setOpen(false);
              }}
            >
              Pick in drawer
            </button>
          ) : null}
          <LeaveGuardHost />
        </>
      );
    }
    render(<Drawer />);
    const pick = screen.getByRole('button', { name: 'Pick in drawer' });
    pick.focus();
    fireEvent.click(pick);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open navigation' })));
  });

  it('release() lets the next leaveThen through without asking', () => {
    const go = vi.fn();
    const view = render(<Probe active go={go} releaseFirst />);

    leave();
    expect(go).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(isLeaveGuarded()).toBe(false);

    // Released stays released while active stays true…
    view.rerender(<Probe active go={go} />);
    expect(isLeaveGuarded()).toBe(false);
    // …and comes back when active next goes from false to true.
    view.rerender(<Probe active={false} go={go} />);
    view.rerender(<Probe active go={go} />);
    expect(isLeaveGuarded()).toBe(true);
    leave();
    expect(dialog()).toBeInTheDocument();
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('beforeunload is prevented only while a guard is on', () => {
    const go = vi.fn();
    const view = render(<Probe active={false} go={go} />);
    expect(beforeUnloadPrevented()).toBe(false);

    view.rerender(<Probe active go={go} />);
    expect(beforeUnloadPrevented()).toBe(true);

    view.rerender(<Probe active={false} go={go} />);
    expect(beforeUnloadPrevented()).toBe(false);

    view.rerender(<Probe active go={go} />);
    view.unmount();
    expect(beforeUnloadPrevented()).toBe(false);
  });

  it('browser Back while guarded asks; Cancel puts the guarded path back; Discard goes back once', async () => {
    window.history.pushState(null, '', '/workspace/tasks');
    window.history.pushState(null, '', '/workspace/tasks/a1/t1/edit');
    const listener = vi.fn();
    unsubscribe = subscribePath(listener);
    render(<Probe active go={vi.fn()} />);

    window.history.back();
    await waitFor(() => expect(dialog()).toBeInTheDocument());
    expect(window.location.pathname).toBe('/workspace/tasks/a1/t1/edit');

    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.location.pathname).toBe('/workspace/tasks/a1/t1/edit');
    expect(listener).not.toHaveBeenCalled();

    window.history.back();
    await waitFor(() => expect(dialog()).toBeInTheDocument());
    expect(window.location.pathname).toBe('/workspace/tasks/a1/t1/edit');
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Discard' }));

    await waitFor(() => expect(window.location.pathname).toBe('/workspace/tasks'));
    await waitFor(() => expect(listener).toHaveBeenCalledWith('/workspace/tasks'));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a Back that stays on the guarded page passes unasked', async () => {
    window.history.pushState(null, '', '/workspace/tasks/a1/t1/edit');
    window.history.pushState(null, '', '/workspace/tasks/a1/t1/edit#schedule');
    const listener = vi.fn();
    unsubscribe = subscribePath(listener);
    render(<Probe active go={vi.fn()} />);

    window.history.back();

    await waitFor(() => expect(listener).toHaveBeenCalledWith('/workspace/tasks/a1/t1/edit'));
    expect(window.location.hash).toBe('');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('releasing every guard while the question is open closes it and drops the move', async () => {
    const go = vi.fn();
    render(<Probe active go={go} />);
    leave();
    expect(dialog()).toBeInTheDocument();

    // A save that was in flight lands: its page releases every guard and decides where to go itself.
    act(() => releaseAllLeaveGuards());

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(go).not.toHaveBeenCalled();
    // Nothing stale is left to answer: the next leave runs at once.
    leave();
    expect(go).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('releasing every guard during a guarded Back stays on the page, and the next Back is not swallowed', async () => {
    window.history.pushState(null, '', '/workspace/tasks');
    window.history.pushState(null, '', '/workspace/tasks/a1/t1/edit');
    const listener = vi.fn();
    unsubscribe = subscribePath(listener);
    render(<Probe active go={vi.fn()} />);

    window.history.back();
    await waitFor(() => expect(dialog()).toBeInTheDocument());

    act(() => releaseAllLeaveGuards());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.location.pathname).toBe('/workspace/tasks/a1/t1/edit');
    expect(listener).not.toHaveBeenCalled();

    // Unguarded now: Back moves and listeners hear it, once.
    window.history.back();
    await waitFor(() => expect(listener).toHaveBeenCalledWith('/workspace/tasks'));
    expect(window.location.pathname).toBe('/workspace/tasks');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('two leaves while the dialog is open ask once', async () => {
    const go = vi.fn();
    const goOther = vi.fn();
    render(<Probe active go={go} goOther={goOther} />);

    leave();
    // A second way out, tried while the question is up (a second Back, another link).
    fireEvent.click(screen.getByRole('button', { name: 'Leave elsewhere', hidden: true }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);

    fireEvent.click(within(dialog()).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(go).toHaveBeenCalledTimes(1);
    expect(goOther).not.toHaveBeenCalled();
  });
});
