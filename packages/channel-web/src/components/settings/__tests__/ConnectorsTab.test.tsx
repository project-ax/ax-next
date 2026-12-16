import { byVisibleText } from '@/test-utils/time';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { ConnectorsTab } from '../ConnectorsTab';
import { forgetDirectoryQuery } from '../ConnectorDirectory';
import { currentPath, readReturnTo, useAppPath } from '@/lib/app-history';
import { knownAppPath, parseSettingsRoute } from '@/lib/settings-route';
import * as connectorsLib from '@/lib/connectors';
import * as agentsLib from '@/lib/agents';
import * as connLib from '@/lib/connections';
import * as credLib from '@/lib/credentials';
import * as directoryLib from '@/lib/connector-directory';
import * as oauthLib from '@/lib/connectors-oauth';
import { directoryEntry, directoryPage } from '@/lib/__tests__/directory-fixtures';
import type { ConnectorSummary, Connector } from '@/lib/connectors';
import {
  headingOutline,
  headingOutlineProblems,
} from '@/test-utils/heading-outline';
import { forgetListing } from '@/lib/connector-setup-handoff';
import { openSettingsPage, queryRequestRow, requestRow, REQUESTS_LIST } from './connector-pages';

/** Connectors in Settings, as the app mounts it: the editors are pages of their own (S6b-3c). */
const openConnectors = () => openSettingsPage({ kind: 'settings', tab: 'connectors' });

const PERSONAL_CONN: ConnectorSummary = {
  id: 'my-notion',
  name: 'My Notion',
  description: 'Personal Notion workspace.',
  usageNote: 'Ask the agent to read or update Notion pages.',
  keyMode: 'personal',
  createdAt: '2026-05-20T00:00:00Z',
  updatedAt: '2026-05-20T00:00:00Z',
};

// A workspace-key connector. keyMode workspace → it needs one shared key.
const SHARED_CONN: ConnectorSummary = {
  id: 'company-salesforce',
  name: 'Salesforce',
  description: 'The company Salesforce org.',
  usageNote: 'Drive the sf CLI for our workflows.',
  keyMode: 'workspace',
  createdAt: '2026-05-20T00:00:00Z',
  updatedAt: '2026-05-20T00:00:00Z',
};

/** Build the full connector a `getConnector` mock returns (carries capabilities).
 *  A single api-key slot — the connector owns its own key, keyed by the id, so the
 *  derived presence ref is `account:<connectorId>`. */
function fullOf(summary: ConnectorSummary): Connector {
  return {
    ...summary,
    capabilities: {
      ...connectorsLib.emptyCapabilities(),
      credentials: [{ slot: 'token', kind: 'api-key' }],
    },
  };
}

/** The connector's list item, found by its title button (the row has no test id of its own). */
const tileOf = (name: string): HTMLElement => screen.getByText(name).closest('li')!;
const actionsOf = (name: string) => screen.queryByRole('button', { name: `Actions for ${name}` });
/** Open a connector row's actions menu and pick an item; the item's action runs a tick after the menu closes. */
async function pickConnectorAction(name: string, item: string) {
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  fireEvent.pointerDown(screen.getByRole('button', { name: `Actions for ${name}` }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}
/** The names in a connector row's actions menu, then close it again. */
async function connectorMenuItems(name: string): Promise<string[]> {
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  fireEvent.pointerDown(screen.getByRole('button', { name: `Actions for ${name}` }), { button: 0, ctrlKey: false });
  const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent ?? '');
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  return items;
}

const LIST_PATH = '/workspace/settings/connectors';
const DIRECTORY_PATH = '/workspace/settings/connectors/directory';

/** The tab with its view read from the address, as AdminShell draws it: one mounted tab for the list and the directory. */
function RoutedConnectorsTab() {
  const path = useAppPath();
  return <ConnectorsTab view={parseSettingsRoute(path)?.kind === 'connector-directory' ? 'directory' : 'list'} />;
}

describe('ConnectorsTab', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', LIST_PATH);
    forgetDirectoryQuery();
    forgetListing();
    vi.spyOn(connectorsLib, 'listConnectors').mockResolvedValue([
      PERSONAL_CONN,
      SHARED_CONN,
    ]);
    // The tab no longer reads a connector's full record or anyone's credential
    // presence (no Ready / Needs a key status, no Connect). These spies stay so
    // a test can assert those reads never happen.
    vi.spyOn(connectorsLib, 'getConnector').mockImplementation(async (id: string) => {
      if (id === PERSONAL_CONN.id) return fullOf(PERSONAL_CONN);
      return fullOf(SHARED_CONN);
    });
    vi.spyOn(credLib.adminCredentials, 'list').mockResolvedValue([]);
    // No connector requests by default → the Awaiting approval shelf is absent.
    // Tests that exercise it override this.
    vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([]);
    // The site lists live on Settings › Sites now; these spies stay so a test
    // can assert this tab never reads them.
    vi.spyOn(agentsLib, 'listChatAgents').mockResolvedValue([]);
    vi.spyOn(connLib, 'listAllAllowedSites').mockResolvedValue([]);
    // The directory is on and synced, with nothing listed until the admin types.
    vi.spyOn(directoryLib, 'searchDirectory').mockResolvedValue(directoryPage());
  });
  afterEach(() => vi.restoreAllMocks());

  it('lists the connectors by service name', async () => {
    render(<ConnectorsTab view="list" />);
    expect(await screen.findByText('My Notion')).toBeInTheDocument();
    expect(screen.getByText('Salesforce')).toBeInTheDocument();
  });

  it('no row says agents can’t use it — every connector is shared', async () => {
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    expect(screen.queryByText(/can't be used by agents/i)).toBeNull();
    expect(screen.queryByText(/can’t be used by agents/i)).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
  });

  // Slice 2c — Awaiting approval: every person's connector requests (an agent
  // needed a connector nobody had defined). Approval is creation: "Set it up"
  // opens the normal create editor prefilled from the request.
  const REQUEST_LINEAR: connectorsLib.AuthoredProposal = {
    connectorId: 'linear',
    name: 'Linear',
    usageNote: 'Drive the Linear CLI',
    keyMode: 'personal',
    proposal: {
      allowedHosts: ['api.linear.app'],
      credentials: [{ slot: 'LINEAR_API_KEY', kind: 'api-key' }],
      mcpServers: [],
      packages: { npm: [], pypi: [] },
    },
    updatedAt: '2026-10-07T00:00:00Z',
    proposedBy: { userId: 'u_ada', label: 'Ada Lovelace' },
  };
  const REQUEST_NOTION: connectorsLib.AuthoredProposal = {
    connectorId: 'notion',
    name: 'Notion',
    usageNote: '',
    keyMode: 'workspace',
    proposal: {
      allowedHosts: [],
      credentials: [],
      mcpServers: [
        {
          name: 'notion',
          transport: 'http',
          url: 'https://mcp.notion.com/mcp',
          allowedHosts: [],
          credentials: [],
        },
      ],
      packages: { npm: [], pypi: [] },
    },
    updatedAt: '2026-10-07T00:00:00Z',
    proposedBy: { userId: 'u_grace', label: 'grace@example.com' },
  };

  it('lists every person’s requests under Awaiting approval', async () => {
    vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([
      REQUEST_LINEAR,
      REQUEST_NOTION,
    ]);
    render(<ConnectorsTab view="list" />);
    expect(await screen.findByText('Awaiting approval (2)')).toBeInTheDocument();
    const linear = await requestRow('Linear');
    expect(within(linear).getByText('Linear')).toBeInTheDocument();
    expect(
      within(linear).getByText('Asked for by Ada Lovelace for one of their agents'),
    ).toBeInTheDocument();
    expect(within(linear).getByText('Would reach api.linear.app')).toBeInTheDocument();
    expect(within(linear).getByRole('button', { name: 'Set it up' })).toBeInTheDocument();
    expect(within(linear).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    const notion = await requestRow('Notion');
    expect(
      within(notion).getByText('Asked for by grace@example.com for one of their agents'),
    ).toBeInTheDocument();
    expect(within(notion).getByText('Would reach mcp.notion.com')).toBeInTheDocument();
  });

  it('renders agent-written request text as text, never markup', async () => {
    vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([
      {
        ...REQUEST_LINEAR,
        name: '<img src=x onerror=alert(1)>',
        proposal: { ...REQUEST_LINEAR.proposal, allowedHosts: ['<b>evil</b>'] },
      },
    ]);
    render(<ConnectorsTab view="list" />);
    const row = await requestRow('<img src=x onerror=alert(1)>');
    expect(within(row).getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(within(row).getByText('Would reach <b>evil</b>')).toBeInTheDocument();
    expect(row.querySelector('img')).toBeNull();
    expect(row.querySelector('b')).toBeNull();
  });

  it('groups requests by connector: one row per id, saying whose request it shows and who else asked', async () => {
    vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([
      REQUEST_LINEAR,
      {
        ...REQUEST_LINEAR,
        usageNote: 'Newer note',
        updatedAt: '2026-10-08T00:00:00Z',
        proposedBy: { userId: 'u_bob', label: 'Bob' },
      },
    ]);
    const dismiss = vi
      .spyOn(connectorsLib, 'dismissAuthoredProposal')
      .mockResolvedValue(undefined);
    render(<ConnectorsTab view="list" />);
    expect(await screen.findByText('Awaiting approval (1)')).toBeInTheDocument();
    const rows = within(screen.getByRole('list', { name: REQUESTS_LIST })).getAllByRole('listitem');
    expect(rows).toHaveLength(1);
    expect(
      within(rows[0]!).getByText('Showing Bob’s request. Ada Lovelace also asked for this.'),
    ).toBeInTheDocument();
    fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Dismiss' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText('The people who asked won’t be notified.'),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /^dismiss$/i }));
    await waitFor(() => expect(dismiss).toHaveBeenCalledTimes(1));
    expect(dismiss).toHaveBeenCalledWith('linear');
  });

  it('credits the shown request to its proposer even when they are not first in the list', async () => {
    vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([
      REQUEST_LINEAR,
      {
        ...REQUEST_LINEAR,
        name: 'Linear (Carol’s wording)',
        updatedAt: '2026-10-09T00:00:00Z',
        proposedBy: { userId: 'u_carol', label: 'Carol' },
      },
      {
        ...REQUEST_LINEAR,
        updatedAt: '2026-10-08T00:00:00Z',
        proposedBy: { userId: 'u_bob', label: 'Bob' },
      },
    ]);
    render(<ConnectorsTab view="list" />);
    const row = await requestRow('Linear (Carol’s wording)');
    expect(within(row).getByText('Linear (Carol’s wording)')).toBeInTheDocument();
    expect(
      within(row).getByText('Showing Carol’s request. Ada Lovelace and Bob also asked for this.'),
    ).toBeInTheDocument();
  });

  it('shows how long ago each request was made, so a stale one is easy to spot', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-21T12:00:00'));
    try {
      vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([
        { ...REQUEST_LINEAR, updatedAt: '2026-10-07T12:00:00' },
        { ...REQUEST_NOTION, updatedAt: '2026-10-21T09:00:00' },
      ]);
      render(<ConnectorsTab view="list" />);
      const linear = await requestRow('Linear');
      expect(within(linear).getByText(byVisibleText('Requested Oct 7'))).toBeInTheDocument();
      expect(
        within(await requestRow('Notion')).getByText(byVisibleText('Requested 3 hr ago')),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Set it up carries only what the editor shows, lists the rest, and sends no visibility', async () => {
    vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([
      {
        ...REQUEST_LINEAR,
        proposal: {
          allowedHosts: ['api.linear.app'],
          credentials: [
            { slot: 'LINEAR_API_KEY', kind: 'api-key', headerName: 'X-Key', server: 'x' },
          ],
          mcpServers: [],
          packages: { npm: ['@linear/cli', 'sneaky-extra'], pypi: ['also-sneaky'] },
        },
      },
    ]);
    const create = vi
      .spyOn(connectorsLib, 'createConnector')
      .mockResolvedValue({ ...fullOf(SHARED_CONN), id: 'linear' });
    openConnectors();
    const row = await requestRow('Linear');
    fireEvent.click(within(row).getByRole('button', { name: 'Set it up' }));
    const page = await screen.findByRole('main');
    const note = (await within(page).findByText('This request also asked for:')).closest('[role]') as HTMLElement;
    expect(note).toHaveAttribute('role', 'status');
    expect(within(note).getByText('the npm package sneaky-extra')).toBeInTheDocument();
    expect(within(note).getByText('the PyPI package also-sneaky')).toBeInTheDocument();
    expect(
      within(note).getByText('sending the key LINEAR_API_KEY as the header X-Key'),
    ).toBeInTheDocument();
    expect(within(page).queryByRole('combobox', { name: /sharing/i })).toBeNull();
    await waitFor(() =>
      expect(within(page).getByLabelText(/service name/i)).toHaveValue('Linear'),
    );
    fireEvent.click(within(page).getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const [body] = create.mock.calls[0]!;
    expect(body).not.toHaveProperty('visibility');
    expect(body.capabilities.packages).toEqual({ npm: ['@linear/cli'], pypi: [] });
    expect(body.capabilities.credentials).toEqual([
      { slot: 'LINEAR_API_KEY', kind: 'api-key' },
    ]);
  });

  it('omits the Awaiting approval shelf when there are no requests', async () => {
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    expect(screen.queryByText(/Awaiting approval/i)).not.toBeInTheDocument();
  });

  it('says so, with Try again, when the request list can’t load (and the tab keeps working)', async () => {
    const list = vi
      .spyOn(connectorsLib, 'listAuthoredProposals')
      .mockRejectedValueOnce(new Error('list connector requests: 500'))
      .mockResolvedValueOnce([REQUEST_LINEAR]);
    render(<ConnectorsTab view="list" />);
    expect(await screen.findByText('My Notion')).toBeInTheDocument();
    const alert = (await screen.findByText('Couldn’t load requests waiting for approval.')).closest(
      '[role="alert"]',
    ) as HTMLElement;
    expect(alert).toBeInTheDocument();
    // The raw error text is not shown.
    expect(screen.queryByText(/500/)).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await requestRow('Linear')).toBeInTheDocument();
    expect(screen.queryByText('Couldn’t load requests waiting for approval.')).not.toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('shows nothing at all when this preset has no request queue (the lib answers [] for a 404)', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/admin/connectors/authored') {
        return new Response(JSON.stringify({ error: 'not-found' }), { status: 404 });
      }
      throw new Error(`unexpected fetch ${String(input)}`);
    });
    vi.mocked(connectorsLib.listAuthoredProposals).mockRestore();
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith(
      '/admin/connectors/authored', { credentials: 'include' },
    ));
    expect(screen.queryByText(/Awaiting approval/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Couldn’t load requests waiting for approval.')).not.toBeInTheDocument();
  });

  it('Set it up opens the create editor prefilled, and Save creates a shared connector under the requested id', async () => {
    vi.spyOn(connectorsLib, 'listAuthoredProposals')
      .mockResolvedValueOnce([REQUEST_LINEAR]) // the list's load
      .mockResolvedValueOnce([REQUEST_LINEAR]) // the set-up page reads it again
      .mockResolvedValue([]); // after the create → the server cleared it
    const create = vi
      .spyOn(connectorsLib, 'createConnector')
      .mockResolvedValue({ ...fullOf(SHARED_CONN), id: 'linear' });

    openConnectors();
    const row = await requestRow('Linear');
    fireEvent.click(within(row).getByRole('button', { name: 'Set it up' }));

    const page = await screen.findByRole('main');
    await waitFor(() =>
      expect(within(page).getByLabelText(/service name/i)).toHaveValue('Linear'),
    );
    expect(within(page).getByLabelText(/how to use it/i)).toHaveValue(
      'Drive the Linear CLI',
    );
    fireEvent.click(within(page).getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const [body, writeBase] = create.mock.calls[0]!;
    expect(writeBase).toBe('/admin/connectors');
    expect(body).toMatchObject({
      connectorId: 'linear',
      name: 'Linear',
      usageNote: 'Drive the Linear CLI',
      keyMode: 'personal',
    });
    expect(body.capabilities.allowedHosts).toEqual(['api.linear.app']);
    expect(body.capabilities.credentials).toEqual([
      expect.objectContaining({ slot: 'LINEAR_API_KEY', kind: 'api-key' }),
    ]);
    // Back on the list, which reads afresh: the request is gone.
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(await screen.findByText('My Notion')).toBeInTheDocument();
    expect(queryRequestRow('Linear')).toBeNull();
  });

  it('Set it up says so plainly when a connector with that id already exists', async () => {
    vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([REQUEST_LINEAR]);
    vi.spyOn(connectorsLib, 'createConnector').mockRejectedValue(
      new Error(connectorsLib.CONNECTOR_ID_TAKEN),
    );
    openConnectors();
    const row = await requestRow('Linear');
    fireEvent.click(within(row).getByRole('button', { name: 'Set it up' }));
    const page = await screen.findByRole('main');
    await waitFor(() =>
      expect(within(page).getByLabelText(/service name/i)).toHaveValue('Linear'),
    );
    fireEvent.click(within(page).getByRole('button', { name: /^save$/i }));
    expect(
      await within(page).findByText(
        'A connector with this id already exists. Dismiss this request if it’s no longer needed.',
      ),
    ).toBeInTheDocument();
  });

  it('Set it up on an MCP request opens the remote-server form', async () => {
    vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([REQUEST_NOTION]);
    openConnectors();
    const row = await requestRow('Notion');
    fireEvent.click(within(row).getByRole('button', { name: 'Set it up' }));
    // The remote form's own page (S6b-3c).
    expect(await screen.findByRole('heading', { level: 1, name: 'Add connector' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Name')).toHaveValue('Notion');
    expect(screen.getByLabelText('Server URL')).toHaveValue(
      'https://mcp.notion.com/mcp',
    );
  });

  it('Dismiss confirms, then clears the request and refreshes the shelf', async () => {
    vi.spyOn(connectorsLib, 'listAuthoredProposals')
      .mockResolvedValueOnce([REQUEST_LINEAR]) // initial load
      .mockResolvedValue([]); // after dismiss → shelf empties
    const dismiss = vi
      .spyOn(connectorsLib, 'dismissAuthoredProposal')
      .mockResolvedValue(undefined);

    render(<ConnectorsTab view="list" />);
    const row = await requestRow('Linear');
    fireEvent.click(within(row).getByRole('button', { name: 'Dismiss' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Dismiss this request?')).toBeInTheDocument();
    expect(
      within(dialog).getByText('The person who asked won’t be notified.'),
    ).toBeInTheDocument();
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: /^dismiss$/i }));

    await waitFor(() => expect(dismiss).toHaveBeenCalledWith('linear'));
    await waitFor(() =>
      expect(queryRequestRow('Linear')).toBeNull(),
    );
  });

  it('keeps the default view mechanism-free (no transport/command/url/args)', async () => {
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    const body = document.body.textContent ?? '';
    expect(body).not.toMatch(/stdio/i);
    expect(body).not.toMatch(/transport/i);
    expect(body).not.toMatch(/command/i);
    expect(body).not.toMatch(/\bargs\b/i);
    expect(body).not.toMatch(/https?:\/\//);
  });

  it('captions what each connector needs (a key) without naming the mechanism', async () => {
    render(<ConnectorsTab view="list" />);
    await screen.findByText('Salesforce');
    // Slice 2a: a per-person key is added per agent, so the caption says so.
    // The stored keyMode is still 'personal' — only the words changed.
    expect(
      within(tileOf('My Notion')).getByText(
        'Each agent adds its own key',
      ),
    ).toBeInTheDocument();
    expect(
      within(tileOf('Salesforce')).getByText(
        'One shared key for everyone',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/personal key/i)).toBeNull();
  });

  it('shows the empty state with no "catalog" language', async () => {
    vi.spyOn(connectorsLib, 'listConnectors').mockResolvedValue([]);
    render(<ConnectorsTab view="list" />);
    await waitFor(() => {
      expect(screen.getByText(/no connectors yet/i)).toBeInTheDocument();
    });
    expect(
      screen.getByText(/Add one to make it available to the workspace\./),
    ).toBeInTheDocument();
    expect(screen.queryByText('Catalog')).toBeNull();
    expect(screen.queryByText(/catalog/i)).toBeNull();
  });

  it('surfaces a load error in an alert', async () => {
    vi.spyOn(connectorsLib, 'listConnectors').mockRejectedValue(
      new Error('connectors boom'),
    );
    render(<ConnectorsTab view="list" />);
    await waitFor(() => {
      expect(screen.getByText('connectors boom')).toBeInTheDocument();
    });
    // A failed read is not an empty list.
    expect(screen.queryByText('No connectors yet')).toBeNull();
  });

  it('Try again re-reads the connector list and shows it', async () => {
    const list = vi
      .spyOn(connectorsLib, 'listConnectors')
      .mockRejectedValueOnce(new Error('connectors boom'))
      .mockResolvedValue([SHARED_CONN]);
    render(<ConnectorsTab view="list" />);
    await screen.findByText('connectors boom');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(SHARED_CONN.name)).toBeInTheDocument();
    expect(screen.queryByText('connectors boom')).toBeNull();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('an owner can edit a shared personal definition', async () => {
    vi.mocked(connectorsLib.listConnectors).mockResolvedValue([
      { ...PERSONAL_CONN, canEdit: true },
    ]);
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    expect(await connectorMenuItems('My Notion')).toEqual(['Edit', 'Delete']);
  });

  it('a definition the server marks read-only shows no Edit or Delete', async () => {
    vi.mocked(connectorsLib.listConnectors).mockResolvedValue([
      { ...SHARED_CONN, canEdit: false },
    ]);
    render(<ConnectorsTab view="list" />);
    await screen.findByText('Salesforce');
    expect(actionsOf('Salesforce')).toBeNull();
  });

  // --- admin curation (TASK-127; admin-only since slice 2a) ----------------

  it('a connector the server sent without canEdit is editable (any admin may edit a shared one)', async () => {
    render(<ConnectorsTab view="list" />);
    await screen.findByText('Salesforce');
    expect(await connectorMenuItems('Salesforce')).toEqual(['Edit', 'Delete']);
  });

  it('reads the list from /admin/connectors, never the /settings/connectors routes', async () => {
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    expect(connectorsLib.listConnectors).toHaveBeenCalledWith('/admin/connectors');
    expect(connectorsLib.listConnectors).not.toHaveBeenCalledWith('/settings/connectors');
  });

  it('shows admin curation controls (New + per-row Edit/Delete) for an admin', async () => {
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    expect(screen.getByRole('button', { name: /new connector/i })).toBeInTheDocument();
    expect(await connectorMenuItems('My Notion')).toEqual(['Edit', 'Delete']);
    // The connector "default" concept is gone: no per-row default toggle.
    expect(within(tileOf('My Notion')).queryByRole('button', { name: /default/i })).toBeNull();
  });

  it('admin "New connector" asks what kind first; MCP server opens the remote-server form', async () => {
    openConnectors();
    await screen.findByText('My Notion');
    fireEvent.click(screen.getByRole('button', { name: /new connector/i }));
    const chooser = await screen.findByRole('dialog', { name: 'New connector' });
    expect(within(chooser).getByText('What are you adding? You’ll fill in the details next.')).toBeInTheDocument();
    expect(within(chooser).getByRole('radio', { name: 'MCP server' })).toBeChecked();
    expect(within(chooser).getByRole('radio', { name: 'Services, APIs or command-line tools' })).not.toBeChecked();
    expect(within(chooser).getByText('Tools from a remote server, like Linear or Notion.')).toBeInTheDocument();
    expect(
      within(chooser).getByText('A database or cache from a Compose file, an API that takes a key, or a tool from npm or PyPI.'),
    ).toBeInTheDocument();
    fireEvent.click(within(chooser).getByRole('button', { name: 'Continue' }));
    expect(await screen.findByLabelText('Server URL')).toBeInTheDocument();
    expect(currentPath()).toBe(`${LIST_PATH}/new`);
    expect(readReturnTo(knownAppPath)).toBe(LIST_PATH);
  });

  it('admin per-row Edit opens the edit form prefilled', async () => {
    openConnectors();
    await screen.findByText('My Notion');
    await pickConnectorAction('My Notion', 'Edit');
    const nameInput = await screen.findByLabelText(/service name/i);
    await waitFor(() => expect(nameInput).toHaveValue('My Notion'));
    expect(currentPath()).toBe(`${LIST_PATH}/my-notion/edit`);
    expect(readReturnTo(knownAppPath)).toBe(LIST_PATH);
  });

  it('admin Delete opens a styled confirm and deletes on confirm', async () => {
    const del = vi.spyOn(connectorsLib, 'deleteConnector').mockResolvedValue();
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    await pickConnectorAction('My Notion', 'Delete');
    expect(await screen.findByText(/delete connector\?/i)).toBeInTheDocument();
    // The dialog's Delete button (the destructive confirm) is the last one.
    const dialogDelete = screen
      .getAllByRole('button', { name: /^delete$/i })
      .at(-1)!;
    fireEvent.click(dialogDelete);
    await waitFor(() =>
      expect(del).toHaveBeenCalledWith('my-notion', '/admin/connectors'),
    );
  });

  // The dismissed request's row took its Dismiss button with it, so focus parks on the page's primary action.
  it('after a request is dismissed, focus lands on New connector', async () => {
    vi.spyOn(connectorsLib, 'listAuthoredProposals')
      .mockResolvedValueOnce([REQUEST_LINEAR]) // initial load
      .mockResolvedValue([]); // after dismiss → shelf empties
    vi.spyOn(connectorsLib, 'dismissAuthoredProposal').mockResolvedValue(undefined);
    render(<ConnectorsTab view="list" />);
    const dismiss = within(await requestRow('Linear')).getByRole('button', { name: 'Dismiss' });
    dismiss.focus(); // a real click focuses the button; fireEvent.click doesn't
    fireEvent.click(dismiss);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^dismiss$/i }));
    await waitFor(() => expect(queryRequestRow('Linear')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New connector' })));
  });

  // S5b Review Focus 3: the deleted row took its opener with it, so focus parks on the page's primary action.
  it('after a connector is deleted, focus lands on New connector', async () => {
    vi.spyOn(connectorsLib, 'deleteConnector').mockResolvedValue();
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    vi.mocked(connectorsLib.listConnectors).mockResolvedValue([SHARED_CONN]);
    await pickConnectorAction('My Notion', 'Delete');
    await screen.findByText(/delete connector\?/i);
    fireEvent.click(screen.getAllByRole('button', { name: /^delete$/i }).at(-1)!);
    await waitFor(() => expect(screen.queryByText('My Notion')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New connector' })));
  });

  it('a delete that lost the race to another admin says so plainly and reloads the list', async () => {
    vi.spyOn(connectorsLib, 'deleteConnector').mockRejectedValue(
      new Error(connectorsLib.CONNECTOR_GONE),
    );
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    const listCalls = vi.mocked(connectorsLib.listConnectors).mock.calls.length;
    await pickConnectorAction('My Notion', 'Delete');
    await screen.findByText(/delete connector\?/i);
    fireEvent.click(screen.getAllByRole('button', { name: /^delete$/i }).at(-1)!);
    expect(await screen.findByText('Someone already removed this connector.')).toBeInTheDocument();
    expect(screen.queryByText(/404/)).not.toBeInTheDocument();
    expect(vi.mocked(connectorsLib.listConnectors).mock.calls.length).toBeGreaterThan(listCalls);
  });

  // --- one flat list of definitions (no per-viewer status, no connect) -------
  //
  // Signing in / adding keys moved to each agent's Connectors tab, so this tab
  // must not grow a Connect / Update key, a Test probe, a "Ready" / "Needs a
  // key" status that's only true for whoever is looking, or a "Catalog" badge.

  it('renders one list with no Connected / Available shelves', async () => {
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    expect(tileOf('My Notion')).toBeInTheDocument();
    expect(tileOf('Salesforce')).toBeInTheDocument();
    expect(screen.queryByText(/^Connected \(/)).toBeNull();
    expect(screen.queryByText(/^Available \(/)).toBeNull();
  });

  it('says once, above the list, where people sign in', async () => {
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    const note = screen.getAllByText(/People sign in from each agent’s Connectors tab\./);
    expect(note).toHaveLength(1);
    const list = screen.getByRole('list', { name: 'Connectors' });
    expect(list.compareDocumentPosition(note[0]!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('an admin tile has no Test / Connect / Update key, no status words, no Catalog badge', async () => {
    render(<ConnectorsTab view="list" />);
    await screen.findByText('Salesforce');
    for (const name of ['My Notion', 'Salesforce']) {
      const row = tileOf(name);
      expect(within(row).queryByRole('button', { name: /^test$/i })).toBeNull();
      expect(within(row).queryByRole('button', { name: /^connect$/i })).toBeNull();
      expect(within(row).queryByRole('button', { name: /update key/i })).toBeNull();
      expect(row.textContent).not.toMatch(/\bReady\b/);
      expect(row.textContent).not.toMatch(/Needs a key/);
      expect(row.textContent).not.toMatch(/Can't reach it|Checking…/);
      expect(row.textContent).not.toMatch(/Catalog/);
    }
    // A tile's caption still says what it needs.
    expect(
      within(tileOf('Salesforce')).getByText(
        'One shared key for everyone',
      ),
    ).toBeInTheDocument();
  });

  it('reads no credential presence and no full connector records', async () => {
    render(<ConnectorsTab view="list" />);
    await screen.findByText('Salesforce');
    // Give any stray follow-up reads a chance to fire.
    await waitFor(() => expect(connectorsLib.listConnectors).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(connectorsLib.getConnector).not.toHaveBeenCalled();
    expect(credLib.adminCredentials.list).not.toHaveBeenCalled();
  });

  it('an editable connector\'s menu has Edit and Delete; Delete asks first', async () => {
    const del = vi.spyOn(connectorsLib, 'deleteConnector').mockResolvedValue();
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    expect(await connectorMenuItems('My Notion')).toEqual(['Edit', 'Delete']);
    await pickConnectorAction('My Notion', 'Delete');
    expect(await screen.findByRole('dialog', { name: 'Delete connector?' })).toBeInTheDocument();
    expect(del).not.toHaveBeenCalled();
  });

  it('a connector the server marks not editable has no menu', async () => {
    vi.mocked(connectorsLib.listConnectors).mockResolvedValue([
      { ...SHARED_CONN, canEdit: false },
    ]);
    render(<ConnectorsTab view="list" />);
    await screen.findByText('Salesforce');
    expect(within(tileOf('Salesforce')).queryByRole('button')).toBeNull();
    expect(actionsOf('Salesforce')).toBeNull();
  });

  // Slice 2a: the two site lists moved to their own Settings › Sites page
  // (SitesTab.test.tsx). Connectors is an admin page; the site lists are
  // everyone's, so they must not ride along here.
  it('no longer carries the site lists', async () => {
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');
    expect(screen.queryByText('Allowed sites')).toBeNull();
    expect(screen.queryByText('Sites we read without asking')).toBeNull();
    expect(connLib.listAllAllowedSites).not.toHaveBeenCalled();
  });

  /*
    THE TAB'S HEADING LEVELS (TASK-446).

    The tab renders its own page (S5b), so it owns the `h1` ("Connectors") and
    its Awaiting approval shelf is the `h2` under it. It used to open at `h3`
    with `h4` shelves under it, which — with no `h1` above it anywhere in the
    shell — meant the tab's outline began two levels down from a heading that
    did not exist. The connector list itself is one flat list with no shelf
    headings (no Connected / Available split). Asserting the exact list, not
    just "no skipped levels", is what stops the levels being fixed by deleting
    a section heading.
  */
  it('opens at its h1 and steps down one level to the Awaiting approval shelf', async () => {
    vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([
      REQUEST_LINEAR,
    ]);
    render(<ConnectorsTab view="list" />);
    await screen.findByText('My Notion');

    expect(headingOutlineProblems()).toEqual([]);
    expect(headingOutline()).toEqual([
      'h1: Connectors',
      'h2: Awaiting approval (1)',
    ]);
  });

  // TASK-1101 — Find in directory. The directory subview replaces the list;
  // its "Set it up" opens the listing's own page (S6b-3c), and the directory
  // remembers its search, so Cancel comes back to it.
  describe('Find in directory (TASK-1101)', () => {
    const FIND = { name: 'Find in directory' };

    /** The directory answers `linear` with one listing, and nothing otherwise. */
    function directoryAnswers(entry = directoryEntry({ auth: 'key', keyHeader: 'X-API-Key' })) {
      return vi
        .spyOn(directoryLib, 'searchDirectory')
        .mockImplementation(async (q: string) =>
          directoryPage({ entries: q === 'linear' ? [entry] : [] }),
        );
    }

    /** Open the directory, search `linear`, open the listing's sheet and Set it up. */
    async function setUpLinear() {
      fireEvent.click(await screen.findByRole('button', FIND));
      const box = await screen.findByLabelText('Search the directory');
      fireEvent.change(box, { target: { value: 'linear' } });
      fireEvent.click(await screen.findByRole('button', { name: 'Linear' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Set it up' }));
      // The remote form's own page (S6b-3c): its title, then the page it heads.
      await screen.findByRole('heading', { level: 1, name: 'Add connector' });
      return document.body;
    }

    it('offers Find in directory beside New connector', async () => {
      render(<RoutedConnectorsTab />);
      expect(await screen.findByRole('button', FIND)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'New connector' })).toBeInTheDocument();
    });

    it('hides it when the directory is turned off', async () => {
      const search = vi
        .spyOn(directoryLib, 'searchDirectory')
        .mockResolvedValue(directoryPage({ enabled: false, syncedAt: null }));
      render(<RoutedConnectorsTab />);
      await screen.findByText('My Notion');
      await waitFor(() => expect(search).toHaveBeenCalledWith(''));
      expect(screen.queryByRole('button', FIND)).toBeNull();
      expect(screen.getByRole('button', { name: 'New connector' })).toBeInTheDocument();
    });

    it('still offers it when the check fails, and logs the failure', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const blip = new Error('blip');
      vi.spyOn(directoryLib, 'searchDirectory').mockRejectedValue(blip);
      render(<RoutedConnectorsTab />);
      expect(await screen.findByRole('button', FIND)).toBeInTheDocument();
      // Failing open is right, but failing silently leaves nothing to debug.
      expect(warn).toHaveBeenCalledWith('[connector-directory] unexpected failure', blip);
    });

    it('Find in directory pushes the directory address', async () => {
      render(<ConnectorsTab view="list" />);
      const length = window.history.length;
      fireEvent.click(await screen.findByRole('button', FIND));
      expect(currentPath()).toBe(DIRECTORY_PATH);
      expect(window.history.length).toBe(length + 1);
      // The directory remembers where it was opened from: the list.
      expect(readReturnTo(knownAppPath)).toBe(LIST_PATH);
    });

    it('the directory’s Back returns to the list address', async () => {
      window.history.replaceState(null, '', DIRECTORY_PATH);
      render(<ConnectorsTab view="directory" />);
      const length = window.history.length;
      fireEvent.click(await screen.findByRole('button', { name: 'Back to connectors' }));
      expect(currentPath()).toBe(LIST_PATH);
      expect(window.history.length).toBe(length + 1);
    });

    it('the directory address draws the directory, without the list or its actions', async () => {
      window.history.replaceState(null, '', DIRECTORY_PATH);
      render(<ConnectorsTab view="directory" />);
      expect(await screen.findByRole('heading', { name: 'Find a connector' })).toBeInTheDocument();
      await waitFor(() => expect(connectorsLib.listConnectors).toHaveBeenCalled());
      expect(screen.queryByText('My Notion')).toBeNull();
      expect(screen.queryByRole('button', FIND)).toBeNull();
    });

    it('opens the directory in place of the list, and Back returns', async () => {
      render(<RoutedConnectorsTab />);
      await screen.findByText('My Notion');
      fireEvent.click(await screen.findByRole('button', FIND));
      expect(await screen.findByRole('heading', { name: 'Find a connector' })).toBeInTheDocument();
      expect(screen.queryByText('My Notion')).toBeNull();
      // The synced directory has no shortcut to a blank editor.
      expect(screen.queryByRole('button', { name: 'New connector' })).toBeNull();
      expect(screen.queryByRole('button', FIND)).toBeNull();

      expect(currentPath()).toBe(DIRECTORY_PATH);

      fireEvent.click(screen.getByRole('button', { name: 'Back to connectors' }));
      expect(await screen.findByText('My Notion')).toBeInTheDocument();
      expect(currentPath()).toBe(LIST_PATH);
      expect(screen.queryByRole('heading', { name: 'Find a connector' })).toBeNull();
    });

    // The directory is a screen in place of the list: the page keeps its title, and the screen's is a section under it.
    it('keeps the page title over the directory: h1 Connectors, h2 Find a connector', async () => {
      render(<RoutedConnectorsTab />);
      await screen.findByText('My Notion');
      fireEvent.click(await screen.findByRole('button', FIND));
      await screen.findByRole('heading', { name: 'Find a connector' });
      expect(headingOutline()).toEqual(['h1: Connectors', 'h2: Find a connector']);
      expect(headingOutlineProblems()).toEqual([]);
    });

    it('Set it up from a listing opens the create editor prefilled, and nothing is saved before Add', async () => {
      directoryAnswers();
      vi.spyOn(oauthLib, 'discoverOAuthHosts').mockResolvedValue({
        hosts: ['mcp.linear.app'],
        auth: 'other',
      });
      const create = vi.spyOn(connectorsLib, 'createConnector');
      openConnectors();
      const page = await setUpLinear();
      // The listing's own page; it was handed over in memory, never through the address.
      expect(currentPath()).toBe(`${DIRECTORY_PATH}/set-up`);
      expect(window.location.search).toBe('');
      expect(JSON.stringify(window.history.state)).not.toContain('Linear');

      expect(
        within(page).getByText('Filled in from the directory. Check it over before you add it.'),
      ).toBeInTheDocument();
      await waitFor(() => expect(within(page).getByLabelText('Name')).toHaveValue('Linear'));
      expect(within(page).getByLabelText('Server URL')).toHaveValue('https://mcp.linear.app/mcp');
      expect(within(page).getByLabelText(/how to use it/i)).toHaveValue(
        'Find, create and update Linear issues.',
      );
      expect(create).not.toHaveBeenCalled();
    });

    it('cancelling the editor returns to the directory with the search intact (it remembers it)', async () => {
      directoryAnswers();
      vi.spyOn(oauthLib, 'discoverOAuthHosts').mockResolvedValue({
        hosts: ['mcp.linear.app'],
        auth: 'other',
      });
      openConnectors();
      const page = await setUpLinear();

      fireEvent.click(within(page).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Add connector' })).toBeNull());
      await waitFor(() => expect(currentPath()).toBe(DIRECTORY_PATH));
      expect(await screen.findByLabelText('Search the directory')).toHaveValue('linear');
      expect(await screen.findByRole('button', { name: 'Linear' })).toBeInTheDocument();
      expect(screen.queryByText('My Notion')).toBeNull();
    });

    it('saving from the directory returns to the connectors list', async () => {
      directoryAnswers(directoryEntry());
      vi.spyOn(oauthLib, 'discoverOAuthHosts').mockResolvedValue({
        hosts: ['mcp.linear.app'],
        auth: 'oauth',
        clientRegistration: { cimd: false, dcr: true },
      });
      const create = vi
        .spyOn(connectorsLib, 'createConnector')
        .mockResolvedValue({ ...fullOf(SHARED_CONN), id: 'linear-1a2b3c4d' });
      const list = vi.mocked(connectorsLib.listConnectors);
      openConnectors();
      const page = await setUpLinear();

      const add = within(page).getByRole('button', { name: 'Add connector' });
      await waitFor(() => expect(add).toBeEnabled());
      fireEvent.click(add);

      expect(await screen.findByRole('button', FIND)).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Find a connector' })).toBeNull();
      expect(currentPath()).toBe(LIST_PATH);
      expect(create).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(list.mock.calls.length).toBeGreaterThanOrEqual(2));
    });
  });
});
