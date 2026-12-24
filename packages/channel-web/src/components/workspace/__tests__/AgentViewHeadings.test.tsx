/**
 * The agent pane's heading OUTLINE (TASK-446).
 *
 * The defect this pins, measured in jsdom on 2026-09-19 against the commit
 * before the fix: `AgentView` rendered `[]` headings on every one of its four
 * tabs. Not a wrong level — none at all, so the only way through the surface
 * was Tab through every control in it.
 *
 * What it asserts is the outline, not the presence of a tag. `expect(h1s).toHaveLength(1)`
 * and the level sequence together are what make this fail in BOTH directions:
 * on a surface with no headings (the shipped bug) and on one that grew a second
 * `h1` or an `h2` that jumps to `h4` (the plausible way to "fix" it wrongly).
 * See `test-utils/heading-outline.ts`.
 *
 * jsdom has no CSS, so nothing here claims anything about how the headings
 * LOOK — two of them are `sr-only` on purpose and that is unmeasurable here.
 * Elements, levels and DOM order are real, and they are the whole subject.
 */
import type { ComponentProps } from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  workspaceApi,
  WorkspaceApiError,
  type AgentDetail,
  type WorkspaceAgent,
} from '@/lib/workspace-api';
import { AgentView } from '../AgentView';
import { rail as railFixture } from './rail-fixture';
/*
  THE VIEWPORT STUB, shared (TASK-455). jsdom ships no `matchMedia`, so
  `use-compact.ts` reads `false` and every test below renders the DESKTOP tree
  unless it calls `setViewport`.
*/
import { clearViewport, setViewport } from './viewport';
import { headingOutline, headingOutlineProblems } from '@/test-utils/heading-outline';

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '@/lib/workspace-api',
  );
  return {
    ...actual,
    workspaceApi: {
      agent: vi.fn(),
      connectors: vi.fn(async () => ({ connectors: [], shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true })),
      // The rail reads its own route — without it the chat tab throws before
      // this file's subject renders at all.
      rail: vi.fn(async () => railFixture()),
      // The side panel always mounts Files; a root 404 is an empty list.
      userFiles: vi.fn(async () => {
        const E = actual.WorkspaceApiError as new (path: string, status: number) => Error;
        throw new E('/agents/a-quill/user-files/', 404);
      }),
      revokeGrant: vi.fn(),
      abilities: vi.fn(async () => ({
        abilities: { webSearch: true, readPages: true, runCode: true },
      })),
      sendMessage: vi.fn(),
      streamReply: vi.fn(),
    },
  };
});

const agentMock = vi.mocked(workspaceApi.agent);

const quill: WorkspaceAgent = {
  id: 'a-quill',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

function detail(): AgentDetail {
  return {
    agent: quill,
    conversationId: 'c-now',
    thread: [{ kind: 'user', id: 't1', text: 'what is on today' }],
    decisions: { status: 'ok' },
    past: [],
    memory: {
      rules: { status: 'unavailable', doc: null },
    },
  };
}

function renderView(over: Partial<ComponentProps<typeof AgentView>> = {}) {
  return render(
    <AgentView
      agentId="a-quill"
      tab="chat"
      onTab={vi.fn()}
      decisions={[]}
      threadGrants={[]}
      onGrantResolved={vi.fn()}
      onGranted={vi.fn(async () => true)}
      onApprove={vi.fn()}
      onDismiss={vi.fn()}
      onUndo={vi.fn()}
      onBack={vi.fn()}
      decisionsError={null}
      version={0}
      onChanged={vi.fn()}
      {...over}
    />,
  );
}

beforeEach(() => {
  agentMock.mockReset();
  agentMock.mockResolvedValue(detail());
  vi.mocked(workspaceApi.rail).mockClear();
});

afterEach(() => {
  // Added to jsdom's window by `setViewport`; clearing it restores "no
  // matchMedia at all", which is what the rest of this package renders under.
  clearViewport();
});

/*
  EVERY OUTLINE ASSERTION IS WRAPPED IN `waitFor`, deliberately, and none of
  them waits on a heading first. The pane and the rail each land on their own
  read, so the tree settles a tick after mount — but a `findByRole('heading')`
  gate would make this file hang for the full `testTimeout` against the code it
  was written to catch (which has no headings to find) instead of failing in a
  second with a printable diff. Retrying the real assertion gets both.
*/
describe('AgentView heading outline', () => {
  /*
    THE CARD'S HEADLINE DEFECT, on every tab. Before the fix this array was
    empty on all four — the assertion that fails first, and loudest.
  */
  for (const tab of ['chat', 'files'] as const) {
    it(`gives the ${tab} tab an outline with no skipped levels and exactly one h1`, async () => {
      renderView({ tab });

      await waitFor(() => expect(headingOutlineProblems()).toEqual([]));

      // Stated separately from the generic guard so a regression says WHICH
      // rule broke, and so "exactly one" is asserted as a number rather than
      // inferred from the absence of a complaint.
      const h1s = screen.getAllByRole('heading', { level: 1 });
      expect(h1s).toHaveLength(1);
      expect(h1s[0]?.textContent).toBe('Quill');
    });
  }

  /*
    The agent is the page, so its NAME is the page title — the same call
    `WorkspacePage` makes on Today. The shell hands the whole
    `main` to this component on the agent route and draws no header of its own,
    so nothing else is competing for the `h1`.
  */
  it('makes the agent name the h1, and the open panel the h2 under it', async () => {
    localStorage.clear();
    renderView({ tab: 'chat' });

    // The side panel starts closed: the page is the agent and its thread.
    await waitFor(() =>
      expect(headingOutline()).toEqual(['h1: Quill', 'h2: Conversation']),
    );

    fireEvent.click(await screen.findByRole('radio', { name: 'Files' }));
    await waitFor(() =>
      expect(headingOutline()).toEqual([
        'h1: Quill',
        'h2: Conversation',
        'h2: Files',
      ]),
    );
    localStorage.clear();
  });

  it('keeps the settings Connectors section and abilities in the heading outline', async () => {
    renderView({ settingsSection: 'connectors', onSettingsSection: vi.fn() });
    await screen.findByText('Granted by you');

    const page = screen.getByRole('heading', { level: 1, name: 'Quill settings' }).closest<HTMLElement>('.ax-overflow-y-auto')!;
    // The conversation stays mounted and hidden to preserve its composer.
    // Its headings are outside this page and outside the accessible tree.
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(headingOutline(page).slice(0, 2)).toEqual(['h1: Quill settings', 'h2: Connectors']);
    expect(headingOutlineProblems(page)).toEqual([]);
    const labels = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent ?? '');
    expect(labels).toContain('What Quill can do');
    expect(labels.some((l) => l.startsWith('Granted by you'))).toBe(true);
  });

  /*
    The panel heading follows the tab, rather than being four headings of which
    three describe regions that are not mounted.
  */
  it('heads the panel with the open view only, and follows a switch', async () => {
    localStorage.clear();
    renderView({ tab: 'chat' });

    fireEvent.click(await screen.findByRole('radio', { name: 'Files' }));
    await waitFor(() => {
      const h2s = screen.getAllByRole('heading', { level: 2 });
      expect(h2s.map((h) => h.textContent)).toEqual(['Conversation', 'Files']);
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Activity' }));
    await waitFor(() => {
      const h2s = screen.getAllByRole('heading', { level: 2 });
      expect(h2s.map((h) => h.textContent)).toEqual(['Conversation', 'Activity']);
    });
    localStorage.clear();
  });

  /*
    REVIEW FOLLOW-UP. The load-error branch replaces the whole pane — header,
    agent name and Back button included — so it was the one AgentView state
    still rendering nothing at all after the fix. It is also the state a reader
    is most likely to be hunting for their bearings in, and unlike the loading
    tick it is terminal: someone can sit on it indefinitely.
  */
  it('still has an h1 when the agent will not load', async () => {
    agentMock.mockRejectedValue(new WorkspaceApiError('/agents/a-quill', 500));
    renderView();

    await waitFor(() => expect(headingOutlineProblems()).toEqual([]));

    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    // The sentence IS the heading here, the same call `WorkspaceShell` makes on
    // its own board-read failure. The exit stays a button, not a heading.
    expect(h1s[0]?.textContent).toMatch(/We could not load this agent/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  /*
    The page is the message: its title is the sentence, and its one exit sits
    in the body. No notice box around the h1.
  */
  it.each([
    [500, 'Try again', 'Back to agents'],
    [404, 'Back to agents', 'Try again'],
  ] as const)('a %s gives the load-error page the h1 and one exit, "%s"', async (status, exit, absent) => {
    agentMock.mockRejectedValue(new WorkspaceApiError('/agents/a-quill', status));
    renderView();

    const h1 = await screen.findByRole('heading', { level: 1 });
    expect(h1.closest('[role="alert"], [role="status"]')).toBeNull();
    expect(screen.getByRole('button', { name: exit })).toBeTruthy();
    expect(screen.queryByRole('button', { name: absent })).toBeNull();
  });

  /*
    The load-error page has no live region (the sentence would be said twice),
    so its title takes focus: a screen reader hears that the agent did not load.
    Once per failure: a re-render leaves focus where the reader put it, and a
    retry that fails again moves it back to say so again.
  */
  it('moves focus to the load-error title once per failure', async () => {
    agentMock.mockRejectedValue(new WorkspaceApiError('/agents/a-quill', 500));
    const props: ComponentProps<typeof AgentView> = {
      agentId: 'a-quill', tab: 'chat', onTab: vi.fn(), decisions: [], threadGrants: [],
      onGrantResolved: vi.fn(), onGranted: vi.fn(async () => true), onApprove: vi.fn(),
      onDismiss: vi.fn(), onUndo: vi.fn(), onBack: vi.fn(), decisionsError: null,
      version: 0, onChanged: vi.fn(),
    };
    const view = render(<AgentView {...props} />);

    const h1 = await screen.findByRole('heading', { level: 1, name: /We could not load this agent/ });
    await waitFor(() => expect(document.activeElement).toBe(h1));

    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();
    view.rerender(<AgentView {...props} />);
    expect(document.activeElement).toBe(retry);

    fireEvent.click(retry);
    await waitFor(() => expect(agentMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(document.activeElement).toBe(h1));
  });

  /*
    REVIEW FOLLOW-UP. Below `lg` the panel is a `Sheet` whose
    `SheetTitle` renders an h2 of its own. It is named "<View> panel", not
    the view's bare name, so the sheet and the panel's own heading are not one
    name announced twice in a row — an assertion only worth anything with a
    compact viewport actually installed, which jsdom does not give for free.
  */
  it('names the sheet for its view once below md, distinct from the panel heading', async () => {
    setViewport(true);
    renderView({ tab: 'chat' });

    fireEvent.click(await screen.findByRole('radio', { name: 'Files' }));
    await screen.findByRole('dialog', { name: 'Files panel' });

    const named = screen
      .getAllByRole('heading')
      .filter((h) => h.textContent === 'Files panel');
    expect(named).toHaveLength(1);
    expect(named[0]?.tagName).toBe('H2');
    // One "Files" title at any level: the panel's. The list under it adds none of its own.
    const files = screen.getAllByRole('heading', { name: 'Files' });
    expect(files.map((h) => h.tagName)).toEqual(['H2']);
    expect(headingOutlineProblems()).toEqual([]);
  });
});

/*
  TASK-547 — the "Loading…" pane is focusable and named (TASK-539), and it is
  the same pane on every tab: it renders before the agent read, whatever the
  URL's tab says. It used to be called "Loading conversation" everywhere,
  which is wrong on Activity, Files and Memory.

  VACUITY: against the unfixed code every iteration fails — no region named
  "Loading agent" exists. The read is held forever so the pane is what is on
  screen when the assertion runs.
*/
describe('AgentView loading pane name', () => {
  for (const tab of ['chat', 'chat', 'files'] as const) {
    it(`names the ${tab} tab's loading pane "Loading agent"`, () => {
      agentMock.mockReturnValue(new Promise<AgentDetail>(() => {}));
      renderView({ tab });

      expect(screen.getByRole('region', { name: 'Loading agent' })).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: /conversation/i })).toBeNull();
    });
  }
});

/*
  The loading pane is a blank pane, then a skeleton that shows after a beat —
  not bubbles and not a spinner (rule 7: spinners are for buttons and page
  boot). An agent switch remounts AgentView, so this pane flashes by on every
  switch: the first beat is blank (a 300ms timer in `AgentLoadingPane`), then
  one busy status naming what is loading, and no spinner.
*/
describe('AgentView loading pane contents', () => {
  it('is blank at first, then shows a busy status rather than a spinner', async () => {
    agentMock.mockReturnValue(new Promise<AgentDetail>(() => {}));
    renderView({ tab: 'chat' });

    const pane = screen.getByRole('region', { name: 'Loading agent' });
    expect(within(pane).queryByRole('status')).toBeNull();
    const status = await within(pane).findByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveTextContent('Loading agent');
    expect(pane.querySelectorAll('svg.animate-spin')).toHaveLength(0);
  });
});
