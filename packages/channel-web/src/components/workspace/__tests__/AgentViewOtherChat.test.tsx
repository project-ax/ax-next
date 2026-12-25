/**
 * A permission is drawn by its agent, so one from another chat can be answered in the chat on screen. The reply goes on
 * in the other chat, and it takes a read to show it. Until that read is in, the page has one chat on it and writes to
 * the other: nothing typed here may go there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { workspaceApi, WorkspaceApiError, type AgentDetail } from '@/lib/workspace-api';
import { resetDraftsForTest } from '@/lib/workspace-draft-store';
import type { SidebarChatCommand } from '@/lib/sidebar-chats';
import { AgentView } from '../AgentView';
import { decisionFixture } from './decision-fixture';

vi.mock('@/lib/workspace-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workspace-api')>();
  return {
    ...actual,
    workspaceApi: {
      ...actual.workspaceApi,
      agent: vi.fn(),
      rail: vi.fn(() => new Promise(() => {})),
      connectors: vi.fn(() => new Promise(() => {})),
      userFiles: vi.fn(() => new Promise(() => {})),
      abilities: vi.fn(() => new Promise(() => {})),
      sendMessage: vi.fn(),
      streamReply: vi.fn(),
      decision: vi.fn(),
    },
  };
});

const agentMock = vi.mocked(workspaceApi.agent);
const sendMock = vi.mocked(workspaceApi.sendMessage);
const streamMock = vi.mocked(workspaceApi.streamReply);

const HERE = 'c-here';
const OTHER = 'c-other';
const GRANT = { reqId: 'r-grant', text: 'check my linear', conversationId: OTHER, attachments: [] };
const WAITING = 'Opening another chat. Your draft stays here.';
const EDITABLE = decisionFixture({ conversationId: HERE, preview: { meta: '', body: 'Dear Sam' } });

function chat(conversationId: string): AgentDetail {
  return {
    agent: { id: 'a-quill', name: 'Quill', state: 'resting', now: null, counter: null, startedAt: null, stoppedReason: null },
    conversationId,
    thread: [
      { kind: 'user', id: conversationId, text: `in ${conversationId}` },
      ...(conversationId === HERE ? [{ kind: 'approval' as const, id: 'ap', decisionId: EDITABLE.id }] : []),
    ],
    decisions: { status: 'ok' },
    past: [],
    memory: { rules: { status: 'unavailable', doc: null } },
  };
}

/** Reads of the other chat wait for this while it is set. */
let gate: { open: () => void; fail: () => void; until: Promise<void> } | null = null;
function holdOther() {
  let open!: () => void;
  let fail!: () => void;
  const until = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = () => reject(new WorkspaceApiError('/agents/a-quill', 500));
  });
  until.catch(() => {});
  gate = { open, fail, until };
}

let stream!: Parameters<typeof workspaceApi.streamReply>[1];

beforeEach(() => {
  gate = null;
  resetDraftsForTest();
  agentMock.mockReset().mockImplementation(async (_id, conversationId = HERE) => {
    if (conversationId === OTHER) await gate?.until;
    return chat(conversationId);
  });
  sendMock.mockReset().mockImplementation(async ({ conversationId }) => ({ conversationId: conversationId ?? 'c-new', reqId: 'r-sent' }));
  streamMock.mockReset().mockImplementation((_reqId, handlers) => {
    stream = handlers;
    return new Promise(() => {});
  });
});
afterEach(() => vi.restoreAllMocks());

/** The view with what the shell around it does here: it hands over a chat to open, and a reply to pick up. */
let shell!: {
  open: (conversationId: string) => void;
  newChat: () => void;
  answerGrant: (reply?: typeof GRANT) => void;
};
function Shell(over: Partial<ComponentProps<typeof AgentView>>) {
  const [command, setCommand] = useState<SidebarChatCommand | null>(null);
  const [pendingReply, setPendingReply] = useState<typeof GRANT | null>(null);
  const ask = (c: { kind: 'open'; conversationId: string } | { kind: 'new' }) =>
    act(() => setCommand({ nonce: Math.random(), agentId: 'a-quill', ...c }));
  shell = {
    open: (conversationId) => ask({ kind: 'open', conversationId }),
    newChat: () => ask({ kind: 'new' }),
    answerGrant: (reply = GRANT) => act(() => setPendingReply(reply)),
  };
  return (
    <AgentView
      agentId="a-quill"
      tab="chat"
      onTab={() => {}}
      decisions={[]}
      threadGrants={[]}
      onGrantResolved={() => {}}
      onGranted={async () => true}
      onApprove={() => {}}
      onDismiss={() => {}}
      onUndo={() => {}}
      onBack={() => {}}
      decisionsError={null}
      version={0}
      onChanged={() => {}}
      chatCommand={command}
      onChatCommandConsumed={() => setCommand(null)}
      pendingReply={pendingReply}
      onPendingReplyConsumed={() => setPendingReply(null)}
      {...over}
    />
  );
}

const field = () => screen.getByRole('textbox', { name: 'Message Quill' });
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const WAYS = {
  Enter: () => fireEvent.keyDown(field(), { key: 'Enter' }),
  Send: () => fireEvent.click(screen.getByRole('button', { name: 'Send' })),
};
const ENDS = {
  'has ended': () => stream.onDone(),
  'broke off': () => stream.onError('We lost the connection.'),
};

async function show(over: Partial<ComponentProps<typeof AgentView>> = {}) {
  render(<Shell {...over} />);
  await screen.findByText(`in ${HERE}`);
}

describe('a permission from another chat, answered in this one', () => {
  it('brings that chat as soon as it is answered, with the reply still on its way', async () => {
    await show();
    shell.answerGrant();
    expect(await screen.findByText(`in ${OTHER}`)).toBeInTheDocument();
    expect(screen.queryByText(`in ${HERE}`)).toBeNull();
    act(() => stream.onText('Two of them'));
    expect(screen.getByText('Two of them')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
  });

  it.each(
    Object.entries(ENDS).flatMap(([how, end]) => Object.entries(WAYS).map(([way, press]) => ({ how, end, way, press }))),
  )('sends nothing from here while that chat, whose reply $how, is still being read ($way)', async ({ end, press }) => {
    await show();
    holdOther();
    shell.answerGrant();
    await act(async () => end());
    expect(screen.getByText(`in ${HERE}`)).toBeInTheDocument();

    type('for this chat');
    press();
    expect(sendMock).not.toHaveBeenCalled();
    expect(field()).toHaveValue('for this chat');
    // Typing goes on, and the page says what it is waiting for.
    type('for this chat only');
    expect(field()).toHaveValue('for this chat only');
    expect(screen.getAllByText(WAITING).length).toBeGreaterThan(0);

    await act(async () => gate!.open());
    expect(await screen.findByText(`in ${OTHER}`)).toBeInTheDocument();
    expect(screen.queryByText(WAITING)).toBeNull();
    // The words were for the chat they were typed in.
    expect(field()).toHaveValue('');
    type('and then?');
    press();
    await waitFor(() => expect(sendMock).toHaveBeenCalledOnce());
    expect(sendMock).toHaveBeenCalledWith({ agentId: 'a-quill', conversationId: OTHER, text: 'and then?' });

    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    expect(field()).toHaveValue('for this chat only');
  });

  it('sends nothing from an empty new chat either', async () => {
    await show();
    shell.newChat();
    expect(screen.queryByText(`in ${HERE}`)).toBeNull();
    type('something new');
    holdOther();
    shell.answerGrant();
    act(() => stream.onText('Two of them'));
    expect(screen.queryByText('Two of them')).toBeNull();
    await act(async () => stream.onDone());
    WAYS.Enter();
    expect(sendMock).not.toHaveBeenCalled();
    expect(field()).toHaveValue('something new');

    await act(async () => gate!.open());
    await screen.findByText(`in ${OTHER}`);
    expect(field()).toHaveValue('');
    shell.newChat();
    expect(field()).toHaveValue('something new');
    WAYS.Enter();
    await waitFor(() => expect(sendMock).toHaveBeenCalledWith({ agentId: 'a-quill', conversationId: null, text: 'something new' }));
  });

  it('nor again what was asked there', async () => {
    await show();
    holdOther();
    shell.answerGrant();
    act(() => stream.onText('Two of them'));
    await act(async () => stream.onError('We lost the connection.'));
    const again = screen.getByRole('button', { name: 'Resend' });
    expect(again).toBeDisabled();
    fireEvent.click(again);
    expect(sendMock).not.toHaveBeenCalled();

    await act(async () => gate!.open());
    await screen.findByText(`in ${OTHER}`);
    // What came of it, and what went wrong, still stand.
    expect(screen.getByText('Two of them')).toBeInTheDocument();
    expect(screen.getByText('We lost the connection.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resend' }));
    await waitFor(() => expect(sendMock).toHaveBeenCalledWith({ agentId: 'a-quill', conversationId: OTHER, text: GRANT.text }));
  });

  it('nor a draft edited on a card here, which stays as it is', async () => {
    const onDismiss = vi.fn();
    vi.mocked(workspaceApi.decision).mockResolvedValue({ decision: { ...EDITABLE, status: 'dismissed' } });
    await show({ decisions: [EDITABLE], onDismiss });
    holdOther();
    shell.answerGrant();
    await act(async () => stream.onDone());
    fireEvent.click(screen.getByRole('button', { name: 'Edit first' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Draft'), { target: { value: 'Hi Sam' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ask for this version' }));
    expect(await within(dialog).findByText(/couldn’t ask for that edit/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Draft')).toHaveValue('Hi Sam');
    expect(sendMock).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('nor when the permission is answered while the card asks for the draft', async () => {
    let dismissed!: () => void;
    const onDismiss = () => new Promise<void>((resolve) => (dismissed = resolve));
    vi.mocked(workspaceApi.decision).mockResolvedValue({ decision: { ...EDITABLE, status: 'dismissed' } });
    await show({ decisions: [EDITABLE], onDismiss });
    fireEvent.click(screen.getByRole('button', { name: 'Edit first' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Draft'), { target: { value: 'Hi Sam' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ask for this version' }));
    holdOther();
    shell.answerGrant();
    await act(async () => dismissed());
    expect(await within(dialog).findByText(/couldn’t ask for that edit/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Draft')).toHaveValue('Hi Sam');
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('that can’t be read makes way for a page that says so', async () => {
    await show();
    holdOther();
    shell.answerGrant();
    await act(async () => gate!.fail());
    expect(await screen.findByText(/could not load this agent/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();

    // The reply went on all the while.
    act(() => stream.onText('Two of them'));
    gate = null;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(`in ${OTHER}`)).toBeInTheDocument();
    expect(screen.getByText('Two of them')).toBeInTheDocument();
    await act(async () => stream.onDone());
    type('and then?');
    WAYS.Enter();
    await waitFor(() => expect(sendMock).toHaveBeenCalledWith({ agentId: 'a-quill', conversationId: OTHER, text: 'and then?' }));
  });
});

it('reads the other chat every time, also after a read of this one that took long', async () => {
  let late!: () => void;
  const { rerender } = render(<Shell />);
  await screen.findByText(`in ${HERE}`);
  agentMock.mockImplementationOnce((_id, conversationId) => new Promise((resolve) => (late = () => resolve(chat(conversationId!)))));
  rerender(<Shell version={1} />);
  shell.answerGrant();
  await screen.findByText(`in ${OTHER}`);
  await act(async () => late());
  shell.open(HERE);
  await screen.findByText(`in ${HERE}`);
  shell.answerGrant({ ...GRANT, reqId: 'r-second' });
  expect(await screen.findByText(`in ${OTHER}`)).toBeInTheDocument();
});
