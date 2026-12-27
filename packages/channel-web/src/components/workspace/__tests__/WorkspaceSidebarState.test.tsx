/**
 * TASK-485 — the roster says each agent's state, not just paints it.
 *
 * The roster is now the agent switcher's menu: each item is a state dot plus
 * the agent's name, and the trigger names the selected agent and its state.
 * The dot was `aria-hidden` and told the state by colour alone, so two readers
 * got no state at all: someone who cannot tell the hues apart (WCAG 1.4.1), and
 * someone on a screen reader, for whom the state was not in the tree (1.1.1).
 *
 * jsdom has no CSS and no layout, so nothing here asserts what a dot LOOKS
 * like. The first block asserts the accessibility tree, which is real: each
 * item's accessible name is the agent's name, and its leading mark, an image
 * named with the state word, is the item's description. The second pins that
 * the non-colour channel exists at all — every state gets its own `data-shape`
 * — which is a structural claim about the markup, not a visual one.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { UserProvider } from '@/lib/user-context';
import type { WorkspaceAgent } from '@/lib/workspace-api';
import { WorkspaceSidebarNav } from '../WorkspaceSidebar';

function agent(id: string, name: string, state: WorkspaceAgent['state']): WorkspaceAgent {
  return { id, name, state, now: null } as unknown as WorkspaceAgent;
}

const AGENTS = [
  agent('a1', 'Ada', 'working'),
  agent('a2', 'Bo', 'waiting'),
  agent('a3', 'Cy', 'resting'),
  agent('a4', 'Di', 'stopped'),
];

function renderRoster(
  agents = AGENTS,
  overrides: Partial<React.ComponentProps<typeof WorkspaceSidebarNav>> = {},
) {
  return render(
    <UserProvider
      value={{ id: 'u1', email: 'u@example.com', name: 'Uma', role: 'user' } as never}
    >
      <WorkspaceSidebarNav
        agents={agents}
        route="today"
        selectedAgentId="a1"
        pendingCount={0}
        onToday={vi.fn()}
        onTasks={vi.fn()}
        onSkills={vi.fn()}
        onAgent={vi.fn()}
        chats={null}
        chatsError={false}
        onOpenChat={vi.fn()}
        onNewChat={vi.fn(async () => {})}
        onChatsChanged={vi.fn()}
        {...overrides}
      />
    </UserProvider>,
  );
}

/** Open the switcher (Radix opens on pointerdown, not click). */
function openSwitcher() {
  fireEvent.pointerDown(screen.getByRole('button', { name: /Switch agent$/ }), {
    button: 0,
    ctrlKey: false,
  });
}

/** The state word an item carries: its leading mark, an image named with the word, is the item's description. */
function stateOf(item: HTMLElement): string | null {
  const lead = document.getElementById(item.getAttribute('aria-describedby') ?? '');
  return lead?.querySelector('[role="img"]')?.getAttribute('aria-label') ?? null;
}

describe('WorkspaceSidebar switcher — agent state is not colour-only (TASK-485)', () => {
  // A menu item's name is the agent's; its mark's word is the item's description.
  it.each([
    ['Ada', 'Working'],
    ['Bo', 'Waiting on you'],
    ['Cy', 'Resting'],
    ['Di', 'Stopped'],
  ])('names the %s menu item and gives it its state word', (who, state) => {
    renderRoster();
    openSwitcher();
    const item = screen.getByRole('menuitem', { name: who });
    expect(stateOf(item)).toBe(state);
  });

  it('names the selected agent and its state on the trigger', () => {
    renderRoster(AGENTS, { selectedAgentId: 'a2' });
    expect(
      screen.getByRole('button', { name: 'Bo, waiting on you. Switch agent' }),
    ).toBeTruthy();
  });

  it('reads an out-of-contract state as resting, not a crash', () => {
    // Malformed server data: the state word must not turn into a thrown render.
    renderRoster([agent('a9', 'Ez', 'paused' as WorkspaceAgent['state'])], {
      selectedAgentId: 'a9',
    });
    openSwitcher();
    expect(stateOf(screen.getByRole('menuitem', { name: 'Ez' }))).toBe('Resting');
  });

  it('gives each state its own shape, not just its own colour', () => {
    renderRoster();
    openSwitcher();
    const shape = (who: string) => {
      const row = screen.getByRole('menuitem', { name: new RegExp(`^${who}\\b`) });
      const mark = row.querySelector('svg[data-shape]');
      expect(mark, `${who} row has no state mark`).not.toBeNull();
      return mark!.getAttribute('data-shape');
    };
    const shapes = ['Ada', 'Bo', 'Cy', 'Di'].map(shape);
    expect(shapes).toEqual(['circle', 'diamond', 'ring', 'square']);
    expect(new Set(shapes).size).toBe(4);
  });

  it('draws every roster mark at one fixed size (TASK-546)', () => {
    // A fixed-size SVG replaces the old per-state slot: the agent names start
    // at one offset whatever the state.
    renderRoster();
    openSwitcher();
    for (const who of ['Ada', 'Bo', 'Cy', 'Di']) {
      const row = screen.getByRole('menuitem', { name: new RegExp(`^${who}\\b`) });
      const mark = row.querySelector('svg[data-shape]')!;
      expect(mark.getAttribute('class')!.split(/\s+/), who).toEqual(
        expect.arrayContaining(['ax-h-md', 'ax-w-md', 'ax-shrink-0']),
      );
    }
  });

  it('switches agents from the menu', async () => {
    const onAgent = vi.fn();
    renderRoster(AGENTS, { onAgent });
    openSwitcher();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cy' }));
    await waitFor(() => expect(onAgent).toHaveBeenCalledWith('a3'));
  });
});

describe('the Tasks row (TASK-909)', () => {
  const workspaceNav = () => screen.getByRole('navigation', { name: 'Workspace' });

  it('lists Today, Tasks, Skills, then the agent switcher, and opens Tasks and Skills', () => {
    const onTasks = vi.fn();
    const onSkills = vi.fn();
    renderRoster(AGENTS, { onTasks, onSkills });
    const names = within(workspaceNav())
      .getAllByRole('button')
      .slice(0, 4)
      .map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim());
    expect(names).toEqual(['Today', 'Tasks', 'Skills', 'Ada, working, another agent is waiting on you. Switch agent']);
    expect(within(workspaceNav()).queryByRole('button', { name: /^Agents/ })).toBeNull();

    fireEvent.click(within(workspaceNav()).getByRole('button', { name: 'Tasks' }));
    expect(onTasks).toHaveBeenCalledTimes(1);
    fireEvent.click(within(workspaceNav()).getByRole('button', { name: 'Skills' }));
    expect(onSkills).toHaveBeenCalledTimes(1);
  });

  it('marks Tasks active on the Tasks page', () => {
    renderRoster(AGENTS, { route: 'tasks' });
    const nav = within(workspaceNav());
    expect(nav.getByRole('button', { name: 'Tasks' })).toHaveAttribute('aria-current', 'page');
    expect(nav.getByRole('button', { name: 'Today' })).not.toHaveAttribute('aria-current');
    expect(nav.queryByRole('button', { name: 'Activity' })).toBeNull();
  });

  it('Today and Tasks say which one is current', () => {
    // Expanded, on Today, with two things waiting: the name carries the count.
    const { unmount } = renderRoster(AGENTS, { route: 'today', pendingCount: 2 });
    let nav = within(workspaceNav());
    expect(nav.getByRole('button', { name: 'Today 2 waiting on you' })).toHaveAttribute('aria-current', 'page');
    expect(nav.getByRole('button', { name: 'Tasks' })).not.toHaveAttribute('aria-current');
    unmount();
    // The icon rail says the same, not by colour alone.
    renderRoster(AGENTS, { route: 'tasks', collapsed: true });
    nav = within(workspaceNav());
    expect(nav.getByRole('button', { name: 'Tasks' })).toHaveAttribute('aria-current', 'page');
    expect(nav.getByRole('button', { name: 'Today' })).not.toHaveAttribute('aria-current');
  });

  it('puts Tasks and Skills between Today and the switcher in the icon rail', () => {
    renderRoster(AGENTS, { collapsed: true, route: 'skills' });
    expect(within(workspaceNav()).getByRole('button', { name: 'Skills' })).toHaveAttribute('aria-current', 'page');
    const labels = within(workspaceNav())
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'));
    expect(labels).toEqual([
      'Today',
      'Tasks',
      'Skills',
      'Ada, working, another agent is waiting on you. Switch agent',
      'New chat',
      'Search chats',
    ]);
  });
});

describe('the sidebar chat list', () => {
  const chats = {
    agentId: 'a1',
    chats: [
      { id: 'c-live', title: 'New plans', lastActivityAt: new Date().toISOString() },
      { id: 'c-old', title: 'Old plans', lastActivityAt: new Date().toISOString() },
    ],
    openId: 'c-old',
  };

  it('lists the selected agent\'s chats under New chat and Search', () => {
    renderRoster(AGENTS, { chats, route: 'agent' });
    const nav = within(screen.getByRole('navigation', { name: 'Workspace' }));
    expect(nav.getByRole('button', { name: 'New chat' })).toBeTruthy();
    expect(nav.getByRole('button', { name: 'Search' })).toBeTruthy();
    expect(nav.getByRole('button', { name: 'Old plans' })).toHaveAttribute('aria-current', 'page');
  });

  it('marks no chat as open off the agent route', () => {
    renderRoster(AGENTS, { chats, route: 'today' });
    expect(screen.getByRole('button', { name: 'Old plans' })).not.toHaveAttribute('aria-current');
  });

  it('opens the collapsed rail\'s Search straight into the search box', () => {
    const onCollapse = vi.fn();
    const { rerender } = renderRoster(AGENTS, { chats, collapsed: true, onCollapse });
    fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
    expect(onCollapse).toHaveBeenCalledTimes(1);
    // It asks to expand, not to flip whatever the rail happens to be.
    expect(onCollapse).toHaveBeenCalledWith(false);
    rerender(
      <UserProvider
        value={{ id: 'u1', email: 'u@example.com', name: 'Uma', role: 'user' } as never}
      >
        <WorkspaceSidebarNav
          agents={AGENTS}
          route="today"
          selectedAgentId="a1"
          pendingCount={0}
          onToday={vi.fn()}
          onTasks={vi.fn()}
        onSkills={vi.fn()}
          onAgent={vi.fn()}
          chats={chats}
          chatsError={false}
          onOpenChat={vi.fn()}
          onNewChat={vi.fn(async () => {})}
          onChatsChanged={vi.fn()}
          collapsed={false}
          onCollapse={onCollapse}
        />
      </UserProvider>,
    );
    expect(screen.getByRole('searchbox', { name: 'Search chats by title' })).toBeTruthy();
  });
});

describe('the sidebar collapse toggle', () => {
  it('sets the state it names rather than merely flipping', () => {
    const onCollapse = vi.fn();
    const { unmount } = renderRoster(AGENTS, { collapsed: true, onCollapse });
    fireEvent.click(screen.getByRole('button', { name: 'Show sidebar' }));
    expect(onCollapse).toHaveBeenLastCalledWith(false);
    unmount();
    renderRoster(AGENTS, { collapsed: false, onCollapse });
    fireEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }));
    expect(onCollapse).toHaveBeenLastCalledWith(true);
    expect(onCollapse).toHaveBeenCalledTimes(2);
  });
});
