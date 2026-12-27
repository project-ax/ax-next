/** Skills, from the shell's side: its two addresses, its sidebar row, and what Teach a skill starts. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { offer, shared, shareRequest, skill, skillsServer, type SkillsServer } from '@/components/skills/__tests__/skills-server';
import { LeaveGuardHost } from '@/lib/leave-guard';
import { resetSkillOffers } from '@/lib/skill-offers';
import { resetSharing } from '@/lib/skill-sharing';
import { UserProvider } from '@/lib/user-context';
import { workspaceApi } from '@/lib/workspace-api';
import { changeDraft, chatPlace, pickSkill, readDraft, resetDraftsForTest, setDraft, START_PAGE } from '@/lib/workspace-draft-store';
import { WorkspaceShell } from '../WorkspaceShell';
import { rail as railFixture } from './rail-fixture';

vi.mock('@/lib/workspace-api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/lib/workspace-api')),
  workspaceApi: {
    board: vi.fn(),
    agent: vi.fn(),
    sendMessage: vi.fn(),
    streamReply: vi.fn(),
    decisions: vi.fn(async () => ({ decisions: [] })),
    conversationDecisions: vi.fn(async () => ({ decisions: [] })),
    tasks: vi.fn(async () => ({ tasks: [], unavailableAgents: [] })),
    grants: vi.fn(async () => ({ grants: [] })),
    selfChanges: vi.fn(async () => ({ changes: [] })),
    rail: vi.fn(async () => railFixture()),
    memoryEvents: vi.fn(() => new Promise(() => {})),
    connectors: vi.fn(async () => ({ connectors: [], shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true })),
  },
}));

const agent = (id: string, name: string) => ({ id, name, state: 'resting' as const, now: null, counter: null, startedAt: null, stoppedReason: null });
const QUILL = agent('a-quill', 'Quill');
const TERN = agent('a-tern', 'Tern');

const agentDetail = async (id?: string, conversationId = 'c-now') => ({
  agent: id === TERN.id ? TERN : QUILL,
  conversationId,
  thread: conversationId === 'c-now' ? [{ kind: 'user' as const, id: 'n1', text: 'the live thread' }] : [],
  decisions: { status: 'ok' as const },
  past: [],
  memory: { rules: { status: 'unavailable' as const, doc: null } },
});

let server: SkillsServer;
beforeEach(() => {
  resetDraftsForTest();
  resetSkillOffers();
  resetSharing();
  window.history.replaceState(null, '', '/');
  server = skillsServer([skill('notes', { title: 'Meeting notes' }), shared('triage', 'Noor', { title: 'Ticket triage' })]);
  vi.mocked(workspaceApi.board).mockResolvedValue({ agents: [QUILL, TERN] });
  vi.mocked(workspaceApi.agent).mockImplementation(agentDetail);
});
afterEach(() => vi.unstubAllGlobals());

function renderAt(path: string, role: 'user' | 'admin' = 'user') {
  window.history.replaceState(null, '', path);
  return render(
    <UserProvider value={{ id: 'u1', email: 'u@example.com', name: 'Uma', role }}>
      <WorkspaceShell />
      <LeaveGuardHost />
    </UserProvider>,
  );
}

const title = (name: string) => screen.findByRole('heading', { level: 1, name });
const inSidebar = (name: string | RegExp) => screen.getByRole('button', { name });
function expectSkillsCurrent() {
  expect(inSidebar('Skills')).toHaveAttribute('aria-current', 'page');
  for (const other of [/^Today/, 'Tasks']) expect(inSidebar(other)).not.toHaveAttribute('aria-current');
}

describe('the Skills addresses', () => {
  it('open the list and a skill directly, with Skills current in the sidebar, and again after a reload', async () => {
    for (const [path, name] of [['/workspace/skills', 'Skills'], ['/workspace/skills/triage', 'Ticket triage']] as const) {
      for (const _load of ['first', 'reload']) {
        const { unmount } = renderAt(path);
        expect(await title(name)).toBeInTheDocument();
        expectSkillsCurrent();
        expect(window.location.pathname).toBe(path);
        unmount();
      }
    }
  });

  it('go from the sidebar to the list to a skill, and Back the same way', async () => {
    renderAt('/workspace');
    fireEvent.click(await screen.findByRole('button', { name: 'Skills' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Meeting notes' }));
    await title('Meeting notes');
    expect(window.location.pathname).toBe('/workspace/skills/notes');
    expectSkillsCurrent();
    act(() => window.history.back());
    await title('Skills');
    expect(window.location.pathname).toBe('/workspace/skills');
    act(() => window.history.back());
    await waitFor(() => expect(inSidebar(/^Today/)).toHaveAttribute('aria-current', 'page'));
  });

  it('show another skill’s own text when Back or a link moves between two', async () => {
    renderAt('/workspace/skills/notes');
    await title('Meeting notes');
    act(() => {
      window.history.pushState(null, '', '/workspace/skills/triage');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await title('Ticket triage');
    expect(screen.queryByText('Steps for notes')).toBeNull();
  });

  it('ask before Back loses what was typed in the Edit dialog', async () => {
    const answer = async (button: string) => {
      const question = within(await screen.findByRole('dialog', { name: 'Discard unsaved changes?' }));
      expect(window.location.pathname).toBe('/workspace/skills/notes');
      fireEvent.click(question.getByRole('button', { name: button }));
    };
    renderAt('/workspace/skills');
    fireEvent.click(await screen.findByRole('link', { name: 'Meeting notes' }));
    await title('Meeting notes');
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More actions' }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const steps = () => screen.findByRole('textbox', { name: 'How to do it' });
    fireEvent.change(await steps(), { target: { value: 'My long rewrite' } });
    act(() => window.history.back());
    await answer('Cancel');
    expect(await steps()).toHaveValue('My long rewrite');
    act(() => window.history.back());
    await answer('Discard');
    await title('Skills');
    expect(window.location.pathname).toBe('/workspace/skills');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(server.saves).toEqual([]);
  });

  it('leave no way Back to a skill that was deleted', async () => {
    renderAt('/workspace/skills');
    fireEvent.click(await screen.findByRole('link', { name: 'Meeting notes' }));
    await title('Meeting notes');
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More actions' }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const heading = await title('Skills');
    expect(window.location.pathname).toBe('/workspace/skills');
    expect(await screen.findByRole('link', { name: 'Ticket triage' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Meeting notes' })).toBeNull();
    await waitFor(() => expect(heading).toHaveFocus());
  });
});

describe('Teach a skill', () => {
  const TEACH = 'I want to teach you a skill.';
  const box = () => screen.findByRole('textbox', { name: /Message/ });

  it('opens a new chat with the words typed and nothing sent', async () => {
    renderAt('/workspace/skills');
    fireEvent.click(await screen.findByRole('button', { name: 'Teach a skill' }));
    expect(await box()).toHaveValue(TEACH);
    expect(window.location.pathname).toBe('/workspace/agents/a-quill');
    await waitFor(() => expect(screen.queryByText('the live thread')).toBeNull());
    expect(await box()).toHaveValue(TEACH);
    // The button that was pressed is gone.
    expect(await box()).toHaveFocus();
    expect(workspaceApi.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps a message the person had started, and says it once', async () => {
    setDraft(QUILL.id, null, 'Can you check the');
    renderAt('/workspace/skills');
    for (const _press of [1, 2]) {
      fireEvent.click(await screen.findByRole('button', { name: 'Teach a skill' }));
      expect(await box()).toHaveValue(`${TEACH}\n\nCan you check the`);
      fireEvent.click(inSidebar('Skills'));
    }
  });

  it('isn’t offered without an agent', async () => {
    vi.mocked(workspaceApi.board).mockResolvedValue({ agents: [] });
    renderAt('/workspace/skills');
    await screen.findByRole('link', { name: 'Meeting notes' });
    expect(screen.queryByRole('button', { name: 'Teach a skill' })).toBeNull();
    // The shell reads the offers for its badge, wherever it is.
    expect(server.requests.filter((r) => !r.endsWith('/skill-offers'))).toEqual(['GET /api/skills']);
  });
});

describe('using a skill', () => {
  const box = () => screen.findByRole('textbox', { name: 'Message Quill' });
  const tags = () => screen.queryAllByRole('button', { name: /^Remove / }).map((b) => b.getAttribute('aria-label'));
  const useIt = async () => fireEvent.click(await screen.findByRole('button', { name: 'Use it' }));
  beforeEach(() => {
    vi.mocked(workspaceApi.sendMessage).mockReset().mockResolvedValue({ conversationId: 'c-new', reqId: 'r-1' });
    vi.mocked(workspaceApi.streamReply).mockReset().mockReturnValue(new Promise(() => {}));
  });

  it('opens a new chat with it picked, and nothing sent', async () => {
    renderAt('/workspace/skills/triage');
    await useIt();
    await box();
    expect(window.location.pathname).toBe('/workspace/agents/a-quill');
    await waitFor(() => expect(screen.queryByText('the live thread')).toBeNull());
    expect(tags()).toEqual(['Remove Ticket triage']);
    expect(await box()).toHaveValue('');
    expect(await box()).toHaveFocus();
    expect(workspaceApi.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(workspaceApi.sendMessage).toHaveBeenCalledWith({
      agentId: QUILL.id, conversationId: null, text: 'Use the skill “Ticket triage”.',
    }));
  });

  it('adds to what was begun there, once, and leaves the start page’s own message alone', async () => {
    setDraft(QUILL.id, null, 'Can you check the');
    changeDraft(START_PAGE, () => ({ text: 'For later' }));
    for (const id of ['notes', 'triage', 'triage']) {
      renderAt(`/workspace/skills/${id}`);
      await useIt();
      await box();
      cleanup();
    }
    renderAt('/workspace/agents/a-quill');
    await screen.findByText('the live thread');
    // It is the new chat's, not the one on screen.
    expect(tags()).toEqual([]);
    expect(readDraft(chatPlace(QUILL.id, null))).toMatchObject({
      text: 'Can you check the',
      skills: [{ id: 'notes', mine: true, title: 'Meeting notes' }, { id: 'triage', mine: false, title: 'Ticket triage' }],
    });
    expect(readDraft(START_PAGE)).toMatchObject({ text: 'For later', skills: [] });
  });

  it('isn’t offered without an agent', async () => {
    vi.mocked(workspaceApi.board).mockResolvedValue({ agents: [] });
    renderAt('/workspace/skills/notes');
    await title('Meeting notes');
    expect(screen.queryByRole('button', { name: 'Use it' })).toBeNull();
  });

  it('from the start page shows the words, and what the message went without', async () => {
    vi.mocked(workspaceApi.board).mockResolvedValue({ agents: [QUILL] });
    pickSkill(START_PAGE, { id: 'notes', mine: true, title: 'Meeting notes' });
    pickSkill(START_PAGE, { id: 'gone', mine: true, title: 'Old skill' });
    renderAt('/workspace');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Message Quill' }), { target: { value: 'Write them up.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.pathname).toBe('/workspace/agents/a-quill'));
    expect(workspaceApi.sendMessage).toHaveBeenCalledExactlyOnceWith({
      agentId: QUILL.id, conversationId: null, text: 'Use the skill “Meeting notes”.\n\nWrite them up.',
    });
    await waitFor(() => expect(screen.getByText('Write them up.')).toBeInTheDocument());
    expect(screen.queryByText(/Use the skill/)).toBeNull();
    // Seen, and said by the chat's announcer.
    expect(await screen.findAllByText((_t, el) => el?.textContent === '“Old skill” isn’t there any more, so your message went without it.')).not.toEqual([]);
    expect(screen.getByText('Write them up.')).toBeInTheDocument();
    expect(tags()).toEqual([]);
    expect(readDraft(START_PAGE)).toMatchObject({ text: '', skills: [] });
  });
});

describe('a skill an agent offered', () => {
  const OFFER = offer({ agentId: QUILL.id, conversationId: 'c-now' });
  const QUESTION = 'Save “Compare quotes” as a skill?';
  /** On the card: the chat's announcer says it too. */
  const onCard = { ignore: '[role="status"]' };

  it('counts on Today and in the sidebar until it’s answered', async () => {
    server.offers = [OFFER];
    renderAt('/workspace');
    expect(await screen.findByText(QUESTION, onCard)).toBeInTheDocument();
    expect(screen.getByText('One thing is waiting on you.')).toBeInTheDocument();
    expect(inSidebar(/^Today/)).toHaveTextContent('1');
    fireEvent.click(screen.getByRole('button', { name: /^Save as a skill, / }));
    await screen.findByText('Saved. All your agents know it.');
    expect(screen.getByText('Nothing is waiting on you.')).toBeInTheDocument();
    expect(inSidebar(/^Today/)).not.toHaveTextContent('1');
  });

  it('is settled in the chat by an answer on Today, and the other way round', async () => {
    server.offers = [OFFER, offer({ offerId: '00000000-0000-4000-8000-000000000002', agentId: QUILL.id, conversationId: 'c-now', title: 'Weekly numbers' })];
    renderAt('/workspace');
    await screen.findByText(QUESTION, onCard);
    fireEvent.click(screen.getAllByRole('button', { name: /^No, / })[0]!);
    await waitFor(() => expect(screen.queryByText(QUESTION, onCard)).toBeNull());
    act(() => {
      window.history.pushState(null, '', '/workspace/agents/a-quill');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(await screen.findByText('Save “Weekly numbers” as a skill?', onCard)).toBeInTheDocument();
    expect(screen.queryByText(QUESTION, onCard)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^No, / }));
    await waitFor(() => expect(screen.queryByText('Save “Weekly numbers” as a skill?', onCard)).toBeNull());
    fireEvent.click(inSidebar(/^Today/));
    expect(await screen.findByText('Nothing is waiting on you.')).toBeInTheDocument();
  });

  it('says so on Today when the list can’t be read, never that nothing waits, and tries again', async () => {
    const fails = (_method: string, path: string) => (path === '/api/skill-offers' ? new Response(null, { status: 500 }) : null);
    server.intercept = fails;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderAt('/workspace');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/skill/i);
    expect(screen.queryByText('Nothing is waiting on you.')).toBeNull();
    server.offers = [OFFER];
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(server.requests.filter((r) => r.endsWith('/skill-offers')).length).toBeGreaterThan(1));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    server.intercept = null;
    fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(QUESTION, onCard)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('One thing is waiting on you.')).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it('goes from an open chat after an answer in another tab, without a reload', async () => {
    server.offers = [OFFER];
    renderAt('/workspace/agents/a-quill');
    expect(await screen.findByText(QUESTION, onCard)).toBeInTheDocument();
    server.offers = [];
    const seen = vi.spyOn(document, 'visibilityState', 'get');
    for (const state of ['hidden', 'visible'] as const) {
      seen.mockReturnValue(state);
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }
    await waitFor(() => expect(screen.queryByText(QUESTION, onCard)).toBeNull());
    seen.mockRestore();
  });

  it('shows up while the reply is still coming in, when the stream says so', async () => {
    let handlers!: Parameters<typeof workspaceApi.streamReply>[1];
    vi.mocked(workspaceApi.sendMessage).mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    vi.mocked(workspaceApi.streamReply).mockImplementation(async (_reqId, h) => {
      handlers = h;
      await new Promise(() => {});
    });
    renderAt('/workspace/agents/a-quill');
    const field = await screen.findByRole('textbox', { name: 'Message Quill' });
    fireEvent.change(field, { target: { value: 'Compare these' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(workspaceApi.streamReply).toHaveBeenCalled());
    act(() => handlers.onText('Here is the table'));
    server.offers = [OFFER];
    act(() => handlers.onSkillOffer!(OFFER.offerId));
    expect(await screen.findByText(QUESTION, onCard)).toBeInTheDocument();
    expect(screen.getByText('Here is the table')).toBeInTheDocument();
  });

  /** Sends the first message, and gives back what the reply stream is listened to with. */
  async function reply(conversationId: string) {
    let handlers: Parameters<typeof workspaceApi.streamReply>[1] | undefined;
    vi.mocked(workspaceApi.sendMessage).mockResolvedValue({ conversationId, reqId: 'r1' });
    vi.mocked(workspaceApi.streamReply).mockImplementation(async (_reqId, h) => {
      handlers = h;
      await new Promise(() => {});
    });
    const field = await screen.findByRole('textbox', { name: 'Message Quill' });
    fireEvent.change(field, { target: { value: 'Compare these' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(handlers).toBeDefined());
    return handlers!;
  }

  it('draws its card without another read of the chat, in a new one too, whose first read isn’t in yet', async () => {
    vi.mocked(workspaceApi.agent).mockImplementation(async (_id, conversationId) =>
      conversationId === undefined ? { ...(await agentDetail()), conversationId: null, thread: [] } : new Promise(() => {}),
    );
    renderAt('/workspace/agents/a-quill');
    const handlers = await reply('c-now');
    const reads = () => vi.mocked(workspaceApi.agent).mock.calls.length;
    const before = reads();
    server.offers = [OFFER];
    act(() => handlers.onSkillOffer!(OFFER.offerId));
    expect(await screen.findByText(QUESTION, onCard)).toBeInTheDocument();
    server.offers = [offer({ offerId: '00000000-0000-4000-8000-000000000002', agentId: QUILL.id, conversationId: 'c-now', title: 'Weekly numbers' }), OFFER];
    act(() => handlers.onSkillOffer!('00000000-0000-4000-8000-000000000002'));
    expect(await screen.findByText('Save “Weekly numbers” as a skill?', onCard)).toBeInTheDocument();
    expect(reads()).toBe(before);
  });

  it('keeps what is being typed in Edit when the chat can’t be read again', async () => {
    server.offers = [OFFER];
    renderAt('/workspace/agents/a-quill');
    const handlers = await reply('c-now');
    act(() => handlers.onText('Here is the table'));
    await screen.findByText(QUESTION, onCard);
    fireEvent.click(screen.getByRole('button', { name: /^Edit, / }));
    const steps = await screen.findByRole('textbox', { name: 'How to do it' });
    fireEvent.change(steps, { target: { value: 'My long rewrite' } });
    vi.mocked(workspaceApi.agent).mockRejectedValue(new Error('500'));
    const reads = vi.mocked(workspaceApi.agent).mock.calls.length;
    await act(async () => handlers.onDone());
    await waitFor(() => expect(vi.mocked(workspaceApi.agent).mock.calls.length).toBeGreaterThan(reads));
    await act(async () => {});
    expect(steps).toBeInTheDocument();
    expect(steps).toHaveValue('My long rewrite');
  });

  it('shows up when the reply ends, if the stream never said so', async () => {
    let handlers!: Parameters<typeof workspaceApi.streamReply>[1];
    vi.mocked(workspaceApi.sendMessage).mockResolvedValue({ conversationId: 'c-now', reqId: 'r1' });
    vi.mocked(workspaceApi.streamReply).mockImplementation(async (_reqId, h) => {
      handlers = h;
    });
    renderAt('/workspace/agents/a-quill');
    const field = await screen.findByRole('textbox', { name: 'Message Quill' });
    fireEvent.change(field, { target: { value: 'Compare these' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(workspaceApi.streamReply).toHaveBeenCalled());
    server.offers = [OFFER];
    act(() => handlers.onDone());
    expect(await screen.findByText(QUESTION, onCard)).toBeInTheDocument();
  });

  it('opens at its own address, with Today current, where its Back goes, and after a reload', async () => {
    server.offers = [OFFER];
    const path = `/workspace/skill-offers/${OFFER.offerId}`;
    for (const _load of ['first', 'reload']) {
      resetSkillOffers();
      const { unmount } = renderAt(path);
      await title('New skill');
      expect(await screen.findByText(QUESTION, onCard)).toBeInTheDocument();
      expect(screen.getByText('Quill', { selector: 'bdi' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Back to Today' })).toHaveAttribute('href', '/workspace');
      expect(inSidebar(/^Today/)).toHaveAttribute('aria-current', 'page');
      expect(inSidebar('Skills')).not.toHaveAttribute('aria-current');
      expect(window.location.pathname).toBe(path);
      unmount();
    }
  });
});

describe('a skill somebody asks to share', () => {
  const QUESTION = 'Share Noor’s skill “Ticket triage” with everyone?';
  const NO = { requestId: '5e0c1b1e-0d3a-4c4e-8a56-1f2b3c4d5e09', title: 'Meeting notes', wasChange: false };
  const comeBack = () => {
    const seen = vi.spyOn(document, 'visibilityState', 'get');
    for (const state of ['hidden', 'visible'] as const) {
      seen.mockReturnValue(state);
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
    }
    seen.mockRestore();
  };

  it('counts on Today and in the sidebar of an admin until it’s answered', async () => {
    Object.assign(server, { admin: true, shareRequests: [shareRequest()] });
    renderAt('/workspace', 'admin');
    expect(await screen.findByText(QUESTION)).toBeInTheDocument();
    expect(screen.getByText('One thing is waiting on you.')).toBeInTheDocument();
    expect(inSidebar(/^Today/)).toHaveTextContent('1');
    fireEvent.click(screen.getByRole('button', { name: 'Share with everyone, Ticket triage' }));
    await screen.findByText('Shared. Everyone’s agents know it.');
    expect(screen.getByText('Nothing is waiting on you.')).toBeInTheDocument();
    expect(inSidebar(/^Today/)).not.toHaveTextContent('1');
  });

  it('counts for an admin who is somewhere else', async () => {
    Object.assign(server, { admin: true, shareRequests: [shareRequest()] });
    renderAt('/workspace/skills', 'admin');
    await waitFor(() => expect(inSidebar(/^Today/)).toHaveTextContent('1'));
  });

  it('is nothing anybody else’s page asks about, and Today doesn’t wait for it', async () => {
    server.shareRequests = [shareRequest()];
    renderAt('/workspace');
    expect(await screen.findByText('Nothing is waiting on you.')).toBeInTheDocument();
    comeBack();
    await waitFor(() => expect(server.requests.filter((r) => r.endsWith('/skill-offers'))).toHaveLength(2));
    expect(server.requests.filter((r) => r.includes('share-requests'))).toEqual([]);
  });

  it('goes from the page of someone who isn’t an admin any more', async () => {
    Object.assign(server, { admin: true, shareRequests: [shareRequest()] });
    renderAt('/workspace', 'admin');
    await screen.findByText(QUESTION);
    server.admin = false;
    comeBack();
    await waitFor(() => expect(screen.queryByText(QUESTION)).toBeNull());
    expect(await screen.findByText('Nothing is waiting on you.')).toBeInTheDocument();
  });

  it('says so on Today when the list can’t be read, and tries again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    Object.assign(server, { admin: true, shareRequests: [shareRequest()] });
    server.intercept = (_method, path) => (path === '/api/skill-share-requests' ? new Response(null, { status: 500 }) : null);
    renderAt('/workspace', 'admin');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('We couldn’t check for skills that wait for your answer.');
    expect(screen.queryByText('Nothing is waiting on you.')).toBeNull();
    server.intercept = null;
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(QUESTION)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('that an admin said no to is a line on Today of whoever asked, and nowhere else', async () => {
    server.refusals = [NO];
    const { unmount } = renderAt('/workspace/skills/notes');
    await title('Meeting notes');
    expect(document.body).not.toHaveTextContent('wasn’t shared');
    unmount();
    renderAt('/workspace');
    expect(await screen.findByText('“Meeting notes” wasn’t shared.')).toBeInTheDocument();
    expect(screen.getByText('Nothing is waiting on you.')).toBeInTheDocument();
    expect(inSidebar(/^Today/)).toHaveTextContent(/^Today$/);
  });
});
