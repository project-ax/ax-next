/**
 * The agent settings page on its own (TASK-888): the honest empty states, the
 * phone's list → section → list flow, and the heading outline.
 *
 * The URL half — deep links, canonical addresses, the rail's way in and
 * "Back to Quill" keeping the conversation — is pinned from the shell's side in
 * `WorkspaceShellRouting.test.tsx`. jsdom has no layout, so nothing here
 * claims anything about widths; the `stacked` prop says which flow is drawn.
 */
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WorkspaceAgent } from '@/lib/workspace-api';
import {
  AGENT_SETTINGS_SECTIONS,
  type AgentSettingsSection,
} from '@/lib/workspace-route';
import { headingOutline } from '@/test-utils/heading-outline';
import { AgentSettings } from '../AgentSettings';
import { getAdminAgent, patchAgent } from '@/lib/admin';

vi.mock('@/lib/admin', async (original) => ({
  ...(await original<typeof import('@/lib/admin')>()),
  getAdminAgent: vi.fn(),
  patchAgent: vi.fn(async () => undefined),
}));


vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      rail: vi.fn(async () => null),
      revokeGrant: vi.fn(),
      abilities: vi.fn(async () => ({ abilities: {} })),
    },
  };
});

vi.mock('@/lib/agent-slack', async (original) => ({
  ...(await original<typeof import('@/lib/agent-slack')>()),
  fetchAgentSlack: vi.fn(async () => ({ state: 'personal-agent', botName: 'canopy', answersDms: false, dmAgentName: null })),
}));

vi.mock('@/lib/agent-apps', async (original) => ({
  ...(await original<typeof import('@/lib/agent-apps')>()),
  fetchAgentApps: vi.fn(async () => ({ enabled: false })),
}));

const quill: WorkspaceAgent = {
  id: 'a-quill',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

/** The page with its section held in state, as the shell's URL would hold it. */
function Harness({
  initial = 'instructions',
  stacked = false,
  startOnList = true,
  memory = null,
  onBack = vi.fn(),
  inPlace,
  onList,
}: {
  initial?: AgentSettingsSection;
  stacked?: boolean;
  startOnList?: boolean;
  memory?: React.ReactNode;
  onBack?: () => void;
  inPlace?: React.ReactNode;
  onList?: (isOnScreen: boolean | null) => void;
}) {
  const [section, setSection] = useState<AgentSettingsSection>(initial);
  return (
    <AgentSettings
      agent={quill}
      section={section}
      onSection={setSection}
      onBack={onBack}
      stacked={stacked}
      startOnList={startOnList}
      busy={false}
      instructions={<textarea aria-label="Instructions for Quill" />}
      memory={memory}
      inPlace={inPlace}
      {...(onList !== undefined && { onList })}
    />
  );
}

describe('AgentSettings — desktop', () => {
  it('heads the page with the agent, and the section under it', () => {
    render(<Harness initial="model" />);
    expect(headingOutline()).toEqual(['h1: Quill settings', 'h2: Model']);
    expect(
      screen.getByText(
        'These only change Quill. Connectors your whole team shares live in Admin.',
      ),
    ).toBeTruthy();
  });

  it('lists every section in the nav, in order, with the open one marked', () => {
    render(<Harness initial="memory" />);
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    const items = within(nav).getAllByRole('button');
    expect(items.map((b) => b.textContent)).toEqual([
      'Instructions',
      'Sharing',
      'Model',
      'Connectors',
      'Slack',
      'Apps',
      'Memory',
      'Housekeeping',
    ]);
    expect(items.filter((b) => b.getAttribute('aria-current') === 'page')).toHaveLength(1);
    expect(within(nav).getByRole('button', { name: 'Memory' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it("the Slack section doesn't promise channels: a personal agent has none", () => {
    render(<Harness initial="slack" />);
    expect(screen.queryByText(/The Slack channels Quill answers in/)).toBeNull();
    expect(screen.getByText('How Quill works in Slack.')).toBeTruthy();
  });

  it('settings sections include apps right after slack', () => {
    expect(AGENT_SETTINGS_SECTIONS).toHaveLength(8);
    expect(AGENT_SETTINGS_SECTIONS.indexOf('apps')).toBe(AGENT_SETTINGS_SECTIONS.indexOf('slack') + 1);
  });

  it('hosts the Apps section, saying what it is for', async () => {
    render(<Harness initial="apps" />);
    expect(headingOutline()[1]).toBe('h2: Apps');
    expect(screen.getByText('Apps built on your apps platform that use Quill and its connectors.')).toBeTruthy();
    expect(await screen.findByText("The apps platform isn't set up here")).toBeTruthy();
  });

  it('marks the open section in the menu, with no breadcrumb', () => {
    render(<Harness initial="model" />);
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    const current = within(nav)
      .getAllByRole('button')
      .filter((b) => b.getAttribute('aria-current') !== null);
    expect(current.map((b) => b.textContent)).toEqual(['Model']);
    expect(screen.queryByRole('navigation', { name: 'breadcrumb' })).toBeNull();
  });

  it('goes back to the agent from "Back to Quill"', () => {
    const onBack = vi.fn();
    render(<Harness onBack={onBack} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Quill' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  /*
    One tree in every mode: the menu beside the body comes and goes with
    `stacked`, and the section under it is the same element, so an unsaved
    Instructions edit survives a resize across lg.
  */
  it('keeps an unsaved edit when the menu goes away (stacked)', () => {
    const view = render(<Harness initial="instructions" />);
    const box = screen.getByRole('textbox', { name: 'Instructions for Quill' });
    fireEvent.change(box, { target: { value: '- cc Priya' } });

    view.rerender(<Harness initial="instructions" stacked />);

    expect(screen.queryByRole('navigation', { name: 'Settings sections' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Instructions for Quill' })).toBe(box);
    expect(box).toHaveValue('- cc Priya');
  });

  it('hosts the rules editor under Instructions, with the verbatim promise', () => {
    render(<Harness initial="instructions" />);
    expect(screen.getByRole('textbox', { name: 'Instructions for Quill' })).toBeTruthy();
    expect(
      screen.getByText('Kept word for word. Quill reads them before every run.'),
    ).toBeTruthy();
  });

  it.each([
    [
      'model',
      'Using the workspace default',
      "Picking a model just for Quill isn't here yet. Until it is, Quill uses whatever model your admin set for the whole workspace.",
    ],
  ] as const)('says the %s section is empty, honestly, with no controls', (section, title, body) => {
    render(<Harness initial={section} />);
    // The empty state is the title's own block: its description sits beside it.
    const empty = screen.getByText(title).parentElement;
    expect(empty).not.toBeNull();
    if (body !== null) expect(within(empty as HTMLElement).getByText(body)).toBeTruthy();
    // No fake controls: nothing to press, type in or toggle inside it.
    expect(within(empty as HTMLElement).queryAllByRole('button')).toHaveLength(0);
    expect(within(empty as HTMLElement).queryAllByRole('textbox')).toHaveLength(0);
    expect(within(empty as HTMLElement).queryAllByRole('switch')).toHaveLength(0);
    expect(within(empty as HTMLElement).queryAllByRole('combobox')).toHaveLength(0);
  });

  it('hosts structured routines and permission disclosure in the agent shell', () => {
    render(<Harness initial="routines" />);
    expect(screen.getByRole('link', { name: 'Open Tasks' })).toHaveAttribute('href', '/workspace/tasks');
    expect(screen.queryByRole('button', { name: 'New routine' })).toBeNull();
    expect(screen.getByText(/built-in maintenance/)).toBeVisible();
    expect(screen.getByText('Loading task permissions')).toBeVisible();
  });

  it('the Default routines Section is an h3 under the routines section’s h2', async () => {
    render(<Harness initial="routines" />);
    expect(await screen.findByRole('heading', { level: 3, name: 'Default routines' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Housekeeping' })).toBeInTheDocument();
  });

  it('draws the memories list it is given under Memory', () => {
    render(<Harness initial="memory" memory={<p>the memories list</p>} />);
    expect(screen.getByText('the memories list')).toBeTruthy();
  });

  it('says nothing over the memories: their page does', () => {
    render(<Harness initial="memory" memory={<p>the memories list</p>} />);
    expect(screen.getByRole('region', { name: 'Memory' }).textContent).toBe('Memorythe memories list');
  });

  it('never leaves Memory blank on a deployment that keeps no memories', () => {
    render(<Harness initial="memory" memory={null} />);
    expect(screen.getByText('No memories to show')).toBeTruthy();
  });

  it('renders something in every section — none of them is blank', () => {
    for (const section of AGENT_SETTINGS_SECTIONS) {
      const { unmount } = render(<Harness initial={section} />);
      const region = screen.getByRole('region', { name: screen.getByRole('heading', { level: 2 }).textContent ?? '' });
      expect(region.textContent?.length ?? 0).toBeGreaterThan(
        (screen.getByRole('heading', { level: 2 }).textContent ?? '').length,
      );
      unmount();
    }
  });
});

describe('AgentSettings — phone', () => {
  it('shows the section list first, drills in on a tap, and comes back out', () => {
    render(<Harness stacked initial="instructions" />);

    // The list, with a one-line summary per section and no nav column.
    expect(screen.queryByRole('navigation', { name: 'Settings sections' })).toBeNull();
    const list = screen.getByRole('list', { name: 'Settings sections' });
    const rows = within(list).getAllByRole('button');
    expect(rows).toHaveLength(AGENT_SETTINGS_SECTIONS.length);
    const memory = within(list).getByRole('button', { name: 'Memory' });
    expect(within(memory.closest('li')!).getByText('What Quill remembers')).toBeTruthy();
    expect(headingOutline()).toEqual(['h1: Quill settings']);

    fireEvent.click(within(list).getByRole('button', { name: /^Model/u }));

    expect(headingOutline()).toEqual(['h1: Quill settings', 'h2: Model']);
    expect(screen.getByText('Using the workspace default')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Settings sections' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Back to Settings' }));

    expect(screen.getByRole('list', { name: 'Settings sections' })).toBeTruthy();
    expect(headingOutline()).toEqual(['h1: Quill settings']);
  });

  it('goes back to the agent from the list', () => {
    const onBack = vi.fn();
    render(<Harness stacked onBack={onBack} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Quill' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('opens drilled into the section without startOnList, and on the list with it', () => {
    const view = render(<Harness stacked initial="model" startOnList={false} />);
    expect(headingOutline()).toEqual(['h1: Quill settings', 'h2: Model']);
    expect(screen.queryByRole('list', { name: 'Settings sections' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Back to Settings' })).toBeTruthy();
    view.unmount();

    render(<Harness stacked initial="model" startOnList />);
    expect(headingOutline()).toEqual(['h1: Quill settings']);
    expect(screen.getByRole('list', { name: 'Settings sections' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back to Quill' })).toBeTruthy();
  });

  /*
    R15 (a): below `lg` the drill swaps the list for the section and back, so the control that was clicked leaves the
    document and focus would fall to <body>. The person's own drill-in lands on the open section's h2; drilling out
    lands on the row of the section just left.
  */
  it('moves focus to the section title on drill-in, and to the row just left on drill-out', () => {
    render(<Harness stacked initial="instructions" />);
    const list = screen.getByRole('list', { name: 'Settings sections' });
    const model = within(list).getByRole('button', { name: /^Model/u });
    model.focus();

    fireEvent.click(model);

    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: 'Model' }));

    fireEvent.click(screen.getByRole('button', { name: 'Back to Settings' }));

    const back = within(screen.getByRole('list', { name: 'Settings sections' })).getByRole('button', { name: /^Model/u });
    expect(document.activeElement).toBe(back);
  });

  it('gives its place to a page inside a section, and has the section open when that goes', () => {
    const view = render(<Harness stacked initial="memory" memory={<p>the memories list</p>} />);
    fireEvent.click(screen.getByRole('button', { name: /^Memory/u }));
    view.rerender(<Harness stacked initial="memory" memory={<p>the memories list</p>} inPlace={<h1>Customers</h1>} />);
    expect(headingOutline()).toEqual(['h1: Customers']);
    expect(screen.queryByText('the memories list')).toBeNull();
    view.rerender(<Harness stacked initial="memory" memory={<p>the memories list</p>} />);
    expect(screen.getByText('the memories list')).toBeInTheDocument();
  });

  it('says when its list is on screen instead of a section', () => {
    const onList = vi.fn();
    render(<Harness stacked initial="memory" onList={onList} />);
    expect(onList).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: /^Memory/u }));
    expect(onList).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Settings' }));
    expect(onList).toHaveBeenLastCalledWith(true);
  });

  it('does not move focus when it opens on a section (a deep link) or on the list', () => {
    const view = render(<Harness stacked initial="model" startOnList={false} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Model' })).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
    view.unmount();

    render(<Harness stacked initial="model" startOnList />);
    expect(screen.getByRole('list', { name: 'Settings sections' })).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it('keeps every row at least 48px tall', () => {
    // jsdom has no layout; this pins the phone height on the row box (ListRow's), 4px over a touch target.
    render(<Harness stacked />);
    const list = screen.getByRole('list', { name: 'Settings sections' });
    for (const row of within(list).getAllByRole('button')) {
      expect(row.closest('li')!.firstElementChild!).toHaveClass('ax-min-h-row-touch');
    }
  });
});

it('opens the named section on a mobile direct link or reload', () => {
  render(<Harness stacked initial="model" startOnList={false} />);
  expect(screen.getByRole('heading', { level: 1, name: 'Quill settings' })).toBeTruthy();
  expect(screen.getByRole('heading', { level: 2, name: 'Model' })).toBeTruthy();
  expect(screen.getByText('Using the workspace default')).toBeTruthy();
});


describe('AgentSettings — Advanced limits', () => {
  const base = { id: 'a-quill', turnLimitMinutes: null, idleMinutes: null, runnerSize: null };
  const sized = {
    cpuMillis: { request: 2000, limit: 4000 },
    memoryMiB: { request: 1000, limit: 1000 },
  };

  beforeEach(() => {
    vi.mocked(getAdminAgent).mockReset();
    vi.mocked(patchAgent).mockReset();
    vi.mocked(patchAgent).mockResolvedValue(undefined);
  });

  async function openAdvanced(agent: Record<string, unknown> = base) {
    vi.mocked(getAdminAgent).mockResolvedValue(agent as never);
    render(<Harness initial="routines" />);
    expect(screen.queryByLabelText('Longest one reply can run (minutes)')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Advanced/ }));
    return screen.findByLabelText('Longest one reply can run (minutes)');
  }
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  it('lives under Housekeeping, not Model', () => {
    render(<Harness initial="model" />);
    expect(screen.queryByRole('button', { name: /Advanced/ })).toBeNull();
  });

  it('Advanced shows turn, idle and one box each for processor and memory', async () => {
    const turn = await openAdvanced({ ...base, runnerSize: sized });
    expect(turn).toHaveAttribute('min', '1');
    expect(screen.getByLabelText('Stays warm between messages (minutes)')).toBeTruthy();
    // Unequal pair shows its limit; 1000 MiB shows as 0.98 GB.
    expect(screen.getByLabelText('Processor (cores)')).toHaveValue(4);
    expect(screen.getByLabelText('Memory (GB)')).toHaveValue(0.98);
  });

  it('a value above the cap shows the ceiling note and saves anyway', async () => {
    const turn = await openAdvanced();
    fireEvent.change(turn, { target: { value: '500' } });
    expect(screen.getAllByText(/we'll use the ceiling/i).length).toBeGreaterThan(0);
    save();
    await waitFor(() => expect(patchAgent).toHaveBeenCalledWith('a-quill', { turnLimitMinutes: 500 }));
  });

  it('editing only the turn limit sends only the turn limit', async () => {
    const turn = await openAdvanced({ ...base, runnerSize: sized });
    fireEvent.change(turn, { target: { value: '90' } });
    save();
    await waitFor(() => expect(patchAgent).toHaveBeenCalledTimes(1));
    expect(patchAgent).toHaveBeenCalledWith('a-quill', { turnLimitMinutes: 90 });
  });

  it('with no edits there is no Save to press, so no call', async () => {
    await openAdvanced({ ...base, runnerSize: sized });
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    await Promise.resolve();
    expect(patchAgent).not.toHaveBeenCalled();
  });

  it('1536 MiB round-trips and an edited box saves as request and limit', async () => {
    await openAdvanced({ ...base, runnerSize: { memoryMiB: { request: 1536, limit: 1536 } } });
    const mem = screen.getByLabelText('Memory (GB)');
    expect(mem).toHaveValue(1.5);
    // Typed back to its saved value, the box alone shows no bar; another edit brings it, and the box still goes out.
    fireEvent.change(mem, { target: { value: '2' } });
    fireEvent.change(mem, { target: { value: '1.5' } });
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Longest one reply can run (minutes)'), { target: { value: '20' } });
    save();
    await waitFor(() =>
      expect(patchAgent).toHaveBeenCalledWith('a-quill', {
        turnLimitMinutes: 20,
        runnerSize: { memoryMiB: { request: 1536, limit: 1536 } },
      }),
    );
  });

  it('editing processor keeps the stored memory pair and overwrites the cpu pair', async () => {
    await openAdvanced({ ...base, runnerSize: sized });
    fireEvent.change(screen.getByLabelText('Processor (cores)'), { target: { value: '1.5' } });
    save();
    await waitFor(() =>
      expect(patchAgent).toHaveBeenCalledWith('a-quill', {
        runnerSize: { cpuMillis: { request: 1500, limit: 1500 }, memoryMiB: sized.memoryMiB },
      }),
    );
  });

  it('clearing the only size box saves null', async () => {
    await openAdvanced({ ...base, runnerSize: { memoryMiB: { request: 2048, limit: 2048 } } });
    fireEvent.change(screen.getByLabelText('Memory (GB)'), { target: { value: '' } });
    save();
    await waitFor(() => expect(patchAgent).toHaveBeenCalledWith('a-quill', { runnerSize: null }));
  });

  it.each(['0', '1441', '1.5'])('blocks %s minutes', async (v) => {
    const turn = await openAdvanced();
    fireEvent.change(turn, { target: { value: v } });
    save();
    expect(await screen.findByText('Reply time needs a whole number of minutes, from 1 to 1440.')).toBeTruthy();
    fireEvent.change(turn, { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Stays warm between messages (minutes)'), { target: { value: v } });
    save();
    expect(await screen.findByText('Warm time needs a whole number of minutes, from 1 to 1440.')).toBeTruthy();
    expect(patchAgent).not.toHaveBeenCalled();
  });

  it('says so when the save fails', async () => {
    vi.mocked(patchAgent).mockRejectedValue(new Error('patch agent: 403'));
    const turn = await openAdvanced();
    fireEvent.change(turn, { target: { value: '30' } });
    save();
    expect(
      await screen.findByText("We couldn't save that. Check that you can edit this agent, then try again."),
    ).toBeTruthy();
  });
});
