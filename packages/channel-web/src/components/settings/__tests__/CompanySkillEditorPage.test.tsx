/**
 * The company skill editor on a page: Add at `/workspace/settings/skills/workspace/new`, Edit at
 * `…/skills/workspace/<skillId>/edit`, inside Settings on the shared `EditorPage`, for admins. (These began as the
 * person's own skill editor, which had the same form.)
 *
 * The real `App` mounts (so the URL, history, the leave guard's question and Settings' shell are the real ones) with
 * only the data calls mocked. Pages are checked for what they do, not how they look.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '@/App';
import { getSession, type AuthSession } from '@/lib/auth';
import { workspaceApi } from '@/lib/workspace-api';
import { rail as railFixture } from '@/components/workspace/__tests__/rail-fixture';
import { pushPath } from '@/lib/app-history';
import { HttpError } from '@/lib/http';
import { addSkill, getSkill, listSkills, updateSkill } from '@/lib/skills';
import { companySkill } from './company-skills-server';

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

const helper = (id: string) => companySkill({ id, title: 'My helper', description: 'A company helper.', bodyMd: 'Do the helpful thing.' });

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
  vi.mocked(listSkills).mockResolvedValue([{ id: 'my-helper', title: 'My helper', description: 'A company helper.', author: null }]);
  vi.mocked(getSkill).mockImplementation(async (id: string) => helper(id));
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
  await heading('Edit My helper');
  await screen.findByDisplayValue('A company helper.');
}

const box = (name: string) => screen.getByRole('textbox', { name });
const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } });
function fillNew() {
  type('Name', 'My skill');
  type('What it’s for', 'Does a thing.');
  type('How to do it', 'Step one.');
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
    const submit = screen.getByRole('button', { name: 'Add skill' });
    fireEvent.click(submit);
    fireEvent.click(submit);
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
    expect(box('Name')).toHaveValue('My helper');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    // Nothing to leave behind: back goes straight to the list.
    fireEvent.click(screen.getByRole('link', { name: 'Back to Skills' }));
    await heading('Skills');
    expect(question()).toBeNull();
  });

  it('editing shows the bar; Discard puts back the loaded skill; Save saves once, says so and returns', async () => {
    await editFromList();
    type('What it’s for', 'Changed my mind.');
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(box('What it’s for')).toHaveValue('A company helper.');
    expect(screen.queryByText('Unsaved changes')).toBeNull();

    type('What it’s for', 'Sharper helper.');
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    await heading('Skills');
    await waitFor(() => expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent('Skill saved'));
    expect(updateSkill).toHaveBeenCalledTimes(1);
    expect(vi.mocked(updateSkill).mock.calls[0]![0]).toBe('my-helper');
    expect(vi.mocked(updateSkill).mock.calls[0]![1]).toContain('description: Sharper helper.');
    expect(window.location.pathname).toBe(LIST);
    expect(question()).toBeNull();
  });

  it('a save that lands after they left moves nobody', async () => {
    let land = () => {};
    vi.mocked(updateSkill).mockReturnValue(new Promise((resolve) => (land = () => resolve(undefined))));
    await editFromList();
    type('What it’s for', 'Sharper helper.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(screen.getByRole('link', { name: 'Back to Skills' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: DISCARD_TITLE })).getByRole('button', { name: 'Discard' }));
    await heading('Skills');
    fireEvent.click(await screen.findByRole('button', { name: 'Add skill' }));
    await heading('Add a skill');
    type('Name', 'Another one');
    land();
    await waitFor(() => expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent('Skill saved'));
    expect(window.location.pathname).toBe(NEW);
    expect(box('Name')).toHaveValue('Another one');
  });

  it('a reload on …/skills/workspace/<id>/edit reopens the editor; a failed load shows its error', async () => {
    window.history.replaceState(null, '', EDIT);
    const { unmount } = render(<App />);
    await heading('Edit My helper');
    expect(await screen.findByDisplayValue('A company helper.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Back to Skills' })).toHaveAttribute('href', LIST);
    unmount();

    vi.mocked(getSkill).mockRejectedValueOnce(new HttpError('/admin/skills/missing', 500));
    window.history.replaceState(null, '', `${LIST}/workspace/missing/edit`);
    render(<App />);
    await heading('Edit skill');
    expect(await screen.findByText('We couldn’t open this skill just now. Try again.')).toBeVisible();
    // No form to save a blank skill over the one that didn't load.
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByDisplayValue('A company helper.')).toBeVisible();
    expect(getSkill).toHaveBeenLastCalledWith('missing');
  });

  it('from one skill to another, nothing of the first is in the second, or saved over it', async () => {
    let open = () => {};
    vi.mocked(getSkill).mockImplementation((id) =>
      id === 'my-helper'
        ? Promise.resolve(helper(id))
        : new Promise((resolve) => (open = () => resolve(companySkill({ id, title: 'Other', description: 'Another one.', bodyMd: 'Other steps.', revision: 'nine' })))),
    );
    await editFromList();
    act(() => pushPath(`${LIST}/workspace/other/edit`));
    await heading('Edit skill');
    expect(screen.queryByRole('textbox')).toBeNull();
    await act(async () => open());
    await heading('Edit Other');
    expect([box('Name'), box('What it’s for'), box('How to do it')].map((b) => (b as HTMLInputElement).value)).toEqual(['Other', 'Another one.', 'Other steps.']);
    type('How to do it', 'New steps.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateSkill).toHaveBeenCalledTimes(1));
    const [id, skillMd, sent] = vi.mocked(updateSkill).mock.calls[0]!;
    expect([id, sent.revision]).toEqual(['other', 'nine']);
    expect(skillMd).toContain('title: Other\ndescription: Another one.\n');
  });

  it('leaving with edits asks, and Cancel keeps the draft', async () => {
    await editFromList();
    type('What it’s for', 'Half typed');
    // A Settings tab.
    fireEvent.click(screen.getByRole('button', { name: /^Sites$/ }));
    let ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(EDIT);
    expect(box('What it’s for')).toHaveValue('Half typed');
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
    expect(screen.queryByRole('textbox', { name: 'How to do it' })).toBeNull();
    expect(getSkill).not.toHaveBeenCalled();
    expect(listSkills).not.toHaveBeenCalled();
  });
});
