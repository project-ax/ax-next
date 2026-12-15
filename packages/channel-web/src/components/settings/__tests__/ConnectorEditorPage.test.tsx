/**
 * The connector editor pages (S6b-3c): edit, a request's and a listing's "Set it up", and a new connector, each at its
 * own Settings address. Settings mounts as the app mounts it (the routed shell, history, the leave guard's question);
 * only the data calls are mocked. Pages are checked for what they do, not how they look.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import * as connectorsLib from '@/lib/connectors';
import * as credentialsLib from '@/lib/credentials';
import * as directoryLib from '@/lib/connector-directory';
import * as oauthLib from '@/lib/connectors-oauth';
import { currentPath, readReturnTo } from '@/lib/app-history';
import { knownAppPath } from '@/lib/settings-route';
import { forgetListing } from '@/lib/connector-setup-handoff';
import { forgetDirectoryQuery } from '../ConnectorDirectory';
import { directoryEntry, directoryPage } from '@/lib/__tests__/directory-fixtures';
import type { AuthoredProposal, Connector, ConnectorSummary } from '@/lib/connectors';
import {
  DIRECTORY_PATH,
  DISCARD_TITLE,
  LIST_PATH,
  NEW_GENERAL_PATH,
  editPath,
  openSettingsPage,
} from './connector-pages';

const SUMMARY: ConnectorSummary = {
  id: 'stripe',
  name: 'Stripe',
  description: 'Payments.',
  usageNote: '',
  keyMode: 'personal',
  createdAt: '2026-06-01T00:00:00Z',
  updatedAt: '2026-06-01T00:00:00Z',
};

/** A Direct API connector with an OAuth key row, so the general editor opens it and it has a client secret to type. */
const STRIPE: Connector = {
  ...SUMMARY,
  capabilities: {
    ...connectorsLib.emptyCapabilities(),
    allowedHosts: ['api.stripe.com'],
    credentials: [{ slot: 'STRIPE_OAUTH', kind: 'oauth', server: 'stripe' }],
  },
};

const REQUEST_LINEAR: AuthoredProposal = {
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

const REQUEST_NOTION: AuthoredProposal = {
  ...REQUEST_LINEAR,
  connectorId: 'notion',
  name: 'Notion',
  usageNote: '',
  proposal: {
    allowedHosts: [],
    credentials: [],
    mcpServers: [
      { name: 'notion', transport: 'http', url: 'https://mcp.notion.com/mcp', allowedHosts: [], credentials: [] },
    ],
    packages: { npm: [], pypi: [] },
  },
};

const REQUEST_PATH = '/workspace/settings/connectors/requests/linear/set-up';
const MENU = { button: 0, ctrlKey: false };
const question = () => screen.queryByRole('dialog', { name: DISCARD_TITLE });
const back = () => screen.getByRole('link', { name: 'Back to Connectors' });

async function openAdvanced() {
  fireEvent.click(await screen.findByRole('button', { name: /advanced — custom oauth client/i }));
  return screen.findByLabelText(/client secret/i);
}

beforeEach(() => {
  window.history.replaceState(null, '', '/workspace');
  forgetListing();
  forgetDirectoryQuery();
  vi.spyOn(connectorsLib, 'listConnectors').mockResolvedValue([SUMMARY]);
  vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([]);
  vi.spyOn(connectorsLib, 'getConnector').mockResolvedValue(STRIPE);
  vi.spyOn(connectorsLib, 'createConnector').mockResolvedValue(STRIPE);
  vi.spyOn(connectorsLib, 'patchConnector').mockImplementation(async (id, body) => ({
    ...SUMMARY,
    id,
    name: body.name ?? '',
    capabilities: body.capabilities!,
  }));
  vi.spyOn(directoryLib, 'searchDirectory').mockResolvedValue(directoryPage());
  vi.spyOn(credentialsLib, 'setDestinationCredential').mockResolvedValue(undefined);
  vi.spyOn(oauthLib, 'discoverOAuthHosts').mockResolvedValue({
    hosts: [],
    auth: 'oauth',
    clientRegistration: { cimd: false, dcr: true },
  });
  // The remote form reads AX's OAuth client details on mount; keep it offline.
  vi.spyOn(oauthLib, 'getOAuthClientMetadata').mockRejectedValue(new Error('offline'));
});
afterEach(() => vi.restoreAllMocks());

describe('the connector editor pages', () => {
  it('Edit opens the connector’s page, and back returns to the list', async () => {
    openSettingsPage({ kind: 'settings', tab: 'connectors' });
    await screen.findByText('Stripe');
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Stripe' }), MENU);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Edit Stripe' })).toBeInTheDocument();
    expect(currentPath()).toBe(editPath('stripe'));
    expect(readReturnTo(knownAppPath)).toBe(LIST_PATH);
    expect(screen.getByLabelText(/service name/i)).toHaveValue('Stripe');
    expect(connectorsLib.getConnector).toHaveBeenCalledWith('stripe', '/admin/connectors');

    fireEvent.click(back());
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(await screen.findByText('Stripe')).toBeInTheDocument();
    expect(question()).toBeNull();
  });

  it('a failed connector load shows its error with Try again', async () => {
    vi.mocked(connectorsLib.getConnector)
      .mockRejectedValueOnce(new Error('get connector: 503'))
      .mockResolvedValue(STRIPE);
    openSettingsPage({ kind: 'connector-edit', connectorId: 'stripe' });
    expect(screen.getByRole('heading', { level: 1, name: 'Edit connector' })).toBeInTheDocument();
    expect(
      await screen.findByText('We couldn’t load this connector. Your existing settings are safe.'),
    ).toBeInTheDocument();
    // Nothing to save from: no form, no Save, nothing written.
    expect(screen.queryByLabelText(/service name/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /^save/i })).toBeNull();
    expect(connectorsLib.patchConnector).not.toHaveBeenCalled();
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    fireEvent.click(tryAgain);
    expect(await screen.findByLabelText(/service name/i)).toHaveValue('Stripe');
    expect(screen.getByRole('heading', { level: 1, name: 'Edit Stripe' })).toBeInTheDocument();
    // The loaded form opens on its own EditorPage, whose title takes focus on mount. (The fix for a Try again that
    // fails again, S6-walk, is pinned by the next test.)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Edit Stripe' })));
  });

  it('Try again that fails again keeps focus on the page, never <body> (S6-walk)', async () => {
    vi.mocked(connectorsLib.getConnector).mockRejectedValue(new Error('get connector: 404'));
    openSettingsPage({ kind: 'connector-edit', connectorId: 'missing' });
    const message = 'We couldn’t load this connector. Your existing settings are safe.';
    await screen.findByText(message);
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    fireEvent.click(tryAgain);
    await waitFor(() => expect(connectorsLib.getConnector).toHaveBeenCalledTimes(2));
    await screen.findByText(message);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Edit connector' })));
  });

  it.each(['api', 'cli'] as const)(
    'an edit reads the %s connector once, opens the general editor and saves its full record',
    async (mechanism) => {
      // A failed full fetch must never fall back to saving a summary; a redundant one must not leave Save on one.
      const connector: Connector = {
        ...SUMMARY,
        capabilities: {
          ...connectorsLib.emptyCapabilities(),
          allowedHosts: ['api.stripe.com'],
          packages: { npm: mechanism === 'cli' ? ['example-cli'] : [], pypi: [] },
        },
      };
      vi.mocked(connectorsLib.getConnector).mockResolvedValue(connector);
      openSettingsPage({ kind: 'connector-edit', connectorId: 'stripe' });
      fireEvent.change(await screen.findByLabelText(/^description$/i), { target: { value: 'Card payments.' } });
      expect(screen.queryByLabelText('Server URL')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(connectorsLib.patchConnector).toHaveBeenCalled());
      expect(vi.mocked(connectorsLib.patchConnector).mock.calls[0]![1].capabilities).toMatchObject({
        mcpServers: [],
        packages: connector.capabilities.packages,
      });
      expect(connectorsLib.getConnector).toHaveBeenCalledTimes(1);
    },
  );

  it('an edit opens the remote form for a connector with MCP servers, several included', async () => {
    vi.mocked(connectorsLib.getConnector).mockResolvedValue({
      ...SUMMARY,
      capabilities: {
        ...connectorsLib.emptyCapabilities(),
        mcpServers: [
          { name: 'remote', transport: 'http', url: 'https://mcp.example.com/a', allowedHosts: [], credentials: [] },
          { name: 'second', transport: 'http', url: 'https://mcp.example.com/b', allowedHosts: [], credentials: [] },
        ],
      },
    });
    openSettingsPage({ kind: 'connector-edit', connectorId: 'stripe' });
    expect(await screen.findByLabelText('Server URL')).toHaveValue('https://mcp.example.com/a');
    expect(screen.queryByLabelText(/service name/i)).toBeNull();
  });

  it('a request’s Set it up opens the prefilled general editor', async () => {
    vi.mocked(connectorsLib.listAuthoredProposals).mockResolvedValue([REQUEST_LINEAR]);
    openSettingsPage({ kind: 'settings', tab: 'connectors' });
    const row = await screen.findByTestId('connector-request-linear');
    fireEvent.click(within(row).getByRole('button', { name: 'Set it up' }));

    // The page reads the request (a pasted link has nothing else), then opens the editor.
    expect(await screen.findByLabelText(/service name/i)).toHaveValue('Linear');
    expect(screen.getByRole('heading', { level: 1, name: 'New connector' })).toBeInTheDocument();
    expect(currentPath()).toBe(REQUEST_PATH);
    expect(readReturnTo(knownAppPath)).toBe(LIST_PATH);
    expect(screen.getByLabelText(/how to use it/i)).toHaveValue('Drive the Linear CLI');
    expect(screen.getByLabelText(/allowed hosts/i)).toHaveValue('api.linear.app');
  });

  it('a request’s Set it up opens the remote form when it names a server', async () => {
    vi.mocked(connectorsLib.listAuthoredProposals).mockResolvedValue([REQUEST_NOTION]);
    openSettingsPage({ kind: 'settings', tab: 'connectors' });
    const row = await screen.findByTestId('connector-request-notion');
    fireEvent.click(within(row).getByRole('button', { name: 'Set it up' }));
    expect(await screen.findByLabelText('Server URL')).toHaveValue('https://mcp.notion.com/mcp');
    expect(screen.getByLabelText('Name')).toHaveValue('Notion');
    expect(currentPath()).toBe('/workspace/settings/connectors/requests/notion/set-up');
  });

  it('a request page reads the requests again, so a pasted link works; a failed read says so with Try again', async () => {
    vi.mocked(connectorsLib.listAuthoredProposals)
      .mockRejectedValueOnce(new Error('list connector requests: 500'))
      .mockResolvedValue([REQUEST_LINEAR]);
    openSettingsPage({ kind: 'connector-request', connectorId: 'linear' });
    expect(await screen.findByText('Couldn’t load requests waiting for approval.')).toBeInTheDocument();
    expect(screen.queryByText(/500/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText(/service name/i)).toHaveValue('Linear');
  });

  it('a request that isn’t waiting says so', async () => {
    openSettingsPage({ kind: 'connector-request', connectorId: 'linear' });
    const notice = await screen.findByText(
      'This request isn’t waiting any more. Someone may have set it up or dismissed it.',
    );
    expect(notice.closest('[role="alert"]')).not.toBeNull();
    expect(screen.queryByLabelText(/service name/i)).toBeNull();
    expect(screen.queryByLabelText('Server URL')).toBeNull();
    // The way on is the back link.
    fireEvent.click(back());
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
  });

  it('a listing page with nothing handed over says so', async () => {
    openSettingsPage({ kind: 'connector-listing' });
    expect(await screen.findByText('Open this listing again from the directory.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Server URL')).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to Directory' })).toHaveAttribute('href', DIRECTORY_PATH);
    fireEvent.click(screen.getByRole('button', { name: 'Find in directory' }));
    await waitFor(() => expect(currentPath()).toBe(DIRECTORY_PATH));
    expect(await screen.findByLabelText('Search the directory')).toBeInTheDocument();
  });

  it('adding from the directory lands on the list', async () => {
    vi.mocked(directoryLib.searchDirectory).mockImplementation(async (q: string) =>
      directoryPage({ entries: q === 'linear' ? [directoryEntry()] : [] }),
    );
    vi.mocked(oauthLib.discoverOAuthHosts).mockResolvedValue({
      hosts: ['mcp.linear.app'],
      auth: 'oauth',
      clientRegistration: { cimd: false, dcr: true },
    });
    vi.mocked(connectorsLib.createConnector).mockResolvedValue({ ...STRIPE, id: 'linear-1a2b3c4d' });
    openSettingsPage({ kind: 'connector-directory' });
    fireEvent.change(await screen.findByLabelText('Search the directory'), { target: { value: 'linear' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Linear' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Set it up' }));
    await waitFor(() => expect(currentPath()).toBe('/workspace/settings/connectors/directory/set-up'));
    expect(readReturnTo(knownAppPath)).toBe(DIRECTORY_PATH);

    const add = await screen.findByRole('button', { name: 'Add connector' });
    await waitFor(() => expect(add).toBeEnabled());
    fireEvent.click(add);

    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(await screen.findByRole('button', { name: 'New connector' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Search the directory')).toBeNull();
    expect(connectorsLib.createConnector).toHaveBeenCalledTimes(1);
  });

  it('a connector added by hand from the directory lands on the list; Cancel goes back to the directory', async () => {
    vi.mocked(directoryLib.searchDirectory).mockResolvedValue(directoryLib.directoryOffPage());
    const chooseGeneral = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'New connector' }));
      const chooser = await screen.findByRole('dialog', { name: 'New connector' });
      fireEvent.click(within(chooser).getByRole('radio', { name: 'Services, APIs or command-line tools' }));
      fireEvent.click(within(chooser).getByRole('button', { name: 'Continue' }));
      await waitFor(() => expect(currentPath()).toBe(NEW_GENERAL_PATH));
      expect(readReturnTo(knownAppPath)).toBe(DIRECTORY_PATH);
    };
    openSettingsPage({ kind: 'connector-directory' });
    await chooseGeneral();
    // Cancel, untouched: back where it was opened from.
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(currentPath()).toBe(DIRECTORY_PATH));

    await chooseGeneral();
    fireEvent.change(await screen.findByLabelText(/service name/i), { target: { value: 'Dev stack' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(await screen.findByText('Stripe')).toBeInTheDocument();
    expect(connectorsLib.createConnector).toHaveBeenCalledTimes(1);
    expect(question()).toBeNull();
  });

  it('the chooser’s General opens …/connectors/new/general', async () => {
    openSettingsPage({ kind: 'settings', tab: 'connectors' });
    fireEvent.click(await screen.findByRole('button', { name: 'New connector' }));
    const chooser = await screen.findByRole('dialog', { name: 'New connector' });
    fireEvent.click(within(chooser).getByRole('radio', { name: 'Services, APIs or command-line tools' }));
    fireEvent.click(within(chooser).getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(currentPath()).toBe(NEW_GENERAL_PATH));
    expect(readReturnTo(knownAppPath)).toBe(LIST_PATH);
    expect(await screen.findByLabelText(/paste a docker-compose/i)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'New connector' })).toBeInTheDocument();
  });
});

describe('leaving the general editor', () => {
  it('leaving with edits asks; Cancel keeps the draft and Discard leaves', async () => {
    openSettingsPage({ kind: 'settings', tab: 'connectors' });
    await screen.findByText('Stripe');
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Stripe' }), MENU);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const description = await screen.findByLabelText(/^description$/i);
    fireEvent.change(description, { target: { value: 'Card payments.' } });

    // The back link asks.
    fireEvent.click(back());
    let ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(currentPath()).toBe(editPath('stripe'));
    expect(screen.getByLabelText(/^description$/i)).toHaveValue('Card payments.');

    // So does the browser's Back.
    act(() => window.history.back());
    ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(await screen.findByText('Stripe')).toBeInTheDocument();
    expect(connectorsLib.patchConnector).not.toHaveBeenCalled();
  });

  it('leaving a new connector with a typed name asks', async () => {
    openSettingsPage({ kind: 'connector-new', form: 'general' });
    fireEvent.change(await screen.findByLabelText(/service name/i), { target: { value: 'Dev stack' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('dialog', { name: DISCARD_TITLE })).toBeInTheDocument();
    expect(currentPath()).toBe(NEW_GENERAL_PATH);
  });

  it('an untouched request set-up leaves without asking', async () => {
    vi.mocked(connectorsLib.listAuthoredProposals).mockResolvedValue([REQUEST_LINEAR]);
    openSettingsPage({ kind: 'connector-request', connectorId: 'linear' });
    expect(await screen.findByLabelText(/service name/i)).toHaveValue('Linear');
    fireEvent.click(back());
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(question()).toBeNull();
  });

  it('Discard puts back the loaded connector and clears a typed secret', async () => {
    openSettingsPage({ kind: 'connector-edit', connectorId: 'stripe' });
    const description = await screen.findByLabelText(/^description$/i);
    // Nothing changed: no bar.
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    fireEvent.change(description, { target: { value: 'Card payments.' } });
    fireEvent.change(await openAdvanced(), { target: { value: 'typed-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText(/^description$/i)).toHaveValue('Payments.');
    expect(screen.getByLabelText(/client secret/i)).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();

    // A typed secret alone is an unsaved change: the bar shows, and leaving asks.
    fireEvent.change(screen.getByLabelText(/client secret/i), { target: { value: 'typed-again' } });
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
    fireEvent.click(back());
    expect(await screen.findByRole('dialog', { name: DISCARD_TITLE })).toBeInTheDocument();
    expect(credentialsLib.setDestinationCredential).not.toHaveBeenCalled();
  });

  it('a client secret that fails after the save stays with its copy; Save then retries only the secret', async () => {
    vi.mocked(credentialsLib.setDestinationCredential)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    openSettingsPage({ kind: 'connector-edit', connectorId: 'stripe' });
    fireEvent.change(await openAdvanced(), { target: { value: 'typed-secret' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We saved the connector, but couldn’t save the client secret. Try saving again.',
    );
    expect(currentPath()).toBe(editPath('stripe'));
    expect(connectorsLib.patchConnector).toHaveBeenCalledTimes(1);
    // The secret is still typed, so the bar is still up.
    expect(screen.getByLabelText(/client secret/i)).toHaveValue('typed-secret');

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(connectorsLib.patchConnector).toHaveBeenCalledTimes(1);
    expect(credentialsLib.setDestinationCredential).toHaveBeenCalledTimes(2);
    expect(credentialsLib.setDestinationCredential).toHaveBeenLastCalledWith(
      expect.objectContaining({ payload: 'typed-secret' }),
    );
    expect(question()).toBeNull();
  });

  it('one request for two presses', async () => {
    let finish: (c: Connector) => void = () => {};
    vi.mocked(connectorsLib.createConnector).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    openSettingsPage({ kind: 'connector-new', form: 'general' });
    fireEvent.change(await screen.findByLabelText(/service name/i), { target: { value: 'Dev stack' } });
    const save = screen.getByRole('button', { name: /^save$/i });
    fireEvent.click(save);
    fireEvent.submit(save.closest('form')!);
    await act(async () => finish(STRIPE));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(connectorsLib.createConnector).toHaveBeenCalledTimes(1);
  });

  it('one request for two presses on an edit', async () => {
    let finish: (c: Connector) => void = () => {};
    vi.mocked(connectorsLib.patchConnector).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    openSettingsPage({ kind: 'connector-edit', connectorId: 'stripe' });
    fireEvent.change(await screen.findByLabelText(/^description$/i), { target: { value: 'Card payments.' } });
    const save = screen.getByRole('button', { name: /^save$/i });
    fireEvent.click(save);
    fireEvent.submit(save.closest('form')!);
    await act(async () => finish(STRIPE));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(connectorsLib.patchConnector).toHaveBeenCalledTimes(1);
  });

  it('text typed while a save is in flight still asks before leaving after the save lands', async () => {
    let finish: (c: Connector) => void = () => {};
    vi.mocked(connectorsLib.patchConnector).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    openSettingsPage({ kind: 'connector-edit', connectorId: 'stripe' });
    fireEvent.change(await screen.findByLabelText(/^description$/i), { target: { value: 'Card payments.' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(connectorsLib.patchConnector).toHaveBeenCalledTimes(1));
    // More typing while the save is out: not part of what is being saved.
    fireEvent.change(screen.getByLabelText(/^description$/i), { target: { value: 'Card payments, and more.' } });
    await act(async () => finish(STRIPE));

    // The landed save asks before leaving, since the page holds more than it sent.
    let ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(currentPath()).toBe(editPath('stripe'));
    expect(screen.getByLabelText(/^description$/i)).toHaveValue('Card payments, and more.');

    // Still unsaved, so leaving by the back link asks too.
    fireEvent.click(back());
    ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(currentPath()).toBe(editPath('stripe'));
    expect(screen.getByLabelText(/^description$/i)).toHaveValue('Card payments, and more.');
    expect(connectorsLib.patchConnector).toHaveBeenCalledTimes(1);
  });

  it('Save waits for discovery', async () => {
    vi.mocked(oauthLib.discoverOAuthHosts).mockReturnValue(new Promise(() => {}));
    openSettingsPage({ kind: 'connector-new', form: 'general' });
    fireEvent.change(await screen.findByLabelText(/service name/i), { target: { value: 'Gmail' } });
    fireEvent.click(screen.getByRole('radio', { name: /mcp server/i }));
    fireEvent.change(screen.getByLabelText(/^url$/i), { target: { value: 'https://gmailmcp.googleapis.com/mcp/v1' } });
    const save = screen.getByRole('button', { name: /^save$/i });
    expect(save).toBeDisabled();
    // Enter in a field still submits the form: it sends nothing while hosts are being discovered.
    fireEvent.submit(save.closest('form')!);
    await act(async () => {});
    expect(connectorsLib.createConnector).not.toHaveBeenCalled();
    expect(credentialsLib.setDestinationCredential).not.toHaveBeenCalled();
    expect(currentPath()).toBe(NEW_GENERAL_PATH);
  });
});
