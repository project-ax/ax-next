/**
 * The agent editor on a page (S6b-3b): New agent at `/workspace/settings/agents/new`, Edit agent at
 * `…/agents/<agentId>/edit`, inside Settings on the shared `EditorPage`. It was `AgentForm`'s form view, which took the
 * agents list's place with no address of its own; the form, its request rules and its copy are the same.
 *
 * The real `App` mounts (so the URL, history, the leave guard's question and Settings' shell are the real ones) with
 * only the data calls mocked. Pages are checked for what they do, not how they look.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '@/App';
import { getSession, type AuthSession } from '@/lib/auth';
import { workspaceApi } from '@/lib/workspace-api';
import { rail as railFixture } from '@/components/workspace/__tests__/rail-fixture';
import {
  createAgent,
  getAdminAgent,
  getAgentIdentity,
  listAdminAgents,
  listAgentModelOptions,
  listAgentToolOptions,
  listTeams,
  patchAgent,
  patchAgentSkillAttachments,
  putAgentIdentity,
  type AdminAgent,
} from '@/lib/admin';
import { listSkills, listUserSkills } from '@/lib/skills';
import { PROD_TOOL_CATALOG } from '@/lib/__tests__/agent-tool-catalog.fixture';
import type { SkillSummary } from '@ax/skills';

vi.mock('@/lib/bootstrap-status', () => ({ fetchBootstrapStatus: vi.fn(async () => 'completed') }));
vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return { ...actual, getSession: vi.fn(async () => null) };
});
vi.mock('@/lib/workspace-api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    workspaceApi: {
      board: vi.fn(async () => ({ agents: [] })),
      agent: vi.fn(),
      route: vi.fn(),
      decisions: vi.fn(async () => ({ decisions: [] })),
      conversationDecisions: vi.fn(async () => ({ decisions: [] })),
      grants: vi.fn(async () => ({ grants: [] })),
      tasks: vi.fn(async () => ({ tasks: [], unavailableAgents: [] })),
      rail: vi.fn(async () => railFixture()),
      selfChanges: vi.fn(async () => ({ changes: [] })),
      connectors: vi.fn(),
    },
  };
});
vi.mock('@/lib/admin', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listAdminAgents: vi.fn(),
  getAdminAgent: vi.fn(),
  createAgent: vi.fn(),
  patchAgent: vi.fn(),
  getAgentIdentity: vi.fn(),
  putAgentIdentity: vi.fn(),
  deleteAgent: vi.fn(),
  listTeams: vi.fn(),
  listAgentModelOptions: vi.fn(),
  listAgentToolOptions: vi.fn(),
  patchAgentSkillAttachments: vi.fn(),
}));
vi.mock('@/lib/skills', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listSkills: vi.fn(),
  listUserSkills: vi.fn(),
}));

const LIST = '/workspace/settings/agents';
const NEW = `${LIST}/new`;
const EDIT = `${LIST}/agent-1/edit`;
const DISCARD_TITLE = 'Discard unsaved changes?';
const ALICE: AuthSession = { user: { id: 'u2', email: 'alice@local', name: 'Alice', role: 'user' } };
const MENU = { button: 0, ctrlKey: false };

const MODEL_OPTIONS = [
  { id: 'anthropic/claude-sonnet-4-6', label: 'Claude Sonnet 4.6', kind: 'either' as const },
  { id: 'anthropic/claude-opus-4-7', label: 'Claude Opus 4.7', kind: 'default' as const },
];

const AGENT: AdminAgent = {
  id: 'agent-1',
  ownerId: 'u2',
  ownerType: 'user',
  visibility: 'personal',
  displayName: 'Research Bot',
  allowedTools: ['Bash'],
  mcpConfigIds: [],
  model: 'anthropic/claude-sonnet-4-6',
  skillAttachments: [],
  connectorAttachments: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const SKILL: SkillSummary = {
  id: 'pdf-tools',
  description: 'Work with PDFs.',
  version: 1,
  scope: 'user',
  connectors: [],
  defaultAttached: false,
  updatedAt: '2026-05-20T10:00:00.000Z',
} as SkillSummary;

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, '', '/workspace');
  vi.mocked(getSession).mockResolvedValue(ALICE);
  vi.mocked(workspaceApi.board).mockResolvedValue({ agents: [] });
  vi.mocked(workspaceApi.tasks).mockResolvedValue({ tasks: [], unavailableAgents: [] });
  vi.mocked(workspaceApi.rail).mockResolvedValue(railFixture());
  vi.mocked(workspaceApi.decisions).mockResolvedValue({ decisions: [] });
  vi.mocked(workspaceApi.grants).mockResolvedValue({ grants: [] });
  vi.mocked(workspaceApi.connectors).mockResolvedValue({
    connectors: [], shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true,
  } as unknown as Awaited<ReturnType<typeof workspaceApi.connectors>>);
  vi.mocked(listAdminAgents).mockResolvedValue([AGENT]);
  vi.mocked(getAdminAgent).mockImplementation(async (id: string) => {
    if (id !== AGENT.id) throw new Error('agent unavailable');
    return AGENT;
  });
  vi.mocked(getAgentIdentity).mockResolvedValue({ identity: 'I am Ada.', soul: 'I value clarity.' });
  vi.mocked(listTeams).mockResolvedValue([]);
  vi.mocked(listAgentModelOptions).mockResolvedValue({ models: MODEL_OPTIONS, defaultModel: 'anthropic/claude-sonnet-4-6' });
  vi.mocked(listAgentToolOptions).mockResolvedValue(PROD_TOOL_CATALOG);
  vi.mocked(createAgent).mockResolvedValue({ ...AGENT, id: 'agent-new', displayName: 'Fern' });
  vi.mocked(patchAgent).mockResolvedValue(undefined);
  vi.mocked(putAgentIdentity).mockResolvedValue(undefined);
  vi.mocked(listSkills).mockResolvedValue([SKILL]);
  vi.mocked(listUserSkills).mockResolvedValue([SKILL]);
  vi.mocked(patchAgentSkillAttachments).mockResolvedValue({ ...AGENT, skillAttachments: [] });
  // The workspace's own agent list (an agent exists, so no first-run welcome); everything else reads empty.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    const body = url.includes('/api/chat/agents') ? [{ agentId: 'a1', displayName: 'Scout', visibility: 'personal' }] : {};
    return { ok: true, status: 200, json: async () => body };
  }) as unknown as typeof fetch;
});

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const question = () => screen.queryByRole('dialog', { name: DISCARD_TITLE });

/** Settings > Agents, entered from the workspace (so there is an entry to go back to). */
async function openList() {
  window.history.pushState(null, '', LIST);
  render(<App />);
  await heading('Agents');
  await screen.findByText('Research Bot');
}

/** The list, then the row menu's Edit: the editor opened as a person gets there, identity loaded. */
async function editFromList() {
  await openList();
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Research Bot' }), MENU);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
  await heading('Edit Research Bot');
  await waitFor(() => expect(screen.getByLabelText('Identity')).toHaveValue('I am Ada.'));
  await screen.findByRole('checkbox', { name: 'Bash' });
}

describe('the agent editor on a page', () => {
  it('New agent opens …/agents/new focused on "New agent"; Save creates once and returns to the list, which shows it', async () => {
    await openList();
    fireEvent.click(screen.getByRole('button', { name: 'New agent' }));
    const title = await heading('New agent');
    expect(window.location.pathname).toBe(NEW);
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(screen.getByRole('link', { name: 'Back to Agents' })).toHaveAttribute('href', LIST);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Fern' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Bash' }));
    await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>('Model').value).not.toBe(''));
    vi.mocked(listAdminAgents).mockResolvedValue([AGENT, { ...AGENT, id: 'agent-new', displayName: 'Fern' }]);
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    await heading('Agents');
    expect(await screen.findByText('Fern')).toBeVisible();
    expect(createAgent).toHaveBeenCalledTimes(1);
    expect(putAgentIdentity).toHaveBeenCalledWith('agent-new', { identity: '', soul: '' });
    expect(window.location.pathname).toBe(LIST);
    expect(question()).toBeNull();
  });

  it('Edit opens …/agents/<id>/edit; a freshly loaded agent shows no save bar', async () => {
    await editFromList();
    expect(window.location.pathname).toBe(EDIT);
    expect(getAdminAgent).toHaveBeenCalledWith('agent-1');
    expect(screen.getByLabelText('Name')).toHaveValue('Research Bot');
    expect(screen.getByLabelText('Soul')).toHaveValue('I value clarity.');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    // Nothing to leave behind: back goes straight to the list.
    fireEvent.click(screen.getByRole('link', { name: 'Back to Agents' }));
    await heading('Agents');
    expect(question()).toBeNull();
  });

  it('editing shows the bar; Discard puts back the loaded agent; Save patches once, writes identity, and returns', async () => {
    await editFromList();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
    fireEvent.change(screen.getByLabelText('Soul'), { target: { value: 'Changed my mind.' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bash' }));
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Name')).toHaveValue('Research Bot');
    expect(screen.getByLabelText('Soul')).toHaveValue('I value clarity.');
    expect(screen.getByRole('checkbox', { name: 'Bash' })).toBeChecked();
    expect(screen.queryByText('Unsaved changes')).toBeNull();

    fireEvent.change(screen.getByLabelText('Soul'), { target: { value: 'I value rigor.' } });
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    await heading('Agents');
    expect(patchAgent).toHaveBeenCalledTimes(1);
    expect(vi.mocked(patchAgent).mock.calls[0]![0]).toBe('agent-1');
    // The model was left alone, so none is sent.
    expect(vi.mocked(patchAgent).mock.calls[0]![1]).not.toHaveProperty('model');
    expect(putAgentIdentity).toHaveBeenCalledTimes(1);
    expect(putAgentIdentity).toHaveBeenCalledWith('agent-1', { identity: 'I am Ada.', soul: 'I value rigor.' });
    expect(window.location.pathname).toBe(LIST);
    expect(question()).toBeNull();
  });

  it('a failed agent load shows its error with Try again', async () => {
    vi.mocked(getAdminAgent).mockRejectedValueOnce(new Error('get agent: 503'));
    window.history.replaceState(null, '', EDIT);
    render(<App />);
    await heading('Edit agent');
    expect(await screen.findByText('We could not load this agent. Try opening it again.')).toBeVisible();
    // No form to save over the agent that didn't load.
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to Agents' })).toHaveAttribute('href', LIST);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await heading('Edit Research Bot');
    expect(await screen.findByLabelText('Name')).toHaveValue('Research Bot');
    expect(getAdminAgent).toHaveBeenCalledTimes(2);
  });

  it('an agent that is not there says so, and the shell stays', async () => {
    window.history.replaceState(null, '', `${LIST}/missing/edit`);
    render(<App />);
    await heading('Edit agent');
    expect(await screen.findByText('We could not load this agent. Try opening it again.')).toBeVisible();
    expect(screen.getByRole('button', { name: /^Agents$/ })).toHaveAttribute('aria-current', 'page');
  });

  it('a failed identity load keeps the fields locked and Save leaves identity alone', async () => {
    vi.mocked(getAgentIdentity).mockRejectedValue(new Error('get agent identity: 503'));
    window.history.replaceState(null, '', EDIT);
    render(<App />);
    await heading('Edit Research Bot');
    expect(
      await screen.findByText('We couldn’t load this agent’s identity, so saving leaves it as it is.'),
    ).toBeVisible();
    expect(screen.getByLabelText('Identity')).toBeDisabled();
    expect(screen.getByLabelText('Soul')).toBeDisabled();
    // A failed load is not an edit.
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await heading('Agents');
    expect(patchAgent).toHaveBeenCalledWith('agent-1', expect.objectContaining({ displayName: 'Renamed' }));
    // A blank form written back over text we never read is the bug this stops.
    expect(putAgentIdentity).not.toHaveBeenCalled();
  });

  /** The edit page opened by link with the identity read still out: everything else (name, tools, model) has loaded. */
  async function openWithIdentityPending(): Promise<(value: { identity: string; soul: string }) => void> {
    let resolveIdentity: (value: { identity: string; soul: string }) => void = () => {};
    vi.mocked(getAgentIdentity).mockReturnValue(new Promise((resolve) => (resolveIdentity = resolve)));
    window.history.replaceState(null, '', EDIT);
    render(<App />);
    await heading('Edit Research Bot');
    await screen.findByRole('checkbox', { name: 'Bash' });
    await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>('Model').value).not.toBe(''));
    expect(screen.getByLabelText('Identity')).toBeDisabled();
    return resolveIdentity;
  }

  it('Save while the identity is still loading sends nothing (no blank identity over the real one)', async () => {
    const resolveIdentity = await openWithIdentityPending();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    expect(patchAgent).not.toHaveBeenCalled();
    expect(putAgentIdentity).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe(EDIT);
    expect(save).toBeDisabled();

    // Once it has loaded, Save writes the identity that was read, not blanks.
    resolveIdentity({ identity: 'I am Ada.', soul: 'I value clarity.' });
    await waitFor(() => expect(screen.getByLabelText('Identity')).toHaveValue('I am Ada.'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await heading('Agents');
    expect(patchAgent).toHaveBeenCalledTimes(1);
    expect(putAgentIdentity).toHaveBeenCalledWith('agent-1', { identity: 'I am Ada.', soul: 'I value clarity.' });
  });

  it('Enter in Name while the identity is still loading sends nothing', async () => {
    await openWithIdentityPending();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
    fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
    expect(patchAgent).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(patchAgent).not.toHaveBeenCalled();
    expect(putAgentIdentity).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe(EDIT);
    expect(screen.getByLabelText('Name')).toHaveValue('Renamed');
  });

  it('Enter in Name with nothing changed sends nothing and stays', async () => {
    await editFromList();
    // No bar: nothing to save.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
    expect(patchAgent).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(patchAgent).not.toHaveBeenCalled();
    expect(putAgentIdentity).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe(EDIT);
    expect(screen.getByRole('heading', { level: 1, name: 'Edit Research Bot' })).toBeInTheDocument();
  });

  it('text typed while a save is in flight still asks before leaving, after the skill question is cancelled', async () => {
    let finish: () => void = () => {};
    vi.mocked(patchAgent).mockReturnValue(new Promise<undefined>((resolve) => (finish = () => resolve(undefined))));
    await editFromList();
    // Unsaved skill attachments, so a landed agent save asks before leaving.
    fireEvent.click(await screen.findByRole('button', { name: 'Attach skill' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Skill to attach' }));
    fireEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'pdf-tools' }));
    await screen.findByRole('button', { name: 'Detach pdf-tools' });
    const form = screen.getByLabelText('Name').closest('form')!;
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(form).getByRole('button', { name: 'Save' })).toHaveAttribute('aria-busy', 'true'));
    // More typing while the save is out: not part of what is being saved.
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed again' } });
    finish();
    let ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(EDIT);
    expect(screen.getByLabelText('Name')).toHaveValue('Renamed again');
    // The skill edits go; the form's later typing is still unsaved, so leaving still asks.
    const skills = screen.getByRole('heading', { name: 'Skills' }).closest('section')!;
    fireEvent.click(within(skills).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Detach pdf-tools' })).toBeNull());
    fireEvent.click(screen.getByRole('link', { name: 'Back to Agents' }));
    ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(EDIT);
    expect(screen.getByLabelText('Name')).toHaveValue('Renamed again');
    expect(patchAgent).toHaveBeenCalledTimes(1);
  });

  it('leaving with edits asks', async () => {
    await editFromList();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Half typed' } });
    // A Settings tab.
    fireEvent.click(screen.getByRole('button', { name: /^Sites$/ }));
    let ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(EDIT);
    expect(screen.getByLabelText('Name')).toHaveValue('Half typed');
    // The back link.
    fireEvent.click(screen.getByRole('link', { name: 'Back to Agents' }));
    ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Discard' }));
    await heading('Agents');
    expect(patchAgent).not.toHaveBeenCalled();

    // A new agent's draft asks too.
    fireEvent.click(screen.getByRole('button', { name: 'New agent' }));
    await heading('New agent');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(NEW);
    expect(screen.getByLabelText('Name')).toHaveValue('Draft');
  });

  it('skill attachment edits also ask before leaving', async () => {
    await editFromList();
    fireEvent.click(await screen.findByRole('button', { name: 'Attach skill' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Skill to attach' }));
    fireEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'pdf-tools' }));
    await screen.findByRole('button', { name: 'Detach pdf-tools' });
    fireEvent.click(screen.getByRole('link', { name: 'Back to Agents' }));
    const ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(EDIT);
    expect(screen.getByRole('button', { name: 'Detach pdf-tools' })).toBeInTheDocument();
    expect(patchAgentSkillAttachments).not.toHaveBeenCalled();
  });

  it('an agent save that lands still asks about unsaved skill attachments', async () => {
    await editFromList();
    fireEvent.click(await screen.findByRole('button', { name: 'Attach skill' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Skill to attach' }));
    fireEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'pdf-tools' }));
    await screen.findByRole('button', { name: 'Detach pdf-tools' });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
    const form = screen.getByLabelText('Name').closest('form')!;
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    const ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    expect(patchAgent).toHaveBeenCalledTimes(1);
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    // Still here, the agent's own edits saved (no bar for them), the attachment still waiting.
    expect(window.location.pathname).toBe(EDIT);
    expect(within(form).queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Detach pdf-tools' })).toBeInTheDocument();
  });

  it('a skill-attachment save does not reset the agent form\'s draft', async () => {
    await editFromList();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Half typed' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Attach skill' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Skill to attach' }));
    fireEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'pdf-tools' }));
    const skills = screen.getByRole('heading', { name: 'Skills' }).closest('section')!;
    fireEvent.click(await within(skills).findByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchAgentSkillAttachments).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(skills).queryByRole('button', { name: 'Save' })).toBeNull());
    expect(screen.getByLabelText('Name')).toHaveValue('Half typed');
    expect(screen.getByLabelText('Identity')).toHaveValue('I am Ada.');
    expect(getAgentIdentity).toHaveBeenCalledTimes(1);
    expect(listAgentToolOptions).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe(EDIT);
  });

  it('the list no longer swaps for a form', async () => {
    await openList();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Research Bot' }), MENU);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await heading('Edit Research Bot');
    // The editor has an address of its own, and the list is gone from the page.
    expect(window.location.pathname).toBe(EDIT);
    expect(screen.queryByRole('list', { name: 'Agents' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: 'Agents' })).toBeNull();
    // Browser Back is the list again.
    window.history.back();
    await heading('Agents');
    expect(window.location.pathname).toBe(LIST);
    expect(await screen.findByRole('list', { name: 'Agents' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it('one request for two presses', async () => {
    let finish: () => void = () => {};
    vi.mocked(patchAgent).mockReturnValue(new Promise<undefined>((resolve) => (finish = () => resolve(undefined))));
    await editFromList();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
    const form = screen.getByLabelText('Name').closest('form')!;
    // Enter in a field submits; twice, before the first has landed.
    fireEvent.submit(form);
    fireEvent.submit(form);
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(form).getByRole('button', { name: 'Save' })).toHaveAttribute('aria-busy', 'true'));
    expect(patchAgent).toHaveBeenCalledTimes(1);
    finish();
    await heading('Agents');
    expect(patchAgent).toHaveBeenCalledTimes(1);
    expect(putAgentIdentity).toHaveBeenCalledTimes(1);
  });
});
