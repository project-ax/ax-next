/**
 * A permission is drawn by its agent, so one from another chat can be answered in the chat on screen. The reply goes on
 * in the other chat, and it takes a read to show it. Until that read is in, the page has one chat on it and writes to
 * the other: nothing typed here may go there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ComponentProps, type ReactElement } from 'react';
import { uploadAttachment, type AttachmentUploadResult } from '@/lib/attachment-upload';
import { continuationActions } from '@/lib/continuation-actions';
import { CONVERSATION_READ_ONLY, ConversationReadOnlyError } from '@/lib/conversation-read-only';
import type { PickedSkill } from '@/lib/skill-picks';
import { ATTACHMENT_FAILED_EXPIRED } from '@/lib/workspace-attachments';
import { UploadExpiredError, workspaceApi, WorkspaceApiError, type AgentDetail } from '@/lib/workspace-api';
import { chatPlace, pickSkill, resetDraftsForTest } from '@/lib/workspace-draft-store';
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

vi.mock('@/lib/attachment-upload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/attachment-upload')>()),
  uploadAttachment: vi.fn(),
}));

const agentMock = vi.mocked(workspaceApi.agent);
const sendMock = vi.mocked(workspaceApi.sendMessage);
const streamMock = vi.mocked(workspaceApi.streamReply);

const HERE = 'c-here';
const OTHER = 'c-other';
const LAST = 'c-last';
const GRANT = { reqId: 'r-grant', text: 'check my linear', conversationId: OTHER, attachments: [] };
const QUOTES: PickedSkill = { id: 'compare-quotes', mine: true, title: 'Compare quotes' };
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
    past: [HERE, OTHER, LAST].map((id) => ({ id, title: `The ${id} chat`, lastActivityAt: '2026-12-25T09:00:00Z' })),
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

  describe('waits for a draft that is being edited on a card here', () => {
    const editing = () => within(screen.getByRole('dialog'));
    const edit = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Edit first' }));
      fireEvent.change(editing().getByLabelText('Draft'), { target: { value: 'Hi Sam' } });
    };
    beforeEach(() => {
      vi.mocked(workspaceApi.decision).mockResolvedValue({ decision: { ...EDITABLE, status: 'dismissed' } });
    });

    it('and comes when that is closed, as it is by then', async () => {
      await show({ decisions: [EDITABLE] });
      holdOther();
      shell.answerGrant();
      edit();
      await act(async () => gate!.open());
      expect(editing().getByLabelText('Draft')).toHaveValue('Hi Sam');
      const readsBefore = agentMock.mock.calls.length;
      fireEvent.click(editing().getByRole('button', { name: 'Cancel' }));
      expect(await screen.findByText(`in ${OTHER}`)).toBeInTheDocument();
      expect(agentMock.mock.calls.slice(readsBefore).map((c) => c[1])).toEqual([OTHER]);
    });

    it('nor does a page that says it can’t be read take it away', async () => {
      await show({ decisions: [EDITABLE] });
      holdOther();
      shell.answerGrant();
      edit();
      await act(async () => gate!.fail());
      expect(editing().getByLabelText('Draft')).toHaveValue('Hi Sam');
      gate = null;
      fireEvent.click(editing().getByRole('button', { name: 'Cancel' }));
      expect(await screen.findByText(`in ${OTHER}`)).toBeInTheDocument();
    });

    it('nor does a chat picked in the sidebar that took long to open', async () => {
      await show({ decisions: [EDITABLE] });
      holdOther();
      shell.open(OTHER);
      edit();
      await act(async () => gate!.open());
      expect(editing().getByLabelText('Draft')).toHaveValue('Hi Sam');
      fireEvent.click(editing().getByRole('button', { name: 'Cancel' }));
      expect(await screen.findByText(`in ${OTHER}`)).toBeInTheDocument();
    });

    // The dialog is over everything, so closing it would be the only other way on, and that loses the words.
    it('and what it asks for goes to this chat, which then stays', async () => {
      await show({ decisions: [EDITABLE], onDismiss: vi.fn() });
      holdOther();
      shell.answerGrant();
      edit();
      await act(async () => gate!.open());
      fireEvent.click(editing().getByRole('button', { name: 'Ask for this version' }));
      await waitFor(() => expect(sendMock).toHaveBeenCalledOnce());
      expect(sendMock.mock.calls[0]![0]).toMatchObject({ conversationId: HERE, text: expect.stringMatching(/\n\nHi Sam$/) as string });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await act(async () => {});
      expect(screen.getByText(`in ${HERE}`)).toBeInTheDocument();
      expect(screen.queryByText(`in ${OTHER}`)).toBeNull();
      // The other chat's reply, still on its way, isn't drawn in this one, and is there when that chat is opened.
      expect(streamMock).toHaveBeenLastCalledWith('r-sent', expect.anything());
      agentMock.mockImplementation(async (_id, conversationId = HERE) => ({ ...chat(conversationId), liveReqId: conversationId === OTHER ? GRANT.reqId : null }));
      shell.open(OTHER);
      await screen.findByText(`in ${OTHER}`);
      await waitFor(() => expect(streamMock).toHaveBeenLastCalledWith(GRANT.reqId, expect.objectContaining({ resume: true })));
    });

    it('also when the permission is answered while the card asks for the draft', async () => {
      let dismissed!: () => void;
      const onDismiss = () => new Promise<void>((resolve) => (dismissed = resolve));
      await show({ decisions: [EDITABLE], onDismiss });
      edit();
      fireEvent.click(editing().getByRole('button', { name: 'Ask for this version' }));
      shell.answerGrant();
      await act(async () => dismissed());
      await waitFor(() => expect(sendMock).toHaveBeenCalledOnce());
      expect(sendMock.mock.calls[0]![0]).toMatchObject({ conversationId: HERE });
    });
  });

  it('takes the keyboard out of the message box and says which chat it is', async () => {
    await show();
    field().focus();
    type('half a sent');
    shell.answerGrant();
    await screen.findByText(`in ${OTHER}`);
    expect(screen.getByRole('heading', { level: 1, name: 'Quill' })).toHaveFocus();
    expect(screen.getByText(`Now showing another chat: The ${OTHER} chat`)).toHaveAttribute('aria-live', 'polite');
    // The next one too, by the same name.
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    const said = screen.getByText(`Now showing another chat: The ${OTHER} chat`).firstChild;
    field().focus();
    shell.answerGrant({ ...GRANT, reqId: 'r-second' });
    await screen.findByText(`in ${OTHER}`);
    expect(screen.getByRole('heading', { level: 1, name: 'Quill' })).toHaveFocus();
    expect(screen.getByText(`Now showing another chat: The ${OTHER} chat`).firstChild).not.toBe(said);
  });

  it('leaves the keyboard alone when it is in the sidebar', async () => {
    render(
      <>
        <aside><input aria-label="Search chats" /></aside>
        <Shell />
      </>,
    );
    await screen.findByText(`in ${HERE}`);
    screen.getByLabelText('Search chats').focus();
    shell.answerGrant();
    await screen.findByText(`in ${OTHER}`);
    expect(screen.getByLabelText('Search chats')).toHaveFocus();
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

describe('a chat that is gone', () => {
  const GONE = new WorkspaceApiError('/agents/a-quill', 404);
  /** Someone deleted `HERE` elsewhere, and the page hears of it when it reads again. */
  const gone = () =>
    agentMock.mockImplementation(async (_id, conversationId = LAST) => {
      if (conversationId === HERE) throw GONE;
      return chat(conversationId);
    });

  it('leaves its draft to the chat shown instead, not sent', async () => {
    const { rerender } = render(<Shell />);
    await screen.findByText(`in ${HERE}`);
    type('half a thought');
    gone();
    rerender(<Shell version={1} />);
    await screen.findByText(`in ${LAST}`);
    expect(field()).toHaveValue('half a thought');
    expect(sendMock).not.toHaveBeenCalled();
    WAYS.Enter();
    await waitFor(() => expect(sendMock).toHaveBeenCalledWith({ agentId: 'a-quill', conversationId: LAST, text: 'half a thought' }));
  });

  it('puts it under what was begun there', async () => {
    const { rerender } = render(<Shell />);
    await screen.findByText(`in ${HERE}`);
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    type('begun here');
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    type('half a thought');
    gone();
    rerender(<Shell version={1} />);
    await screen.findByText(`in ${LAST}`);
    expect(field()).toHaveValue('begun here\n\nhalf a thought');
  });

  it('leaves it to this chat when it was only going to be opened', async () => {
    await show();
    shell.open(OTHER);
    await screen.findByText(`in ${OTHER}`);
    type('half a thought');
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    agentMock.mockRejectedValueOnce(GONE);
    shell.open(OTHER);
    expect(await screen.findByText(/We could not open that conversation/)).toBeInTheDocument();
    expect(field()).toHaveValue('half a thought');
  });

  it('gives back a message it could not take', async () => {
    const { rerender } = render(<Shell />);
    await screen.findByText(`in ${HERE}`);
    type('is it done?');
    sendMock.mockRejectedValueOnce(GONE);
    WAYS.Enter();
    expect(await screen.findByText(/this conversation is no longer available/)).toBeInTheDocument();
    expect(field()).toHaveValue('is it done?');
    // Once: in the box, and not also as if it had been said.
    expect(screen.getAllByText('is it done?')).toHaveLength(1);
    gone();
    rerender(<Shell version={1} />);
    await screen.findByText(`in ${LAST}`);
    expect(field()).toHaveValue('is it done?');
  });

  it('starts another with the next message, and the keyboard stays where it is', async () => {
    await show();
    type('is it done?');
    sendMock.mockRejectedValueOnce(GONE);
    WAYS.Enter();
    await screen.findByText(/this conversation is no longer available/);
    field().focus();
    WAYS.Enter();
    await waitFor(() => expect(sendMock).toHaveBeenLastCalledWith({ agentId: 'a-quill', conversationId: null, text: 'is it done?' }));
    await screen.findByText('in c-new');
    expect(field()).toHaveFocus();
    expect(screen.queryByText(/Now showing/)).toBeNull();
  });
});

it('gives up sooner on the read that holds Send than on a chat that just opens', async () => {
  await show();
  expect(agentMock).toHaveBeenLastCalledWith('a-quill');
  shell.open(LAST);
  await screen.findByText(`in ${LAST}`);
  expect(agentMock).toHaveBeenLastCalledWith('a-quill', LAST);
  shell.answerGrant();
  await screen.findByText(`in ${OTHER}`);
  expect(agentMock).toHaveBeenLastCalledWith('a-quill', OTHER, { holdsSend: true });
});

describe('a message that didn’t go out', () => {
  const upload = vi.mocked(uploadAttachment);
  const uploaded = (attachmentId: string) =>
    ({ attachmentId, sizeBytes: 1, mediaType: 'application/pdf', displayName: 'notes.pdf', expiresAt: '' }) satisfies AttachmentUploadResult;
  const pick = async () => {
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'notes.pdf', { type: 'application/pdf' })] } });
    await screen.findByText('Ready to send');
  };
  const failed = new WorkspaceApiError('/api/chat/messages', 503);
  beforeEach(() => {
    upload.mockReset().mockResolvedValueOnce(uploaded('att-1')).mockResolvedValueOnce(uploaded('att-2'));
  });

  it('can be sent again from its chat, with its file', async () => {
    await show();
    await pick();
    type('look at this');
    sendMock.mockRejectedValueOnce(failed);
    WAYS.Enter();
    fireEvent.click(await screen.findByRole('button', { name: 'Resend' }));
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    expect(sendMock.mock.calls[1]).toEqual(sendMock.mock.calls[0]);
    expect(upload).toHaveBeenCalledOnce();
  });

  it.each(['in another chat', 'on another page'])('is back in the box after a look %s, with its file', async (where) => {
    const view = render(<Shell />);
    await screen.findByText(`in ${HERE}`);
    await pick();
    type('look at this');
    sendMock.mockRejectedValueOnce(failed);
    WAYS.Enter();
    await screen.findByRole('button', { name: 'Resend' });
    expect(field()).toHaveValue('');
    type('and one more thing');

    if (where === 'in another chat') {
      shell.open(LAST);
      await screen.findByText(`in ${LAST}`);
      expect(field()).toHaveValue('');
      expect(screen.queryByText('look at this')).toBeNull();
      shell.open(HERE);
    } else {
      view.unmount();
      render(<Shell />);
    }
    await screen.findByText(`in ${HERE}`);
    expect(field()).toHaveValue('look at this\n\nand one more thing');
    expect(screen.getByRole('button', { name: 'Remove notes.pdf' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resend' })).toBeNull();
    WAYS.Enter();
    await waitFor(() => expect(sendMock).toHaveBeenLastCalledWith({
      agentId: 'a-quill', conversationId: HERE, text: 'look at this\n\nand one more thing', attachmentIds: ['att-1'],
    }));
    // It went, so there is nothing to find the next time.
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    expect(field()).toHaveValue('');
  });

  it.each(['another chat', 'another page'])('and is there too when it fails with %s on screen', async (where) => {
    const view = render(<Shell />);
    await screen.findByText(`in ${HERE}`);
    type('look at this');
    let fail!: () => void;
    sendMock.mockReturnValueOnce(new Promise((_, reject) => (fail = () => reject(failed))));
    WAYS.Enter();
    if (where === 'another chat') {
      shell.open(LAST);
      await screen.findByText(`in ${LAST}`);
      await act(async () => fail());
      expect(field()).toHaveValue('');
      shell.open(HERE);
    } else {
      view.unmount();
      await act(async () => fail());
      render(<Shell />);
    }
    await screen.findByText(`in ${HERE}`);
    expect(field()).toHaveValue('look at this');
  });

  it('is not put back when it did go out', async () => {
    await show();
    type('look at this');
    WAYS.Enter();
    await waitFor(() => expect(streamMock).toHaveBeenCalled());
    await act(async () => stream.onError('We lost the connection.'));
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    expect(field()).toHaveValue('');
  });

  it('is back at once when its file waited too long, to be sent up again', async () => {
    await show();
    await pick();
    type('look at this');
    sendMock.mockRejectedValueOnce(new UploadExpiredError('/api/chat/messages', 400));
    WAYS.Enter();
    expect(await screen.findByText(ATTACHMENT_FAILED_EXPIRED)).toBeInTheDocument();
    expect(field()).toHaveValue('look at this');
    expect(screen.queryByRole('button', { name: 'Resend' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('Ready to send');
    WAYS.Enter();
    await waitFor(() => expect(sendMock).toHaveBeenLastCalledWith({
      agentId: 'a-quill', conversationId: HERE, text: 'look at this', attachmentIds: ['att-2'],
    }));
  });
});

describe('a message on its way when another chat is picked', () => {
  /** A message in this chat whose answer the test gives, with the other chat picked and still being read. */
  async function sendThenPick() {
    await show();
    act(() => pickSkill(chatPlace('a-quill', HERE), QUOTES));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ skills: [{ ...QUOTES, description: '' }] })));
    type('look at this');
    let land!: () => void;
    sendMock.mockReturnValueOnce(new Promise((resolve) => (land = () => resolve({ conversationId: HERE, reqId: 'r-sent' }))));
    WAYS.Enter();
    await waitFor(() => expect(sendMock).toHaveBeenCalledOnce());
    holdOther();
    shell.open(OTHER);
    await act(async () => land());
  }
  const nothingToSendAgain = () => {
    expect(field()).toHaveValue('');
    expect(screen.queryByRole('list', { name: 'Skills to use' })).toBeNull();
  };
  afterEach(() => vi.unstubAllGlobals());

  it('is sent once, and not in the box as well', async () => {
    await sendThenPick();
    await act(async () => gate!.open());
    await screen.findByText(`in ${OTHER}`);
    nothingToSendAgain();
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    nothingToSendAgain();
  });

  it('nor when that chat doesn’t open, and then its reply comes in here', async () => {
    await sendThenPick();
    await act(async () => gate!.fail());
    await screen.findByText(/We could not open that conversation/);
    act(() => stream.onText('The second one.'));
    expect(screen.getByText('The second one.')).toBeInTheDocument();
    expect(screen.getAllByText('look at this')).toHaveLength(1);
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    nothingToSendAgain();
  });

  it('begins a chat that the sidebar has too, though nobody waited for it', async () => {
    const onChats = vi.fn<NonNullable<ComponentProps<typeof AgentView>['onChats']>>();
    function Page() {
      const [version, setVersion] = useState(0);
      return <Shell version={version} onChanged={() => setVersion((n) => n + 1)} onChats={onChats} />;
    }
    render(<Page />);
    await screen.findByText(`in ${HERE}`);
    shell.newChat();
    type('look at this');
    let land!: () => void;
    sendMock.mockReturnValueOnce(new Promise((resolve) => (land = () => resolve({ conversationId: 'c-new', reqId: 'r-sent' }))));
    WAYS.Enter();
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    agentMock.mockImplementation(async (_id, conversationId = HERE) => {
      const read = chat(conversationId);
      return { ...read, past: [{ id: 'c-new', title: 'look at this', lastActivityAt: '2026-12-25T10:00:00Z' }, ...read.past] };
    });
    await act(async () => land());
    expect(onChats.mock.lastCall![0]?.chats.map((c) => c.title)).toContain('look at this');
    expect(screen.getByText(`in ${LAST}`)).toBeInTheDocument();
    expect(field()).toHaveValue('');
  });

  it('opens no reply stream for a page that is gone', async () => {
    const view = render(<Shell />);
    await screen.findByText(`in ${HERE}`);
    type('look at this');
    let land!: () => void;
    sendMock.mockReturnValueOnce(new Promise((resolve) => (land = () => resolve({ conversationId: HERE, reqId: 'r-sent' }))));
    WAYS.Enter();
    view.unmount();
    await act(async () => land());
    expect(streamMock).not.toHaveBeenCalled();
    render(<Shell />);
    await screen.findByText(`in ${HERE}`);
    expect(field()).toHaveValue('');
  });
});

const FAILED = /^That reply didn’t finish/;

describe('a message that looked lost but was saved', () => {
  const failed = new WorkspaceApiError('/api/chat/messages', 503);
  const saved = (...after: AgentDetail['thread']) =>
    agentMock.mockImplementation(async (_id, conversationId = HERE) => {
      const read = chat(conversationId);
      return conversationId === HERE ? { ...read, thread: [...read.thread, { kind: 'user', id: 'u-saved', text: 'yes' }, ...after] } : read;
    });

  it.each([
    { how: 'with no reply yet', after: [], again: 1 },
    { how: 'and answered', after: [{ kind: 'agent' as const, id: 'a-1', text: 'Done.', at: '' }], again: 0 },
  ])('isn’t in the box as well ($how)', async ({ after, again }) => {
    const { rerender } = render(<Shell />);
    await screen.findByText(`in ${HERE}`);
    type('yes');
    sendMock.mockRejectedValueOnce(failed);
    WAYS.Enter();
    await screen.findByRole('button', { name: 'Resend' });
    saved(...after);
    rerender(<Shell version={1} />);
    await waitFor(() => expect(agentMock.mock.calls.length).toBeGreaterThan(1));
    await act(async () => {});
    expect(screen.getAllByText('yes')).toHaveLength(1);
    expect(screen.queryAllByRole('button', { name: 'Resend' })).toHaveLength(again);
    expect(screen.queryAllByText(FAILED)).toHaveLength(again);
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    expect(field()).toHaveValue('');
  });

  it('is in the box when it is another one with the same words that was saved', async () => {
    agentMock.mockImplementation(async (_id, conversationId = HERE) => {
      const read = chat(conversationId);
      return conversationId === HERE ? { ...read, thread: [{ kind: 'user', id: 'u-old', text: 'yes' }, ...read.thread] } : read;
    });
    const { rerender } = render(<Shell />);
    await screen.findByText(`in ${HERE}`);
    type('yes');
    sendMock.mockRejectedValueOnce(failed);
    WAYS.Enter();
    await screen.findByRole('button', { name: 'Resend' });
    rerender(<Shell version={1} />);
    await act(async () => {});
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    expect(field()).toHaveValue('yes');
  });
});

describe('a message that didn’t go out, when something else comes', () => {
  const failed = new WorkspaceApiError('/api/chat/messages', 503);
  const RESEND = { name: 'Resend' };
  const box = () => ({ text: (field() as HTMLTextAreaElement).value, skills: screen.queryAllByRole('button', { name: /^Remove / }).map((b) => b.getAttribute('aria-label')) });
  /** `look at this`, with a skill, that failed. */
  async function failOne(where: string | null = HERE) {
    act(() => pickSkill(chatPlace('a-quill', where), QUOTES));
    type('look at this');
    sendMock.mockRejectedValueOnce(failed);
    WAYS.Enter();
    await screen.findByRole('button', RESEND);
    expect(box()).toEqual({ text: '', skills: [] });
  }
  beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => Response.json({ skills: [{ ...QUOTES, description: '' }] }))));
  afterEach(() => vi.unstubAllGlobals());

  it('is in the box again once the next message is out, and never part of that one', async () => {
    await show();
    await failOne();
    act(() => pickSkill(chatPlace('a-quill', HERE), QUOTES));
    type('and this');
    WAYS.Enter();
    await waitFor(() => expect(streamMock).toHaveBeenCalledOnce());
    expect(sendMock.mock.calls.map(([m]) => m.text)).toEqual([
      'Use the skill “Compare quotes”.\n\nlook at this',
      'Use the skill “Compare quotes”.\n\nand this',
    ]);
    expect(box()).toEqual({ text: 'look at this', skills: ['Remove Compare quotes'] });
    expect(screen.getByText('and this')).toBeInTheDocument();
    // Only in the box.
    expect(screen.getAllByText('look at this')).toHaveLength(1);
  });

  it('waits above the next one when that fails too', async () => {
    await show();
    await failOne();
    type('and this');
    sendMock.mockRejectedValueOnce(failed);
    WAYS.Enter();
    await screen.findByRole('button', RESEND);
    await waitFor(() => expect(box().text).toBe('look at this'));
    // Resend is about the one beside it, and leaves the box alone.
    sendMock.mockRejectedValueOnce(failed);
    fireEvent.click(screen.getByRole('button', RESEND));
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(3));
    expect(sendMock.mock.calls[2]![0]).toMatchObject({ text: 'and this' });
    await screen.findByRole('button', RESEND);
    expect(box().text).toBe('look at this');
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    expect(box().text).toBe('look at this\n\nand this');
  });

  it('is in the box of the chat the next one starts', async () => {
    await show();
    shell.newChat();
    await failOne(null);
    type('and this');
    WAYS.Enter();
    await screen.findByText('in c-new');
    expect(sendMock.mock.calls[1]![0]).toEqual({ agentId: 'a-quill', conversationId: null, text: 'and this' });
    expect(box()).toEqual({ text: 'look at this', skills: ['Remove Compare quotes'] });
  });

  it.each([
    { what: 'a permission’s reply in this chat', reply: () => shell.answerGrant({ ...GRANT, conversationId: HERE }) },
    { what: 'an approval’s reply', reply: () => act(() => continuationActions.resumeContinuation('r-more')) },
  ])('is in the box again when $what comes in, above what was typed since', async ({ reply }) => {
    await show();
    await failOne();
    type('and this');
    reply();
    await waitFor(() => expect(streamMock).toHaveBeenCalledOnce());
    expect(box()).toEqual({ text: 'look at this\n\nand this', skills: ['Remove Compare quotes'] });
    expect(screen.queryByText('look at this')).toBeNull();
    await act(async () => stream.onDone());
    expect(box().text).toBe('look at this\n\nand this');
  });

  it('is in its own box when a permission’s reply takes the page to another chat', async () => {
    await show();
    await failOne();
    shell.answerGrant();
    await screen.findByText(`in ${OTHER}`);
    expect(box()).toEqual({ text: '', skills: [] });
    await act(async () => stream.onDone());
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    expect(box()).toEqual({ text: 'look at this', skills: ['Remove Compare quotes'] });
  });

  it('is in the box of the chat shown instead when its own is gone', async () => {
    const { rerender } = render(<Shell />);
    await screen.findByText(`in ${HERE}`);
    await failOne();
    type('and this');
    agentMock.mockImplementation(async (_id, conversationId = LAST) => {
      if (conversationId === HERE) throw new WorkspaceApiError('/agents/a-quill', 404);
      return chat(conversationId);
    });
    rerender(<Shell version={1} />);
    await screen.findByText(`in ${LAST}`);
    expect(box()).toEqual({ text: 'look at this\n\nand this', skills: ['Remove Compare quotes'] });
    expect(screen.queryByText('look at this')).toBeNull();
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it('is in the box again when the next one had only a skill that is gone', async () => {
    await show();
    await failOne();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ skills: [] })));
    act(() => pickSkill(chatPlace('a-quill', HERE), { ...QUOTES, id: 'gone', title: 'Gone' }));
    WAYS.Enter();
    await screen.findAllByText('That skill isn’t there any more, so nothing was sent.');
    expect(sendMock).toHaveBeenCalledOnce();
    expect(box().text).toBe('look at this');
  });

  it.each([
    { how: 'fails', settle: (_ok: () => void, no: () => void) => no(), text: 'look at this\n\nand this' },
    { how: 'goes out', settle: (ok: () => void, _no: () => void) => ok(), text: 'look at this' },
  ])('is in its own box when the next one $how with another chat on screen', async ({ settle, text }) => {
    await show();
    await failOne();
    type('and this');
    let settled!: [() => void, () => void];
    sendMock.mockReturnValueOnce(new Promise((resolve, reject) => (settled = [() => resolve({ conversationId: HERE, reqId: 'r-sent' }), () => reject(failed)])));
    WAYS.Enter();
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    await act(async () => settle(...settled));
    expect(box()).toEqual({ text: '', skills: [] });
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    expect(box()).toEqual({ text, skills: ['Remove Compare quotes'] });
  });

  it('goes out once however fast Resend is pressed', async () => {
    await show();
    await failOne();
    const button = screen.getByRole('button', RESEND);
    // Both before anything is drawn again.
    await act(async () => {
      button.click();
      button.click();
    });
    expect(sendMock).toHaveBeenCalledTimes(2);
  });

  it('still has its Resend when it fails while a permission’s reply comes in beside it', async () => {
    await show();
    type('look at this');
    let fail!: () => void;
    sendMock.mockReturnValueOnce(new Promise((_, reject) => (fail = () => reject(failed))));
    WAYS.Enter();
    shell.answerGrant({ ...GRANT, conversationId: HERE });
    await act(async () => fail());
    expect(screen.getByRole('button', RESEND)).toBeInTheDocument();
    expect(screen.getByText('look at this')).toBeInTheDocument();
    expect(box().text).toBe('');
  });

  it('leaves another chat’s message alone when it turns out that nothing of it is left', async () => {
    await show();
    let list!: () => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => (list = () => resolve(Response.json({ skills: [] }))))));
    act(() => pickSkill(chatPlace('a-quill', HERE), QUOTES));
    WAYS.Enter();
    shell.answerGrant();
    await screen.findByText(`in ${OTHER}`);
    expect(screen.getByText(GRANT.text)).toBeInTheDocument();
    await act(async () => list());
    expect(screen.getByText(GRANT.text)).toBeInTheDocument();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('nor does one that is still on its way get lost to such a reply', async () => {
    await show();
    type('look at this');
    let fail!: () => void;
    sendMock.mockReturnValueOnce(new Promise((_, reject) => (fail = () => reject(failed))));
    WAYS.Enter();
    shell.answerGrant();
    await screen.findByText(`in ${OTHER}`);
    await act(async () => fail());
    expect(field()).toHaveValue('');
    // The other chat's reply goes on.
    act(() => stream.onText('Two of them'));
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    expect(field()).toHaveValue('look at this');
  });
});

describe('a message is in its chat or in the box, not in both', () => {
  const failed = new WorkspaceApiError('/api/chat/messages', 503);
  const RESEND = { name: 'Resend' };
  type Thread = AgentDetail['thread'];
  /** From now on this chat has `text`, and what came after it. */
  const saved = (text: string, extra: object = {}, after: Thread = [], live: Partial<AgentDetail> = {}) =>
    agentMock.mockImplementation(async (_id, conversationId = HERE) => {
      const read = chat(conversationId);
      return conversationId === HERE ? { ...read, ...live, thread: [...read.thread, { kind: 'user', id: 'u-saved', text, ...extra } as Thread[number], ...after] } : read;
    });
  const box = () => (field() as HTMLTextAreaElement).value;
  const places = (text: string) => ({ chat: screen.queryAllByText(text, { ignore: 'textarea' }).length, box: box() });
  const awayAndBack = async () => {
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
  };
  /** Sent, and nobody answered whether it arrived. */
  const loseAnswer = async (text: string) => {
    type(text);
    sendMock.mockRejectedValueOnce(failed);
    WAYS.Enter();
    await screen.findByRole('button', RESEND);
  };

  describe('when its reply broke off and Resend fails too', () => {
    async function failResend() {
      WAYS.Enter();
      await waitFor(() => expect(streamMock).toHaveBeenCalledOnce());
      await act(async () => stream.onError('We lost the connection.'));
      sendMock.mockRejectedValueOnce(failed);
      fireEvent.click(screen.getByRole('button', RESEND));
      await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
      await act(async () => {});
    }

    it('and another message follows', async () => {
      await show();
      type('look at this');
      saved('look at this');
      await failResend();
      type('never mind');
      WAYS.Enter();
      await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(3));
      await act(async () => {});
      expect(box()).toBe('');
    });

    it('and another chat is picked', async () => {
      await show();
      type('look at this');
      saved('look at this');
      await failResend();
      await awayAndBack();
      expect(places('look at this')).toEqual({ chat: 1, box: '' });
    });

    it('with another chat on screen', async () => {
      await show();
      type('look at this');
      saved('look at this');
      WAYS.Enter();
      await waitFor(() => expect(streamMock).toHaveBeenCalledOnce());
      await act(async () => stream.onError('We lost the connection.'));
      let fail!: () => void;
      sendMock.mockReturnValueOnce(new Promise((_, reject) => (fail = () => reject(failed))));
      fireEvent.click(screen.getByRole('button', RESEND));
      await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
      shell.open(LAST);
      await screen.findByText(`in ${LAST}`);
      await act(async () => fail());
      shell.open(HERE);
      await screen.findByText(`in ${HERE}`);
      expect(places('look at this')).toEqual({ chat: 1, box: '' });
    });

    it('and it had a file, which it keeps on the page', async () => {
      vi.mocked(uploadAttachment).mockReset().mockResolvedValue({ attachmentId: 'att-1', sizeBytes: 1, mediaType: 'application/pdf', displayName: 'notes.pdf', expiresAt: '' });
      const { rerender } = render(<Shell />);
      await screen.findByText(`in ${HERE}`);
      fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'notes.pdf', { type: 'application/pdf' })] } });
      await screen.findByText('Ready to send');
      type('look at this');
      await failResend();
      expect(screen.getByTitle('notes.pdf')).toBeInTheDocument();
      saved('look at this', { attachments: [{ attachmentId: 'att-1', displayName: 'notes.pdf', mediaType: 'application/pdf' }] });
      rerender(<Shell version={1} />);
      await act(async () => {});
      expect(places('look at this')).toEqual({ chat: 1, box: '' });
      await awayAndBack();
      expect(places('look at this')).toEqual({ chat: 1, box: '' });
    });

    it.each(['with it on screen', 'with another one'])('but it is in the box when its chat is gone (%s)', async (where) => {
      await show();
      type('look at this');
      WAYS.Enter();
      await waitFor(() => expect(streamMock).toHaveBeenCalledOnce());
      await act(async () => stream.onError('We lost the connection.'));
      let fail!: () => void;
      sendMock.mockReturnValueOnce(new Promise((_, reject) => (fail = () => reject(new WorkspaceApiError('/api/chat/messages', 404)))));
      fireEvent.click(screen.getByRole('button', RESEND));
      await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
      if (where === 'with another one') {
        shell.open(LAST);
        await screen.findByText(`in ${LAST}`);
      }
      await act(async () => fail());
      expect(box()).toBe('look at this');
    });
  });

  it('and a permission’s reply that was never saved keeps its file, however often Resend fails', async () => {
    await show();
    const file = { attachmentId: 'att-1', displayName: 'notes.pdf', mediaType: 'application/pdf' };
    shell.answerGrant({ ...GRANT, conversationId: HERE, attachments: [file] as never[] });
    await act(async () => stream.onError('Gmail isn’t signed in yet.', { messageNotSaved: true }));
    for (const times of [1, 2]) {
      sendMock.mockRejectedValueOnce(failed);
      fireEvent.click(screen.getByRole('button', RESEND));
      await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(times));
      await act(async () => {});
      expect(sendMock).toHaveBeenLastCalledWith({ agentId: 'a-quill', conversationId: HERE, text: GRANT.text, attachmentIds: ['att-1'] });
    }
  });

  it('and such a reply isn’t put in the box when Resend fails with another chat on screen: what it repeats is in its chat', async () => {
    saved(GRANT.text);
    await show();
    shell.answerGrant({ ...GRANT, conversationId: HERE });
    await act(async () => stream.onError('Gmail isn’t signed in yet.', { messageNotSaved: true }));
    let fail!: () => void;
    sendMock.mockReturnValueOnce(new Promise((_, reject) => (fail = () => reject(failed))));
    fireEvent.click(screen.getByRole('button', RESEND));
    await waitFor(() => expect(sendMock).toHaveBeenCalledOnce());
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    await act(async () => fail());
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    expect(places(GRANT.text)).toEqual({ chat: 1, box: '' });
  });

  describe('when it is the same words again, on purpose, and only the first ones arrived', () => {
    const second = async (rerender: (ui: ReactElement) => void) => {
      saved('go on', {}, [{ kind: 'agent', id: 'a-1', text: 'First half.', at: '' }]);
      await loseAnswer('go on');
      rerender(<Shell version={1} />);
      await act(async () => {});
      expect(places('go on')).toEqual({ chat: 2, box: '' });
      await awayAndBack();
      expect(places('go on')).toEqual({ chat: 1, box: 'go on' });
    };
    const first = async () => {
      const { rerender } = render(<Shell />);
      await screen.findByText(`in ${HERE}`);
      type('go on');
      WAYS.Enter();
      await waitFor(() => expect(streamMock).toHaveBeenCalledOnce());
      return rerender;
    };

    it('while the page couldn’t read the chat again', async () => {
      const rerender = await first();
      agentMock.mockRejectedValue(new WorkspaceApiError('/agents/a-quill', 500));
      await act(async () => stream.onDone());
      await screen.findByText(/couldn’t refresh this chat/);
      await second(rerender);
    });

    it('while it is reading it', async () => {
      const rerender = await first();
      let read!: () => void;
      agentMock.mockReturnValue(new Promise((_, reject) => (read = () => reject(new WorkspaceApiError('/agents/a-quill', 500)))));
      await act(async () => stream.onDone());
      await loseAnswer('go on');
      await act(async () => read());
      saved('go on', {}, [{ kind: 'agent', id: 'a-1', text: 'First half.', at: '' }]);
      rerender(<Shell version={1} />);
      await act(async () => {});
      await awayAndBack();
      expect(places('go on')).toEqual({ chat: 1, box: 'go on' });
    });

    it('after a reply that broke off', async () => {
      const rerender = await first();
      await act(async () => stream.onError('We lost the connection.'));
      await second(rerender);
    });

    it.each(['couldn’t read', 'is reading'])('and somebody else wrote them, while the page %s the chat', async (how) => {
      const { rerender } = render(<Shell />);
      await screen.findByText(`in ${HERE}`);
      let fail!: () => void;
      agentMock.mockReturnValueOnce(new Promise((_, reject) => (fail = () => reject(new WorkspaceApiError('/agents/a-quill', 500)))));
      rerender(<Shell version={1} />);
      saved('go on');
      if (how === 'couldn’t read') await act(async () => fail());
      await loseAnswer('go on');
      await act(async () => fail());
      await awayAndBack();
      expect(places('go on')).toEqual({ chat: 1, box: 'go on' });
    });
  });

  describe('when it looked lost and the page went elsewhere before it read the chat again', () => {
    it('is only in the chat', async () => {
      await show();
      await loseAnswer('look at this');
      saved('look at this');
      await awayAndBack();
      expect(places('look at this')).toEqual({ chat: 1, box: '' });
    });

    it('also from another page', async () => {
      const view = render(<Shell />);
      await screen.findByText(`in ${HERE}`);
      await loseAnswer('look at this');
      saved('look at this');
      view.unmount();
      render(<Shell />);
      await screen.findByText('look at this');
      expect(places('look at this')).toEqual({ chat: 1, box: '' });
    });

    it('also when it looked lost only then', async () => {
      await show();
      type('look at this');
      let fail!: () => void;
      sendMock.mockReturnValueOnce(new Promise((_, reject) => (fail = () => reject(failed))));
      WAYS.Enter();
      shell.open(LAST);
      await screen.findByText(`in ${LAST}`);
      await act(async () => fail());
      saved('look at this');
      shell.open(HERE);
      await screen.findByText(`in ${HERE}`);
      expect(places('look at this')).toEqual({ chat: 1, box: '' });
    });

    it('and takes nothing with it that was typed since', async () => {
      await show();
      await loseAnswer('look at this');
      type('and this');
      saved('look at this');
      await awayAndBack();
      expect(places('look at this')).toEqual({ chat: 1, box: 'and this' });
    });

    it.each(['before', 'only while'])('but it is in the box of another chat that has the same words, when its own was gone %s it went', async (when) => {
      agentMock.mockImplementation(async (_id, conversationId = LAST) => {
        const read = chat(conversationId);
        return conversationId === LAST ? { ...read, thread: [...read.thread, { kind: 'user', id: 'u-other', text: 'look at this' }] } : read;
      });
      const { rerender } = render(<Shell chatCommand={{ nonce: 1, agentId: 'a-quill', kind: 'open', conversationId: HERE }} />);
      await screen.findByText(`in ${HERE}`);
      rerender(<Shell />);
      if (when === 'before') {
        await loseAnswer('look at this');
        const read = agentMock.getMockImplementation()!;
        agentMock.mockImplementation(async (id, conversationId) => {
          if (conversationId === HERE) throw new WorkspaceApiError('/agents/a-quill', 404);
          return read(id, conversationId);
        });
      } else {
        type('look at this');
        let fail!: () => void;
        sendMock.mockReturnValueOnce(new Promise((_, reject) => (fail = () => reject(new WorkspaceApiError('/api/chat/messages', 404)))));
        WAYS.Enter();
        shell.open(LAST);
        await screen.findByText(`in ${LAST}`);
        await act(async () => fail());
      }
      rerender(<Shell version={1} />);
      await screen.findByText(`in ${LAST}`);
      await act(async () => {});
      expect(places('look at this')).toEqual({ chat: 1, box: 'look at this' });
    });
  });

  it('when it was the first one an agent ever got', async () => {
    agentMock.mockImplementation(async () => ({ ...chat(LAST), conversationId: null, thread: [], past: [] }));
    const { rerender } = render(<Shell />);
    await waitFor(() => expect(field()).toBeInTheDocument());
    await loseAnswer('look at this');
    agentMock.mockImplementation(async () => ({
      ...chat('c-first'),
      thread: [{ kind: 'user', id: 'u-1', text: 'look at this' }, { kind: 'agent', id: 'a-1', text: 'Done.', at: '' }],
    }));
    rerender(<Shell version={1} />);
    await screen.findByText('Done.');
    expect(places('look at this')).toEqual({ chat: 1, box: '' });
    expect(screen.queryByRole('button', RESEND)).toBeNull();
    shell.newChat();
    expect(box()).toBe('');
  });

  it.each(['another chat', 'another page'])('and is there, with its reply, after a look at %s while it was on its way', async (where) => {
    let show!: (isHere: boolean) => void;
    function Page() {
      const [isHere, setIsHere] = useState(true);
      const [version, setVersion] = useState(0);
      show = (next) => act(() => setIsHere(next));
      return isHere ? <Shell version={version} onChanged={() => setVersion((n) => n + 1)} /> : null;
    }
    render(<Page />);
    await screen.findByText(`in ${HERE}`);
    type('look at this');
    let land!: () => void;
    sendMock.mockReturnValueOnce(new Promise((resolve) => (land = () => resolve({ conversationId: HERE, reqId: 'r-sent' }))));
    WAYS.Enter();
    if (where === 'another chat') await awayAndBack();
    else {
      show(false);
      show(true);
      await screen.findByText(`in ${HERE}`);
    }
    await act(async () => {});
    expect(places('look at this')).toEqual({ chat: 0, box: '' });
    saved('look at this', {}, [], { liveReqId: 'r-sent' });
    await act(async () => land());
    expect(places('look at this')).toEqual({ chat: 1, box: '' });
    act(() => stream.onText('On it.'));
    expect(screen.getByText('On it.')).toBeInTheDocument();
    expect(streamMock).toHaveBeenCalledOnce();
  });
});

describe('words for a chat that takes none', () => {
  /** The last chat came from Slack, so there is no message box in it. */
  const slack = (id: string, gone?: string) =>
    agentMock.mockImplementation(async (_id, conversationId = LAST) => {
      if (conversationId === gone) throw new WorkspaceApiError('/agents/a-quill', 404);
      return { ...chat(conversationId), ...(conversationId === id ? { origin: 'slack' as const } : {}) };
    });
  const wholeDraft = async () => {
    vi.mocked(uploadAttachment).mockReset().mockResolvedValue({ attachmentId: 'att-1', sizeBytes: 1, mediaType: 'application/pdf', displayName: 'notes.pdf', expiresAt: '' });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'notes.pdf', { type: 'application/pdf' })] } });
    await screen.findByText('Ready to send');
    act(() => pickSkill(chatPlace('a-quill', HERE), QUOTES));
    type('half a thought');
  };
  const isInTheNewChat = () => {
    expect(field()).toHaveValue('half a thought');
    expect(screen.getByRole('button', { name: 'Remove notes.pdf' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Compare quotes' })).toBeInTheDocument();
  };

  it.each([
    { what: 'their chat is gone and a Slack one comes instead', there: LAST, gone: HERE },
    { what: 'their chat turns out to be from Slack', there: HERE, gone: undefined },
  ])('wait in a new chat when $what', async ({ there, gone }) => {
    const { rerender } = render(<Shell />);
    await screen.findByText(`in ${HERE}`);
    await wholeDraft();
    slack(there, gone);
    rerender(<Shell version={1} />);
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(screen.getByText(`in ${there}`)).toBeInTheDocument();
    shell.newChat();
    isInTheNewChat();
  });

  it('also when their chat was only going to be opened, from a Slack one', async () => {
    slack(LAST);
    render(<Shell />);
    await screen.findByText(`in ${LAST}`);
    act(() => pickSkill(chatPlace('a-quill', HERE), QUOTES));
    agentMock.mockRejectedValueOnce(new WorkspaceApiError('/agents/a-quill', 404));
    shell.open(HERE);
    await screen.findByText(/We could not open that conversation/);
    shell.newChat();
    expect(screen.getByRole('button', { name: 'Remove Compare quotes' })).toBeInTheDocument();
  });

  it('also when it turns out to be from Slack only once it is opened', async () => {
    await show();
    await wholeDraft();
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    slack(HERE);
    shell.open(HERE);
    await screen.findByText(`in ${HERE}`);
    expect(screen.queryByRole('textbox')).toBeNull();
    shell.newChat();
    isInTheNewChat();
  });

  const refused = () => new ConversationReadOnlyError('/api/chat/messages');

  it('are in the new chat when theirs refused them', async () => {
    await show();
    await wholeDraft();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ skills: [{ ...QUOTES, description: '' }] })));
    sendMock.mockRejectedValueOnce(refused());
    WAYS.Enter();
    await screen.findByText(CONVERSATION_READ_ONLY);
    shell.newChat();
    isInTheNewChat();
    vi.unstubAllGlobals();
  });

  it('are in the new chat too when theirs refused them with another one on screen', async () => {
    await show();
    type('half a thought');
    let fail!: () => void;
    sendMock.mockReturnValueOnce(new Promise((_, reject) => (fail = () => reject(refused()))));
    WAYS.Enter();
    shell.open(LAST);
    await screen.findByText(`in ${LAST}`);
    await act(async () => fail());
    expect(field()).toHaveValue('');
    shell.newChat();
    expect(field()).toHaveValue('half a thought');
  });

  it('are in the box of the chat that the next message starts', async () => {
    await show();
    type('half a thought');
    sendMock.mockRejectedValueOnce(refused());
    WAYS.Enter();
    await screen.findByText(CONVERSATION_READ_ONLY);
    type('and this');
    WAYS.Enter();
    await screen.findByText('in c-new');
    expect(sendMock.mock.calls[1]![0]).toEqual({ agentId: 'a-quill', conversationId: null, text: 'and this' });
    expect(field()).toHaveValue('half a thought');
  });
});
