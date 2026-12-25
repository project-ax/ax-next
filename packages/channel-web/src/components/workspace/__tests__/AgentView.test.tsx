/**
 * The agent pane, held to the same rule as the rest of the surface: nothing
 * renders as content unless something real produced it, and every dead end
 * offers a way out.
 *
 * Three regressions are pinned here:
 *
 *   1. An older conversation used to render a lone divider reading "Earlier turns
 *      were summarised into memory · 0 messages folded" over an empty
 *      transcript. Three claims, none of them true: nothing was summarised, the
 *      zero was a fixture, and the chat was never fetched.
 *   2. The agent-load error printed a raw code inside the sentence and told the
 *      reader to try again with no way to do it.
 *   3. The dropped-stream error said "send it again" twice and meant RETYPE —
 *      the composer had already cleared the draft.
 */
import { useCallback, useRef, useState, type ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  workspaceApi,
  WorkspaceApiError,
  type AgentDetail,
  type WorkspaceAgent,
} from '@/lib/workspace-api';
import type { AgentConnectorRow, AgentConnectorsRead } from '@/lib/workspace-types';
import { AgentView } from '../AgentView';
import type { SidebarChatCommand, SidebarChatList } from '@/lib/sidebar-chats';
import {
  DECISION_SESSION_EXPIRED,
  DECISION_THREAD_READ_FAILED,
} from '../decision-copy';
import { uploadAttachment } from '@/lib/attachment-upload';
import { resetDraftsForTest } from '@/lib/workspace-draft-store';
import { StorageFullError } from '@/lib/storage-full';
import {
  CONVERSATION_IN_SLACK,
  CONVERSATION_READ_ONLY,
  ConversationReadOnlyError,
} from '@/lib/conversation-read-only';
import { KICKOFF_TEXT } from '@/lib/bootstrap-kickoff';
import { ERROR_LABELS } from '@/lib/turn-error-labels';
import { rail as railFixture } from './rail-fixture';
import {
  getWorkspaceGrantSnapshot,
  workspaceGrantActions,
} from '@/lib/workspace-grant-store';
import type { PermissionRequest } from '@/server/types';

/**
 * A `PastConversation.lastActivityAt` fixture (TASK-435). The row's own text
 * ("March") is what these tests assert on — none of them assert the
 * `relativeDay(...)` string itself — so any instant safely in the past works;
 * this one is computed off `Date.now()` rather than a fixed date so it does
 * not silently age out of "10 days ago" territory as the calendar moves on.
 */
const TEN_DAYS_AGO = new Date(Date.now() - 10 * 86_400_000).toISOString();

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '@/lib/workspace-api',
  );
  return {
    ...actual,
    workspaceApi: {
      agent: vi.fn(),
      // The rail reads its own route (AW-14). Without it in the mock, mounting
      // the chat tab throws before this file's subject renders at all.
      rail: vi.fn(async () => railFixture()),
      // TASK-806 — the chat's "connectors off for this chat" notice reads the
      // agent's Connectors list. Each test that cares sets its own answer;
      // `beforeEach` resets it to "nothing is unsigned".
      connectors: vi.fn(),
      // The side panel always mounts Files now (chats moved to the sidebar).
      // A root 404 is "nothing saved yet": an empty list, never an alert.
      userFiles: vi.fn(async () => {
        const E = actual.WorkspaceApiError as new (path: string, status: number) => Error;
        throw new E('/agents/a-quill/user-files/', 404);
      }),
      abilities: vi.fn(async () => ({ abilities: { webSearch: true, readPages: true, runCode: true } })),
      revokeGrant: vi.fn(),
      sendMessage: vi.fn(),
      streamReply: vi.fn(),
    },
  };
});

/*
  Only the upload POST is faked. `attachmentRefBlock` and `ATTACHMENT_ACCEPT`
  stay real — the first is what `workspace-api` builds the wire block with, and
  the second is the picker's `accept` hint.
*/
vi.mock('@/lib/attachment-upload', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/attachment-upload')>();
  return { ...actual, uploadAttachment: vi.fn() };
});

const agentMock = vi.mocked(workspaceApi.agent);
const uploadMock = vi.mocked(uploadAttachment);
const sendMock = vi.mocked(workspaceApi.sendMessage);
const streamMock = vi.mocked(workspaceApi.streamReply);
const connectorsMock = vi.mocked(workspaceApi.connectors);

function connectorRow(over: Partial<AgentConnectorRow>): AgentConnectorRow {
  return {
    id: 'gmail',
    name: 'Gmail',
    source: 'attached',
    editable: false,
    health: 'ok',
    removable: true,
    ...over,
  };
}

function connectorsRead(connectors: AgentConnectorRow[]): AgentConnectorsRead {
  return { connectors, shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true };
}

const quill: WorkspaceAgent = {
  id: 'a-quill',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

function detail(over: Partial<AgentDetail> = {}): AgentDetail {
  return {
    agent: quill,
    conversationId: 'c-now',
    thread: [{ kind: 'user', id: 't1', text: 'what is on today' }],
    decisions: { status: 'ok' },
    past: [],
    memory: { rules: { status: 'unavailable', doc: null } },
    ...over,
  };
}

/** Current detail carries one past row; `?conversationId=` returns its turns. */
function withPast() {
  agentMock.mockImplementation(async (_id: string, conversationId?: string) =>
    conversationId === 'c-old'
      ? detail({
          conversationId: 'c-old',
          thread: [{ kind: 'user', id: 'o1', text: 'the March question' }],
        })
      : detail({ past: [{ id: 'c-old', title: 'March', lastActivityAt: TEN_DAYS_AGO }] }),
  );
}

/*
  A stand-in for the sidebar's chat list. The list moved out of this view's
  rail; the view now PUBLISHES what it holds (`onChats`) and takes switches as
  a request (`chatCommand`). Rendering one button per published row keeps the
  tests driving the same round trip the real sidebar does.
*/
function SidebarStandIn(props: ComponentProps<typeof AgentView>) {
  const [chats, setChats] = useState<SidebarChatList | null>(null);
  const [command, setCommand] = useState<SidebarChatCommand | null>(null);
  const nonce = useRef(0);
  const open = (conversationId: string | null) => {
    nonce.current += 1;
    setCommand({ nonce: nonce.current, agentId: props.agentId, kind: 'open', conversationId });
  };
  // Stable, like the shell's state setter: the view re-publishes on a new
  // callback identity, so an inline arrow here would loop.
  const outer = useRef(props);
  outer.current = props;
  const onChats = useCallback((c: SidebarChatList | null) => {
    setChats(c);
    outer.current.onChats?.(c);
  }, []);
  const onConsumed = useCallback((n: number) => {
    setCommand((c) => (c !== null && c.nonce === n ? null : c));
    outer.current.onChatCommandConsumed?.(n);
  }, []);
  return (
    <>
      <nav aria-label="Sidebar stand-in">
        {chats !== null && (
          <>
            <button type="button" onClick={() => open(null)}>
              Current conversation
            </button>
            {chats.chats.map((c) => (
              <button key={c.id} type="button" onClick={() => open(c.id)}>
                {c.title}
              </button>
            ))}
          </>
        )}
      </nav>
      <AgentView
        {...props}
        onChats={onChats}
        chatCommand={props.chatCommand ?? command}
        onChatCommandConsumed={onConsumed}
      />
    </>
  );
}

function viewProps(
  over: Partial<ComponentProps<typeof AgentView>> = {},
): ComponentProps<typeof AgentView> {
  return {
    agentId: 'a-quill',
    tab: 'chat',
    onTab: vi.fn(),
    decisions: [],
    threadGrants: [],
    onGrantResolved: vi.fn(),
    onGranted: vi.fn(async () => true),
    onApprove: vi.fn(),
    onDismiss: vi.fn(),
    onUndo: vi.fn(),
    onBack: vi.fn(),
    decisionsError: null,
    version: 0,
    onChanged: vi.fn(),
    ...over,
  };
}

function renderView(over: Partial<ComponentProps<typeof AgentView>> = {}) {
  return render(<SidebarStandIn {...viewProps(over)} />);
}

beforeEach(() => {
  agentMock.mockReset();
  sendMock.mockReset();
  streamMock.mockReset();
  uploadMock.mockReset();
  connectorsMock.mockReset();
  connectorsMock.mockResolvedValue(connectorsRead([]));
});

describe('older chats', () => {
  it('fetches the real chat and invents no fold marker', async () => {
    withPast();

    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'March' }));

    expect(await screen.findByText('the March question')).toBeTruthy();
    await waitFor(() =>
      expect(agentMock).toHaveBeenCalledWith('a-quill', 'c-old'),
    );
    // The three claims that used to sit above an empty transcript.
    expect(screen.queryByText(/summarised into memory/)).toBeNull();
    expect(screen.queryByText(/messages folded/)).toBeNull();
    expect(screen.queryByText(/0 messages/)).toBeNull();
  });

  /*
    An older chat is carried on, not just read: no read-only banner, no
    "Back to current", and the composer sends into the chat on screen. The
    re-read after the turn stays on that chat too, rather than snapping back
    to whichever one is most recent.
  */
  it('carries an older chat on in place: composer shown, sends land in it, and it stays on screen', async () => {
    withPast();
    sendMock.mockResolvedValue({ conversationId: 'c-old', reqId: 'r1' });
    streamMock.mockImplementation(async (_reqId: string, h: { onDone: () => void }) => {
      h.onDone();
    });

    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'March' }));
    await screen.findByText('the March question');

    expect(screen.queryByText(/read-only/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Back to current/ })).toBeNull();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'one more thing' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    await waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: 'c-old' }),
      ),
    );
    // The re-read after the turn names the chat on screen, not "the latest":
    // one read to open it, one after the reply.
    await waitFor(() =>
      expect(agentMock.mock.calls.filter(([, c]) => c === 'c-old').length).toBeGreaterThanOrEqual(2),
    );
    expect(agentMock.mock.calls.at(-1)).toEqual(['a-quill', 'c-old']);
    expect(await screen.findByText('the March question')).toBeTruthy();
    expect(screen.queryByText('what is on today')).toBeNull();
  });

  it('falls back to the latest chat when the one on screen was deleted elsewhere', async () => {
    let deleted = false;
    agentMock.mockImplementation(async (_id: string, conversationId?: string) => {
      if (conversationId === 'c-old') {
        if (deleted) throw new WorkspaceApiError('/agents/a-quill', 404);
        return detail({
          conversationId: 'c-old',
          thread: [{ kind: 'user', id: 'o1', text: 'the March question' }],
        });
      }
      return detail({ past: deleted ? [] : [{ id: 'c-old', title: 'March', lastActivityAt: TEN_DAYS_AGO }] });
    });
    const view = renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'March' }));
    await screen.findByText('the March question');

    deleted = true;
    view.rerender(<SidebarStandIn {...viewProps({ version: 1 })} />);
    expect(await screen.findByText('what is on today')).toBeTruthy();
    expect(screen.queryByText(/could not load this agent/i)).toBeNull();
  });

  it('says so when the excerpt will not open, instead of showing a blank one', async () => {
    agentMock.mockImplementation(async (_id: string, conversationId?: string) => {
      if (conversationId === 'c-old') throw new Error('workspace /agents → 404');
      return detail({ past: [{ id: 'c-old', title: 'March', lastActivityAt: TEN_DAYS_AGO }] });
    });

    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'March' }));

    expect(
      await screen.findByText(/could not open that conversation/i),
    ).toBeTruthy();
    // The chat that was on screen stays, still usable, and the note can go.
    expect(screen.getByText('what is on today')).toBeTruthy();
    expect(screen.getByPlaceholderText('Message Quill')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/could not open that conversation/i)).toBeNull();
  });
});

describe('what is typed in a chat and not sent', () => {
  const field = () => screen.getByRole('textbox', { name: 'Message Quill' });
  const open = async (chat: string, words: string) => {
    fireEvent.click(screen.getByRole('button', { name: chat }));
    await screen.findByText(words);
  };
  const toMarch = () => open('March', 'the March question');
  const back = () => open('Current conversation', 'what is on today');

  beforeEach(async () => {
    withPast();
    renderView();
    await screen.findByText('what is on today');
  });
  afterEach(resetDraftsForTest);

  it('stays with that chat', async () => {
    fireEvent.change(field(), { target: { value: 'for today' } });
    await toMarch();
    expect(field()).toHaveValue('');
    fireEvent.change(field(), { target: { value: 'for March' } });
    await back();
    expect(field()).toHaveValue('for today');
    await toMarch();
    expect(field()).toHaveValue('for March');
  });

  it('and so do the files with it', async () => {
    uploadMock.mockResolvedValue({ attachmentId: 'att-1' } as Awaited<ReturnType<typeof uploadAttachment>>);
    sendMock.mockImplementation(async ({ conversationId }) => ({ conversationId: conversationId!, reqId: 'r1' }));
    streamMock.mockImplementation(async (_reqId, h) => h.onDone());
    const file = () => screen.queryByRole('button', { name: 'Remove plan.txt' });
    const say = async (text: string) => {
      fireEvent.change(field(), { target: { value: text } });
      await act(async () => {
        fireEvent.keyDown(field(), { key: 'Enter' });
      });
    };
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['x'], 'plan.txt', { type: 'text/plain' })] },
    });
    await screen.findByText('Ready to send');
    await toMarch();
    expect(file()).toBeNull();
    await say('no file here');
    expect(sendMock).toHaveBeenLastCalledWith({ agentId: 'a-quill', conversationId: 'c-old', text: 'no file here' });

    await back();
    expect(file()).not.toBeNull();
    await say('have a look');
    expect(sendMock).toHaveBeenLastCalledWith({ agentId: 'a-quill', conversationId: 'c-now', text: 'have a look', attachmentIds: ['att-1'] });
  });
});

describe('the agent will not load', () => {
  it('offers a Try again that actually re-runs the load', async () => {
    agentMock.mockRejectedValueOnce(new Error('workspace /agents/ag_x → 404'));
    agentMock.mockResolvedValue(detail());

    renderView();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    /*
      TASK-288 — the raw detail used to be asserted PRESENT here, on its own
      mono line: `workspace /agents/ag_x → 404`. Keeping it off the sentence
      was the right instinct; keeping it on the screen at all was not. A
      request path and a status code are an internal identifier, and this is
      the screen where someone learns their session ended by reading `401`.
      It goes to the console now, so the assertion is inverted.
    */
    const prose = screen.getByText(/We could not load this agent/);
    expect(prose.textContent).not.toMatch(/ag_x/);
    expect(document.body.textContent).not.toMatch(/ag_x|404|→/);

    fireEvent.click(retry);
    expect(await screen.findByText('what is on today')).toBeTruthy();
  });

  /*
    THE CARD'S HEADLINE DEFECT. This alert's own copy said the agent "may have
    been removed" — so it knew a 404 was reachable — and offered "Try again"
    anyway, which a 404 makes useless. `lib/read-register.ts` rules `gone` gets
    no retry affordance; this is the surface that ruling was written for.

    A branch with NO control would be the same trap in a different hat, because
    this alert replaces the whole pane including the header's Back button. So
    `gone` gets a way off the dead pane instead of a way to re-run a request
    that will fail identically.
  */
  it('does not offer to retry an agent that is not there', async () => {
    agentMock.mockRejectedValue(new WorkspaceApiError('/agents/ag_x', 404));

    renderView();

    expect(await screen.findByText(/may have been removed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    // Not stranded: an escape hatch is not a retry, so the ruling permits it.
    expect(screen.getByRole('button', { name: 'Back to agents' })).toBeTruthy();
  });

  /*
    The other half of the same defect: the deletion story was told
    UNCONDITIONALLY, so a 500 sent the reader hunting for a removal that never
    happened. Retrying is exactly right for a blip, and the reassurance about
    work and memory is only true here — an agent that really was removed did not
    keep its memory.
  */
  it('does not blame a deletion for a server blip', async () => {
    agentMock.mockRejectedValue(new WorkspaceApiError('/agents/ag_x', 500));

    renderView();

    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByText(/may have been removed/)).toBeNull();
    expect(screen.queryByText(/belong to someone else/)).toBeNull();
    expect(screen.getByText(/work and its memory are safe/)).toBeTruthy();
  });

  /*
    A 401 is not a deletion and not a blip, and it is the case the pre-TASK-296
    copy got most wrong: it told a signed-out reader their agent might have been
    removed. No local "Sign in" button, deliberately — the 401 latch in
    `lib/http.ts` flips the app to `<LoginPage />`, which holds the real one.
  */
  it('says the session ended rather than guessing at a deletion', async () => {
    agentMock.mockRejectedValue(new WorkspaceApiError('/agents/ag_x', 401));

    renderView();

    expect(await screen.findByText(/session has ended/i)).toBeTruthy();
    expect(screen.queryByText(/may have been removed/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

/*
  The chat is read again and again while it is open: after a reply, after an approval, when something else changed. One
  of those reads failing says nothing about what is on screen, and what is on screen may be half typed.
*/
describe('a chat that is open and can’t be read again', () => {
  const NOTICE = 'We couldn’t refresh this chat just now.';
  const FAILS = () => agentMock.mockRejectedValue(new WorkspaceApiError('/agents/a-quill', 500));

  it('stays as it was, says so, and tries again', async () => {
    agentMock.mockResolvedValue(detail());
    const { rerender } = renderView();
    await screen.findByText('what is on today');
    fireEvent.change(screen.getByRole('textbox', { name: 'Message Quill' }), { target: { value: 'half a thought' } });

    FAILS();
    rerender(<SidebarStandIn {...viewProps({ version: 1 })} />);
    const said = (await screen.findByText(NOTICE)).closest('[role="status"]');
    expect(said).not.toBeNull();
    expect(screen.getByText('what is on today')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message Quill' })).toHaveValue('half a thought');
    expect(screen.queryByText(/could not load this agent/)).toBeNull();

    // Again without luck: the button is still there, and still has the keyboard.
    const retry = within(said as HTMLElement).getByRole('button', { name: 'Try again' });
    retry.focus();
    const reads = agentMock.mock.calls.length;
    fireEvent.click(retry);
    await waitFor(() => expect(agentMock.mock.calls.length).toBe(reads + 1));
    expect(retry).toHaveFocus();

    agentMock.mockResolvedValue(detail({ thread: [{ kind: 'user', id: 't2', text: 'and tomorrow' }] }));
    fireEvent.click(retry);
    expect(await screen.findByText('and tomorrow')).toBeInTheDocument();
    expect(screen.queryByText(NOTICE)).toBeNull();
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Quill' })).toHaveFocus());
  });

  it('keeps a reply that is coming in, and one that has just ended', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    let stream!: Parameters<typeof workspaceApi.streamReply>[1];
    streamMock.mockImplementation(async (_reqId, h) => {
      stream = h;
    });
    const { rerender } = renderView();
    const field = await screen.findByRole('textbox', { name: 'Message Quill' });
    fireEvent.change(field, { target: { value: 'compare these' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(streamMock).toHaveBeenCalled());
    act(() => stream.onText('Here is the table'));

    FAILS();
    rerender(<SidebarStandIn {...viewProps({ version: 1 })} />);
    await screen.findByText(NOTICE);
    expect(screen.getByText('Here is the table')).toBeInTheDocument();
    act(() => stream.onText(', with totals'));
    expect(screen.getByText('Here is the table, with totals')).toBeInTheDocument();

    const reads = agentMock.mock.calls.length;
    await act(async () => stream.onDone());
    await waitFor(() => expect(agentMock.mock.calls.length).toBeGreaterThan(reads));
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(screen.getByText('compare these')).toBeInTheDocument();
    expect(screen.getByText('Here is the table, with totals')).toBeInTheDocument();
    // It has ended all the same: nothing to stop.
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();

    // The server's copy takes its place, and isn't drawn beside it.
    agentMock.mockResolvedValue(
      detail({
        thread: [
          { kind: 'user', id: 't2', text: 'compare these' },
          { kind: 'agent', id: 't3', text: 'Here is the table, with totals', at: '2026-12-24T10:00:00.000Z' },
        ],
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull());
    expect(screen.getAllByText('compare these')).toHaveLength(1);
    expect(screen.getAllByText('Here is the table, with totals')).toHaveLength(1);
  });

  it('goes back into the thread as soon as the next message is sent', async () => {
    const asked = (id: string, text: string) => ({ kind: 'user' as const, id, text });
    const said = (id: string, text: string) => ({ kind: 'agent' as const, id, text, at: '2026-12-24T10:00:00.000Z' });
    agentMock.mockResolvedValue(detail());
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    let stream!: Parameters<typeof workspaceApi.streamReply>[1];
    streamMock.mockImplementation((_reqId, h) => {
      stream = h;
      return new Promise(() => {});
    });
    renderView();
    const field = await screen.findByRole('textbox', { name: 'Message Quill' });
    const say = async (text: string, nth: number) => {
      fireEvent.change(field, { target: { value: text } });
      fireEvent.keyDown(field, { key: 'Enter' });
      await waitFor(() => expect(streamMock).toHaveBeenCalledTimes(nth));
    };
    await say('compare these', 1);
    act(() => stream.onText('Here is the table'));
    FAILS();
    await act(async () => stream.onDone());
    await screen.findByText(NOTICE);

    // It can be read again, and the next reply hasn't said a word yet.
    agentMock.mockResolvedValue(
      detail({ thread: [asked('t2', 'compare these'), said('t3', 'Here is the table')] }),
    );
    await say('now sort it', 2);
    expect(await screen.findByText('Here is the table')).toBeInTheDocument();
    expect(screen.getAllByText('compare these')).toHaveLength(1);
    expect(screen.getAllByText('now sort it')).toHaveLength(1);
    expect(screen.queryByText(NOTICE)).toBeNull();
    // The new reply is still coming.
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
  });

  it('stays when it is a new one, that has yet to be read with its first message in it', async () => {
    agentMock.mockResolvedValue(detail({ conversationId: null, thread: [] }));
    sendMock.mockResolvedValue({ conversationId: 'c-new', reqId: 'r1' });
    let stream!: Parameters<typeof workspaceApi.streamReply>[1];
    streamMock.mockImplementation((_reqId, h) => {
      stream = h;
      return new Promise(() => {});
    });
    renderView();
    const field = await screen.findByRole('textbox', { name: 'Message Quill' });
    FAILS();
    fireEvent.change(field, { target: { value: 'compare these' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findByText(NOTICE);
    act(() => stream.onText('Here is the table'));
    expect(screen.getByText('compare these')).toBeInTheDocument();
    expect(screen.getByText('Here is the table')).toBeInTheDocument();
  });

  /*
    A grant is drawn by its agent, so one from another chat can be answered here. Its reply goes on in THAT chat, and
    the next message with it: the chat on screen until now can't stay, with a field that writes to the other one.
  */
  it('doesn’t stay when the next message would go to another chat', async () => {
    agentMock.mockResolvedValue(detail());
    let stream!: Parameters<typeof workspaceApi.streamReply>[1];
    streamMock.mockImplementation(async (_reqId, h) => {
      stream = h;
    });
    const { rerender } = renderView();
    await screen.findByText('what is on today');
    const pendingReply = { reqId: 'r-grant', text: 'check my linear', conversationId: 'c-other', attachments: [] };
    rerender(<SidebarStandIn {...viewProps({ pendingReply })} />);
    await waitFor(() => expect(streamMock).toHaveBeenCalledWith('r-grant', expect.anything()));

    FAILS();
    await act(async () => stream.onDone());
    expect(await screen.findByText(/could not load this agent/)).toBeInTheDocument();
    expect(screen.queryByText('what is on today')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();

    // It is the other chat that Try again brings.
    agentMock.mockImplementation(async (_id: string, conversationId?: string) =>
      detail({ conversationId: conversationId ?? 'c-now', thread: [{ kind: 'user', id: 'o1', text: `in ${conversationId}` }] }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('in c-other')).toBeInTheDocument();
    sendMock.mockResolvedValue({ conversationId: 'c-other', reqId: 'r2' });
    const field = screen.getByRole('textbox', { name: 'Message Quill' });
    fireEvent.change(field, { target: { value: 'and then?' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'c-other' })));
  });

  it('nor when that chat’s reply broke off: it is the one to show', async () => {
    agentMock.mockImplementation(async (_id: string, conversationId = 'c-now') =>
      detail({ conversationId, thread: [{ kind: 'user', id: conversationId, text: `in ${conversationId}` }] }),
    );
    let stream!: Parameters<typeof workspaceApi.streamReply>[1];
    streamMock.mockImplementation(async (_reqId, h) => {
      stream = h;
    });
    const { rerender } = renderView();
    await screen.findByText('in c-now');
    const pendingReply = { reqId: 'r-grant', text: 'check my linear', conversationId: 'c-other', attachments: [] };
    rerender(<SidebarStandIn {...viewProps({ pendingReply })} />);
    await waitFor(() => expect(streamMock).toHaveBeenCalledWith('r-grant', expect.anything()));
    act(() => stream.onText('Two of them'));
    await act(async () => stream.onError('We lost the connection.'));

    expect(await screen.findByText('in c-other')).toBeInTheDocument();
    expect(screen.queryByText('in c-now')).toBeNull();
    // What came of it, and what went wrong, still stand.
    expect(screen.getByText('Two of them')).toBeInTheDocument();
    expect(screen.getByText('We lost the connection.')).toBeInTheDocument();
  });

  it('is read again when an answer given here starts the next reply', async () => {
    agentMock.mockResolvedValue(detail());
    streamMock.mockImplementation(() => new Promise(() => {}));
    const { rerender } = renderView();
    await screen.findByText('what is on today');
    FAILS();
    rerender(<SidebarStandIn {...viewProps({ version: 1 })} />);
    await screen.findByText(NOTICE);
    agentMock.mockResolvedValue(detail({ thread: [{ kind: 'user', id: 't2', text: 'and tomorrow' }] }));
    const pendingReply = { reqId: 'r-grant', text: 'check my linear', conversationId: 'c-now', attachments: [] };
    rerender(<SidebarStandIn {...viewProps({ version: 1, pendingReply })} />);
    expect(await screen.findByText('and tomorrow')).toBeInTheDocument();
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('forgets about it once another chat is on screen', async () => {
    withPast();
    const { rerender } = renderView();
    await screen.findByText('what is on today');
    FAILS();
    rerender(<SidebarStandIn {...viewProps({ version: 1 })} />);
    await screen.findByText(NOTICE);
    withPast();
    fireEvent.click(screen.getByRole('button', { name: 'March' }));
    await screen.findByText('the March question');
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('makes way when the agent is gone', async () => {
    agentMock.mockResolvedValue(detail());
    const { rerender } = renderView();
    await screen.findByText('what is on today');
    agentMock.mockRejectedValue(new WorkspaceApiError('/agents/a-quill', 404));
    rerender(<SidebarStandIn {...viewProps({ version: 1 })} />);
    expect(await screen.findByText(/may have been removed/)).toBeInTheDocument();
    expect(screen.queryByText('what is on today')).toBeNull();
  });
});

/*
  A chat picked from the sidebar that will not open.

  Its one sentence must not claim a deletion on every failure mode, and it
  needs a way out: a retry where one can work, and a dismiss.

  The 401 test here is the one the card called for by name: the pre-existing
  excerpt test threw a plain `Error`, which classifies as `failed` no matter how
  the status branch is written, so it could not have caught a broken one.
*/
describe('AgentView — a chat that will not open', () => {
  function withFailingExcerpt(err: unknown) {
    agentMock.mockImplementation(async (_id: string, conversationId?: string) => {
      if (conversationId === 'c-old') throw err;
      return detail({ past: [{ id: 'c-old', title: 'March', lastActivityAt: TEN_DAYS_AGO }] });
    });
  }

  async function openMarch() {
    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'March' }));
  }

  /*
    A REAL `WorkspaceApiError`, which is the whole point of this test. Its
    `detail` is `workspace /agents/ag_quill?conversationId=cnv_… → 401`, and
    that string used to be flattened onto the screen — a request path, a status,
    AND a conversation id, the same class of identifier TASK-260 spent a card
    removing from the surfaces people read. It belongs in the console.
  */
  it('never prints the request behind the failure', async () => {
    withFailingExcerpt(
      new WorkspaceApiError('/agents/ag_quill?conversationId=cnv_march', 401),
    );

    await openMarch();

    expect(await screen.findByText(/session has ended/i)).toBeTruthy();
    expect(screen.queryByText(/workspace \//)).toBeNull();
    expect(document.body.textContent).not.toMatch(/cnv_march|ag_quill|401|→/);
  });

  /* The sentence that was always right — now firing only where it is true. */
  it('keeps the deletion story for the one status that supports it', async () => {
    withFailingExcerpt(new WorkspaceApiError('/agents/ag_x', 404));

    await openMarch();

    expect(await screen.findByText(/deleted since this list was drawn/)).toBeTruthy();
    // Nothing brings a deleted conversation back.
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('offers a Try again that actually re-opens the chat', async () => {
    let failing = true;
    agentMock.mockImplementation(async (_id: string, conversationId?: string) => {
      if (conversationId === 'c-old') {
        if (failing) throw new WorkspaceApiError('/agents/ag_x', 500);
        return detail({
          conversationId: 'c-old',
          thread: [{ kind: 'user', id: 'o1', text: 'the March question' }],
        });
      }
      return detail({ past: [{ id: 'c-old', title: 'March', lastActivityAt: TEN_DAYS_AGO }] });
    });

    await openMarch();

    expect(await screen.findByText(/could not open that conversation/)).toBeTruthy();
    // No fabricated cause on a blip.
    expect(screen.queryByText(/deleted since this list was drawn/)).toBeNull();

    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('the March question')).toBeTruthy();
    expect(screen.queryByText(/could not open that conversation/)).toBeNull();
  });

  it('keeps the chat that was on screen rather than blanking the pane', async () => {
    withFailingExcerpt(new WorkspaceApiError('/agents/ag_x', 500));

    await openMarch();

    expect(await screen.findByText(/could not open that conversation/)).toBeTruthy();
    expect(screen.queryByText('Opening…')).toBeNull();
    expect(screen.getByText('what is on today')).toBeTruthy();
  });
});

/*
  A send that fails because the conversation it aimed at is gone.

  Two controls cannot work in that state and both used to be offered: "Resend",
  which re-fires into the same 404, and — less obviously — the composer itself,
  because `conversationRef` was left pointing at the vanished row, so every
  following message failed the same way for the rest of the session.
*/
/*
  TASK-690 — a send the server turned away because the person's storage is full.

  It used to arrive as a bare 413, which `toReadOutcome` files under `failed`:
  "That reply didn’t finish. Nothing you sent was lost." Untrue (no reply ever
  started) and useless (it hides the one thing they can do: ask an admin). The
  refusal now carries its sentence, and that sentence IS the headline. Resend
  stays: the words are still held, and once an admin has given more room it is
  the way back.
*/
describe('a send the server refused because storage is full', () => {
  const refusal = new StorageFullError(
    '/api/chat/messages',
    'Your storage is full, so that message could not go. Ask an admin for more room, then try again.',
  );

  it('shows the refusal\'s sentence instead of "that reply didn’t finish"', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockRejectedValueOnce(refusal);

    renderView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'here is the big file' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(await screen.findByText(refusal.sentence)).toBeTruthy();
    expect(screen.queryByText(/didn’t finish/)).toBeNull();
    expect(screen.queryByText(/Nothing you sent was lost/)).toBeNull();
    // No plumbing on screen.
    expect(document.body.textContent).not.toMatch(/413|storage-full|→/);
  });

  it('keeps Resend, and Resend sends the same words again', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockRejectedValueOnce(refusal);

    renderView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'here is the big file' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await screen.findByText(refusal.sentence);

    sendMock.mockClear();
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r2' });
    streamMock.mockResolvedValue(undefined as never);
    fireEvent.click(screen.getByRole('button', { name: 'Resend' }));

    await waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'here is the big file' }),
      ),
    );
    // A retried send that lands retires the refusal.
    await waitFor(() => expect(screen.queryByText(refusal.sentence)).toBeNull());
  });

  it('leaves an ordinary failed send worded as it always was', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockRejectedValueOnce(new WorkspaceApiError('/chat/messages', 503));

    renderView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'hello' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(await screen.findByText(/didn’t finish/)).toBeTruthy();
    expect(screen.queryByText(/storage is full/i)).toBeNull();
  });
});

describe('a send into a conversation that is gone', () => {
  it('withdraws Resend and lets the next message start somewhere new', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockRejectedValueOnce(new WorkspaceApiError('/chat/messages', 404));

    renderView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'summarise the roof quote' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(await screen.findByText(/no longer available/)).toBeTruthy();
    // A Resend would re-target the same missing row.
    expect(screen.queryByRole('button', { name: 'Resend' })).toBeNull();
    // Dismiss survives: the strip sits over a conversation still worth reading.
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();
    // And no plumbing on screen.
    expect(document.body.textContent).not.toMatch(/404|→/);

    // The composer is not dead for the rest of the session: the next message
    // starts a fresh conversation instead of re-aiming at the missing one.
    sendMock.mockResolvedValue({ conversationId: 'c-new', reqId: 'r2' });
    streamMock.mockResolvedValue(undefined as never);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    const box2 = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box2, { target: { value: 'try again from scratch' } });
    fireEvent.keyDown(box2, { key: 'Enter' });

    await waitFor(() =>
      expect(sendMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ conversationId: null }),
      ),
    );
  });
});

describe('a reply that did not finish', () => {
  it('says it once and resends the held text without retyping', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(
      async (_reqId: string, h: { onError: (m: string) => void }) => {
        h.onError('the reply stream would not open (500)');
      },
    );

    renderView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'summarise the roof quote' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    const line = await screen.findByText(/didn’t finish/);
    // One statement about one event, and "send it again" is a button rather
    // than an instruction repeated twice.
    expect(line.textContent).not.toMatch(/500/);
    expect(line.textContent).not.toMatch(/send it again/i);
    /*
      THE TRANSPORT'S SENTENCE STAYS, and a reviewer talked me out of removing
      it. Every producer of this string is authored copy, and one of them —
      an `ERROR_LABELS` label plus the optional TASK-160 `detail` line — is the
      only actionable specifics the reader gets ("a dev service failed to
      start", and which one). `server/types.ts` says outright that `detail` is
      bounded, sanitized, and meant to be rendered. Collapsing it into our
      generic sentence was a UX regression dressed as a cleanup.

      What this card DID take off the screen is the raw reason code that used to
      arrive glued to it (see the `dev-service-failed` test below) and the
      request path and status on the other two alerts. This fixture's `(500)` is
      the test's own invention, not something a producer emits, so it is
      asserted present only to prove the channel still carries authored text.
    */
    expect(
      screen.getByText('the reply stream would not open (500)'),
    ).toBeTruthy();

    sendMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Resend' }));

    await waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'summarise the roof quote' }),
      ),
    );
  });
});

/*
  "What it did" is the shared `ActivityFeed` with `agentId` set, and nothing
  else (design §7 / plan task AW-12 step 4). If this tab ever needs a component
  change beyond passing that prop, the feed is not one component and THAT is
  the bug to fix — so what is pinned here is the two observable consequences of
  the prop being set, not the prop itself.
*/


/*
  The approval notice.

  The panel shows approval cards by POINTER: the server decides which of this
  conversation's decisions are still open, and the shell's queue carries the
  rows those pointers name. Either read can fail, and when one does the thread
  simply comes up short — which on this surface is a sentence: "nothing is
  waiting on you." These tests exist because that sentence was being said by
  accident, from both sides.
*/
describe('AgentView — the approval read', () => {
  it('says we could not check, rather than showing a thread with no cards', async () => {
    agentMock.mockResolvedValue(detail({ decisions: { status: 'failed' } }));

    renderView();

    // The reader is told the panel does not know. Before this, an unreadable
    // approval set and a conversation with nothing waiting in it looked
    // identical on screen.
    expect(await screen.findByText(DECISION_THREAD_READ_FAILED)).toBeTruthy();
    // And the panel stays up around it — losing the approval read costs the
    // cards, never the transcript.
    expect(screen.getByText('what is on today')).toBeTruthy();
  });

  it('offers a retry that actually re-reads', async () => {
    const onChanged = vi.fn();
    agentMock.mockResolvedValue(detail({ decisions: { status: 'failed' } }));

    renderView({ onChanged });

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    // `onChanged` is the one call that re-pulls BOTH reads behind the notice:
    // the shell's queue, and this panel's own detail. A notice whose button
    // swallowed the click would be worse than no button at all.
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('stays quiet when this deployment has no decisions producer at all', async () => {
    agentMock.mockResolvedValue(detail({ decisions: { status: 'unavailable' } }));

    renderView();

    expect(await screen.findByText('what is on today')).toBeTruthy();
    // `unavailable` is not a failure. Nothing can raise a decision here, so a
    // thread with no approval cards is COMPLETE — and a notice would have the
    // panel cast doubt on a thread it can vouch for.
    expect(screen.queryByText(DECISION_THREAD_READ_FAILED)).toBeNull();
  });

  it('describes the chat on screen, not the most recent one', async () => {
    // The most recent chat read fine; the older one we are looking at did
    // not. A notice taken off the other chat would call this one trustworthy.
    agentMock.mockImplementation(async (_id: string, conversationId?: string) =>
      conversationId === 'c-old'
        ? detail({
            conversationId: 'c-old',
            thread: [{ kind: 'user', id: 'o1', text: 'the March question' }],
            decisions: { status: 'failed' },
          })
        : detail({ past: [{ id: 'c-old', title: 'March', lastActivityAt: TEN_DAYS_AGO }] }),
    );

    renderView();

    fireEvent.click(await screen.findByRole('button', { name: 'March' }));

    expect(await screen.findByText('the March question')).toBeTruthy();
    expect(screen.getByText(DECISION_THREAD_READ_FAILED)).toBeTruthy();
  });

  it('retries the chat on screen, not the most recent one', async () => {
    let openFails = true;
    agentMock.mockImplementation(async (_id: string, conversationId?: string) =>
      conversationId === 'c-old'
        ? detail({
            conversationId: 'c-old',
            thread: [{ kind: 'user', id: 'o1', text: 'the March question' }],
            decisions: { status: openFails ? 'failed' : 'ok' },
          })
        : detail({ past: [{ id: 'c-old', title: 'March', lastActivityAt: TEN_DAYS_AGO }] }),
    );
    const onChanged = vi.fn();
    const view = renderView({ onChanged });
    fireEvent.click(await screen.findByRole('button', { name: 'March' }));
    expect(await screen.findByText(DECISION_THREAD_READ_FAILED)).toBeTruthy();

    // The read recovers, and the reader presses the button we gave them.
    openFails = false;
    onChanged.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    // The shell answers `onChanged` by bumping `version`; the re-read that
    // follows must be of the chat on screen.
    view.rerender(<SidebarStandIn {...viewProps({ onChanged, version: 1 })} />);
    await waitFor(() =>
      expect(screen.queryByText(DECISION_THREAD_READ_FAILED)).toBeNull(),
    );
    expect(screen.getByText('the March question')).toBeTruthy();
  });

  it('offers a sign-in, not a retry, when the session ran out', async () => {
    agentMock.mockResolvedValue(detail({ decisions: { status: 'ok' } }));

    renderView({
      decisions: [],
      decisionsError: { kind: 'expired', detail: 'workspace /decisions \u2192 401' },
    });

    /*
      A 401 is not a blip. Every retry returns the same 401 until the reader
      signs in, so "Try again" here would be a button that cannot work — and
      "we could not read the approvals" would apologise for a failure that did
      not happen. The same line TASK-276 drew on Today and on the in-thread
      card; this surface has to draw it too or it becomes the one place that
      still points at the dead button.
    */
    expect(await screen.findByText(DECISION_SESSION_EXPIRED)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByText(DECISION_THREAD_READ_FAILED)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('lets an expired session outrank a failed server read', async () => {
    agentMock.mockResolvedValue(detail({ decisions: { status: 'failed' } }));

    renderView({
      decisions: [],
      decisionsError: { kind: 'expired', detail: 'workspace /decisions \u2192 401' },
    });

    // Both are true at once and only one is worth telling them: signed out is
    // the fact that explains the other and the only one they can act on.
    expect(await screen.findByText(DECISION_SESSION_EXPIRED)).toBeTruthy();
    expect(screen.queryByText(DECISION_THREAD_READ_FAILED)).toBeNull();
  });

  it('says it when the QUEUE read failed, even though the server read was fine', async () => {
    agentMock.mockResolvedValue(
      detail({
        decisions: { status: 'ok' },
        thread: [
          { kind: 'user', id: 't1', text: 'what is on today' },
          { kind: 'approval', id: 'decision-d1', decisionId: 'd1' },
        ],
      }),
    );

    // The rows those pointers name never arrived, so the card renders nothing.
    // Without the notice this thread reads exactly like a settled one — the
    // client-side half of the same lie, and the half the shell used to cause
    // by passing the queue's rows down here without its error.
    renderView({
      decisions: [],
      decisionsError: { kind: 'failed', detail: 'workspace /decisions → 503' },
    });

    expect(await screen.findByText(DECISION_THREAD_READ_FAILED)).toBeTruthy();
  });
});

/*
  TASK-350 — the hop from the stream to the grant queue.

  `streamReply` forwarding the frame (covered in
  `lib/__tests__/workspace-api-permission-frame.test.ts`) and the store holding
  it (covered in `__tests__/workspace-grant-store.test.ts`) are each useless
  without this: the handler that carries one to the other, and records WHICH
  conversation the grant came from. Deleting it left every other test green.
*/
describe('an agent that asks for a capability mid-turn', () => {
  it('puts the grant in the queue, tagged with the conversation it came from', async () => {
    workspaceGrantActions.resetForTest();
    agentMock.mockResolvedValue(detail());
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(
      async (
        _reqId: string,
        h: { onPermissionRequest?: (r: PermissionRequest) => void },
      ) => {
        h.onPermissionRequest?.({
          kind: 'host',
          host: 'example.org',
          sessionId: 'sess-1',
        });
      },
    );

    renderView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'fetch the roof quote' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    await waitFor(() =>
      expect(getWorkspaceGrantSnapshot().grants).toHaveLength(1),
    );
    const [grant] = getWorkspaceGrantSnapshot().grants;
    expect(grant?.key).toBe('host:example.org');
    // The conversation is the part the row cannot work out for itself: Today
    // can hold grants from several agents, so it has to be recorded here, by
    // the only code that knows which turn the frame arrived on.
    expect(grant?.conversationId).toBe('c-now');
  });

  it('does not treat the ask as the turn failing', async () => {
    // The wall parks the turn; it does not end it. A grant that surfaced the
    // "that reply didn't finish" banner would be telling the person the
    // opposite of what happened, right as they are deciding whether to trust it.
    workspaceGrantActions.resetForTest();
    agentMock.mockResolvedValue(detail());
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(
      async (
        _reqId: string,
        h: { onPermissionRequest?: (r: PermissionRequest) => void },
      ) => {
        h.onPermissionRequest?.({
          kind: 'host',
          host: 'example.org',
          sessionId: 'sess-1',
        });
      },
    );

    renderView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'fetch the roof quote' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    await waitFor(() =>
      expect(getWorkspaceGrantSnapshot().grants).toHaveLength(1),
    );
    expect(screen.queryByText(/didn’t finish/)).toBeNull();
  });
});

/*
  TASK-350 review — the pending-reply path must tag its grant with a real
  conversation.

  This is the race that made `GRANT_NO_CONVERSATION` reachable. The home
  composer sends, the shell navigates to the agent, and `AgentView` streams the
  reply BEFORE its own `load()` resolves. A `permissionRequest` arriving in that
  window used to be stored with `conversationId: null` — and a grant with no
  conversation cannot be answered at all, because the decision route requires
  one. The composer knew the id the whole time; the shell was dropping it.
*/
describe('a grant raised on a pending reply', () => {
  it('is tagged with the conversation the send created, not null', async () => {
    workspaceGrantActions.resetForTest();
    // `agent()` never resolves: this pins the state BEFORE the view's own read
    // lands, which is the only window the bug lived in.
    agentMock.mockImplementation(() => new Promise(() => {}));
    streamMock.mockImplementation(
      async (
        _reqId: string,
        h: { onPermissionRequest?: (r: PermissionRequest) => void },
      ) => {
        h.onPermissionRequest?.({
          kind: 'connector',
          connectorId: 'linear',
          name: 'Linear',
          needs: 'nothing',
        });
      },
    );

    renderView({
      pendingReply: {
        reqId: 'r-1',
        text: 'go',
        conversationId: 'c-from-send',
        attachments: [],
      },
    });

    await waitFor(() =>
      expect(getWorkspaceGrantSnapshot().grants).toHaveLength(1),
    );
    expect(getWorkspaceGrantSnapshot().grants[0]?.conversationId).toBe(
      'c-from-send',
    );
  });
});


/*
  TASK-353 — the whole path, end to end on this surface: a file picked in the
  thread composer reaches `sendMessage` as an attachment id.

  Every piece below the UI shipped before the UI did, so this case could not be
  written until now: there was no picker to drive. It is the one assertion that
  fails if any single link — picker, chip, `attachmentIds` on the composer's
  `onSend`, `AgentView`'s `send`, the `sendMessage` spread — is missing.
*/
describe('handing this agent a file', () => {
  it('sends the picked file as an attachment id on the message', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockResolvedValue(undefined as never);
    uploadMock.mockResolvedValue({
      attachmentId: 'att-1',
      sizeBytes: 1,
      mediaType: 'application/pdf',
      displayName: 'notes.pdf',
      expiresAt: '2026-01-01T00:00:00.000Z',
    });

    renderView();
    const box = await screen.findByPlaceholderText('Message Quill');

    // The picker is sr-only plumbing behind the paperclip Button, deliberately
    // out of the accessibility tree — the DOM is the honest way in.
    const picker = document.querySelector('input[type="file"]');
    expect(picker).not.toBeNull();
    fireEvent.change(picker as HTMLInputElement, {
      target: {
        files: [new File(['x'], 'notes.pdf', { type: 'application/pdf' })],
      },
    });
    await screen.findByText('Ready to send');

    fireEvent.change(box, { target: { value: 'have a look at this' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    await waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          text: 'have a look at this',
          attachmentIds: ['att-1'],
        }),
      ),
    );
  });

  /*
    RESEND MUST NOT DELIVER LESS THAN THE PERSON WROTE.

    The thread composer hands the message over and clears its chips in the same
    breath — `onSend` returns `void`, so it never learns whether the POST
    landed. After a 503 the only surviving record that a file was part of this
    message is `AgentView`'s own `sent`. Before this was carried there, Resend
    re-posted the text alone: the agent got "have a look at this" and no file,
    nobody was told, and the chip that might have hinted at it was already gone.
    That is the exact failure this card exists to prevent, on the error path.

    Against the unfixed code the second call carries no `attachmentIds` at all,
    so this fails on the assertion rather than on a wrong value.
  */
  it('resends the file with the words after a failed send', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockRejectedValueOnce(
      new WorkspaceApiError('/chat/messages', 503),
    );
    uploadMock.mockResolvedValue({
      attachmentId: 'att-1',
      sizeBytes: 1,
      mediaType: 'application/pdf',
      displayName: 'notes.pdf',
      expiresAt: '2026-01-01T00:00:00.000Z',
    });

    renderView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: {
        files: [new File(['x'], 'notes.pdf', { type: 'application/pdf' })],
      },
    });
    await screen.findByText('Ready to send');
    fireEvent.change(box, { target: { value: 'have a look at this' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    // The composer has already dropped its chips, so nothing on screen is
    // holding the file any more.
    await screen.findByText(/didn’t finish/);
    expect(screen.queryByText('Ready to send')).toBeNull();

    sendMock.mockClear();
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r2' });
    streamMock.mockResolvedValue(undefined as never);
    fireEvent.click(screen.getByRole('button', { name: 'Resend' }));

    await waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          text: 'have a look at this',
          attachmentIds: ['att-1'],
        }),
      ),
    );
  });

  /*
    THE OTHER HALF OF THE SAME RULE, and the reason "always resend the ids" is
    the wrong fix. Here the POST SUCCEEDED and only the reply stream fell over,
    so `attachments:commit` has already consumed `att-1` into that turn — the
    file is in the conversation and its temp record is gone. It is already in
    a saved message, so sending it again would put it in the conversation twice
    (TASK-1063: the server would accept the id, which is why the words-only
    rule is now about not duplicating the file, not about a dead button).

    Asserted as absence, on purpose: `toHaveBeenCalledWith(objectContaining(…))`
    cannot prove a key is missing, so this reads the recorded argument and says
    the key is not there.
  */
  it('resends only the words when the file already reached the conversation', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(
      async (_reqId: string, h: { onError: (m: string) => void }) => {
        h.onError('the reply stream would not open');
      },
    );
    uploadMock.mockResolvedValue({
      attachmentId: 'att-1',
      sizeBytes: 1,
      mediaType: 'application/pdf',
      displayName: 'notes.pdf',
      expiresAt: '2026-01-01T00:00:00.000Z',
    });

    renderView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: {
        files: [new File(['x'], 'notes.pdf', { type: 'application/pdf' })],
      },
    });
    await screen.findByText('Ready to send');
    fireEvent.change(box, { target: { value: 'have a look at this' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    await screen.findByText(/didn’t finish/);
    // The first POST did carry the file — that is what spent the id.
    expect(sendMock.mock.calls[0]?.[0]).toMatchObject({
      attachmentIds: ['att-1'],
    });

    sendMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Resend' }));

    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    const resent = sendMock.mock.calls[0]?.[0];
    expect(resent?.text).toBe('have a look at this');
    expect(Object.keys(resent ?? {})).not.toContain('attachmentIds');
  });

  /*
    TASK-1063 — THE OTHER EXCEPTION. A refusal that comes before the host saved
    the person's message (`conversation:message-not-saved`, a chat:start veto)
    arrives after the POST returned 202, so `resendable` is already false. But
    nothing of the message was saved, so its file reaches the conversation only
    if Resend carries it. The server accepts the committed id again in the same
    conversation, so Resend sends the words AND the file.
  */
  it('resends the file with the words when the turn was refused before the message was saved (TASK-1063)', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(
      async (
        _reqId: string,
        h: { onError: (m: string, hints?: { messageNotSaved?: true }) => void },
      ) => {
        h.onError(ERROR_LABELS['conversation:message-not-saved']!, {
          messageNotSaved: true,
        });
      },
    );
    uploadMock.mockResolvedValue({
      attachmentId: 'att-1',
      sizeBytes: 1,
      mediaType: 'application/pdf',
      displayName: 'notes.pdf',
      expiresAt: '2026-01-01T00:00:00.000Z',
    });

    renderView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: {
        files: [new File(['x'], 'notes.pdf', { type: 'application/pdf' })],
      },
    });
    await screen.findByText('Ready to send');
    fireEvent.change(box, { target: { value: 'have a look at this' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    await screen.findByText(/didn’t reach the agent/);

    sendMock.mockClear();
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r2' });
    streamMock.mockResolvedValue(undefined as never);
    fireEvent.click(screen.getByRole('button', { name: 'Resend' }));

    await waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'c-now',
          text: 'have a look at this',
          attachmentIds: ['att-1'],
        }),
      ),
    );
  });
});

/*
  TASK-689 — THE HIDDEN KICKOFF.

  A just-created agent is woken with `KICKOFF_TEXT`, sent by the shell on the
  person's behalf. They never typed it, so the pane must not draw it — the
  agent's own greeting is what they should see first. `pendingReply.hidden` is
  how the shell says so.

  `sent` is NOT dropped for a hidden turn, only its bubble: `sent` is also what
  the failure strip reads, and a kickoff that fails must not leave the person
  looking at a silent, empty pane. What that strip offers differs, though —
  see the third case.

  VACUITY, against the code before TASK-689 (which has no `hidden` and draws
  every pending reply): cases 1, 3 and 4 FAIL — the kickoff sentence renders as
  a bubble; the strip says "Resend" and reads "Nothing you sent was lost"; the
  emptied pane says "Nothing here yet". Case 2 passes either way: it is the
  guard against over-hiding (a person's OWN first message from Today must keep
  its bubble), and was mutation-checked for that.
*/
describe('a kickoff the shell sent on the person\'s behalf (TASK-689)', () => {
  type StreamHandlers = Parameters<typeof workspaceApi.streamReply>[1];
  const EMPTY_TITLE = 'Nothing here yet';
  const hiddenKickoff = {
    reqId: 'r-kick',
    text: KICKOFF_TEXT,
    conversationId: 'c-new',
    attachments: [],
    hidden: true,
  } as const;

  it('draws no bubble for it, but still streams the agent\'s reply', async () => {
    // The mount-time read lands with NOTHING durable to show (the builder skips
    // the kickoff turn), and the greeting streams in behind it.
    agentMock.mockResolvedValue(detail({ conversationId: 'c-new', thread: [] }));
    streamMock.mockImplementation(async (_r: string, h: StreamHandlers) => {
      h.onText?.('Hey — I just came online.');
      await new Promise(() => {}); // still streaming
    });

    renderView({ pendingReply: hiddenKickoff });

    expect(await screen.findByText('Hey — I just came online.')).toBeTruthy();
    expect(screen.queryByText(KICKOFF_TEXT)).toBeNull();
    expect(screen.queryByText(EMPTY_TITLE)).toBeNull();
  });

  it('still draws a person\'s OWN first message (only a hidden one is skipped)', async () => {
    agentMock.mockResolvedValue(detail({ conversationId: 'c-new', thread: [] }));
    streamMock.mockImplementation(async (_r: string, h: StreamHandlers) => {
      h.onText?.('On it.');
      await new Promise(() => {});
    });

    renderView({
      pendingReply: {
        reqId: 'r-own',
        text: 'what is on today',
        conversationId: 'c-new',
        attachments: [],
      },
    });

    expect(await screen.findByText('what is on today')).toBeTruthy();
    expect(await screen.findByText('On it.')).toBeTruthy();
  });

  it('when the kickoff FAILS, says so and points at the composer — no Resend, no kickoff sentence', async () => {
    agentMock.mockResolvedValue(detail({ conversationId: 'c-new', thread: [] }));
    streamMock.mockImplementation(async (_r: string, h: StreamHandlers) => {
      h.onError?.('The runner went away.');
    });

    renderView({ pendingReply: hiddenKickoff });

    // A failure the person can act on: what happened, and the one next step.
    expect(await screen.findByText(/hello didn’t come through/)).toBeTruthy();
    expect(screen.getByPlaceholderText('Message Quill')).toBeTruthy();
    // RESEND WOULD BE WRONG HERE. The first kickoff may already be turn 0 in the
    // transcript; a second one would land at turn 2, where the builder (turn 0
    // only) draws it as a message the person never typed. The composer works
    // fine — the bootstrap script runs on any first message.
    expect(screen.queryByRole('button', { name: 'Resend' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();
    expect(screen.queryByText(KICKOFF_TEXT)).toBeNull();
    expect(screen.queryByText(/Nothing you sent was lost/)).toBeNull();
  });

  /*
    TASK-695. A failed kickoff leaves an EMPTY thread (the person sent nothing
    and the hello never came), so the failure strip and the "Nothing here yet —
    send something below" copy used to render together: two prompts pointing at
    the same composer, in two voices. The strip is the one with the reason, so it
    speaks alone. Dismissing it must hand the pane back to the empty copy — a
    blank pane with nothing on it would be worse than either.
  */
  it('when the kickoff FAILS, the strip speaks alone; Dismiss hands the pane back to the empty copy', async () => {
    agentMock.mockResolvedValue(detail({ conversationId: 'c-new', thread: [] }));
    streamMock.mockImplementation(async (_r: string, h: StreamHandlers) => {
      h.onError?.('The runner went away.');
    });

    renderView({ pendingReply: hiddenKickoff });

    expect(await screen.findByText(/hello didn’t come through/)).toBeTruthy();
    expect(screen.queryByText(EMPTY_TITLE)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    expect(await screen.findByText(EMPTY_TITLE)).toBeTruthy();
    expect(screen.queryByText(/hello didn’t come through/)).toBeNull();
  });

  it('never claims the pane is empty in the gap between the reply finishing and the re-read landing', async () => {
    // First read: nothing durable. Second read (the one `onDone` fires): held
    // open, so the pane is exactly as the person sees it in that gap — streamed
    // text cleared, bubble skipped, durable thread still empty.
    let releaseReread: (d: AgentDetail) => void = () => {};
    agentMock
      .mockResolvedValueOnce(detail({ conversationId: 'c-new', thread: [] }))
      .mockImplementationOnce(
        () => new Promise<AgentDetail>((resolve) => { releaseReread = resolve; }),
      );
    streamMock.mockImplementation(async (_r: string, h: StreamHandlers) => {
      h.onText?.('Hey — I just came online.');
      h.onDone?.();
    });

    renderView({ pendingReply: hiddenKickoff });

    await waitFor(() => expect(agentMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(EMPTY_TITLE)).toBeNull();

    releaseReread(
      detail({
        conversationId: 'c-new',
        thread: [{ kind: 'agent', id: 'a1', text: 'Hey — I just came online.', at: '' }],
      }),
    );
    expect(await screen.findByText('Hey — I just came online.')).toBeTruthy();
    expect(screen.queryByText(EMPTY_TITLE)).toBeNull();
  });
});

/*
  TASK-689 (T3) — A MESSAGE DRAWN TWICE WHILE ITS REPLY STREAMS.

  `AgentView` draws the person's message optimistically (`sent` → a
  `pending-user` bubble appended to the durable thread). When the durable read
  ALREADY contains that same turn — the pane re-read while the reply runs, which
  the live walk showed happening on a first message — the text rendered twice
  until the turn finished and `sent` cleared. Seen in the browser as `hi` `hi`
  for the whole wait on a new agent; the kickoff and the home composer share
  `startTurn` → `pendingReply` → `sent`, so this is not the kickoff's alone.

  The rule: the optimistic bubble stands down when the durable thread's TAIL is
  already a user message with the same text and the same number of files. The
  tail, not "anywhere": an in-flight message has no reply after it yet, so the
  tail is where its durable copy would be — while an OLDER identical message
  ("yes", answered) sits behind an agent reply and must not suppress the new one.

  VACUITY: the first case FAILS against the code before this rule (the text is
  found twice). The other two PASS either way; they are the guards against an
  over-broad rule (dedupe against any earlier message / ignore the attachment
  count) and were mutation-checked for that.
*/
describe('a first message whose committed turn is already in the re-read (TASK-689)', () => {
  type StreamHandlers = Parameters<typeof workspaceApi.streamReply>[1];
  const holdStreaming = async (_r: string, h: StreamHandlers) => {
    h.onText?.('On it.');
    await new Promise(() => {});
  };

  it('draws it once, not once for the durable turn and once for the optimistic bubble', async () => {
    agentMock.mockResolvedValue(
      detail({
        conversationId: 'c-new',
        thread: [{ kind: 'user', id: 't1', text: 'what is on today' }],
      }),
    );
    streamMock.mockImplementation(holdStreaming);

    renderView({
      pendingReply: {
        reqId: 'r-own',
        text: 'what is on today',
        conversationId: 'c-new',
        attachments: [],
      },
    });

    await screen.findByText('On it.');
    expect(screen.getAllByText('what is on today')).toHaveLength(1);
  });

  it('still draws the new message when an OLDER identical one sits behind an agent reply', async () => {
    agentMock.mockResolvedValue(
      detail({
        conversationId: 'c-now',
        thread: [
          { kind: 'user', id: 't1', text: 'yes' },
          { kind: 'agent', id: 't2', text: 'Done.', at: '2026-09-27T10:00:05.000Z' },
        ],
      }),
    );
    streamMock.mockImplementation(holdStreaming);

    renderView({
      pendingReply: {
        reqId: 'r-yes',
        text: 'yes',
        conversationId: 'c-now',
        attachments: [],
      },
    });

    await screen.findByText('On it.');
    // The old `yes` AND the new in-flight one — the person said it twice.
    expect(screen.getAllByText('yes')).toHaveLength(2);
  });

  it('still draws a DIFFERENT message under an earlier one that never got a reply', async () => {
    // The previous turn failed, so the transcript ends on the person's own
    // message. What they type next is not that message and must not be
    // swallowed as though its durable copy had landed.
    agentMock.mockResolvedValue(
      detail({
        conversationId: 'c-now',
        thread: [{ kind: 'user', id: 't1', text: 'summarise my inbox' }],
      }),
    );
    streamMock.mockImplementation(holdStreaming);

    renderView({
      pendingReply: {
        reqId: 'r-next',
        text: 'never mind, what is on today',
        conversationId: 'c-now',
        attachments: [],
      },
    });

    await screen.findByText('On it.');
    expect(screen.getByText('summarise my inbox')).toBeTruthy();
    expect(screen.getByText('never mind, what is on today')).toBeTruthy();
  });

  it('still draws it when the durable copy has the same words but the sent one carried a file', async () => {
    agentMock.mockResolvedValue(
      detail({
        conversationId: 'c-now',
        thread: [{ kind: 'user', id: 't1', text: 'notes' }],
      }),
    );
    streamMock.mockImplementation(holdStreaming);

    renderView({
      pendingReply: {
        reqId: 'r-file',
        text: 'notes',
        conversationId: 'c-now',
        attachments: [
          {
            attachmentId: 'att-1',
            displayName: 'notes.pdf',
            mediaType: 'application/pdf',
          },
        ],
      },
    });

    await screen.findByText('On it.');
    // Two bubbles that say "notes". The file chip's name splits into "notes"
    // and ".pdf" (so the extension never truncates); that stem is not a bubble.
    expect(screen.getAllByText('notes', { ignore: 'script, style, [title="notes.pdf"] *' })).toHaveLength(2);
    expect(screen.getByTitle('notes.pdf')).toBeVisible();
  });
});

describe('a reply that could not start because a connector sign-in expired (TASK-796)', () => {
  it('offers Open Connectors, which routes to the Connectors settings section', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(
      async (
        _reqId: string,
        h: { onError: (m: string, fix?: { opensConnectors: true }) => void },
      ) => {
        h.onError(
          'One of this agent’s connectors needs you to sign in again. Open Connectors, reconnect it, then retry.',
          { opensConnectors: true },
        );
      },
    );
    const onSettingsSection = vi.fn();
    renderView({ onSettingsSection });
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'check my inbox' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(await screen.findByText(/needs you to sign in again/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Connectors' }));
    expect(onSettingsSection).toHaveBeenCalledWith('connectors');
    // The strip stays, so Resend is still there once they are signed in.
    expect(screen.getByRole('button', { name: 'Resend' })).toBeTruthy();
  });

  it('an ordinary failure offers no Open Connectors', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(
      async (_reqId: string, h: { onError: (m: string) => void }) => {
        h.onError('The agent stopped unexpectedly. Retry to continue.');
      },
    );
    renderView();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'check my inbox' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    await screen.findByText(/didn’t finish/);
    expect(screen.queryByRole('button', { name: 'Open Connectors' })).toBeNull();
  });
});

/*
  TASK-802 — the two halves above are each tested alone: `streamReply` is
  proven to hand `onError` a `{ opensConnectors }` hint (workspace-api-stream-
  error.test.ts), and the strip is proven to render the button from a
  hand-fed hint (just above). Neither proves the WIRE reaches the button. This
  drives a real SSE `error` frame through the REAL `streamReply` into the
  mounted `AgentView` — only the transport (`fetch`) is faked — and clicks what
  the person would.
*/
describe('an SSE error frame, through to the Open Connectors action (TASK-802)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** One SSE response carrying exactly the frames given (the host's wire). */
  function sseResponse(frames: unknown[]): Response {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder();
        for (const f of frames) {
          controller.enqueue(enc.encode(`data: ${JSON.stringify(f)}\n\n`));
        }
        controller.close();
      },
    });
    return new Response(body, { status: 200 });
  }

  /** Send a message and let the stream answer with the frames given. */
  async function sendWithStreamedFrames(frames: unknown[], onSettingsSection = vi.fn()) {
    const real = await vi.importActual<typeof import('@/lib/workspace-api')>(
      '@/lib/workspace-api',
    );
    agentMock.mockResolvedValue(detail());
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(real.workspaceApi.streamReply);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).startsWith('/api/chat/stream/')
        ? sseResponse(frames)
        : new Response(null, { status: 404 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    renderView({ onSettingsSection });
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'check my inbox' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    return { fetchMock, onSettingsSection };
  }

  it('connector-needs-reconnect: the sentence renders and Open Connectors routes to settings', async () => {
    const { fetchMock, onSettingsSection } = await sendWithStreamedFrames([
      { reqId: 'r1', error: 'connector-needs-reconnect' },
    ]);

    expect(await screen.findByText(/needs you to sign in again/)).toBeTruthy();
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toContain('/api/chat/stream/r1');
    // The reason code is an internal identifier; it never reaches the page.
    expect(screen.queryByText(/connector-needs-reconnect/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Open Connectors' }));
    expect(onSettingsSection).toHaveBeenCalledWith('connectors');
  });

  /*
    TASK-806 — the host skips a never-signed-in connector instead of failing the
    turn, so these two codes cannot arrive live any more. Should one anyway (a
    stale build), the person reads the authored sentence, never the code — and
    the strip does NOT grow an "Open Connectors" button for a failure this
    build never produces. (A never-signed-in connector gets the chat's own
    notice, with its own button, instead.)
  */
  it('connector-needs-sign-in: still the sentence, but no longer an Open Connectors hint', async () => {
    await sendWithStreamedFrames([{ reqId: 'r1', error: 'connector-needs-sign-in' }]);

    expect(await screen.findByText(/isn’t signed in yet/)).toBeTruthy();
    expect(screen.queryByText(/connector-needs-sign-in/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Connectors' })).toBeNull();
  });

  it('provider key AND connector missing: names the AI service, with no Open Connectors hint', async () => {
    await sendWithStreamedFrames([
      { reqId: 'r1', error: 'provider-key-missing-connector-needs-sign-in' },
    ]);

    expect(await screen.findByText(/AI service it uses isn’t set up/)).toBeTruthy();
    expect(screen.queryByText(/provider-key-missing/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Connectors' })).toBeNull();
  });

  it('an ordinary error frame renders no Open Connectors', async () => {
    await sendWithStreamedFrames([{ reqId: 'r1', error: 'proxy-open-failed' }]);

    await screen.findByText(/didn’t finish/);
    expect(screen.queryByRole('button', { name: 'Open Connectors' })).toBeNull();
  });
});

/*
  TASK-806 — a connector the person has never signed in to is skipped for the
  turn, not a reason to refuse it. The chat says so, in a notice that is NOT an
  error and NEVER blocks sending, read from the agent's Connectors list.
*/
describe('the connectors-off notice in the chat (TASK-806)', () => {
  const GMAIL = connectorRow({
    id: 'gmail',
    name: 'Gmail',
    health: 'needs-sign-in',
    setup: 'sign-in',
  });
  const NOTION = connectorRow({ id: 'notion', name: 'Notion', health: 'ok' });
  const LINEAR = connectorRow({
    id: 'linear',
    name: 'Linear',
    health: 'needs-sign-in',
    setup: 'sign-in',
  });
  const SENTENCE = 'Gmail isn’t signed in yet, so it’s off for this chat.';

  it('names only the connector that is not signed in', async () => {
    agentMock.mockResolvedValue(detail());
    connectorsMock.mockResolvedValue(connectorsRead([GMAIL, NOTION]));
    renderView();

    expect(await screen.findByText(SENTENCE)).toBeTruthy();
    expect(screen.queryByText(/Notion/)).toBeNull();
    expect(connectorsMock).toHaveBeenCalledWith('a-quill');
  });

  it('is a note, not an error: no alert role, no failure copy', async () => {
    agentMock.mockResolvedValue(detail());
    connectorsMock.mockResolvedValue(connectorsRead([GMAIL]));
    renderView();

    await screen.findByText(SENTENCE);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/didn’t finish/)).toBeNull();
  });

  it('Open Connectors routes to the Connectors settings section', async () => {
    agentMock.mockResolvedValue(detail());
    connectorsMock.mockResolvedValue(connectorsRead([GMAIL]));
    const onSettingsSection = vi.fn();
    renderView({ onSettingsSection });

    await screen.findByText(SENTENCE);
    fireEvent.click(screen.getByRole('button', { name: 'Open Connectors' }));
    expect(onSettingsSection).toHaveBeenCalledWith('connectors');
  });

  it('Dismiss hides it', async () => {
    agentMock.mockResolvedValue(detail());
    connectorsMock.mockResolvedValue(connectorsRead([GMAIL]));
    renderView();

    await screen.findByText(SENTENCE);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it('shows nothing when every connector is signed in', async () => {
    agentMock.mockResolvedValue(detail());
    connectorsMock.mockResolvedValue(connectorsRead([NOTION]));
    renderView();

    await screen.findByPlaceholderText('Message Quill');
    await waitFor(() => expect(connectorsMock).toHaveBeenCalled());
    expect(screen.queryByText(/signed in yet/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Connectors' })).toBeNull();
  });

  it('shows nothing, and no error, when the connectors read fails', async () => {
    agentMock.mockResolvedValue(detail());
    connectorsMock.mockRejectedValue(new WorkspaceApiError('/x', 500));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    renderView();

    await screen.findByPlaceholderText('Message Quill');
    await waitFor(() => expect(connectorsMock).toHaveBeenCalled());
    expect(screen.queryByText(/signed in yet/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Connectors' })).toBeNull();
  });

  it('never blocks sending: the composer stays enabled while the notice shows, and a send goes out', async () => {
    agentMock.mockResolvedValue(detail());
    connectorsMock.mockResolvedValue(connectorsRead([GMAIL]));
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(async () => undefined);
    renderView();

    await screen.findByText(SENTENCE);
    const box = await screen.findByPlaceholderText('Message Quill');
    expect((box as HTMLTextAreaElement).disabled).toBe(false);
    fireEvent.change(box, { target: { value: 'check my inbox' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    await waitFor(() => expect(sendMock).toHaveBeenCalled());
  });

  it('stays up over an older chat, which can be sent from too', async () => {
    withPast();
    connectorsMock.mockResolvedValue(connectorsRead([GMAIL]));
    renderView();

    await screen.findByText(SENTENCE);
    fireEvent.click(await screen.findByRole('button', { name: 'March' }));
    await screen.findByText('the March question');
    expect(screen.getByText(SENTENCE)).toBeTruthy();
  });

  it('reads the list again when a reply finishes, so a sign-in made meanwhile clears it', async () => {
    agentMock.mockResolvedValue(detail());
    connectorsMock.mockResolvedValue(connectorsRead([GMAIL]));
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(
      async (_reqId: string, h: { onDone: () => void }) => {
        // They signed in (in another tab) while the reply ran.
        connectorsMock.mockResolvedValue(connectorsRead([]));
        h.onDone();
      },
    );
    renderView();

    await screen.findByText(SENTENCE);
    const before = connectorsMock.mock.calls.length;
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'hello' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    await waitFor(() => expect(screen.queryByText(SENTENCE)).toBeNull());
    expect(connectorsMock.mock.calls.length).toBeGreaterThan(before);
  });

  it('reads the list again when a reply fails, too', async () => {
    agentMock.mockResolvedValue(detail());
    connectorsMock.mockResolvedValue(connectorsRead([]));
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(
      async (_reqId: string, h: { onError: (m: string) => void }) => {
        connectorsMock.mockResolvedValue(connectorsRead([GMAIL]));
        h.onError('The agent stopped unexpectedly. Retry to continue.');
      },
    );
    renderView();

    await waitFor(() => expect(connectorsMock).toHaveBeenCalled());
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'hello' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(await screen.findByText(SENTENCE)).toBeTruthy();
  });

  it('reads the list again when the person comes back from Connectors settings', async () => {
    agentMock.mockResolvedValue(detail());
    connectorsMock.mockResolvedValue(connectorsRead([GMAIL]));
    const props = {
      agentId: 'a-quill',
      onTab: vi.fn(),
      decisions: [],
      threadGrants: [],
      onGrantResolved: vi.fn(),
      onGranted: vi.fn(async () => true),
      onApprove: vi.fn(),
      onDismiss: vi.fn(),
      onUndo: vi.fn(),
      activity: [],
      agents: [quill],
      onBack: vi.fn(),
      decisionsError: null,
      version: 0,
      onChanged: vi.fn(),
    };
    const view = render(<AgentView {...props} tab="chat" settingsSection="connectors" onSettingsSection={vi.fn()} />);
    await waitFor(() => expect(connectorsMock).toHaveBeenCalled());

    // They sign in in Connectors settings, then go back to the chat.
    connectorsMock.mockResolvedValue(connectorsRead([]));
    view.rerender(<AgentView {...props} tab="chat" />);

    await waitFor(() => expect(screen.queryByText(SENTENCE)).toBeNull());
  });

  it('comes back for a different set after a dismissal', async () => {
    agentMock.mockResolvedValue(detail());
    connectorsMock.mockResolvedValue(connectorsRead([GMAIL]));
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(
      async (_reqId: string, h: { onDone: () => void }) => {
        connectorsMock.mockResolvedValue(connectorsRead([GMAIL, LINEAR]));
        h.onDone();
      },
    );
    renderView();

    await screen.findByText(SENTENCE);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'hello' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(
      await screen.findByText(
        'Gmail and Linear aren’t signed in yet, so they’re off for this chat.',
      ),
    ).toBeTruthy();
  });
});

/*
  TASK-1017 — a file chip checks whether its file still exists when it appears
  and again when a turn LANDS: the durable re-read, not every streaming step.
  Keyed on the whole thread's length, the check fired as the person's bubble
  went up, as the reply's first text arrived, and again at the re-read.
*/
describe('file chip status checks', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('checks once on mount and once when the turn lands, not while it streams', async () => {
    const agentFile = {
      attachmentId: null, agentFilePath: 'plan.pdf', displayName: 'plan.pdf', mediaType: 'application/pdf', sizeBytes: 10,
    };
    const statusChecks = vi.fn(async (url: string): Promise<Response> => {
      if (!url.includes('/status/user-files/')) throw new Error(`unexpected fetch ${url}`);
      return new Response(JSON.stringify({ available: true }), { headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', statusChecks);
    const reply = { kind: 'agent' as const, id: 't1', text: 'Here is the plan.', at: '', attachments: [agentFile] };
    agentMock
      .mockResolvedValueOnce(detail({ thread: [reply] }))
      .mockResolvedValue(detail({
        thread: [reply, { kind: 'user', id: 'u2', text: 'Delete it.' }, { kind: 'agent', id: 't2', text: 'Deleted.', at: '' }],
      }));
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' } as never);
    let handlers: Parameters<typeof workspaceApi.streamReply>[1] | null = null;
    let finish: () => void = () => {};
    streamMock.mockImplementation(async (_reqId, h) => {
      handlers = h;
      await new Promise<void>((resolve) => { finish = resolve; });
    });

    renderView();
    await waitFor(() => expect(statusChecks).toHaveBeenCalledOnce());

    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'Delete it.' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(handlers).not.toBeNull());
    await act(async () => { handlers!.onText('Deleting'); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    // The bubble and the streaming reply are not a turn that landed.
    expect(statusChecks).toHaveBeenCalledOnce();

    await act(async () => { handlers!.onDone(); finish(); });
    expect(await screen.findByText('Deleted.')).toBeTruthy();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(statusChecks).toHaveBeenCalledTimes(2);
  });

  /*
    The re-read can come back the SAME length: it drops answered approval cards
    the decision queue has let go of while it adds the new turn's messages. Two
    approval cards answered, then "Delete it." (two new messages) is k = m.
    The check must still run, because a turn landed.
  */
  it('rechecks after a landed turn even when the re-read keeps the thread length', async () => {
    const agentFile = {
      attachmentId: null, agentFilePath: 'plan.pdf', displayName: 'plan.pdf', mediaType: 'application/pdf', sizeBytes: 10,
    };
    const statusChecks = vi.fn(async (url: string): Promise<Response> => {
      if (!url.includes('/status/user-files/')) throw new Error(`unexpected fetch ${url}`);
      return new Response(JSON.stringify({ available: true }), { headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', statusChecks);
    const reply = { kind: 'agent' as const, id: 't1', text: 'Here is the plan.', at: '', attachments: [agentFile] };
    agentMock
      .mockResolvedValueOnce(detail({
        thread: [reply, { kind: 'agent', id: 'a1', text: 'Earlier note one.', at: '' }, { kind: 'agent', id: 'a2', text: 'Earlier note two.', at: '' }],
      }))
      .mockResolvedValue(detail({
        thread: [reply, { kind: 'user', id: 'u2', text: 'Delete it.' }, { kind: 'agent', id: 't2', text: 'Deleted.', at: '' }],
      }));
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' } as never);
    let handlers: Parameters<typeof workspaceApi.streamReply>[1] | null = null;
    let finish: () => void = () => {};
    streamMock.mockImplementation(async (_reqId, h) => {
      handlers = h;
      await new Promise<void>((resolve) => { finish = resolve; });
    });

    renderView();
    await waitFor(() => expect(statusChecks).toHaveBeenCalledOnce());

    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'Delete it.' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(handlers).not.toBeNull());
    await act(async () => { handlers!.onDone(); finish(); });
    expect(await screen.findByText('Deleted.')).toBeTruthy();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(statusChecks).toHaveBeenCalledTimes(2);
  });

  it('rechecks when a turn fails, without re-reading the thread', async () => {
    const agentFile = {
      attachmentId: null, agentFilePath: 'plan.pdf', displayName: 'plan.pdf', mediaType: 'application/pdf', sizeBytes: 10,
    };
    // Still there when the chip mounts; gone by the time the failed turn ends.
    const statusChecks = vi.fn(async (url: string): Promise<Response> => {
      if (!url.includes('/status/user-files/')) throw new Error(`unexpected fetch ${url}`);
      return statusChecks.mock.calls.length === 1
        ? new Response(JSON.stringify({ available: true }), { headers: { 'content-type': 'application/json' } })
        : new Response(JSON.stringify({ error: 'file-not-found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', statusChecks);
    const reply = { kind: 'agent' as const, id: 't1', text: 'Here is the plan.', at: '', attachments: [agentFile] };
    agentMock.mockResolvedValue(detail({ thread: [reply] }));
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' } as never);
    let handlers: Parameters<typeof workspaceApi.streamReply>[1] | null = null;
    let finish: () => void = () => {};
    streamMock.mockImplementation(async (_reqId, h) => {
      handlers = h;
      await new Promise<void>((resolve) => { finish = resolve; });
    });

    renderView();
    await waitFor(() => expect(statusChecks).toHaveBeenCalledOnce());
    const reads = agentMock.mock.calls.length;

    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'Delete it.' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(handlers).not.toBeNull());
    await act(async () => { handlers!.onError('The runner went away.'); finish(); });

    await waitFor(() => expect(statusChecks).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('No longer available')).toBeTruthy();
    // A failed turn re-reads nothing: the recheck came from the turn ending.
    expect(agentMock.mock.calls.length).toBe(reads);
  });
});

describe('AgentView — the sidebar chat list (chats moved out of the rail)', () => {
  const PAST = { id: 'c-old', title: 'March', lastActivityAt: TEN_DAYS_AGO };

  function renderBare(over: Partial<ComponentProps<typeof AgentView>> = {}) {
    // The bare view, no stand-in: these tests are about the props themselves.
    const props = viewProps(over);
    const r = render(<AgentView {...props} />);
    return { ...r, rerenderWith: (more: Partial<ComponentProps<typeof AgentView>>) =>
      r.rerender(<AgentView {...props} {...more} />) };
  }

  it('publishes the chats it holds once the detail loads, the latest one by its title', async () => {
    agentMock.mockResolvedValue(
      detail({
        past: [PAST],
        latest: { id: 'c-now', title: 'Today’s plan', lastActivityAt: TEN_DAYS_AGO },
      }),
    );
    const onChats = vi.fn();
    renderBare({ onChats });
    await waitFor(() =>
      expect(onChats).toHaveBeenLastCalledWith({
        agentId: 'a-quill',
        chats: [{ id: 'c-now', title: 'Today’s plan', lastActivityAt: TEN_DAYS_AGO }, PAST],
        openId: 'c-now',
      }),
    );
  });

  it('re-publishes the open row when a command opens an older chat, and clears on unmount', async () => {
    withPast();
    const onChats = vi.fn();
    const onChatCommandConsumed = vi.fn();
    const view = renderBare({ onChats, onChatCommandConsumed });
    await screen.findByText('what is on today');
    view.rerenderWith({
      onChats,
      onChatCommandConsumed,
      chatCommand: { nonce: 1, agentId: 'a-quill', kind: 'open', conversationId: 'c-old' },
    });
    await waitFor(() =>
      expect(onChats).toHaveBeenLastCalledWith(expect.objectContaining({ openId: 'c-old' })),
    );
    expect(await screen.findByText('the March question')).toBeTruthy();
    expect(onChatCommandConsumed).toHaveBeenCalledWith(1);
    view.unmount();
    expect(onChats).toHaveBeenLastCalledWith(null);
  });

  it('a "new" command empties the pane without reading or creating anything, and is consumed once', async () => {
    agentMock.mockImplementation(async (_id: string, conversationId?: string) =>
      conversationId === 'c-old'
        ? detail({ conversationId: 'c-old', thread: [{ kind: 'user', id: 'o1', text: 'the March question' }] })
        : detail({ past: [PAST] }),
    );
    const onChats = vi.fn();
    const onChatCommandConsumed = vi.fn();
    const view = renderBare({ onChats, onChatCommandConsumed });
    await screen.findByText('what is on today');
    view.rerenderWith({
      onChats,
      onChatCommandConsumed,
      chatCommand: { nonce: 1, agentId: 'a-quill', kind: 'open', conversationId: 'c-old' },
    });
    await screen.findByText('the March question');
    const reads = agentMock.mock.calls.length;

    const fresh = { nonce: 2, agentId: 'a-quill', kind: 'new' } as const;
    view.rerenderWith({ onChats, onChatCommandConsumed, chatCommand: fresh });
    await waitFor(() => expect(screen.queryByText('the March question')).toBeNull());
    expect(screen.queryByText('what is on today')).toBeNull();
    expect(screen.getByPlaceholderText('Message Quill')).toBeTruthy();
    // Nothing on screen is a chat yet, so no row is open.
    await waitFor(() =>
      expect(onChats).toHaveBeenLastCalledWith(expect.objectContaining({ openId: null })),
    );
    // Re-rendered with the same request still in hand: consumed once.
    view.rerenderWith({ onChats, onChatCommandConsumed, chatCommand: fresh });
    expect(onChatCommandConsumed.mock.calls.filter(([n]) => n === 2)).toHaveLength(1);
    expect(agentMock.mock.calls.length).toBe(reads);
  });

  it('a re-read keeps the new chat empty until its first message is sent', async () => {
    agentMock.mockResolvedValue(detail({ past: [PAST] }));
    const view = renderBare({});
    await screen.findByText('what is on today');
    view.rerenderWith({ chatCommand: { nonce: 1, agentId: 'a-quill', kind: 'new' } });
    await waitFor(() => expect(screen.queryByText('what is on today')).toBeNull());
    // Something elsewhere bumps `version` (an approval, a rename): the agent
    // is re-read, and the empty chat stays empty.
    view.rerenderWith({ chatCommand: null, version: 1 });
    await waitFor(() => expect(agentMock.mock.calls.at(-1)).toEqual(['a-quill']));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('what is on today')).toBeNull();
  });

  it('the first message from a new chat creates it, and the view reads it straight away', async () => {
    agentMock.mockImplementation(async (_id: string, conversationId?: string) =>
      conversationId === 'c-new'
        ? detail({ conversationId: 'c-new', thread: [{ kind: 'user', id: 'x1', text: 'Plan the offsite' }] })
        : detail({ past: [PAST] }),
    );
    sendMock.mockResolvedValue({ conversationId: 'c-new', reqId: 'r1' });
    streamMock.mockImplementation(() => new Promise(() => {}));
    const view = renderBare({});
    await screen.findByText('what is on today');
    view.rerenderWith({ chatCommand: { nonce: 1, agentId: 'a-quill', kind: 'new' } });
    await waitFor(() => expect(screen.queryByText('what is on today')).toBeNull());

    const box = screen.getByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'Plan the offsite' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    await waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ conversationId: null })),
    );
    // Read while the reply is still running, so the sidebar can list it.
    await waitFor(() => expect(agentMock).toHaveBeenCalledWith('a-quill', 'c-new'));
  });

  /*
    Review of the "carry on any chat" change: the in-flight reply belonged to
    no chat in particular, so a reply that failed part-way in one chat was
    drawn under the next chat opened.
  */
  it('never draws a reply that failed part-way in one chat under another chat', async () => {
    withPast();
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(
      async (_reqId: string, h: { onText: (t: string) => void; onError: (m: string) => void }) => {
        h.onText('PARTIAL reply text');
        h.onError('the stream dropped');
      },
    );
    const onChatCommandConsumed = vi.fn();
    const view = renderBare({ onChatCommandConsumed });
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'go' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByText(/PARTIAL reply text/)).toBeTruthy();

    view.rerenderWith({
      onChatCommandConsumed,
      chatCommand: { nonce: 1, agentId: 'a-quill', kind: 'open', conversationId: 'c-old' },
    });
    await screen.findByText('the March question');
    expect(screen.queryByText(/PARTIAL reply text/)).toBeNull();
  });

  it('keeps a reply still streaming in its own chat when a new chat opens over it', async () => {
    agentMock.mockResolvedValue(detail({ past: [PAST] }));
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(async (_reqId: string, h: { onText: (t: string) => void }) => {
      h.onText('STILL STREAMING');
      await new Promise(() => {});
    });
    const view = renderBare({});
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'go' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByText(/STILL STREAMING/)).toBeTruthy();

    view.rerenderWith({ chatCommand: { nonce: 1, agentId: 'a-quill', kind: 'new' } });
    await waitFor(() => expect(screen.queryByText('what is on today')).toBeNull());
    expect(screen.queryByText(/STILL STREAMING/)).toBeNull();
    expect(screen.queryByText('Thinking…')).toBeNull();
  });

  /*
    Leaving a chat mid-reply: the turn carries on on the server, this view
    stops listening, and opening that chat again reattaches to the turn.
  */
  it('leaving a chat mid-reply stops listening; the new chat is free to use', async () => {
    agentMock.mockResolvedValue(detail({ past: [PAST] }));
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    let signal!: AbortSignal;
    streamMock.mockImplementationOnce(
      async (_reqId: string, h: { onText: (t: string) => void; signal?: AbortSignal }) => {
        signal = h.signal as AbortSignal;
        h.onText('STILL STREAMING');
        await new Promise(() => {});
      },
    );
    const view = renderBare({});
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'go' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByText(/STILL STREAMING/)).toBeTruthy();

    view.rerenderWith({ chatCommand: { nonce: 1, agentId: 'a-quill', kind: 'new' } });
    await waitFor(() => expect(screen.queryByText('what is on today')).toBeNull());
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole('button', { name: /stop/i })).toBeNull();

    // The new chat takes a message straight away.
    sendMock.mockResolvedValue({ conversationId: 'c-new', reqId: 'r2' });
    streamMock.mockImplementation(() => new Promise(() => {}));
    const box2 = screen.getByPlaceholderText('Message Quill');
    fireEvent.change(box2, { target: { value: 'second' } });
    fireEvent.keyDown(box2, { key: 'Enter' });
    await waitFor(() =>
      expect(sendMock).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: null, text: 'second' })),
    );
  });

  it('a frame already on its way when the chat was left never lands in the next one', async () => {
    agentMock.mockResolvedValue(detail({ past: [PAST] }));
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    let late!: (t: string) => void;
    streamMock.mockImplementation(async (_reqId: string, h: { onText: (t: string) => void }) => {
      late = h.onText;
      await new Promise(() => {});
    });
    const view = renderBare({});
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'go' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(streamMock).toHaveBeenCalledTimes(1));

    view.rerenderWith({ chatCommand: { nonce: 1, agentId: 'a-quill', kind: 'new' } });
    await waitFor(() => expect(screen.queryByText('what is on today')).toBeNull());
    act(() => late('LATE FRAME'));
    expect(screen.queryByText(/LATE FRAME/)).toBeNull();
  });

  it('opening a chat left mid-reply picks the reply back up', async () => {
    let turnLive = true;
    agentMock.mockImplementation(async (_id: string, conversationId?: string) =>
      conversationId === 'c-old'
        ? detail({ conversationId: 'c-old', thread: [{ kind: 'user', id: 'o1', text: 'the March question' }] })
        : detail({ past: [PAST], ...(turnLive ? { liveReqId: 'r1' } : {}) }),
    );
    sendMock.mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    streamMock.mockImplementation(() => new Promise(() => {}));
    const view = renderBare({});
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'go' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(streamMock).toHaveBeenCalledWith('r1', expect.anything()));
    const before = streamMock.mock.calls.length;

    view.rerenderWith({ chatCommand: { nonce: 1, agentId: 'a-quill', kind: 'open', conversationId: 'c-old' } });
    await screen.findByText('the March question');
    view.rerenderWith({ chatCommand: { nonce: 2, agentId: 'a-quill', kind: 'open', conversationId: 'c-now' } });
    await screen.findByText('what is on today');
    await waitFor(() => expect(streamMock.mock.calls.length).toBe(before + 1));
    expect(streamMock.mock.calls.at(-1)).toEqual(['r1', expect.objectContaining({ resume: true })]);
    turnLive = false;
  });

  it('a send that was still posting when New chat was pressed does not pull the view back', async () => {
    agentMock.mockResolvedValue(detail({ past: [PAST] }));
    let land!: (v: { conversationId: string; reqId: string }) => void;
    sendMock.mockReturnValueOnce(new Promise((r) => { land = r; }));
    streamMock.mockImplementation(() => new Promise(() => {}));
    const onChats = vi.fn();
    const view = renderBare({ onChats });
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'first' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));

    // New chat while the message is still posting.
    view.rerenderWith({ onChats, chatCommand: { nonce: 1, agentId: 'a-quill', kind: 'new' } });
    await waitFor(() => expect(screen.queryByText('what is on today')).toBeNull());
    const reads = agentMock.mock.calls.length;
    await act(async () => land({ conversationId: 'c-now', reqId: 'r1' }));

    // Still the empty new chat: the old send's chat is not adopted or read.
    expect(screen.queryByText('what is on today')).toBeNull();
    expect(screen.queryByText('first')).toBeNull();
    expect(agentMock.mock.calls.length).toBe(reads);
    expect(streamMock).not.toHaveBeenCalled();
    sendMock.mockResolvedValue({ conversationId: 'c-new', reqId: 'r2' });
    const box2 = screen.getByPlaceholderText('Message Quill');
    fireEvent.change(box2, { target: { value: 'second' } });
    fireEvent.keyDown(box2, { key: 'Enter' });
    await waitFor(() =>
      expect(sendMock).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: null })),
    );
  });

  /*
    A re-read that was already out when the first message of a new chat
    created it must not land on top: it is an answer about "the latest chat"
    from before this one existed, and applying it would point the next
    message at that older chat.
  */
  it('a re-read issued before the first send cannot put the old chat back', async () => {
    agentMock.mockImplementation(async (_id: string, conversationId?: string) =>
      conversationId === 'c-new'
        ? detail({ conversationId: 'c-new', thread: [{ kind: 'user', id: 'x1', text: 'Plan the offsite' }] })
        : detail({ past: [PAST] }),
    );
    const view = renderBare({});
    await screen.findByText('what is on today');
    view.rerenderWith({ chatCommand: { nonce: 1, agentId: 'a-quill', kind: 'new' } });
    await waitFor(() => expect(screen.queryByText('what is on today')).toBeNull());

    // A version bump starts a read that is held…
    let release!: (d: AgentDetail) => void;
    agentMock.mockImplementationOnce(() => new Promise<AgentDetail>((r) => { release = r; }));
    view.rerenderWith({ chatCommand: null, version: 1 });
    await waitFor(() => expect(release).toBeDefined());

    // …the first message creates c-new and its own read lands…
    sendMock.mockResolvedValue({ conversationId: 'c-new', reqId: 'r1' });
    streamMock.mockImplementation(() => new Promise(() => {}));
    const box = screen.getByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'Plan the offsite' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(agentMock).toHaveBeenCalledWith('a-quill', 'c-new'));

    // …and only then does the stale "latest chat" answer arrive.
    await act(async () => release(detail({ past: [PAST] })));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('what is on today')).toBeNull();
    expect(screen.getAllByText('Plan the offsite').length).toBeGreaterThan(0);
  });

  it('opening the chat already on screen keeps a failed send’s Resend', async () => {
    agentMock.mockResolvedValue(detail({ past: [PAST] }));
    sendMock.mockRejectedValueOnce(new WorkspaceApiError('/chat/messages', 503));
    const onChatCommandConsumed = vi.fn();
    const view = renderBare({ onChatCommandConsumed });
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'try this' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByRole('button', { name: 'Resend' })).toBeTruthy();

    view.rerenderWith({
      onChatCommandConsumed,
      chatCommand: { nonce: 1, agentId: 'a-quill', kind: 'open', conversationId: 'c-now' },
    });
    await waitFor(() => expect(onChatCommandConsumed).toHaveBeenCalledWith(1));
    expect(screen.getByRole('button', { name: 'Resend' })).toBeTruthy();
  });

  it('ignores a command addressed to another agent', async () => {
    withPast();
    const onChatCommandConsumed = vi.fn();
    const view = renderBare({ onChatCommandConsumed });
    await screen.findByText('what is on today');
    view.rerenderWith({
      onChatCommandConsumed,
      chatCommand: { nonce: 1, agentId: 'a-other', kind: 'open', conversationId: 'c-old' },
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(onChatCommandConsumed).not.toHaveBeenCalled();
    expect(screen.queryByText('the March question')).toBeNull();
    expect(agentMock.mock.calls.some(([, c]) => c === 'c-old')).toBe(false);
  });
});

/*
  TASK-1093 — a Slack DM thread is listed in the web app (it is the person's
  own conversation with their agent), but its turns belong to Slack and the
  send route refuses it (`409 conversation-read-only`). It used to show a live
  composer, and every message sent from it came back as "We could not find
  that. It may have been deleted." So the page says where to reply instead,
  and a refusal that still gets through says what it is.
*/
describe('a Slack DM thread', () => {
  function renderPlain(over: Partial<ComponentProps<typeof AgentView>> = {}) {
    const props = viewProps(over);
    const r = render(<AgentView {...props} />);
    return { ...r, rerenderWith: (more: Partial<ComponentProps<typeof AgentView>>) =>
      r.rerender(<AgentView {...props} {...more} />) };
  }

  it('shows "reply in Slack" where the composer would be, and no composer', async () => {
    agentMock.mockResolvedValue(detail({ origin: 'slack' }));
    renderPlain();
    await screen.findByText('what is on today');

    const said = await screen.findByText(CONVERSATION_IN_SLACK);
    // A note, not an alarm: nothing went wrong.
    expect(said.closest('[role="note"]')).not.toBeNull();
    expect(screen.queryByPlaceholderText('Message Quill')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(CONVERSATION_IN_SLACK).toBe('This conversation is in Slack. Reply there.');
  });

  it('keeps the composer for a conversation that started here', async () => {
    agentMock.mockResolvedValue(detail({ origin: 'web' }));
    renderPlain();
    expect(await screen.findByPlaceholderText('Message Quill')).toBeTruthy();
    expect(screen.queryByText(CONVERSATION_IN_SLACK)).toBeNull();
  });

  it('"New chat" from a Slack thread brings the composer back', async () => {
    agentMock.mockResolvedValue(detail({ origin: 'slack' }));
    const view = renderPlain();
    await screen.findByText(CONVERSATION_IN_SLACK);

    view.rerenderWith({ chatCommand: { nonce: 1, agentId: 'a-quill', kind: 'new' } });
    expect(await screen.findByPlaceholderText('Message Quill')).toBeTruthy();
    expect(screen.queryByText(CONVERSATION_IN_SLACK)).toBeNull();
  });

  /*
    The workspace opens an agent on its newest chat, so someone who talks to
    their agent mostly in Slack lands on a read-only Slack thread on every
    visit. The way out is right in the note — the same New chat the sidebar
    offers — rather than a trip to the sidebar they may not have open.
  */
  it('"New chat" inside the note starts an empty chat here, with a composer', async () => {
    agentMock.mockResolvedValue(detail({ origin: 'slack' }));
    renderPlain();
    const said = await screen.findByText(CONVERSATION_IN_SLACK);
    const note = said.closest('[role="note"]') as HTMLElement;
    const fresh = within(note).getByRole('button', { name: 'New chat' });

    fireEvent.click(fresh);
    const box = await screen.findByPlaceholderText('Message Quill');
    expect(screen.queryByText(CONVERSATION_IN_SLACK)).toBeNull();
    // The Slack thread is left behind, not written to.
    expect(screen.queryByText('what is on today')).toBeNull();

    sendMock.mockResolvedValueOnce({ conversationId: 'c-fresh', reqId: 'r9' });
    streamMock.mockImplementation(() => new Promise(() => {}));
    fireEvent.change(box, { target: { value: 'hello from the browser' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    expect(sendMock.mock.calls[0]?.[0]).toMatchObject({ conversationId: null });
  });

  it('a send refused as read-only says so: never "deleted", and no Resend', async () => {
    // A page that still offers a composer (an older host named no origin).
    agentMock.mockResolvedValue(detail());
    sendMock.mockRejectedValueOnce(new ConversationReadOnlyError('/api/chat/messages'));
    renderPlain();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'answering from the browser' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(await screen.findByText(CONVERSATION_READ_ONLY)).toBeTruthy();
    expect(screen.queryByText(/deleted|no longer available|didn’t finish/)).toBeNull();
    // Resend would only be refused again.
    expect(screen.queryByRole('button', { name: 'Resend' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/409|conversation-read-only|→/);
  });

  /*
    The refusal is about THAT conversation, and the composer is still aimed at
    it. Left aimed there, every next message is refused the same way — the
    composer becomes a control that cannot work. So the next send starts a
    fresh chat, which is what the copy tells them to do.
  */
  it('after a read-only refusal, the next message starts a fresh chat instead of hitting the same wall', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockRejectedValueOnce(new ConversationReadOnlyError('/api/chat/messages'));
    renderPlain();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'answering from the browser' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await screen.findByText(CONVERSATION_READ_ONLY);
    expect(sendMock.mock.calls[0]?.[0]).toMatchObject({ conversationId: 'c-now' });

    sendMock.mockResolvedValueOnce({ conversationId: 'c-fresh', reqId: 'r2' });
    streamMock.mockImplementation(() => new Promise(() => {}));
    fireEvent.change(box, { target: { value: 'trying again' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    expect(sendMock.mock.calls[1]?.[0]).toMatchObject({ conversationId: null, text: 'trying again' });
  });

  /*
    A re-read lands between the refusal and the next message — a turn ending
    elsewhere, the shell's version bump. It reads the conversation on screen
    and re-aims the composer at whatever it read, so an intent kept only by
    clearing the conversation id was quietly undone, and the next message hit
    the same wall again. The intent holds until a send goes out.
  */
  it('a re-read after a read-only refusal does not re-aim the next message at the same wall', async () => {
    agentMock.mockResolvedValue(detail());
    sendMock.mockRejectedValueOnce(new ConversationReadOnlyError('/api/chat/messages'));
    const view = renderPlain();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'answering from the browser' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await screen.findByText(CONVERSATION_READ_ONLY);

    const readsBefore = agentMock.mock.calls.length;
    view.rerenderWith({ version: 1 });
    await waitFor(() => expect(agentMock.mock.calls.length).toBeGreaterThan(readsBefore));
    // The refused thread is still what is on screen: the re-read did not snap
    // the pane to some other chat.
    expect(screen.getByText('what is on today')).toBeTruthy();

    sendMock.mockResolvedValueOnce({ conversationId: 'c-fresh', reqId: 'r2' });
    streamMock.mockImplementation(() => new Promise(() => {}));
    fireEvent.change(box, { target: { value: 'trying again' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    expect(sendMock.mock.calls[1]?.[0]).toMatchObject({ conversationId: null, text: 'trying again' });
  });

  /*
    "Start fresh" belongs to the chat that refused, not to the view. A grant
    raised in this agent's web chat shows in every thread of the agent, so it
    can be answered from the refused one; its re-send lands and THAT chat
    streams in, and the composer is now aimed at it. A follow-up there is a
    reply in that chat — starting yet another empty one would yank the view
    away from the conversation they are in.
  */
  it('after a read-only refusal, a chat that then streams in keeps its follow-up', async () => {
    agentMock.mockImplementation(async (_agent: string, conversationId?: string) =>
      conversationId === 'c-web-b'
        ? detail({
            conversationId: 'c-web-b',
            origin: 'web',
            thread: [{ kind: 'user', id: 'tb', text: 'check my linear' }],
          })
        : detail(),
    );
    sendMock.mockRejectedValueOnce(new ConversationReadOnlyError('/api/chat/messages'));
    const view = renderPlain();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'answering from the browser' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await screen.findByText(CONVERSATION_READ_ONLY);

    // The grant's re-send landed in chat B, and B streams into this view.
    streamMock.mockImplementationOnce(async (_reqId: string, h: { onDone: () => void }) => {
      h.onDone();
    });
    view.rerenderWith({
      pendingReply: {
        reqId: 'r-grant',
        text: 'check my linear',
        conversationId: 'c-web-b',
        attachments: [],
      },
    });
    await waitFor(() => expect(streamMock).toHaveBeenCalledWith('r-grant', expect.anything()));
    // Chat B is what is on screen now (the turn's end re-read it).
    await screen.findByText('check my linear');

    sendMock.mockResolvedValueOnce({ conversationId: 'c-web-b', reqId: 'r3' });
    streamMock.mockImplementation(() => new Promise(() => {}));
    const composer = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(composer, { target: { value: 'and the follow-up' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    expect(sendMock.mock.calls[1]?.[0]).toMatchObject({
      conversationId: 'c-web-b',
      text: 'and the follow-up',
    });
  });

  /*
    The refusal can ARRIVE after the view has moved on. The refused send is
    still posting when a grant's re-send streams another web chat B into this
    view; only then does the 409 come back. The refusal names the chat that was
    posted to, which is no longer the one the composer is aimed at, so it must
    not turn the follow-up in B into a fresh chat.
  */
  it('a read-only refusal that lands after the view moved to another chat keeps the follow-up in that chat', async () => {
    agentMock.mockImplementation(async (_agent: string, conversationId?: string) =>
      conversationId === 'c-web-b'
        ? detail({
            conversationId: 'c-web-b',
            origin: 'web',
            thread: [{ kind: 'user', id: 'tb', text: 'check my linear' }],
          })
        : detail(),
    );
    // Hold the refused POST open: it settles only after the view has moved.
    let refuse: (e: unknown) => void = () => {};
    sendMock.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { refuse = reject; }),
    );
    const view = renderPlain();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'answering from the browser' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    expect(sendMock.mock.calls[0]?.[0]).toMatchObject({ conversationId: 'c-now' });

    // While it is still posting, the grant's re-send streams chat B in.
    streamMock.mockImplementationOnce(async (_reqId: string, h: { onDone: () => void }) => {
      h.onDone();
    });
    view.rerenderWith({
      pendingReply: {
        reqId: 'r-grant',
        text: 'check my linear',
        conversationId: 'c-web-b',
        attachments: [],
      },
    });
    await waitFor(() => expect(streamMock).toHaveBeenCalledWith('r-grant', expect.anything()));
    await screen.findByText('check my linear');

    // NOW the refusal for the first chat arrives.
    await act(async () => {
      refuse(new ConversationReadOnlyError('/api/chat/messages'));
    });
    await screen.findByText(CONVERSATION_READ_ONLY);

    sendMock.mockResolvedValueOnce({ conversationId: 'c-web-b', reqId: 'r3' });
    streamMock.mockImplementation(() => new Promise(() => {}));
    const composer = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(composer, { target: { value: 'and the follow-up' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    expect(sendMock.mock.calls[1]?.[0]).toMatchObject({
      conversationId: 'c-web-b',
      text: 'and the follow-up',
    });
  });

  /*
    The same by the re-read's other road: the refused chat is deleted
    elsewhere, and the re-read falls back to the agent's newest chat. That one
    is what is on screen now, so the next message goes into it.
  */
  it('after a read-only refusal, a re-read that falls back to another chat sends into that chat', async () => {
    let deleted = false;
    agentMock.mockImplementation(async (_agent: string, conversationId?: string) => {
      if (deleted && conversationId === 'c-now') {
        throw new WorkspaceApiError('/agents/a-quill', 404);
      }
      return deleted
        ? detail({
            conversationId: 'c-other',
            origin: 'web',
            thread: [{ kind: 'user', id: 'to', text: 'the other chat' }],
          })
        : detail();
    });
    sendMock.mockRejectedValueOnce(new ConversationReadOnlyError('/api/chat/messages'));
    const view = renderPlain();
    const box = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(box, { target: { value: 'answering from the browser' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await screen.findByText(CONVERSATION_READ_ONLY);

    deleted = true;
    view.rerenderWith({ version: 1 });
    await screen.findByText('the other chat');

    sendMock.mockResolvedValueOnce({ conversationId: 'c-other', reqId: 'r2' });
    streamMock.mockImplementation(() => new Promise(() => {}));
    const composer = await screen.findByPlaceholderText('Message Quill');
    fireEvent.change(composer, { target: { value: 'into the other one' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    expect(sendMock.mock.calls[1]?.[0]).toMatchObject({
      conversationId: 'c-other',
      text: 'into the other one',
    });
  });
});

describe('a team agent\'s chat (TASK-1203)', () => {
  it('says its memory is shared with anyone who talks to it; a personal agent says nothing', async () => {
    agentMock.mockResolvedValue(
      detail({
        memory: {
          rules: { status: 'unavailable', doc: null },
          factsAvailable: true,
          factsVisibility: 'team',
        },
      }),
    );
    const first = renderView();
    expect(await screen.findByText("Quill's memory is shared with anyone who talks to Quill.")).toBeTruthy();
    first.unmount();

    agentMock.mockResolvedValue(
      detail({
        memory: { rules: { status: 'unavailable', doc: null }, factsAvailable: true, factsVisibility: 'personal' },
      }),
    );
    renderView();
    await screen.findByPlaceholderText('Message Quill');
    expect(screen.queryByText(/memory is shared/)).toBeNull();
  });
});
