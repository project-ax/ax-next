/**
 * The seam this card exists to close: a turn that ran tools must read the same
 * LIVE and after a RELOAD.
 *
 * One fixture, two paths, one assertion that they agree:
 *
 *   - live   — `AgentView` streaming, `workspaceApi.streamReply` firing the
 *              `tool-use` / `tool-result` / `text` callbacks;
 *   - reload — the real `GET /api/workspace/agents/:id` handler over a stubbed
 *              `conversations:get` holding the same calls as stored blocks.
 *
 * Both are rendered through the real `AgentConversation`, and what is compared
 * is what is ON SCREEN — the header sentence and the step rows — not two
 * in-memory objects that happen to be shaped alike.
 *
 * WHY THE COUNT ASSERTION IS NOT DECORATION. Against the unfixed code both
 * paths render nothing, so "live equals reload" passes vacuously — which is
 * exactly how this card's original acceptance criterion was unsatisfiable. The
 * count is read OUT OF THE RENDERED HEADER and checked against the rendered
 * rows, so an empty panel fails on the header lookup before the equality ever
 * runs. Measured, not assumed: forcing `shapeSteps` to return `null` — which is
 * what both paths did before this card — turns this file red with "no step
 * panel was rendered", before any comparison happens. Killing either path alone
 * is caught too: `readPanel` throws on the reload side, and the live side never
 * satisfies its `waitFor`.
 */
import type { ComponentProps, ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  HookBus,
  PluginError,
  makeAgentContext,
  type AgentContext,
} from '@ax/core';
import { makeWorkspaceHandlers } from '@/server/routes-workspace';
import type { RouteRequest, RouteResponse } from '@/server/routes-chat';
import { AgentConversation } from '@/components/workspace/AgentConversation';
import { AgentView } from '@/components/workspace/AgentView';
import { workspaceApi } from '@/lib/workspace-api';
// The REAL derivation, standing in for the frame reader that `workspaceApi` is
// mocked out of here. `workspace-api-stream-tools.test.ts` pins that the live
// reader actually calls it; this file pins what the two paths DRAW.
import { stepDetail, stepSkill } from '@/lib/workspace-steps';
import type {
  AgentDetail,
  Decision,
  ThreadMessage,
  WorkspaceAgent,
} from '@/lib/workspace-api';
import { rail as railFixture } from '@/components/workspace/__tests__/rail-fixture';
import { decisionFixture } from '@/components/workspace/__tests__/decision-fixture';
import { shared, skill, skillsServer } from '@/components/skills/__tests__/skills-server';

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '@/lib/workspace-api',
  );
  return {
    ...actual,
    workspaceApi: {
      agent: vi.fn(),
      rail: vi.fn(async () => railFixture()),
      revokeGrant: vi.fn(),
      sendMessage: vi.fn(),
      streamReply: vi.fn(),
    },
  };
});

/**
 * THE fixture. Both paths are derived from this one list, so the test cannot
 * accidentally compare a live rendering of one turn with a reloaded rendering
 * of a different one.
 *
 * The first call carries a host-authored phrase and an `mcp__`-namespaced wire
 * name (nobody should read `mcp__linear__create_issue` on screen); the second
 * carries no phrase, so it falls back to the bare tool name.
 */
const CALLS = [
  {
    id: 'tu1',
    name: 'mcp__linear__create_issue',
    phrase: 'Filing a Linear issue',
  },
  { id: 'tu2', name: 'Bash', phrase: undefined },
] as const;

// Two paragraphs: an answer by the live rule too (`LIVE_ANSWER_MIN_CHARS`),
// so the live and stored replies draw the same rows. Short trailing words are
// held as narration while live; reply-groups.test.ts covers that.
const REPLY = 'Filed it, and the build is green.\n\nNothing else needed.';
/** Never rendered on this surface — invariant J4. Present so the test can look. */
const SCRATCHPAD = 'the user probably wants me to guess here';

const quill: WorkspaceAgent = {
  id: 'a1',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

/** What is drawn: the panel's header sentence and its rows, in order. */
interface RenderedPanel {
  label: string;
  steps: string[];
}

function readPanels(container: HTMLElement): RenderedPanel[] {
  return [...container.querySelectorAll('[data-testid="workspace-steps"]')].map(
    (panel) => {
      const trigger = panel.querySelector('button');
      if (trigger === null) throw new Error('the step panel has no header');
      // The panel starts shut; open it once to read its rows. Already open
      // (a `waitFor` re-reading it) is left alone rather than toggled shut.
      if (panel.querySelectorAll('li').length === 0) fireEvent.click(trigger);
      return {
        label: (trigger.textContent ?? '').trim(),
        steps: [...panel.querySelectorAll('li')].map((li) =>
          (li.textContent ?? '').trim(),
        ),
      };
    },
  );
}

function readPanel(container: HTMLElement): RenderedPanel {
  const panels = readPanels(container);
  if (panels.length === 0) throw new Error('no step panel was rendered');
  if (panels.length > 1) {
    throw new Error(`expected one step panel, found ${panels.length}`);
  }
  return panels[0]!;
}

/** The raw inputs a panel shows once each of its folded rows is opened too. */
function openDetails(panel: Element): string[] {
  for (const b of panel.querySelectorAll('li button')) fireEvent.click(b);
  return [...panel.querySelectorAll('code')].map((c) => c.textContent ?? '');
}

function conversationProps(
  thread: ThreadMessage[],
): ComponentProps<typeof AgentConversation> {
  return {
    agent: quill,
    thread,
    conversationId: 'c1',
    decisions: [],
    readOnly: false,
    onSend: vi.fn(),
    onApprove: vi.fn(),
    onDismiss: vi.fn(),
    onUndo: vi.fn(),
    approvalRead: 'ok',
    onRetryApprovals: vi.fn(),
    grants: [],
    onGrantResolved: vi.fn(),
    onGranted: vi.fn(async () => true),
  };
}

// ---------------------------------------------------------------------------
// The reload path: the real route handler over a stubbed transcript.
// ---------------------------------------------------------------------------

const initCtx: AgentContext = makeAgentContext({
  sessionId: 'init',
  agentId: '@ax/channel-web',
  userId: 'system',
});

function mkReq(): RouteRequest {
  return {
    headers: {},
    body: Buffer.alloc(0),
    cookies: {},
    query: {},
    params: { agentId: 'a1' },
    signedCookie: () => null,
  } as unknown as RouteRequest;
}

function mkRes(): { res: RouteResponse; captured: { status: number; body: unknown } } {
  const captured = { status: 0, body: undefined as unknown };
  const res = {
    status(n: number) {
      captured.status = n;
      return res;
    },
    json(v: unknown) {
      captured.body = v;
    },
    text() {},
    end() {},
  } as unknown as RouteResponse;
  return { res, captured };
}

const toolUseBlock = (c: {
  id: string;
  name: string;
  phrase?: string | undefined;
  input?: Record<string, unknown>;
}): unknown => ({
  type: 'tool_use',
  id: c.id,
  name: c.name,
  input: c.input ?? {},
  ...(c.phrase === undefined ? {} : { activityPhrase: c.phrase }),
});

/** The same two calls, as the transcript stores them — one assistant turn. */
function storedTurns(): unknown[] {
  return [
    {
      turnId: 't1',
      turnIndex: 0,
      role: 'user',
      contentBlocks: [{ type: 'text', text: 'file that issue' }],
      createdAt: '2026-09-17T10:00:00.000Z',
    },
    {
      turnId: 't2',
      turnIndex: 1,
      role: 'assistant',
      contentBlocks: [
        { type: 'thinking', thinking: SCRATCHPAD },
        ...CALLS.map(toolUseBlock),
        { type: 'text', text: REPLY },
      ],
      createdAt: '2026-09-17T10:00:05.000Z',
    },
    {
      turnId: 't3',
      turnIndex: 2,
      role: 'tool',
      contentBlocks: CALLS.map((c) => ({
        type: 'tool_result',
        tool_use_id: c.id,
        content: [{ type: 'text', text: 'ok' }],
      })),
      createdAt: '2026-09-17T10:00:07.000Z',
    },
  ];
}

/**
 * The `connectorTools` the last `reloadThread` route answer put on the wire —
 * what the live view is handed in production (TASK-753), so the live half of
 * a seam test consumes the server's own output rather than a hand-typed copy.
 */
let lastConnectorTools: AgentDetail['connectorTools'] = undefined;

async function reloadThread(
  turns: unknown[] = storedTurns(),
  /** `connectors:tool-labels`' answer (TASK-744); absent → hook not registered. */
  connectorLabels?: Array<{
    toolNamespace: string;
    connectorId: string;
    name: string;
    tools?: Array<{ name: string; title: string }>;
  }>,
  displayEvents: unknown[] = [],
): Promise<ThreadMessage[]> {
  const bus = new HookBus();
  if (connectorLabels !== undefined) {
    bus.registerService('connectors:tool-labels', 'connectors', async (_c, i: unknown) => {
      // Scoped to the reader — the route must ask as the authenticated user.
      expect((i as { userId: string }).userId).toBe('u1');
      return { connectors: connectorLabels };
    });
  }
  const notFound = (): PluginError =>
    new PluginError({ code: 'not-found', plugin: 'test', message: 'nope' });
  bus.registerService('auth:require-user', 'auth', async () => ({
    user: { id: 'u1', isAdmin: false },
  }));
  bus.registerService('agents:list-for-user', 'agents', async () => ({
    agents: [{ id: 'a1', displayName: 'Quill', visibility: 'personal' }],
  }));
  bus.registerService('agents:resolve', 'agents', async (_c, i: unknown) => {
    if ((i as { agentId: string }).agentId !== 'a1') throw notFound();
    return { agent: { id: 'a1', displayName: 'Quill', visibility: 'personal' } };
  });
  bus.registerService('conversations:list', 'conversations', async () => [
    {
      conversationId: 'c1',
      userId: 'u1',
      agentId: 'a1',
      title: null,
      activeSessionId: null,
      activeReqId: null,
      createdAt: '2026-09-17T10:00:00.000Z',
      lastActivityAt: null,
    },
  ]);
  bus.registerService('conversations:get', 'conversations', async () => ({
    conversation: {
      conversationId: 'c1',
      userId: 'u1',
      agentId: 'a1',
      title: null,
      activeSessionId: null,
      activeReqId: null,
      createdAt: '2026-09-17T10:00:00.000Z',
      lastActivityAt: null,
    },
    turns,
    displayEvents,
  }));

  const handlers = makeWorkspaceHandlers({ bus, initCtx });
  const { res, captured } = mkRes();
  await handlers.agentDetail(mkReq(), res);
  expect(captured.status).toBe(200);
  const body = captured.body as { thread: ThreadMessage[]; connectorTools?: AgentDetail['connectorTools'] };
  lastConnectorTools = body.connectorTools;
  return body.thread;
}

// ---------------------------------------------------------------------------
// The live path: AgentView, mid-turn.
// ---------------------------------------------------------------------------

function liveDetail(): AgentDetail {
  return {
    agent: quill,
    conversationId: 'c1',
    thread: [{ kind: 'user', id: 't1', text: 'file that issue' }],
    decisions: { status: 'ok' },
    past: [],
    memory: { rules: { status: 'unavailable', doc: null } },
  } as unknown as AgentDetail;
}

function renderLiveView(): ReturnType<typeof render> {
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

describe('a turn that ran tools', () => {
  beforeEach(() => {
    vi.mocked(workspaceApi.agent).mockReset();
    vi.mocked(workspaceApi.sendMessage).mockReset();
    vi.mocked(workspaceApi.streamReply).mockReset();
  });

  it('reads the same live and on reload, and its header counts what it shows', async () => {
    // ---- reload -----------------------------------------------------------
    const thread = await reloadThread();
    const reloaded = render(<AgentConversation {...conversationProps(thread)} />);
    const onReload = readPanel(reloaded.container);
    reloaded.unmount();

    // ---- live -------------------------------------------------------------
    vi.mocked(workspaceApi.agent).mockResolvedValue(liveDetail());
    vi.mocked(workspaceApi.sendMessage).mockResolvedValue({
      conversationId: 'c1',
      reqId: 'r1',
    } as never);
    /*
      The turn is deliberately left IN FLIGHT — no `onDone`. `onDone` clears the
      transient turn and re-reads the server's copy, which would turn this into
      a second measurement of the reload path wearing a live costume.
    */
    vi.mocked(workspaceApi.streamReply).mockImplementation(
      async (_reqId: string, h): Promise<void> => {
        for (const c of CALLS) {
          h.onToolUse?.({
            toolCallId: c.id,
            toolName: c.name,
            activityPhrase: c.phrase,
          });
        }
        for (const c of CALLS) h.onToolResult?.({ toolCallId: c.id });
        h.onText(REPLY);
        await new Promise<void>(() => {});
      },
    );

    const live = renderLiveView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'file that issue' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => {
      expect(
        live.container.querySelector('[data-testid="workspace-steps"]'),
      ).not.toBeNull();
    });
    const onLive = readPanel(live.container);

    // ---- the seam ---------------------------------------------------------
    // The ROWS agree, and so do the titles: the agent has written after the
    // block, so the block is finished and reads as its summary, live too.
    expect(onLive.label).toBe(onReload.label);
    expect(onLive.steps).toEqual(onReload.steps);

    expect(onLive.steps).toHaveLength(CALLS.length);

    // The wire name never reaches the screen; the host's phrase does.
    expect(onLive.steps[0]).toBe('Filing a Linear issue');
    expect(onLive.steps[1]).toBe('Ran a command');
    expect(live.container.textContent).not.toContain('mcp__');

    // And the model's scratchpad reaches neither path (invariant J4).
    expect(JSON.stringify(thread)).not.toContain(SCRATCHPAD);
    expect(live.container.textContent).not.toContain(SCRATCHPAD);
    live.unmount();
  });

  it('says the same SENTENCES when the transcript splits the reply into several turns', async () => {
    /*
      The grouping is not the same on the two paths, and cannot be. The SDK
      splits a multi-step reply into one assistant turn per message and
      `@ax/agent-claude-sdk-runner-host`'s parser deliberately does not coalesce
      across messages, so the reload path draws one panel per assistant turn.
      The live stream has no message boundary on the wire at all — it is text
      and tool deltas for one reqId — so it draws one panel for the whole
      reply. That difference predates this card: a reply already arrives live
      as ONE accumulating bubble and comes back as SEVERAL, and closing it
      means teaching the live path about turn boundaries, which is its own
      card.

      What must not differ is what each step SAYS. That is the part one
      shaping function guarantees, and the part this pins — the flattened
      sentences, in order, across however many panels each path drew.
    */
    const split = [
      {
        turnId: 't1',
        turnIndex: 0,
        role: 'user',
        contentBlocks: [{ type: 'text', text: 'file that issue' }],
        createdAt: '2026-09-17T10:00:00.000Z',
      },
      {
        turnId: 't2',
        turnIndex: 1,
        role: 'assistant',
        contentBlocks: [toolUseBlock(CALLS[0])],
        createdAt: '2026-09-17T10:00:01.000Z',
      },
      {
        turnId: 't3',
        turnIndex: 2,
        role: 'tool',
        contentBlocks: [
          { type: 'tool_result', tool_use_id: CALLS[0].id, content: 'ok' },
        ],
        createdAt: '2026-09-17T10:00:02.000Z',
      },
      {
        turnId: 't4',
        turnIndex: 3,
        role: 'assistant',
        contentBlocks: [toolUseBlock(CALLS[1]), { type: 'text', text: REPLY }],
        createdAt: '2026-09-17T10:00:03.000Z',
      },
      {
        turnId: 't5',
        turnIndex: 4,
        role: 'tool',
        contentBlocks: [
          { type: 'tool_result', tool_use_id: CALLS[1].id, content: 'ok' },
        ],
        createdAt: '2026-09-17T10:00:04.000Z',
      },
    ];

    const thread = await reloadThread(split);
    const reloaded = render(<AgentConversation {...conversationProps(thread)} />);
    const reloadPanels = readPanels(reloaded.container);
    // Two assistant turns, ONE panel: the conversation folds a reply's turns
    // together (`lib/reply-groups.ts`), so reload groups the way live does.
    expect(reloadPanels).toHaveLength(1);
    const reloadSentences = reloadPanels.flatMap((p) => p.steps);
    const reloadLabel = reloadPanels[0]!.label;
    reloaded.unmount();

    vi.mocked(workspaceApi.agent).mockResolvedValue(liveDetail());
    vi.mocked(workspaceApi.sendMessage).mockResolvedValue({
      conversationId: 'c1',
      reqId: 'r1',
    } as never);
    vi.mocked(workspaceApi.streamReply).mockImplementation(
      async (_reqId: string, h): Promise<void> => {
        for (const c of CALLS) {
          h.onToolUse?.({ toolCallId: c.id, toolName: c.name, activityPhrase: c.phrase });
          h.onToolResult?.({ toolCallId: c.id });
        }
        h.onText(REPLY);
        await new Promise<void>(() => {});
      },
    );

    const live = renderLiveView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'file that issue' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => {
      expect(
        live.container.querySelector('[data-testid="workspace-steps"]'),
      ).not.toBeNull();
    });
    const livePanels = readPanels(live.container);
    // One block live and one on reload: the calls ran back to back, with
    // nothing said between them. Finished, so both read as the summary.
    expect(livePanels).toHaveLength(1);
    expect(reloadLabel).toBe('Filing a Linear issue, ran a command');
    expect(livePanels[0]!.label).toBe(reloadLabel);

    // The sentences agree, which is the part one shaping function owns.
    expect(livePanels.flatMap((p) => p.steps)).toEqual(reloadSentences);
    live.unmount();
  });

  it('tells two Bash calls apart, on BOTH paths (TASK-419)', async () => {
    /*
      THE DEFECT, as a walk against the live deployment read it: a panel whose
      rows said `Write`, `Bash`, `Bash`. The count was right and the rows told
      the reader nothing — three tool calls, no way to know what any of them
      did. A step list that cannot distinguish its own steps is a progress bar
      with extra words.

      Both paths, because a fix on one of them is half a fix: the panel is
      drawn live off SSE frames and again on reload off the stored transcript,
      and the seam between them is what TASK-352 exists to hold shut.
    */
    const TWICE = [
      { id: 'w1', name: 'Write', input: { file_path: 'src/app.ts', content: 'x' } },
      { id: 'b1', name: 'Bash', input: { command: 'pnpm build' } },
      { id: 'b2', name: 'Bash', input: { command: 'pnpm test' } },
    ] as const;

    const turns = [
      {
        turnId: 't1',
        turnIndex: 0,
        role: 'user',
        contentBlocks: [{ type: 'text', text: 'build and test it' }],
        createdAt: '2026-09-17T10:00:00.000Z',
      },
      {
        turnId: 't2',
        turnIndex: 1,
        role: 'assistant',
        contentBlocks: [...TWICE.map(toolUseBlock), { type: 'text', text: REPLY }],
        createdAt: '2026-09-17T10:00:05.000Z',
      },
      {
        turnId: 't3',
        turnIndex: 2,
        role: 'tool',
        contentBlocks: TWICE.map((c) => ({
          type: 'tool_result',
          tool_use_id: c.id,
          content: 'ok',
        })),
        createdAt: '2026-09-17T10:00:07.000Z',
      },
    ];

    // ---- reload -----------------------------------------------------------
    const thread = await reloadThread(turns);
    const reloaded = render(<AgentConversation {...conversationProps(thread)} />);
    const onReload = readPanel(reloaded.container);
    const reloadDetails = openDetails(
      reloaded.container.querySelector('[data-testid="workspace-steps"]')!,
    );
    reloaded.unmount();

    // ---- live -------------------------------------------------------------
    vi.mocked(workspaceApi.agent).mockResolvedValue(liveDetail());
    vi.mocked(workspaceApi.sendMessage).mockResolvedValue({
      conversationId: 'c1',
      reqId: 'r1',
    } as never);
    vi.mocked(workspaceApi.streamReply).mockImplementation(
      async (_reqId: string, h): Promise<void> => {
        for (const c of TWICE) {
          h.onToolUse?.({
            toolCallId: c.id,
            toolName: c.name,
            detail: stepDetail(c.input),
          });
          h.onToolResult?.({ toolCallId: c.id });
        }
        h.onText(REPLY);
        await new Promise<void>(() => {});
      },
    );

    const live = renderLiveView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'build and test it' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => {
      expect(
        live.container.querySelector('[data-testid="workspace-steps"]'),
      ).not.toBeNull();
    });
    const onLive = readPanel(live.container);

    // ---- what the card asks for -------------------------------------------
    for (const panel of [onReload, onLive]) {
      // The assertion that reddens against the unfixed code: two Bash rows
      // that are not the same row.
      // Back-to-back commands fold into one row; opened, each says which.
      expect(panel.steps).toEqual(['Wrote app.ts', 'Ran 2 commands']);
    }
    const liveDetails = openDetails(
      live.container.querySelector('[data-testid="workspace-steps"]')!,
    );
    // The assertion that reddens against the unfixed code: two Bash calls
    // that do not read as the same call — on both paths.
    for (const details of [reloadDetails, liveDetails]) {
      expect(details).toEqual(['src/app.ts', 'pnpm build', 'pnpm test']);
    }
    // Still one producer, so the two paths cannot drift into two wordings.
    expect(onLive.steps).toEqual(onReload.steps);
    expect(onReload.label).toBe('Edited a file, ran 2 commands');
    expect(onLive.label).toBe(onReload.label);
    // The file BODY is not a step row. It is the one input field that would
    // turn this list back into a wall of text.
    expect(live.container.textContent).not.toContain('content');
    live.unmount();
  });
});

describe('a held step, answered while the turn is still live (TASK-532)', () => {
  beforeEach(() => {
    vi.mocked(workspaceApi.agent).mockReset();
    vi.mocked(workspaceApi.sendMessage).mockReset();
    vi.mocked(workspaceApi.streamReply).mockReset();
  });

  /*
    The reload path learned this in TASK-517; the live panel did not, so the
    step kept saying "waiting for you" beside a card that had already gone —
    until the turn ended and the thread was re-read. Against the unfixed code
    the last assertion reads "Sending the email — waiting for you".
  */
  it('stops saying "waiting for you" once the question leaves the queue, without a reload', async () => {
    vi.mocked(workspaceApi.agent).mockResolvedValue(liveDetail());
    vi.mocked(workspaceApi.sendMessage).mockResolvedValue({
      conversationId: 'c1',
      reqId: 'r1',
    } as never);
    // In flight throughout — `onDone` re-reads, which would be the reload path.
    vi.mocked(workspaceApi.streamReply).mockImplementation(
      async (_reqId: string, h): Promise<void> => {
        h.onToolUse?.({
          toolCallId: 'tu1',
          toolName: 'mcp__gmail__send',
          activityPhrase: 'Sending the email',
        });
        h.onToolResult?.({ toolCallId: 'tu1', held: true });
        await new Promise<void>(() => {});
      },
    );

    const view = (decisions: Decision[]): ReactElement => (
      <AgentView
        agentId="a1"
        tab="chat"
        onTab={vi.fn()}
        decisions={decisions}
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
    );
    const open = decisionFixture({ id: 'd1', agentId: 'a1', conversationId: 'c1' });

    // The held result lands BEFORE the queue re-read brings its decision
    // back. "Nothing open" here means "not arrived yet", so it must wait.
    const live = render(view([]));
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'send it' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => {
      expect(readPanel(live.container).steps).toEqual([
        'Sending the email — waiting for you',
      ]);
    });

    // The queue catches up: the question is open.
    live.rerender(view([open]));
    expect(readPanel(live.container).steps).toEqual([
      'Sending the email — waiting for you',
    ]);

    // Answered: the row leaves the open set. No `onDone`, no re-read.
    live.rerender(view([{ ...open, status: 'executed', resolvedAt: new Date().toISOString() }]));
    await waitFor(() => {
      expect(readPanel(live.container).steps).toEqual([
        'Sending the email — no longer waiting for you',
      ]);
    });
    // Settled, and the turn still streaming: back to the present tense, with
    // no "waiting for you".
    expect(readPanel(live.container).label).toBe('Sending the email…');
    live.unmount();
  });

  it('keeps waiting when the queue could not be read', async () => {
    vi.mocked(workspaceApi.agent).mockResolvedValue(liveDetail());
    vi.mocked(workspaceApi.sendMessage).mockResolvedValue({
      conversationId: 'c1',
      reqId: 'r1',
    } as never);
    vi.mocked(workspaceApi.streamReply).mockImplementation(
      async (_reqId: string, h): Promise<void> => {
        h.onToolUse?.({ toolCallId: 'tu1', toolName: 'send', activityPhrase: 'Sending the email' });
        h.onToolResult?.({ toolCallId: 'tu1', held: true });
        await new Promise<void>(() => {});
      },
    );
    const open = decisionFixture({ id: 'd1', agentId: 'a1', conversationId: 'c1' });
    const view = (decisions: Decision[], failed: boolean): ReactElement => (
      <AgentView
        agentId="a1"
        tab="chat"
        onTab={vi.fn()}
        decisions={decisions}
        threadGrants={[]}
        onGrantResolved={vi.fn()}
        onGranted={vi.fn(async () => true)}
        onApprove={vi.fn()}
        onDismiss={vi.fn()}
        onUndo={vi.fn()}
        onBack={vi.fn()}
        decisionsError={failed ? { kind: 'failed', detail: 'boom' } : null}
        version={0}
        onChanged={vi.fn()}
      />
    );
    const live = render(view([open], false));
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'send it' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => {
      expect(readPanel(live.container).steps).toEqual([
        'Sending the email — waiting for you',
      ]);
    });
    // A failed read empties the list — which is not "nothing is open".
    live.rerender(view([], true));
    expect(readPanel(live.container).steps).toEqual([
      'Sending the email — waiting for you',
    ]);
    // And the SAME empty list, read successfully, does settle it — so the
    // line above is the failed read holding it back, not nothing happening.
    live.rerender(view([], false));
    await waitFor(() => {
      expect(readPanel(live.container).steps).toEqual([
        'Sending the email — no longer waiting for you',
      ]);
    });
    live.unmount();
  });
});

// ---------------------------------------------------------------------------
// TASK-744 — connector tools are named by connector + tool, never by hash.
// ---------------------------------------------------------------------------

describe('a turn that ran CONNECTOR tools (TASK-744)', () => {
  beforeEach(() => {
    vi.mocked(workspaceApi.agent).mockReset();
    vi.mocked(workspaceApi.sendMessage).mockReset();
    vi.mocked(workspaceApi.streamReply).mockReset();
  });

  // `c5e0235982f` is the literal @ax/connectors' tests pin as a real derived
  // namespace; the second is one this reader cannot name.
  const KNOWN = 'c5e0235982f';
  const UNKNOWN = 'c0123456789';
  const CONNECTOR_CALLS = [
    { id: 'tu1', name: `mcp__${KNOWN}__create_issue`, phrase: undefined },
    { id: 'tu2', name: `mcp__${UNKNOWN}__list_files`, phrase: undefined },
  ] as const;
  const LABELS = [{ toolNamespace: KNOWN, connectorId: 'linear', name: 'Linear' }];

  function connectorTurns(): unknown[] {
    const [user, assistant, tool] = storedTurns() as Array<Record<string, unknown>>;
    return [
      user,
      {
        ...assistant,
        contentBlocks: [...CONNECTOR_CALLS.map(toolUseBlock), { type: 'text', text: REPLY }],
      },
      {
        ...tool,
        contentBlocks: CONNECTOR_CALLS.map((c) => ({
          type: 'tool_result',
          tool_use_id: c.id,
          content: [{ type: 'text', text: 'ok' }],
        })),
      },
    ];
  }

  async function seamPanels(labels: Parameters<typeof reloadThread>[1]): Promise<{
    onReload: RenderedPanel;
    onLive: RenderedPanel;
    live: ReturnType<typeof render>;
  }> {
    // ---- reload -----------------------------------------------------------
    const thread = await reloadThread(connectorTurns(), labels);
    const reloaded = render(<AgentConversation {...conversationProps(thread)} />);
    const onReload = readPanel(reloaded.container);
    reloaded.unmount();

    // ---- live: handed exactly what the route put on the wire ---------------
    vi.mocked(workspaceApi.agent).mockResolvedValue({
      ...liveDetail(),
      connectorTools: lastConnectorTools,
    } as AgentDetail);
    vi.mocked(workspaceApi.sendMessage).mockResolvedValue({
      conversationId: 'c1',
      reqId: 'r1',
    } as never);
    vi.mocked(workspaceApi.streamReply).mockImplementation(
      async (_reqId: string, h): Promise<void> => {
        for (const c of CONNECTOR_CALLS) {
          h.onToolUse?.({ toolCallId: c.id, toolName: c.name, activityPhrase: c.phrase });
        }
        for (const c of CONNECTOR_CALLS) h.onToolResult?.({ toolCallId: c.id });
        h.onText(REPLY);
        await new Promise<void>(() => {});
      },
    );
    const live = renderLiveView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'file that issue' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => {
      expect(live.container.querySelector('[data-testid="workspace-steps"]')).not.toBeNull();
    });
    const onLive = readPanel(live.container);
    return { onReload, onLive, live };
  }

  it('reads "<connector> · <tool>" live and on reload, and the hash reaches neither', async () => {
    const { onReload, onLive, live } = await seamPanels(LABELS);
    expect(lastConnectorTools).toEqual([{ toolNamespace: KNOWN, name: 'Linear' }]);

    // ---- the seam, and the words ------------------------------------------
    expect(onLive.steps).toEqual(onReload.steps);
    expect(onReload.steps).toEqual(['Linear · Create issue', 'List files']);
    for (const ns of [KNOWN, UNKNOWN]) {
      expect(JSON.stringify(onReload)).not.toContain(ns);
      expect(live.container.textContent).not.toContain(ns);
    }
    live.unmount();
  });

  it("TASK-753: a cached server title wins, live and on reload, and the wire carries it fenced", async () => {
    const { onReload, onLive, live } = await seamPanels([
      {
        ...LABELS[0]!,
        tools: [
          { name: 'create_issue', title: 'Open a\n\u202Eticket' },
          // A title for a tool that never ran is carried but changes nothing.
          { name: 'close_issue', title: 'Close a ticket' },
        ],
      },
    ]);
    expect(lastConnectorTools).toEqual([
      {
        toolNamespace: KNOWN,
        name: 'Linear',
        tools: [
          { name: 'create_issue', title: 'Open a ticket' },
          { name: 'close_issue', title: 'Close a ticket' },
        ],
      },
    ]);
    expect(onLive.steps).toEqual(onReload.steps);
    expect(onReload.steps).toEqual(['Linear · Open a ticket', 'List files']);
    live.unmount();
  });

  it('with no connectors plugin, a connector tool is named by its tool alone', async () => {
    const thread = await reloadThread(connectorTurns());
    const reloaded = render(<AgentConversation {...conversationProps(thread)} />);
    expect(readPanel(reloaded.container).steps).toEqual(['Create issue', 'List files']);
    reloaded.unmount();
  });
});

describe('a host tool the host turned down (TASK-1259)', () => {
  beforeEach(() => {
    vi.mocked(workspaceApi.agent).mockReset();
    vi.mocked(workspaceApi.sendMessage).mockReset();
    vi.mocked(workspaceApi.streamReply).mockReset();
  });

  const REFUSED = {
    id: 'tu1',
    name: 'mcp__ax-host-tools__restart_with_services',
    phrase: 'Restarting with dev services',
  };

  /** The refusal as the transcript stores it: a tool result flagged as an error. */
  function refusedTurns(): unknown[] {
    const [user, assistant, tool] = storedTurns() as Array<Record<string, unknown>>;
    return [
      user,
      {
        ...assistant,
        contentBlocks: [toolUseBlock(REFUSED), { type: 'text', text: REPLY }],
      },
      {
        ...tool,
        contentBlocks: [
          {
            type: 'tool_result',
            tool_use_id: 'tu1',
            content: [
              { type: 'text', text: JSON.stringify({ ok: false, message: 'Two service sets are already running.' }) },
            ],
            is_error: true,
          },
        ],
      },
    ];
  }

  it('reads "— didn\'t finish" on its row and on the closed title, live and on reload', async () => {
    // ---- reload -----------------------------------------------------------
    const thread = await reloadThread(refusedTurns());
    const reloaded = render(<AgentConversation {...conversationProps(thread)} />);
    const onReload = readPanel(reloaded.container);
    // The refusal's words go to the model, never into the panel. Only the
    // reload path holds them (in the stored tool_result), so check it there.
    const reloadedText = reloaded.container.textContent;
    reloaded.unmount();

    // ---- live -------------------------------------------------------------
    vi.mocked(workspaceApi.agent).mockResolvedValue(liveDetail());
    vi.mocked(workspaceApi.sendMessage).mockResolvedValue({
      conversationId: 'c1',
      reqId: 'r1',
    } as never);
    // Left in flight, as in the first seam test: `onDone` would re-read.
    vi.mocked(workspaceApi.streamReply).mockImplementation(
      async (_reqId: string, h): Promise<void> => {
        h.onToolUse?.({ toolCallId: 'tu1', toolName: REFUSED.name, activityPhrase: REFUSED.phrase });
        h.onToolResult?.({ toolCallId: 'tu1', isError: true });
        h.onText(REPLY);
        await new Promise<void>(() => {});
      },
    );
    const live = renderLiveView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'file that issue' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => {
      expect(live.container.querySelector('[data-testid="workspace-steps"]')).not.toBeNull();
    });
    const onLive = readPanel(live.container);

    // ---- the seam ---------------------------------------------------------
    expect(onReload).toEqual({
      label: "Restarting with dev services — didn't finish",
      steps: ["Restarting with dev services — didn't finish"],
    });
    expect(onLive).toEqual(onReload);
    expect(live.container.textContent).not.toContain('mcp__');
    expect(reloadedText).not.toContain('Two service sets');
    expect(reloadedText).not.toContain('mcp__');
    live.unmount();
  });
});

describe('a turn that used skills and memories', () => {
  beforeEach(() => {
    vi.mocked(workspaceApi.agent).mockReset();
    vi.mocked(workspaceApi.sendMessage).mockReset();
    vi.mocked(workspaceApi.streamReply).mockReset();
    skillsServer([skill('friday-client-update', { title: 'Friday note' }), shared('ticket-triage', 'Noor Haddad', { title: 'Ticket triage' })]);
  });
  afterEach(() => vi.unstubAllGlobals());

  interface Did {
    id: string;
    name: string;
    input: Record<string, unknown>;
    phrase?: string;
    /** The host's summary of why. */
    why?: string;
    ended?: { is_error?: boolean };
    /** What the agent said before it. */
    said?: string;
  }
  /** One call to a turn, as the SDK stores them; the Claude SDK's Skill takes `skill`, the other runner's `name`. */
  const DID: Did[] = [
    { id: 'm1', name: 'mcp__ax-host-tools__memory_recall', phrase: 'Searching memory', input: { query: 'the client' }, why: 'Checking what we know.' },
    { id: 'b1', name: 'Bash', input: { command: 'ls' } },
    { id: 's1', name: 'Skill', input: { skill: 'friday-client-update' }, why: 'Getting the steps.' },
    { id: 'b2', name: 'Bash', input: { command: 'pwd' } },
    { id: 's2', name: 'Skill', input: { name: 'ticket-triage' }, ended: { is_error: true } },
    { id: 'm2', name: 'memory_use', phrase: 'Choosing memory sources', input: {}, why: 'Picking.' },
    { id: 'x1', name: 'Skill', input: { skill: 'cx-help-desk' } },
    { id: 's3', name: 'Skill', input: { name: 'ticket-triage' }, said: 'Now the tickets.' },
    { id: 'p1', name: 'mcp__ax-sandbox-tools__skill_propose', phrase: 'Working', input: { title: 'x' } },
    { id: 'b3', name: 'Bash', input: { command: 'date' } },
  ];

  const ASKED = { turnId: 'u1', turnIndex: 0, role: 'user', contentBlocks: [{ type: 'text', text: 'go' }], createdAt: '2026-12-25T10:00:00.000Z' };
  const at = (n: number) => new Date(Date.parse('2026-12-25T10:00:00.000Z') + n * 1000).toISOString();
  const stored = (did: Did[], reply: string | null) => [
    ASKED,
    ...did.flatMap((c, i) => [
      {
        turnId: `a${i}`,
        turnIndex: 2 * i + 1,
        role: 'assistant',
        contentBlocks: [...(c.said === undefined ? [] : [{ type: 'text', text: c.said }]), toolUseBlock(c)],
        createdAt: at(2 * i + 1),
      },
      {
        turnId: `r${i}`,
        turnIndex: 2 * i + 2,
        role: 'tool',
        contentBlocks: [{ type: 'tool_result', tool_use_id: c.id, content: 'ok', ...c.ended }],
        createdAt: at(2 * i + 2),
      },
    ]),
    ...(reply === null ? [] : [{ turnId: 'end', turnIndex: 99, role: 'assistant', contentBlocks: [{ type: 'text', text: reply }], createdAt: at(90) }]),
  ];
  const summaries = (did: Did[]) =>
    did.flatMap((c) => (c.why === undefined ? [] : [{ kind: 'step-summary', key: c.id, payload: { toolCallId: c.id, text: c.why }, createdAt: at(1) }]));

  type Stream = Parameters<typeof workspaceApi.streamReply>[1];
  const stream = (h: Stream, did: Did[]): void => {
    for (const c of did) {
      if (c.said !== undefined) h.onText(c.said);
      h.onToolUse?.({ toolCallId: c.id, toolName: c.name, activityPhrase: c.phrase, detail: stepDetail(c.input), skill: stepSkill(c.name, c.input) });
      if (c.why !== undefined) h.onStepSummary?.({ toolCallId: c.id, text: c.why });
      h.onToolResult?.({ toolCallId: c.id, isError: c.ended?.is_error });
    }
  };
  const goLive = (run: (h: Stream) => void | Promise<void>) => {
    vi.mocked(workspaceApi.streamReply).mockImplementation(async (_reqId, h) => {
      await run(h);
      await new Promise<void>(() => {});
    });
    // Opened while the reply is being written: what a reload in the middle does.
    vi.mocked(workspaceApi.agent).mockResolvedValue({ ...liveDetail(), liveReqId: 'r1' } as AgentDetail);
    return renderLiveView();
  };
  /** Until the page knows what the skills are called. */
  const named = (container: HTMLElement) =>
    waitFor(() => expect(readPanels(container).at(-1)?.steps[0]).toBe('Used Ticket triage, from Noor Haddad'));
  /** Everything there is to read in the line, opened all the way. */
  const everything = (container: HTMLElement) =>
    readPanels(container).map(({ label, steps }, i) => {
      const panel = container.querySelectorAll('[data-testid="workspace-steps"]')[i]!;
      const shut = [...panel.querySelectorAll<HTMLElement>('li button[aria-expanded="false"]')];
      shut.forEach((b) => fireEvent.click(b));
      return { label, steps, opened: [...panel.querySelectorAll('li')].map((li) => li.textContent), links: [...panel.querySelectorAll('a')].map((a) => a.getAttribute('href')) };
    });

  it('reads the same live, after a reload in the middle and at the end, however the transcript splits it', async () => {
    const thread = await reloadThread(stored(DID, REPLY), undefined, summaries(DID));
    const reloaded = render(<AgentConversation {...conversationProps(thread)} />);
    const read = [
      {
        label: 'Used a skill, ran 2 commands',
        steps: ['Checking what we know.', 'Used Friday note', 'Getting the steps.', "Using Ticket triage — didn't finish"],
        opened: ['Checking what we know.ls', 'ls', 'Used Friday note', 'Getting the steps.pwd', 'pwd', "Using Ticket triage — didn't finish"],
        links: ['/workspace/skills/friday-client-update', '/workspace/skills/ticket-triage'],
      },
      {
        label: 'Used a skill, ran a command',
        steps: ['Used Ticket triage, from Noor Haddad', 'Ran a command'],
        opened: ['Used Ticket triage, from Noor Haddad', 'Ran a commanddate'],
        links: ['/workspace/skills/ticket-triage'],
      },
    ];
    await named(reloaded.container);
    expect(everything(reloaded.container)).toEqual(read);
    reloaded.unmount();

    const live = goLive((h) => {
      stream(h, DID);
      h.onText(REPLY);
    });
    await named(live.container);
    expect(everything(live.container)).toEqual(read);
    live.unmount();
  });

  it('says what it is doing all along, and never falls back to "Thinking…" between two steps', async () => {
    let step!: (did: Did[]) => void;
    const live = goLive((h) => { step = (did) => stream(h, did); });
    await screen.findByText('Thinking…');
    const now = () => live.container.querySelector('[data-testid="workspace-steps"] button')?.textContent ?? (screen.queryByText('Thinking…') === null ? null : 'Thinking…');
    const seen: Array<string | null> = [];
    const next = async (did: Did) => {
      await act(async () => step([did]));
      seen.push(now());
    };
    const plain = DID.map(({ why: _why, said: _said, ...rest }) => rest);
    // Nothing yet, and the offer has no words: still thinking.
    await next({ ...plain[8]!, id: 'p0' });
    for (const did of plain) await next(did);
    expect(seen).toEqual([
      'Thinking…',
      'Searching memory…',
      'Running a command…',
      'Using Friday note…',
      'Running a command…',
      'Using Ticket triage…',
      'Choosing memory sources…',
      'Choosing memory sources…',
      'Using Ticket triage…',
      'Using Ticket triage…',
      'Running a command…',
    ]);
    live.unmount();
  });

  it('is thinking again when only blank lines came after a search', async () => {
    let say!: (h: (stream: Stream) => void) => void;
    const live = goLive((h) => { say = (run) => run(h); });
    await screen.findByText('Thinking…');
    await act(async () => say((h) => stream(h, [DID[5]!].map(({ why: _why, ...rest }) => rest))));
    expect(readPanel(live.container).label).toBe('Choosing memory sources…');
    await act(async () => say((h) => h.onText('\n\n')));
    expect(live.container.querySelector('[data-testid="workspace-steps"]')).toBeNull();
    expect(screen.getByText('Thinking…')).toBeInTheDocument();
    live.unmount();
  });

  it('has a call that never came back as still going', async () => {
    const turns = stored(DID.slice(0, 3), null).slice(0, -1);
    const reloaded = render(<AgentConversation {...conversationProps(await reloadThread(turns))} />);
    await waitFor(() => expect(readPanel(reloaded.container).label).toBe('Using Friday note…'));
    expect(readPanel(reloaded.container).steps).toEqual(['Ran a command', 'Using Friday note — in progress']);
    reloaded.unmount();
  });

  it('puts an id on the wire only for a skill of a person’s, and no memory’s question', async () => {
    const wire = (await reloadThread(stored(DID, REPLY))).flatMap((m) => (m.kind === 'steps' ? m.steps : []));
    expect(wire.map((s) => s.skill)).toEqual([undefined, undefined, 'friday-client-update', undefined, 'ticket-triage', undefined, undefined, 'ticket-triage', undefined, undefined]);
    expect(JSON.stringify(wire)).not.toMatch(/the client|cx-help-desk/);
  });
});
