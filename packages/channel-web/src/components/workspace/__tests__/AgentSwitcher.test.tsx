/**
 * The agent switcher: which agent the sidebar is about, plus its ⋮ menu
 * (settings, delete). Replaced the always-open Agents roster.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { deleteAgent } from '@/lib/admin';
import { personLabel, SHARING_COPY } from '@/lib/sharing-copy';
import { NEW_AGENT_OPENER_ATTR } from '@/lib/new-agent-return-focus';
import type { WorkspaceAgent } from '@/lib/workspace-api';
import { AgentSwitcher } from '../AgentSwitcher';

vi.mock('@/lib/admin', () => ({ deleteAgent: vi.fn() }));
const deleteMock = vi.mocked(deleteAgent);

function agent(id: string, name: string, state: WorkspaceAgent['state'] = 'resting'): WorkspaceAgent {
  return { id, name, state, now: null, counter: null, startedAt: null, stoppedReason: null };
}
const ADA = agent('a1', 'Ada');
const BO = agent('a2', 'Bo');

function renderSwitcher(over: Partial<React.ComponentProps<typeof AgentSwitcher>> = {}) {
  const props = {
    agents: [ADA, BO],
    selected: ADA as WorkspaceAgent | null,
    onSelect: vi.fn(),
    onCreateAgent: vi.fn(),
    onOpenSettings: vi.fn(),
    onDeleted: vi.fn(),
    ...over,
  };
  return { ...render(<AgentSwitcher {...props} />), props };
}

/** The state word an item carries: its leading mark, an image named with the word, is the item's description. */
function stateOf(item: HTMLElement): string | null {
  const lead = document.getElementById(item.getAttribute('aria-describedby') ?? '');
  return lead?.querySelector('[role="img"]')?.getAttribute('aria-label') ?? null;
}

const press = (el: HTMLElement) => fireEvent.pointerDown(el, { button: 0, ctrlKey: false });
const trigger = () => screen.getByRole('button', { name: /Switch agent$/ });

async function openDelete() {
  press(screen.getByRole('button', { name: 'Options for Ada' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete agent…' }));
  return screen.findByRole('dialog', { name: 'Delete agent?' });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AgentSwitcher — collapsed trigger says its words once', () => {
  it('with the tooltip open, the trigger gains no second description of "Switch agent"', async () => {
    renderSwitcher({ collapsed: true });
    const button = trigger();
    act(() => button.focus());
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Switch agent');
    expect(button).not.toHaveAttribute('aria-describedby');
    expect(button).toHaveAccessibleDescription('');
  });
});

describe('AgentSwitcher — picking an agent', () => {
  it('lists every agent with a check on the selected one, and switches', async () => {
    const { props } = renderSwitcher();
    press(trigger());
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Ada', 'Bo', 'New agent']);
    const [ada, bo] = items as [HTMLElement, HTMLElement, HTMLElement];
    // The state is the item's description (its mark's word); the chosen agent is the current one.
    expect(ada).toHaveAccessibleName('Ada');
    expect(stateOf(ada)).toBe('Resting');
    expect(ada).toHaveAttribute('aria-current', 'true');
    expect(bo).not.toHaveAttribute('aria-current');
    fireEvent.click(bo);
    await waitFor(() => expect(props.onSelect).toHaveBeenCalledWith('a2'));
  });

  it('starts a new agent from the menu', async () => {
    const { props } = renderSwitcher();
    press(trigger());
    fireEvent.click(await screen.findByRole('menuitem', { name: 'New agent' }));
    await waitFor(() => expect(props.onCreateAgent).toHaveBeenCalledTimes(1));
  });

  it('marks the trigger as where focus returns after the new-agent flow (TASK-510)', () => {
    renderSwitcher();
    expect(trigger()).toHaveAttribute(NEW_AGENT_OPENER_ATTR);
    expect(document.querySelectorAll(`[${NEW_AGENT_OPENER_ATTR}]`)).toHaveLength(1);
  });

  it('flags another agent waiting on you — and only another one', () => {
    const dot = () => trigger().querySelector('[data-shape="diamond"]');
    const { unmount } = renderSwitcher({ agents: [agent('a1', 'Ada', 'waiting'), BO], selected: agent('a1', 'Ada', 'waiting') });
    expect(dot()).toBeNull();
    unmount();
    renderSwitcher({ agents: [ADA, agent('a2', 'Bo', 'waiting')] });
    expect(dot()).toBeTruthy();
  });

  it('flags another agent waiting on you on the collapsed rail too', () => {
    renderSwitcher({ collapsed: true, agents: [ADA, agent('a2', 'Bo', 'waiting')] });
    expect(trigger().querySelector('[data-shape="diamond"]')).toBeTruthy();
  });

  // An agent's name runs to 128 characters. The old trigger truncated it; this one wraps it, so all of it is on screen.
  it('shows a long agent name in full on the trigger, wrapping rather than cut off', () => {
    const long = `Quarterly regional revenue reconciliation assistant for ${'the north-east accounts team '.repeat(3)}`.trim();
    const a = agent('a1', long);
    renderSwitcher({ agents: [a, BO], selected: a });
    const name = Array.from(trigger().querySelectorAll('span')).find((s) => s.textContent === long);
    expect(name).toBeDefined();
    expect(name!.className).toMatch(/ax-break-anywhere/);
    expect(name!.className).not.toMatch(/truncate/);
  });

  it('offers only "Create your first agent" when there are no agents', () => {
    const { props } = renderSwitcher({ agents: [], selected: null });
    expect(screen.queryByRole('button', { name: /Switch agent/ })).toBeNull();
    const create = screen.getByRole('button', { name: 'Create your first agent' });
    expect(create).toHaveAttribute(NEW_AGENT_OPENER_ATTR);
    fireEvent.click(create);
    expect(props.onCreateAgent).toHaveBeenCalledTimes(1);
  });
});

describe('AgentSwitcher — who shared an agent (TASK-1247)', () => {
  const shared = (over: Partial<WorkspaceAgent>): WorkspaceAgent => ({
    ...agent('a2', 'Bo'),
    access: 'audience',
    ...over,
  });

  it('an agent shared with you says who shared it', async () => {
    renderSwitcher({ agents: [ADA, shared({ sharedBy: 'Vinay Pulim' })] });
    press(trigger());
    const items = await screen.findAllByRole('menuitem');
    expect(items[1]).toHaveTextContent(SHARING_COPY.sharedBy('Vinay Pulim'));
    expect(items[0]).not.toHaveTextContent(/Shared/);
  });

  it('the two-line row is valid HTML: no block element inside a span', async () => {
    renderSwitcher({ agents: [ADA, shared({ sharedBy: 'Vinay Pulim' })] });
    press(trigger());
    const items = await screen.findAllByRole('menuitem');
    expect(items[1]!.querySelectorAll('span div, span p')).toHaveLength(0);
  });

  it('an unknown name reads as shared with you', async () => {
    renderSwitcher({ agents: [ADA, shared({ sharedBy: null })] });
    press(trigger());
    const items = await screen.findAllByRole('menuitem');
    expect(items[1]).toHaveTextContent(SHARING_COPY.sharedBy(null));
  });

  it('fences the name it shows', async () => {
    const spoof = 'Vi' + String.fromCharCode(0x202e) + 'nay';
    renderSwitcher({ agents: [ADA, shared({ sharedBy: spoof })] });
    press(trigger());
    const items = await screen.findAllByRole('menuitem');
    expect(items[1]?.textContent).toContain(SHARING_COPY.sharedBy(personLabel(spoof)));
  });

  it('an agent you only use has no settings or delete', () => {
    const only = shared({ id: 'a1', name: 'Ada' });
    renderSwitcher({ agents: [only], selected: only });
    expect(screen.queryByRole('button', { name: 'Options for Ada' })).toBeNull();
  });

  it('a co-owner gets settings but not delete', async () => {
    const co = shared({ id: 'a1', name: 'Ada', access: 'co-owner' });
    renderSwitcher({ agents: [co], selected: co });
    press(screen.getByRole('button', { name: 'Options for Ada' }));
    expect(await screen.findByRole('menuitem', { name: 'Agent settings' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Delete agent…' })).toBeNull();
  });

  it('your own and team agents keep settings and delete', async () => {
    for (const access of ['creator', 'team', undefined] as const) {
      const a = access === undefined ? ADA : { ...ADA, access };
      const { unmount } = renderSwitcher({ agents: [a], selected: a });
      press(screen.getByRole('button', { name: 'Options for Ada' }));
      expect(await screen.findByRole('menuitem', { name: 'Agent settings' })).toBeTruthy();
      expect(screen.getByRole('menuitem', { name: 'Delete agent…' })).toBeTruthy();
      unmount();
    }
  });
});

describe('AgentSwitcher — the ⋮ agent menu', () => {
  it('sits beside the switcher with the vertical three-dot icon', () => {
    renderSwitcher();
    const dots = screen.getByRole('button', { name: 'Options for Ada' });
    expect(dots.querySelector('svg')?.getAttribute('class')).toMatch(/ellipsis-vertical/);
  });

  it('opens the selected agent’s settings', async () => {
    const { props } = renderSwitcher();
    press(screen.getByRole('button', { name: 'Options for Ada' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Agent settings' }));
    await waitFor(() => expect(props.onOpenSettings).toHaveBeenCalledWith('a1'));
  });

  it('never locks the page (it opens a dialog)', async () => {
    renderSwitcher();
    press(screen.getByRole('button', { name: 'Options for Ada' }));
    expect(await screen.findAllByRole('menuitem')).not.toHaveLength(0);
    expect(document.body.style.pointerEvents).not.toBe('none');
  });

  it('deletes only after a confirmation that says what goes with it', async () => {
    deleteMock.mockResolvedValueOnce(undefined);
    const { props } = renderSwitcher();
    const dialog = await openDelete();
    expect(dialog).toHaveTextContent('conversations');
    expect(dialog).toHaveTextContent('cannot be undone');
    expect(deleteMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete agent' }));
    await waitFor(() => expect(props.onDeleted).toHaveBeenCalledWith('a1'));
    expect(deleteMock).toHaveBeenCalledWith('a1');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the dialog open and says nothing was removed when the delete fails', async () => {
    deleteMock.mockRejectedValueOnce(new Error('delete agent: 403'));
    const { props } = renderSwitcher();
    await openDelete();
    fireEvent.click(screen.getByRole('button', { name: 'Delete agent' }));
    expect(
      await screen.findByText('We couldn’t delete this agent just now, so nothing was removed. Please try again.'),
    ).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Delete agent?' })).toBeTruthy();
    expect(props.onDeleted).not.toHaveBeenCalled();
  });

  it('Cancel deletes nothing', async () => {
    renderSwitcher();
    await openDelete();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('draws no ⋮ when there is nothing to put in it', () => {
    renderSwitcher({ onOpenSettings: undefined, onDeleted: undefined });
    expect(screen.queryByRole('button', { name: 'Options for Ada' })).toBeNull();
  });
});
