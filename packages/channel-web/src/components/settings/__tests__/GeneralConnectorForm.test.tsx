import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { renderGeneralForm, LIST_PATH } from './connector-pages';
import { currentPath } from '@/lib/app-history';
import { RESERVED_CREDENTIAL_NAME_REFUSAL_ENDING } from '@ax/core/error-codes';
import * as connectorsLib from '@/lib/connectors';
import * as credentialsLib from '@/lib/credentials';
import * as oauthLib from '@/lib/connectors-oauth';
import type { ConnectorSummary, Connector, ConnectorOAuthSlot } from '@/lib/connectors';
import { connectorAccessCopy } from '@/lib/connector-access-copy';

const SUMMARY: ConnectorSummary = {
  id: 'gdrive',
  name: 'Google Drive',
  description: 'Drive files.',
  usageNote: 'Read and write Drive.',
  keyMode: 'personal',
  createdAt: '2026-06-01T00:00:00Z',
  updatedAt: '2026-06-01T00:00:00Z',
};

const FULL: Connector = {
  ...SUMMARY,
  capabilities: {
    ...connectorsLib.emptyCapabilities(),
    allowedHosts: ['drive.googleapis.com'],
    credentials: [{ slot: 'token', kind: 'api-key' }],
    // A Direct-API connector: a host + a key, no MCP server.
    mcpServers: [],
  },
};

const oauthResult = (hosts: string[]): oauthLib.OAuthDiscovery => ({
  hosts,
  auth: 'oauth',
  clientRegistration: { cimd: false, dcr: true },
});

describe('GeneralConnectorForm', () => {
  beforeEach(() => {
    vi.spyOn(oauthLib, 'discoverOAuthHosts').mockResolvedValue(oauthResult([]));
    vi.spyOn(connectorsLib, 'getConnector').mockResolvedValue(FULL);
    vi.spyOn(connectorsLib, 'createConnector').mockResolvedValue(FULL);
    vi.spyOn(connectorsLib, 'patchConnector').mockResolvedValue(FULL);
    vi.spyOn(credentialsLib, 'setDestinationCredential').mockResolvedValue(undefined);
    vi.spyOn(credentialsLib, 'refForDestination').mockImplementation(
      (dest) => {
        if (dest.kind === 'account' && dest.slot !== undefined) {
          return `account:${dest.service}:${dest.slot}`;
        }
        if (dest.kind === 'account') {
          return `account:${dest.service}`;
        }
        return 'ref';
      },
    );
  });
  afterEach(() => vi.restoreAllMocks());

  const gmailUrl = 'https://gmailmcp.googleapis.com/mcp/v1';
  const gmailHosts = ['accounts.google.com', 'gmailmcp.googleapis.com', 'oauth2.googleapis.com'];
  async function httpDraft(url = gmailUrl) {
    renderGeneralForm({ isNew: true });
    fireEvent.change(await screen.findByLabelText(/service name/i), { target: { value: 'Gmail' } });
    fireEvent.change(screen.getByLabelText(/^url$/i), { target: { value: url } });
  }

  it('while it saves, Save keeps its name and says it is busy, and Cancel waits', async () => {
    let finish!: (connector: Connector) => void;
    vi.mocked(connectorsLib.createConnector).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    renderGeneralForm({ isNew: true });
    fireEvent.change(await screen.findByLabelText(/service name/i), { target: { value: 'Stripe' } });
    fireEvent.click(screen.getByRole('radio', { name: /direct api/i }));
    fireEvent.change(screen.getByLabelText(/allowed hosts/i), { target: { value: 'api.stripe.com' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^save$/i })).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await act(async () => finish(FULL));
    // Landed: the page leaves for the list.
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
  });

  it('shows discovered Gmail hosts before saving, then merges them with manual hosts without duplicates', async () => {
    vi.mocked(oauthLib.discoverOAuthHosts).mockResolvedValue(oauthResult(gmailHosts));
    await httpDraft();
    expect(screen.getByRole('button', { name: /^save$/i })).toBeDisabled();
    await screen.findByText('accounts.google.com', { exact: true });
    expect(screen.getByText('oauth2.googleapis.com', { exact: true })).toBeInTheDocument();
    expect(screen.getByText(/these hosts will be included/i)).toBeInTheDocument();
    expect(connectorsLib.createConnector).not.toHaveBeenCalled();
    expect(credentialsLib.setDestinationCredential).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/allowed hosts/i), { target: { value: 'custom.example.com, accounts.google.com' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.createConnector).toHaveBeenCalled());
    const [body, base] = vi.mocked(connectorsLib.createConnector).mock.calls[0]!;
    expect(base).toBe('/admin/connectors');
    expect(body.capabilities.allowedHosts).toEqual(expect.arrayContaining([...gmailHosts, 'custom.example.com']));
    expect(body.capabilities.allowedHosts.filter((host) => host === 'accounts.google.com')).toHaveLength(1);
    expect(oauthLib.discoverOAuthHosts).toHaveBeenCalledWith(gmailUrl, expect.any(AbortSignal));
  });

  it('debounces URL edits and does not discover invalid or insecure URLs', async () => {
    await httpDraft('http://example.com/mcp');
    expect(oauthLib.discoverOAuthHosts).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/^url$/i), { target: { value: 'https://old.example.com/mcp' } });
    fireEvent.change(screen.getByLabelText(/^url$/i), { target: { value: gmailUrl } });
    await waitFor(() => expect(oauthLib.discoverOAuthHosts).toHaveBeenCalledTimes(1));
    expect(oauthLib.discoverOAuthHosts).toHaveBeenCalledWith(gmailUrl, expect.any(AbortSignal));
  });

  it('discovers an existing HTTP connector on edit and preserves its other server and OAuth client configuration', async () => {
    const oauthSlot: ConnectorOAuthSlot = { slot: 'GMAIL_OAUTH', kind: 'oauth', server: 'gmail', clientId: 'dedicated-client', clientSecretRef: 'account:gmail:oauth-client-secret' };
    const secondServer = { name: 'other', transport: 'http' as const, url: 'https://mcp.example.com/other', allowedHosts: [], credentials: [] };
    const existing: Connector = { ...FULL, id: 'gmail', name: 'Gmail', capabilities: {
      ...connectorsLib.emptyCapabilities(), allowedHosts: ['custom.example.com'], credentials: [oauthSlot],
      mcpServers: [{ name: 'gmail', transport: 'http', url: gmailUrl, allowedHosts: [], credentials: [] }, secondServer],
    } };
    vi.mocked(oauthLib.discoverOAuthHosts).mockResolvedValue(oauthResult(gmailHosts));
    renderGeneralForm({ isNew: false, connector: existing });
    await screen.findByText('accounts.google.com', { exact: true });
    // An edit page saves through its bar, which shows once something changed.
    fireEvent.change(screen.getByLabelText(/^description$/i), { target: { value: 'Mail.' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.patchConnector).toHaveBeenCalled());
    const [id, body] = vi.mocked(connectorsLib.patchConnector).mock.calls[0]!;
    expect(id).toBe('gmail');
    expect(body.capabilities!.allowedHosts).toEqual(expect.arrayContaining([...gmailHosts, 'custom.example.com']));
    expect(body.capabilities!.mcpServers[1]).toEqual(secondServer);
    expect(body.capabilities!.credentials[0]).toMatchObject(oauthSlot);
    expect(credentialsLib.setDestinationCredential).not.toHaveBeenCalled();
  });

  it('ignores a stale response after the URL changes and never saves the old hosts', async () => {
    let finishOld!: (value: oauthLib.OAuthDiscovery) => void;
    vi.mocked(oauthLib.discoverOAuthHosts).mockImplementation((url) => url === gmailUrl
      ? new Promise((resolve) => { finishOld = resolve; })
      : Promise.resolve(oauthResult(['new.example.com', 'new-auth.example.com'])));
    await httpDraft();
    await waitFor(() => expect(oauthLib.discoverOAuthHosts).toHaveBeenCalledTimes(1));
    const oldSignal = vi.mocked(oauthLib.discoverOAuthHosts).mock.calls[0]![1]!;
    fireEvent.change(screen.getByLabelText(/^url$/i), { target: { value: 'https://new.example.com/mcp' } });
    expect(oldSignal.aborted).toBe(true);
    await screen.findByText('new-auth.example.com', { exact: true });
    await act(async () => { finishOld(oauthResult(gmailHosts)); });
    expect(screen.queryByText('accounts.google.com', { exact: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.createConnector).toHaveBeenCalled());
    expect(vi.mocked(connectorsLib.createConnector).mock.calls[0]![0].capabilities.allowedHosts).toEqual(['new.example.com', 'new-auth.example.com']);
  });

  it('offers retry after discovery fails and allows manual host entry', async () => {
    vi.mocked(oauthLib.discoverOAuthHosts).mockRejectedValueOnce(new Error('failed')).mockResolvedValue(oauthResult(gmailHosts));
    await httpDraft();
    await screen.findByText(/could not discover oauth hosts/i);
    expect(screen.getByRole('button', { name: /^save$/i })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(screen.getByRole('button', { name: /^save$/i })).toBeDisabled();
    await screen.findByText('accounts.google.com', { exact: true });
    expect(oauthLib.discoverOAuthHosts).toHaveBeenCalledTimes(2);
  });

  it('can save manually entered hosts when an MCP server has no usable OAuth metadata', async () => {
    vi.mocked(oauthLib.discoverOAuthHosts).mockRejectedValue(new Error('no metadata'));
    await httpDraft();
    await screen.findByText(/could not discover oauth hosts/i);
    fireEvent.change(screen.getByLabelText(/allowed hosts/i), { target: { value: 'manual.example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.createConnector).toHaveBeenCalled());
    expect(vi.mocked(connectorsLib.createConnector).mock.calls[0]![0].capabilities.allowedHosts).toEqual(['manual.example.com', 'gmailmcp.googleapis.com']);
  });

  it('drops the preview when switching away from HTTP MCP', async () => {
    vi.mocked(oauthLib.discoverOAuthHosts).mockResolvedValue(oauthResult(gmailHosts));
    await httpDraft();
    await screen.findByText('accounts.google.com', { exact: true });
    fireEvent.click(screen.getByRole('radio', { name: /direct api/i }));
    expect(screen.queryByText('accounts.google.com', { exact: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.createConnector).toHaveBeenCalled());
    expect(vi.mocked(connectorsLib.createConnector).mock.calls[0]![0].capabilities.allowedHosts).toEqual([]);
  });

  it('create mode: a blank form, submitting calls createConnector with a slugged id', async () => {
    renderGeneralForm({ isNew: true });
    const name = await screen.findByLabelText(/service name/i);
    fireEvent.change(name, { target: { value: 'Stripe Billing' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.createConnector).toHaveBeenCalled());
    const body = vi.mocked(connectorsLib.createConnector).mock.calls[0]![0];
    expect(body.connectorId).toBe('stripe-billing');
    expect(body.name).toBe('Stripe Billing');
    expect(body).not.toHaveProperty('visibility');
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
  });

  it('create mode: a name-less submit never creates a connector', async () => {
    renderGeneralForm({ isNew: true });
    const form = (await screen.findByLabelText(/service name/i)).closest('form')!;
    fireEvent.submit(form);
    await Promise.resolve();
    expect(connectorsLib.createConnector).not.toHaveBeenCalled();
  });

  it('edit mode: prefills from the full connector and patches on save', async () => {
    renderGeneralForm({ isNew: false, connector: FULL });
    const name = await screen.findByLabelText(/service name/i);
    await waitFor(() => expect(name).toHaveValue('Google Drive'));
    // Nothing changed, nothing to save: the bar shows once something has.
    expect(screen.queryByRole('button', { name: /^save$/i })).toBeNull();
    fireEvent.change(screen.getByLabelText(/^description$/i), { target: { value: 'Drive files and folders.' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() =>
      // The admin variant writes via the /admin/connectors route base (TASK-129).
      expect(connectorsLib.patchConnector).toHaveBeenCalledWith(
        'gdrive',
        expect.objectContaining({ connectorId: 'gdrive', name: 'Google Drive' }),
        '/admin/connectors',
      ),
    );
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
  });

  // --- mechanism-first picker ---------------------------------------------

  it('leads with the segmented mechanism picker (no Advanced disclosure)', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    // All three mechanism options are present up-front.
    expect(screen.getByRole('radio', { name: /mcp server/i })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /direct api/i })).toBeInTheDocument();
    expect(
      screen.getByRole('radio', { name: /command-line tool/i }),
    ).toBeInTheDocument();
    // The Advanced disclosure is gone.
    expect(
      screen.queryByRole('button', { name: /advanced — how it connects/i }),
    ).toBeNull();
  });

  it('MCP is the default mechanism and shows the server URL (no transport, command or args)', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    expect(screen.getByLabelText(/^url$/i)).toBeInTheDocument();
    // Local (stdio) servers are gone: there is nothing to pick or type for one.
    expect(screen.queryByLabelText(/transport/i)).toBeNull();
    expect(screen.queryByLabelText(/^command$/i)).toBeNull();
    expect(screen.queryByLabelText(/^args/i)).toBeNull();
    // No package picker in MCP mode.
    expect(screen.queryByLabelText(/package name/i)).toBeNull();
  });

  it('Direct API hides the server URL + package picker', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    fireEvent.click(screen.getByRole('radio', { name: /direct api/i }));
    expect(screen.queryByLabelText(/^url$/i)).toBeNull();
    expect(screen.queryByLabelText(/package name/i)).toBeNull();
    expect(screen.getByLabelText(/allowed hosts/i)).toBeInTheDocument();
  });

  it('lets an HTTP MCP connector save the hosts needed for Google OAuth', async () => {
    renderGeneralForm({ isNew: true });
    fireEvent.change(await screen.findByLabelText(/service name/i), { target: { value: 'Gmail' } });
    fireEvent.change(screen.getByLabelText(/^url$/i), { target: { value: 'https://gmailmcp.googleapis.com/mcp/v1' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /^save$/i })).toBeEnabled());
    fireEvent.change(screen.getByLabelText(/allowed hosts/i), {
      target: { value: 'accounts.google.com, oauth2.googleapis.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.createConnector).toHaveBeenCalled());
    const caps = vi.mocked(connectorsLib.createConnector).mock.calls[0]![0].capabilities;
    expect(caps.allowedHosts).toEqual(expect.arrayContaining([
      'gmailmcp.googleapis.com', 'accounts.google.com', 'oauth2.googleapis.com',
    ]));
  });

  it('Command-line tool shows the npm/pypi package picker and submits packages', async () => {
    renderGeneralForm({ isNew: true });
    const name = await screen.findByLabelText(/service name/i);
    fireEvent.change(name, { target: { value: 'My CLI' } });
    fireEvent.click(screen.getByRole('radio', { name: /command-line tool/i }));
    const pkg = screen.getByLabelText(/package name/i);
    expect(pkg).toBeInTheDocument();
    fireEvent.change(pkg, { target: { value: '@org/cli' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.createConnector).toHaveBeenCalled());
    const body = vi.mocked(connectorsLib.createConnector).mock.calls[0]![0];
    expect(body.capabilities.packages).toEqual({ npm: ['@org/cli'], pypi: [] });
    expect(body.capabilities.mcpServers).toEqual([]);
  });

  // --- structured credential slot rows ------------------------------------

  it('credential slots are structured rows (Label + Machine name only — no share-by-service field)', async () => {
    renderGeneralForm({ isNew: true });
    const name = await screen.findByLabelText(/service name/i);
    fireEvent.change(name, { target: { value: 'OAuth Svc' } });
    fireEvent.click(screen.getByRole('radio', { name: /direct api/i }));
    // Add a slot row and fill its structured fields.
    fireEvent.click(screen.getByRole('button', { name: /add (key|secret)/i }));
    fireEvent.change(screen.getByLabelText(/machine name/i), {
      target: { value: 'API_KEY' },
    });
    fireEvent.change(screen.getByLabelText(/label \(what it is\)/i), {
      target: { value: 'Secret API key' },
    });
    // The share-by-service field is GONE — each connector owns its own key.
    expect(screen.queryByLabelText(/share key by service/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.createConnector).toHaveBeenCalled());
    const body = vi.mocked(connectorsLib.createConnector).mock.calls[0]![0];
    expect(body.capabilities.credentials).toEqual([
      { slot: 'API_KEY', kind: 'api-key', description: 'Secret API key' },
    ]);
  });

  it('edit mode prefills the structured slot row from the loaded connector', async () => {
    renderGeneralForm({ isNew: false, connector: FULL });
    await screen.findByLabelText(/service name/i);
    await waitFor(() =>
      expect(screen.getByLabelText(/machine name/i)).toHaveValue('token'),
    );
  });

  // --- admin vs user variant ----------------------------------------------

  it('admin variant has no Sharing control and no default-on control', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    expect(screen.queryByText(/^Sharing$/i)).toBeNull();
    expect(screen.queryByText(/default-on/i)).toBeNull();
  });

  it('creates a new connector with no visibility in the body', async () => {
    renderGeneralForm({ isNew: true });
    const name = await screen.findByLabelText(/service name/i);
    fireEvent.change(name, { target: { value: 'My Private' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.createConnector).toHaveBeenCalled());
    const body = vi.mocked(connectorsLib.createConnector).mock.calls[0]![0];
    expect(body).not.toHaveProperty('visibility');
    expect(body).not.toHaveProperty('defaultAttached');
  });

  // Slice 2a: the /settings/connectors write routes are gone.
  it('creates through the /admin/connectors route base', async () => {
    renderGeneralForm({ isNew: true });
    const name = await screen.findByLabelText(/service name/i);
    fireEvent.change(name, { target: { value: 'My Private' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.createConnector).toHaveBeenCalled());
    const base = vi.mocked(connectorsLib.createConnector).mock.calls[0]![1];
    expect(base).toBe('/admin/connectors');
  });

  // --- services section (TASK-154 — service bundle) -----------------------

  const PINNED = 'docker.io/library/postgres@sha256:' + 'a'.repeat(64);

  it('renders a Services (service bundle) section with a compose paste box', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    // The section title (an exact "Services" text node) + paste box + translate.
    expect(
      screen.getByText((_, el) => el?.textContent === 'Services'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/paste a docker-compose/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /add services from this file/i }),
    ).toBeInTheDocument();
  });

  it('pasting a compose with a host mount shows the "we removed these" drop notice', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    const paste = screen.getByLabelText(/paste a docker-compose/i);
    fireEvent.change(paste, {
      target: {
        value: `services:\n  db:\n    image: ${PINNED}\n    privileged: true\n    volumes:\n      - /var/run/docker.sock:/var/run/docker.sock\n`,
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /add services from this file/i }));
    await waitFor(() =>
      expect(screen.getByText(/we removed a few things/i)).toBeInTheDocument(),
    );
    expect(screen.getByText(/can.?t cross into the sandbox/i)).toBeInTheDocument();
    // The dropped field names appear in the notice list (also echoed in the
    // paste box, hence getAllByText — at least one is the drop-list <li>).
    expect(screen.getAllByText(/privileged/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/volumes/).length).toBeGreaterThan(0);
  });

  it('pasting a postgres compose shows what we added', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    fireEvent.change(screen.getByLabelText(/paste a docker-compose/i), {
      target: { value: `services:\n  db:\n    image: ${PINNED}\n    ports: ["5432:5432"]\n` },
    });
    fireEvent.click(screen.getByRole('button', { name: /add services from this file/i }));
    const title = await screen.findByText(/we added what these services need/i);
    // The service inputs echo the same paths, so look inside the notice only.
    const notice = within(title.parentElement!);
    expect(notice.getByText('/var/run/postgresql')).toBeInTheDocument();
    expect(notice.getByText('PGDATA=/var/lib/postgresql/data/pgdata')).toBeInTheDocument();
  });

  it('a compose with no known image shows no added notice', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    fireEvent.change(screen.getByLabelText(/paste a docker-compose/i), {
      target: {
        value: `services:\n  x:\n    image: docker.io/library/unknown@sha256:${'d'.repeat(64)}\n`,
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /add services from this file/i }));
    await waitFor(() =>
      expect(screen.getAllByDisplayValue(/unknown@sha256:/).length).toBeGreaterThan(0),
    );
    expect(screen.queryByText(/we added what these/i)).toBeNull();
  });

  async function paste(yaml: string) {
    fireEvent.change(screen.getByLabelText(/paste a docker-compose/i), {
      target: { value: yaml },
    });
    fireEvent.click(screen.getByRole('button', { name: /add services from this file/i }));
  }

  // A volume below PGDATA: the importer can't set Postgres up, and says why.
  const WAL_COMPOSE = `services:\n  db:\n    image: ${PINNED}\n    volumes:\n      - wal:/var/lib/postgresql/data/pgdata/pg_wal\n`;

  it('a postgres whose only fix is a bare pg_isready still shows what we added', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    await paste(
      [
        'services:',
        '  db:',
        `    image: ${PINNED}`,
        '    environment:',
        '      PGDATA: /var/lib/postgresql/data/pgdata',
        '    volumes:',
        '      - pgdata:/var/lib/postgresql/data',
        '      - run:/var/run/postgresql',
        '    healthcheck:',
        '      test: ["CMD", "pg_isready"]',
        '',
      ].join('\n'),
    );
    const title = await screen.findByText(/we added what these services need/i);
    const notice = within(title.parentElement!);
    expect(notice.getByText(/-U postgres/)).toBeInTheDocument();
    // Only the health check changed: no folder or PGDATA lines.
    expect(notice.queryByText('/var/run/postgresql')).toBeNull();
    expect(notice.queryByText('/var/lib/postgresql/data')).toBeNull();
    expect(notice.queryByText(/^PGDATA=/)).toBeNull();
  });

  it('a volume inside the data folder shows why the service may not start', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    await paste(WAL_COMPOSE);
    const title = await screen.findByText(/a few services may not start/i);
    const notice = within(title.parentElement!);
    expect(notice.getByText('db')).toBeInTheDocument();
    expect(notice.getByText(/can't set up its data folder/i)).toBeInTheDocument();
    expect(screen.queryByText(/we added what/i)).toBeNull();
  });

  it('a paste that fails clears the may-not-start notice', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    await paste(WAL_COMPOSE);
    await screen.findByText(/a few services may not start/i);
    await paste('- not a mapping');
    await screen.findByText(/couldn.?t read that as a compose file/i);
    expect(screen.queryByText(/a few services may not start/i)).toBeNull();
  });

  it('a clean paste clears the may-not-start notice', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    await paste(WAL_COMPOSE);
    await screen.findByText(/a few services may not start/i);
    await paste(`services:\n  db:\n    image: ${PINNED}\n`);
    await screen.findByText(/we added what these services need/i);
    expect(screen.queryByText(/a few services may not start/i)).toBeNull();
  });

  const FLAG = /this image needs an exact version/i;

  // One pasted service, pinned; resolves to its image field.
  async function pastePinnedService() {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    fireEvent.change(screen.getByLabelText(/paste a docker-compose/i), {
      target: { value: `services:\n  db:\n    image: ${PINNED}\n` },
    });
    fireEvent.click(screen.getByRole('button', { name: /add services from this file/i }));
    return screen.findByLabelText(/image \(exact version\)/i);
  }

  it('flags an image that is not pinned, and not a pinned one pasted with spaces', async () => {
    const field = await pastePinnedService();
    expect(screen.queryByText(FLAG)).toBeNull();
    fireEvent.change(field, { target: { value: 'postgres:16' } });
    expect(screen.getByText(FLAG)).toBeInTheDocument();
    fireEvent.change(field, { target: { value: `  ${PINNED}  ` } });
    expect(screen.queryByText(FLAG)).toBeNull();
  });

  it('checks a long, almost-pinned image without freezing the form', async () => {
    const field = await pastePinnedService();
    // main: ~6.8 s per render on this 64 KiB value
    const LONG = ('@sha256:' + '0'.repeat(63)).repeat(910);
    const t0 = performance.now();
    fireEvent.change(field, { target: { value: LONG } });
    expect(screen.getByText(FLAG)).toBeInTheDocument();
    expect(performance.now() - t0).toBeLessThan(3000);
  });

  it('an un-pinned image is pinned for you and shown as locked', async () => {
    const pin = vi.spyOn(connectorsLib, 'pinImages').mockResolvedValue([
      { image: 'redis:7', pinned: `redis@sha256:${'c'.repeat(64)}` },
    ]);
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    fireEvent.change(screen.getByLabelText(/paste a docker-compose/i), {
      target: { value: `services:\n  cache:\n    image: redis:7\n` },
    });
    fireEvent.click(screen.getByRole('button', { name: /add services from this file/i }));
    await waitFor(() =>
      expect(screen.getByText(/we locked these to exact versions/i)).toBeInTheDocument(),
    );
    expect(pin).toHaveBeenCalledWith(['redis:7']);
    expect(screen.getByDisplayValue(`redis@sha256:${'c'.repeat(64)}`)).toBeInTheDocument();
  });

  it('a failed pin shows its error and blocks saving', async () => {
    vi.spyOn(connectorsLib, 'pinImages').mockResolvedValue([
      { image: 'redis:7', error: 'image not found' },
    ]);
    const create = vi.spyOn(connectorsLib, 'createConnector');
    renderGeneralForm({ isNew: true });
    fireEvent.change(await screen.findByLabelText(/service name/i), { target: { value: 'Cache' } });
    fireEvent.change(screen.getByLabelText(/paste a docker-compose/i), {
      target: { value: `services:\n  cache:\n    image: redis:7\n` },
    });
    fireEvent.click(screen.getByRole('button', { name: /add services from this file/i }));
    await waitFor(() => expect(screen.getByText(/image not found/i)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() =>
      expect(screen.getAllByText(/still need to look up the exact version/i).length).toBeGreaterThan(0),
    );
    expect(create).not.toHaveBeenCalled();
  });

  const TWO_PROFILES = `services:\n  a:\n    image: ${PINNED}\n    profiles: [one]\n  b:\n    image: ${PINNED}\n    profiles: [two]\n`;

  async function openAndPaste(yaml: string) {
    renderGeneralForm({ isNew: true });
    fireEvent.change(await screen.findByLabelText(/service name/i), { target: { value: 'Mine' } });
    fireEvent.change(screen.getByLabelText(/paste a docker-compose/i), { target: { value: yaml } });
    fireEvent.click(screen.getByRole('button', { name: /add services from this file/i }));
  }

  /** The group picker's trigger. A pick opens it, then clicks the group (a pick, never a highlight, re-reads the file). */
  const groupPicker = () =>
    screen.getByRole('combobox', { name: 'Which set of services should we bring in?' });
  async function pickGroup(name: string | RegExp) {
    fireEvent.click(groupPicker());
    const listbox = await screen.findByRole('listbox');
    fireEvent.click(within(listbox).getByRole('option', { name }));
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(groupPicker()).toHaveTextContent(name);
  }

  it('arrowing through the group picker re-reads nothing and keeps edits; only a pick re-reads the file, once', async () => {
    const pin = vi.spyOn(connectorsLib, 'pinImages').mockImplementation(async (images) =>
      images.map((image) => ({ image, pinned: `${image.split(':')[0]}@sha256:${'a'.repeat(64)}` })),
    );
    await openAndPaste(`services:\n  a:\n    image: redis:7\n    profiles: [one]\n  b:\n    image: postgres:16\n    profiles: [two]\n  c:\n    image: ${PINNED}\n`);
    // Ungrouped "c" comes in first; then group "one" adds "a".
    await screen.findByDisplayValue(PINNED);
    await pickGroup('one');
    await screen.findByDisplayValue(`redis@sha256:${'a'.repeat(64)}`);
    const pinsBefore = pin.mock.calls.length;
    // An edit to an imported row: the next re-read would replace it.
    fireEvent.change(screen.getByDisplayValue('a'), { target: { value: 'cache' } });
    // A native select commits on ArrowDown while closed (Chrome/Edge on Windows/Linux, Firefox): it would re-read the
    // file for group "two", wiping the edit and pinning again, with no way back.
    const trigger = groupPicker();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.click(trigger);
    const listbox = await screen.findByRole('listbox');
    const search = screen.getByRole('combobox', { name: 'Search groups' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(listbox).not.toBeInTheDocument();
    expect(pin.mock.calls.length).toBe(pinsBefore);
    expect(screen.getByDisplayValue('cache')).toBeInTheDocument();
    expect(groupPicker()).toHaveTextContent('one');
    // Picking the group already chosen changes nothing either.
    await pickGroup('one');
    expect(pin.mock.calls.length).toBe(pinsBefore);
    expect(screen.getByDisplayValue('cache')).toBeInTheDocument();
    // A real pick re-reads the file exactly once.
    await pickGroup('two');
    await waitFor(() => expect(pin.mock.calls.length).toBe(pinsBefore + 1));
    expect(pin.mock.calls.at(-1)![0]).toEqual(['postgres:16']);
    expect(screen.queryByDisplayValue('cache')).toBeNull();
    await screen.findByDisplayValue(`postgres@sha256:${'a'.repeat(64)}`);
  });

  it('an edit made while a pin is in flight survives the pin result', async () => {
    let finish!: (r: Array<{ image: string; pinned: string }>) => void;
    vi.spyOn(connectorsLib, 'pinImages').mockReturnValue(
      new Promise((res) => {
        finish = res;
      }),
    );
    await openAndPaste(`services:\n  cache:\n    image: redis:7\n`);
    await screen.findByText(/looking up exact versions/i);
    fireEvent.change(screen.getByLabelText(/service name/i), { target: { value: 'Edited name' } });
    await act(async () => {
      finish([{ image: 'redis:7', pinned: `redis@sha256:${'d'.repeat(64)}` }]);
    });
    await screen.findByDisplayValue(`redis@sha256:${'d'.repeat(64)}`);
    expect(screen.getByLabelText(/service name/i)).toHaveValue('Edited name');
  });

  it('a stale pin result after a newer profile pick is ignored', async () => {
    const yaml = `services:\n  a:\n    image: redis:7\n    profiles: [one]\n  b:\n    image: redis:6\n    profiles: [two]\n  c:\n    image: ${PINNED}\n    profiles: [one, two]\n`;
    const pending: Array<(r: Array<{ image: string; pinned: string }>) => void> = [];
    vi.spyOn(connectorsLib, 'pinImages').mockImplementation(
      () => new Promise((res) => pending.push(res)),
    );
    await openAndPaste(yaml);
    // Both profiles exist, none auto-picked: choose "one", then "two".
    await screen.findByText(/pick a group to bring in services/i);
    await pickGroup('one');
    await waitFor(() => expect(pending).toHaveLength(1));
    await pickGroup('two');
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => {
      pending[1]!([{ image: 'redis:6', pinned: `redis@sha256:${'6'.repeat(64)}` }]);
    });
    await act(async () => {
      pending[0]!([{ image: 'redis:7', pinned: `redis@sha256:${'7'.repeat(64)}` }]);
    });
    expect(screen.getByDisplayValue(`redis@sha256:${'6'.repeat(64)}`)).toBeInTheDocument();
    expect(screen.queryByDisplayValue(`redis@sha256:${'7'.repeat(64)}`)).toBeNull();
  });

  it('when every service has a profile and none is picked, says so and blocks Save', async () => {
    const create = vi.spyOn(connectorsLib, 'createConnector');
    await openAndPaste(TWO_PROFILES);
    await screen.findByText(/pick a group to bring in services/i);
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() =>
      expect(screen.getAllByText(/no services came in from your file/i).length).toBeGreaterThan(0),
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('a file with exactly one profile selects it automatically', async () => {
    await openAndPaste(`services:\n  a:\n    image: ${PINNED}\n    profiles: [only]\n`);
    await screen.findByDisplayValue(PINNED);
    expect(screen.queryByText(/pick a group to bring in services/i)).toBeNull();
  });

  // ---- Final review A8 ----------------------------------------------------

  it('A8a: picking "Services that aren’t in a group" on a one-group file sticks (auto-pick is for a fresh paste only)', async () => {
    const OTHER = `postgres@sha256:${'e'.repeat(64)}`;
    await openAndPaste(`services:\n  a:\n    image: ${PINNED}\n    profiles: [only]\n  b:\n    image: ${OTHER}\n`);
    await screen.findByDisplayValue(PINNED); // auto-picked "only": a and b
    expect(groupPicker()).toHaveTextContent('only');
    await pickGroup(/services that aren.t in a group/i);
    await waitFor(() => expect(screen.queryByDisplayValue(PINNED)).toBeNull());
    expect(screen.getByDisplayValue(OTHER)).toBeInTheDocument();
  });

  it('A8b: the on-demand switch never overwrites a pin result that landed before it re-rendered', async () => {
    let finish!: (r: Array<{ image: string; pinned: string }>) => void;
    vi.spyOn(connectorsLib, 'pinImages').mockReturnValue(new Promise((res) => { finish = res; }));
    await openAndPaste(`services:\n  cache:\n    image: redis:7\n`);
    await screen.findByText(/looking up exact versions/i);
    const toggle = screen.getByRole('switch', { name: /start only when needed/i });
    await act(async () => {
      finish([{ image: 'redis:7', pinned: `redis@sha256:${'d'.repeat(64)}` }]);
      for (let i = 0; i < 5; i++) await Promise.resolve(); // the pin's update is queued, not rendered
      toggle.click(); // a handler from the render before it
    });
    expect(screen.getByRole('switch', { name: /start only when needed/i })).toBeChecked();
    expect(screen.getByDisplayValue(`redis@sha256:${'d'.repeat(64)}`)).toBeInTheDocument();
  });

  it('A8d: the on-demand switch explains both settings in plain words', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    expect(
      screen.getByText('Off: they start with every sandbox (up to 8). On: they start together, only when the agent asks (up to 16).'),
    ).toBeInTheDocument();
  });

  it('A8e: an import refusal reads plainly, not as a file we could not read', async () => {
    await openAndPaste(`services:\n  a:\n    image: ${PINNED}\n    depends_on: [b]\n  b:\n    image: ${PINNED}\n    depends_on: [a]\n`);
    await screen.findByText(/we can.t import this file: depends_on cycle between a, b/i);
    expect(screen.queryByText(/couldn.?t read that as a compose file/i)).toBeNull();
    expect(screen.queryByText(/refused:/i)).toBeNull();
  });

  it('a pin request that fails with 401 blames the session, not the registry', async () => {
    vi.spyOn(connectorsLib, 'pinImages').mockRejectedValue(
      Object.assign(new Error('pin images: 401'), { status: 401 }),
    );
    await openAndPaste(`services:\n  cache:\n    image: redis:7\n`);
    await screen.findByText(/session expired/i);
    expect(screen.queryByText(/registry/i)).toBeNull();
  });

  it('lists app services to run in the sandbox', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    fireEvent.change(screen.getByLabelText(/paste a docker-compose/i), {
      target: {
        value: `services:\n  app:\n    image: ${PINNED}\n    volumes:\n      - ./src:/app\n`,
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /add services from this file/i }));
    await waitFor(() =>
      expect(screen.getByText(/skipped: app/i)).toBeInTheDocument(),
    );
  });

  it('a malformed compose paste shows an error, not a crash', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    const paste = screen.getByLabelText(/paste a docker-compose/i);
    fireEvent.change(paste, { target: { value: '- not a mapping' } });
    fireEvent.click(screen.getByRole('button', { name: /add services from this file/i }));
    await waitFor(() =>
      expect(
        screen.getByText(/couldn.?t read that as a compose file/i),
      ).toBeInTheDocument(),
    );
  });

  it('a translated pinned service submits onto capabilities.services', async () => {
    renderGeneralForm({ isNew: true });
    const name = await screen.findByLabelText(/service name/i);
    fireEvent.change(name, { target: { value: 'PG bundle' } });
    const paste = screen.getByLabelText(/paste a docker-compose/i);
    fireEvent.change(paste, {
      target: {
        value: `services:\n  db:\n    image: ${PINNED}\n    ports: ["5432:5432"]\n`,
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /add services from this file/i }));
    await waitFor(() => expect(screen.getByDisplayValue(PINNED)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.createConnector).toHaveBeenCalled());
    const body = vi.mocked(connectorsLib.createConnector).mock.calls[0]![0];
    expect(body.capabilities.services).toEqual([
      expect.objectContaining({
        name: 'db',
        image: PINNED,
        ports: [5432],
        env: { PGDATA: '/var/lib/postgresql/data/pgdata' },
        writablePaths: ['/var/lib/postgresql/data', '/var/run/postgresql', '/tmp'],
      }),
    ]);
  });

  it('a starter-example chip drops its proven descriptor onto capabilities.services (TASK-159)', async () => {
    renderGeneralForm({ isNew: true });
    const name = await screen.findByLabelText(/service name/i);
    fireEvent.change(name, { target: { value: 'Mongo bundle' } });
    // One click on the MongoDB example chip fills a service row with the proven
    // digest-pinned image + writable paths — no half-wired dead constant.
    fireEvent.click(screen.getByRole('button', { name: /^MongoDB$/ }));
    const mongoImage =
      'docker.io/library/mongo@sha256:4b5bf3c2bb7516164f6dcb44acce4fdcb428abfe5771a1128304a0f34ab9ff7c';
    await waitFor(() =>
      expect(screen.getByDisplayValue(mongoImage)).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.createConnector).toHaveBeenCalled());
    const body = vi.mocked(connectorsLib.createConnector).mock.calls[0]![0];
    expect(body.capabilities.services).toEqual([
      {
        name: 'mongo',
        image: mongoImage,
        ports: [27017],
        env: {},
        writablePaths: ['/data/db', '/tmp'],
      },
    ]);
  });

  it('edit mode prefills declared services from the loaded connector', async () => {
    renderGeneralForm({
      isNew: false,
      connector: {
        ...FULL,
        capabilities: {
          ...FULL.capabilities,
          services: [
            { name: 'db', image: PINNED, ports: [5432], env: {}, writablePaths: [] },
          ],
        },
      },
    });
    await screen.findByLabelText(/service name/i);
    await waitFor(() =>
      expect(screen.getByDisplayValue(PINNED)).toBeInTheDocument(),
    );
  });

  it('surfaces a friendly save error when the server rejects', async () => {
    vi.spyOn(connectorsLib, 'createConnector').mockRejectedValue(
      new Error('connector id taken'),
    );
    renderGeneralForm({ isNew: true });
    const name = await screen.findByLabelText(/service name/i);
    fireEvent.change(name, { target: { value: 'Dup' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() =>
      expect(screen.getByText(/couldn't save this connector/i)).toBeInTheDocument(),
    );
  });

  it('shows the server’s reason when a credential name is reserved, not "try again" (TASK-894)', async () => {
    // The server refuses a slot named like GIT_TOKEN or NODE_OPTIONS with a
    // message written for a person. Saving again can never work, so "Please
    // try again" would be a dead end: the editor must say what to change.
    const reason = `"GIT_TOKEN"${RESERVED_CREDENTIAL_NAME_REFUSAL_ENDING}`;
    vi.spyOn(connectorsLib, 'createConnector').mockRejectedValue(new Error(reason));
    renderGeneralForm({ isNew: true });
    const name = await screen.findByLabelText(/service name/i);
    fireEvent.change(name, { target: { value: 'Git' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.queryByText(/couldn't save this connector/i)).not.toBeInTheDocument();
  });

  // --- oauth credential slot rows (Task 14) --------------------------------

  it('switching a slot row to kind "oauth" shows server select + scopes and hides api-key fields; Advanced fields are hidden until opened', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);

    // Add a slot row (starts as api-key).
    fireEvent.click(screen.getByRole('button', { name: /add (key|secret)/i }));
    // The api-key fields are visible.
    expect(screen.getByLabelText(/label \(what it is\)/i)).toBeInTheDocument();
    // The oauth fields are NOT visible yet.
    expect(screen.queryByLabelText(/scopes/i)).toBeNull();

    // Switch the row to oauth kind.
    fireEvent.click(screen.getByRole('radio', { name: /^oauth$/i }));

    // Scopes input should now be present.
    await waitFor(() =>
      expect(screen.getByLabelText(/scopes/i)).toBeInTheDocument(),
    );
    // The api-key description field should no longer be present.
    expect(screen.queryByLabelText(/label \(what it is\)/i)).toBeNull();

    // The Advanced section (clientId + client secret) is hidden until the trigger is clicked.
    expect(screen.queryByLabelText(/client id/i)).toBeNull();
    expect(screen.queryByLabelText(/client secret/i)).toBeNull();

    // Click the Advanced trigger.
    fireEvent.click(
      screen.getByRole('button', { name: /advanced — custom oauth client/i }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText(/client id/i)).toBeInTheDocument(),
    );
    expect(screen.getByLabelText(/client secret/i)).toBeInTheDocument();
  });

  it('authoring an oauth slot (server + scopes) produces the correct capabilities.credentials entry', async () => {
    // A connector with an http MCP server, so the
    // server select has an option to pick.
    const OAUTH_FULL: Connector = {
      ...FULL,
      capabilities: {
        ...connectorsLib.emptyCapabilities(),
        mcpServers: [
          {
            name: 'gdrive',
            transport: 'http',
            url: 'https://gdrive.example.com/mcp',
            allowedHosts: [],
            credentials: [],
          },
        ],
      },
    };
    renderGeneralForm({ isNew: false, connector: OAUTH_FULL });
    const nameInput = await screen.findByLabelText(/service name/i);
    await waitFor(() => expect(nameInput).toHaveValue('Google Drive'));

    // Add a slot and switch it to oauth.
    fireEvent.click(screen.getByRole('button', { name: /add (key|secret)/i }));
    fireEvent.click(screen.getByRole('radio', { name: /^oauth$/i }));

    // Fill the machine name.
    await waitFor(() => expect(screen.getByLabelText(/scopes/i)).toBeInTheDocument());
    // machine name input — after switching to oauth kind the first input in
    // the row is the machine name field.
    const machineNameInputs = screen.getAllByLabelText(/machine name/i);
    fireEvent.change(machineNameInputs[machineNameInputs.length - 1]!, {
      target: { value: 'GDRIVE_OAUTH' },
    });

    // Pick the server from the select (it shows "Pick a server" until then).
    const server = screen.getByRole('combobox', { name: /mcp server/i });
    expect(server).toHaveDisplayValue('Pick a server');
    expect(within(server).getByRole('option', { name: 'gdrive' })).toBeInTheDocument();
    fireEvent.change(server, { target: { value: 'gdrive' } });
    expect(server).toHaveDisplayValue('gdrive');

    // Fill scopes.
    fireEvent.change(screen.getByLabelText(/scopes/i), {
      target: { value: 'read' },
    });

    await waitFor(() => expect(screen.getByRole('button', { name: /^save$/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.patchConnector).toHaveBeenCalled());
    const body = vi.mocked(connectorsLib.patchConnector).mock.calls[0]![1];
    const creds = body.capabilities!.credentials;
    const oauthSlot = creds.find(
      (s: { kind: string }) => s.kind === 'oauth',
    );
    expect(oauthSlot).toBeDefined();
    expect(oauthSlot).toMatchObject({
      kind: 'oauth',
      server: 'gdrive',
      scopes: ['read'],
    });
    // No raw secret on the connector body.
    expect(JSON.stringify(body)).not.toContain('client_secret');
  });

  it('entering a client_secret in Advanced calls setDestinationCredential and sets clientSecretRef; raw secret is absent from connector body', async () => {
    renderGeneralForm({ isNew: true });
    const nameInput = await screen.findByLabelText(/service name/i);
    fireEvent.change(nameInput, { target: { value: 'My OAuth Svc' } });

    // Add a slot and switch to oauth.
    fireEvent.click(screen.getByRole('button', { name: /add (key|secret)/i }));
    fireEvent.click(screen.getByRole('radio', { name: /^oauth$/i }));
    await waitFor(() => expect(screen.getByLabelText(/scopes/i)).toBeInTheDocument());

    // Fill machine name.
    const machineNameInputs = screen.getAllByLabelText(/machine name/i);
    fireEvent.change(machineNameInputs[machineNameInputs.length - 1]!, {
      target: { value: 'MY_OAUTH' },
    });

    // Pick a server from the select so the oauth slot is not dropped (rowsToSlots
    // drops an oauth row where server is empty).
    const server2 = screen.getByRole('combobox', { name: /mcp server/i });
    // The derived server name from the connector name "My OAuth Svc".
    expect(within(server2).getByRole('option', { name: 'my-oauth-svc' })).toBeInTheDocument();
    fireEvent.change(server2, { target: { value: 'my-oauth-svc' } });
    expect(server2).toHaveDisplayValue('my-oauth-svc');

    // Open Advanced and fill the client_secret.
    fireEvent.click(
      screen.getByRole('button', { name: /advanced — custom oauth client/i }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText(/client secret/i)).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText(/client secret/i), {
      target: { value: 'super-secret-value' },
    });

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.createConnector).toHaveBeenCalled());

    // setDestinationCredential was called with the right destination + scope.
    expect(credentialsLib.setDestinationCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: {
          kind: 'account',
          service: 'my-oauth-svc',
          slot: 'OAUTH_CLIENT_SECRET', // TASK-762 — the route's SCREAMING_SNAKE slot grammar
        },
        // TASK-797 — a shared connector an admin writes keeps its secret at the
        // workspace (global), so people other than the admin can sign in.
        scope: { scope: 'global', ownerId: null },
        payload: 'super-secret-value',
      }),
    );

    // The connector body carries the ref, NOT the raw secret.
    const body = vi.mocked(connectorsLib.createConnector).mock.calls[0]![0];
    const creds2 = body.capabilities!.credentials;
    const oauthSlot = creds2.find(
      (s: { kind: string }) => s.kind === 'oauth',
    ) as ConnectorOAuthSlot | undefined;
    expect(oauthSlot).toBeDefined();
    expect(oauthSlot!.clientSecretRef).toBe(
      'account:my-oauth-svc:OAUTH_CLIENT_SECRET',
    );
    // The raw secret must NOT appear anywhere in the connector body.
    expect(JSON.stringify(body)).not.toContain('super-secret-value');
  });
});

// TASK-700 — the launch disclosure (TASK-328) on the authoring form. Defining a
// connector that takes a key is where the access is set up, so the form says what
// a key added for it will hand the assistant. It appears with the FIRST key row
// (a connector that needs no key hands over nothing to disclose) and goes when the
// last row does.
describe('GeneralConnectorForm — access disclosure (TASK-700)', () => {
  const NOTICE = 'connector-access-notice';

  beforeEach(() => {
    vi.spyOn(connectorsLib, 'getConnector').mockResolvedValue(FULL);
    vi.spyOn(connectorsLib, 'createConnector').mockResolvedValue(FULL);
    vi.spyOn(connectorsLib, 'patchConnector').mockResolvedValue(FULL);
    vi.spyOn(credentialsLib, 'setDestinationCredential').mockResolvedValue(undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('editing a connector that takes a key: shows the author notice above the key rows', async () => {
    renderGeneralForm({ isNew: false, connector: FULL });
    // FULL declares one key, loaded asynchronously into the form.
    const keyRow = await screen.findByText('Key 1');
    const notice = screen.getByTestId(NOTICE);
    expect(notice).toHaveTextContent(connectorAccessCopy('author').headline);
    expect(notice).toHaveTextContent(connectorAccessCopy('author').details);
    expect(
      notice.compareDocumentPosition(keyRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getAllByTestId(NOTICE)).toHaveLength(1);
  });

  it('a new connector with no keys yet shows no notice; adding a key brings it, removing the key takes it away', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    expect(screen.getByText(/No keys needed/i)).toBeInTheDocument();
    expect(screen.queryByTestId(NOTICE)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^add (key|secret)$/i }));
    expect(await screen.findByTestId(NOTICE)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /remove key 1/i }));
    await waitFor(() => expect(screen.queryByTestId(NOTICE)).toBeNull());
  });

  it('two key rows still get ONE notice', async () => {
    renderGeneralForm({ isNew: true });
    await screen.findByLabelText(/service name/i);
    const add = screen.getByRole('button', { name: /^add (key|secret)$/i });
    fireEvent.click(add);
    fireEvent.click(add);
    await screen.findByText('Key 2');
    expect(screen.getAllByTestId(NOTICE)).toHaveLength(1);
  });

  it('a notice is not a save error: the destructive alert stays the only role=alert', async () => {
    vi.mocked(connectorsLib.createConnector).mockRejectedValue(new Error('nope'));
    renderGeneralForm({ isNew: true });
    fireEvent.change(await screen.findByLabelText(/service name/i), { target: { value: 'Stripe' } });
    fireEvent.click(screen.getByRole('button', { name: /^add (key|secret)$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await screen.findByText(/couldn't save this connector/i);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByTestId(NOTICE)).toBeInTheDocument();
  });
});
