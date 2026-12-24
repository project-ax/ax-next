/**
 * The shell below 768px (TASK-404).
 *
 * A walk against production measured, at phone width: Today's filter chips at
 * x = 385 on a 390px viewport, three of the four agent tabs past the right
 * edge, and `document.scrollWidth === clientWidth` — so nothing off-screen was
 * reachable. Reproduced in a real browser before the fix, which also turned up
 * a third offender the card never mentioned: `AgentRail`'s 296px column left
 * the conversation itself **0px wide**.
 *
 * WHAT THIS FILE CAN AND CANNOT PIN. jsdom applies no CSS and does no layout —
 * every `getBoundingClientRect()` is zeroes and a `md:` class is a string it
 * never reads. So an assertion here about a chip's x-position, or about a class
 * name being spelled `md:flex`, would pass identically against the broken code:
 * a check that cannot fail, wearing the costume of a guard. This file therefore
 * pins only the part of the fix that is a STATE MACHINE rather than a
 * stylesheet — the two side columns (236px nav, 296px rail) moving off-canvas
 * into modal dialogs (the nav into `AppShell`'s drawer, the rail into a sheet),
 * which is a real difference in the rendered tree and is the change that
 * actually reclaims 532px.
 *
 * The geometry is verified in a real browser instead; the measured
 * before/after numbers are in the TASK-404 PR body.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppShell } from '@project-ax/ui';
import { NAV_TRIGGER_ATTR } from '@/lib/focus-when-ready';
import {
  workspaceApi,
  type AgentDetail,
  type WorkspaceAgent,
} from '@/lib/workspace-api';
import { UserProvider } from '@/lib/user-context';
import { WorkspaceShell } from '../WorkspaceShell';
import { AgentView } from '../AgentView';
import { workspaceGrantActions } from '@/lib/workspace-grant-store';
import { rail as railFixture } from './rail-fixture';
/*
  THE VIEWPORT STUB, shared (TASK-455). jsdom ships no `matchMedia` at all,
  which is why `use-compact.ts` guards for its absence and reads `false` — so
  every suite in this package that does not opt in keeps rendering the desktop
  tree untouched. See `viewport.ts` for what the stub has to get right.
*/
import { clearViewport, setViewport } from './viewport';
import { pickAgent } from './sidebar-helpers';

/**
 * See `AgentView.test.tsx` for why this is computed off `Date.now()` rather
 * than fixed: nothing here asserts the `relativeDay(...)` string, only the
 * conversation's own title, so any past instant works and a moving one can't
 * silently drift stale.
 */
const TEN_DAYS_AGO = new Date(Date.now() - 10 * 86_400_000).toISOString();

vi.mock('@/lib/skills-api', async (original) => ({ ...(await original<object>()), readSkillOffers: async () => [] }));
vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '@/lib/workspace-api',
  );
  return {
    ...actual,
    workspaceApi: {
      board: vi.fn(),
      agent: vi.fn(),
      route: vi.fn(),
      decisions: vi.fn(),
      conversationDecisions: vi.fn(async () => ({decisions: []})),
      approveDecision: vi.fn(),
      dismissDecision: vi.fn(),
      undoDecision: vi.fn(),
      grants: vi.fn(),
      tasks: vi.fn(),
      rail: vi.fn(async () => railFixture()),
      revokeGrant: vi.fn(),
      sendMessage: vi.fn(),
      streamReply: vi.fn(),
    },
  };
});

const boardMock = vi.mocked(workspaceApi.board);
const agentMock = vi.mocked(workspaceApi.agent);
const decisionsMock = vi.mocked(workspaceApi.decisions);
const grantsMock = vi.mocked(workspaceApi.grants);
const tasksMock = vi.mocked(workspaceApi.tasks);

const quill: WorkspaceAgent = {
  id: 'a-quill',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

const user = {
  id: 'u1',
  email: 'u@example.com',
  name: 'Uma',
  role: 'user' as const,
};

function detail(over: Partial<AgentDetail> = {}): AgentDetail {
  return {
    agent: quill,
    conversationId: 'c-now',
    thread: [{ kind: 'user', id: 't1', text: 'what is on today' }],
    decisions: { status: 'ok' },
    past: [],
    memory: {
      rules: { status: 'unavailable', doc: null },
    },
    ...over,
  };
}

function renderShell() {
  return render(
    <UserProvider value={user}>
      <WorkspaceShell />
    </UserProvider>,
  );
}

/*
  The pane inside the frame the shell gives it, so its `NavTrigger` sees the
  same `compact` the shell would hand down. The drawer stays shut: only the
  trigger's request to open it is under test here.
*/
function renderAgentView(compact: boolean, onNavOpenChange = vi.fn()) {
  return render(
    <UserProvider value={user}>
      <AppShell
        compact={compact}
        navOpen={false}
        onNavOpenChange={onNavOpenChange}
        navLabel="Navigation"
        sidebar={<span />}
      >
      <AgentView
        agentId="a-quill"
        tab="chat"
        onTab={() => {}}
        decisions={[]}
        threadGrants={[]}
        onGrantResolved={() => {}}
        onGranted={async () => true}
        onApprove={async () => {}}
        onDismiss={async () => {}}
        onUndo={async () => {}}
        busyIds={new Set<string>()}
        notices={new Map<string, string>()}
        decisionsError={null}
        onDecisionRaised={() => {}}
        onBack={() => {}}
        version={0}
        pendingReply={null}
        onPendingReplyConsumed={() => {}}
        onChanged={async () => {}}
      />
      </AppShell>
    </UserProvider>,
  );
}

beforeEach(() => {
  window.history.replaceState(null, '', '/workspace');
  boardMock.mockReset();
  boardMock.mockResolvedValue({ agents: [quill] });
  agentMock.mockReset();
  agentMock.mockResolvedValue(detail());
  decisionsMock.mockReset();
  decisionsMock.mockResolvedValue({ decisions: [] });
  grantsMock.mockReset();
  grantsMock.mockResolvedValue({ grants: [] });
  tasksMock.mockReset();
  tasksMock.mockResolvedValue({ tasks: [], unavailableAgents: [] });
  workspaceGrantActions.resetForTest();
});

afterEach(() => {
  /*
    `matchMedia` is a property the stub ADDED to jsdom's window — clearing it
    restores "no matchMedia at all", which is the state every other suite in
    this package renders under. Leaving a stub behind would silently put the
    next file on a desktop-or-compact viewport it never asked for.
  */
  clearViewport();
  // A failed assertion must not leave a stored rail or panel for the next case.
  localStorage.clear();
});

describe('the workspace shell below md', () => {
  it('moves the 236px nav off-canvas and keeps it reachable', async () => {
    setViewport(true);
    renderShell();

    // The shell has mounted (Today's empty state is on screen)…
    expect(await screen.findByText('Nothing is waiting on you.')).toBeTruthy();

    // …and the nav is NOT taking 236px of a 390px viewport.
    expect(screen.queryByRole('navigation')).toBeNull();

    // It is one tap away, not gone. This is the distinction the card draws:
    // content that is off-screen with no way back is a dead end; content behind
    // a labelled control is not.
    const trigger = screen.getByRole('button', { name: 'Open navigation' });
    // It is also where closing Settings sends focus on compact (TASK-474).
    expect(trigger.hasAttribute(NAV_TRIGGER_ATTR)).toBe(true);
    fireEvent.click(trigger);

    expect(await screen.findByRole('navigation')).toBeTruthy();
  });

  it('closes the nav once you pick something, so the sheet is not a trap', async () => {
    setViewport(true);
    renderShell();
    expect(await screen.findByText('Nothing is waiting on you.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const nav = await screen.findByRole('navigation');

    fireEvent.click(screen.getByRole('button', { name: /^Tasks/ }));

    await waitFor(() => expect(nav.isConnected).toBe(false));
  });

  it.each([
    ['Tasks', /^Tasks/],
    ['a chat', 'March'],
  ] as const)('picking %s in the drawer closes it and leaves focus on the menu button', async (_what, name) => {
    /*
      The drawer is gone once you pick, and with it everything that was focused
      inside it. The keyboard lands on the control that opens it again, not on
      <body> (S5a-1's walk saw this on kind; this pins it).

      THE READS AFTER THE PICK ARE HELD OPEN. Picking a chat swaps Today for
      the agent's view, and that view draws no header — so no menu button —
      until its read of the agent resolves. Radix puts focus back on the
      trigger that opened the drawer from a timeout; that trigger left with
      Today, so on a real network focus fell to <body> and stayed there. A mock
      that answers at once hides this: the new trigger is already mounted when
      Radix looks. So every agent read made after the pick waits until the
      drawer is gone, the way a slow connection leaves it.
    */
    setViewport(true);
    const withMarch = detail({
      past: [{ id: 'c-old', title: 'March', lastActivityAt: TEN_DAYS_AGO }],
    });
    let picked = false;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    agentMock.mockImplementation(async () => {
      if (picked) await gate;
      return withMarch;
    });
    renderShell();
    expect(await screen.findByText('Nothing is waiting on you.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });

    const row = await within(drawer).findByRole('button', { name });
    picked = true;
    fireEvent.click(row);

    await waitFor(() => expect(drawer.isConnected).toBe(false));
    // Radix's own restore (a 0 ms timeout) has had its turn by now.
    await new Promise((r) => setTimeout(r, 50));
    release();
    await waitFor(() => expect(document.activeElement?.matches(`[${NAV_TRIGGER_ATTR}]`)).toBe(true));
  });

  it('keeps the drawer open when you pick Search, and focuses the search box', async () => {
    setViewport(true);
    renderShell();
    expect(await screen.findByText('Nothing is waiting on you.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });

    fireEvent.click(await within(drawer).findByRole('button', { name: 'Search' }));

    const box = await within(drawer).findByRole('searchbox', { name: 'Search chats by title' });
    expect(screen.getByRole('dialog', { name: 'Navigation' })).toBeTruthy();
    await waitFor(() => expect(box).toHaveFocus());
  });

  it('opens the full nav in the drawer even when the desktop rail is collapsed', async () => {
    /*
      The rail preference is a desktop choice. The drawer always shows the full
      nav: the icon rail's children in a full-width drawer would be a cramped
      copy, and its "Search chats" would call a collapse toggle the drawer does
      not have — a dead control.
    */
    localStorage.setItem('ax-workspace-sidebar-collapsed', 'true');
    setViewport(true);
    renderShell();
    expect(await screen.findByText('Nothing is waiting on you.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const nav = await screen.findByRole('navigation', { name: 'Workspace' });

    // The expanded rows: Tasks carries its visible text (the rail's icon button
    // has only a name), and the chat list's search is the expanded "Search".
    expect(within(nav).getByText('Tasks')).toBeTruthy();
    expect(await within(nav).findByRole('button', { name: 'Search' })).toBeTruthy();
    expect(within(nav).queryByRole('button', { name: 'Search chats' })).toBeNull();
    // No collapse toggle in the drawer, either way round.
    expect(screen.queryByRole('button', { name: 'Show sidebar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Hide sidebar' })).toBeNull();
    // The desktop preference is untouched, so a wider window brings the rail back.
    expect(localStorage.getItem('ax-workspace-sidebar-collapsed')).toBe('true');
  });

  it('above md the nav is still the inline column it always was', async () => {
    setViewport(false);
    renderShell();

    expect(await screen.findByText('Nothing is waiting on you.')).toBeTruthy();
    // No sheet, no trigger — the desktop tree is untouched by this change.
    expect(screen.getByRole('navigation')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open navigation' })).toBeNull();
  });
});

describe('the agent pane below md', () => {
  it('keeps tablet details off-canvas without moving the navigation sidebar', async () => {
    setViewport(768);
    renderShell();
    expect(await screen.findByText('Nothing is waiting on you.')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Workspace' })).toBeTruthy();
    await pickAgent('Quill');
    expect(await screen.findByPlaceholderText('Message Quill')).toBeTruthy();
    // Not an inline column at tablet width: nothing beside the thread…
    expect(screen.queryByRole('complementary', { name: 'Files' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Files' }));
    // …it opens over it, as a sheet.
    const sheet = await screen.findByRole('dialog', { name: 'Files panel' });
    expect(within(sheet).getByRole('heading', { level: 2, name: 'Files' })).toBeTruthy();
    // The sidebar stayed a column (the modal sheet hides it from the a11y tree
    // while open, hence `hidden: true`) — not moved into a sheet of its own.
    expect(screen.getByRole('navigation', { name: 'Workspace', hidden: true })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open navigation', hidden: true })).toBeNull();
  });

  it('moves the 296px rail off-canvas and keeps it reachable', async () => {
    setViewport(true);
    renderAgentView(true);

    expect(await screen.findByPlaceholderText('Message Quill')).toBeTruthy();

    /*
      The rail is what squeezed the conversation column to ZERO pixels at 390px
      — measured, not inferred. Below `md` it must not be an inline column.
    */
    expect(screen.queryByText('What it may do alone')).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: 'Files' }));

    const sheet = await screen.findByRole('dialog', { name: 'Files panel' });
    expect(within(sheet).getByRole('heading', { level: 2, name: 'Files' })).toBeTruthy();
  });

  /*
    The toggles open the sheet from state, not from a Radix trigger, so
    nothing in Radix knows where to send focus back. Each way of closing it
    must land on the header toggle that opened it, not on <body>.
  */
  it.each(['Escape', 'Close', 'a click outside'] as const)('%s closes the sheet and returns focus to its toggle', async (how) => {
    setViewport(true);
    renderAgentView(true);
    expect(await screen.findByPlaceholderText('Message Quill')).toBeTruthy();

    const toggle = screen.getByRole('radio', { name: 'Files' });
    toggle.focus();
    fireEvent.click(toggle);
    const sheet = await screen.findByRole('dialog', { name: 'Files panel' });
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true));

    if (how === 'Escape') fireEvent.keyDown(sheet, { key: 'Escape' });
    if (how === 'Close') fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    if (how === 'a click outside') fireEvent.pointerDown(document.body, { button: 0 });

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Files' })));
    expect(screen.getByRole('radio', { name: 'Files' })).toHaveAttribute('aria-checked', 'false');
  });

  it('starts the sheet shut even when a desktop panel is remembered', async () => {
    /*
      Beside the thread a panel left open is a preference; over the thread it
      is a cover. A stored desktop choice must not reopen a sheet on a phone.
    */
    localStorage.setItem('ax-workspace-side-panel', 'files');
    setViewport(true);
    renderAgentView(true);

    expect(await screen.findByPlaceholderText('Message Quill')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('radio', { name: 'Files' })).toHaveAttribute('aria-checked', 'false');
    localStorage.clear();
  });

  it('closes the nav sheet when you open a past conversation from it', async () => {
    /*
      The chat list lives in the nav sheet now, and the sheet covers the
      thread it just changed. Tapping a past chat swaps the conversation
      BEHIND the overlay, so a sheet left open reads as a tap that did nothing
      (the rule the rail sheet followed when the list lived there, review
      finding 1).
    */
    setViewport(true);
    boardMock.mockResolvedValue({ agents: [quill] });
    agentMock.mockResolvedValue(
      detail({ past: [{ id: 'c-old', title: 'March', lastActivityAt: TEN_DAYS_AGO }] }),
    );
    renderShell();
    expect(await screen.findByText('Nothing is waiting on you.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const nav = await screen.findByRole('navigation', { name: 'Workspace' });

    fireEvent.click(await screen.findByRole('button', { name: 'March' }));

    await waitFor(() => expect(nav.isConnected).toBe(false));
    // …and the tap landed: the agent's view opened that past conversation.
    await waitFor(() => expect(agentMock).toHaveBeenCalledWith('a-quill', 'c-old'));
  });

  it('offers the roster from inside a thread, without going Back first', async () => {
    /*
      Below `md` the sidebar is off-canvas and this pane owns the screen. With
      no trigger here the only route to another agent was Back to Today, which
      costs the reader their place in the thread (review finding 2).
    */
    setViewport(true);
    const onNavOpenChange = vi.fn();
    renderAgentView(true, onNavOpenChange);

    const trigger = await screen.findByRole('button', { name: 'Open navigation' });
    // The agent route's own trigger is the compact Settings-close restore
    // target too — a Settings close can land back on this route (TASK-474).
    expect(trigger.hasAttribute(NAV_TRIGGER_ATTR)).toBe(true);
    fireEvent.click(trigger);
    expect(onNavOpenChange).toHaveBeenCalledTimes(1);
    expect(onNavOpenChange).toHaveBeenCalledWith(true);
  });

  it('above md the rail is still the inline column it always was', async () => {
    setViewport(false);
    renderAgentView(false);

    fireEvent.click(await screen.findByRole('radio', { name: 'Files' }));
    // A column on screen, not a sheet over the thread.
    const column = await screen.findByRole('complementary', { name: 'Files' });
    expect(within(column).getByRole('heading', { level: 2, name: 'Files' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    localStorage.clear();
    /*
      Inside the shell, the nav trigger stays off above `md` — the sidebar is a
      column on screen, and a second door to it would be two controls for one
      thing.
    */
    expect(
      screen.queryByRole('button', { name: 'Open navigation' }),
    ).toBeNull();
  });
});

/*
  Agent settings on a phone draws its own page (with its own menu button) and keeps the conversation mounted but
  hidden, so two menu buttons are mounted and only one is visible. Radix keeps ONE trigger ref per drawer, and each
  mounted trigger writes it. Closing the drawer with Escape returns focus to that ref, which must be the visible
  button: focus on a hidden one is focus nobody can see (in a browser it falls to <body>).
*/
describe('agent settings below md', () => {
  it('returns focus to the visible menu button when Escape closes the drawer', async () => {
    setViewport(true);
    render(
      <UserProvider value={user}>
        <AppShell compact navLabel="Navigation" sidebar={<span>nav</span>}>
          <AgentView
            agentId="a-quill"
            tab="chat"
            onTab={() => {}}
            settingsSection="model"
            onSettingsSection={() => {}}
            decisions={[]}
            threadGrants={[]}
            onGrantResolved={() => {}}
            onGranted={async () => true}
            onApprove={async () => {}}
            onDismiss={async () => {}}
            onUndo={async () => {}}
            busyIds={new Set<string>()}
            notices={new Map<string, string>()}
            decisionsError={null}
            onDecisionRaised={() => {}}
            onBack={() => {}}
            version={0}
            pendingReply={null}
            onPendingReplyConsumed={() => {}}
            onChanged={async () => {}}
          />
        </AppShell>
      </UserProvider>,
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Quill settings' })).toBeTruthy();
    // Both pages drew a menu button; only the settings page's is visible.
    const all = [...document.querySelectorAll<HTMLElement>(`[${NAV_TRIGGER_ATTR}]`)];
    expect(all).toHaveLength(2);
    const visible = screen.getByRole('button', { name: 'Open navigation' });
    expect(all.filter((b) => b.closest('[hidden]') === null)).toEqual([visible]);

    visible.focus();
    fireEvent.click(visible);
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });
    fireEvent.keyDown(drawer, { key: 'Escape' });
    await waitFor(() => expect(drawer.isConnected).toBe(false));

    expect(document.activeElement).toBe(visible);
  });
});
