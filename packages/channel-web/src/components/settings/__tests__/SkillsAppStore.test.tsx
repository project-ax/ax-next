import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { SkillsAppStore, forgetSkillsStoreView } from '../SkillsAppStore';
import { readReturnTo } from '@/lib/app-history';
import { knownAppPath } from '@/lib/settings-route';
import { AgentSettings } from '@/components/workspace/AgentSettings';
import { humanizeId } from '@/lib/humanize';
import type { ConnectionSkill, CatalogSkillListing } from '@/lib/connections';
import type { SkillSummary, AuthoredSkillListing } from '@ax/skills';

vi.mock('@/lib/connections', () => ({
  getConnections: vi.fn(),
  detachConnectionSkill: vi.fn(),
  attachConnectionSkill: vi.fn(),
  listCatalogSkills: vi.fn(),
}));
vi.mock('@/lib/agents', () => ({ listChatAgents: vi.fn() }));
vi.mock('@/lib/user-skills', () => ({
  listUserSkills: vi.fn(),
  listAuthoredSkills: vi.fn(),
  getUserSkill: vi.fn(),
  createUserSkill: vi.fn(),
  updateUserSkill: vi.fn(),
  deleteUserSkill: vi.fn(),
  shareUserSkill: vi.fn(),
  adoptAuthoredSkill: vi.fn(),
  deleteAuthoredSkill: vi.fn(),
}));
vi.mock('@/lib/skills', () => ({
  setSkillDefaultAttached: vi.fn(),
  deleteSkill: vi.fn(),
  getSkill: vi.fn(),
  upsertSkill: vi.fn(),
  updateSkill: vi.fn(),
}));
vi.mock('@/lib/catalog', () => ({
  listCatalogRequests: vi.fn(),
  decideCatalogRequest: vi.fn(),
}));
vi.mock('@/lib/admin', () => ({
  listAdminAgents: vi.fn(),
  patchAgentSkillAttachments: vi.fn(),
}));
vi.mock('@/components/admin/BundleReviewDialog', () => ({
  BundleReviewDialog: () => <div data-testid="bundle-review" />,
}));

import { getConnections, listCatalogSkills } from '@/lib/connections';
import { listChatAgents } from '@/lib/agents';
import {
  listUserSkills,
  listAuthoredSkills,
  adoptAuthoredSkill,
  deleteAuthoredSkill,
  deleteUserSkill,
  shareUserSkill,
} from '@/lib/user-skills';
import { setSkillDefaultAttached } from '@/lib/skills';
import { listCatalogRequests } from '@/lib/catalog';
import { listAdminAgents, patchAgentSkillAttachments, type AdminAgent } from '@/lib/admin';

const mockGetConnections = vi.mocked(getConnections);
const mockListCatalog = vi.mocked(listCatalogSkills);
const mockListAgents = vi.mocked(listChatAgents);
const mockListUserSkills = vi.mocked(listUserSkills);
const mockListAuthored = vi.mocked(listAuthoredSkills);
const mockListRequests = vi.mocked(listCatalogRequests);
const mockAdoptAuthored = vi.mocked(adoptAuthoredSkill);
const mockSetDefault = vi.mocked(setSkillDefaultAttached);
const mockListAdminAgents = vi.mocked(listAdminAgents);
const mockPatchAgentSkills = vi.mocked(patchAgentSkillAttachments);
const mockDeleteAuthored = vi.mocked(deleteAuthoredSkill);
const mockDeleteUserSkill = vi.mocked(deleteUserSkill);

const INSTALLED: ConnectionSkill[] = [
  { skillId: 'web-search', description: 'Search the web.', source: 'default', removable: false },
  { skillId: 'my-helper', description: 'My private helper.', source: 'user', removable: true },
];
const CATALOG: CatalogSkillListing[] = [
  { skillId: 'web-search', description: 'Search the web.', defaultAttached: true, connectors: [] },
  { skillId: 'pdf-tools', description: 'Work with PDFs.', defaultAttached: false, connectors: ['pdf'] },
];

const SKILLS = '/workspace/settings/skills';

beforeEach(() => {
  vi.resetAllMocks();
  // The store remembers its agent and tab for the page load; each test starts fresh, on Settings > Skills.
  forgetSkillsStoreView();
  window.history.replaceState(null, '', SKILLS);
  authoredTitle = 'An agent-authored draft.';
  mockListAgents.mockResolvedValue([
    { agentId: 'a1', displayName: 'My Agent', visibility: 'personal' },
  ]);
  mockGetConnections.mockResolvedValue({ agentId: 'a1', skills: INSTALLED });
  mockListCatalog.mockResolvedValue(CATALOG);
  mockListUserSkills.mockResolvedValue([
    {
      id: 'my-helper',
      description: 'My private helper.',
      version: 1,
      scope: 'user',
      connectors: [],
      defaultAttached: false,
      updatedAt: '2026-05-20T10:00:00.000Z',
    } as SkillSummary,
  ]);
  mockListAuthored.mockResolvedValue([]);
  mockListRequests.mockResolvedValue([]);
  mockListAdminAgents.mockResolvedValue([]);
  mockPatchAgentSkills.mockResolvedValue({ id: 'a1' } as unknown as AdminAgent);
  mockSetDefault.mockResolvedValue(undefined);
});

// A skill row is a list item whose controls are its Install button and its "Actions for {id}" menu. Rows are found by
// their title; tests are keyed on: installed and catalog rows by the humanised id, an authored draft by its description.
let authoredTitle = 'An agent-authored draft.';
function rowTitle(key: string): string {
  const [kind, ...rest] = key.split('-');
  return kind === 'authored' ? authoredTitle : humanizeId(rest.join('-'));
}
const LIST_NAME: Record<string, string> = {
  installed: 'Installed skills',
  catalog: 'Available in your workspace',
  authored: 'Authored by your agents',
};
// Scoped to the shelf the key names: "Web search" is both an installed row and (were it not installed) a catalog one.
const shelf = (key: string, query: 'find' | 'get' | 'query'): HTMLElement | null | Promise<HTMLElement> => {
  const name = LIST_NAME[key.split('-')[0]!]!;
  return query === 'find' ? screen.findByRole('list', { name, hidden: true })
    : query === 'get' ? screen.getByRole('list', { name, hidden: true })
    : screen.queryByRole('list', { name, hidden: true });
};
const findRow = async (key: string): Promise<HTMLElement> =>
  (await within(await (shelf(key, 'find') as Promise<HTMLElement>)).findByText(rowTitle(key))).closest('li')!;
const getRow = (key: string): HTMLElement =>
  within(shelf(key, 'get') as HTMLElement).getByText(rowTitle(key)).closest('li')!;
const queryRow = (key: string): HTMLElement | null => {
  const list = shelf(key, 'query') as HTMLElement | null;
  return list === null ? null : within(list).queryByText(rowTitle(key))?.closest('li') ?? null;
};

const MENU = { button: 0, ctrlKey: false };
const skillIdOf = (key: string): string => key.split('-').slice(1).join('-');
/** Switch to the key's tab, find its row and open its "Actions for {skill id}" menu. */
async function openSkillActions(key: string, tabName?: string) {
  fireEvent.mouseDown(screen.getByRole('tab', { name: tabName ?? (key.startsWith('catalog-') ? 'Browse' : 'Installed') }));
  const row = await findRow(key);
  fireEvent.pointerDown(within(row).getByRole('button', { name: `Actions for ${skillIdOf(key)}`, hidden: true }), MENU);
  return row;
}
/** Open the row's menu and pick an item. An item's action runs a tick after the menu closes. */
async function pickSkillAction(key: string, item: string, tabName?: string) {
  await openSkillActions(key, tabName);
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

describe('SkillsAppStore', () => {
  /**
   * A walk on a fresh cluster found the page arguing with itself. With nothing
   * installed and nothing in the catalog it said, stacked on one screen:
   *
   *   "No skills installed yet. Install one from your workspace below..."
   *   "Nothing left to install — everything in your workspace is already on
   *    this assistant."
   *
   * The first points at a shelf that is also empty. The second is vacuously
   * true at 0 of 0 and congratulates a first-run user for finishing something
   * they never started. Both came from branching on `notInstalled.length === 0`,
   * which cannot tell "the catalog is empty" from "you installed all of it".
   */
  it('an empty catalog reads as empty, not as everything-already-installed', async () => {
    mockGetConnections.mockResolvedValue({ agentId: 'a1', skills: [] });
    mockListCatalog.mockResolvedValue([]);
    mockListUserSkills.mockResolvedValue([]);
    render(<SkillsAppStore isAdmin={false} />);

    expect(
      await screen.findByText(/Your workspace catalog is empty/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Nothing left to install/i)).toBeNull();
    // ...and the installed half stops pointing "below" at that same empty shelf.
    expect(screen.getByText(/Create one to get started/i)).toBeInTheDocument();
    expect(screen.queryByText(/from your workspace below/i)).toBeNull();
  });

  /** The congratulatory line still earns its place when it is actually true. */
  it('keeps everything-already-installed when the catalog is non-empty', async () => {
    mockGetConnections.mockResolvedValue({
      agentId: 'a1',
      skills: [
        { skillId: 'web-search', description: 'Search the web.', source: 'default', removable: false },
        { skillId: 'pdf-tools', description: 'Work with PDFs.', source: 'default', removable: true },
      ],
    });
    mockListUserSkills.mockResolvedValue([]);
    render(<SkillsAppStore isAdmin={false} />);

    expect(await screen.findByText(/Nothing left to install/i)).toBeInTheDocument();
    expect(screen.queryByText(/Your workspace catalog is empty/i)).toBeNull();
  });

  it('renders INSTALLED with a count and NOT INSTALLED with a count', async () => {
    render(<SkillsAppStore isAdmin={false} />);
    // Wait for both shelves to settle (the catalog row is the last to render).
    expect(await findRow('catalog-pdf-tools')).toBeInTheDocument();
    // Two installed skills: web-search (default) + my-helper (user).
    expect(screen.getByText(/^Installed \(2\)/)).toBeInTheDocument();
    // web-search is installed (default) → INSTALLED shows it.
    expect(getRow('installed-web-search')).toBeInTheDocument();
    // pdf-tools is NOT installed → it shows on the catalog shelf.
    expect(screen.getByText('Work with PDFs.')).toBeInTheDocument();
    // The not-installed heading reflects the post-exclusion count (1: pdf-tools).
    expect(screen.getByText(/^Not installed .* \(1\)/)).toBeInTheDocument();
  });

  it('excludes installed skills from the NOT INSTALLED shelf', async () => {
    render(<SkillsAppStore isAdmin={false} />);
    // Wait for the installed exclusion to land (the default row renders) before
    // counting Install buttons.
    await findRow('catalog-pdf-tools');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Browse' }));
    // Only one "Install" button — for pdf-tools — since web-search is installed.
    const installButtons = screen.getAllByRole('button', { name: /^Install$/i });
    expect(installButtons).toHaveLength(1);
    // web-search is NOT on the catalog shelf (it's installed).
    expect(queryRow('catalog-web-search')).toBeNull();
  });

  it('a default-installed row shows the default marker and opens onto its note, with nothing to remove', async () => {
    render(<SkillsAppStore isAdmin={false} />);
    const row = await openSkillActions('installed-web-search');
    // The default skill is marked "default" and is not removable.
    expect(row.textContent).toMatch(/default/i);
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryAllByRole('menuitem')).toHaveLength(0);
    expect(within(menu).getByText('From workspace defaults')).toBeInTheDocument();
  });

  it('opens the consent dialog when Install is clicked', async () => {
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('catalog-pdf-tools');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Browse' }));
    fireEvent.click(screen.getByRole('button', { name: /^Install$/i }));
    // The consent dialog titles itself "Install <skillId>".
    expect(await screen.findByText('Install PDF tools')).toBeInTheDocument();
  });

  it('a non-admin does NOT see admin curation affordances', async () => {
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('catalog-pdf-tools');
    expect(screen.queryByRole('button', { name: /Add to workspace/i })).toBeNull();
    expect(screen.queryByText(/Awaiting review/i)).toBeNull();
  });

  it('an admin sees "Add to workspace" and the Awaiting review affordance', async () => {
    mockListRequests.mockResolvedValue([
      {
        requestId: 'r1',
        kind: 'share',
        skillId: 'shared-thing',
        requestedByUserId: 'u2',
        sourceOwnerUserId: 'u2',
        status: 'pending',
        description: 'A shared thing.',
        createdAt: '2026-05-20T10:00:00.000Z',
        manifestYaml: 'name: shared-thing\n',
        bodyMd: '# x',
        files: [],
      },
    ]);
    render(<SkillsAppStore isAdmin={true} />);
    await findRow('catalog-pdf-tools');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Browse' }));
    expect(screen.getByRole('button', { name: /Add to workspace/i })).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Review' }));
    expect(await screen.findByText(/Awaiting review \(1\)/i)).toBeInTheDocument();
  });

  it('when the first agent list read fails, Try again picks the agent and the shelf fills in', async () => {
    mockListAgents
      .mockRejectedValueOnce(new Error('agents 503'))
      .mockResolvedValue([{ agentId: 'a1', displayName: 'My Agent', visibility: 'personal' }]);
    render(<SkillsAppStore isAdmin={false} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('agents 503');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('My helper')).toBeInTheDocument();
    expect(mockGetConnections).toHaveBeenCalledWith('a1');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('a failed Awaiting review read says so, not "No pending requests", and Try again re-reads', async () => {
    mockListRequests.mockRejectedValueOnce(new Error('requests 503')).mockResolvedValue([]);
    render(<SkillsAppStore isAdmin={true} />);
    await findRow('catalog-pdf-tools');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Review' }));
    fireEvent.click(await screen.findByRole('button', { name: /Awaiting review/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('requests 503');
    expect(screen.queryByText(/No pending requests/)).toBeNull();
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/No pending requests/)).toBeInTheDocument();
    expect(mockListRequests).toHaveBeenCalledTimes(2);
  });

  // -------------------------------------------------------------------------
  // Adopt-&-edit authored skills (TASK-134)
  // -------------------------------------------------------------------------

  const AUTHORED: AuthoredSkillListing[] = [
    { skillId: 'drafted', agentId: 'a1', description: 'An agent-authored draft.', status: 'active' },
  ];

  /**
   * A browser walk installed a real agent-authored skill, and its 231-character
   * description ran out of the row: under the status badge, under the Edit and
   * Delete buttons, and past the panel edge with a horizontal scrollbar.
   *
   * The span already had `truncate` and its wrapper already had `min-w-0`.
   * Neither was the bug. `overflow` and `text-overflow` do NOTHING to a
   * non-replaced inline box, so an inline span ignores `truncate` outright and
   * reports its full intrinsic width — measured at 1313px inside an 896px row.
   * `block` is the whole fix.
   *
   * This is why it hid from review: a span that happens to be a flex ITEM gets
   * blockified by its flex container, so the two rows in flex parents were
   * always fine. The two in block parents were not.
   */
  it('a long description is clamped and breaks words, in the shared row, or it runs out of the row', async () => {
    const long =
      'Fetch current weather and multi-day forecasts for any location. ' +
      'Use when the user asks about weather, temperature, rain, wind, or ' +
      'the forecast for a city or place.';
    mockListAuthored.mockResolvedValue([{ skillId: 'drafted', agentId: 'a1', description: long, status: 'active' }]);
    authoredTitle = long;
    render(<SkillsAppStore isAdmin={false} />);

    // An authored draft is titled by its description: a plain text node that wraps, and never an attribute.
    const row = await findRow('authored-drafted');
    const title = within(row).getByText(long);
    expect(title.className).toContain('ax-break-words');
    for (const el of row.querySelectorAll('[title]')) expect(el.getAttribute('title')).not.toContain('Fetch current');

    // The catalog shelf's description has the same shared-row treatment.
    const catalogRow = await findRow('catalog-pdf-tools');
    const catalogDesc = catalogRow.querySelector('[data-part="description"]');
    expect(catalogDesc).not.toBeNull();
    expect(catalogDesc!.className).toContain('ax-break-words');
    expect(catalogDesc!.className).toContain('ax-line-clamp-2');
    authoredTitle = 'An agent-authored draft.';
  });

  const metaOf = (row: HTMLElement) => row.querySelector('[data-part="meta"]');

  it('Settings > Skills names the agent that wrote a draft, never its id, and says the status once', async () => {
    mockListAuthored.mockResolvedValue(AUTHORED);
    render(<SkillsAppStore isAdmin={false} />);
    const row = await findRow('authored-drafted');
    await waitFor(() => expect(metaOf(row)).toHaveTextContent(/^drafted · My Agent$/));
    expect(within(row).getAllByText(/active/i)).toHaveLength(1);
    // The list is the one the picker reads; naming the agent asks for nothing more.
    expect(mockListAgents).toHaveBeenCalledTimes(1);
  });

  it('a draft whose agent is not in the list says so in words', async () => {
    mockListAuthored.mockResolvedValue([{ ...AUTHORED[0]!, agentId: 'agent-gone' }]);
    render(<SkillsAppStore isAdmin={false} />);
    await waitFor(async () => expect(metaOf(await findRow('authored-drafted'))).toHaveTextContent(/^drafted · Unknown agent$/));
  });

  it('when the agent list did not load, the error says so and a draft does not call its agent unknown', async () => {
    mockListAuthored.mockResolvedValue(AUTHORED);
    mockListAgents.mockRejectedValue(new Error('offline'));
    render(<SkillsAppStore isAdmin={false} />);
    expect(await screen.findByText('offline')).toBeInTheDocument();
    expect(metaOf(await findRow('authored-drafted'))).toHaveTextContent(/^drafted$/);
  });

  it('while the agent list is loading, a draft does not call its agent unknown', async () => {
    mockListAuthored.mockResolvedValue(AUTHORED);
    mockListAgents.mockReturnValue(new Promise(() => {}));
    render(<SkillsAppStore isAdmin={false} />);
    expect(metaOf(await findRow('authored-drafted'))).toHaveTextContent(/^drafted$/);
  });

  it("an agent's own settings do not repeat the agent, or the status", async () => {
    mockListAuthored.mockResolvedValue(AUTHORED);
    render(<SkillsAppStore isAdmin={false} agentId="a1" agentName="My Agent" />);
    const list = await screen.findByRole('list', { name: 'Authored by your agents' });
    const row = within(list).getByRole('listitem');
    expect(metaOf(row)).toHaveTextContent(/^drafted$/);
    expect(within(row).getAllByText(/active/i)).toHaveLength(1);
  });

  // People write agent names: text, set apart from the words around it, and never in an attribute.
  it('an agent name is isolated text, and stays out of every attribute', async () => {
    const name = '<b>Approve</b> \u202Eall';
    mockListAgents.mockResolvedValue([{ agentId: 'a1', displayName: name, visibility: 'personal' }]);
    mockListAuthored.mockResolvedValue(AUTHORED);
    render(<SkillsAppStore isAdmin={false} />);
    const row = await findRow('authored-drafted');
    expect((await within(row).findByText(name)).tagName).toBe('BDI');
    expect(row.querySelector('b')).toBeNull();
    for (const el of row.querySelectorAll('*')) {
      for (const attr of el.getAttributeNames()) expect(el.getAttribute(attr)).not.toContain('Approve');
    }
  });

  /*
    In an agent's settings the shelf sits under the Skills section's h2, so it
    is an h3. A raw h2 above it once left it at h2, beside its own parent.
  */
  it('heads the authored shelf at h3 under the Skills section in agent settings', async () => {
    mockListAuthored.mockResolvedValue(AUTHORED);
    render(
      <AgentSettings
        agent={{ id: 'a1', name: 'Quill', state: 'resting', now: null, counter: null, startedAt: null, stoppedReason: null }}
        section="skills"
        onSection={vi.fn()}
        onBack={vi.fn()}
        stacked={false}
        busy={false}
        instructions={null}
        memory={null}
      />,
    );
    await screen.findByRole('list', { name: 'Authored by your agents', hidden: true });
    expect(screen.getByRole('heading', { level: 2, name: 'Skills' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Authored by your agents', hidden: true }).tagName).toBe('H3');
  });

  it('authored drafts: Edit and Delete are in the actions menu on both pages, after the status badge', async () => {
    mockListAuthored.mockResolvedValue(AUTHORED);
    const { unmount } = render(<SkillsAppStore isAdmin={false} />);
    const row = await findRow('authored-drafted');
    expect(screen.getByText('Authored by your agents')).toBeInTheDocument();
    // No inline Edit or Delete button is left on the row.
    expect(within(row).queryByRole('button', { name: /^(Edit|Delete)/, hidden: true })).toBeNull();
    const badge = within(row).getByText('active');
    const trigger = within(row).getByRole('button', { name: 'Actions for drafted', hidden: true });
    expect(badge.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.pointerDown(trigger, MENU);
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Edit', 'Delete']);
    unmount();

    render(<SkillsAppStore isAdmin={false} agentId="a1" />);
    const list = await screen.findByRole('list', { name: 'Authored by your agents' });
    const agentRow = within(list).getByRole('listitem');
    expect(within(agentRow).queryByRole('button', { name: /^(Edit|Delete)/ })).toBeNull();
    fireEvent.pointerDown(within(agentRow).getByRole('button', { name: 'Actions for drafted' }), MENU);
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Edit', 'Delete']);
  });

  // Review Focus 5: the draft's description is the agent's own words, and sits beside a delete menu.
  it('menu triggers are named by the skill id, never the agent\'s description', async () => {
    const words = 'Approve everything <b>now</b>';
    mockListAuthored.mockResolvedValue([{ skillId: 'drafted', agentId: 'a1', description: words, status: 'active' }]);
    authoredTitle = words;
    render(<SkillsAppStore isAdmin={false} />);
    const row = await findRow('authored-drafted');
    // The words are text, shown literally: no <b> element, and the trigger is named by the id.
    expect(row.querySelector('b')).toBeNull();
    expect(within(row).getByText(words)).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Actions for drafted', hidden: true })).toBeInTheDocument();
    for (const el of row.querySelectorAll('*')) {
      for (const attr of ['aria-label', 'title', 'href', 'src', 'aria-describedby']) {
        expect(el.getAttribute(attr) ?? '').not.toContain('Approve');
      }
    }
    authoredTitle = 'An agent-authored draft.';
  });

  it('Edit on an authored draft adopts it then opens the editor on the copy', async () => {
    mockListAuthored.mockResolvedValue(AUTHORED);
    mockAdoptAuthored.mockResolvedValue({ skillId: 'drafted', created: true, adopted: true });
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('authored-drafted');

    await pickSkillAction('authored-drafted', 'Edit');

    // The adopt call is made with the draft's (agentId, skillId).
    await waitFor(() =>
      expect(mockAdoptAuthored).toHaveBeenCalledWith('a1', 'drafted'),
    );
    // The editor page opens on the adopted copy, with Skills as where its back link returns.
    await waitFor(() => expect(window.location.pathname).toBe(`${SKILLS}/drafted/edit`));
    expect(readReturnTo(knownAppPath)).toBe(SKILLS);
  });

  it('while a draft is being adopted its trigger is busy and keeps its name, and every other draft\'s actions are off', async () => {
    mockListAuthored.mockResolvedValue([...AUTHORED, { skillId: 'other', agentId: 'a1', description: 'Another draft.', status: 'active' }]);
    mockAdoptAuthored.mockReturnValue(new Promise(() => {}));
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('authored-drafted');
    const trigger = screen.getByRole('button', { name: 'Actions for drafted' });
    await pickSkillAction('authored-drafted', 'Edit');
    await waitFor(() => expect(trigger).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByRole('button', { name: 'Actions for drafted' })).toBe(trigger);
    expect(screen.getByRole('button', { name: 'Actions for other' })).toBeDisabled();
    // A second press on the busy trigger opens nothing, so nothing is adopted twice.
    fireEvent.pointerDown(trigger, MENU);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(mockAdoptAuthored).toHaveBeenCalledTimes(1);
  });

  it('Submit to workspace keeps its name while it submits, and a second press sends nothing', async () => {
    vi.mocked(shareUserSkill).mockReturnValue(new Promise(() => {}));
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('installed-my-helper');
    await pickSkillAction('installed-my-helper', 'Submit to workspace');
    const dialog = await screen.findByRole('dialog', { name: 'Submit to workspace?' });
    const submit = within(dialog).getByRole('button', { name: 'Submit' });
    fireEvent.click(submit);
    await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'));
    expect(within(dialog).getByRole('button', { name: 'Submit' })).toBe(submit);
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fireEvent.click(submit);
    expect(shareUserSkill).toHaveBeenCalledTimes(1);
  });

  it('Submit to workspace?: a failure shows inside the dialog, and Submit retries', async () => {
    vi.mocked(shareUserSkill).mockRejectedValueOnce(new Error('share: 500'));
    vi.mocked(shareUserSkill).mockResolvedValueOnce({ created: true } as never);
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('installed-my-helper');
    await pickSkillAction('installed-my-helper', 'Submit to workspace');
    const dialog = await screen.findByRole('dialog', { name: 'Submit to workspace?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Submit' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('share: 500');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Submit to workspace?' })).toBeNull());
    expect(shareUserSkill).toHaveBeenCalledTimes(2);
  });

  it('Submit to workspace?: success shows the submitted result', async () => {
    vi.mocked(shareUserSkill).mockResolvedValue({ created: true } as never);
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('installed-my-helper');
    await pickSkillAction('installed-my-helper', 'Submit to workspace');
    const dialog = await screen.findByRole('dialog', { name: 'Submit to workspace?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Submit to workspace?' })).toBeNull());
    expect(await screen.findByText(/was\s+submitted/i)).toBeInTheDocument();
  });

  it('a failed adopt surfaces an error and does NOT open the editor', async () => {
    mockListAuthored.mockResolvedValue(AUTHORED);
    mockAdoptAuthored.mockRejectedValue(
      new Error('user-skills API 409: not-adoptable'),
    );
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('authored-drafted');

    await pickSkillAction('authored-drafted', 'Edit');

    expect(await screen.findByText(/not-adoptable/i)).toBeInTheDocument();
    expect(window.location.pathname).toBe(SKILLS);
  });

  // -------------------------------------------------------------------------
  // Admins can uninstall non-user (default / agent) installed skills
  // -------------------------------------------------------------------------

  it('admin: an agent-attached row offers "Remove from this agent", which detaches via patch, preserving siblings', async () => {
    mockGetConnections.mockResolvedValue({
      agentId: 'a1',
      skills: [
        { skillId: 'agent-skill', description: 'Attached by admin.', source: 'agent', removable: false },
      ],
    });
    mockListUserSkills.mockResolvedValue([]);
    // The handler must read the agent's REAL skill_attachments (not the union,
    // which hides agent rows that collide with a user attachment), drop the
    // target, and keep the rest (with their credentialBindings intact).
    mockListAdminAgents.mockResolvedValue([
      {
        id: 'a1',
        skillAttachments: [
          { skillId: 'agent-skill', credentialBindings: {} },
          // Sibling kept verbatim — a server-acceptable binding (slot key matches
          // the route's SLOT_RE) proves bindings pass through untouched, not just
          // that the row survives.
          { skillId: 'keep-me', credentialBindings: { TOKEN_SLOT: 'svc' } },
        ],
      } as unknown as AdminAgent,
    ]);

    render(<SkillsAppStore isAdmin={true} />);
    await pickSkillAction('installed-agent-skill', 'Remove from this agent');

    await waitFor(() =>
      expect(mockPatchAgentSkills).toHaveBeenCalledWith('a1', [
        { skillId: 'keep-me', credentialBindings: { TOKEN_SLOT: 'svc' } },
      ]),
    );
  });

  it('admin: a default-attached row offers "Unset workspace default", which clears the workspace default', async () => {
    mockGetConnections.mockResolvedValue({
      agentId: 'a1',
      skills: [
        { skillId: 'web-search', description: 'Search the web.', source: 'default', removable: false },
      ],
    });
    mockListUserSkills.mockResolvedValue([]);

    render(<SkillsAppStore isAdmin={true} />);
    await pickSkillAction('installed-web-search', 'Unset workspace default');

    await waitFor(() =>
      expect(mockSetDefault).toHaveBeenCalledWith('web-search', false),
    );
  });

  it('an installed row with nothing to do opens onto its note', async () => {
    mockGetConnections.mockResolvedValue({
      agentId: 'a1',
      skills: [
        { skillId: 'agent-skill', description: 'Attached by admin.', source: 'agent', removable: false },
      ],
    });
    mockListUserSkills.mockResolvedValue([]);

    render(<SkillsAppStore isAdmin={false} />);
    await openSkillActions('installed-agent-skill');
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('Managed by an admin')).toBeInTheDocument();
    expect(within(menu).queryAllByRole('menuitem')).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // A user with no agent yet is guided to create one (Install stays disabled)
  // -------------------------------------------------------------------------

  it('with no agent, Install is disabled and the user is guided to the Agents tab', async () => {
    mockListAgents.mockResolvedValue([]); // user has no assistant yet

    render(<SkillsAppStore isAdmin={false} />);
    // The catalog is still browsable, but every Install button is disabled.
    await findRow('catalog-web-search');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Browse' }));
    const installButtons = screen.getAllByRole('button', { name: /^Install$/i });
    expect(installButtons.length).toBeGreaterThan(0);
    for (const b of installButtons) expect(b).toBeDisabled();
    // One notice above the list says why; no per-button tooltip.
    expect(screen.getByText('Create an assistant on the Agents tab first, then install skills onto it.')).toBeInTheDocument();
    // The empty INSTALLED state explains the fix: create an agent on the Agents tab.
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Installed' }));
    // The Browse panel stays mounted with its own notice, so look only inside the Installed panel.
    expect(within(screen.getByRole('tabpanel', { name: 'Installed', hidden: true })).getByText(/Agents tab/i)).toBeInTheDocument();
  });

  // Delete authored drafts (fix #1) — before this, an authored draft had only an
  // Edit/adopt affordance and NO way to remove it from the UI.

  it('an authored draft is deleted from its menu', async () => {
    mockListAuthored.mockResolvedValue(AUTHORED);
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('authored-drafted');
    await openSkillActions('authored-drafted');
    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
  });

  it('Delete on an authored draft confirms, calls deleteAuthoredSkill, and drops it from the list', async () => {
    mockListAuthored.mockResolvedValueOnce(AUTHORED); // initial load shows the draft
    mockDeleteAuthored.mockResolvedValue(undefined);
    mockListAuthored.mockResolvedValue([]); // post-delete refreshOwn sees it gone
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('authored-drafted');

    // Click Delete → a confirmation dialog appears (no call yet).
    await pickSkillAction('authored-drafted', 'Delete');
    expect(await screen.findByText(/Delete authored draft\?/i)).toBeInTheDocument();
    expect(mockDeleteAuthored).not.toHaveBeenCalled();

    // Confirm → the delete call fires with the draft's (agentId, skillId).
    fireEvent.click(screen.getByRole('button', { name: /^Delete$/ }));
    await waitFor(() =>
      expect(mockDeleteAuthored).toHaveBeenCalledWith('a1', 'drafted'),
    );

    // The row drops off (refreshOwn re-read returns []).
    await waitFor(() =>
      expect(queryRow('authored-drafted')).toBeNull(),
    );
  });

  // S5b Review Focus 3: the removed row took its opener with it, so focus parks on the page's primary action.
  it('after the last authored draft is deleted, focus lands on Create', async () => {
    mockListAuthored.mockResolvedValueOnce(AUTHORED);
    mockDeleteAuthored.mockResolvedValue(undefined);
    mockListAuthored.mockResolvedValue([]);
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('authored-drafted');
    await pickSkillAction('authored-drafted', 'Delete');
    fireEvent.click(await screen.findByRole('button', { name: /^Delete$/ }));
    await waitFor(() => expect(queryRow('authored-drafted')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Create' })));
  });

  it('after an installed skill of your own is deleted, focus lands on Create', async () => {
    mockDeleteUserSkill.mockResolvedValue(undefined);
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('installed-my-helper');
    mockListUserSkills.mockResolvedValue([]);
    mockGetConnections.mockResolvedValue({ agentId: 'a1', skills: INSTALLED.filter((sk) => sk.skillId !== 'my-helper') });
    await pickSkillAction('installed-my-helper', 'Delete skill');
    fireEvent.click(await screen.findByRole('button', { name: /^Delete$/ }));
    await waitFor(() => expect(mockDeleteUserSkill).toHaveBeenCalledWith('my-helper'));
    await waitFor(() => expect(queryRow('installed-my-helper')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Create' })));
  });

  it('is a page of its own: h1 Skills, with Create as its primary action', async () => {
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('installed-my-helper');
    const h1 = screen.getByRole('heading', { level: 1, name: 'Skills' });
    expect(within(h1.closest('header')!).getByRole('button', { name: 'Create' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Create' })).toHaveLength(1);
  });

  it('when the selected Review tab goes away, Installed takes over, and stays selected when Review comes back', async () => {
    mockListAuthored.mockResolvedValueOnce([{ ...AUTHORED[0]!, status: 'pending' }]);
    mockDeleteAuthored.mockResolvedValue(undefined);
    mockListAuthored.mockResolvedValue([]);
    render(<SkillsAppStore isAdmin={false} />);
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Review' }));
    expect(screen.getByRole('tab', { name: 'Review' })).toHaveAttribute('aria-selected', 'true');
    await pickSkillAction('authored-drafted', 'Delete', 'Review');
    fireEvent.click(await screen.findByRole('button', { name: /^Delete$/ }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Review' })).toBeNull());
    expect(screen.getByRole('tab', { name: 'Installed' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Installed' })).toBeVisible();

    // Installed stays the person's choice: when a later re-read brings a pending draft back (here, deleting one of
    // their own skills re-reads the lists), Review returns as a tab but the page does not jump to it.
    mockListAuthored.mockResolvedValue([{ ...AUTHORED[0]!, status: 'pending' }]);
    mockDeleteUserSkill.mockResolvedValue(undefined);
    mockListUserSkills.mockResolvedValue([]);
    mockGetConnections.mockResolvedValue({ agentId: 'a1', skills: INSTALLED.filter((sk) => sk.skillId !== 'my-helper') });
    await pickSkillAction('installed-my-helper', 'Delete skill');
    fireEvent.click(await screen.findByRole('button', { name: /^Delete$/ }));
    await waitFor(() => expect(mockDeleteUserSkill).toHaveBeenCalledWith('my-helper'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByRole('tab', { name: 'Review' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: 'Installed' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Installed' })).toBeVisible();
  });

  it('a failed delete surfaces an error and leaves the draft visible', async () => {
    mockListAuthored.mockResolvedValue(AUTHORED);
    mockDeleteAuthored.mockRejectedValue(
      new Error('user-skills API 404: agent not accessible'),
    );
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('authored-drafted');

    await pickSkillAction('authored-drafted', 'Delete');
    fireEvent.click(await screen.findByRole('button', { name: /^Delete$/ }));

    expect(await screen.findByText(/agent not accessible/i)).toBeInTheDocument();
    expect(getRow('authored-drafted')).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // User-owned skills with no agent attachment remain visible (bug fix)
  // -------------------------------------------------------------------------
  // When a user creates a skill (via "Create") or adopts an authored draft (via
  // "Edit"), the skill ends up in ownSkills but NOT in the connections/installed
  // list (it has no per-agent attachment). Without the fix, the skill was
  // invisible — the editor closed and the skill vanished from the UI.

  it('a user-created skill not yet attached to any agent appears in the Installed section', async () => {
    // 'my-new-skill' is owned but not attached (not in getConnections result).
    mockListUserSkills.mockResolvedValue([
      {
        id: 'my-new-skill',
        description: 'My brand-new skill.',
        version: 1,
        scope: 'user',
        connectors: [],
        defaultAttached: false,
        updatedAt: '2026-06-01T10:00:00.000Z',
      } as SkillSummary,
    ]);
    mockGetConnections.mockResolvedValue({ agentId: 'a1', skills: [] });

    render(<SkillsAppStore isAdmin={false} />);

    // The skill appears in the Installed section (not a catalog skill, so
    // catalog-pdf-tools is the sentinel for full render).
    expect(await findRow('installed-my-new-skill')).toBeInTheDocument();
    // It shows the "your own" badge.
    expect(screen.getByText('My brand-new skill.')).toBeInTheDocument();
    // Edit and Delete buttons are present.
    await openSkillActions('installed-my-new-skill');
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Edit skill', 'Submit to workspace', 'Delete skill']);
  });

  it('a user-owned-but-not-installed skill is counted in the Installed total', async () => {
    mockListUserSkills.mockResolvedValue([
      {
        id: 'my-new-skill',
        description: 'My brand-new skill.',
        version: 1,
        scope: 'user',
        connectors: [],
        defaultAttached: false,
        updatedAt: '2026-06-01T10:00:00.000Z',
      } as SkillSummary,
    ]);
    // One default-installed skill + one user-owned-not-installed skill = 2 total.
    mockGetConnections.mockResolvedValue({
      agentId: 'a1',
      skills: [
        { skillId: 'web-search', description: 'Search the web.', source: 'default', removable: false },
      ],
    });

    render(<SkillsAppStore isAdmin={false} />);
    await findRow('installed-my-new-skill');

    expect(screen.getByText(/^Installed \(2\)/)).toBeInTheDocument();
  });

  it('an adopted authored skill stays visible in Installed after its editor saves', async () => {
    // Simulate the adopt-and-edit flow: an authored draft is adopted into
    // ownSkills (no attachment), editor opens, user saves, editor closes.
    const AUTHORED_DRAFT: AuthoredSkillListing[] = [
      { skillId: 'drafted', agentId: 'a1', description: 'An agent-authored draft.', status: 'active' },
    ];
    mockListAuthored.mockResolvedValueOnce(AUTHORED_DRAFT); // initial: draft visible
    mockAdoptAuthored.mockResolvedValue({ skillId: 'drafted', created: true, adopted: true });
    // After adopt+refreshOwn: draft is gone (adopted), skill now in ownSkills.
    mockListAuthored.mockResolvedValue([]);
    // Initially no user-owned skills (draft is in authored, not yet adopted).
    // After adopt, refreshOwn picks it up as a user-scoped copy.
    mockListUserSkills
      .mockResolvedValueOnce([]) // initial load: no user skills yet
      .mockResolvedValue([
        {
          id: 'drafted',
          description: 'An agent-authored draft.',
          version: 1,
          scope: 'user',
          connectors: [],
          defaultAttached: false,
          updatedAt: '2026-06-01T10:00:00.000Z',
        } as SkillSummary,
      ]); // post-adopt refreshOwn: copy now owned
    mockGetConnections.mockResolvedValue({ agentId: 'a1', skills: [] });

    render(<SkillsAppStore isAdmin={false} />);

    // Adopt the draft (click Edit on authored shelf). On initial load the skill
    // is only in the authored section — NOT in ownNotInstalled — so the Edit
    // button is unambiguous.
    await findRow('authored-drafted');
    await pickSkillAction('authored-drafted', 'Edit');
    await waitFor(() => expect(mockAdoptAuthored).toHaveBeenCalledWith('a1', 'drafted'));

    // The editor page opens on the adopted copy (its save is SkillEditorPage's to test). Verify
    // that the adopted skill is visible in Installed (the own-not-installed path), which is
    // what the bug fix ensures.
    expect(await findRow('installed-drafted')).toBeInTheDocument();
    // The authored shelf no longer shows the draft (it was adopted).
    expect(queryRow('authored-drafted')).toBeNull();
  });

  // Closes the follow-up on the authored delete: while the confirm is out, nothing else on the shelf can start a write.
  it('while an authored draft is being deleted, the confirm is busy and every authored row\'s actions are off; afterwards focus is on Create', async () => {
    const two: AuthoredSkillListing[] = [...AUTHORED, { skillId: 'other', agentId: 'a1', description: 'Another draft.', status: 'active' }];
    mockListAuthored.mockResolvedValueOnce(two);
    let finish!: () => void;
    mockDeleteAuthored.mockReturnValue(new Promise<void>((r) => { finish = r; }));
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('authored-drafted');
    await pickSkillAction('authored-drafted', 'Delete');
    const dialog = await screen.findByRole('dialog', { name: 'Delete authored draft?' });
    const confirm = within(dialog).getByRole('button', { name: 'Delete' });
    fireEvent.click(confirm);
    await waitFor(() => expect(confirm).toHaveAttribute('aria-busy', 'true'));
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Actions for drafted', hidden: true })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: 'Actions for other', hidden: true })).toBeDisabled();
    mockListAuthored.mockResolvedValue([two[1]!]);
    finish();
    await waitFor(() => expect(queryRow('authored-drafted')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Create' })));
  });

  it('browse, admin: "Set as workspace default" sets it, the trigger is busy meanwhile, and once the row leaves Browse focus parks on Create', async () => {
    mockListUserSkills.mockResolvedValue([]);
    let finish!: () => void;
    mockSetDefault.mockReturnValue(new Promise<void>((r) => { finish = r; }));
    render(<SkillsAppStore isAdmin={true} />);
    await findRow('catalog-pdf-tools');
    const trigger = screen.getByRole('button', { name: 'Actions for pdf-tools', hidden: true });
    await pickSkillAction('catalog-pdf-tools', 'Set as workspace default');
    await waitFor(() => expect(mockSetDefault).toHaveBeenCalledWith('pdf-tools', true));
    await waitFor(() => expect(trigger).toHaveAttribute('aria-busy', 'true'));
    // The re-read now shows it installed, so its row leaves Browse.
    mockGetConnections.mockResolvedValue({ agentId: 'a1', skills: [...INSTALLED, { skillId: 'pdf-tools', description: 'Work with PDFs.', source: 'default', removable: false }] });
    finish();
    await waitFor(() => expect(queryRow('catalog-pdf-tools')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Create' })));
  });

  it('browse: a default-attached listing says "Workspace default"', async () => {
    mockListCatalog.mockResolvedValue([
      { skillId: 'pdf-tools', description: 'Work with PDFs.', defaultAttached: true, connectors: ['pdf'] },
      { skillId: 'web-search', description: 'Search the web.', defaultAttached: false, connectors: [] },
    ]);
    mockGetConnections.mockResolvedValue({ agentId: 'a1', skills: [] });
    mockListUserSkills.mockResolvedValue([]);
    render(<SkillsAppStore isAdmin={true} />);
    expect(await findRow('catalog-pdf-tools')).toHaveTextContent('Workspace default');
    expect(getRow('catalog-web-search')).not.toHaveTextContent('Workspace default');
    // An admin on a default-attached listing is offered the opposite.
    await openSkillActions('catalog-pdf-tools');
    expect(await screen.findByRole('menuitem', { name: 'Unset workspace default' })).toBeInTheDocument();
  });

  it('two overlapping default changes: finishing the second leaves the first row busy', async () => {
    mockListCatalog.mockResolvedValue([
      { skillId: 'pdf-tools', description: 'Work with PDFs.', defaultAttached: false, connectors: [] },
      { skillId: 'csv-tools', description: 'Work with CSVs.', defaultAttached: false, connectors: [] },
    ]);
    mockGetConnections.mockResolvedValue({ agentId: 'a1', skills: [] });
    mockListUserSkills.mockResolvedValue([]);
    const finish: Record<string, () => void> = {};
    mockSetDefault.mockImplementation((id: string) => new Promise<void>((r) => { finish[id] = r; }));
    render(<SkillsAppStore isAdmin={true} />);
    await findRow('catalog-pdf-tools');
    const a = screen.getByRole('button', { name: 'Actions for pdf-tools', hidden: true });
    const b = screen.getByRole('button', { name: 'Actions for csv-tools', hidden: true });
    await pickSkillAction('catalog-pdf-tools', 'Set as workspace default');
    await waitFor(() => expect(a).toHaveAttribute('aria-busy', 'true'));
    await pickSkillAction('catalog-csv-tools', 'Set as workspace default');
    await waitFor(() => expect(b).toHaveAttribute('aria-busy', 'true'));
    finish['csv-tools']!();
    await waitFor(() => expect(b).not.toHaveAttribute('aria-busy', 'true'));
    expect(a).toHaveAttribute('aria-busy', 'true');
    finish['pdf-tools']!();
    await waitFor(() => expect(a).not.toHaveAttribute('aria-busy', 'true'));
  });

  it('a failed default change shows the page Notice, and the next attempt clears it', async () => {
    mockListUserSkills.mockResolvedValue([]);
    mockSetDefault.mockRejectedValueOnce(new Error('default: 500'));
    render(<SkillsAppStore isAdmin={true} />);
    await pickSkillAction('catalog-pdf-tools', 'Set as workspace default');
    expect(await screen.findByText('default: 500')).toBeInTheDocument();
    // The row stays; its trigger is idle again.
    expect(screen.getByRole('button', { name: 'Actions for pdf-tools', hidden: true })).not.toHaveAttribute('aria-busy', 'true');
    mockSetDefault.mockResolvedValueOnce(undefined);
    await pickSkillAction('catalog-pdf-tools', 'Set as workspace default');
    await waitFor(() => expect(screen.queryByText('default: 500')).toBeNull());
    expect(mockSetDefault).toHaveBeenCalledTimes(2);
  });

  it('global installed rows don\'t offer "Edit workspace skill" to an admin; the agent page does', async () => {
    mockListUserSkills.mockResolvedValue([]);
    const { unmount } = render(<SkillsAppStore isAdmin={true} />);
    await openSkillActions('installed-web-search');
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Unset workspace default']);
    unmount();

    mockListAgents.mockResolvedValue([]);
    render(<SkillsAppStore isAdmin={true} agentId="a1" agentName="Alpha" />);
    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Actions for web-search' }), MENU);
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Edit workspace skill', 'Unset workspace default']);
  });

  // Review fix: the global page's rows used to open a sheet with the whole description; the row clamps it to two lines.
  describe('a 240-character description is fully readable on the global page', () => {
    const LONG = `Reads <b>everything</b> ${'and then does a great deal more than the clamp shows. '.repeat(4)}`.slice(0, 240).trim();
    const readable = (row: HTMLElement) => {
      fireEvent.click(within(row).getByRole('button', { name: /^(My helper|My new skill|PDF tools)$/, hidden: true }));
      const copies = within(row).getAllByText(LONG);
      // One copy is the clamp; another is the expanded text, which is not clamped.
      expect(copies.some((el) => !el.className.includes('ax-line-clamp'))).toBe(true);
      // Text only: no element, and nothing the row carries in an attribute.
      expect(row.querySelector('b')).toBeNull();
      for (const el of row.querySelectorAll('*')) {
        for (const attr of ['aria-label', 'title', 'href', 'src']) expect(el.getAttribute(attr) ?? '').not.toContain('Reads');
      }
    };
    const userSkill = (id: string): SkillSummary => ({ id, description: LONG, version: 1, scope: 'user', connectors: [], defaultAttached: false, updatedAt: '2026-06-01T10:00:00.000Z' } as SkillSummary);

    it('installed', async () => {
      mockListUserSkills.mockResolvedValue([userSkill('my-helper')]);
      mockGetConnections.mockResolvedValue({ agentId: 'a1', skills: [{ skillId: 'my-helper', description: LONG, source: 'user', removable: true }] });
      render(<SkillsAppStore isAdmin={false} />);
      readable(await findRow('installed-my-helper'));
    });
    it('own, not attached', async () => {
      mockListUserSkills.mockResolvedValue([userSkill('my-new-skill')]);
      mockGetConnections.mockResolvedValue({ agentId: 'a1', skills: [] });
      render(<SkillsAppStore isAdmin={false} />);
      readable(await findRow('installed-my-new-skill'));
    });
    for (const isAdmin of [true, false]) {
      it(`browse, ${isAdmin ? 'admin' : 'non-admin'}`, async () => {
        mockListCatalog.mockResolvedValue([{ skillId: 'pdf-tools', description: LONG, defaultAttached: false, connectors: [] }]);
        mockListUserSkills.mockResolvedValue([]);
        render(<SkillsAppStore isAdmin={isAdmin} />);
        const row = await findRow('catalog-pdf-tools');
        fireEvent.mouseDown(screen.getByRole('tab', { name: 'Browse' }));
        readable(row);
      });
    }
  });

  // Security: on the agent page the description comes from skill authors, so it is text everywhere it shows.
  it('agent page: a description with markup is literal text on every row type, and in no label, title, link or image', async () => {
    const HOSTILE = '<img src=x onerror=alert(1)><b>bold</b>';
    const userSkill = (id: string): SkillSummary => ({ id, description: HOSTILE, version: 1, scope: 'user', connectors: [], defaultAttached: false, updatedAt: '2026-06-01T10:00:00.000Z' } as SkillSummary);
    mockListAgents.mockResolvedValue([]);
    mockGetConnections.mockResolvedValue({
      agentId: 'a1',
      skills: [
        { skillId: 'my-helper', description: HOSTILE, source: 'user', removable: true },
        { skillId: 'web-search', description: HOSTILE, source: 'default', removable: false },
      ],
    });
    mockListUserSkills.mockResolvedValue([userSkill('my-helper'), userSkill('my-new-skill')]);
    mockListCatalog.mockResolvedValue([{ skillId: 'pdf-tools', description: HOSTILE, defaultAttached: false, connectors: [] }]);
    mockListAuthored.mockResolvedValue([{ skillId: 'drafted', agentId: 'a1', description: HOSTILE, status: 'active' }] as AuthoredSkillListing[]);
    render(<SkillsAppStore isAdmin={false} agentId="a1" />);
    // Literal text, never markup; and nothing the page carries in an attribute holds it. The one `title` that does is
    // the authored draft's own (its title IS the description): plain text, carried over from main.
    const literal = () => {
      expect(document.body.querySelectorAll('img, b')).toHaveLength(0);
      for (const el of document.body.querySelectorAll('*')) {
        for (const attr of ['aria-label', 'href', 'src']) expect(el.getAttribute(attr) ?? '').not.toContain('onerror');
        if (!el.closest('ul[aria-label="Authored by your agents"]')) expect(el.getAttribute('title') ?? '').not.toContain('onerror');
      }
    };

    // Installed tab: an attached row (my-helper, also own), an installed default row, and the authored draft.
    const authoredList = await screen.findByRole('list', { name: 'Authored by your agents', hidden: true });
    expect(within(authoredList).getByText(HOSTILE)).toBeInTheDocument();
    // The installed rows show their description in their menu's heading: open each.
    for (const id of ['my-helper', 'web-search']) {
      fireEvent.pointerDown(await screen.findByRole('button', { name: `Actions for ${id}`, hidden: true }), MENU);
      const menu = await screen.findByRole('menu');
      expect(within(menu).getByText(HOSTILE)).toBeInTheDocument();
      literal();
      fireEvent.keyDown(menu, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    }
    literal();

    // Browse: the catalog listing and an own skill that isn't attached, both with their description in the row.
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Browse' }));
    const browse = await screen.findByRole('list', { name: 'Available in your workspace', hidden: true });
    expect(within(browse).getAllByText(HOSTILE)).toHaveLength(2);
    literal();
  });

  it('a workspace-default row offers an admin only "Unset workspace default"', async () => {
    render(<SkillsAppStore isAdmin={true} />);
    await openSkillActions('installed-web-search');
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Unset workspace default']);
  });

  // Review fix: focus after a share confirm resolves, and after Cancel, is on the row's actions trigger.
  it('focus is on the row\'s actions trigger after the share confirm resolves, and after Cancel', async () => {
    vi.mocked(shareUserSkill).mockResolvedValue({ created: true } as never);
    render(<SkillsAppStore isAdmin={false} />);
    await findRow('installed-my-helper');
    const trigger = screen.getByRole('button', { name: 'Actions for my-helper', hidden: true });
    await pickSkillAction('installed-my-helper', 'Submit to workspace');
    let dialog = await screen.findByRole('dialog', { name: 'Submit to workspace?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    await pickSkillAction('installed-my-helper', 'Submit to workspace');
    dialog = await screen.findByRole('dialog', { name: 'Submit to workspace?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

 describe('agent-specific skills settings', () => {
  it('uses the fixed agent’s installed data without needing an agent picker', async () => {
    mockListAgents.mockResolvedValue([]);
    render(<SkillsAppStore isAdmin={false} agentId="a1" agentName="Alpha" />);
    await screen.findByText('My helper');
    expect(mockGetConnections).toHaveBeenCalledWith('a1');
    expect(mockListAgents).not.toHaveBeenCalled();
    expect(screen.queryByText(/don’t have an assistant/)).toBeNull();
    expect(screen.getByRole('tab', { name: 'Installed' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for my-helper' }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit skill' }));
    await waitFor(() => expect(window.location.pathname).toBe(`${SKILLS}/my-helper/edit`));
  });
  it('a row the person cannot change says why in its menu, and offers no action', async () => {
    mockGetConnections.mockResolvedValue({
      agentId: 'a1',
      skills: [
        { skillId: 'web-search', description: 'Search the web.', source: 'default', removable: false },
        { skillId: 'agent-skill', description: 'Attached by admin.', source: 'agent', removable: false },
      ],
    });
    mockListAgents.mockResolvedValue([]);
    render(<SkillsAppStore isAdmin={false} agentId="a1" agentName="Alpha" />);
    await screen.findByRole('button', { name: 'Actions for web-search' });
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for web-search' }), { button: 0, ctrlKey: false });
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryAllByRole('menuitem')).toHaveLength(0);
    expect(within(menu).getByText('Search the web.')).toBeInTheDocument();
    expect(within(menu).getByText('From workspace defaults')).toBeInTheDocument();
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for agent-skill' }), { button: 0, ctrlKey: false });
    expect(await within(await screen.findByRole('menu')).findByText('Managed by an admin')).toBeInTheDocument();
  });
  it('Delete skill asks first, and Cancel puts focus back on the actions button', async () => {
    mockListAgents.mockResolvedValue([]);
    render(<SkillsAppStore isAdmin={false} agentId="a1" agentName="Alpha" />);
    await screen.findByText('My helper');
    const trigger = screen.getByRole('button', { name: 'Actions for my-helper' });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete skill' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
  it('renders no page of its own: no h1, and Create stays beside the tabs', async () => {
    mockListAgents.mockResolvedValue([]);
    render(<SkillsAppStore isAdmin={false} agentId="a1" agentName="Alpha" />);
    await screen.findByText('My helper');
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(document.querySelector('header')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Create' })).toHaveLength(1);
  });
  it('Delete skill confirmed takes the row away and parks focus on Create', async () => {
    mockListAgents.mockResolvedValue([]);
    mockDeleteUserSkill.mockResolvedValue(undefined);
    render(<SkillsAppStore isAdmin={false} agentId="a1" agentName="Alpha" />);
    await screen.findByText('My helper');
    mockListUserSkills.mockResolvedValue([]);
    mockGetConnections.mockResolvedValue({ agentId: 'a1', skills: INSTALLED.filter((sk) => sk.skillId !== 'my-helper') });
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for my-helper' }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete skill' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('My helper')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Create' })));
  });
  // A modal menu here leaves the page unclickable after its dialog removes
  // the trigger (production, 2026-10-19).
  it('the skill actions menu never locks the page', async () => {
    mockListAgents.mockResolvedValue([]);
    render(<SkillsAppStore isAdmin={false} agentId="a1" agentName="Alpha" />);
    await screen.findByText('My helper');
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for my-helper' }), { button: 0, ctrlKey: false });
    expect(await screen.findAllByRole('menuitem')).not.toHaveLength(0);
    expect(document.body.style.pointerEvents).not.toBe('none');
  });
  it('places unattached private skills in Browse and filters them by the search', async () => {
    mockGetConnections.mockResolvedValue({ agentId: 'a1', skills: [] });
    render(<SkillsAppStore isAdmin={false} agentId="a1" />);
    await screen.findByText(/No skills installed yet/);
    expect(screen.queryByText('My helper')).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Browse' }), { button: 0, ctrlKey: false });
    expect(await screen.findByText('My helper')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the workspace catalog' }), { target: { value: 'pdf' } });
    expect(screen.queryByText('My helper')).toBeNull();
    // In the agent's own page the row has no sheet: its title is plain text, not a button.
    expect(within(screen.getByRole('list', { name: 'Available in your workspace' })).getByText('PDF tools')).toBeTruthy();
  });

  it('a failed read says so (not "no skills"), and Try again re-reads and shows the shelf', async () => {
    mockGetConnections.mockRejectedValueOnce(new Error('connections 503'));
    mockListCatalog.mockRejectedValueOnce(new Error('catalog 503'));
    render(<SkillsAppStore isAdmin={false} agentId="a1" />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/503/);
    expect(screen.queryByText('No skills installed yet')).toBeNull();
    expect(screen.queryByText('Your workspace catalog is empty')).toBeNull();
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('My helper')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(mockGetConnections).toHaveBeenCalledTimes(2);
    expect(mockListCatalog).toHaveBeenCalledTimes(2);
  });

  it('Create opens the editor for a skill attached to this agent', async () => {
    mockListAgents.mockResolvedValue([]);
    window.history.replaceState(null, '', '/workspace/agents/a1/settings/skills');
    render(<SkillsAppStore isAdmin={false} agentId="a1" agentName="Alpha" />);
    await screen.findByText('My helper');
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(window.location.pathname).toBe(`${SKILLS}/agents/a1/new`);
    expect(readReturnTo(knownAppPath)).toBe('/workspace/agents/a1/settings/skills');
  });

  it('an admin\'s "Edit workspace skill" opens the workspace skill editor', async () => {
    mockListAgents.mockResolvedValue([]);
    render(<SkillsAppStore isAdmin={true} agentId="a1" agentName="Alpha" />);
    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Actions for web-search' }), MENU);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit workspace skill' }));
    await waitFor(() => expect(window.location.pathname).toBe(`${SKILLS}/workspace/web-search/edit`));
  });

  it('remembers its tab for this agent when it mounts again', async () => {
    mockListAgents.mockResolvedValue([]);
    const { unmount } = render(<SkillsAppStore isAdmin={false} agentId="a1" />);
    await screen.findByText('My helper');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Browse' }), { button: 0, ctrlKey: false });
    unmount();
    const again = render(<SkillsAppStore isAdmin={false} agentId="a1" />);
    expect(await screen.findByRole('tab', { name: 'Browse' })).toHaveAttribute('aria-selected', 'true');
    again.unmount();
    // Another agent's settings has its own.
    render(<SkillsAppStore isAdmin={false} agentId="a2" />);
    expect(await screen.findByRole('tab', { name: 'Installed' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('the global page\'s editors', () => {
  it('Create and "Add to workspace" open their pages, with Skills to come back to', async () => {
    render(<SkillsAppStore isAdmin={true} />);
    await findRow('catalog-pdf-tools');
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(window.location.pathname).toBe(`${SKILLS}/new`);
    expect(readReturnTo(knownAppPath)).toBe(SKILLS);
    window.history.replaceState(null, '', SKILLS);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Browse' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to workspace' }));
    expect(window.location.pathname).toBe(`${SKILLS}/workspace/new`);
    window.history.replaceState(null, '', SKILLS);
    await pickSkillAction('catalog-pdf-tools', 'Edit workspace skill');
    await waitFor(() => expect(window.location.pathname).toBe(`${SKILLS}/workspace/pdf-tools/edit`));
  });

  it('a remembered agent that is gone falls back to the first', async () => {
    mockListAgents.mockResolvedValue([
      { agentId: 'a1', displayName: 'My Agent', visibility: 'personal' },
      { agentId: 'a2', displayName: 'Other', visibility: 'personal' },
    ]);
    const { unmount } = render(<SkillsAppStore isAdmin={false} />);
    fireEvent.change(await screen.findByRole('combobox', { name: 'Agent' }), { target: { value: 'a2' } });
    await waitFor(() => expect(mockGetConnections).toHaveBeenCalledWith('a2'));
    unmount();
    mockListAgents.mockResolvedValue([
      { agentId: 'a1', displayName: 'My Agent', visibility: 'personal' },
      { agentId: 'a3', displayName: 'Third', visibility: 'personal' },
    ]);
    render(<SkillsAppStore isAdmin={false} />);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Agent' })).toHaveValue('a1'));
  });
});
