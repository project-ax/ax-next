/** Skills, from the shell's side: its two addresses, its sidebar row, and what Teach a skill starts. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { shared, skill, skillsServer, type SkillsServer } from '@/components/skills/__tests__/skills-server';
import { LeaveGuardHost } from '@/lib/leave-guard';
import { UserProvider } from '@/lib/user-context';
import { workspaceApi } from '@/lib/workspace-api';
import { resetDraftsForTest, setDraft } from '@/lib/workspace-draft-store';
import { WorkspaceShell } from '../WorkspaceShell';
import { rail as railFixture } from './rail-fixture';

vi.mock('@/lib/workspace-api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/lib/workspace-api')),
  workspaceApi: {
    board: vi.fn(),
    agent: vi.fn(),
    sendMessage: vi.fn(),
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

let server: SkillsServer;
beforeEach(() => {
  resetDraftsForTest();
  window.history.replaceState(null, '', '/');
  server = skillsServer([skill('notes', { title: 'Meeting notes' }), shared('triage', 'Noor', { title: 'Ticket triage' })]);
  vi.mocked(workspaceApi.board).mockResolvedValue({ agents: [QUILL, TERN] });
  vi.mocked(workspaceApi.agent).mockImplementation(async (id: string) => ({
    agent: id === TERN.id ? TERN : QUILL,
    conversationId: 'c-now',
    thread: [{ kind: 'user' as const, id: 'n1', text: 'the live thread' }],
    decisions: { status: 'ok' as const },
    past: [],
    memory: { rules: { status: 'unavailable' as const, doc: null } },
  }));
});
afterEach(() => vi.unstubAllGlobals());

function renderAt(path: string) {
  window.history.replaceState(null, '', path);
  return render(
    <UserProvider value={{ id: 'u1', email: 'u@example.com', name: 'Uma', role: 'user' }}>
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
    expect(workspaceApi.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps a message the person had started, and says it once', async () => {
    setDraft(QUILL.id, 'Can you check the');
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
    expect(server.requests).toEqual(['GET /api/skills']);
  });
});
