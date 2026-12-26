/**
 * A message whose answer got lost can have arrived all the same. Nobody knows until its chat is read, so Resend reads it
 * first: what a person wrote is in the chat once, and never gone from the page.
 *
 * The host here keeps its chats, so a message that arrived is really in one of them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { workspaceApi, WorkspaceApiError, type AgentDetail, type ThreadMessage } from '@/lib/workspace-api';
import { uploadAttachment } from '@/lib/attachment-upload';
import { chatPlace, getDraft, pickSkill, readDraft, resetDraftsForTest, setDraft } from '@/lib/workspace-draft-store';
import type { SidebarChatCommand } from '@/lib/sidebar-chats';
import { AgentView } from '../AgentView';

vi.mock('@/lib/workspace-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workspace-api')>();
  const never = () => vi.fn(() => new Promise(() => {}));
  return {
    ...actual,
    workspaceApi: { ...actual.workspaceApi, agent: vi.fn(), rail: never(), connectors: never(), userFiles: never(), abilities: never(), sendMessage: vi.fn(), streamReply: vi.fn() },
  };
});
vi.mock('@/lib/attachment-upload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/attachment-upload')>()),
  uploadAttachment: vi.fn(),
}));

const agentMock = vi.mocked(workspaceApi.agent);
const sendMock = vi.mocked(workspaceApi.sendMessage);
const streamMock = vi.mocked(workspaceApi.streamReply);

interface Chat {
  id: string;
  thread: ThreadMessage[];
  /** The reply that is being written in it. */
  live: string | null;
}
/** The newest one is the first. */
let chats: Chat[];
/** What happens to the next message. */
let next: 'answered' | 'lost on the way' | 'arrives, and its answer is lost';
/** The host has a message a moment after it took it: not before the agent has started. */
let savesAtOnce: boolean;
let unread: boolean;
let turns: number;
const newest = (id: string) => chats.sort((a, b) => Number(b.id === id) - Number(a.id === id))[0]!;
const chat = (id: string) => chats.find((c) => c.id === id)!;
const said = (id: string) => chat(id).thread.flatMap((m) => (m.kind === 'user' ? [m.text] : []));
const reply = (id: string, text: string) => {
  chat(id).thread.push({ kind: 'agent', id: `a-${++turns}`, text, at: '2026-12-25T10:00:00.000Z' });
  chat(id).live = null;
};

const streams = new Map<string, Parameters<typeof workspaceApi.streamReply>[1]>();
/** The reply the page follows. */
const followed = () => streamMock.mock.lastCall?.[0];

const [BOATS, APPLES] = ['chat-boats', 'chat-apples'];
const QUESTION = 'Send the invoice to Harbor Dental';
const lost = new TypeError('Failed to fetch');

beforeEach(() => {
  resetDraftsForTest();
  turns = 0;
  streams.clear();
  next = 'answered';
  savesAtOnce = true;
  unread = false;
  chats = [BOATS, APPLES].map((id) => ({
    id,
    thread: [
      { kind: 'user', id: `u-${id}`, text: `Tell me about ${id}` },
      { kind: 'agent', id: `a-${id}`, text: `About ${id}.`, at: '2026-12-25T09:00:00.000Z' },
    ],
    live: null,
  }));
  agentMock.mockReset().mockImplementation(async (_id, conversationId): Promise<AgentDetail> => {
    if (unread) throw new WorkspaceApiError('/agents/a-quill', 500);
    const shown = conversationId === undefined ? (chats[0] ?? { id: null, thread: [], live: null }) : chat(conversationId);
    if (shown === undefined) throw new WorkspaceApiError('/agents/a-quill', 404);
    const [latest, ...past] = chats.map((c) => ({ id: c.id, title: `${c.id} title`, lastActivityAt: '2026-12-25T09:00:00Z' }));
    return {
      agent: { id: 'a-quill', name: 'Quill', state: 'resting', now: null, counter: null, startedAt: null, stoppedReason: null },
      conversationId: shown.id,
      liveReqId: shown.live,
      thread: [...shown.thread],
      decisions: { status: 'ok' },
      latest: latest ?? null,
      past,
      memory: { rules: { status: 'unavailable', doc: null } },
    };
  });
  sendMock.mockReset().mockImplementation(async ({ conversationId, text, attachmentIds = [] }) => {
    const how = next;
    next = 'answered';
    if (how === 'lost on the way') throw lost;
    turns += 1;
    const [id, reqId] = [conversationId ?? `chat-new-${turns}`, `req-${turns}`];
    if (conversationId === null) chats.push({ id, thread: [], live: null });
    newest(id).live = reqId;
    const save = () =>
      chat(id).thread.push({ kind: 'user', id: `u-${reqId}`, text, ...(attachmentIds.length > 0 ? { attachments: attachmentIds.map((attachmentId) => ({ attachmentId, displayName: attachmentId, mediaType: 'application/pdf' })) } : {}) } as ThreadMessage);
    if (savesAtOnce) save();
    else later = save;
    if (how !== 'answered') throw lost;
    return { conversationId: id, reqId };
  });
  streamMock.mockReset().mockImplementation((reqId, handlers) => {
    streams.set(reqId, handlers);
    return new Promise(() => {});
  });
});
let later: () => void;
afterEach(() => vi.restoreAllMocks());

let open!: (command: { kind: 'open'; conversationId: string } | { kind: 'new' }) => Promise<void>;
/** What the sidebar and the page show is read again, as it is whenever something happens. */
let readAgain!: () => Promise<void>;
/** `fromToday` is the chat a message from there has begun, and its words. */
function Shell({ fromToday }: { fromToday?: { conversationId: string; text: string } }) {
  const [command, setCommand] = useState<SidebarChatCommand | null>(null);
  const [version, setVersion] = useState(0);
  readAgain = () => act(async () => setVersion((n) => n + 1));
  open = async (c) => {
    await act(async () => setCommand({ nonce: Math.random(), agentId: 'a-quill', ...c }));
    if (c.kind === 'open') await screen.findByText(`About ${c.conversationId}.`);
  };
  return (
    <AgentView
      agentId="a-quill" tab="chat" onTab={() => {}} decisions={[]} threadGrants={[]} onGrantResolved={() => {}} onGranted={async () => true}
      onApprove={() => {}} onDismiss={() => {}} onUndo={() => {}} onBack={() => {}} decisionsError={null} version={version} onChanged={() => {}}
      chatCommand={command} onChatCommandConsumed={() => setCommand(null)}
      {...(fromToday === undefined ? {} : { pendingReply: { reqId: 'req-today', attachments: [], written: { text: fromToday.text, files: [], skills: [] }, ...fromToday } })}
    />
  );
}
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Quill' });
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const send = async (text: string, how: typeof next = 'answered') => {
  next = how;
  const before = sendMock.mock.calls.length;
  type(text);
  fireEvent.keyDown(field(), { key: 'Enter' });
  await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(before + 1));
  await act(async () => {});
};
const RESEND = { name: 'Resend' };
const resend = () => act(async () => screen.getByRole('button', RESEND).click());
/** How often it is in the chat on screen, and whether the box has it. */
const places = (text = QUESTION) => ({ chat: screen.queryAllByText(text, { ignore: 'textarea' }).length, box: field().value });
const strip = () => screen.queryAllByText(/didn’t finish|didn’t send/).length;
const show = async () => {
  render(<Shell />);
  await screen.findByText(`About ${BOATS}.`);
};
const UNREAD = 'We couldn’t refresh this chat just now, so we didn’t send anything again. Try again in a moment.';
const COULDNT_TELL = 'We couldn’t tell whether that reached Quill. Check its chats before sending again.';
const asked = () => screen.queryAllByText(COULDNT_TELL).length > 0;
const press = async () => {
  fireEvent.keyDown(field(), { key: 'Enter' });
  await act(async () => {});
};
/** The reply the page follows is over, and its chat is read again. */
const done = () => act(async () => streams.get(followed()!)!.onDone());
/** A file has its name for an id. */
const attach = async (name: string) => {
  vi.mocked(uploadAttachment).mockResolvedValueOnce({ attachmentId: name, sizeBytes: 1, mediaType: 'application/pdf', displayName: name, expiresAt: '' });
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], name, { type: 'application/pdf' })] } });
  await screen.findByText('Ready to send');
};
/** The files in the box. */
const attached = (chatId: string | null = BOATS) => readDraft(chatPlace('a-quill', chatId)).files.map((f) => f.name);

describe('Resend, for a message whose answer got lost', () => {
  it('sends it when it never arrived', async () => {
    await show();
    await send(QUESTION, 'lost on the way');
    await resend();
    expect(said(BOATS)).toEqual([`Tell me about ${BOATS}`, QUESTION]);
    await waitFor(() => expect(followed()).toBe('req-1'));
    expect(places()).toEqual({ chat: 1, box: '' });
  });

  it('shows the answer when it has one by now', async () => {
    await show();
    await send(QUESTION, 'arrives, and its answer is lost');
    reply(BOATS, 'The invoice is out.');
    await resend();
    expect(sendMock).toHaveBeenCalledOnce();
    expect(screen.getByText('The invoice is out.')).toBeInTheDocument();
    expect(places()).toEqual({ chat: 1, box: '' });
    expect(strip()).toBe(0);
  });

  it('follows the reply that is being written', async () => {
    await show();
    await send(QUESTION, 'arrives, and its answer is lost');
    await resend();
    await waitFor(() => expect(followed()).toBe('req-1'));
    act(() => streams.get('req-1')!.onText('Looking for'));
    expect(screen.getByText('Looking for')).toBeInTheDocument();
    expect(sendMock).toHaveBeenCalledOnce();
    expect(streamMock).toHaveBeenCalledOnce();
    expect(places()).toEqual({ chat: 1, box: '' });
    expect(strip()).toBe(0);
  });

  it('sends nothing while the host has taken it and not saved it yet', async () => {
    savesAtOnce = false;
    await show();
    await send(QUESTION, 'arrives, and its answer is lost');
    await resend();
    await waitFor(() => expect(followed()).toBe('req-1'));
    expect(sendMock).toHaveBeenCalledOnce();
    // It could still be somebody else's reply, so its words stay to be seen.
    expect(field()).toHaveValue(QUESTION);
    later();
    reply(BOATS, 'The invoice is out.');
    await act(async () => streams.get('req-1')!.onDone());
    expect(await screen.findByText('The invoice is out.')).toBeInTheDocument();
    expect(places()).toEqual({ chat: 1, box: '' });
  });

  it('asks for the answer again when that broke off, without its file: the chat has that', async () => {
    vi.mocked(uploadAttachment).mockReset().mockResolvedValue({ attachmentId: 'att-1', sizeBytes: 1, mediaType: 'application/pdf', displayName: 'notes.pdf', expiresAt: '' });
    await show();
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'notes.pdf', { type: 'application/pdf' })] } });
    await screen.findByText('Ready to send');
    await send(QUESTION, 'arrives, and its answer is lost');
    chat(BOATS).live = null;
    chat(BOATS).thread.push({ kind: 'error', id: 'e-1', reason: 'sandbox-crashed', at: '' });
    await resend();
    expect(sendMock.mock.calls.map(([m]) => m.attachmentIds)).toEqual([['att-1'], undefined]);
    await waitFor(() => expect(followed()).toBe('req-2'));
  });

  it('says so and sends nothing when the chat can’t be read, and can be pressed again', async () => {
    await show();
    await send(QUESTION, 'arrives, and its answer is lost');
    reply(BOATS, 'The invoice is out.');
    unread = true;
    await resend();
    expect(await screen.findByText(UNREAD)).toBeInTheDocument();
    expect(sendMock).toHaveBeenCalledOnce();
    expect(places()).toEqual({ chat: 1, box: '' });
    // It says all there is to say.
    expect(screen.queryByText('We couldn’t refresh this chat just now.')).toBeNull();
    expect(strip()).toBe(1);
    unread = false;
    await resend();
    expect(sendMock).toHaveBeenCalledOnce();
    expect(screen.getByText('The invoice is out.')).toBeInTheDocument();
    expect(strip()).toBe(0);
  });

  it('reads once however fast it is pressed', async () => {
    await show();
    await send(QUESTION, 'lost on the way');
    const [before, button] = [agentMock.mock.calls.length, screen.getByRole('button', RESEND)];
    await act(async () => {
      button.click();
      button.click();
    });
    expect(agentMock).toHaveBeenCalledTimes(before + 1);
    expect(said(BOATS).filter((t) => t === QUESTION)).toHaveLength(1);
  });

  it('leaves it in its own box when another chat is picked meanwhile', async () => {
    await show();
    await send(QUESTION, 'lost on the way');
    let read!: () => void;
    const held = new Promise<void>((resolve) => (read = resolve));
    const answer = agentMock.getMockImplementation()!;
    agentMock.mockImplementationOnce(async (...args) => held.then(() => answer(...args)));
    await resend();
    await open({ kind: 'open', conversationId: APPLES });
    await act(async () => read());
    expect(sendMock).toHaveBeenCalledOnce();
    expect(places()).toEqual({ chat: 0, box: '' });
    await open({ kind: 'open', conversationId: BOATS });
    expect(places()).toEqual({ chat: 0, box: QUESTION });
  });

  it('doesn’t take an older message with the same words for it', async () => {
    chat(BOATS).thread.push({ kind: 'user', id: 'u-old', text: 'go on' }, { kind: 'agent', id: 'a-old', text: 'First half.', at: '' });
    await show();
    await send('go on', 'lost on the way');
    await resend();
    expect(said(BOATS).filter((t) => t === 'go on')).toHaveLength(2);
  });

  // A chat is read again whenever a reply ends or somebody opens it, and that is when people write.
  it('knows it too when it went out while the page was still reading the chat', async () => {
    await show();
    await send('go on');
    reply(BOATS, 'First half.');
    let read!: () => void;
    const thread = [...chat(BOATS).thread];
    const answer = agentMock.getMockImplementation()!;
    agentMock.mockImplementationOnce(async (...args) => {
      const before = await answer(...args);
      await new Promise<void>((resolve) => (read = resolve));
      return { ...before, thread };
    });
    await act(async () => streams.get('req-1')!.onDone());
    await send(QUESTION, 'arrives, and its answer is lost');
    await act(async () => read());
    reply(BOATS, 'The invoice is out.');
    await resend();
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText('The invoice is out.')).toBeInTheDocument();
    expect(places()).toEqual({ chat: 1, box: '' });
  });

  it('leaves it to the person when it can’t tell the two apart', async () => {
    await show();
    // The page couldn't read the chat after the first one, so it doesn't know that one by its id.
    await send('go on');
    reply(BOATS, 'First half.');
    unread = true;
    await act(async () => streams.get('req-1')!.onDone());
    await send('go on', 'lost on the way');
    unread = false;
    await resend();
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText('First half.')).toBeInTheDocument();
    expect(places('go on')).toEqual({ chat: 1, box: 'go on' });
    expect(strip()).toBe(0);
    // They have been asked. Send is their answer.
    expect(asked()).toBe(true);
    await press();
    expect(sendMock).toHaveBeenCalledTimes(3);
    expect(field()).toHaveValue('');
  });
});

describe('Resend, for a message that was to begin a chat', () => {
  const begin = async (how: typeof next) => {
    await show();
    await open({ kind: 'new' });
    await send(QUESTION, how);
  };

  it('begins it when it never arrived', async () => {
    await begin('lost on the way');
    await resend();
    expect(chats).toHaveLength(3);
    expect(said('chat-new-1')).toEqual([QUESTION]);
  });

  it('goes to the chat it began', async () => {
    await begin('arrives, and its answer is lost');
    reply('chat-new-1', 'The invoice is out.');
    await resend();
    expect(sendMock).toHaveBeenCalledOnce();
    expect(chats).toHaveLength(3);
    expect(await screen.findByText('The invoice is out.')).toBeInTheDocument();
    expect(places()).toEqual({ chat: 1, box: '' });
    expect(strip()).toBe(0);
    // And that is where the next one goes.
    await send('Thanks');
    expect(said('chat-new-1')).toEqual([QUESTION, 'Thanks']);
  });

  it('does so too while the host hasn’t saved it yet', async () => {
    savesAtOnce = false;
    await begin('arrives, and its answer is lost');
    await resend();
    await waitFor(() => expect(followed()).toBe('req-1'));
    expect(sendMock).toHaveBeenCalledOnce();
    expect(field()).toHaveValue(QUESTION);
    later();
    reply('chat-new-1', 'The invoice is out.');
    await act(async () => streams.get('req-1')!.onDone());
    expect(await screen.findByText('The invoice is out.')).toBeInTheDocument();
    expect(places()).toEqual({ chat: 1, box: '' });
  });

  it('knows that chat though the sidebar has it by then, and what was typed since comes along', async () => {
    await begin('arrives, and its answer is lost');
    type('And the quote?');
    await readAgain();
    // Nobody is taken anywhere while they write.
    expect(places()).toEqual({ chat: 1, box: 'And the quote?' });
    reply('chat-new-1', 'The invoice is out.');
    await resend();
    expect(sendMock).toHaveBeenCalledOnce();
    expect(await screen.findByText('The invoice is out.')).toBeInTheDocument();
    expect(places()).toEqual({ chat: 1, box: 'And the quote?' });
  });

  it('knows it too when another message had begun one meanwhile', async () => {
    await begin('arrives, and its answer is lost');
    await send('And the quote?');
    expect(chats).toHaveLength(4);
    expect(field()).toHaveValue(QUESTION);
    reply(chats[1]!.id, 'About chat-new-1.');
    await open({ kind: 'open', conversationId: 'chat-new-1' });
    await open({ kind: 'new' });
    await open({ kind: 'open', conversationId: BOATS });
    expect(chats.map((c) => getDraft('a-quill', c.id))).toEqual(['', '', '', '']);
  });

  it.each(['Resend', 'the page by itself'])('also when it is the first one the agent ever got, and %s reads it', async (who) => {
    savesAtOnce = false;
    chats = [];
    render(<Shell />);
    await screen.findByRole('textbox', { name: 'Message Quill' });
    await send(QUESTION, 'arrives, and its answer is lost');
    if (who === 'Resend') await resend();
    else await readAgain();
    await waitFor(() => expect(followed()).toBe('req-1'));
    expect(field()).toHaveValue(QUESTION);
    later();
    reply('chat-new-1', 'The invoice is out.');
    await act(async () => streams.get('req-1')!.onDone());
    expect(await screen.findByText('The invoice is out.')).toBeInTheDocument();
    expect(sendMock).toHaveBeenCalledOnce();
    expect(places()).toEqual({ chat: 1, box: '' });
  });

  it('isn’t taken in by an older chat that begins with the same words', async () => {
    chats[0]!.thread[0] = { kind: 'user', id: 'u-old', text: QUESTION };
    await begin('lost on the way');
    await open({ kind: 'open', conversationId: BOATS });
    expect(getDraft('a-quill', null)).toBe(QUESTION);
    await open({ kind: 'new' });
    await send(QUESTION, 'lost on the way');
    await resend();
    expect(sendMock).toHaveBeenCalledTimes(3);
    expect(chats).toHaveLength(3);
  });

  it.each([
    ['asks once whether it began a chat they aren’t shown', 'arrives, and its answer is lost'],
    ['just sends it when no chat has begun since', 'lost on the way'],
  ] as const)('%s, with another chat the newest', async (_what, how) => {
    await show();
    await send('A long one');
    await open({ kind: 'new' });
    await send(QUESTION, how);
    // The other chat's answer is in by now.
    newest(BOATS);
    reply(BOATS, 'The long answer.');
    await resend();
    if (how === 'arrives, and its answer is lost') {
      expect(sendMock).toHaveBeenCalledTimes(2);
      expect(asked()).toBe(true);
      expect(places()).toEqual({ chat: 0, box: QUESTION });
      expect(strip()).toBe(0);
      await press();
    }
    expect(sendMock).toHaveBeenCalledTimes(3);
    expect(getDraft('a-quill', null)).toBe('');
  });

  it('is out of the box once the chat it began is opened', async () => {
    await begin('arrives, and its answer is lost');
    reply('chat-new-1', `About chat-new-1.`);
    await open({ kind: 'open', conversationId: BOATS });
    expect(getDraft('a-quill', null)).toBe(QUESTION);
    await open({ kind: 'open', conversationId: 'chat-new-1' });
    expect(places()).toEqual({ chat: 1, box: '' });
    expect(getDraft('a-quill', null)).toBe('');
  });
});

describe('Resend, for a reply that broke off', () => {
  const breakOff = async () => {
    await show();
    await send(QUESTION);
    act(() => streams.get('req-1')!.onText('Looking for'));
    await act(async () => streams.get('req-1')!.onError('We lost the connection.'));
  };

  it('shows the whole one when only the connection broke', async () => {
    await breakOff();
    reply(BOATS, 'Looking for it. The invoice is out.');
    await resend();
    expect(sendMock).toHaveBeenCalledOnce();
    expect(screen.getByText('Looking for it. The invoice is out.')).toBeInTheDocument();
    expect(screen.queryByText('Looking for')).toBeNull();
    expect(places()).toEqual({ chat: 1, box: '' });
    expect(strip()).toBe(0);
  });

  it('goes on with it when it is still being written', async () => {
    await breakOff();
    await resend();
    expect(sendMock).toHaveBeenCalledOnce();
    expect(streamMock).toHaveBeenCalledTimes(2);
    expect(streamMock).toHaveBeenLastCalledWith('req-1', expect.objectContaining({ resume: true }));
    act(() => streams.get('req-1')!.onText('Looking for it.'));
    expect(screen.getByText('Looking for it.')).toBeInTheDocument();
    expect(places()).toEqual({ chat: 1, box: '' });
  });

  it('asks again when the agent never finished it', async () => {
    await breakOff();
    chat(BOATS).live = null;
    chat(BOATS).thread.push({ kind: 'error', id: 'e-1', reason: 'sandbox-crashed', at: '' });
    await resend();
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(sendMock).toHaveBeenLastCalledWith({ agentId: 'a-quill', conversationId: BOATS, text: QUESTION });
  });

  // It was gone from the page until the next reply had ended.
  it('and what was asked stays in the chat when something else is sent instead', async () => {
    await breakOff();
    chat(BOATS).live = null;
    chat(BOATS).thread.push({ kind: 'error', id: 'e-1', reason: 'sandbox-crashed', at: '' });
    await send('Never mind');
    await waitFor(() => expect(followed()).toBe('req-2'));
    expect(places()).toEqual({ chat: 1, box: '' });
    expect(places('Never mind').chat).toBe(1);
  });
});

describe('a message whose answer got lost, when they go on without Resend', () => {
  it('is out of the box again once its chat has it', async () => {
    await show();
    await send(QUESTION, 'arrives, and its answer is lost');
    reply(BOATS, 'The invoice is out.');
    await send('And the quote?');
    // Nobody has looked yet.
    expect(field()).toHaveValue(QUESTION);
    reply(BOATS, 'That too.');
    await act(async () => streams.get(followed()!)!.onDone());
    expect(await screen.findByText('That too.')).toBeInTheDocument();
    expect(places()).toEqual({ chat: 1, box: '' });
  });

  it.each([
    ['typed after it', async () => { await send(QUESTION, 'arrives, and its answer is lost'); type('And the\n\nquote?'); }],
    ['begun before it', async () => {
      await send(QUESTION, 'arrives, and its answer is lost');
      await open({ kind: 'open', conversationId: APPLES });
      setDraft('a-quill', BOATS, 'And the\n\nquote?');
    }],
  ])('leaves the box to the words that were %s', async (_name, write) => {
    await show();
    await write();
    await open({ kind: 'open', conversationId: APPLES });
    reply(BOATS, 'The invoice is out.');
    await open({ kind: 'open', conversationId: BOATS });
    expect(screen.getByText('The invoice is out.')).toBeInTheDocument();
    expect(places()).toEqual({ chat: 1, box: 'And the\n\nquote?' });
  });

  it('and so do two of them', async () => {
    await show();
    await send(QUESTION, 'arrives, and its answer is lost');
    await send('And the quote?', 'arrives, and its answer is lost');
    type(`${field().value}\n\nOne more.`);
    await open({ kind: 'open', conversationId: APPLES });
    expect(getDraft('a-quill', BOATS)).toBe(`${QUESTION}\n\nOne more.\n\nAnd the quote?`);
    reply(BOATS, 'All done.');
    await open({ kind: 'open', conversationId: BOATS });
    expect(field()).toHaveValue('One more.');
    expect(within(document.body).getAllByText('And the quote?', { ignore: 'textarea' })).toHaveLength(1);
  });
});

// The box says nothing of what became of it, so there Send is what Resend is above.
describe('Send, once a message whose answer got lost is back in the box', () => {
  /** Another one was sent instead, and has its answer. */
  const back = async (how: typeof next) => {
    await show();
    await send(QUESTION, how);
    if (how !== 'lost on the way') reply(BOATS, 'The invoice is out.');
    await send('And the quote?');
    reply(BOATS, 'That too.');
  };

  it('doesn’t send what is in the chat already, though the page hasn’t read that yet', async () => {
    await back('arrives, and its answer is lost');
    agentMock.mockImplementationOnce(() => new Promise(() => {}));
    await done();
    expect(field()).toHaveValue(QUESTION);
    await press();
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText('The invoice is out.')).toBeInTheDocument();
    expect(places()).toEqual({ chat: 1, box: '' });
  });

  it('leaves what was typed besides for them to send', async () => {
    await back('arrives, and its answer is lost');
    agentMock.mockImplementationOnce(() => new Promise(() => {}));
    await done();
    type(`${QUESTION}\n\nToday, please.`);
    await press();
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(places()).toEqual({ chat: 1, box: 'Today, please.' });
    await press();
    expect(said(BOATS).slice(1)).toEqual([QUESTION, 'And the quote?', 'Today, please.']);
    expect(field()).toHaveValue('');
  });

  it('sends it when it never arrived, with one press', async () => {
    await back('lost on the way');
    await done();
    type(`${QUESTION}\n\nToday, please.`);
    await press();
    expect(said(BOATS).slice(1)).toEqual(['And the quote?', `${QUESTION}\n\nToday, please.`]);
    expect(field()).toHaveValue('');
  });

  it.each([
    ['asks them once when they wrote on in it and it is in the chat', 'arrives, and its answer is lost', 1],
    ['has nothing to ask when they wrote on in it and it isn’t', 'lost on the way', 0],
  ] as const)('%s', async (_what, how, asks) => {
    vi.mocked(uploadAttachment).mockReset();
    await show();
    await attach('march.pdf');
    await send(QUESTION, how);
    if (how !== 'lost on the way') reply(BOATS, 'The invoice is out.');
    await open({ kind: 'open', conversationId: APPLES });
    act(() => setDraft('a-quill', BOATS, `${QUESTION} today`));
    await open({ kind: 'open', conversationId: BOATS });
    // It is theirs as they wrote it, with its file.
    expect([field().value, attached()]).toEqual([`${QUESTION} today`, ['march.pdf']]);
    await press();
    expect(sendMock).toHaveBeenCalledTimes(asks === 1 ? 1 : 2);
    expect(asked()).toBe(asks === 1);
    if (asks === 1) await press();
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(field()).toHaveValue('');
  });

  it('sends nothing while the chat can’t be read, and says so', async () => {
    await back('lost on the way');
    await done();
    unread = true;
    await press();
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(field()).toHaveValue(QUESTION);
    expect(screen.getAllByText(UNREAD).length).toBeGreaterThan(0);
    unread = false;
    await press();
    expect(said(BOATS).slice(1)).toEqual(['And the quote?', QUESTION]);
  });

  it('sends nothing when the host has begun on something meanwhile, which can be this', async () => {
    await show();
    await send(QUESTION, 'lost on the way');
    await open({ kind: 'open', conversationId: APPLES });
    await open({ kind: 'open', conversationId: BOATS });
    expect(field()).toHaveValue(QUESTION);
    chat(BOATS).live = 'req-late';
    await press();
    await waitFor(() => expect(followed()).toBe('req-late'));
    expect(sendMock).toHaveBeenCalledOnce();
    expect(field()).toHaveValue(QUESTION);
  });

  it('asks them once when nobody can tell, and then does what they say', async () => {
    await show();
    await send('go on');
    reply(BOATS, 'First half.');
    unread = true;
    await done();
    await send('go on', 'lost on the way');
    unread = false;
    await open({ kind: 'open', conversationId: APPLES });
    await open({ kind: 'open', conversationId: BOATS });
    expect(field()).toHaveValue('go on');
    await press();
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText(COULDNT_TELL).length).toBeGreaterThan(0);
    expect(field()).toHaveValue('go on');
    await press();
    expect(said(BOATS).slice(1)).toEqual(['go on', 'go on']);
  });

  it.each([
    ['asks once too when it can have begun a chat', 'arrives, and its answer is lost', 1],
    ['has nothing to ask when no chat has begun since', 'lost on the way', 2],
  ] as const)('%s', async (_what, how, after) => {
    await show();
    await open({ kind: 'new' });
    await send(QUESTION, how);
    await open({ kind: 'open', conversationId: BOATS });
    await open({ kind: 'new' });
    expect(field()).toHaveValue(QUESTION);
    await press();
    expect(sendMock).toHaveBeenCalledTimes(after);
    if (after === 1) expect(screen.getAllByText(COULDNT_TELL).length).toBeGreaterThan(0);
    expect(field()).toHaveValue(after === 1 ? QUESTION : '');
  });
});

// Only what is in the chat for sure leaves the box. A message twice is there to be seen, and one that is gone isn't.
describe('a message that never arrived, with one like it sent after it', () => {
  const FILE_IT = 'Please file this one';
  const QUOTES = { id: 'compare-quotes', mine: true, title: 'Compare quotes' };
  beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => Response.json({ skills: [{ ...QUOTES, description: '' }] }))));
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['the same words', FILE_IT],
    ['only the same skill', ''],
  ])('stays, with its file, though the other one had %s', async (_what, words) => {
    const write = async (name: string) => {
      await attach(name);
      if (words === '') act(() => pickSkill(chatPlace('a-quill', BOATS), QUOTES));
    };
    await show();
    await write('march.pdf');
    await send(words, 'lost on the way');
    await write('april.pdf');
    await send(words);
    reply(BOATS, 'April is filed.');
    await done();
    expect(sendMock.mock.calls.map(([m]) => m.attachmentIds)).toEqual([['march.pdf'], ['april.pdf']]);
    expect(readDraft(chatPlace('a-quill', BOATS))).toMatchObject({ text: words, files: [{ name: 'march.pdf' }], skills: words === '' ? [QUOTES] : [] });
    await press();
    expect(chat(BOATS).thread.flatMap((m) => (m.kind === 'user' ? (m.attachments ?? []) : [])).map((f) => f.attachmentId)).toEqual(['april.pdf', 'march.pdf']);
    expect(attached()).toEqual([]);
  });

  it('is out of the box, and its file too, when it did arrive', async () => {
    await show();
    await attach('march.pdf');
    await send(FILE_IT, 'arrives, and its answer is lost');
    await attach('april.pdf');
    await send(FILE_IT);
    expect([field().value, attached()]).toEqual([FILE_IT, ['march.pdf']]);
    reply(BOATS, 'Both are filed.');
    await done();
    expect([places(FILE_IT), attached()]).toEqual([{ chat: 2, box: '' }, []]);
  });

  it('and one that goes out as it should is drawn once, with its file', async () => {
    await show();
    await attach('march.pdf');
    await send(FILE_IT);
    await readAgain();
    expect(places(FILE_IT).chat).toBe(1);
    expect(screen.getAllByTitle('march.pdf')).toHaveLength(1);
  });

  it.each([
    ['stays, and they are asked before it goes', 'lost on the way', 'go on', 1],
    ['is out of the box when both of them are there', 'arrives, and its answer is lost', '', 2],
  ] as const)('%s', async (_what, how, box, times) => {
    await show();
    await send('go on', how);
    await send('go on');
    reply(BOATS, 'The second half.');
    await done();
    expect(places('go on')).toEqual({ chat: times, box });
    if (box === '') return;
    await press();
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(asked()).toBe(true);
    await press();
    expect(said(BOATS).slice(1)).toEqual(['go on', 'go on']);
    expect(field()).toHaveValue('');
  });

  it('has nothing to do with one that went to another chat', async () => {
    await show();
    await send('go on', 'arrives, and its answer is lost');
    await open({ kind: 'open', conversationId: APPLES });
    await send('go on');
    reply(BOATS, 'The second half.');
    await open({ kind: 'open', conversationId: BOATS });
    expect(places('go on')).toEqual({ chat: 1, box: '' });
  });

  it.each(['here', 'from Today'])('stays too when it was to begin a chat, and the other one, sent %s, did', async (where) => {
    const { rerender } = render(<Shell />);
    await screen.findByText(`About ${BOATS}.`);
    await open({ kind: 'new' });
    await send(QUESTION, 'lost on the way');
    if (where === 'here') await send(QUESTION);
    else {
      chats.unshift({ id: 'chat-today', thread: [{ kind: 'user', id: 'u-today', text: QUESTION }], live: 'req-today' });
      await act(async () => rerender(<Shell fromToday={{ conversationId: 'chat-today', text: QUESTION }} />));
    }
    const began = chats[0]!.id;
    reply(began, 'The invoice is out.');
    await done();
    expect(await screen.findByText('The invoice is out.')).toBeInTheDocument();
    expect([null, began].map((id) => getDraft('a-quill', id)).filter((text) => text !== '')).toEqual([QUESTION]);
  });

  it('also in the box of the chat that something else began in its place', async () => {
    await show();
    await open({ kind: 'new' });
    await send(QUESTION, 'lost on the way');
    await send('And the quote?');
    await open({ kind: 'new' });
    await send(QUESTION);
    reply('chat-new-2', 'The invoice is out.');
    await done();
    expect(await screen.findByText('The invoice is out.')).toBeInTheDocument();
    expect(getDraft('a-quill', 'chat-new-1')).toBe(QUESTION);
  });
});
