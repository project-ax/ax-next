/**
 * The pre-content status line (TASK-352).
 *
 * `phase: 'sandbox-starting'` is the agent saying "give me a moment, I am
 * getting set up". It is worth showing while there is nothing else to show,
 * and it is a lie the moment there is: a status line under a reply that has
 * already started reads as though the reply stalled.
 *
 * The gate is structural — the status row exists only while the turn has
 * produced no text and no steps — so this is the test that says the structure
 * actually holds, in both directions.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, within, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentView } from '../AgentView';
import { workspaceApi } from '@/lib/workspace-api';
import type { AgentDetail, StreamHandlers, WorkspaceAgent } from '@/lib/workspace-api';
import { rail as railFixture } from './rail-fixture';

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      agent: vi.fn(),
      rail: vi.fn(async () => railFixture()),
      revokeGrant: vi.fn(),
      sendMessage: vi.fn(),
      streamReply: vi.fn(),
      artifact: vi.fn(),
    },
  };
});

const quill: WorkspaceAgent = {
  id: 'a1',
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
    conversationId: 'c1',
    thread: [],
    decisions: { status: 'ok' },
    past: [],
    memory: { rules: { status: 'unavailable', doc: null } },
  } as unknown as AgentDetail;
}

function renderView(): ReturnType<typeof render> {
  return render(
    <AgentView
      agentId="a1"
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
    />,
  );
}

/** Start a turn whose stream is driven by `script` and never finishes. */
async function startTurn(script: (h: StreamHandlers) => void): Promise<void> {
  vi.mocked(workspaceApi.agent).mockResolvedValue(detail());
  vi.mocked(workspaceApi.sendMessage).mockResolvedValue({
    conversationId: 'c1',
    reqId: 'r1',
  } as never);
  vi.mocked(workspaceApi.streamReply).mockImplementation(async (_r, h) => {
    script(h);
    await new Promise<void>(() => {});
  });
  renderView();
  const box = await screen.findByPlaceholderText('Message Quill');
  fireEvent.change(box, { target: { value: 'hello' } });
  fireEvent.keyDown(box, { key: 'Enter' });
}

describe('the phase status line', () => {
  beforeEach(() => {
    vi.mocked(workspaceApi.agent).mockReset();
    vi.mocked(workspaceApi.sendMessage).mockReset();
    vi.mocked(workspaceApi.streamReply).mockReset();
  });

  it('shows before any content arrives', async () => {
    await startTurn((h) => h.onPhase?.('sandbox-starting'));
    await waitFor(() => {
      expect(screen.getByText('Getting set up…')).toBeTruthy();
    });
    expect(screen.getByText('Getting set up…').className).toContain('motion-safe:ax-text-working');
  });

  it('says only "Thinking…" when no phase was reported', async () => {
    await startTurn(() => undefined);
    await waitFor(() => {
      expect(screen.getByText('Thinking…')).toBeTruthy();
    });
    expect(screen.getByText('Thinking…').className).toContain('motion-safe:ax-text-working');
    expect(screen.queryByText('Getting set up…')).toBeNull();
  });

  it('switches to Thinking when provisioning finishes, before any reply arrives', async () => {
    let handlers!: StreamHandlers;
    await startTurn((h) => { handlers = h; h.onPhase?.('sandbox-starting'); });
    await waitFor(() => expect(screen.getByText('Getting set up…')).toBeTruthy());
    act(() => handlers.onPhase?.('sandbox-ready'));
    await waitFor(() => expect(screen.getByText('Thinking…')).toBeTruthy());
    expect(screen.queryByText('Getting set up…')).toBeNull();
  });

  it('is gone once text has started, even though the phase still stands', async () => {
    await startTurn((h) => {
      h.onPhase?.('sandbox-starting');
      h.onText('Here we go.');
    });
    await waitFor(() => {
      expect(screen.getByText(/Here we go/)).toBeTruthy();
    });
    expect(screen.queryByText('Getting set up…')).toBeNull();
    expect(screen.queryByText('Thinking…')).toBeNull();
  });

  it('is gone once a STEP has started, which is content too', async () => {
    // The case a text-only gate would miss: a turn whose first observable act
    // is a tool call, not a word.
    await startTurn((h) => {
      h.onPhase?.('sandbox-starting');
      h.onToolUse?.({ toolCallId: 'tu1', toolName: 'Bash', activityPhrase: 'Running a command' });
    });
    await waitFor(() => {
      // The panel is shut; its one line says what is happening now.
      expect(screen.getByText('Running a command…')).toBeTruthy();
    });
    expect(screen.queryByText('Getting set up…')).toBeNull();
  });

  it('holds the step title steady between one tool result and the next call', async () => {
    // The flicker: the title read the running step, then snapped to the
    // end-of-turn summary the moment its result landed, then back again when
    // the next call started. While the turn streams it stays in the present.
    let handlers!: StreamHandlers;
    await startTurn((h) => {
      handlers = h;
      h.onToolUse?.({ toolCallId: 'tu1', toolName: 'Read', detail: 'src/a.ts' });
    });
    await waitFor(() => expect(screen.getByText('Reading a.ts…')).toBeTruthy());
    act(() => handlers.onToolResult?.({ toolCallId: 'tu1' }));
    expect(screen.getByText('Reading a.ts…')).toBeTruthy();
    expect(screen.queryByText('Read a.ts')).toBeNull();
    act(() => handlers.onToolUse?.({ toolCallId: 'tu2', toolName: 'Bash', detail: 'ls' }));
    await waitFor(() => expect(screen.getByText('Running a command…')).toBeTruthy());
    act(() => handlers.onToolResult?.({ toolCallId: 'tu2' }));
    expect(screen.getByText('Running a command…')).toBeTruthy();
  });

  it('keeps what the agent says as a message, and starts a new step block under it', async () => {
    // Claude-style: a message stays where it was written. Calls after it get
    // their own collapsed title BELOW it; nothing jumps when they arrive.
    let handlers!: StreamHandlers;
    await startTurn((h) => {
      handlers = h;
      h.onToolUse?.({ toolCallId: 'tu1', toolName: 'Bash', detail: 'ls' });
    });
    await screen.findByTestId('workspace-steps');
    act(() => handlers.onToolResult?.({ toolCallId: 'tu1' }));
    act(() => handlers.onText('That failed, so I will try another way.'));
    const said = await screen.findByText('That failed, so I will try another way.');
    // Once it has said something after the block, that block is finished.
    await waitFor(() => expect(screen.getByText('Ran a command')).toBeTruthy());
    act(() => handlers.onToolUse?.({ toolCallId: 'tu2', toolName: 'Read', detail: 'src/a.ts' }));
    await waitFor(() => expect(screen.getAllByTestId('workspace-steps')).toHaveLength(2));
    const [first, second] = screen.getAllByTestId('workspace-steps');
    // The message did not move: still between the two blocks, not in either.
    expect(first!.compareDocumentPosition(said) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(said.compareDocumentPosition(second!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(second!).getByText('Reading a.ts…')).toBeTruthy();
  });

  it('draws an artifact card as soon as the file is published, from the store', async () => {
    vi.mocked(workspaceApi.artifact).mockResolvedValue({
      artifactId: 'art1',
      agentId: 'a1',
      title: 'pelican bike',
      kind: 'image',
      extension: 'SVG',
      currentVersion: 1,
    } as never);
    let handlers!: StreamHandlers;
    await startTurn((h) => {
      handlers = h;
      h.onToolUse?.({ toolCallId: 'p1', toolName: 'artifact_publish' });
    });
    act(() => handlers.onToolResult?.({ toolCallId: 'p1' }));
    act(() => handlers.onArtifactClaim?.('art1'));
    // Mid-turn, before any `done`: the card is already there.
    await waitFor(() => expect(screen.getByText('pelican bike')).toBeTruthy());
    expect(workspaceApi.artifact).toHaveBeenCalledWith('art1');
  });

  it("never draws a claimed card the store says is another agent's", async () => {
    vi.mocked(workspaceApi.artifact).mockResolvedValue({
      artifactId: 'art2',
      agentId: 'someone-else',
      title: 'not yours',
      kind: 'image',
      extension: 'SVG',
      currentVersion: 1,
    } as never);
    let handlers!: StreamHandlers;
    await startTurn((h) => {
      handlers = h;
      h.onText('Working.');
    });
    act(() => handlers.onArtifactClaim?.('art2'));
    await waitFor(() => expect(workspaceApi.artifact).toHaveBeenCalledWith('art2'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText('not yours')).toBeNull();
  });

  it('titles the running step with its summary, and lists it above the step', async () => {
    // The host's line for what the agent set out to do (Claude's
    // "Working out the leg motion with a script.") replaces the bare step name.
    let handlers!: StreamHandlers;
    await startTurn((h) => {
      handlers = h;
      h.onToolUse?.({ toolCallId: 'tu1', toolName: 'Bash', detail: 'node legs.js' });
    });
    await waitFor(() => expect(screen.getByText('Running a command…')).toBeTruthy());
    act(() => handlers.onStepSummary?.({ toolCallId: 'tu1', text: 'Working out the leg motion with a script.' }));
    const panel = await screen.findByTestId('workspace-steps');
    await waitFor(() => expect(within(panel).getByText('Working out the leg motion with a script.')).toBeTruthy());
    // Open the panel: the summary is ONE row, standing in for its step
    // rather than sitting on top of a "Ran a command" row.
    fireEvent.click(within(panel).getAllByText('Working out the leg motion with a script.')[0]!);
    const rows = () => within(panel).getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(rows()).toEqual(['Working out the leg motion with a script.']);
    // Open the row: the step it stands for is inside.
    const row = within(panel).getAllByRole('listitem')[0]!;
    fireEvent.click(within(row).getByText('Working out the leg motion with a script.'));
    expect(within(row).getByText('node legs.js')).toBeTruthy();
  });

  it('always shows the turn is still going, even after a finished message', async () => {
    // The gap the reader saw: a message done, the next call not started, and
    // nothing but the Stop button saying the agent was still at it.
    let handlers!: StreamHandlers;
    await startTurn((h) => {
      handlers = h;
      h.onToolUse?.({ toolCallId: 'tu1', toolName: 'Bash', detail: 'ls' });
    });
    await screen.findByTestId('workspace-steps');
    act(() => handlers.onToolResult?.({ toolCallId: 'tu1' }));
    act(() => handlers.onText('Found it. Now drawing the pelican.'));
    await screen.findByText('Found it. Now drawing the pelican.');
    // Not under words that are still arriving...
    expect(screen.queryByTestId('still-working')).toBeNull();
    // ...but once they stop, the turn says it is still working.
    await waitFor(() => expect(screen.getByTestId('still-working')).toBeTruthy(), { timeout: 3000 });
    expect(within(screen.getByTestId('still-working')).getByText('Thinking…').className).toContain('motion-safe:ax-text-working');
    // The next call has its own live title; the extra line goes.
    act(() => handlers.onToolUse?.({ toolCallId: 'tu2', toolName: 'Read', detail: 'src/a.ts' }));
    await waitFor(() => expect(screen.queryByTestId('still-working')).toBeNull());
    expect(screen.getByText('Reading a.ts…')).toBeTruthy();
  });

  it('says nothing of the kind under a reply that broke off', async () => {
    let handlers!: StreamHandlers;
    await startTurn((h) => { handlers = h; });
    await waitFor(() => expect(handlers).toBeDefined());
    act(() => handlers.onText('Here is the first half'));
    await waitFor(() => expect(screen.getByTestId('still-working')).toBeTruthy(), { timeout: 3000 });
    act(() => handlers.onError('We lost the connection before the reply finished.'));
    expect(screen.getByText('Here is the first half')).toBeTruthy();
    expect(screen.queryByTestId('still-working')).toBeNull();
  });

  it('leaves a reply that broke off as it is while the next message is on its way, and when that fails', async () => {
    let handlers!: StreamHandlers;
    await startTurn((h) => { handlers = h; });
    await waitFor(() => expect(handlers).toBeDefined());
    act(() => handlers.onText('Here is the first half'));
    act(() => handlers.onError('We lost the connection before the reply finished.'));
    const isBrokenOff = () => {
      expect(screen.getByText('Here is the first half')).toBeTruthy();
      expect(within(screen.getByTestId('reply-actions')).getByRole('button', { name: 'Copy' })).toBeVisible();
      expect(screen.queryByTestId('still-working')).toBeNull();
    };
    isBrokenOff();

    let refuse!: (e: Error) => void;
    vi.mocked(workspaceApi.sendMessage).mockReturnValueOnce(new Promise((_answer, reject) => { refuse = reject; }));
    const box = screen.getByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'go on' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(workspaceApi.sendMessage).toHaveBeenCalledTimes(2));
    // The composer waits for the answer. The reply doesn't.
    expect(box).toHaveAttribute('readonly');
    isBrokenOff();

    await act(async () => refuse(new Error('offline')));
    expect(box).not.toHaveAttribute('readonly');
    isBrokenOff();
  });

  it('leaves the steps of a reply that broke off standing still', async () => {
    let handlers!: StreamHandlers;
    await startTurn((h) => {
      handlers = h;
      h.onToolUse?.({ toolCallId: 'tu1', toolName: 'Bash', detail: 'ls' });
      h.onToolResult?.({ toolCallId: 'tu1' });
    });
    const title = async () => within(await screen.findByTestId('workspace-steps')).getAllByRole('button')[0]!;
    expect((await title()).querySelector('[class*="ax-text-working"]')).not.toBeNull();
    act(() => handlers.onError('We lost the connection before the reply finished.'));
    expect((await title()).querySelector('[class*="ax-text-working"]')).toBeNull();
    expect(await title()).toHaveTextContent('Ran a command');
  });

  it('a page loaded mid-turn reattaches to it once and replays the work so far', async () => {
    // The runner stores a reply only when it ends; a reload used to show the
    // person's message and nothing else, with nothing listening for the rest.
    vi.mocked(workspaceApi.agent).mockResolvedValue({ ...detail(), liveReqId: 'req-live' } as AgentDetail);
    let handlers!: StreamHandlers;
    vi.mocked(workspaceApi.streamReply).mockImplementation(async (_reqId, h) => {
      handlers = h;
      h.onToolUse?.({ toolCallId: 'tu1', toolName: 'Bash', detail: 'ls' });
      h.onToolResult?.({ toolCallId: 'tu1' });
      h.onText('Found the files.');
      await new Promise<void>(() => {});
    });
    renderView();
    await waitFor(() => expect(workspaceApi.streamReply).toHaveBeenCalledTimes(1));
    expect(vi.mocked(workspaceApi.streamReply).mock.calls[0]![0]).toBe('req-live');
    expect(vi.mocked(workspaceApi.streamReply).mock.calls[0]![1]).toMatchObject({ resume: true });
    // The replayed work is on screen.
    expect(await screen.findByText('Found the files.')).toBeTruthy();
    expect(screen.getByTestId('workspace-steps')).toBeTruthy();
    // The turn ends; the re-read still names it (the clear can trail): no second attach.
    act(() => handlers.onDone());
    await waitFor(() => expect(vi.mocked(workspaceApi.agent).mock.calls.length).toBeGreaterThan(1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(workspaceApi.streamReply).toHaveBeenCalledTimes(1);
  });

  it('never shows a phase arriving AFTER content — the rule, stated backwards', async () => {
    await startTurn((h) => {
      h.onText('Here we go.');
      h.onPhase?.('sandbox-starting');
    });
    await waitFor(() => {
      expect(screen.getByText(/Here we go/)).toBeTruthy();
    });
    expect(screen.queryByText('Getting set up…')).toBeNull();
  });
});
