import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react';
import { AgentForm } from '../AgentForm';
import { RoutedAdminShell } from './routed-admin-shell';
import type { AdminAgent } from '@/lib/admin';
import { parseSettingsRoute } from '@/lib/settings-route';
import { headingOutline, headingOutlineProblems } from '@/test-utils/heading-outline';

// Mock the wire clients at the lib boundary — no network.
vi.mock('@/lib/admin', () => ({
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
}));
// The attachment sections only render on the edit page; stub them so these
// tests stay on the form. The skill stub keeps its last
// `onSaved` so a test can play a skill-attachment save.
const skillSection = vi.hoisted(() => ({
  onSaved: undefined as undefined | ((next: never[]) => void),
}));
vi.mock('../SkillAttachmentsSection', () => ({
  SkillAttachmentsSection: (props: { onSaved?: (next: never[]) => void }) => {
    skillSection.onSaved = props.onSaved;
    return null;
  },
}));
vi.mock('../AuthoredSkillsSection', () => ({
  AuthoredSkillsSection: () => null,
}));

import {
  listAdminAgents,
  getAdminAgent,
  createAgent,
  deleteAgent,
  listTeams,
  listAgentModelOptions,
  listAgentToolOptions,
  patchAgent,
  getAgentIdentity,
  putAgentIdentity,
} from '@/lib/admin';
import { PROD_TOOL_CATALOG } from '@/lib/__tests__/agent-tool-catalog.fixture';

/** Open the nth agent's actions menu and pick an item; resolves once the item's action has run (it runs a tick after the menu closes). */
async function chooseAgentAction(item: 'Edit' | 'Delete', index = 0) {
  const trigger = within(screen.getByRole('list', { name: 'Agents' })).getAllByRole('button', { name: /^Actions for / })[index]!;
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

const mockList = vi.mocked(listAdminAgents);
const mockDelete = vi.mocked(deleteAgent);

/** What GET /admin/agents/models returns for these tests — the deployment's
 *  allow-list ∩ the provider plugin's supported models. */
const MODEL_OPTIONS = [
  { id: 'anthropic/claude-sonnet-4-6', label: 'Claude Sonnet 4.6', kind: 'either' as const },
  { id: 'anthropic/claude-opus-4-7', label: 'Claude Opus 4.7', kind: 'default' as const },
];

const AGENT: AdminAgent = {
  id: 'agent-1',
  ownerId: 'user-1',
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

// A wildcard/bare agent — persisted with an empty allowedTools (a valid,
// store-allowed state). The combined AgentForm Save must NOT force this agent
// to enumerate tools just to edit its identity (TASK-147).
const BARE_AGENT: AdminAgent = {
  ...AGENT,
  id: 'agent-bare',
  displayName: 'Bare Bot',
  allowedTools: [],
  mcpConfigIds: [],
};

/** The agents list, the way Settings shows it: New agent and Edit open the editor's own page (S6b-3b). */
const LIST = '/workspace/settings/agents';

/** Settings > Agents, inside the shell, so the list's openers reach the editor page and its exits come back. */
function renderList() {
  window.history.replaceState(null, '', LIST);
  return render(<RoutedAdminShell isAdmin onClose={() => {}} initialRoute={parseSettingsRoute(LIST)!} />);
}

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

/** On the edit page Save is on the bar, which shows once something changed: rename, then save. */
function renameAndSave(name = 'Renamed Bot') {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
  save();
}

beforeEach(() => {
  window.history.replaceState(null, '', '/workspace');
  vi.mocked(getAdminAgent).mockImplementation(async (id) => {
    const agents = await listAdminAgents();
    const agent = agents.find((item) => item.id === id);
    if (!agent) throw new Error('agent unavailable');
    return agent;
  });
  // GET /admin/agents/tools — the picker's names (TASK-1214). Re-set before
  // every test so one test's rejected or never-settling read can't leak.
  vi.mocked(listAgentToolOptions).mockResolvedValue(PROD_TOOL_CATALOG);
});

describe('AgentForm — styled delete confirm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listAgentModelOptions).mockResolvedValue({ models: MODEL_OPTIONS, defaultModel: 'anthropic/claude-sonnet-4-6' });
    mockList.mockResolvedValue([AGENT]);
    mockDelete.mockResolvedValue(undefined);
  });

  it('a failed agent-list read offers Try again (no empty state beside it) and reads again', async () => {
    mockList.mockReset();
    mockList.mockRejectedValueOnce(new Error('agents-down'));
    mockList.mockResolvedValueOnce([AGENT]);
    render(<AgentForm />);
    await screen.findByText('agents-down');
    expect(screen.queryByText('No agents yet.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Research Bot')).toBeTruthy();
    expect(mockList).toHaveBeenCalledTimes(2);
  });

  it("each agent's actions menu has Edit and Delete; Delete asks \"Delete agent?\" with the data-loss copy, and once deleted, focus parks on New agent", async () => {
    mockList.mockResolvedValue([AGENT, { ...AGENT, id: 'agent-2', displayName: 'Team Bot' }]);
    render(<AgentForm />);
    await screen.findByText('Team Bot');
    const trigger = screen.getByRole('button', { name: 'Actions for Research Bot' });
    expect(screen.getByRole('button', { name: 'Actions for Team Bot' })).toBeInTheDocument();
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Edit', 'Delete']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete agent?' });
    expect(dialog).toHaveTextContent('Delete Research Bot? We will delete its conversations, the files in them, the files it saved and its routines along with it. This cannot be undone.');
    mockList.mockResolvedValue([{ ...AGENT, id: 'agent-2', displayName: 'Team Bot' }]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete agent' }));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('agent-1'));
    await waitFor(() => expect(screen.queryByText('Research Bot')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New agent' })));
  });

  it('does not use the OS confirm; clicking delete opens a styled dialog', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    render(<AgentForm />);

    await waitFor(() => {
      expect(screen.getByText('Research Bot')).toBeTruthy();
    });

    await chooseAgentAction('Delete');

    await waitFor(() => {
      expect(screen.getByText('Delete agent?')).toBeTruthy();
    });
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Research Bot');
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  // TASK-718: deleting an agent deletes its conversations, the files in them,
  // the files it saved, and its routines. The dialog used to say only "This
  // cannot be undone", which left a person free to assume their chats survive
  // the agent. It must say what goes, and must not promise anything is kept.
  it('says plainly what is deleted with the agent, and promises nothing is kept', async () => {
    render(<AgentForm />);
    await waitFor(() => {
      expect(screen.getByText('Research Bot')).toBeTruthy();
    });
    await chooseAgentAction('Delete');
    await waitFor(() => {
      expect(screen.getByText('Delete agent?')).toBeTruthy();
    });
    const body = within(screen.getByRole('dialog')).getByText(/cannot be undone/i);
    const text = body.textContent ?? '';
    expect(text).toMatch(/conversations/i);
    expect(text).toMatch(/files/i);
    expect(text).toMatch(/routines/i);
    expect(text).not.toMatch(/\b(keep|kept|retain|archive)/i);
    // The agent's name stays in the sentence so the person can see WHICH one.
    expect(text).toContain('Research Bot');
  });

  it('confirm path → calls deleteAgent with the id', async () => {
    render(<AgentForm />);
    await waitFor(() => {
      expect(screen.getByText('Research Bot')).toBeTruthy();
    });

    await chooseAgentAction('Delete');
    await waitFor(() => {
      expect(screen.getByText('Delete agent?')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete agent' }));

    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith('agent-1');
    });
  });

  it('after an agent is deleted, focus lands on New agent', async () => {
    render(<AgentForm />);
    await screen.findByText('Research Bot');
    mockList.mockResolvedValue([]);
    await chooseAgentAction('Delete');
    fireEvent.click(await screen.findByRole('button', { name: 'Delete agent' }));
    await screen.findByText('No agents yet.');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New agent' })));
  });

  it('cancel path → dialog closes and deleteAgent is NOT called', async () => {
    render(<AgentForm />);
    await waitFor(() => {
      expect(screen.getByText('Research Bot')).toBeTruthy();
    });

    await chooseAgentAction('Delete');
    await waitFor(() => {
      expect(screen.getByText('Delete agent?')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(screen.queryByText('Delete agent?')).toBeNull();
    });
    expect(mockDelete).not.toHaveBeenCalled();
  });
});

/*
  THE EDITOR IS A PAGE OF ITS OWN (S6b-3b). It used to be a screen in place of
  the list (S5b, option A), under the list's title; now it has an address and
  its own title, and its back link returns to the list.
*/
describe('AgentForm — the page and its editor page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listAgentModelOptions).mockResolvedValue({ models: MODEL_OPTIONS, defaultModel: 'anthropic/claude-sonnet-4-6' });
    vi.mocked(listTeams).mockResolvedValue([]);
    vi.mocked(getAgentIdentity).mockResolvedValue({ identity: '', soul: '' });
    mockList.mockResolvedValue([AGENT]);
  });

  it('the list is a page: h1 Agents, with New agent as its primary action', async () => {
    render(<AgentForm />);
    await screen.findByText('Research Bot');
    expect(headingOutline()).toEqual(['h1: Agents']);
    const header = screen.getByRole('heading', { level: 1, name: 'Agents' }).closest('header')!;
    expect(within(header).getByRole('button', { name: 'New agent' })).toBeInTheDocument();
  });

  it('the edit page is titled Edit {name} (one h1, no broken outline); Back to Agents returns to the list', async () => {
    renderList();
    await screen.findByText('Research Bot');
    await chooseAgentAction('Edit');
    await screen.findByRole('heading', { level: 1, name: 'Edit Research Bot' });
    expect(window.location.pathname).toBe(`${LIST}/agent-1/edit`);
    expect(headingOutline().filter((h) => h.startsWith('h1:'))).toEqual(['h1: Edit Research Bot']);
    expect(headingOutlineProblems()).toEqual([]);
    // The page's actions belong to the list.
    expect(screen.queryByRole('button', { name: 'New agent' })).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: 'Back to Agents' }));
    expect(await screen.findByRole('list', { name: 'Agents' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Edit Research Bot' })).toBeNull();
    expect(screen.getByRole('button', { name: 'New agent' })).toBeInTheDocument();
  });

  it('a new agent’s page is titled New agent', async () => {
    renderList();
    await screen.findByText('Research Bot');
    fireEvent.click(screen.getByRole('button', { name: 'New agent' }));
    await screen.findByRole('heading', { level: 1, name: 'New agent' });
    expect(window.location.pathname).toBe(`${LIST}/new`);
    expect(headingOutline().filter((h) => h.startsWith('h1:'))).toEqual(['h1: New agent']);
  });
});

describe('AgentForm — team picker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listAgentModelOptions).mockResolvedValue({ models: MODEL_OPTIONS, defaultModel: 'anthropic/claude-sonnet-4-6' });
    mockList.mockResolvedValue([AGENT]);
    vi.mocked(listTeams).mockResolvedValue([]);
  });

  it('the team picker names each team by its displayName (TASK-571)', async () => {
    // The route's real shape. The picker used to read `.name`, which this
    // wire never carries, so every option rendered with no text at all.
    vi.mocked(listTeams).mockResolvedValue([
      {
        id: 'team_1',
        displayName: 'Engineering',
        createdBy: 'u1',
        createdAt: '2026-09-01T12:00:00.000Z',
      },
    ]);
    renderList();
    await waitFor(() => expect(screen.getByText('Research Bot')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /new agent/i }));
    const teamRadio = await screen.findByRole('radio', { name: /team/i });
    await waitFor(() => expect((teamRadio as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(teamRadio);
    const option = await screen.findByRole('option', { name: 'Engineering' });
    expect((option as HTMLOptionElement).value).toBe('team_1');
  });
});

describe('AgentForm — identity editor (TASK-142, TASK-989)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listAgentModelOptions).mockResolvedValue({ models: MODEL_OPTIONS, defaultModel: 'anthropic/claude-sonnet-4-6' });
    mockList.mockResolvedValue([AGENT]);
    vi.mocked(listTeams).mockResolvedValue([]);
    vi.mocked(patchAgent).mockResolvedValue(undefined);
    vi.mocked(putAgentIdentity).mockResolvedValue(undefined);
  });

  it('opening edit loads the agent’s identity and soul into the two fields', async () => {
    vi.mocked(getAgentIdentity).mockResolvedValue({
      identity: 'I am Ada.',
      soul: 'I value clarity.',
    });
    renderList();
    await waitFor(() => expect(screen.getByText('Research Bot')).toBeTruthy());

    await chooseAgentAction('Edit');

    await waitFor(() =>
      expect(getAgentIdentity).toHaveBeenCalledWith('agent-1'),
    );
    await waitFor(() => {
      expect((screen.getByLabelText('Identity') as HTMLTextAreaElement).value).toBe(
        'I am Ada.',
      );
    });
    expect((screen.getByLabelText('Soul') as HTMLTextAreaElement).value).toBe(
      'I value clarity.',
    );
  });

  it('has no operating-instructions field and names no .ax files', async () => {
    vi.mocked(getAgentIdentity).mockResolvedValue({ identity: 'I am Ada.', soul: 'Kind.' });
    const { container } = renderList();
    await waitFor(() => expect(screen.getByText('Research Bot')).toBeTruthy());
    await chooseAgentAction('Edit');
    await waitFor(() =>
      expect((screen.getByLabelText('Identity') as HTMLTextAreaElement).value).toBe('I am Ada.'),
    );

    expect(screen.queryByLabelText(/Operating instructions/)).toBeNull();
    expect(container.textContent ?? '').not.toMatch(/\.ax\//);
    expect(container.textContent ?? '').not.toMatch(/AGENTS\.md|IDENTITY\.md|SOUL\.md/);
    // The two help lines say what each field is, in the agreed words.
    expect(
      screen.getByText('How this agent describes itself. It can update this as it grows.'),
    ).toBeTruthy();
    expect(
      screen.getByText('Its values and the boundaries it holds. It can update this too.'),
    ).toBeTruthy();
  });

  it('shows the loading line while the identity loads', async () => {
    vi.mocked(getAgentIdentity).mockReturnValue(new Promise(() => {}));
    renderList();
    await waitFor(() => expect(screen.getByText('Research Bot')).toBeTruthy());
    await chooseAgentAction('Edit');
    expect(await screen.findByText('Loading the agent’s identity…')).toBeTruthy();
    expect((screen.getByLabelText('Identity') as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByLabelText('Soul') as HTMLTextAreaElement).disabled).toBe(true);
  });

  it('when the identity fails to load, the fields stay disabled and Save leaves the identity alone', async () => {
    vi.mocked(getAgentIdentity).mockRejectedValue(new Error('get agent identity: 503'));
    renderList();
    await waitFor(() => expect(screen.getByText('Research Bot')).toBeTruthy());
    await chooseAgentAction('Edit');

    expect(
      await screen.findByText(
        'We couldn’t load this agent’s identity, so saving leaves it as it is.',
      ),
    ).toBeTruthy();
    expect((screen.getByLabelText('Identity') as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByLabelText('Soul') as HTMLTextAreaElement).disabled).toBe(true);

    renameAndSave();
    await waitFor(() => expect(patchAgent).toHaveBeenCalled());
    // A blank form written back over text we never read is the bug this stops.
    expect(putAgentIdentity).not.toHaveBeenCalled();
  });

  it('a failed identity read offers Try again; on success the fields enable and the notice goes', async () => {
    vi.mocked(getAgentIdentity)
      .mockRejectedValueOnce(new Error('get agent identity: 503'))
      .mockResolvedValueOnce({ identity: 'I am Ada.', soul: 'Kind.' });
    renderList();
    await waitFor(() => expect(screen.getByText('Research Bot')).toBeTruthy());
    await chooseAgentAction('Edit');
    await screen.findByText('We couldn’t load this agent’s identity, so saving leaves it as it is.');
    expect((screen.getByLabelText('Identity') as HTMLTextAreaElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect((screen.getByLabelText('Identity') as HTMLTextAreaElement).value).toBe('I am Ada.'));
    expect(getAgentIdentity).toHaveBeenCalledTimes(2);
    expect((screen.getByLabelText('Identity') as HTMLTextAreaElement).disabled).toBe(false);
    expect((screen.getByLabelText('Soul') as HTMLTextAreaElement).disabled).toBe(false);
    expect(screen.queryByText(/We couldn’t load this agent’s identity/)).toBeNull();
  });

  it('saves identity and soul only', async () => {
    vi.mocked(getAgentIdentity).mockResolvedValue({
      identity: 'I am Ada.',
      soul: 'old soul',
    });
    renderList();
    await waitFor(() => expect(screen.getByText('Research Bot')).toBeTruthy());

    await chooseAgentAction('Edit');
    await waitFor(() =>
      expect((screen.getByLabelText('Soul') as HTMLTextAreaElement).value).toBe(
        'old soul',
      ),
    );

    fireEvent.change(screen.getByLabelText('Soul'), {
      target: { value: 'I value rigor.' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(putAgentIdentity).toHaveBeenCalledWith('agent-1', {
        identity: 'I am Ada.',
        soul: 'I value rigor.',
      }),
    );
  });
});

describe('AgentForm — identity save decoupled from tools gate (TASK-147)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listAgentModelOptions).mockResolvedValue({ models: MODEL_OPTIONS, defaultModel: 'anthropic/claude-sonnet-4-6' });
    vi.mocked(listTeams).mockResolvedValue([]);
    vi.mocked(patchAgent).mockResolvedValue(undefined);
    vi.mocked(putAgentIdentity).mockResolvedValue(undefined);
    vi.mocked(createAgent).mockResolvedValue(AGENT);
    vi.mocked(getAgentIdentity).mockResolvedValue({
      identity: 'I am Bare.',
      soul: 'old soul',
    });
  });

  it('an identity-only edit on a wildcard/bare agent saves without forcing a tool list', async () => {
    mockList.mockResolvedValue([BARE_AGENT]);
    renderList();
    await waitFor(() => expect(screen.getByText('Bare Bot')).toBeTruthy());

    await chooseAgentAction('Edit');
    await waitFor(() =>
      expect((screen.getByLabelText('Soul') as HTMLTextAreaElement).value).toBe(
        'old soul',
      ),
    );
    // TASK-1214 — a wildcard agent's picker shows nothing ticked, which would
    // understate its reach without this line.
    expect(screen.getByText(/can use every tool, because none are picked/)).toBeTruthy();

    // Change ONLY the identity files; leave Allowed tools empty (the agent is
    // bare and the user has no intention of enumerating tools).
    fireEvent.change(screen.getByLabelText('Soul'), {
      target: { value: 'I value freedom.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    // The identity write must happen — the tools gate must NOT abort the submit.
    await waitFor(() =>
      expect(putAgentIdentity).toHaveBeenCalledWith('agent-bare', {
        identity: 'I am Bare.',
        soul: 'I value freedom.',
      }),
    );
    expect(
      screen.queryByText(/pick at least one tool/i),
    ).toBeNull();

    // The PATCH must NOT send the empty wildcard pair (allowedTools=[] AND
    // mcpConfigIds=[]) — the server rejects that combo. Those fields are omitted
    // so the agent stays bare.
    expect(patchAgent).toHaveBeenCalledTimes(1);
    const patchBody = vi.mocked(patchAgent).mock.calls[0]?.[1] ?? {};
    expect(patchBody).not.toHaveProperty('allowedTools');
    expect(patchBody).not.toHaveProperty('mcpConfigIds');
  });

  it('still blocks a NEW agent that lists no tools (gate preserved on create)', async () => {
    mockList.mockResolvedValue([]);
    renderList();
    await waitFor(() =>
      expect(screen.getByText(/No agents yet/i)).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole('button', { name: /new agent/i }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Toolless' },
    });
    // Leave Allowed tools empty — once the list has loaded. Before it lands the
    // gate says "still loading" instead (pinned in the TASK-1214 block).
    await screen.findByRole('checkbox', { name: 'Bash' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(screen.getByText(/pick at least one tool/i)).toBeTruthy(),
    );
    expect(createAgent).not.toHaveBeenCalled();
    expect(putAgentIdentity).not.toHaveBeenCalled();

    // TASK-341 / audit D2 — the message reads as an instruction rather than a
    // schema complaint ("agent must list at least one tool"), it names a place
    // to start so the field is answerable (TASK-1214: the picker's "Files and
    // commands" group, not raw tool names), and it renders through the `Alert`
    // primitive rather than one of the two hand-rolled destructive divs this
    // file used to carry (which had drifted to different padding from each
    // other — the whole argument for the primitive).
    expect(
      screen.getByText(
        'Pick at least one tool for this agent — “Files and commands” is a safe start.',
      ),
    ).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert).toBeVisible();
  });

  it('still blocks clearing the tool list on an agent that HAD tools (no silent demotion to wildcard)', async () => {
    mockList.mockResolvedValue([AGENT]); // allowedTools: ['Bash']
    renderList();
    await waitFor(() => expect(screen.getByText('Research Bot')).toBeTruthy());

    await chooseAgentAction('Edit');
    const bash = await screen.findByRole('checkbox', { name: 'Bash' });
    expect(bash).toBeChecked();

    // Clear the previously-populated tool list.
    fireEvent.click(bash);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(screen.getByText(/pick at least one tool/i)).toBeTruthy(),
    );
    expect(patchAgent).not.toHaveBeenCalled();
    expect(putAgentIdentity).not.toHaveBeenCalled();
  });
});

// TASK-1214 — "Allowed tools" is a picker of the names this deployment really
// has (GET /admin/agents/tools), not a free-text field. A saved name the list
// doesn't have is flagged but never dropped implicitly: a successful read only
// proves it is missing from THIS boot (web tools load only with a key, for
// one), so a plain Save sends it back, and only the owner's "Remove" click
// takes it out. Nothing keeps a history of an agent's tools.
describe('AgentForm — tool picker (TASK-1214)', () => {
  const ROUTINES = [
    'routine_list',
    'routine_get',
    'routine_create',
    'routine_update',
    'routine_delete',
    'routine_fire_now',
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listAgentModelOptions).mockResolvedValue({ models: MODEL_OPTIONS, defaultModel: 'anthropic/claude-sonnet-4-6' });
    vi.mocked(listTeams).mockResolvedValue([]);
    vi.mocked(patchAgent).mockResolvedValue(undefined);
    vi.mocked(putAgentIdentity).mockResolvedValue(undefined);
    vi.mocked(createAgent).mockResolvedValue(AGENT);
    vi.mocked(getAgentIdentity).mockResolvedValue({ identity: 'I am Research Bot.', soul: 'old soul' });
  });

  /** Open the edit page for `agent`, the only agent in the list. */
  async function openEdit(agent: AdminAgent) {
    mockList.mockResolvedValue([agent]);
    renderList();
    await screen.findByText(agent.displayName);
    await chooseAgentAction('Edit');
    await screen.findByRole('heading', { name: `Edit ${agent.displayName}` });
  }

  /** Open the new-agent page and name the agent. */
  async function openNew(name: string) {
    mockList.mockResolvedValue([]);
    renderList();
    await screen.findByText(/No agents yet/i);
    fireEvent.click(screen.getByRole('button', { name: /new agent/i }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
  }

  it('the Routines group adds its six tools to a new agent', async () => {
    await openNew('Fern');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Routines' }));
    await waitFor(() =>
      expect((screen.getByLabelText('Model') as HTMLSelectElement).value).not.toBe(''),
    );
    save();
    await waitFor(() =>
      expect(createAgent).toHaveBeenCalledWith(expect.objectContaining({ allowedTools: ROUTINES })),
    );
  });

  it('Save keeps its name and says it is busy while it saves, and Cancel waits for it', async () => {
    let finish: (agent: AdminAgent) => void = () => {};
    vi.mocked(createAgent).mockReturnValue(new Promise<AdminAgent>((resolve) => (finish = resolve)));
    await openNew('Fern');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Routines' }));
    await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>('Model').value).not.toBe(''));
    save();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-busy', 'true'));
    // Cancel is off while the save is in flight: the form stays open.
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { name: 'New agent' })).toBeInTheDocument();
    finish(AGENT);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'New agent' })).toBeNull());
  });

  it('an existing explicit list loads ticked and saves back unchanged', async () => {
    const FERN: AdminAgent = {
      ...AGENT,
      allowedTools: [
        'Bash',
        'Read',
        'Write',
        'Edit',
        'routine_create',
        'routine_list',
        'routine_get',
        'routine_update',
        'routine_delete',
      ],
    };
    await openEdit(FERN);
    for (const name of FERN.allowedTools) {
      expect(await screen.findByRole('checkbox', { name })).toBeChecked();
    }
    for (const name of ['routine_fire_now', 'Glob', 'Grep', 'Routines']) {
      expect(screen.getByRole('checkbox', { name })).not.toBeChecked();
    }
    expect(screen.queryByText(/available here/)).toBeNull();

    renameAndSave();
    await waitFor(() =>
      expect(patchAgent).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({ allowedTools: FERN.allowedTools }),
      ),
    );
  });

  it('a saved name the list lacks is flagged, can’t be picked, and a plain save keeps it', async () => {
    await openEdit({ ...AGENT, allowedTools: ['Bash', 'routines'] });
    await screen.findByText(/“routines” isn’t available here/);
    expect(screen.queryByRole('checkbox', { name: 'routines' })).toBeNull();

    renameAndSave();
    await waitFor(() =>
      expect(patchAgent).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({ allowedTools: ['Bash', 'routines'] }),
      ),
    );
    // The rest of the save (the identity write) goes through too.
    await waitFor(() => expect(putAgentIdentity).toHaveBeenCalled());
  });

  // The case that earned this: web tools load only when this boot has a key,
  // so a boot without one must not delete them from an identity-only save.
  it('tools this boot doesn’t run survive a plain save', async () => {
    vi.mocked(listAgentToolOptions).mockResolvedValue({
      ...PROD_TOOL_CATALOG,
      tools: PROD_TOOL_CATALOG.tools.filter((n) => !n.startsWith('web_')),
    });
    await openEdit({ ...AGENT, allowedTools: ['Bash', 'web_search', 'web_extract'] });
    await screen.findByText(/aren’t available here/);

    renameAndSave();
    await waitFor(() =>
      expect(patchAgent).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({ allowedTools: ['Bash', 'web_search', 'web_extract'] }),
      ),
    );
    await waitFor(() => expect(putAgentIdentity).toHaveBeenCalled());
  });

  // Blocking Save here would re-create the TASK-147 over-gating: an owner
  // could not edit this agent's identity until they cleaned up its tools.
  it('an agent whose saved list holds only unknown names still saves as it is', async () => {
    await openEdit({ ...AGENT, allowedTools: ['routines'] });
    await screen.findByText(/“routines” isn’t available here/);

    renameAndSave();
    await waitFor(() =>
      expect(patchAgent).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({ allowedTools: ['routines'] }),
      ),
    );
    await waitFor(() => expect(putAgentIdentity).toHaveBeenCalled());
  });

  it('clicking Remove on tools this boot doesn’t run, then saving, drops them', async () => {
    vi.mocked(listAgentToolOptions).mockResolvedValue({
      ...PROD_TOOL_CATALOG,
      tools: PROD_TOOL_CATALOG.tools.filter((n) => !n.startsWith('web_')),
    });
    await openEdit({ ...AGENT, allowedTools: ['Bash', 'web_search', 'web_extract'] });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove them' }));
    expect(screen.queryByText(/aren’t available here/)).toBeNull();
    // The button sits inside the form; removing must not submit it.
    expect(patchAgent).not.toHaveBeenCalled();

    save();
    await waitFor(() =>
      expect(patchAgent).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({ allowedTools: ['Bash'] }),
      ),
    );
    await waitFor(() => expect(putAgentIdentity).toHaveBeenCalled());
  });

  it('removing every saved name cannot turn the agent into a wildcard', async () => {
    await openEdit({ ...AGENT, allowedTools: ['routines'] });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove it' }));

    save();
    await waitFor(() => expect(screen.getByText(/pick at least one tool/i)).toBeTruthy());
    expect(patchAgent).not.toHaveBeenCalled();
    expect(putAgentIdentity).not.toHaveBeenCalled();
  });

  it('when the tool list cannot load, the saved list is kept exactly', async () => {
    vi.mocked(listAgentToolOptions).mockRejectedValue(new Error('list agent tools: 503'));
    await openEdit({ ...AGENT, allowedTools: ['Bash', 'routines'] });
    await screen.findByText(/this agent keeps the ones it has: Bash, routines/);

    renameAndSave();
    await waitFor(() =>
      expect(patchAgent).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({ allowedTools: ['Bash', 'routines'] }),
      ),
    );
  });

  it('a new agent cannot be saved when the tool list cannot load', async () => {
    vi.mocked(listAgentToolOptions).mockRejectedValue(new Error('list agent tools: 503'));
    await openNew('Fern');
    await screen.findByText(/We couldn’t load the list of tools\./);

    save();
    await waitFor(() =>
      expect(
        screen.getByText(/couldn’t load the list of tools, so there’s nothing to pick yet.*Try again/),
      ).toBeTruthy(),
    );
    expect(createAgent).not.toHaveBeenCalled();
  });

  it('a failed model list offers Try again, which reads it again', async () => {
    vi.mocked(listAgentModelOptions).mockRejectedValueOnce(new Error('models-503'));
    await openNew('Fern');
    await screen.findByText(/We couldn’t load the model list \(models-503\)\./);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(/couldn’t load the model list/)).toBeNull());
    expect(listAgentModelOptions).toHaveBeenCalledTimes(2);
  });

  it('a failed tool list offers Try again, which reads it again', async () => {
    vi.mocked(listAgentToolOptions).mockRejectedValueOnce(new Error('list agent tools: 503'));
    await openNew('Fern');
    await screen.findByText(/We couldn’t load the list of tools\./);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('checkbox', { name: 'Bash' })).toBeTruthy();
    expect(screen.queryByText(/couldn’t load the list of tools/)).toBeNull();
    expect(listAgentToolOptions).toHaveBeenCalledTimes(2);
  });

  it('closing and reopening the form reads the tool list again', async () => {
    vi.mocked(listAgentToolOptions).mockRejectedValueOnce(new Error('list agent tools: 503'));
    await openNew('Fern');
    await screen.findByText(/We couldn’t load the list of tools\./);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    // The typed name is an edit, so leaving asks first.
    const ask = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
    fireEvent.click(within(ask).getByRole('button', { name: 'Discard' }));
    fireEvent.click(await screen.findByRole('button', { name: /new agent/i }));
    expect(await screen.findByRole('checkbox', { name: 'Bash' })).toBeTruthy();
    expect(screen.queryByText(/couldn’t load the list of tools/)).toBeNull();
    expect(listAgentToolOptions).toHaveBeenCalledTimes(2);
  });

  // A skill-attachment save swaps in a new `editing` object. Re-reading the
  // tool list then would blank the picker to "Loading…" mid-edit, so the read
  // is keyed on the form being open, not on `editing`.
  it('a skill-attachment save does not read the tool list again', async () => {
    await openEdit(AGENT);
    expect(await screen.findByRole('checkbox', { name: 'Bash' })).toBeTruthy();
    expect(listAgentToolOptions).toHaveBeenCalledTimes(1);

    act(() => skillSection.onSaved!([]));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('checkbox', { name: 'Bash' })).toBeTruthy();
    expect(screen.queryByText('Loading the list of tools…')).toBeNull();
    expect(listAgentToolOptions).toHaveBeenCalledTimes(1);
  });

  it('saving while the tool list is still loading keeps the saved list', async () => {
    vi.mocked(listAgentToolOptions).mockReturnValue(new Promise(() => {}));
    await openEdit({ ...AGENT, allowedTools: ['Bash', 'routines'] });
    expect(screen.getByText('Loading the list of tools…')).toBeTruthy();

    renameAndSave();
    await waitFor(() =>
      expect(patchAgent).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({ allowedTools: ['Bash', 'routines'] }),
      ),
    );
  });

  it('a new agent saved before the list loads is told to wait, not to pick', async () => {
    vi.mocked(listAgentToolOptions).mockReturnValue(new Promise(() => {}));
    await openNew('Fern');

    save();
    await waitFor(() =>
      expect(
        screen.getByText('We’re still loading the list of tools. Give it a second and try again.'),
      ).toBeTruthy(),
    );
    expect(createAgent).not.toHaveBeenCalled();
  });

  it('duplicate saved names collapse to one', async () => {
    await openEdit({ ...AGENT, allowedTools: ['Bash', 'Bash', 'routine_get'] });
    await screen.findByRole('checkbox', { name: 'routine_get' });

    renameAndSave();
    await waitFor(() =>
      expect(patchAgent).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({ allowedTools: ['Bash', 'routine_get'] }),
      ),
    );
  });
});

describe('AgentForm — model policy (Default, moved notice, PATCH body)', () => {
  const ADMIN_DEFAULT_OPTIONS = [
    { id: 'anthropic/claude-sonnet-4-6', label: 'Claude Sonnet 4.6', kind: 'either' as const },
    { id: 'openrouter/moonshotai/kimi-k3', label: 'Kimi K3', kind: 'either' as const },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listTeams).mockResolvedValue([]);
    vi.mocked(patchAgent).mockResolvedValue(undefined);
    vi.mocked(putAgentIdentity).mockResolvedValue(undefined);
    vi.mocked(createAgent).mockResolvedValue(AGENT);
    vi.mocked(getAgentIdentity).mockResolvedValue({ identity: '', soul: '' });
  });

  const modelSelect = () => screen.getByLabelText<HTMLSelectElement>('Model');

  it("pre-selects the admin's Default for a NEW agent (not just the first option)", async () => {
    vi.mocked(listAgentModelOptions).mockResolvedValue({
      models: ADMIN_DEFAULT_OPTIONS,
      defaultModel: 'openrouter/moonshotai/kimi-k3',
    });
    mockList.mockResolvedValue([]);
    renderList();
    await waitFor(() => expect(screen.getByText(/No agents yet/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /new agent/i }));
    await waitFor(() => expect(modelSelect().value).toBe('openrouter/moonshotai/kimi-k3'));
  });

  it('falls back to the first option when the server names no Default', async () => {
    vi.mocked(listAgentModelOptions).mockResolvedValue({ models: ADMIN_DEFAULT_OPTIONS, defaultModel: null });
    mockList.mockResolvedValue([]);
    renderList();
    await waitFor(() => expect(screen.getByText(/No agents yet/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /new agent/i }));
    await waitFor(() => expect(modelSelect().value).toBe('anthropic/claude-sonnet-4-6'));
  });

  it('an edit that leaves the model alone sends NO model in the PATCH (a swapped agent keeps its stored model)', async () => {
    vi.mocked(listAgentModelOptions).mockResolvedValue({ models: ADMIN_DEFAULT_OPTIONS, defaultModel: 'anthropic/claude-sonnet-4-6' });
    // The server resolved this agent onto the Default because its own model was removed.
    mockList.mockResolvedValue([{ ...AGENT, requestedModel: 'openrouter/moonshotai/kimi-k3' }]);
    renderList();
    await waitFor(() => expect(screen.getByText('Research Bot')).toBeTruthy());
    await chooseAgentAction('Edit');
    await waitFor(() => expect(modelSelect().value).toBe('anthropic/claude-sonnet-4-6'));

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed Bot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchAgent).toHaveBeenCalledTimes(1));
    const body = vi.mocked(patchAgent).mock.calls[0]?.[1] ?? {};
    expect(body).toMatchObject({ displayName: 'Renamed Bot' });
    expect(body).not.toHaveProperty('model');
  });

  it('an edit that changes the model sends it', async () => {
    vi.mocked(listAgentModelOptions).mockResolvedValue({ models: ADMIN_DEFAULT_OPTIONS, defaultModel: 'anthropic/claude-sonnet-4-6' });
    mockList.mockResolvedValue([AGENT]);
    renderList();
    await waitFor(() => expect(screen.getByText('Research Bot')).toBeTruthy());
    await chooseAgentAction('Edit');
    await waitFor(() => expect(modelSelect().value).toBe('anthropic/claude-sonnet-4-6'));

    fireEvent.change(modelSelect(), { target: { value: 'openrouter/moonshotai/kimi-k3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchAgent).toHaveBeenCalledTimes(1));
    expect(vi.mocked(patchAgent).mock.calls[0]?.[1]).toMatchObject({ model: 'openrouter/moonshotai/kimi-k3' });
  });

  it('tells the owner their agent moved, in plain words', async () => {
    vi.mocked(listAgentModelOptions).mockResolvedValue({ models: ADMIN_DEFAULT_OPTIONS, defaultModel: 'anthropic/claude-sonnet-4-6' });
    mockList.mockResolvedValue([{ ...AGENT, requestedModel: 'openrouter/moonshotai/kimi-k3' }]);
    renderList();
    await waitFor(() => expect(screen.getByText('Research Bot')).toBeTruthy());
    await chooseAgentAction('Edit');
    expect(
      await screen.findByText(
        'Your admin changed the available models, so this agent is using Claude Sonnet 4.6 now. Pick a different model to change it.',
      ),
    ).toBeInTheDocument();
  });

  it('shows no notice for an agent on its own model', async () => {
    vi.mocked(listAgentModelOptions).mockResolvedValue({ models: ADMIN_DEFAULT_OPTIONS, defaultModel: 'anthropic/claude-sonnet-4-6' });
    mockList.mockResolvedValue([AGENT]);
    renderList();
    await waitFor(() => expect(screen.getByText('Research Bot')).toBeTruthy());
    await chooseAgentAction('Edit');
    await waitFor(() => expect(modelSelect().value).toBe('anthropic/claude-sonnet-4-6'));
    expect(screen.queryByText(/Your admin changed the available models/)).toBeNull();
  });
});

it('opens resolved agent details so a stored removed model is shown as the Default', async () => {
  vi.mocked(listAgentModelOptions).mockResolvedValue({ models: MODEL_OPTIONS, defaultModel: 'anthropic/claude-sonnet-4-6' });
  vi.mocked(listTeams).mockResolvedValue([]);
  vi.mocked(getAgentIdentity).mockResolvedValue({ identity: '', soul: '' });
  mockList.mockResolvedValue([{ ...AGENT, model: 'openrouter/removed' }]);
  vi.mocked(getAdminAgent).mockResolvedValue({ ...AGENT, requestedModel: 'openrouter/removed' });
  renderList();
  await screen.findByText('Research Bot');
  await chooseAgentAction('Edit');
  expect(await screen.findByText(/Your admin changed the available models/)).toBeInTheDocument();
  expect(getAdminAgent).toHaveBeenCalledWith(AGENT.id);
  await waitFor(() => expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe(AGENT.model));
});

it('keeps a delayed Edit read from replacing a new agent draft', async () => {
  mockList.mockResolvedValue([AGENT]);
  let release!: (agent: typeof AGENT) => void;
  vi.mocked(getAdminAgent).mockImplementation(() => new Promise((resolve) => { release = resolve; }));
  renderList();
  await screen.findByText('Research Bot');
  await chooseAgentAction('Edit');
  await waitFor(() => expect(getAdminAgent).toHaveBeenCalled());
  // Each editor is a page now: back to the list (nothing typed yet, so nothing asks), then New agent.
  fireEvent.click(screen.getByRole('link', { name: 'Back to Agents' }));
  fireEvent.click(await screen.findByRole('button', { name: 'New agent' }));
  const name = await screen.findByLabelText('Name');
  fireEvent.change(name, { target: { value: 'New draft' } });
  release(AGENT);
  await waitFor(() => expect(getAdminAgent).toHaveBeenCalledWith(AGENT.id));
  expect(await screen.findByRole('heading', { name: 'New agent' })).toBeInTheDocument();
  expect(name).toHaveValue('New draft');
});

it('keeps a delayed first Edit from replacing a newer Edit', async () => {
  const other = { ...AGENT, id: 'agent-other', displayName: 'Other Bot' };
  mockList.mockResolvedValue([AGENT, other]);
  let first!: (agent: typeof AGENT) => void;
  let second!: (agent: typeof AGENT) => void;
  vi.mocked(getAdminAgent).mockImplementation((id) => new Promise((resolve) => {
    if (id === AGENT.id) first = resolve; else second = resolve;
  }));
  renderList();
  await screen.findByText('Other Bot');
  await chooseAgentAction('Edit', 0);
  // Each editor is a page now: back to the list, then the second agent's Edit.
  fireEvent.click(await screen.findByRole('link', { name: 'Back to Agents' }));
  await screen.findByRole('list', { name: 'Agents' });
  await chooseAgentAction('Edit', 1);
  second(other);
  await screen.findByRole('heading', { name: 'Edit Other Bot' });
  first(AGENT);
  await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Other Bot'));
  expect(screen.queryByRole('heading', { name: 'Edit Research Bot' })).toBeNull();
});

// TASK-799 — connectors are added from the workspace rail now, not assigned
// per agent in this form. Neither a create nor an edit, for a personal or a team
// agent, may render a connector picker, an access notice for one, or a team-agent
// sign-in affordance.
describe('AgentForm — no per-agent connector assignment (TASK-799)', () => {
  const TEAMS = [
    { id: 'team_1', displayName: 'Engineering', createdBy: 'u1', createdAt: '2026-09-01T12:00:00.000Z' },
  ];
  const PERSONAL_AGENT: AdminAgent = { ...AGENT, connectorAttachments: ['github'] };
  const TEAM_AGENT: AdminAgent = {
    ...AGENT,
    id: 'team-agent-1',
    ownerId: 'team_1',
    ownerType: 'team',
    visibility: 'team',
    displayName: 'Team Bot',
    connectorAttachments: ['github'],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listAgentModelOptions).mockResolvedValue({ models: MODEL_OPTIONS, defaultModel: 'anthropic/claude-sonnet-4-6' });
    vi.mocked(listTeams).mockResolvedValue(TEAMS);
    vi.mocked(getAgentIdentity).mockResolvedValue({ identity: '', soul: '' });
    mockList.mockResolvedValue([PERSONAL_AGENT, TEAM_AGENT]);
  });

  function expectNoConnectorAssignment() {
    const form = screen.getByLabelText('Name').closest('form')!;
    expect(within(form).queryByText(/^Connectors$/)).toBeNull();
    expect(within(form).queryByText(/No connectors yet/i)).toBeNull();
    // The tool picker's boxes are the only checkboxes the form may hold.
    const tools = within(form).getByRole('group', { name: 'Allowed tools' });
    expect(within(form).queryAllByRole('checkbox').filter((c) => !tools.contains(c))).toHaveLength(0);
    expect(within(form).queryByTestId('connector-access-notice')).toBeNull();
    expect(within(form).queryByRole('button', { name: /connect|sign in/i })).toBeNull();
  }

  it('a new agent (personal, then switched to team) has no connector section', async () => {
    renderList();
    await screen.findByText('Research Bot');
    fireEvent.click(screen.getByRole('button', { name: /new agent/i }));
    await waitFor(() => expect((screen.getByLabelText('Model') as HTMLSelectElement).value).not.toBe(''));
    expectNoConnectorAssignment();
    const teamRadio = screen.getByRole('radio', { name: /team/i });
    await waitFor(() => expect((teamRadio as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(teamRadio);
    await screen.findByRole('option', { name: 'Engineering' });
    expectNoConnectorAssignment();
  });

  it.each([
    [0, 'Research Bot'],
    [1, 'Team Bot'],
  ])('editing agent #%i (%s), which has connectors, shows no picker and no sign-in', async (idx, name) => {
    renderList();
    await screen.findByText(name);
    await chooseAgentAction('Edit', idx);
    await screen.findByRole('heading', { name: `Edit ${name}` });
    await waitFor(() => expect((screen.getByLabelText('Model') as HTMLSelectElement).value).not.toBe(''));
    expectNoConnectorAssignment();
  });
});
