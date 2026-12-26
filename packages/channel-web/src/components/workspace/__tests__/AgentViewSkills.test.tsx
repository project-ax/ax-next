/**
 * A message with skills picked for it, from the chat's box to the agent: what the agent gets, what the person sees of
 * it, and that a pick is never lost, sent twice, or sent to another chat.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { shared, skill, skillsServer, type SkillsServer } from '@/components/skills/__tests__/skills-server';
import { uploadAttachment } from '@/lib/attachment-upload';
import type { SidebarChatCommand } from '@/lib/sidebar-chats';
import { shownText } from '@/lib/skill-line';
import { resetSkillOffers } from '@/lib/skill-offers';
import type { PickedSkill } from '@/lib/skill-picks';
import { workspaceApi, WorkspaceApiError, type AgentDetail, type ThreadMessage } from '@/lib/workspace-api';
import { changeDraft, chatPlace, pickSkill, readDraft, resetDraftsForTest } from '@/lib/workspace-draft-store';
import { AgentView } from '../AgentView';
import { composerAnnouncer } from './composer-announcer';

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
    },
  };
});
vi.mock('@/lib/attachment-upload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/attachment-upload')>()),
  uploadAttachment: vi.fn(),
}));

const agentMock = vi.mocked(workspaceApi.agent);
const sendMock = vi.mocked(workspaceApi.sendMessage);

const HERE = 'c-here';
const LAST = 'c-last';
const QUOTES = skill('compare-quotes', { title: 'Compare quotes' });
const VOICE = shared('brand-voice', 'Noor', { title: 'Brand voice' });
const TRIAGE = shared('ticket-triage', 'Noor', { title: 'Ticket triage' });
const failed = new WorkspaceApiError('/api/chat/messages', 503);

/** What the host has of each chat. */
let threads: Record<string, ThreadMessage[]>;
let server: SkillsServer;
let stream!: Parameters<typeof workspaceApi.streamReply>[1];
let warn: MockInstance;

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  resetDraftsForTest();
  resetSkillOffers();
  server = skillsServer([QUOTES, VOICE, TRIAGE]);
  threads = Object.fromEntries([HERE, LAST].map((id) => [id, [{ kind: 'user', id, text: `in ${id}` }]]));
  agentMock.mockReset().mockImplementation(async (_id, conversationId = HERE): Promise<AgentDetail> => ({
    agent: { id: 'a-quill', name: 'Quill', state: 'resting', now: null, counter: null, startedAt: null, stoppedReason: null },
    conversationId,
    thread: threads[conversationId] ?? [],
    decisions: { status: 'ok' },
    past: Object.keys(threads).map((id) => ({ id, title: id, lastActivityAt: '2026-12-25T09:00:00Z' })),
    memory: { rules: { status: 'unavailable', doc: null } },
  }));
  sendMock.mockReset().mockImplementation(async ({ conversationId, text }) => {
    const id = conversationId ?? 'c-new';
    const shown = shownText(text);
    const kept = (threads[id] ??= []);
    kept.push({ kind: 'user', id: `m-${kept.length}`, text: shown, ...(shown === text.trim() ? {} : { asSent: text }) });
    return { conversationId: id, reqId: `r-${kept.length}` };
  });
  vi.mocked(workspaceApi.streamReply).mockReset().mockImplementation((_reqId, handlers) => {
    stream = handlers;
    return new Promise(() => {});
  });
});
afterEach(() => {
  warn.mockRestore();
  vi.unstubAllGlobals();
});

let shell!: { open: (conversationId: string) => void; newChat: () => void };
function Shell(over: Partial<ComponentProps<typeof AgentView>>) {
  const [command, setCommand] = useState<SidebarChatCommand | null>(null);
  const ask = (c: { kind: 'open'; conversationId: string } | { kind: 'new' }) =>
    act(() => setCommand({ nonce: Math.random(), agentId: 'a-quill', ...c }));
  shell = { open: (conversationId) => ask({ kind: 'open', conversationId }), newChat: () => ask({ kind: 'new' }) };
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
      {...over}
    />
  );
}

async function show(...picked: PickedSkill[]) {
  const view = render(<Shell />);
  await screen.findByText(`in ${HERE}`);
  act(() => picked.forEach((s) => pickSkill(chatPlace('a-quill', HERE), s)));
  return view;
}
const field = () => screen.getByRole('textbox', { name: 'Message Quill' });
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const press = () => fireEvent.click(screen.getByRole('button', { name: 'Send' }));
const tags = () => {
  const list = screen.queryByRole('list', { name: 'Skills to use' });
  return list === null ? [] : within(list).getAllByRole('listitem').map((i) => i.textContent);
};
const sent = () => sendMock.mock.calls.map(([m]) => ({ to: m.conversationId, text: m.text }));
const went = (times = 1) => waitFor(() => expect(sendMock).toHaveBeenCalledTimes(times));
const goTo = async (id: string) => {
  shell.open(id);
  await screen.findByText(`in ${id}`);
};
/** What is on the page once, where a person sees it: the chat's announcer may say it too. */
const seen = (text: string | RegExp) => screen.queryAllByText((_t, el) => el !== null && el.closest('[role="status"]') === null
  && [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE) && (typeof text === 'string' ? el.textContent === text : text.test(el.textContent ?? '')));
/** The list of skills is asked for, and answered when the test says so. */
function holdList() {
  let letGo!: () => void;
  const until = new Promise<null>((resolve) => (letGo = () => resolve(null)));
  server.intercept = (_method, path) => (path === '/api/skills' ? until : null);
  return () => act(async () => letGo());
}
const ONE_GONE = '“Brand voice” isn’t there any more, so your message went without it.';

describe('what is sent', () => {
  it('asks the agent for them above the words, and shows the person their words, live and after a reload', async () => {
    const view = await show(QUOTES, VOICE, TRIAGE);
    type('Which quote is better?');
    press();
    await went();
    expect(sent()).toEqual([{ to: HERE, text: 'Use the skills “Compare quotes”, “Brand voice” and “Ticket triage”.\n\nWhich quote is better?' }]);
    expect(seen('Which quote is better?')).toHaveLength(1);
    expect(screen.queryByText(/Use the skills/)).toBeNull();
    expect(field()).toHaveValue('');
    expect(tags()).toEqual([]);

    await act(async () => {
      stream.onText('The second.');
      stream.onDone();
    });
    await waitFor(() => expect(agentMock.mock.calls.length).toBeGreaterThan(1));
    expect(seen('Which quote is better?')).toHaveLength(1);
    view.unmount();
    render(<Shell />);
    expect(await screen.findByText('Which quote is better?')).toBeInTheDocument();
    expect(screen.queryByText(/Use the skills/)).toBeNull();
    expect(tags()).toEqual([]);
  });

  it('goes with no words at all, and then shows the line', async () => {
    await show(QUOTES);
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    fireEvent.keyDown(field(), { key: 'Enter' });
    await went();
    expect(sent()).toEqual([{ to: HERE, text: 'Use the skill “Compare quotes”.' }]);
    expect(seen('Use the skill “Compare quotes”.')).toHaveLength(1);
  });

  it('takes a file along, with no words either', async () => {
    vi.mocked(uploadAttachment).mockResolvedValue({ attachmentId: 'att-1', sizeBytes: 1, mediaType: 'application/pdf', displayName: 'notes.pdf', expiresAt: '' });
    await show();
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'notes.pdf', { type: 'application/pdf' })] } });
    await screen.findByText('Ready to send');
    press();
    expect(sendMock).not.toHaveBeenCalled();
    act(() => pickSkill(chatPlace('a-quill', HERE), QUOTES));
    press();
    await went();
    expect(sendMock).toHaveBeenCalledWith({ agentId: 'a-quill', conversationId: HERE, text: 'Use the skill “Compare quotes”.', attachmentIds: ['att-1'] });
  });

  it('shows all of what somebody typed that looks like our line', async () => {
    const typed = 'Use the skill “Compare quotes”.\n\nIs that what I should write?';
    await show();
    type(typed);
    press();
    await went();
    expect(shownText(sent()[0]!.text)).toBe(typed);
    expect(sent()[0]!.text.trim()).toBe(typed);
    expect(seen(typed)).toHaveLength(1);
    await act(async () => stream.onDone());
    expect(seen(typed)).toHaveLength(1);
  });

  it('goes once, however often Send is pressed', async () => {
    const answer = holdList();
    await show(QUOTES);
    type('Which one?');
    const send = screen.getByRole('button', { name: 'Send' });
    act(() => {
      send.click();
      send.click();
    });
    fireEvent.keyDown(field(), { key: 'Enter' });
    // It is in the chat at once, though we are still looking.
    expect(seen('Which one?')).toHaveLength(1);
    expect(sendMock).not.toHaveBeenCalled();
    await answer();
    await went();
    expect(sent()).toHaveLength(1);
  });

  it('starts a new chat, whose next message has none of them', async () => {
    await show();
    shell.newChat();
    act(() => pickSkill(chatPlace('a-quill', null), QUOTES));
    type('Which one?');
    press();
    await went();
    expect(sent()).toEqual([{ to: null, text: 'Use the skill “Compare quotes”.\n\nWhich one?' }]);
    // It has its id, with the reply on its way.
    expect(tags()).toEqual([]);
    await act(async () => stream.onDone());
    type('And why?');
    press();
    await went(2);
    expect(sent()[1]).toEqual({ to: 'c-new', text: 'And why?' });
  });
});

describe('a skill that went away in the meantime', () => {
  it('is left out, and we say so', async () => {
    await show(QUOTES, VOICE);
    server.skills = [QUOTES, TRIAGE];
    type('Which one?');
    press();
    await went();
    expect(sent()).toEqual([{ to: HERE, text: 'Use the skill “Compare quotes”.\n\nWhich one?' }]);
    await waitFor(() => expect(seen(ONE_GONE)).toHaveLength(1));
    expect(screen.getByText(ONE_GONE, { selector: '[role="status"] *, [role="status"]' })).toBeInTheDocument();
    // It was about that message.
    await act(async () => stream.onDone());
    expect(seen(ONE_GONE)).toHaveLength(1);
    type('Thanks');
    press();
    await went(2);
    expect(screen.queryByText(ONE_GONE)).toBeNull();
  });

  it('is left out when they are all gone, and the words go', async () => {
    await show(VOICE, TRIAGE);
    server.skills = [QUOTES];
    type('Which one?');
    press();
    await went();
    expect(sent()).toEqual([{ to: HERE, text: 'Which one?' }]);
    await waitFor(() => expect(seen('“Brand voice” and “Ticket triage” aren’t there any more, so your message went without them.')).toHaveLength(1));
    await goTo(LAST);
    expect(seen(/any more/)).toHaveLength(0);
  });

  it('is asked for by the name it has now', async () => {
    await show(QUOTES);
    server.skills = [{ ...QUOTES, title: 'Compare offers' }];
    type('Which one?');
    press();
    await went();
    expect(sent()[0]!.text).toBe('Use the skill “Compare offers”.\n\nWhich one?');
  });

  it.each([
    { picked: [VOICE], says: 'That skill isn’t there any more, so nothing was sent.' },
    { picked: [VOICE, TRIAGE], says: 'Those skills aren’t there any more, so nothing was sent.' },
  ])('keeps the message when it was nothing else, and says so ($says)', async ({ picked, says }) => {
    await show(...picked);
    server.skills = [QUOTES];
    press();
    await waitFor(() => expect(seen(says)).toHaveLength(1));
    expect(sendMock).not.toHaveBeenCalled();
    expect(tags()).toEqual(picked.map((s) => s.title));
    expect(screen.queryByText(/Use the skill/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resend' })).toBeNull();
    // What to do about it is up to them, and then it is old news.
    for (const s of picked) fireEvent.click(screen.getByRole('button', { name: `Remove ${s.title}` }));
    expect(seen(says)).toHaveLength(0);
    type('Which one?');
    press();
    await went();
    expect(sent()).toEqual([{ to: HERE, text: 'Which one?' }]);
  });

  it('is asked for all the same when we can’t look', async () => {
    await show(QUOTES, VOICE);
    server.intercept = (_method, path) => (path === '/api/skills' ? new Response(null, { status: 500 }) : null);
    type('Which one?');
    press();
    await went();
    expect(sent()[0]!.text).toBe('Use the skills “Compare quotes” and “Brand voice”.\n\nWhich one?');
  });
});

describe('a message that didn’t go out', () => {
  it('can be sent again, with what is there by then', async () => {
    await show(QUOTES, VOICE);
    type('Which one?');
    sendMock.mockRejectedValueOnce(failed);
    press();
    const again = await screen.findByRole('button', { name: 'Resend' });
    expect(sent()).toHaveLength(1);
    server.skills = [QUOTES];
    fireEvent.click(again);
    await went(2);
    expect(sent()[1]).toEqual({ to: HERE, text: 'Use the skill “Compare quotes”.\n\nWhich one?' });
    await waitFor(() => expect(seen(ONE_GONE)).toHaveLength(1));
    expect(seen('Which one?')).toHaveLength(1);
  });

  it('is back in the box, tags and all, when nothing is left of it to send again', async () => {
    await show(VOICE);
    sendMock.mockRejectedValueOnce(failed);
    press();
    const again = await screen.findByRole('button', { name: 'Resend' });
    server.skills = [];
    fireEvent.click(again);
    await waitFor(() => expect(seen('That skill isn’t there any more, so nothing was sent.')).toHaveLength(1));
    expect(tags()).toEqual(['Brand voice']);
    expect(screen.queryByRole('button', { name: 'Resend' })).toBeNull();
    expect(sendMock).toHaveBeenCalledOnce();
  });

  it.each(['another chat', 'another page'])('is back in the box after a look at %s, with its tags', async (where) => {
    const view = await show(QUOTES, VOICE);
    type('Which one?');
    sendMock.mockRejectedValueOnce(failed);
    press();
    await screen.findByRole('button', { name: 'Resend' });
    expect(tags()).toEqual([]);
    if (where === 'another chat') {
      await goTo(LAST);
      expect(tags()).toEqual([]);
      await goTo(HERE);
    } else {
      view.unmount();
      await show();
    }
    expect(field()).toHaveValue('Which one?');
    expect(tags()).toEqual(['Compare quotes', 'Brand voice']);
  });

  it('is asked for again to the letter when it did reach the chat', async () => {
    await show(QUOTES);
    type('Which one?');
    press();
    await went();
    await act(async () => stream.onError('We lost the connection.'));
    server.skills = [];
    fireEvent.click(await screen.findByRole('button', { name: 'Resend' }));
    await went(2);
    expect(sent()[1]).toEqual(sent()[0]);
  });
});

describe('moving to another chat', () => {
  it('leaves the picks where they were made', async () => {
    await show(QUOTES);
    await goTo(LAST);
    expect(tags()).toEqual([]);
    act(() => pickSkill(chatPlace('a-quill', LAST), VOICE));
    await goTo(HERE);
    expect(tags()).toEqual(['Compare quotes']);
    await goTo(LAST);
    expect(tags()).toEqual(['Brand voice']);
  });

  it.each(['another chat', 'another page'])('while we look still sends it, once, where it was written (%s)', async (where) => {
    const answer = holdList();
    const view = await show(QUOTES, VOICE);
    server.skills = [QUOTES];
    type('Which one?');
    press();
    if (where === 'another chat') {
      await goTo(LAST);
      expect(seen('Which one?')).toHaveLength(0);
    } else view.unmount();
    await answer();
    await went();
    expect(sent()).toEqual([{ to: HERE, text: 'Use the skill “Compare quotes”.\n\nWhich one?' }]);
    if (where === 'another chat') {
      expect(seen('Which one?')).toHaveLength(0);
      expect(seen(ONE_GONE)).toHaveLength(0);
      expect(field()).toBeEnabled();
      await goTo(HERE);
    } else await show();
    expect(field()).toHaveValue('');
    expect(tags()).toEqual([]);
    expect(seen('Which one?')).toHaveLength(1);
  });

  it('while we look finds it back where it was written when nothing is left of it', async () => {
    const answer = holdList();
    await show(VOICE);
    server.skills = [];
    press();
    await goTo(LAST);
    await answer();
    expect(sendMock).not.toHaveBeenCalled();
    expect(tags()).toEqual([]);
    expect(seen(/nothing was sent/)).toHaveLength(0);
    await goTo(HERE);
    expect(tags()).toEqual(['Brand voice']);
    expect(seen('That skill isn’t there any more, so nothing was sent.')).toHaveLength(1);
  });
});

it('a message from the start page the host never kept is back in the box, with what was picked', async () => {
  const written = { text: 'Which one?', files: [], skills: [QUOTES] };
  render(<Shell pendingReply={{ reqId: 'r-1', conversationId: HERE, text: 'Use the skill “Compare quotes”.\n\nWhich one?', attachments: [], written, leftOut: ['Brand voice'] }} />);
  await waitFor(() => expect(seen('Which one?')).toHaveLength(1));
  expect(seen(ONE_GONE)).toHaveLength(1);
  await act(async () => stream.onError('Gmail isn’t signed in yet.', { messageNotSaved: true }));
  await goTo(LAST);
  expect(readDraft(chatPlace('a-quill', HERE))).toMatchObject({ text: 'Which one?', skills: [{ id: QUOTES.id, mine: true, title: 'Compare quotes' }] });
});

it('and is only in the chat when it turns out that the host did keep it', async () => {
  const written = { text: 'Which one?', files: [], skills: [QUOTES] };
  const text = 'Use the skill “Compare quotes”.\n\nWhich one?';
  render(<Shell pendingReply={{ reqId: 'r-1', conversationId: HERE, text, attachments: [], written }} />);
  await waitFor(() => expect(seen('Which one?')).toHaveLength(1));
  await act(async () => stream.onError('Gmail isn’t signed in yet.', { messageNotSaved: true }));
  threads[HERE]!.push({ kind: 'user', id: 'm-1', text: 'Which one?', asSent: text });
  await goTo(LAST);
  await goTo(HERE);
  expect(seen('Which one?')).toHaveLength(1);
  expect(field()).toHaveValue('');
  expect(tags()).toEqual([]);
});

it('what a message from the start page went without is said once the voice that says it is there', async () => {
  const changes: MutationRecord[] = [];
  const watch = new MutationObserver((records) => changes.push(...records));
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  const written = { text: 'Which one?', files: [], skills: [QUOTES] };
  render(<Shell pendingReply={{ reqId: 'r-1', conversationId: HERE, text: 'Which one?', attachments: [], written, leftOut: ['Brand voice'] }} />);
  await waitFor(() => expect(composerAnnouncer()).toHaveTextContent(ONE_GONE));
  changes.push(...watch.takeRecords());
  watch.disconnect();
  expect(changes.filter(({ target }) => composerAnnouncer().contains(target))).not.toEqual([]);
});

it('what a message went without is said once, and not again after something else was', async () => {
  await show(QUOTES, VOICE);
  server.skills = [QUOTES, TRIAGE];
  type('Which one?');
  press();
  await waitFor(() => expect(composerAnnouncer()).toHaveTextContent(ONE_GONE));
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  await waitFor(() => expect(composerAnnouncer()).toHaveTextContent('Stopping.'));
  await act(async () => stream.onError('We lost the connection.'));
  expect(composerAnnouncer()).toBeEmptyDOMElement();
  // On the page it stays: it is about that message.
  expect(seen(ONE_GONE)).toHaveLength(1);
});

it('a permission or a file on its way holds the picks too, and they wait', async () => {
  await show(QUOTES);
  changeDraft(chatPlace('a-quill', HERE), () => ({ files: [{ id: 'f', file: new File(['x'], 'a.pdf'), name: 'a.pdf', contentType: 'application/pdf', status: 'uploading', progress: 0, attachmentId: null, message: null }] }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled());
  fireEvent.keyDown(field(), { key: 'Enter' });
  expect(sendMock).not.toHaveBeenCalled();
  expect(tags()).toEqual(['Compare quotes']);
});
