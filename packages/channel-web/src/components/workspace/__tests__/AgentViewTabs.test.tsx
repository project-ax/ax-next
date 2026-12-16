/**
 * The chat header's side-panel toggles, as ASSISTIVE TECH sees them.
 *
 * Successor to the TASK-437 tab-set tests. The panel used to be a Radix tab
 * set, and the defect those tests pinned was `aria-controls` pointing at
 * ids that did not exist. The panel is now opened by a single-select toggle
 * group in the chat header (Claude's mini-icon pattern): there are no tabs, so
 * the guard becomes "nothing advertises a panel that is not there", plus the
 * same keyboard contract (one Tab stop, arrows within) and the same economy
 * (only the open view mounts, and only it reads).
 *
 * jsdom has no CSS; the accessibility tree, roles, ids, tabindex and
 * `document.activeElement` are real, and they are the whole subject.
 */
import { useState, type ComponentProps } from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { workspaceApi, type AgentDetail, type WorkspaceAgent } from '@/lib/workspace-api';
import { AgentView } from '../AgentView';
import { RAIL_PANELS } from '../AgentRail';
import { rail as railFixture } from './rail-fixture';
import { clearViewport, setViewport } from './viewport';
import { headingOutlineProblems } from '@/test-utils/heading-outline';
import type { AgentSettingsSection } from '@/lib/workspace-route';

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      agent: vi.fn(),
      // Activity reads the rail route; Files reads user files. Each should be
      // called only once its own view is open.
      rail: vi.fn(async () => railFixture()),
      artifacts: vi.fn(async () => []),
      artifact: vi.fn(),
      artifactToken: vi.fn(async () => ({ url: 'http://127.0.0.1:9091/v/tok', expiresAt: '2026-11-06T12:05:00Z' })),
      probeArtifactsDownload: vi.fn(),
      artifactsDownloadAllUrl: vi.fn(() => '/api/workspace/agents/a-quill/artifacts/download-all'),
      // A root 404 is an empty list.
      userFiles: vi.fn(async () => {
        const E = actual.WorkspaceApiError as new (path: string, status: number) => Error;
        throw new E('/agents/a-quill/user-files/', 404);
      }),
      revokeGrant: vi.fn(),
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

function toggles(): HTMLElement[] {
  const group = screen.getByRole('group', { name: 'Side panel' });
  return within(group).getAllByRole('radio');
}

beforeEach(() => {
  localStorage.clear();
  agentMock.mockReset();
  agentMock.mockResolvedValue(detail());
  vi.mocked(workspaceApi.rail).mockClear();
  vi.mocked(workspaceApi.userFiles).mockClear();
  vi.mocked(workspaceApi.artifacts).mockClear();
});

afterEach(() => {
  localStorage.clear();
  clearViewport();
});

describe('AgentView side-panel toggles — the accessibility tree', () => {
  it('draws one toggle per offered view, none pressed, and no tab set at all', async () => {
    renderView();
    await screen.findByRole('group', { name: 'Side panel' });

    // No facts memory in this detail, so no Memory toggle.
    expect(toggles().map((t) => t.getAttribute('aria-label'))).toEqual([
      RAIL_PANELS.files.label,
      RAIL_PANELS.activity.label,
      RAIL_PANELS.artifacts.label,
    ]);
    for (const t of toggles()) expect(t.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryAllByRole('tab', { hidden: true })).toHaveLength(0);
    expect(screen.queryAllByRole('tabpanel', { hidden: true })).toHaveLength(0);
  });

  /*
    The TASK-437 rule, restated for what is here now: nothing in the pane
    points at an element that is not there.
  */
  it('leaves no aria-controls dangling in the header or the panel, open or closed', async () => {
    renderView();
    await screen.findByRole('group', { name: 'Side panel' });
    // The whole page: the header's toggles, the conversation and the panel.
    const dangling = () =>
      [...document.body.querySelectorAll('[aria-controls]')]
        .map((el) => el.getAttribute('aria-controls') as string)
        .filter((id) => document.getElementById(id) === null);

    expect(dangling()).toEqual([]);
    fireEvent.click(screen.getByRole('radio', { name: 'Files' }));
    await screen.findByRole('complementary', { name: 'Files' });
    expect(dangling()).toEqual([]);
  });

  it('presses exactly the toggle whose view is open, and names the panel after it', async () => {
    renderView();
    fireEvent.click(await screen.findByRole('radio', { name: 'Activity' }));

    expect(await screen.findByRole('complementary', { name: 'Activity' })).toBeTruthy();
    expect(toggles().filter((t) => t.getAttribute('aria-checked') === 'true')).toEqual([
      screen.getByRole('radio', { name: 'Activity' }),
    ]);

    fireEvent.click(screen.getByRole('radio', { name: 'Activity' }));
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull());
    for (const t of toggles()) expect(t.getAttribute('aria-checked')).toBe('false');
  });

  /*
    ONLY THE OPEN VIEW MOUNTS, AND ONLY IT READS. Opening the agent pane must
    not fire the Files and Activity reads for panels nobody is looking at.
  */
  it('reads nothing for a closed view, and only the open one’s data', async () => {
    renderView();
    await screen.findByRole('group', { name: 'Side panel' });
    expect(workspaceApi.userFiles).not.toHaveBeenCalled();
    expect(workspaceApi.rail).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('radio', { name: 'Files' }));
    await waitFor(() => expect(workspaceApi.userFiles).toHaveBeenCalled());
    expect(workspaceApi.rail).not.toHaveBeenCalled();
  });

  it('opening Artifacts fetches only the artifact list', async () => {
    renderView();
    await screen.findByRole('group', { name: 'Side panel' });
    expect(workspaceApi.artifacts).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('radio', { name: 'Artifacts' }));
    await waitFor(() => expect(workspaceApi.artifacts).toHaveBeenCalledWith('a-quill'));
    expect(workspaceApi.userFiles).not.toHaveBeenCalled();
    expect(workspaceApi.rail).not.toHaveBeenCalled();
  });

  it('the rail widens while the viewer is open and is narrow again after Back', async () => {
    const summary = {
      artifactId: 'art-1',
      agentId: 'a-quill',
      title: 'Deal tracker',
      mediaType: 'text/html',
      kind: 'web' as const,
      preview: 'html',
      extension: 'HTML',
      currentVersion: 1,
      sizeBytes: 10,
      linkOn: false,
      createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-01T00:00:00Z',
    };
    vi.mocked(workspaceApi.artifacts).mockResolvedValueOnce([summary]);
    vi.mocked(workspaceApi.artifact).mockResolvedValue({
      ...summary,
      versions: [{ version: 1, mediaType: 'text/html', sizeBytes: 10, createdAt: '2026-11-01T00:00:00Z' }],
    });
    renderView();
    await screen.findByRole('group', { name: 'Side panel' });
    fireEvent.click(screen.getByRole('radio', { name: 'Artifacts' }));
    const rail = screen.getByRole('complementary', { name: 'Artifacts' });
    expect(rail.className).toContain('ax-w-narrow');
    // The list has its heading; the open viewer draws its own header instead.
    expect(within(rail).getByRole('heading', { name: 'Artifacts' })).toBeTruthy();

    fireEvent.click(await within(rail).findByRole('button', { name: /Deal tracker/ }));
    expect(await within(rail).findByTitle('Deal tracker')).toBeTruthy();
    expect(within(rail).queryByRole('heading', { name: 'Artifacts' })).toBeNull();
    // The open artifact's name heads the bare panel, one level under the h1.
    expect(within(rail).getByRole('heading', { level: 2, name: 'Deal tracker' })).toBeTruthy();
    expect(headingOutlineProblems()).toEqual([]);
    expect(rail.className).toContain('ax-w-1/2');
    expect(rail.className).toContain('ax-min-w-form');
    expect(rail.className).not.toContain('ax-w-narrow');

    fireEvent.click(within(rail).getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.getByRole('complementary', { name: 'Artifacts' }).className).toContain('ax-w-narrow'));
    expect(within(screen.getByRole('complementary', { name: 'Artifacts' })).getByRole('heading', { name: 'Artifacts' })).toBeTruthy();
  });

  it('Open on the card of the artifact already open re-reads it (a new version may have landed)', async () => {
    const summary = {
      artifactId: 'art-1', agentId: 'a-quill', title: 'Deal tracker', mediaType: 'text/html',
      kind: 'web' as const, preview: 'html', extension: 'HTML', currentVersion: 1, sizeBytes: 10,
      linkOn: false, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
    };
    vi.mocked(workspaceApi.artifact).mockReset();
    vi.mocked(workspaceApi.artifact).mockResolvedValue({
      ...summary,
      versions: [{ version: 1, mediaType: 'text/html', sizeBytes: 10, createdAt: '2026-11-01T00:00:00Z' }],
    });
    agentMock.mockResolvedValue({
      ...detail(),
      thread: [
        { kind: 'user', id: 't1', text: 'make me a tracker' },
        {
          kind: 'agent', id: 'r1', text: 'Done.', at: '2026-11-01T00:00:00.000Z',
          artifacts: [{ artifactId: 'art-1', version: 1, title: 'Deal tracker', kind: 'web', extension: 'HTML' }],
        },
      ],
    } as AgentDetail);
    renderView();
    fireEvent.click(await screen.findByRole('button', { name: /Deal tracker/ }));
    const rail = await screen.findByRole('complementary', { name: 'Artifacts' });
    expect(await within(rail).findByTitle('Deal tracker')).toBeTruthy();
    await waitFor(() => expect(workspaceApi.artifact).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /Deal tracker/ }));
    await waitFor(() => expect(workspaceApi.artifact).toHaveBeenCalledTimes(2));
  });

  describe('a freshly published artifact opens itself in the side panel', () => {
    const summary = {
      artifactId: 'art-1', agentId: 'a-quill', title: 'Deal tracker', mediaType: 'text/html',
      kind: 'web' as const, preview: 'html', extension: 'HTML', currentVersion: 1, sizeBytes: 10,
      linkOn: false, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
    };
    const withCard = (): AgentDetail => ({
      ...detail(),
      thread: [
        { kind: 'user', id: 't1', text: 'make me a tracker' },
        {
          kind: 'agent', id: 'r1', text: 'Done.', at: '2026-11-01T00:00:00.000Z',
          artifacts: [{ artifactId: 'art-1', version: 1, title: 'Deal tracker', kind: 'web', extension: 'HTML' }],
        },
      ],
    } as AgentDetail);
    const noCard = (): AgentDetail => ({
      ...detail(),
      thread: [{ kind: 'user', id: 't1', text: 'make me a tracker' }],
    } as AgentDetail);

    it('opens the viewer when a later read brings a new card', async () => {
      vi.mocked(workspaceApi.artifact).mockReset();
      vi.mocked(workspaceApi.artifact).mockResolvedValue({
        ...summary,
        versions: [{ version: 1, mediaType: 'text/html', sizeBytes: 10, createdAt: '2026-11-01T00:00:00Z' }],
      });
      agentMock.mockResolvedValue(noCard());
      const view = renderView();
      await screen.findByRole('group', { name: 'Side panel' });
      expect(screen.queryByRole('complementary', { name: 'Artifacts' })).toBeNull();

      agentMock.mockResolvedValue(withCard());
      view.rerender(
        <AgentView
          agentId="a-quill" tab="chat" onTab={vi.fn()} decisions={[]} threadGrants={[]}
          onGrantResolved={vi.fn()} onGranted={vi.fn(async () => true)} onApprove={vi.fn()}
          onDismiss={vi.fn()} onUndo={vi.fn()} onBack={vi.fn()} decisionsError={null}
          version={1} onChanged={vi.fn()}
        />,
      );
      const rail = await screen.findByRole('complementary', { name: 'Artifacts' });
      expect(await within(rail).findByTitle('Deal tracker')).toBeTruthy();
    });

    it('does not open for artifacts already in the conversation when it is first read', async () => {
      agentMock.mockResolvedValue(withCard());
      renderView();
      await screen.findByRole('button', { name: /Deal tracker/ });
      expect(screen.queryByRole('complementary', { name: 'Artifacts' })).toBeNull();
    });
  });

  /*
    KEYBOARD: the strip is ONE Tab stop and the arrow keys move within it
    (Radix's roving tabindex on the toggle group). Pins against a rewrite into
    hand-rolled buttons — three Tab stops, no arrow keys.
  */
  it('is one Tab stop, with the arrow keys moving between toggles', async () => {
    renderView();
    await screen.findByRole('group', { name: 'Side panel' });

    /*
      Radix puts the single Tab stop on the GROUP until something inside has
      been focused (its roving `currentTabStopId` starts null), so every
      toggle reads -1 and the group carries the 0 — the tabs pattern exactly.
    */
    const group = screen.getByRole('group', { name: 'Side panel' });
    expect(group.getAttribute('tabindex')).toBe('0');
    for (const t of toggles()) expect(t.getAttribute('tabindex')).toBe('-1');

    const [first, second] = toggles();
    first?.focus();
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first as HTMLElement, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(second));
  });

  it('remembers the open view across a remount on desktop', async () => {
    const first = renderView();
    fireEvent.click(await screen.findByRole('radio', { name: 'Files' }));
    await screen.findByRole('complementary', { name: 'Files' });
    first.unmount();

    renderView();
    expect(await screen.findByRole('complementary', { name: 'Files' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Files' })).toHaveAttribute('aria-checked', 'true');
  });
});

/*
  The page frame: a compact one-line header, the panel in the page's aside on
  desktop, and a sheet below `lg`.
*/
describe('AgentView page frame', () => {
  // A long name keeps one line; its full text is still there to read.
  it('truncates a long agent name in the h1 and keeps the panel toggles', async () => {
    const name = 'Quill the extremely thorough quarterly planning and pipeline review assistant for sales HQ';
    expect(name).toHaveLength(90);
    agentMock.mockResolvedValue({ ...detail(), agent: { ...quill, name } });
    renderView();

    const h1 = await screen.findByRole('heading', { level: 1, name });
    expect(h1).toHaveAttribute('title', name);
    expect(screen.getByRole('group', { name: 'Side panel' })).toBeInTheDocument();
    expect(toggles()).toHaveLength(3);
  });

  /*
    Opening and closing the panel only adds and removes the aside: the
    conversation column is not rebuilt, so a half-typed message survives.
  */
  it('opens the panel as the page aside on desktop, and the composer keeps its draft', async () => {
    // One file at the root, so the panel has a count to show beside its title.
    vi.mocked(workspaceApi.userFiles).mockResolvedValueOnce({
      kind: 'dir', path: '', name: '', truncated: false,
      entries: [{ path: 'notes.md', name: 'notes.md', kind: 'file' }],
    });
    renderView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'half a thought' } });

    fireEvent.click(screen.getByRole('radio', { name: 'Files' }));
    const aside = await screen.findByRole('complementary', { name: 'Files' });
    const heading = within(aside).getByRole('heading', { level: 2, name: 'Files' });
    // The count sits beside the heading, in the heading row.
    const count = await within(aside).findByText('1 file');
    expect(count.parentElement).toBe(heading.parentElement);
    expect(screen.getByPlaceholderText('Message Quill')).toBe(box);
    expect(box).toHaveValue('half a thought');

    fireEvent.click(screen.getByRole('radio', { name: 'Files' }));
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull());
    expect(screen.getByPlaceholderText('Message Quill')).toBe(box);
    expect(box).toHaveValue('half a thought');
  });

  /*
    The view's wrapper and the page root are flex items. Without a zero
    min-width each takes its content's width as its minimum, so a long code
    line or a wide table in the thread pushes the header's toggles and the
    composer's right edge off a phone screen. jsdom can't measure, so the
    bound is pinned as classes along the chain from the wrapper to the page.
  */
  it('bounds the page width, so wide content in the thread cannot widen it', async () => {
    const { container } = renderView();
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Quill' });
    const wrapper = [...container.children].find((el) => el.contains(h1)) as HTMLElement;
    const root = [...wrapper.children].find((el) => el.contains(h1)) as HTMLElement;
    expect(wrapper.classList.contains('ax-min-w-none')).toBe(true);
    expect(root.classList.contains('ax-min-w-none')).toBe(true);
  });

  /*
    Settings draws over the conversation and hides it, never unmounts it:
    "Back to Quill" lands on the same composer, draft intact, and the same
    thread.
  */
  it('keeps the draft and the thread through settings and "Back to Quill"', async () => {
    function WithSettings() {
      const [section, setSection] = useState<AgentSettingsSection | null>(null);
      return (
        <>
          <button type="button" onClick={() => setSection('model')}>Open settings</button>
          <AgentView
            agentId="a-quill"
            tab="chat"
            onTab={() => setSection(null)}
            settingsSection={section}
            onSettingsSection={setSection}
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
          />
        </>
      );
    }
    render(<WithSettings />);
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'half a thought' } });
    const conversation = screen.getByRole('heading', { level: 2, name: 'Conversation' }).parentElement!;
    const thread = conversation.innerHTML;
    const said = screen.getByText('what is on today');

    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Quill settings' })).toBeTruthy();
    expect(screen.getByText('what is on today')).not.toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Back to Quill' }));
    await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Quill settings' })).toBeNull());
    expect(screen.getByPlaceholderText('Message Quill')).toBe(box);
    expect(box).toHaveValue('half a thought');
    expect(screen.getByText('what is on today')).toBe(said);
    expect(conversation.innerHTML).toBe(thread);
  });

  /*
    Tablet width (768–1023px) is not a phone, but the floating frame has no room for a section column beside the
    settings page either, so settings stacks there too (Decision 2, spec §5.3). The stacking flag is the rail's
    below-`lg` one, not the phone one: with the phone flag a tablet would get the cramped nav-beside layout back.
  */
  it('stacks settings at tablet width: the section list first, with no section nav column', async () => {
    setViewport(900);
    render(
      <AgentView
        agentId="a-quill"
        tab="chat"
        onTab={vi.fn()}
        settingsSection="model"
        onSettingsSection={vi.fn()}
        settingsStartOnList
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
      />,
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Quill settings' })).toBeTruthy();
    // No section column beside the page...
    expect(screen.queryByRole('navigation', { name: 'Settings sections' })).toBeNull();
    // ...the sections are the page's body instead, as a list to drill into.
    const list = screen.getByRole('list', { name: 'Settings sections' });
    expect(within(list).getAllByRole('listitem').length).toBeGreaterThan(1);
    expect(screen.getByRole('button', { name: 'Back to Quill' })).toBeTruthy();
  });

  /*
    R15: the settings page and the conversation trade places, so whatever was clicked leaves the screen (or is
    hidden) and focus would fall to <body>. The person's own actions put it somewhere: drilling into a section lands
    on its h2, drilling out on the row just left, and "Back to Quill" on the conversation's h1. Opening settings
    straight onto a section (a deep link, a reload) moves nothing.
  */
  describe('focus follows the drill and the way back', () => {
    function WithSettings({ initial = null, startOnList = false }: { initial?: AgentSettingsSection | null; startOnList?: boolean }) {
      const [section, setSection] = useState<AgentSettingsSection | null>(initial);
      return (
        <>
          <button type="button" onClick={() => setSection('model')}>Open settings</button>
          <AgentView
            agentId="a-quill"
            tab="chat"
            onTab={() => setSection(null)}
            settingsSection={section}
            onSettingsSection={setSection}
            settingsStartOnList={startOnList}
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
          />
        </>
      );
    }

    it('at tablet width, drill-in lands on the section h2 and drill-out on its row', async () => {
      setViewport(900);
      render(<WithSettings initial="instructions" startOnList />);
      const list = await screen.findByRole('list', { name: 'Settings sections' });

      fireEvent.click(within(list).getByRole('button', { name: /^Model/u }));
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: 'Model' }));

      fireEvent.click(screen.getByRole('button', { name: 'Back to Settings' }));
      const row = within(screen.getByRole('list', { name: 'Settings sections' })).getByRole('button', { name: /^Model/u });
      expect(document.activeElement).toBe(row);
    });

    // Stacked, the generic entry opens on the section list, where "Back to Quill" is.
    it.each([
      ['desktop', 1440, false],
      ['phone', 390, true],
    ])('at %s width, "Back to Quill" lands on the conversation h1', async (_label, width, startOnList) => {
      setViewport(width);
      render(<WithSettings startOnList={startOnList} />);
      await screen.findByPlaceholderText('Message Quill');
      fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
      await screen.findByRole('heading', { level: 1, name: 'Quill settings' });

      fireEvent.click(screen.getByRole('button', { name: 'Back to Quill' }));

      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Quill' })));
      expect(document.activeElement).toBeVisible();
    });

    it('opening straight onto a section (a deep link) moves no focus', async () => {
      setViewport(900);
      render(<WithSettings initial="model" />);
      expect(await screen.findByRole('heading', { level: 2, name: 'Model' })).toBeTruthy();
      expect(document.activeElement).toBe(document.body);
    });
  });

  // Below `lg` the panel is a sheet, and the landmark exists only where the column does.
  it('shows the panel in a sheet below lg, with no aside', async () => {
    setViewport(900);
    renderView();
    fireEvent.click(await screen.findByRole('radio', { name: 'Files' }));

    const dialog = await screen.findByRole('dialog', { name: 'Files panel' });
    expect(within(dialog).getByRole('heading', { level: 2, name: 'Files' })).toBeTruthy();
    expect(screen.queryByRole('complementary')).toBeNull();
  });
});
