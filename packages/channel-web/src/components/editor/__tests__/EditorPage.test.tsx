/**
 * EditorPage (S6b-3a): the DetailPage every routed editor sits on. Back goes to where the person opened the editor
 * from (history), or to the fallback for a pasted link; `done()` leaves without asking after a landed save.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { currentPath, pushPath, useAppPath } from '@/lib/app-history';
import { LeaveGuardHost, useLeaveGuard } from '@/lib/leave-guard';
import { backLabelFor, EditorPage, useEditorExit } from '../EditorPage';

const TASKS = '/workspace/tasks';
const EDITOR = '/workspace/settings/routines/defaults/new';

let lastExit: ReturnType<typeof useEditorExit> | null = null;

function Inside({ guard = false, to }: { guard?: boolean; to?: string | undefined }) {
  useLeaveGuard(guard);
  const exit = useEditorExit();
  lastExit = exit;
  return (
    <>
      <button type="button" onClick={() => exit.done(to)}>
        Done
      </button>
      <button type="button" onClick={() => exit.cancel()}>
        Cancel exit
      </button>
    </>
  );
}

function Destination() {
  const ref = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <header>
      <h1 ref={ref} tabIndex={-1}>
        Destination
      </h1>
    </header>
  );
}

let destination: 'focusing' | 'plain' | 'button' | 'loading' = 'focusing';

/** A page that paints a full-screen loading state (its own h1, in no header) before its title, as the workspace does. */
function Loading() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 50);
    return () => clearTimeout(timer);
  }, []);
  return ready ? (
    <header>
      <h1>Loaded destination</h1>
    </header>
  ) : (
    <h1>Loading your workspace…</h1>
  );
}

function Plain() {
  return (
    <header>
      <h1>Plain destination</h1>
    </header>
  );
}

function WithButton() {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <>
      <header>
        <h1>Button destination</h1>
      </header>
      <button ref={ref} type="button">
        Own control
      </button>
    </>
  );
}

function Harness({ guard = false, to }: { guard?: boolean; to?: string | undefined }) {
  const path = useAppPath();
  return (
    <>
      {path === EDITOR ? (
        <EditorPage title="New default" fallback="/workspace/settings/routines">
          <Inside guard={guard} to={to} />
        </EditorPage>
      ) : (
        destination === 'plain' ? <Plain /> : destination === 'button' ? <WithButton /> : destination === 'loading' ? <Loading /> : <Destination />
      )}
      <LeaveGuardHost />
    </>
  );
}

beforeEach(() => {
  window.history.replaceState(null, '', '/workspace');
  destination = 'focusing';
});
afterEach(cleanup);

function openFrom(from: string) {
  window.history.replaceState(null, '', from);
  pushPath(EDITOR, { returnTo: from });
}

describe('EditorPage', () => {
  it('opened from a page: back says "Back to Tasks" and goes back in history', async () => {
    window.history.replaceState(null, '', TASKS);
    pushPath(EDITOR, { returnTo: TASKS });
    render(<Harness />);
    const back = screen.getByRole('link', { name: 'Back to Tasks' });
    expect(back.getAttribute('href')).toBe(TASKS);
    fireEvent.click(back);
    await waitFor(() => expect(currentPath()).toBe(TASKS));
  });

  it('reached by a link: back goes to the fallback', () => {
    window.history.replaceState(null, '', EDITOR);
    render(<Harness />);
    const back = screen.getByRole('link', { name: 'Back to Routines' });
    expect(back.getAttribute('href')).toBe('/workspace/settings/routines');
    fireEvent.click(back);
    expect(currentPath()).toBe('/workspace/settings/routines');
  });

  it("a returnTo that isn't a known path is ignored", () => {
    window.history.replaceState(null, '', '/workspace');
    pushPath(EDITOR, { returnTo: 'https://evil.example/x' });
    render(<Harness />);
    expect(screen.getByRole('link', { name: 'Back to Routines' })).toBeTruthy();
  });

  it('the title has focus on mount', () => {
    window.history.replaceState(null, '', EDITOR);
    render(<Harness />);
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'New default' }));
  });

  it('done() leaves without asking even with a guard on, and done(to) replaces the entry', async () => {
    openFrom(TASKS);
    const { unmount } = render(<Harness guard />);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(currentPath()).toBe(TASKS));
    unmount();

    openFrom(TASKS);
    const length = window.history.length;
    render(<Harness guard to="/workspace/today" />);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(currentPath()).toBe('/workspace/today');
    expect(window.history.length).toBe(length);
  });

  it('done() after the page has unmounted moves nothing', async () => {
    openFrom(TASKS);
    render(<Harness />);
    const exit = lastExit!;
    // The person leaves by another way (here a plain push to Today), and the page unmounts.
    act(() => pushPath('/workspace/today'));
    await screen.findByRole('heading', { level: 1, name: 'Destination' });
    const length = window.history.length;
    act(() => exit.done());
    act(() => exit.done('/workspace/tasks'));
    expect(currentPath()).toBe('/workspace/today');
    expect(window.history.length).toBe(length);
  });

  it('cancel with a guard on asks first', () => {
    openFrom(TASKS);
    render(<Harness guard />);
    fireEvent.click(screen.getByRole('link', { name: 'Back to Tasks' }));
    expect(screen.getByRole('dialog', { name: 'Discard unsaved changes?' })).toBeTruthy();
    expect(currentPath()).toBe(EDITOR);
  });

  it("leaving puts focus on the next page's title", async () => {
    window.history.replaceState(null, '', TASKS);
    pushPath(EDITOR, { returnTo: TASKS });
    render(<Harness guard />);
    const back = screen.getByRole('link', { name: 'Back to Tasks' });
    back.focus();
    expect(document.activeElement).toBe(back);
    fireEvent.click(back);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(currentPath()).toBe(TASKS));
    // A different component takes over (it is not the editor's instance), and its title takes focus the way a page does.
    const title = await screen.findByRole('heading', { level: 1, name: 'Destination' });
    await waitFor(() => expect(document.activeElement).toBe(title));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });
    expect(document.activeElement).toBe(title);
  });

  it("leaving to a page that doesn't focus its title puts focus on its h1", async () => {
    destination = 'plain';
    window.history.replaceState(null, '', TASKS);
    pushPath(EDITOR, { returnTo: TASKS });
    render(<Harness guard />);
    const back = screen.getByRole('link', { name: 'Back to Tasks' });
    back.focus();
    fireEvent.click(back);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Plain destination' });
    await waitFor(() => expect(document.activeElement).toBe(h1));
  });

  it("leaving for a page that is still loading waits for its title, past the loading screen's h1", async () => {
    destination = 'loading';
    window.history.replaceState(null, '', TASKS);
    pushPath(EDITOR, { returnTo: TASKS });
    render(<Harness />);
    const back = screen.getByRole('link', { name: 'Back to Tasks' });
    back.focus();
    fireEvent.click(back);
    await screen.findByRole('heading', { level: 1, name: 'Loading your workspace…' });
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Loaded destination' });
    await waitFor(() => expect(document.activeElement).toBe(h1));
  });

  it("browser Back off an editor focuses the previous page's h1", async () => {
    destination = 'plain';
    window.history.replaceState(null, '', TASKS);
    pushPath(EDITOR, { returnTo: TASKS });
    render(<Harness />);
    window.history.back();
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Plain destination' });
    await waitFor(() => expect(document.activeElement).toBe(h1));
  });

  it('a destination that focuses its own control keeps it', async () => {
    destination = 'button';
    window.history.replaceState(null, '', TASKS);
    pushPath(EDITOR, { returnTo: TASKS });
    render(<Harness />);
    fireEvent.click(screen.getByRole('link', { name: 'Back to Tasks' }));
    const button = await screen.findByRole('button', { name: 'Own control' });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });
    expect(document.activeElement).toBe(button);
  });

  it('done() with no opener replaces the entry with the fallback', () => {
    window.history.replaceState(null, '', EDITOR);
    const length = window.history.length;
    render(<Harness guard />);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(currentPath()).toBe('/workspace/settings/routines');
    expect(window.history.length).toBe(length);
  });
});

/** An editor body that re-reads itself (Discard after an unconfirmed save, a 409's "Reload and discard", Try again on a
 *  load error): the whole body remounts, taking the focused control with it. */
function Reloading({ restore }: { restore?: 'own' | undefined }) {
  const [generation, setGeneration] = useState(0);
  return (
    <ReloadingBody
      key={generation}
      onReload={() => {
        setGeneration((n) => n + 1);
        // An editor that puts focus somewhere itself, after its own two-tick wait, and only when focus was lost: real
        // restores (SaveBar's, DialogShell's, focusAfterRemoval) yield to focus someone else already placed. So this
        // only lands if the page's own restore waits past it.
        if (restore === 'own')
          setTimeout(() => setTimeout(() => {
            if (document.activeElement === document.body) document.getElementById('editor-name')?.focus();
          }, 0), 0);
      }}
    />
  );
}

function ReloadingBody({ onReload }: { onReload: () => void }) {
  return (
    <>
      <button type="button" onClick={onReload}>
        Try again
      </button>
      <button type="button" id="editor-name">
        Name
      </button>
    </>
  );
}

const ticks = (n: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, n)));

describe('EditorPage: focus lost to a reload inside the page', () => {
  beforeEach(() => window.history.replaceState(null, '', EDITOR));

  it('a reload that takes the focused control puts focus on the title, never <body>', async () => {
    render(
      <EditorPage title="Edit task" fallback={TASKS}>
        <Reloading />
      </EditorPage>,
    );
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    fireEvent.click(tryAgain);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Edit task' })));
  });

  it("an editor that restores focus itself keeps its own target", async () => {
    render(
      <EditorPage title="Edit task" fallback={TASKS}>
        <Reloading restore="own" />
      </EditorPage>,
    );
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    fireEvent.click(tryAgain);
    await ticks(30);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Name' }));
  });

  it('focus outside the page (a dialog, the shell) is not the page\'s to restore', async () => {
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    render(
      <EditorPage title="Edit task" fallback={TASKS}>
        <Reloading />
      </EditorPage>,
    );
    outside.focus();
    // Something in the page changes while focus is elsewhere, and the outside control then goes.
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    outside.remove();
    await ticks(30);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('backLabelFor', () => {
  it('names a workspace kind or a Settings tab', () => {
    expect(backLabelFor('/workspace')).toBe('Today');
    expect(backLabelFor('/workspace/tasks')).toBe('Tasks');
    expect(backLabelFor('/workspace/tasks/a/r')).toBe('Task');
    expect(backLabelFor('/workspace/skills')).toBe('Skills');
    expect(backLabelFor('/workspace/skills/meeting-notes')).toBe('Skill');
    expect(backLabelFor('/workspace/settings/storage')).toBe('Storage');
    expect(backLabelFor('/workspace/settings/routines/defaults/new')).toBe('Routines');
    expect(backLabelFor('/workspace/settings/agents/a1/edit')).toBe('Edit agent');
    expect(backLabelFor('/workspace/settings/skills/s1/edit')).toBe('Skills');
    expect(backLabelFor('/workspace/settings/agents/a1/authored/d1/promote')).toBe('Agents');
    expect(backLabelFor('/workspace/settings/connectors/directory')).toBe('Directory');
    expect(backLabelFor('/workspace/settings/connectors/c1/edit')).toBe('Connectors');
    expect(backLabelFor('/workspace/settings/connectors')).toBe('Connectors');
  });
});
