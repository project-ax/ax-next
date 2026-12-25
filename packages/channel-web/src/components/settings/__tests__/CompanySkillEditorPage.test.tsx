/**
 * The company skill editor on a page: Add at `/workspace/settings/skills/workspace/new`, Edit at
 * `…/skills/workspace/<skillId>/edit`, inside Settings on the shared `EditorPage`, for admins. (These began as the
 * person's own skill editor, which had the same form.)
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
import { HttpError } from '@/lib/http';
import { addSkill, getSkill, listSkills, updateSkill } from '@/lib/skills';
import type { SkillDetail, SkillSummary } from '@ax/skills';

vi.mock('@/lib/bootstrap-status', () => ({ fetchBootstrapStatus: vi.fn(async () => 'completed') }));
vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return { ...actual, getSession: vi.fn(async () => null) };
});
vi.mock('@/lib/skills-api', async (original) => ({ ...(await original<object>()), readSkillOffers: async () => [] }));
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
vi.mock('@/lib/skills', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listSkills: vi.fn(),
  getSkill: vi.fn(),
  addSkill: vi.fn(),
  updateSkill: vi.fn(),
}));
vi.mock('@/lib/connectors', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listConnectors: vi.fn(async () => []),
}));
const LIST = '/workspace/settings/skills';
const NEW = `${LIST}/workspace/new`;
const EDIT = `${LIST}/workspace/my-helper/edit`;
const DISCARD_TITLE = 'Discard unsaved changes?';
const ALICE: AuthSession = { user: { id: 'u2', email: 'alice@local', name: 'Alice', role: 'user' } };
const ADMIN: AuthSession = { user: { id: 'u1', email: 'root@local', name: 'Root', role: 'admin' } };
const MENU = { button: 0, ctrlKey: false };

const HELPER: SkillSummary = {
  id: 'my-helper',
  description: 'A company helper.',
  version: 1,
  scope: 'global',
  connectors: [],
  defaultAttached: false,
  updatedAt: '2026-05-20T10:00:00.000Z',
} as SkillSummary;

const detail = (id: string, description: string): SkillDetail =>
  ({
    ...HELPER,
    id,
    description,
    manifestYaml: `name: ${id}\ndescription: ${description}\nversion: 1\n`,
    bodyMd: 'Do the helpful thing.',
    files: [],
    revision: 'r1',
  }) as SkillDetail;

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, '', '/workspace');
  vi.mocked(getSession).mockResolvedValue(ADMIN);
  vi.mocked(workspaceApi.board).mockResolvedValue({ agents: [] });
  vi.mocked(workspaceApi.tasks).mockResolvedValue({ tasks: [], unavailableAgents: [] });
  vi.mocked(workspaceApi.rail).mockResolvedValue(railFixture());
  vi.mocked(workspaceApi.decisions).mockResolvedValue({ decisions: [] });
  vi.mocked(workspaceApi.grants).mockResolvedValue({ grants: [] });
  vi.mocked(workspaceApi.connectors).mockResolvedValue({
    connectors: [], shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true,
  } as unknown as Awaited<ReturnType<typeof workspaceApi.connectors>>);
  vi.mocked(listSkills).mockResolvedValue([HELPER]);
  vi.mocked(getSkill).mockImplementation(async (id: string) => detail(id, 'A company helper.'));
  vi.mocked(addSkill).mockResolvedValue(undefined);
  vi.mocked(updateSkill).mockResolvedValue(undefined);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    const body = url.includes('/api/chat/agents') ? [{ agentId: 'a1', displayName: 'Scout', visibility: 'personal' }] : url.endsWith('/api/skills') ? { skills: [], canTeach: false } : {};
    return { ok: true, status: 200, json: async () => body };
  }) as unknown as typeof fetch;
});

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const question = () => screen.queryByRole('dialog', { name: DISCARD_TITLE });

/** Admin › Skills, entered from the workspace (so there is an entry to go back to). */
async function openList() {
  window.history.pushState(null, '', LIST);
  render(<App />);
  await heading('Skills');
  await screen.findByText('My helper');
}

async function editFromList() {
  await openList();
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for My helper' }), MENU);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
  await heading('Edit skill: my-helper');
  await screen.findByDisplayValue('A company helper.');
}

/** Fill the create form with a valid skill. */
function fillNew() {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'my-skill' } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Does a thing.' } });
  fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Step one.' } });
}

describe('the company skill editor on a page', () => {
  it('Add skill opens …/skills/workspace/new focused on "Add a skill"; it saves once and Back is not the empty form', async () => {
    await openList();
    fireEvent.click(screen.getByRole('button', { name: 'Add skill' }));
    const title = await heading('Add a skill');
    expect(window.location.pathname).toBe(NEW);
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(screen.getByText('Every agent will know it.')).toBeVisible();
    fillNew();
    const create = screen.getByRole('button', { name: 'Create skill' });
    fireEvent.click(create);
    fireEvent.click(create);
    await heading('Skills');
    expect(addSkill).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe(LIST);
    expect(question()).toBeNull();
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    window.history.back();
    await popped;
    expect(window.location.pathname).not.toBe(NEW);
  });

  it('Edit skill opens …/skills/workspace/<id>/edit; a freshly loaded skill shows no save bar', async () => {
    await editFromList();
    expect(window.location.pathname).toBe(EDIT);
    expect(getSkill).toHaveBeenCalledWith('my-helper');
    // Every agent knows it already.
    expect(screen.queryByText('Every agent will know it.')).toBeNull();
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
    expect(screen.getByLabelText('Description')).toHaveValue('A company helper.');
    expect(screen.queryByText('Unsaved changes')).toBeNull();

    // The files are part of the draft too.
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add file' }));
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByLabelText('Bundle file path 1')).toBeNull();

    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Sharper helper.' } });
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    await heading('Skills');
    expect(updateSkill).toHaveBeenCalledTimes(1);
    expect(vi.mocked(updateSkill).mock.calls[0]![0]).toBe('my-helper');
    expect(vi.mocked(updateSkill).mock.calls[0]![1]).toContain('description: Sharper helper.');
    expect(window.location.pathname).toBe(LIST);
    expect(question()).toBeNull();
  });

  it('a raw-mode skill is not dirty when it loads, and Discard puts raw mode back', async () => {
    // A stored manifest that doesn't parse opens straight into the raw editor.
    vi.mocked(getSkill).mockResolvedValue({ ...detail('my-helper', 'x'), manifestYaml: 'description: no name\n' });
    window.history.replaceState(null, '', EDIT);
    render(<App />);
    await heading('Edit skill: my-helper');
    const raw = await screen.findByLabelText('Raw SKILL.md');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    fireEvent.change(raw, { target: { value: '---\nname: my-helper\ndescription: fixed\n---\nBody' } });
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Raw SKILL.md')).toHaveValue('---\ndescription: no name\n---\nDo the helpful thing.');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('Discard after a failed save clears the save\'s error', async () => {
    const failed = 'We couldn’t save this skill just now. Try again.';
    vi.mocked(updateSkill).mockRejectedValueOnce(new HttpError('/admin/skills/my-helper', 500));
    await editFromList();
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Sharper helper.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(failed)).toBeVisible();
    expect(window.location.pathname).toBe(EDIT);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Description')).toHaveValue('A company helper.');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    // A clean form shows no error from a save it no longer holds.
    expect(screen.queryByText(failed)).toBeNull();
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
    expect(screen.getByLabelText('Description')).toHaveValue('A company helper.');
    expect(screen.getByLabelText('Instructions')).toHaveValue('Do the helpful thing.');
    expect(screen.getByRole('checkbox', { name: /Advanced — edit raw SKILL\.md/ })).not.toBeChecked();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('a raw-loaded skill switched to the form and edited: Discard puts raw mode back', async () => {
    vi.mocked(getSkill).mockResolvedValue({ ...detail('my-helper', 'x'), manifestYaml: 'description: no name\n' });
    window.history.replaceState(null, '', EDIT);
    render(<App />);
    await heading('Edit skill: my-helper');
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

  it('a reload on …/skills/workspace/<id>/edit reopens the editor; a failed load shows its error', async () => {
    window.history.replaceState(null, '', EDIT);
    const { unmount } = render(<App />);
    await heading('Edit skill: my-helper');
    expect(await screen.findByDisplayValue('A company helper.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Back to Skills' })).toHaveAttribute('href', LIST);
    unmount();

    vi.mocked(getSkill).mockRejectedValueOnce(new HttpError('/admin/skills/missing', 500));
    window.history.replaceState(null, '', `${LIST}/workspace/missing/edit`);
    render(<App />);
    await heading('Edit skill: missing');
    expect(await screen.findByText('We couldn’t load this skill just now. Nothing was lost.')).toBeVisible();
    // No form to save a blank skill over the one that didn't load.
    expect(screen.queryByLabelText('Description')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByDisplayValue('A company helper.')).toBeVisible();
    expect(getSkill).toHaveBeenLastCalledWith('missing');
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
    expect(updateSkill).not.toHaveBeenCalled();
  });

  it.each([NEW, EDIT])('%s is nobody else’s: they get the Skills page, and the skill is never read', async (path) => {
    vi.mocked(getSession).mockResolvedValue(ALICE);
    window.history.replaceState(null, '', path);
    render(<App />);
    await heading('Skills');
    expect(window.location.pathname).toBe('/workspace/skills');
    expect(screen.queryByLabelText('Instructions')).toBeNull();
    expect(getSkill).not.toHaveBeenCalled();
    expect(listSkills).not.toHaveBeenCalled();
  });

  it('Advanced is a disclosure', async () => {
    window.history.replaceState(null, '', NEW);
    render(<App />);
    await heading('Add a skill');
    const toggle = screen.getByRole('button', { name: 'Advanced' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Add file' })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Add file' })).toBeVisible();
    expect(screen.getByText('No extra files. This is a single-file (SKILL.md-only) skill.')).toBeVisible();
  });
});
