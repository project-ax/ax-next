/**
 * The skill editor on a page (S6b-3b): Create at `/workspace/settings/skills/new` (or `…/skills/agents/<id>/new` from an
 * agent's Skills), Edit at `…/skills/<skillId>/edit`, and the workspace's own at `…/skills/workspace/…`, inside Settings
 * on the shared `EditorPage`. It was `SkillsAppStore`'s editor `Dialog`; the form, its live parse and save gates are
 * the same `SkillForm`.
 *
 * The real `App` mounts (so the URL, history, the leave guard's question and Settings' shell are the real ones) with
 * only the data calls mocked. Pages are checked for what they do, not how they look.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '@/App';
import { getSession, type AuthSession } from '@/lib/auth';
import { workspaceApi } from '@/lib/workspace-api';
import { rail as railFixture } from '@/components/workspace/__tests__/rail-fixture';
import { attachConnectionSkill, getConnections, listCatalogSkills } from '@/lib/connections';
import {
  adoptAuthoredSkill,
  createUserSkill,
  getUserSkill,
  listAuthoredSkills,
  listUserSkills,
  updateUserSkill,
} from '@/lib/user-skills';
import { getSkill, upsertSkill } from '@/lib/skills';
import { listCatalogRequests } from '@/lib/catalog';
import { forgetSkillsStoreView } from '../SkillsAppStore';
import type { SkillDetail, SkillSummary } from '@ax/skills';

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
vi.mock('@/lib/connections', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConnections: vi.fn(),
  attachConnectionSkill: vi.fn(),
  detachConnectionSkill: vi.fn(),
  listCatalogSkills: vi.fn(),
}));
vi.mock('@/lib/user-skills', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listUserSkills: vi.fn(),
  listAuthoredSkills: vi.fn(),
  getUserSkill: vi.fn(),
  createUserSkill: vi.fn(),
  updateUserSkill: vi.fn(),
  adoptAuthoredSkill: vi.fn(),
}));
vi.mock('@/lib/skills', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getSkill: vi.fn(),
  upsertSkill: vi.fn(),
  updateSkill: vi.fn(),
}));
vi.mock('@/lib/connectors', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listConnectors: vi.fn(async () => []),
}));
vi.mock('@/lib/catalog', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listCatalogRequests: vi.fn(),
}));

const LIST = '/workspace/settings/skills';
const NEW = `${LIST}/new`;
const EDIT = `${LIST}/my-helper/edit`;
const DISCARD_TITLE = 'Discard unsaved changes?';
const ALICE: AuthSession = { user: { id: 'u2', email: 'alice@local', name: 'Alice', role: 'user' } };
const ADMIN: AuthSession = { user: { id: 'u1', email: 'root@local', name: 'Root', role: 'admin' } };
const MENU = { button: 0, ctrlKey: false };

const OWN: SkillSummary = {
  id: 'my-helper',
  description: 'My private helper.',
  version: 1,
  scope: 'user',
  connectors: [],
  defaultAttached: false,
  updatedAt: '2026-05-20T10:00:00.000Z',
} as SkillSummary;

const detail = (id: string, description: string): SkillDetail =>
  ({
    ...OWN,
    id,
    description,
    manifestYaml: `name: ${id}\ndescription: ${description}\nversion: 1\n`,
    bodyMd: 'Do the helpful thing.',
    files: [],
  }) as SkillDetail;

let chatAgents: Array<{ agentId: string; displayName: string; visibility: string }> = [];

beforeEach(() => {
  vi.resetAllMocks();
  forgetSkillsStoreView();
  window.history.replaceState(null, '', '/workspace');
  chatAgents = [{ agentId: 'a1', displayName: 'Scout', visibility: 'personal' }];
  vi.mocked(getSession).mockResolvedValue(ALICE);
  vi.mocked(workspaceApi.board).mockResolvedValue({ agents: [] });
  vi.mocked(workspaceApi.tasks).mockResolvedValue({ tasks: [], unavailableAgents: [] });
  vi.mocked(workspaceApi.rail).mockResolvedValue(railFixture());
  vi.mocked(workspaceApi.decisions).mockResolvedValue({ decisions: [] });
  vi.mocked(workspaceApi.grants).mockResolvedValue({ grants: [] });
  vi.mocked(workspaceApi.connectors).mockResolvedValue({
    connectors: [], shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true,
  } as unknown as Awaited<ReturnType<typeof workspaceApi.connectors>>);
  vi.mocked(getConnections).mockImplementation(async (agentId: string) => ({
    agentId,
    skills: [{ skillId: 'my-helper', description: 'My private helper.', source: 'user', removable: true }],
  }));
  vi.mocked(listCatalogSkills).mockResolvedValue([
    { skillId: 'pdf-tools', description: 'Work with PDFs.', defaultAttached: false, connectors: [] },
  ]);
  vi.mocked(listUserSkills).mockResolvedValue([OWN]);
  vi.mocked(listAuthoredSkills).mockResolvedValue([]);
  vi.mocked(listCatalogRequests).mockResolvedValue([]);
  vi.mocked(getUserSkill).mockImplementation(async (id: string) => detail(id, 'My private helper.'));
  vi.mocked(createUserSkill).mockResolvedValue({ skillId: 'my-skill', created: true });
  vi.mocked(updateUserSkill).mockResolvedValue({ skillId: 'my-helper', created: false });
  vi.mocked(attachConnectionSkill).mockResolvedValue({ created: true });
  vi.mocked(getSkill).mockImplementation(async (id: string) => detail(id, 'A workspace skill.'));
  vi.mocked(upsertSkill).mockResolvedValue({ skillId: 'team-skill', created: true });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    const body = url.includes('/api/chat/agents') ? chatAgents : {};
    return { ok: true, status: 200, json: async () => body };
  }) as unknown as typeof fetch;
});

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const question = () => screen.queryByRole('dialog', { name: DISCARD_TITLE });

/** Settings > Skills, entered from the workspace (so there is an entry to go back to). */
async function openList() {
  window.history.pushState(null, '', LIST);
  render(<App />);
  await heading('Skills');
  await screen.findByText('My helper');
}

async function editFromList() {
  await openList();
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for my-helper' }), MENU);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit skill' }));
  await heading('Edit skill');
  await screen.findByDisplayValue('My private helper.');
}

/** Fill the create form with a valid skill. */
function fillNew() {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'my-skill' } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Does a thing.' } });
  fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Step one.' } });
}

describe('the skill editor on a page', () => {
  it('Create opens …/skills/new focused on "Create skill"; Create skill saves once and Back is not the empty form', async () => {
    await openList();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    const title = await heading('Create skill');
    expect(window.location.pathname).toBe(NEW);
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(screen.getByText('Write instructions your agent can use again.')).toBeVisible();
    fillNew();
    const create = screen.getByRole('button', { name: 'Create skill' });
    fireEvent.click(create);
    fireEvent.click(create);
    await heading('Skills');
    expect(createUserSkill).toHaveBeenCalledTimes(1);
    expect(attachConnectionSkill).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe(LIST);
    expect(question()).toBeNull();
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    window.history.back();
    await popped;
    expect(window.location.pathname).not.toBe(NEW);
  });

  it('Edit skill opens …/skills/<id>/edit; a freshly loaded skill shows no save bar', async () => {
    await editFromList();
    expect(window.location.pathname).toBe(EDIT);
    expect(getUserSkill).toHaveBeenCalledWith('my-helper');
    // The name identifies the skill: read-only, as in the dialog.
    expect(screen.getByLabelText('Name')).toHaveAttribute('readonly');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    // Nothing to leave behind: back goes straight to the list.
    fireEvent.click(screen.getByRole('link', { name: 'Back to Skills' }));
    await heading('Skills');
    expect(question()).toBeNull();
  });

  it('editing shows the bar; Discard puts back the loaded skill; Save saves once and returns', async () => {
    await editFromList();
    const description = screen.getByLabelText('Description');
    fireEvent.change(description, { target: { value: 'Changed my mind.' } });
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Description')).toHaveValue('My private helper.');
    expect(screen.queryByText('Unsaved changes')).toBeNull();

    // Default-attached and the files are part of the draft too.
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Available to all my agents/ }));
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByRole('checkbox', { name: /Available to all my agents/ })).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Add file' }));
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByLabelText('Bundle file path 1')).toBeNull();

    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Sharper helper.' } });
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    await heading('Skills');
    expect(updateUserSkill).toHaveBeenCalledTimes(1);
    expect(vi.mocked(updateUserSkill).mock.calls[0]![0]).toBe('my-helper');
    expect(vi.mocked(updateUserSkill).mock.calls[0]![1]).toContain('description: Sharper helper.');
    expect(window.location.pathname).toBe(LIST);
    expect(question()).toBeNull();
  });

  it('a raw-mode skill is not dirty when it loads, and Discard puts raw mode back', async () => {
    // A stored manifest that doesn't parse opens straight into the raw editor.
    vi.mocked(getUserSkill).mockResolvedValue({ ...detail('my-helper', 'x'), manifestYaml: 'description: no name\n' });
    window.history.replaceState(null, '', EDIT);
    render(<App />);
    await heading('Edit skill');
    const raw = await screen.findByLabelText('Raw SKILL.md');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    fireEvent.change(raw, { target: { value: '---\nname: my-helper\ndescription: fixed\n---\nBody' } });
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Raw SKILL.md')).toHaveValue('---\ndescription: no name\n---\nDo the helpful thing.');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('Discard after a failed save clears the save\'s error', async () => {
    vi.mocked(updateUserSkill).mockRejectedValueOnce(new Error('update skill: 500'));
    await editFromList();
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Sharper helper.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('update skill: 500')).toBeVisible();
    expect(window.location.pathname).toBe(EDIT);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Description')).toHaveValue('My private helper.');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    // A clean form shows no error from a save it no longer holds.
    expect(screen.queryByText('update skill: 500')).toBeNull();
  });

  it('Discard after switching to raw and editing puts the form back as loaded', async () => {
    await editFromList();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Advanced — edit raw SKILL\.md/ }));
    const raw = screen.getByLabelText('Raw SKILL.md');
    // Switching alone is not an edit.
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    fireEvent.change(raw, { target: { value: '---\nname: my-helper\ndescription: Edited in raw.\n---\nNew body' } });
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByLabelText('Raw SKILL.md')).toBeNull();
    expect(screen.getByLabelText('Description')).toHaveValue('My private helper.');
    expect(screen.getByLabelText('Instructions')).toHaveValue('Do the helpful thing.');
    expect(screen.getByRole('checkbox', { name: /Advanced — edit raw SKILL\.md/ })).not.toBeChecked();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('a raw-loaded skill switched to the form and edited: Discard puts raw mode back', async () => {
    vi.mocked(getUserSkill).mockResolvedValue({ ...detail('my-helper', 'x'), manifestYaml: 'description: no name\n' });
    window.history.replaceState(null, '', EDIT);
    render(<App />);
    await heading('Edit skill');
    fireEvent.change(await screen.findByLabelText('Raw SKILL.md'), {
      target: { value: '---\nname: my-helper\ndescription: fixed\n---\nBody' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Advanced — edit raw SKILL\.md/ }));
    expect(screen.getByLabelText('Description')).toHaveValue('fixed');
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Raw SKILL.md')).toHaveValue('---\ndescription: no name\n---\nDo the helpful thing.');
    expect(screen.queryByLabelText('Description')).toBeNull();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('a reload on …/skills/<id>/edit reopens the editor; a failed load shows its error', async () => {
    window.history.replaceState(null, '', EDIT);
    const { unmount } = render(<App />);
    await heading('Edit skill');
    expect(await screen.findByDisplayValue('My private helper.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Back to Skills' })).toHaveAttribute('href', LIST);
    unmount();

    vi.mocked(getUserSkill).mockRejectedValueOnce(new Error('skill not found'));
    window.history.replaceState(null, '', `${LIST}/missing/edit`);
    render(<App />);
    await heading('Edit skill');
    expect(await screen.findByText('skill not found')).toBeVisible();
    // No form to save a blank skill over the one that didn't load.
    expect(screen.queryByLabelText('Description')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByDisplayValue('My private helper.')).toBeVisible();
    expect(getUserSkill).toHaveBeenLastCalledWith('missing');
  });

  it('leaving with edits asks, and Cancel keeps the draft', async () => {
    await editFromList();
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Half typed' } });
    // A Settings tab.
    fireEvent.click(screen.getByRole('button', { name: /^Sites$/ }));
    let ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(EDIT);
    expect(screen.getByLabelText('Description')).toHaveValue('Half typed');
    // The back link.
    fireEvent.click(screen.getByRole('link', { name: 'Back to Skills' }));
    ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Discard' }));
    await heading('Skills');
    expect(updateUserSkill).not.toHaveBeenCalled();
  });

  it('a non-admin on …/skills/workspace/w1/edit lands on Skills', async () => {
    window.history.replaceState(null, '', `${LIST}/workspace/w1/edit`);
    render(<App />);
    await heading('Skills');
    expect(screen.queryByRole('heading', { level: 1, name: /Edit workspace skill/ })).toBeNull();
    expect(getSkill).not.toHaveBeenCalled();
  });

  it('an admin edits a workspace skill through the workspace API, and adds one from Browse', async () => {
    vi.mocked(getSession).mockResolvedValue(ADMIN);
    window.history.replaceState(null, '', `${LIST}/workspace/w1/edit`);
    const { unmount } = render(<App />);
    await heading('Edit workspace skill: w1');
    expect(await screen.findByDisplayValue('A workspace skill.')).toBeVisible();
    expect(getSkill).toHaveBeenCalledWith('w1');
    expect(getUserSkill).not.toHaveBeenCalled();
    unmount();

    window.history.replaceState(null, '', '/workspace');
    await openList();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Browse' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add to workspace' }));
    await heading('Add a skill to the workspace');
    expect(window.location.pathname).toBe(`${LIST}/workspace/new`);
    fillNew();
    fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));
    await heading('Skills');
    expect(upsertSkill).toHaveBeenCalledTimes(1);
    expect(createUserSkill).not.toHaveBeenCalled();
  });

  it('Adopt opens the adopted copy\'s editor', async () => {
    vi.mocked(listAuthoredSkills).mockResolvedValue([
      { skillId: 'drafted', agentId: 'a1', description: 'An agent-authored draft.', status: 'active' },
    ]);
    vi.mocked(adoptAuthoredSkill).mockResolvedValue({ skillId: 'drafted', created: true, adopted: true });
    await openList();
    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Actions for drafted' }), MENU);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await heading('Edit skill');
    expect(adoptAuthoredSkill).toHaveBeenCalledWith('a1', 'drafted');
    expect(window.location.pathname).toBe(`${LIST}/drafted/edit`);
    expect(getUserSkill).toHaveBeenCalledWith('drafted');
    expect(screen.getByRole('link', { name: 'Back to Skills' })).toHaveAttribute('href', LIST);
  });

  it('back from the editor keeps the picked agent and tab', async () => {
    chatAgents = [
      { agentId: 'a1', displayName: 'Scout', visibility: 'personal' },
      { agentId: 'a2', displayName: 'Ranger', visibility: 'personal' },
    ];
    await openList();
    fireEvent.change(await screen.findByRole('combobox', { name: 'Agent' }), { target: { value: 'a2' } });
    await waitFor(() => expect(getConnections).toHaveBeenCalledWith('a2'));
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Browse' }));
    expect(screen.getByRole('tab', { name: 'Browse' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await heading('Create skill');
    fireEvent.click(screen.getByRole('link', { name: 'Back to Skills' }));
    await heading('Skills');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Agent' })).toHaveValue('a2'));
    expect(screen.getByRole('tab', { name: 'Browse' })).toHaveAttribute('aria-selected', 'true');
  });

  it('Advanced is a disclosure', async () => {
    window.history.replaceState(null, '', NEW);
    render(<App />);
    await heading('Create skill');
    const toggle = screen.getByRole('button', { name: 'Advanced' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Add file' })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Add file' })).toBeVisible();
    expect(screen.getByText('No extra files. This is a single-file (SKILL.md-only) skill.')).toBeVisible();
  });

  it('SkillsAppStore imports no shadcn dialog', () => {
    const src = readFileSync(join(__dirname, '..', 'SkillsAppStore.tsx'), 'utf8');
    expect(src).not.toMatch(/from '@\/components\/ui\/dialog'/);
  });
});

describe('from an agent\'s Skills', () => {
  const AGENT_SKILLS = '/workspace/agents/a1/settings/skills';
  const SCOUT = { id: 'a1', name: 'Scout', state: 'resting' as const, now: null, counter: null, startedAt: null, stoppedReason: null };

  it('Create from an agent\'s Skills opens …/skills/agents/<id>/new, attaches the new skill to that agent, and returns to the agent\'s Skills', async () => {
    vi.mocked(workspaceApi.board).mockResolvedValue({ agents: [SCOUT] });
    vi.mocked(workspaceApi.agent).mockResolvedValue({
      agent: SCOUT,
      conversationId: 'c-now',
      thread: [],
      decisions: { status: 'ok' },
      past: [],
      latest: null,
      memory: { rules: { status: 'unavailable', doc: null } },
    } as unknown as Awaited<ReturnType<typeof workspaceApi.agent>>);
    window.history.replaceState(null, '', AGENT_SKILLS);
    render(<App />);
    await heading('Scout settings');
    fireEvent.click(await screen.findByRole('button', { name: 'Create' }));
    await heading('Create skill');
    expect(window.location.pathname).toBe(`${LIST}/agents/a1/new`);
    expect(await screen.findByText('Write instructions Scout can use again.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Back to Agent settings' })).toHaveAttribute('href', AGENT_SKILLS);
    fillNew();
    fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));
    await heading('Scout settings');
    expect(createUserSkill).toHaveBeenCalledTimes(1);
    expect(attachConnectionSkill).toHaveBeenCalledWith('a1', 'my-skill');
    expect(window.location.pathname).toBe(AGENT_SKILLS);
  });

  it('a pasted …/skills/agents/<id>/new link goes back to that agent\'s Skills', async () => {
    window.history.replaceState(null, '', `${LIST}/agents/a1/new`);
    render(<App />);
    await heading('Create skill');
    expect(screen.getByRole('link', { name: 'Back to Agent settings' })).toHaveAttribute('href', AGENT_SKILLS);
  });
});
