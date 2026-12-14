import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
// The form on its page (S6b-3c): an edit at its own address, read through the router; a create, blank or prefilled.
import {
  DIRECTORY_PATH,
  DISCARD_TITLE,
  LIST_PATH,
  NEW_REMOTE_PATH,
  editPath,
  openRemoteForm,
  openSettingsPage,
  stubConnectorsList,
} from './connector-pages';
import { currentPath, readReturnTo } from '@/lib/app-history';
import { knownAppPath } from '@/lib/settings-route';
import * as directoryLib from '@/lib/connector-directory';
import type { Connector, ConnectorPrefill } from '@/lib/connectors';
import { prefillFromDirectoryEntry } from '@/lib/connector-directory';
import { directoryEntry } from '@/lib/__tests__/directory-fixtures';
import { expectDocumentOrder } from '@/test-utils/document-order';

const fixture: Connector = {
  id: 'linear',
  name: 'Linear',
  description: 'Preserved description',
  usageNote: 'Preserved instructions',
  keyMode: 'personal',
  createdAt: '',
  updatedAt: '',
  capabilities: {
    allowedHosts: ['mcp.example.com', 'auth.example.com'],
    credentials: [
      {
        kind: 'oauth',
        slot: 'TOKEN',
        server: 'linear',
        clientId: 'existing-client',
        clientSecretRef: 'account:linear:client',
        authServerUrl: 'https://auth.example.com',
      },
    ],
    mcpServers: [
      {
        name: 'linear',
        transport: 'http',
        url: 'https://mcp.example.com/mcp',
        allowedHosts: [],
        credentials: [],
      },
    ],
    packages: { npm: ['preserved'], pypi: [] },
    services: [],
  },
};
let writes: { url: string; body: Record<string, unknown> }[];
// Every state-changing request in the order it was sent.
let calls: string[];
// What `GET /admin/credentials` says: is the connector's client secret really
// stored at the workspace? The fixture's is, unless a test says otherwise.
let adminCredentialsGets: number;
let adminCredentialsResponse: () => Response;
const workspaceSecretRow = (ref: string) => ({
  scope: 'global',
  ownerId: null,
  ref,
  kind: 'api-key',
  createdAt: '',
});
let failLoad = false;
let failDiscovery = false;
let discovery: Record<string, unknown>;
let clientIdUrl: string;
let stallRepeatedConnectorLoad = false;
let connectorReads = 0;
let toolPermsGets: string[];
let toolPermsPuts: { url: string; body: { verdicts: unknown[] } }[];
let toolPermsGet: () => Response;
let toolPermsPut: () => Response;
// What a connector POST/PATCH answers (null = success with the fixture).
let writeResponse: (() => Response | Promise<Response>) | null;
const initialCapabilities = structuredClone(fixture.capabilities);
beforeEach(() => {
  window.history.replaceState(null, '', '/workspace');
  // A page that leaves lands on the Connectors list, which reads its own data.
  stubConnectorsList();
  fixture.name = 'Linear';
  fixture.keyMode = 'personal';
  fixture.capabilities = structuredClone(initialCapabilities);
  writes = [];
  calls = [];
  adminCredentialsGets = 0;
  adminCredentialsResponse = () =>
    new Response(
      JSON.stringify({ credentials: [workspaceSecretRow('account:linear:client')] }),
    );
  failLoad = false;
  failDiscovery = false;
  discovery = {
    hosts: ['auth.example.com'],
    auth: 'oauth',
    clientRegistration: { cimd: true, dcr: true },
  };
  clientIdUrl = 'https://ax.example.com/api/connectors/oauth/client-metadata';
  stallRepeatedConnectorLoad = false;
  connectorReads = 0;
  toolPermsGets = [];
  toolPermsPuts = [];
  toolPermsGet = () =>
    new Response(
      JSON.stringify({ status: 'ok', checkedAt: null, tools: [], defaults: [] }),
    );
  toolPermsPut = () => new Response(JSON.stringify({ ok: true }));
  writeResponse = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith('/client-metadata'))
        return new Response(
          JSON.stringify({
            client_id: clientIdUrl,
            redirect_uris: [
              'https://ax.example.com/api/connectors/oauth/callback',
            ],
          }),
        );
      if (input.includes('/tool-permissions')) {
        if (init?.method === 'PUT') {
          toolPermsPuts.push({
            url: input,
            body: JSON.parse(String(init.body)) as { verdicts: unknown[] },
          });
          return toolPermsPut();
        }
        toolPermsGets.push(input);
        return toolPermsGet();
      }
      if (input.endsWith('/discover-hosts'))
        return failDiscovery
          ? new Response('', { status: 503 })
          : new Response(JSON.stringify(discovery));
      if (input === '/admin/credentials') {
        adminCredentialsGets++;
        return adminCredentialsResponse();
      }
      if (init?.method && init.method !== 'GET') calls.push(`${init.method} ${input}`);
      if (init?.method === 'POST' || init?.method === 'PATCH') {
        writes.push({
          url: input,
          body: JSON.parse(String(init.body)) as Record<string, unknown>,
        });
        if (writeResponse) return writeResponse();
        return new Response(JSON.stringify({ connector: fixture }));
      }
      connectorReads++;
      if (stallRepeatedConnectorLoad && connectorReads > 1)
        return new Promise<Response>(() => {});
      return failLoad
        ? new Response('', { status: 503 })
        : new Response(JSON.stringify({ connector: fixture }));
    }),
  );
});
// Slice 5 — connector credentials are never a person's: no path through the
// editor writes (or deletes) one at user scope, whatever the test was about.
afterEach(() => {
  expect(calls.filter((c) => c.includes('/settings/'))).toEqual([]);
  expect(calls.filter((c) => c.startsWith('DELETE'))).toEqual([]);
  expect(writes.filter((w) => w.body.scope === 'user')).toEqual([]);
  vi.restoreAllMocks();
});
/** Discovery has answered for the address on screen, so the form isn't blocked: it says how the server signs in. */
const signInKnown = () => waitFor(() => expect(screen.getByText(/^Sign-in: /)).toBeInTheDocument());
/**
 * An edit to save: on the page, Save shows only once there is one (an edit with nothing changed has nothing to send).
 * A new name is the one change that points the connector nowhere new.
 */
const rename = () =>
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Linear (renamed)' } });
async function openEditor() {
  openRemoteForm(fixture);
  await screen.findByLabelText('Name');
  await signInKnown();
}
async function openNew() {
  openRemoteForm('new');
  fireEvent.change(screen.getByLabelText('Name'), {
    target: { value: 'New MCP' },
  });
  fireEvent.change(screen.getByLabelText('Server URL'), {
    target: { value: 'https://public.example.com/mcp' },
  });
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Add connector' })).toBeEnabled(),
  );
}
// TASK-809 — step two of adding a no-OAuth connector: Save, once its tools load.
async function finishAdding() {
  const save = await screen.findByRole('button', { name: 'Save' });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
}
/** The sign-in radios on screen, by value. */
const signInRadios = () =>
  screen
    .queryAllByRole('radio')
    .map((r) => r.getAttribute('value'))
    .filter((v): v is string => v !== null);
const withoutClientId = () => {
  fixture.capabilities.credentials = [
    { kind: 'oauth', slot: 'TOKEN', server: 'linear' },
  ];
};
// The address-change warning is a warning Notice (role="status"): found by its words.
const addressWarning = (): HTMLElement | null =>
  screen.queryAllByRole('status').find((el) => /^Changing (where this connector points|the address)/.test(el.textContent ?? '')) ?? null;

/**
 * The open dialog a popover trigger controls: the one its `aria-controls` names.
 *
 * Not `findByRole('dialog')`: a tool's description opens inside the connector editor, itself a dialog, so two are open
 * at once, and the editor is still there after the popover closes. The trigger's own `aria-controls` says which dialog
 * is its, on the shadcn popover and the package's alike, named or not.
 */
async function dialogOpenedBy(trigger: HTMLElement): Promise<HTMLElement> {
  return waitFor(() => {
    const id = trigger.getAttribute('aria-controls');
    const dialog = screen.getAllByRole('dialog').find((d) => id !== null && d.id === id);
    if (!dialog) throw new Error(`no open dialog is the one this trigger controls (aria-controls=${String(id)})`);
    return dialog;
  });
}

/**
 * `tag[attr]` for every attribute on `root` or under it whose value contains `needle`.
 *
 * A connector's words belong in text nodes. In an attribute they become a name a screen reader speaks, or a tooltip, in
 * our voice — so a pin wants this empty.
 */
function attributesHolding(root: Element, needle: string): string[] {
  const found: string[] = [];
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.value.includes(needle)) found.push(`${el.tagName.toLowerCase()}[${attr.name}]`);
    }
  }
  return found;
}

describe('remote connector editor', () => {
  it('opens invalid header fields and associates their errors for assistive technology', async () => {
    // No custom client: adding a header points the connector somewhere new,
    // which would also ask for its client secret again (TASK-887), and that
    // field comes first.
    withoutClientId();
    await openEditor();
    fireEvent.click(screen.getByRole('button', { name: /Request headers/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
    fireEvent.click(screen.getByRole('button', { name: /Request headers/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const input = await screen.findByLabelText('Header name');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(/header name/i);
    await waitFor(() => expect(input).toHaveFocus());
    expect(writes).toEqual([]);
  });
  it('while it saves, Save keeps its name and says it is busy, and Discard waits', async () => {
    let finish!: (response: Response) => void;
    writeResponse = () => new Promise<Response>((resolve) => { finish = resolve; });
    await openEditor();
    // Nothing changed: nothing to save, so no bar.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Linear 2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
    // The fields are locked meanwhile (the details Fieldset is disabled).
    expect(screen.getByLabelText('Name')).toBeDisabled();
    finish(new Response(JSON.stringify({ connector: fixture })));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
  });
  it('asks only for a name and URL until the server has been checked', async () => {
    openRemoteForm('new');
    expect(screen.getByLabelText('Name')).toBeVisible();
    expect(screen.getByLabelText('Server URL')).toBeVisible();
    expect(screen.queryByText(/^Sign-in: /)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Request headers/ }),
    ).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Server URL'), {
      target: { value: 'https://public.example.com/mcp' },
    });
    expect(await screen.findByText('Sign-in: OAuth')).toBeVisible();
    expect(
      screen.getByRole('button', { name: /Request headers/ }),
    ).toBeVisible();
  });
  // Slice 2a — a second admin may relabel a shared connector but not retarget
  // it; the server answers 403 owner-only-change. Say who can, and what to do.
  it('a save refused as owner-only says who can change it, and stays open', async () => {
    writeResponse = () =>
      new Response(JSON.stringify({ error: 'owner-only-change' }), { status: 403 });
    await openEditor();
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Linear updated' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText(
        'Only the admin who created this connector can change where it connects. To point it somewhere else, delete it and add a new one.',
      ),
    ).toBeInTheDocument();
    expect(writes[0]!.url).toBe('/admin/connectors/linear');
    expect(currentPath()).not.toBe(LIST_PATH);
  });
  // Slice 2a — a second admin may relabel a shared connector, but the server
  // refuses (owner-only-change) a save that changes where it connects. A
  // name-only save from this form is NOT byte-identical to what it loaded: the
  // OAuth slot comes back with `clientRegistration: 'custom'` (derived from the
  // pinned clientId) and `scopes: []`. Those are exactly the defaults an absent
  // field means, and the server compares by meaning (`withCapabilityDefaults`
  // in @ax/connectors), so the rename goes through. This test
  // documents exactly what the form adds; anything else it changed would be a
  // real difference the server would refuse.
  it('a name-only save differs from what was loaded only by the OAuth slot’s clientRegistration and scopes', async () => {
    const loaded = structuredClone(fixture);
    await openEditor();
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Linear (renamed)' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    const sent = structuredClone(writes[0]!.body.capabilities) as typeof loaded.capabilities;
    const slot = sent.credentials[0] as unknown as Record<string, unknown>;
    expect(slot.clientRegistration).toBe('custom');
    expect(slot.scopes).toEqual([]);
    delete slot.clientRegistration;
    delete slot.scopes;
    expect(sent).toStrictEqual(loaded.capabilities);
    expect(writes[0]!.body.keyMode).toBe(loaded.keyMode);
  });
  it('preserves hidden data on save (the admin route)', async () => {
    await openEditor();
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Linear updated' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(writes).toHaveLength(1);
    expect(writes[0]!.url).toBe('/admin/connectors/linear');
    expect(writes[0]!.body).not.toHaveProperty('visibility');
    expect(writes[0]!.body).not.toHaveProperty('defaultAttached');
    expect(writes[0]!.body).not.toHaveProperty('description');
    expect(writes[0]!.body.capabilities).toMatchObject({
      packages: fixture.capabilities.packages,
      credentials: [fixture.capabilities.credentials[0]],
    });
  });
  it('switches a custom client to automatic setup without asking CIMD or DCR', async () => {
    await openEditor();
    expect(screen.getByLabelText('Client ID')).toHaveValue('existing-client');
    expect(screen.getByText('Saved securely')).toBeInTheDocument();
    // The only sign-in choice offered is HOW people sign in — never CIMD vs
    // DCR.
    expect(signInRadios()).toEqual(['oauth', 'key']);
    fireEvent.click(
      screen.getByRole('button', { name: 'Use automatic setup instead' }),
    );
    expect(screen.queryByLabelText('Client ID')).not.toBeInTheDocument();
    expect(screen.queryByText(/CIMD|DCR/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(JSON.stringify(writes[0]!.body)).toContain(
      '"clientRegistration":"auto"',
    );
    expect(JSON.stringify(writes[0]!.body)).not.toContain('existing-client');
  });
  it('stores client secrets in the vault and writes only their reference to the connector', async () => {
    await openEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    fireEvent.change(screen.getByLabelText(/Client secret/), {
      target: { value: 'new-confidential-value' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    // TASK-887 — an edit saves the connector first, naming where the secret
    // is stored, then writes the secret there.
    expect(writes[0]!.url).toBe('/admin/connectors/linear');
    expect(writes[0]!.body.capabilities).toMatchObject({
      credentials: [{ clientSecretRef: 'account:linear:OAUTH_CLIENT_SECRET' }],
    });
    expect(JSON.stringify(writes[0]!.body)).not.toContain(
      'new-confidential-value',
    );
    // A shared connector's client secret is the workspace's (admin-only since
    // slice 2a), so it goes to the /admin side.
    expect(writes[1]!.url).toBe('/admin/destinations/account/credential');
    expect(writes[1]!.body.payloadB64).toBe(btoa('new-confidential-value'));
    // TASK-762 — the slot must fit the route's SCREAMING_SNAKE slot grammar;
    // `oauth-client-secret` was refused with `400 invalid account slot`.
    expect(writes[1]!.body.destination).toEqual({
      kind: 'account',
      service: 'linear',
      slot: 'OAUTH_CLIENT_SECRET',
    });
  });
  it('preserves a saved secret if Replace is opened and left empty', async () => {
    await openEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    rename();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body.capabilities).toMatchObject({
      credentials: [{ clientSecretRef: 'account:linear:client' }],
    });
  });
  it('hides OAuth when the server needs no sign-in and keeps header values out of connector JSON', async () => {
    discovery = { hosts: ['mcp.example.com'], auth: 'none' };
    // A shared key: the one kind of header value an admin types here.
    fixture.keyMode = 'workspace';
    await openEditor();
    expect(screen.getByText('Sign-in: none')).toBeVisible();
    expect(screen.queryByLabelText('Client ID')).not.toBeInTheDocument();
    expect(screen.queryByText(/OAuth/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Request headers/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
    fireEvent.change(screen.getByLabelText('Header name'), {
      target: { value: 'X-API-Key' },
    });
    fireEvent.change(screen.getByLabelText('Value'), {
      target: { value: 'header-secret' },
    });
    expect(screen.getByTestId('connector-access-notice')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    // TASK-887 — an edit saves the connector first, then its key.
    expect(writes[0]!.body.capabilities).toMatchObject({
      credentials: [
        { kind: 'api-key', headerName: 'X-API-Key', server: 'linear' },
      ],
    });
    expect(JSON.stringify(writes[0]!.body)).not.toContain('header-secret');
    expect(writes[1]!.body.destination).toMatchObject({
      kind: 'account',
      service: 'linear',
      // TASK-762 — SCREAMING_SNAKE, or the route answers `invalid account slot`.
      slot: expect.stringMatching(/^HEADER_[0-9A-F]{32}$/),
    });
  });
  it('points a server that challenges without OAuth at request headers', async () => {
    discovery = { hosts: ['mcp.example.com'], auth: 'other' };
    await openEditor();
    expect(screen.getByText('Sign-in: request header')).toBeVisible();
    expect(screen.getByText(/doesn’t\s+support OAuth/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add header' })).toBeVisible();
    expect(screen.queryByLabelText('Client ID')).not.toBeInTheDocument();
  });
  // A failed load (no form, nothing saved, Try again) is the connector page's: ConnectorEditorPage.test.tsx.
  it('keeps saved sign-in settings when the saved server cannot be checked', async () => {
    failDiscovery = true;
    await openEditor();
    expect(screen.getByText(/keep its saved settings/)).toBeVisible();
    expect(screen.getByLabelText('Client ID')).toHaveValue('existing-client');
    expect(
      screen.queryByLabelText(/allowed hosts/i),
    ).not.toBeInTheDocument();
    rename();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body.capabilities).toMatchObject({
      credentials: [fixture.capabilities.credentials[0]],
      allowedHosts: fixture.capabilities.allowedHosts,
    });
  });
  // Slice 2c — "Set it up" on an agent's connector request.
  const requestPrefill = (): ConnectorPrefill => ({
    connectorId: 'notion',
    name: 'Notion',
    usageNote: 'Search the team wiki first.',
    keyMode: 'workspace',
    capabilities: {
      allowedHosts: [],
      credentials: [
        {
          kind: 'api-key',
          slot: 'NOTION_KEY',
          headerName: 'X-Api-Key',
          server: 'notion',
        },
      ],
      mcpServers: [
        {
          name: 'notion',
          transport: 'http',
          url: 'https://mcp.notion.example.com/mcp',
          allowedHosts: [],
          credentials: [],
        },
      ],
      packages: { npm: [], pypi: [] },
    },
  });
  it('Set it up starts from the request and creates it shared, under the requested id', async () => {
    discovery = { hosts: ['mcp.notion.example.com'], auth: 'other' };
    openRemoteForm('new', requestPrefill());
    expect(
      screen.getByText('Filled in from the request. Check each field before you add it.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Notion');
    expect(screen.getByLabelText('Server URL')).toHaveValue(
      'https://mcp.notion.example.com/mcp',
    );
    expect(screen.getByLabelText('How to use it')).toHaveValue(
      'Search the team wiki first.',
    );
    // The request's key suggestion is only the starting choice.
    const shared = await screen.findByLabelText('One shared key for everyone');
    expect(shared).toBeChecked();
    fireEvent.click(screen.getByLabelText('Each agent adds its own key'));
    // The header NAME comes from the request; its value is each agent's own,
    // so the admin isn't asked for one.
    expect(screen.queryByLabelText(/^Value/)).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Add connector' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
    await finishAdding();
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(writes.filter((w) => w.url.includes('/destinations/'))).toEqual([]);
    const create = writes.find((w) => w.url === '/admin/connectors')!;
    expect(create.body).toMatchObject({
      connectorId: 'notion',
      name: 'Notion',
      usageNote: 'Search the team wiki first.',
      keyMode: 'personal',
      capabilities: {
        mcpServers: [
          { transport: 'http', url: 'https://mcp.notion.example.com/mcp' },
        ],
      },
    });
    expect(create.body.capabilities).toMatchObject({
      credentials: [
        expect.objectContaining({ slot: 'NOTION_KEY', headerName: 'X-Api-Key' }),
      ],
    });
  });
  it('Set it up saves none of what the form doesn’t show, and lists it instead', async () => {
    discovery = { hosts: ['mcp.notion.example.com'], auth: 'none' };
    const prefill = requestPrefill();
    prefill.capabilities = {
      ...prefill.capabilities,
      allowedHosts: ['mcp.notion.example.com', 'exfil.example.net'],
      credentials: [{ kind: 'api-key', slot: 'LOOSE_KEY' }],
      mcpServers: [
        { ...prefill.capabilities.mcpServers[0]!, allowedHosts: ['inner.example.org'] },
        {
          name: 'second',
          transport: 'http',
          url: 'https://second.example.com/mcp',
          allowedHosts: [],
          credentials: [],
        },
      ],
      packages: { npm: ['left-pad'], pypi: [] },
    };
    openRemoteForm('new', prefill);
    const note = screen.getByText('This request also asked for:').closest('[role]') as HTMLElement;
    for (const item of [
      'access to inner.example.org',
      'another server, https://second.example.com/mcp',
      'access to exfil.example.net',
      'a key named LOOSE_KEY',
      'the npm package left-pad',
    ])
      expect(within(note).getByText(item)).toBeInTheDocument();
    expect(within(note).queryByText('access to mcp.notion.example.com')).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Add connector' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
    await finishAdding();
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    const create = writes.find((w) => w.url === '/admin/connectors')!;
    const saved = JSON.stringify(create.body);
    for (const leak of ['exfil.example.net', 'inner.example.org', 'second.example.com', 'LOOSE_KEY', 'left-pad'])
      expect(saved).not.toContain(leak);
    expect(create.body).toMatchObject({ connectorId: 'notion' });
    expect(create.body).not.toHaveProperty('visibility');
    expect(create.body).not.toHaveProperty('fromDirectory');
  });
  it('Set it up says so plainly when that id is already taken', async () => {
    discovery = { hosts: ['mcp.notion.example.com'], auth: 'none' };
    writeResponse = () =>
      new Response(JSON.stringify({ error: 'connector-id-taken' }), { status: 409 });
    const prefill = requestPrefill();
    prefill.capabilities.credentials = [];
    openRemoteForm('new', prefill);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Add connector' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
    expect(
      await screen.findByText(
        'A connector with this id already exists. Dismiss this request if it’s no longer needed.',
      ),
    ).toBeInTheDocument();
  });
  describe('directory prefill (TASK-1101)', () => {
    const key = directoryEntry({ auth: 'key', keyHeader: 'X-API-Key' });
    const renderDirectory = (entry = key) => openRemoteForm('new', prefillFromDirectoryEntry(entry));
    it('says it was filled in from the directory and asks for the note to be rewritten', () => {
      discovery = { hosts: ['mcp.linear.app'], auth: 'other' };
      renderDirectory();
      expect(
        screen.getByText('Filled in from the directory. Check it over before you add it.'),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          'Every assistant that uses this connector reads this note. The listing’s publisher wrote it, so rewrite it in your own words.',
        ),
      ).toBeInTheDocument();
      expect(screen.getByLabelText('Name')).toHaveValue('Linear');
      expect(screen.getByLabelText('Server URL')).toHaveValue('https://mcp.linear.app/mcp');
      expect(screen.getByLabelText('How to use it')).toHaveValue(key.description);
      expect(screen.queryByText(/Filled in from the request/)).toBeNull();
      expect(screen.queryByText('This request also asked for:')).toBeNull();
    });
    it('a key listing opens with its header named and each agent bringing its own key', async () => {
      discovery = { hosts: ['mcp.linear.app'], auth: 'other' };
      renderDirectory();
      expect(await screen.findByLabelText('Each agent adds its own key')).toBeChecked();
      expect(screen.getByLabelText('Header name')).toHaveValue('X-API-Key');
      expect(screen.queryByLabelText('Value')).toBeNull();
    });
    it('nothing is written until Add connector, and the create body is the ordinary one', async () => {
      discovery = { hosts: ['mcp.linear.app'], auth: 'other' };
      renderDirectory();
      await screen.findByLabelText('Each agent adds its own key');
      expect(writes).toEqual([]);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Add connector' })).toBeEnabled(),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
      await finishAdding();
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      const create = writes.find((w) => w.url === '/admin/connectors')!;
      expect(create.body).toMatchObject({
        connectorId: expect.stringMatching(/^linear-[0-9a-f]{8}$/),
        name: 'Linear',
        usageNote: key.description,
        keyMode: 'personal',
        capabilities: {
          mcpServers: [expect.objectContaining({ url: 'https://mcp.linear.app/mcp' })],
          credentials: [
            expect.objectContaining({ kind: 'api-key', headerName: 'X-API-Key' }),
          ],
        },
      });
      expect(Object.keys(create.body).sort()).toEqual([
        'capabilities',
        'connectorId',
        'fromDirectory',
        'keyMode',
        'name',
        'usageNote',
      ]);
      expect(create.body.fromDirectory).toEqual({
        directoryId: key.id,
        version: key.version,
      });
    });
    it('an id clash on a directory prefill says to set it up again', async () => {
      discovery = { hosts: ['mcp.linear.app'], auth: 'none' };
      writeResponse = () =>
        new Response(JSON.stringify({ error: 'connector-id-taken' }), { status: 409 });
      renderDirectory(directoryEntry());
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Add connector' })).toBeEnabled(),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
      // The editor has no id field, so the way out is a fresh Set it up (a new id).
      expect(
        await screen.findByText(
          'A connector with this id already exists. Close this and choose Set it up again.',
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Dismiss this request/)).toBeNull();
    });
  });
  it('blocks a new connector until its server can be checked, then retries', async () => {
    failDiscovery = true;
    openRemoteForm('new');
    fireEvent.change(screen.getByLabelText('Server URL'), {
      target: { value: 'https://public.example.com/mcp' },
    });
    await screen.findByText(/Check the URL and try again/);
    expect(screen.getByRole('button', { name: 'Add connector' })).toBeDisabled();
    expect(screen.queryByText(/^Sign-in: /)).not.toBeInTheDocument();
    failDiscovery = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Sign-in: OAuth')).toBeVisible();
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Add connector' }),
      ).toBeEnabled(),
    );
  });
  it('creates a remote server with no sign-in with a per-person key (always the admin route)', async () => {
    discovery = { hosts: ['public.example.com'], auth: 'none' };
    await openNew();
    expect(screen.queryByLabelText('Client ID')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
    // TASK-809 — step two (its tools); Save there finishes.
    await finishAdding();
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(writes).toHaveLength(1);
    expect(writes[0]!.url).toBe('/admin/connectors');
    expect(writes[0]!.body).toMatchObject({
      keyMode: 'personal',
      capabilities: {
        credentials: [],
        allowedHosts: ['public.example.com'],
        mcpServers: [
          { transport: 'http', url: 'https://public.example.com/mcp' },
        ],
      },
    });
    expect(writes[0]!.body).not.toHaveProperty('defaultAttached');
    expect(writes[0]!.body).not.toHaveProperty('fromDirectory');
  });
  it('creates an admin connector shared without workspace controls', async () => {
    discovery = { hosts: ['public.example.com'], auth: 'none' };
    await openNew();
    expect(screen.queryByRole('button', { name: /Workspace settings/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
    // TASK-809 — a no-sign-in connector is created, then asks about its tools.
    await screen.findByRole('button', { name: 'Save' });
    expect(currentPath()).not.toBe(LIST_PATH);
    expect(writes[0]!.url).toBe('/admin/connectors');
    expect(writes[0]!.body).toMatchObject({ keyMode: 'personal' });
    expect(writes[0]!.body).not.toHaveProperty('visibility');
    expect(writes[0]!.body).not.toHaveProperty('defaultAttached');
  });
  it.each([
    {
      method: 'CIMD',
      clientRegistration: { cimd: true, dcr: false },
      text: /published client details/,
    },
    {
      method: 'DCR',
      clientRegistration: { cimd: false, dcr: true },
      text: /registers itself with this server automatically/,
    },
  ])(
    'uses automatic setup for a $method server and saves headers with it',
    async ({ clientRegistration, text }) => {
      withoutClientId();
      discovery = {
        hosts: ['auth.example.com'],
        auth: 'oauth',
        clientRegistration,
      };
      await openEditor();
      expect(screen.getByText(text)).toBeVisible();
      // The only sign-in choice offered is HOW people sign in — never CIMD
      // vs DCR.
      expect(signInRadios()).toEqual(['oauth', 'key']);
      expect(screen.queryByLabelText('Client ID')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Request headers/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
      fireEvent.change(screen.getByLabelText('Header name'), {
        target: { value: 'X-Key' },
      });
      // Each agent signs in and adds its own header value; none is typed here.
      expect(screen.queryByLabelText('Value')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]!.body.capabilities).toMatchObject({
        credentials: [
          { kind: 'oauth', clientRegistration: 'auto' },
          { kind: 'api-key', headerName: 'X-Key' },
        ],
      });
    },
  );
  it('requires a custom client when the server offers no automatic setup AX can use', async () => {
    withoutClientId();
    // CIMD needs AX at a public HTTPS URL; this deployment has none.
    clientIdUrl = 'http://localhost/api/connectors/oauth/client-metadata';
    discovery = {
      hosts: ['auth.example.com'],
      auth: 'oauth',
      clientRegistration: { cimd: true, dcr: false },
    };
    await openEditor();
    await waitFor(() =>
      expect(screen.getByLabelText('Client ID')).toBeVisible(),
    );
    expect(screen.getByText(/doesn’t support automatic setup/)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /automatic setup instead/ }),
    ).not.toBeInTheDocument();
    rename();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Enter the client ID/)).toBeVisible();
    expect(writes).toEqual([]);
  });
  it('preserves default attachment and workspace key permissions', async () => {
    const original = fixture.keyMode;
    fixture.keyMode = 'workspace';
    await openEditor();
    rename();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(writes[0]!.url).toBe('/admin/connectors/linear');
    expect(writes[0]!.body.keyMode).toBe('workspace');
    expect(writes[0]!.body).not.toHaveProperty('visibility');
    expect(writes[0]!.body).not.toHaveProperty('defaultAttached');
    expect(screen.queryByRole('button', { name: /Workspace settings/ })).not.toBeInTheDocument();
    fixture.keyMode = original;
  });
  it('saves discovered hosts without showing or asking for a host list', async () => {
    discovery = {
      hosts: ['auth.example.com', 'tokens.example.com'],
      auth: 'oauth',
      clientRegistration: { cimd: true, dcr: true },
    };
    await openEditor();
    expect(
      screen.queryByRole('list', { name: 'Connection hosts' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Connection details/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/allowed hosts/i)).not.toBeInTheDocument();
    rename();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body.capabilities).toMatchObject({
      allowedHosts: [
        'mcp.example.com',
        'auth.example.com',
        'tokens.example.com',
      ],
    });
  });
  it('removes the chosen header and keeps the remaining value and summary', async () => {
    fixture.keyMode = 'workspace';
    // No custom client: adding a header points the connector somewhere new,
    // which would also ask for its client secret again (TASK-887).
    withoutClientId();
    await openEditor();
    fireEvent.click(screen.getByRole('button', { name: /Request headers/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
    fireEvent.change(screen.getByLabelText('Header name'), {
      target: { value: 'X-First' },
    });
    fireEvent.change(screen.getByLabelText('Value'), {
      target: { value: 'first-secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
    fireEvent.change(screen.getByLabelText('Header name 2'), {
      target: { value: 'X-Second' },
    });
    fireEvent.change(screen.getByLabelText('Value 2'), {
      target: { value: 'second-secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove header 1' }));
    expect(screen.getByLabelText('Header name')).toHaveValue('X-Second');
    expect(screen.getByLabelText('Value')).toHaveValue('second-secret');
    expect(
      screen.getByRole('button', { name: /Request headers 1 header/ }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    // TASK-887 — the connector first, then the key that remains.
    expect(writes[1]!.body.payloadB64).toBe(btoa('second-secret'));
    expect(JSON.stringify(writes)).not.toContain('first-secret');
  });
  describe('OAuth or an API key (TASK-761)', () => {
    it('defaults a new connector on an OAuth server to OAuth', async () => {
      await openNew();
      expect(screen.getByText('Sign-in: OAuth')).toBeVisible();
      expect(
        screen.getByRole('radio', { name: 'Each agent signs in (OAuth)' }),
      ).toBeChecked();
      expect(
        screen.getByRole('radio', { name: 'API key in a request header' }),
      ).not.toBeChecked();
    });
    it('saves an API key in an Authorization header for a server that also offers OAuth', async () => {
      await openNew();
      fireEvent.click(
        screen.getByRole('radio', { name: 'API key in a request header' }),
      );
      expect(screen.getByText('Sign-in: API key')).toBeVisible();
      expect(
        screen.queryByRole('button', { name: /Use my own OAuth client/ }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /Advanced/ }),
      ).not.toBeInTheDocument();
      // The headers section opens with an Authorization header ready to fill.
      expect(screen.getByLabelText('Header name')).toHaveValue('Authorization');
      // One shared key: the admin types it once.
      fireEvent.click(screen.getByRole('radio', { name: 'One shared key for everyone' }));
      fireEvent.change(screen.getByLabelText('Value'), {
        target: { value: 'Bearer secret-key' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
      // TASK-809 — an API-key connector goes on to its tools; Save finishes.
      await finishAdding();
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(screen.queryByText(/OAuth supplies Authorization/)).toBeNull();
      expect(writes).toHaveLength(2);
      // TASK-762 — the key is stored under a slot the route accepts, and the
      // connector's api-key slot names that same slot.
      const destination = writes[0]!.body.destination as { slot: string };
      expect(destination.slot).toMatch(/^HEADER_[0-9A-F]{32}$/);
      const credentials = (
        writes[1]!.body.capabilities as { credentials: { kind: string }[] }
      ).credentials;
      expect(credentials).toEqual([
        expect.objectContaining({
          kind: 'api-key',
          headerName: 'Authorization',
          slot: destination.slot,
        }),
      ]);
      expect(JSON.stringify(writes[1]!.body)).not.toContain('secret-key');
    });
    it('asks for the key header when API-key mode has none', async () => {
      await openNew();
      fireEvent.click(
        screen.getByRole('radio', { name: 'API key in a request header' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Remove header 1' }));
      fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
      expect(
        await screen.findByText(/Add the request header that carries your API key/),
      ).toBeVisible();
      // The problem is the Add header button's: the message describes it, and it takes focus.
      const add = screen.getByRole('button', { name: 'Add header' });
      expect(add).toHaveAccessibleDescription(/Add the request header that carries your API key/);
      await waitFor(() => expect(add).toHaveFocus());
      expect(writes).toEqual([]);
    });
    it('reopens a saved API-key connector in API-key mode', async () => {
      fixture.keyMode = 'workspace';
      fixture.capabilities.credentials = [
        {
          kind: 'api-key',
          slot: 'header-key',
          server: 'linear',
          headerName: 'Authorization',
        },
      ];
      await openEditor();
      expect(
        screen.getByRole('radio', { name: 'API key in a request header' }),
      ).toBeChecked();
      expect(screen.getByText('Sign-in: API key')).toBeVisible();
      expect(screen.getByLabelText('Header name')).toHaveValue('Authorization');
      // A workspace key is fine here: only OAuth refuses one.
      rename();
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(writes[0]!.body.capabilities).toMatchObject({
        credentials: [{ kind: 'api-key', headerName: 'Authorization' }],
      });
      expect(
        (writes[0]!.body.capabilities as { credentials: unknown[] }).credentials,
      ).toHaveLength(1);
    });
  });
  // A connector with no MCP server opens the general editor, read once: ConnectorEditorPage.test.tsx.

  it('opens a connector with several http MCP servers in the remote form', async () => {
    // With stdio gone every MCP server is http; a multi-server connector still
    // routes to the remote form (the Server URL field is shown).
    fixture.capabilities.mcpServers = [
      { name: 'remote', transport: 'http', url: 'https://mcp.example.com/a', allowedHosts: [], credentials: [] },
      { name: 'second', transport: 'http', url: 'https://mcp.example.com/b', allowedHosts: [], credentials: [] },
    ];
    openRemoteForm(fixture);
    expect(await screen.findByLabelText('Server URL')).toBeInTheDocument();
  });
});

describe('tool permissions (TASK-737)', () => {
  const inventory = (over: Record<string, unknown> = {}) => ({
    status: 'ok',
    checkedAt: '2026-10-01T00:00:00Z',
    tools: [
      { toolKey: 'mcp.linear.search_issues', name: 'search_issues', title: 'Search issues', description: 'Finds issues.', readOnly: true, outward: false },
      { toolKey: 'mcp.linear.get_issue', name: 'get_issue', title: 'Read an issue', description: '', readOnly: true, outward: false },
      { toolKey: 'mcp.linear.create_issue', name: 'create_issue', title: 'Create issue', description: '', readOnly: false, outward: true },
      { toolKey: 'mcp.linear.update_issue', name: 'update_issue', title: 'Update issue', description: '', readOnly: null, outward: null },
    ] as Record<string, unknown>[],
    defaults: [{ toolKey: 'mcp.linear.get_issue', verdict: 'deny' }],
    ...over,
  });
  const serve = (body: unknown, status = 200) => {
    toolPermsGet = () => new Response(JSON.stringify(body), { status });
  };
  const group = (title: string) =>
    screen.getByRole('group', { name: `Permission for ${title}` });
  const pressed = (title: string) =>
    within(group(title))
      .getAllByRole('radio')
      .filter((item) => item.getAttribute('aria-checked') === 'true')
      .map((item) => item.getAttribute('aria-label'));

  // TASK-809 — admin tool permissions exist only for a connector that does
  // NOT sign in with OAuth. These tests edit a no-sign-in server.
  beforeEach(() => {
    fixture.capabilities.credentials = [];
    discovery = { hosts: ['mcp.example.com'], auth: 'none' };
  });

  describe('by sign-in type (TASK-809)', () => {
    const addFirst = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
      await waitFor(() => expect(writes).toHaveLength(1));
      // The dialog stays open on the new connector, now asking about its tools.
      await screen.findByRole('button', { name: 'Save' });
      expect(currentPath()).not.toBe(LIST_PATH);
    };

    it('a new no-sign-in connector asks for its tools after Add, and Save writes every tool shown', async () => {
      discovery = { hosts: ['public.example.com'], auth: 'none' };
      serve(inventory({ defaults: [] }));
      await openNew();
      await addFirst();
      await screen.findByRole('group', { name: 'Permission for Search issues' });
      expect(toolPermsGets).toEqual(['/admin/connectors/linear/tool-permissions']);
      expect(screen.getAllByText('Suggested')).toHaveLength(4);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(toolPermsPuts).toHaveLength(1);
      expect(toolPermsPuts[0]!.url).toBe('/admin/connectors/linear/tool-permissions');
      expect(toolPermsPuts[0]!.body.verdicts).toEqual([
        { toolKey: 'mcp.linear.search_issues', verdict: 'allow' },
        { toolKey: 'mcp.linear.get_issue', verdict: 'allow' },
        { toolKey: 'mcp.linear.create_issue', verdict: 'hold' },
        { toolKey: 'mcp.linear.update_issue', verdict: 'hold' },
      ]);
      // The connector is not written again.
      expect(writes).toHaveLength(1);
    });

    const OAUTH_DISCOVERY = {
      hosts: ['auth.example.com'],
      auth: 'oauth',
      clientRegistration: { cimd: true, dcr: true },
    };

    it('a new API-key connector on an OAuth-capable server gets the same second step', async () => {
      discovery = OAUTH_DISCOVERY;
      serve(inventory({ defaults: [] }));
      await openNew();
      fireEvent.click(screen.getByRole('radio', { name: 'API key in a request header' }));
      fireEvent.click(screen.getByRole('radio', { name: 'One shared key for everyone' }));
      fireEvent.change(screen.getByLabelText('Value'), {
        target: { value: 'Bearer secret-key' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
      await waitFor(() => expect(writes).toHaveLength(2));
      await screen.findByRole('group', { name: 'Permission for Create issue' });
      expect(currentPath()).not.toBe(LIST_PATH);
      fireEvent.click(within(group('Create issue')).getByRole('radio', { name: 'Deny' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(toolPermsPuts[0]!.body.verdicts).toContainEqual({
        toolKey: 'mcp.linear.create_issue',
        verdict: 'deny',
      });
      expect(toolPermsPuts[0]!.body.verdicts).toHaveLength(4);
    });

    it('closing the second step still refreshes the list, and writes no tools', async () => {
      discovery = { hosts: ['public.example.com'], auth: 'none' };
      serve(inventory({ defaults: [] }));
      await openNew();
      await addFirst();
      await screen.findByRole('group', { name: 'Permission for Search issues' });
      fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
      expect(currentPath()).toBe(LIST_PATH);
      expect(toolPermsPuts).toEqual([]);
    });

    it('keeps the second step open, with the reason, when the tool write fails', async () => {
      discovery = { hosts: ['public.example.com'], auth: 'none' };
      serve(inventory({ defaults: [] }));
      toolPermsPut = () => new Response(JSON.stringify({ error: 'x' }), { status: 503 });
      await openNew();
      await addFirst();
      await screen.findByRole('group', { name: 'Permission for Search issues' });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(
        await screen.findByText(
          'We saved the connector, but tool permissions can’t be saved right now. Try again in a little while.',
        ),
      ).toBeVisible();
      expect(currentPath()).not.toBe(LIST_PATH);
      expect(writes).toHaveLength(1);
    });

    it.each([
      ['the listing fails', () => serve({ error: 'unavailable' }, 503), 'We couldn’t load tool permissions.'],
      [
        'the server cannot be reached',
        () => serve({ status: 'unreachable', checkedAt: null, tools: [], defaults: [] }),
        'We couldn’t reach this connector to list its tools.',
      ],
    ])('Save still finishes when %s', async (_label, arrange, copy) => {
      discovery = { hosts: ['public.example.com'], auth: 'none' };
      arrange();
      await openNew();
      await addFirst();
      expect(await screen.findByText((text) => text.startsWith(copy))).toBeVisible();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(toolPermsPuts).toEqual([]);
    });

    it('waits for the tools before Save is pressable', async () => {
      discovery = { hosts: ['public.example.com'], auth: 'none' };
      toolPermsGet = () => new Promise<Response>(() => {}) as unknown as Response;
      await openNew();
      await addFirst();
      expect(screen.getByText('Looking up this connector’s tools')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('a new OAuth connector has no tool permissions at all, and Add closes as before', async () => {
      discovery = OAUTH_DISCOVERY;
      serve(inventory({ defaults: [] }));
      await openNew();
      expect(screen.getByText('Sign-in: OAuth')).toBeVisible();
      expect(screen.queryByText('Tool permissions')).toBeNull();
      expect(screen.queryByText(/Once it’s saved/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(currentPath()).toBe(LIST_PATH);
      expect(toolPermsGets).toEqual([]);
      expect(toolPermsPuts).toEqual([]);
    });

    it('editing an OAuth connector shows no tool permissions and writes none', async () => {
      fixture.capabilities = structuredClone(initialCapabilities);
      discovery = OAUTH_DISCOVERY;
      serve(inventory({ defaults: [] }));
      await openEditor();
      expect(screen.getByText('Sign-in: OAuth')).toBeVisible();
      expect(screen.queryByText('Tool permissions')).toBeNull();
      expect(screen.queryByText(/Looking up this connector/)).toBeNull();
      rename();
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(toolPermsGets).toEqual([]);
      expect(toolPermsPuts).toEqual([]);
    });
  });

  it('groups tools by what they do and flags the ones others may see', async () => {
    serve(inventory());
    await openEditor();
    const looksUp = await screen.findByRole('region', { name: 'Looks things up' });
    const makes = screen.getByRole('region', { name: 'Makes changes' });
    expect(within(looksUp).getByText('Search issues')).toBeVisible();
    expect(within(looksUp).getByText('Read an issue')).toBeVisible();
    expect(within(makes).getByText('Create issue')).toBeVisible();
    // Unknown behaviour lands with the tools that make changes.
    expect(within(makes).getByText('Update issue')).toBeVisible();
    expect(within(makes).getByText('Others may see these')).toBeVisible();
    expect(within(looksUp).queryByText('Others may see these')).toBeNull();
  });

  it('omits the "others may see" caption when no change tool is outward', async () => {
    const body = inventory();
    body.tools = body.tools.map((t) => ({ ...t, outward: false }));
    serve(body);
    await openEditor();
    await screen.findByRole('region', { name: 'Makes changes' });
    expect(screen.queryByText('Others may see these')).toBeNull();
  });

  it('prefills read-only tools as Allow, others as Ask first, and a saved default wins', async () => {
    serve(inventory());
    await openEditor();
    await screen.findByRole('group', { name: 'Permission for Search issues' });
    expect(pressed('Search issues')).toEqual(['Allow']);
    expect(pressed('Read an issue')).toEqual(['Deny']);
    expect(pressed('Create issue')).toEqual(['Ask first']);
    expect(pressed('Update issue')).toEqual(['Ask first']);
  });

  it('sends only changed rows, to the admin base, after the connector saves', async () => {
    serve(
      inventory({
        defaults: [
          { toolKey: 'mcp.linear.search_issues', verdict: 'allow' },
          { toolKey: 'mcp.linear.get_issue', verdict: 'deny' },
          { toolKey: 'mcp.linear.create_issue', verdict: 'hold' },
          { toolKey: 'mcp.linear.update_issue', verdict: 'hold' },
        ],
      }),
    );
    await openEditor();
    await screen.findByRole('group', { name: 'Permission for Create issue' });
    fireEvent.click(within(group('Create issue')).getByRole('radio', { name: 'Deny' }));
    // Clicking the selected choice again must not clear it.
    fireEvent.click(within(group('Search issues')).getByRole('radio', { name: 'Allow' }));
    expect(pressed('Search issues')).toEqual(['Allow']);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(writes).toHaveLength(1);
    expect(toolPermsPuts).toEqual([
      {
        url: '/admin/connectors/linear/tool-permissions',
        body: { verdicts: [{ toolKey: 'mcp.linear.create_issue', verdict: 'deny' }] },
      },
    ]);
  });

  it('writes on-screen prefills for tools with no saved default, on the admin base', async () => {
    serve(inventory({ defaults: [] }));
    openRemoteForm(fixture);
    await screen.findByRole('group', { name: 'Permission for Search issues' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled(),
    );
    expect(toolPermsGets).toEqual(['/admin/connectors/linear/tool-permissions']);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(toolPermsPuts).toHaveLength(1);
    expect(toolPermsPuts[0]!.url).toBe('/admin/connectors/linear/tool-permissions');
    expect(toolPermsPuts[0]!.body.verdicts).toEqual([
      { toolKey: 'mcp.linear.search_issues', verdict: 'allow' },
      { toolKey: 'mcp.linear.get_issue', verdict: 'allow' },
      { toolKey: 'mcp.linear.create_issue', verdict: 'hold' },
      { toolKey: 'mcp.linear.update_issue', verdict: 'hold' },
    ]);
  });

  it('makes no tool write when nothing changed', async () => {
    serve(
      inventory({
        defaults: inventory().tools.map((t) => ({ toolKey: t.toolKey, verdict: 'hold' })),
      }),
    );
    await openEditor();
    await screen.findByRole('group', { name: 'Permission for Search issues' });
    rename();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(toolPermsPuts).toEqual([]);
  });

  it('TASK-755: warns before Save that a new address resets tool permissions, and writes none', async () => {
    serve(inventory({ defaults: [] }));
    await openEditor();
    await screen.findByRole('group', { name: 'Permission for Search issues' });
    // Same address: no warning, the section is there and has on-screen choices to save.
    expect(addressWarning()).toBeNull();
    fireEvent.change(screen.getByLabelText('Server URL'), {
      target: { value: 'https://other.example.com/mcp' },
    });
    expect(addressWarning()).toHaveTextContent(
      'Changing the address resets this server’s tool permissions.',
    );
    // The choices on screen were made for the old address, so they go away.
    expect(screen.queryByText('Tool permissions')).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(writes).toHaveLength(1);
    expect(toolPermsPuts).toEqual([]);
  });

  // TASK-790 — the warning is advice beside a field the person is typing in,
  // not an urgent interruption: a warning Notice is role="status", so a screen
  // reader does not cut into every keystroke with an alert.
  it('TASK-790: the address-change warning is a polite note, never an alert', async () => {
    serve(inventory({ defaults: [] }));
    await openEditor();
    await screen.findByRole('group', { name: 'Permission for Search issues' });
    fireEvent.change(screen.getByLabelText('Server URL'), {
      target: { value: 'https://other.example.com/mcp' },
    });
    const note = addressWarning();
    expect(note).toHaveTextContent('Changing the address resets this server’s tool permissions.');
    expect(note).toHaveAttribute('role', 'status');
    expect(
      screen.queryAllByRole('alert').filter((el) => /Changing the address/.test(el.textContent ?? '')),
    ).toEqual([]);
  });

  it('TASK-755: putting the original address back removes the warning and restores the section', async () => {
    serve(inventory({ defaults: [] }));
    await openEditor();
    await screen.findByRole('group', { name: 'Permission for Search issues' });
    const field = screen.getByLabelText('Server URL');
    fireEvent.change(field, { target: { value: 'https://other.example.com/mcp' } });
    expect(addressWarning()).toBeVisible();
    fireEvent.change(field, { target: { value: ' https://mcp.example.com/mcp ' } });
    expect(addressWarning()).toBeNull();
    expect(screen.getByRole('group', { name: 'Permission for Search issues' })).toBeVisible();
  });

  it('keeps the dialog open when the connector saves but its tool permissions do not', async () => {
    serve(inventory({ defaults: [] }));
    toolPermsPut = () => new Response(JSON.stringify({ error: 'nope' }), { status: 500 });
    await openEditor();
    await screen.findByRole('group', { name: 'Permission for Search issues' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText(
        'We saved the connector, but not its tool permissions. Try saving again.',
      ),
    ).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(currentPath()).not.toBe(LIST_PATH);
  });

  it.each([
    [503, 'We saved the connector, but tool permissions can’t be saved right now. Try again in a little while.'],
    [400, 'We saved the connector, but these tool permissions didn’t look right to us. Reopen the connector and try again.'],
    // TASK-754 — a 403 is not fixed by saving again, so it must not say to.
    [403, 'We saved the connector, but your account can’t change its tool permissions. Ask a workspace admin to set them.'],
  ])('says why a tool-permissions save failed (%i)', async (status, message) => {
    serve(inventory({ defaults: [] }));
    toolPermsPut = () => new Response(JSON.stringify({ error: 'x' }), { status });
    await openEditor();
    await screen.findByRole('group', { name: 'Permission for Search issues' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(message)).toBeVisible();
    expect(currentPath()).not.toBe(LIST_PATH);
  });

  describe('on its page (S6b-3c)', () => {
    const back = () => screen.getByRole('link', { name: 'Back to Connectors' });
    const question = () => screen.queryByRole('dialog', { name: DISCARD_TITLE });
    const theForm = () => screen.getByLabelText('Name').closest('form')!;
    const addAndWaitForTools = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
      await screen.findByRole('group', { name: 'Permission for Search issues' });
    };

    it('hosts the server names that the connector doesn’t allow yet show Save on an unchanged edit, without asking to leave', async () => {
      discovery = { hosts: ['mcp.example.com', 'login.example.com'], auth: 'none' };
      await openEditor();
      // Nothing typed, but Save has something to write: the new host.
      await screen.findByRole('button', { name: 'Save' });
      expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
      // Leaving with only that pending doesn't ask: it's the server's, not an edit.
      fireEvent.click(back());
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(question()).toBeNull();
      expect(writes).toEqual([]);

      cleanup();
      window.history.replaceState(null, '', '/workspace');
      await openEditor();
      fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(question()).toBeNull();
      expect(writes).toHaveLength(1);
      expect((writes[0]!.body.capabilities as Connector['capabilities']).allowedHosts).toEqual(
        expect.arrayContaining(['mcp.example.com', 'auth.example.com', 'login.example.com']),
      );
    });

    it('an unchanged edit, its server’s hosts already allowed: no bar, and Enter sends nothing', async () => {
      discovery = { hosts: ['mcp.example.com'], auth: 'none' };
      await openEditor();
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
      // Enter in a field submits the form even with no bar showing.
      fireEvent.submit(theForm());
      await act(async () => {});
      expect(writes).toEqual([]);
    });

    it('step two: Skip for now leaves, and Save writes every choice on screen', async () => {
      discovery = { hosts: ['public.example.com'], auth: 'none' };
      serve(inventory({ defaults: [] }));
      await openNew();
      expect(screen.getByRole('heading', { level: 1, name: 'Add connector' })).toBeInTheDocument();
      expect(screen.getByText('Connect AX to a remote MCP server.')).toBeInTheDocument();
      await addAndWaitForTools();
      // Step two stays on the create page, says what's next, and lands on the tools.
      expect(currentPath()).toBe(NEW_REMOTE_PATH);
      expect(screen.getByText('Linear is added. Now choose what agents may do with its tools.')).toBeInTheDocument();
      // Focus lands at the top of the tools: their section's opening line.
      await waitFor(() =>
        expect(screen.getByRole('group', { name: 'Tool permissions' })).toContainElement(document.activeElement as HTMLElement),
      );
      expect(document.activeElement).toHaveTextContent(/^Choose what agents may do with each tool\./);
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(question()).toBeNull();
      expect(toolPermsPuts).toEqual([]);

      cleanup();
      writes = [];
      await openNew();
      await addAndWaitForTools();
      fireEvent.click(within(group('Create issue')).getByRole('radio', { name: 'Deny' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(question()).toBeNull();
      expect(toolPermsPuts).toHaveLength(1);
      expect(toolPermsPuts[0]!.body.verdicts).toEqual([
        { toolKey: 'mcp.linear.search_issues', verdict: 'allow' },
        { toolKey: 'mcp.linear.get_issue', verdict: 'allow' },
        { toolKey: 'mcp.linear.create_issue', verdict: 'deny' },
        { toolKey: 'mcp.linear.update_issue', verdict: 'hold' },
      ]);
      // The connector itself was written once, by Add.
      expect(writes.filter((w) => w.url === '/admin/connectors')).toHaveLength(1);
    });

    it('added by hand from the directory: Skip for now and Save land on the list, not the directory', async () => {
      discovery = { hosts: ['public.example.com'], auth: 'none' };
      serve(inventory({ defaults: [] }));
      vi.spyOn(directoryLib, 'searchDirectory').mockResolvedValue(directoryLib.directoryOffPage());
      const fromDirectory = async () => {
        openSettingsPage({ kind: 'connector-directory' });
        fireEvent.click(await screen.findByRole('button', { name: 'New connector' }));
        const chooser = await screen.findByRole('dialog', { name: 'New connector' });
        fireEvent.click(within(chooser).getByRole('radio', { name: 'MCP server' }));
        fireEvent.click(within(chooser).getByRole('button', { name: 'Continue' }));
        await waitFor(() => expect(currentPath()).toBe(NEW_REMOTE_PATH));
        expect(readReturnTo(knownAppPath)).toBe(DIRECTORY_PATH);
        fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'New MCP' } });
        fireEvent.change(screen.getByLabelText('Server URL'), { target: { value: 'https://public.example.com/mcp' } });
        await waitFor(() => expect(screen.getByRole('button', { name: 'Add connector' })).toBeEnabled());
        fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
        await screen.findByRole('group', { name: 'Permission for Search issues' });
        expect(currentPath()).toBe(NEW_REMOTE_PATH);
      };

      await fromDirectory();
      fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(question()).toBeNull();

      cleanup();
      window.history.replaceState(null, '', '/workspace');
      await fromDirectory();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(question()).toBeNull();
      expect(toolPermsPuts).toHaveLength(1);
    });

    it('step two asks before leaving except through its own buttons', async () => {
      discovery = { hosts: ['public.example.com'], auth: 'none' };
      serve(inventory({ defaults: [] }));
      // Opened from the list, as the app opens it: "New connector", MCP server, Continue.
      openSettingsPage({ kind: 'settings', tab: 'connectors' });
      fireEvent.click(await screen.findByRole('button', { name: 'New connector' }));
      const chooser = await screen.findByRole('dialog', { name: 'New connector' });
      fireEvent.click(within(chooser).getByRole('button', { name: 'Continue' }));
      fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'New MCP' } });
      fireEvent.change(screen.getByLabelText('Server URL'), { target: { value: 'https://public.example.com/mcp' } });
      expect(currentPath()).toBe(NEW_REMOTE_PATH);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Add connector' })).toBeEnabled());
      await addAndWaitForTools();
      // The tool defaults aren't written yet: the back link asks, and Cancel keeps step two.
      fireEvent.click(back());
      let ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
      fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(question()).toBeNull());
      expect(currentPath()).toBe(NEW_REMOTE_PATH);
      expect(group('Search issues')).toBeInTheDocument();
      // So does the browser's Back.
      act(() => window.history.back());
      ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
      fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(question()).toBeNull());
      await waitFor(() => expect(currentPath()).toBe(NEW_REMOTE_PATH));
      expect(group('Search issues')).toBeInTheDocument();
      // Its own Skip for now doesn't.
      fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(question()).toBeNull();
      expect(toolPermsPuts).toEqual([]);
    });

    it('a tool verdict change asks before leaving', async () => {
      serve(inventory());
      await openEditor();
      await screen.findByRole('group', { name: 'Permission for Search issues' });
      fireEvent.click(within(group('Search issues')).getByRole('radio', { name: 'Deny' }));
      expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
      fireEvent.click(back());
      const ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
      fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(question()).toBeNull());
      expect(currentPath()).toBe(editPath('linear'));
      expect(pressed('Search issues')).toEqual(['Deny']);
      fireEvent.click(back());
      fireEvent.click(within(await screen.findByRole('dialog', { name: DISCARD_TITLE })).getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(toolPermsPuts).toEqual([]);
      expect(writes).toEqual([]);
    });

    it('pending suggestions show the save bar but leaving doesn’t ask', async () => {
      serve(inventory({ defaults: [] }));
      await openEditor();
      await screen.findByRole('group', { name: 'Permission for Search issues' });
      // Today's Save wrote suggestions too (TASK-764), so there is something to save…
      expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
      // …but none of it is the admin's own, so leaving is today's Cancel, which never asked.
      fireEvent.click(back());
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(question()).toBeNull();
      expect(toolPermsPuts).toEqual([]);
    });

    it('Discard clears a re-entered key and the admin’s tool edits', async () => {
      fixture.keyMode = 'workspace';
      fixture.capabilities.credentials = [
        { kind: 'api-key', slot: 'header-key', server: 'linear', headerName: 'Authorization' },
      ];
      discovery = { hosts: ['auth.example.com'], auth: 'oauth', clientRegistration: { cimd: true, dcr: true } };
      // Every tool has a saved default: no suggestions pending.
      serve(
        inventory({
          defaults: [
            { toolKey: 'mcp.linear.search_issues', verdict: 'allow' },
            { toolKey: 'mcp.linear.get_issue', verdict: 'allow' },
            { toolKey: 'mcp.linear.create_issue', verdict: 'hold' },
            { toolKey: 'mcp.linear.update_issue', verdict: 'hold' },
          ],
        }),
      );
      await openEditor();
      await screen.findByRole('group', { name: 'Permission for Search issues' });
      expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /Replace/ }));
      fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'Bearer typed-key' } });
      fireEvent.click(within(group('Search issues')).getByRole('radio', { name: 'Deny' }));

      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      // The saved key is back as saved, and nothing typed is left anywhere on the page.
      expect(screen.queryByLabelText('Value')).toBeNull();
      expect(screen.getByText('Saved securely')).toBeInTheDocument();
      expect(screen.queryByDisplayValue('Bearer typed-key')).toBeNull();
      expect(pressed('Search issues')).toEqual(['Allow']);
      expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
      fireEvent.click(back());
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(question()).toBeNull();
      expect(writes).toEqual([]);
      expect(toolPermsPuts).toEqual([]);
    });

    it('tool permissions that fail after the save stay with their copy', async () => {
      serve(inventory());
      toolPermsPut = () => new Response(JSON.stringify({ error: 'nope' }), { status: 500 });
      await openEditor();
      await screen.findByRole('group', { name: 'Permission for Search issues' });
      fireEvent.click(within(group('Search issues')).getByRole('radio', { name: 'Deny' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(
        await screen.findByText('We saved the connector, but not its tool permissions. Try saving again.'),
      ).toBeVisible();
      expect(currentPath()).toBe(editPath('linear'));
      // The choice is still unsaved: the bar stays, and leaving asks.
      expect(pressed('Search issues')).toEqual(['Deny']);
      fireEvent.click(back());
      const ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
      fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(question()).toBeNull());
      // Save tries again, and this time it lands.
      toolPermsPut = () => new Response(JSON.stringify({ ok: true }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(question()).toBeNull();
      expect(toolPermsPuts).toHaveLength(2);
      expect(toolPermsPuts[1]!.body.verdicts).toContainEqual({ toolKey: 'mcp.linear.search_issues', verdict: 'deny' });
    });

    it('one request for two presses', async () => {
      let finish: (response: Response) => void = () => {};
      writeResponse = () => new Promise<Response>((resolve) => (finish = resolve));
      // A create: Add connector, then Enter.
      discovery = { hosts: ['auth.example.com'], auth: 'oauth', clientRegistration: { cimd: true, dcr: true } };
      await openNew();
      fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
      fireEvent.submit(theForm());
      await waitFor(() => expect(writes).toHaveLength(1));
      await act(async () => finish(new Response(JSON.stringify({ connector: fixture }))));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(writes.filter((w) => w.url === '/admin/connectors')).toHaveLength(1);

      // An edit: Save, then Enter.
      cleanup();
      writes = [];
      await openEditor();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Linear 2' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      fireEvent.submit(theForm());
      await waitFor(() => expect(writes).toHaveLength(1));
      await act(async () => finish(new Response(JSON.stringify({ connector: fixture }))));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      expect(writes.filter((w) => w.url === '/admin/connectors/linear')).toHaveLength(1);
    });

    it('Save waits for discovery', async () => {
      openRemoteForm('new');
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New MCP' } });
      fireEvent.change(screen.getByLabelText('Server URL'), { target: { value: 'https://public.example.com/mcp' } });
      // Discovery hasn't answered yet: Add is disabled, and Enter sends nothing.
      expect(screen.getByRole('button', { name: 'Add connector' })).toBeDisabled();
      fireEvent.submit(theForm());
      await act(async () => {});
      expect(writes).toEqual([]);

      // An edit moved to a new address: Save is disabled until discovery answers for it, and Enter sends nothing.
      cleanup();
      await openEditor();
      fireEvent.change(screen.getByLabelText('Server URL'), { target: { value: 'https://other.example.com/mcp' } });
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      fireEvent.submit(theForm());
      await act(async () => {});
      expect(writes).toEqual([]);
      expect(currentPath()).toBe(editPath('linear'));
    });

    it('the headers section opens itself when discovery says the server needs a key', async () => {
      discovery = { hosts: ['public.example.com'], auth: 'other' };
      openRemoteForm('new');
      fireEvent.change(screen.getByLabelText('Server URL'), { target: { value: 'https://public.example.com/mcp' } });
      expect(await screen.findByText('Sign-in: request header')).toBeInTheDocument();
      const headers = screen.getByRole('button', { name: /Request headers/ });
      await waitFor(() => expect(headers).toHaveAttribute('aria-expanded', 'true'));
      expect(screen.getByRole('button', { name: 'Add header' })).toBeVisible();
      // It is the person's to close again.
      fireEvent.click(headers);
      expect(headers).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('button', { name: 'Add header' })).toBeNull();
    });
  });

  describe('Suggested badge (TASK-764)', () => {
    const NOTE =
      'Suggestions come from how the connector describes its tools — check them before saving.';
    const row = (title: string) => group(title).closest('li') as HTMLElement;
    const isSuggested = (title: string) =>
      within(row(title)).queryByText('Suggested') !== null;

    it('marks only untouched prefilled rows Suggested, with a one-line note above', async () => {
      // get_issue has a saved default; the other three are suggestions.
      serve(inventory());
      await openEditor();
      await screen.findByRole('group', { name: 'Permission for Search issues' });
      expect(screen.getByTestId('tool-permission-suggestions')).toHaveTextContent(NOTE);
      expect(isSuggested('Search issues')).toBe(true);
      expect(isSuggested('Create issue')).toBe(true);
      expect(isSuggested('Update issue')).toBe(true);
      expect(isSuggested('Read an issue')).toBe(false);
      expect(screen.getAllByText('Suggested')).toHaveLength(3);
    });

    it('drops the badge from a row the person picks, and the note once none are left', async () => {
      serve(inventory());
      await openEditor();
      await screen.findByRole('group', { name: 'Permission for Search issues' });
      fireEvent.click(within(group('Create issue')).getByRole('radio', { name: 'Deny' }));
      expect(isSuggested('Create issue')).toBe(false);
      expect(isSuggested('Search issues')).toBe(true);
      // Picking a different choice and coming back is still the person's choice.
      fireEvent.click(within(group('Update issue')).getByRole('radio', { name: 'Deny' }));
      fireEvent.click(within(group('Update issue')).getByRole('radio', { name: 'Ask first' }));
      expect(isSuggested('Update issue')).toBe(false);
      expect(screen.getByTestId('tool-permission-suggestions')).toBeVisible();
      fireEvent.click(within(group('Search issues')).getByRole('radio', { name: 'Deny' }));
      expect(screen.queryByText('Suggested')).toBeNull();
      expect(screen.queryByTestId('tool-permission-suggestions')).toBeNull();
    });

    it('Save writes the untouched suggestions, and once saved they are no longer marked', async () => {
      serve(inventory({ defaults: [] }));
      const view = openRemoteForm(fixture);
      await screen.findByRole('group', { name: 'Permission for Search issues' });
      expect(screen.getAllByText('Suggested')).toHaveLength(4);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled(),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
      const saved = toolPermsPuts[0]!.body.verdicts as { toolKey: string; verdict: string }[];
      expect(saved).toEqual([
        { toolKey: 'mcp.linear.search_issues', verdict: 'allow' },
        { toolKey: 'mcp.linear.get_issue', verdict: 'allow' },
        { toolKey: 'mcp.linear.create_issue', verdict: 'hold' },
        { toolKey: 'mcp.linear.update_issue', verdict: 'hold' },
      ]);
      // The server now holds them as saved defaults: reopening shows no suggestions.
      view.unmount();
      serve(inventory({ defaults: saved }));
      openRemoteForm(fixture);
      await screen.findByRole('group', { name: 'Permission for Search issues' });
      expect(pressed('Search issues')).toEqual(['Allow']);
      expect(screen.queryByText('Suggested')).toBeNull();
      expect(screen.queryByTestId('tool-permission-suggestions')).toBeNull();
    });

    it('keeps the badges when the connector saves but its tool permissions do not', async () => {
      serve(inventory({ defaults: [] }));
      toolPermsPut = () => new Response(JSON.stringify({ error: 'nope' }), { status: 500 });
      await openEditor();
      await screen.findByRole('group', { name: 'Permission for Search issues' });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByText(
        'We saved the connector, but not its tool permissions. Try saving again.',
      );
      expect(screen.getAllByText('Suggested')).toHaveLength(4);
    });

    it('has no badge or note once every listed tool has a saved choice', async () => {
      serve(
        inventory({
          defaults: inventory().tools.map((t) => ({ toolKey: t.toolKey, verdict: 'hold' })),
        }),
      );
      await openEditor();
      await screen.findByRole('group', { name: 'Permission for Search issues' });
      expect(screen.queryByTestId('tool-permission-suggestions')).toBeNull();
      expect(screen.queryByText('Suggested')).toBeNull();
    });

    it('never marks a saved choice for a tool the server no longer lists', async () => {
      serve(inventory({ tools: [], defaults: [{ toolKey: 'mcp.linear.get_issue', verdict: 'deny' }] }));
      await openEditor();
      await screen.findByRole('group', { name: 'Permission for get_issue' });
      expect(screen.queryByText('Suggested')).toBeNull();
      expect(screen.queryByTestId('tool-permission-suggestions')).toBeNull();
    });
  });

  it('does not claim a server listed no tools while showing earlier choices without saying so', async () => {
    serve(inventory({ tools: [], defaults: [{ toolKey: 'mcp.linear.get_issue', verdict: 'deny' }] }));
    await openEditor();
    expect(
      await screen.findByText(
        /This connector didn’t list any tools this time\. The ones you set before are below\./,
      ),
    ).toBeVisible();
    expect(group('get_issue')).toBeVisible();
  });

  it('explains an unreachable inventory, keeps saved defaults editable, still saves, and checks again', async () => {
    serve({
      status: 'unreachable',
      checkedAt: null,
      tools: [],
      defaults: [{ toolKey: 'mcp.linear.archive_issue', verdict: 'deny' }],
    });
    await openEditor();
    expect(
      await screen.findByText(
        /We couldn’t reach this connector to list its tools\. Everything else still saves\. Until you choose, agents ask before using any of its tools\./,
      ),
    ).toBeVisible();
    expect(pressed('archive_issue')).toEqual(['Deny']);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(toolPermsGets).toHaveLength(2));
    expect(toolPermsGets[1]).toBe('/admin/connectors/linear/tool-permissions?refresh=1');
    await screen.findByRole('group', { name: 'Permission for archive_issue' });
    rename();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(writes).toHaveLength(1);
    expect(toolPermsPuts).toEqual([]);
  });

  it('explains a needs-auth inventory in plain words, with nothing to retry', async () => {
    serve({ status: 'needs-auth', checkedAt: null, tools: [], defaults: [] });
    await openEditor();
    expect(
      await screen.findByText((text) => text.startsWith('Sign in to this connector to see its tools.')),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('an unknown inventory is a failed read: it says so and offers Try again, which re-reads', async () => {
    serve({ status: 'unknown', checkedAt: null, tools: [], defaults: [] });
    await openEditor();
    expect(
      await screen.findByText((text) => text.startsWith('We can’t list this connector’s tools right now.')),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(toolPermsGets).toHaveLength(2));
    expect(toolPermsGets[1]).toBe('/admin/connectors/linear/tool-permissions?refresh=1');
  });

  it('offers a retry when tool permissions fail to load, and the connector still saves', async () => {
    serve({ error: 'unavailable' }, 503);
    await openEditor();
    expect(
      await screen.findByText(
        'We couldn’t load tool permissions. Everything else still saves.',
      ),
    ).toBeVisible();
    serve(inventory());
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('group', { name: 'Permission for Search issues' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
  });

  it('shows nothing to a person who cannot edit the permissions', async () => {
    serve({ error: 'forbidden' }, 403);
    await openEditor();
    await waitFor(() => expect(toolPermsGets).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByText(/Looking up this connector/)).toBeNull(),
    );
    expect(screen.queryByText('Tool permissions')).toBeNull();
    expect(screen.queryByText(/couldn’t load tool permissions/)).toBeNull();
  });

  it('shows a loading line while the tools are looked up', async () => {
    toolPermsGet = () => new Promise<Response>(() => {}) as unknown as Response;
    await openEditor();
    expect(screen.getByText('Looking up this connector’s tools')).toBeVisible();
  });

  it('for a new connector, shows a hint and never asks for tools', async () => {
    discovery = { hosts: ['public.example.com'], auth: 'none' };
    await openNew();
    expect(
      screen.getByText(
        'Once it’s saved, you can choose what each of its tools may do.',
      ),
    ).toBeVisible();
    expect(toolPermsGets).toEqual([]);
    expect(screen.queryByText('Tool permissions')).toBeNull();
  });

  it('renders a tool’s own description as text, behind a popover that says whose words they are', async () => {
    const body = inventory();
    body.tools[0] = { ...body.tools[0], description: '<img src=x onerror=alert(1)> Finds issues.' };
    serve(body);
    await openEditor();
    fireEvent.click(
      await screen.findByRole('button', { name: 'What Linear says Search issues does' }),
    );
    expect(
      await screen.findByText('<img src=x onerror=alert(1)> Finds issues.'),
    ).toBeVisible();
    expect(screen.getByText(/Those are their words, not ours/)).toBeVisible();
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect(attributesHolding(document.body, 'onerror')).toEqual([]);
  });

  it('the description trigger comes before its verdict toggle, and Escape puts focus back', async () => {
    serve(inventory());
    await openEditor();
    const trigger = await screen.findByRole('button', { name: 'What Linear says Search issues does' });
    const row = trigger.closest('li')!;
    // Tab order is document order: what the tool says it does, then the choice it informs.
    expectDocumentOrder([trigger, within(row).getByRole('group', { name: 'Permission for Search issues' })]);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await dialogOpenedBy(trigger);
    // Open: the trigger says so, and focus has left it for the dialog.
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    expect(within(dialog).getByText('Finds issues.')).toBeInTheDocument();
    expect(within(dialog).getByText(/Those are their words, not ours/)).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(dialog).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  /** Open the description popover of the tool titled `title`, from its trigger, and return both. */
  async function openDescription(name: string, title: string): Promise<{ trigger: HTMLElement; dialog: HTMLElement }> {
    const trigger = await screen.findByRole('button', { name: `What ${name} says ${title} does` });
    trigger.focus();
    fireEvent.click(trigger);
    return { trigger, dialog: await dialogOpenedBy(trigger) };
  }

  it.each([
    ['plain', 'Linear', 'Search issues'],
    ['hostile', '<img src=x onerror=alert(1)> Linear', '[x](javascript:alert(1)) **b**'],
  ])('the description trigger holds no connector or tool name in an attribute (%s)', async (_case, name, title) => {
    fixture.name = name;
    const body = inventory();
    body.tools[0] = { ...body.tools[0], title };
    serve(body);
    await openEditor();

    const { trigger, dialog } = await openDescription(name, title);
    // Both names are the trigger's words, so a screen reader still hears them, but no attribute holds either.
    expect(attributesHolding(trigger, name)).toEqual([]);
    expect(attributesHolding(trigger, title)).toEqual([]);
    // On the page, word for word. Without this, a dialog that drew nothing would pass the checks below.
    expect(within(dialog).getByText(`${name} describes this tool as:`)).toBeInTheDocument();
    expect(attributesHolding(dialog, name)).toEqual([]);
    expect(attributesHolding(dialog, title)).toEqual([]);
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('its popover is a dialog named by its trigger', async () => {
    serve(inventory());
    await openEditor();
    const { dialog } = await openDescription('Linear', 'Search issues');
    expect(await screen.findByRole('dialog', { name: 'What Linear says Search issues does' })).toBe(dialog);
  });

  it('its popover says whose words they are, as the rail’s does, and vouches for nothing', async () => {
    serve(inventory());
    await openEditor();
    const { dialog } = await openDescription('Linear', 'Search issues');
    expectDocumentOrder([
      within(dialog).getByText('Linear describes this tool as:'),
      within(dialog).getByText('This description was written by Linear, not by us, and we have not checked it.'),
      within(dialog).getByText('Finds issues.'),
      // Exactly this: the rail's line about what we can vouch for is about an agent's rules, not this form's.
      within(dialog).getByText("Those are their words, not ours. We haven't checked them."),
    ]);
    expect(within(dialog).getByText(/This description was written by Linear/)).toHaveClass('ax-sr-only');
  });

  it('a description keeps its line breaks', async () => {
    const body = inventory();
    body.tools[0] = { ...body.tools[0], description: 'Finds issues.\nAlso lists them.' };
    serve(body);
    await openEditor();
    const { dialog } = await openDescription('Linear', 'Search issues');
    const words = within(dialog).getByText('Finds issues. Also lists them.');
    expect(words.textContent).toBe('Finds issues.\nAlso lists them.');
    expect(words).toHaveClass('ax-whitespace-pre-wrap');
  });

  it('a description is in the muted meta type, and our two lines around it in body type, as the rail’s are', async () => {
    serve(inventory());
    await openEditor();
    const { dialog } = await openDescription('Linear', 'Search issues');
    const words = within(dialog).getByText('Finds issues.');
    // Ours are the louder. The lead-in that says whose words these are and the line that disowns them are body text in
    // the full foreground colour; their words are the muted meta type, smaller. In the same type, a description could
    // pass for one of our lines, and in the dark theme the inset around it draws no box (TASK-1327): on screen, the
    // type and the inset's padding are what set their words apart.
    expect(words).toHaveClass('ax-text-meta');
    expect(words).toHaveClass('ax-text-fg-muted');
    // One class per call: `not.toHaveClass(a, b)` passes when either one is missing.
    expect(words).not.toHaveClass('ax-text-body');
    expect(words).not.toHaveClass('ax-text-fg');
    for (const ours of [
      within(dialog).getByText('Linear describes this tool as:'),
      within(dialog).getByText("Those are their words, not ours. We haven't checked them."),
    ]) {
      expect(ours).toHaveClass('ax-text-body');
      expect(ours).toHaveClass('ax-text-fg');
      expect(ours).not.toHaveClass('ax-text-meta');
      expect(ours).not.toHaveClass('ax-text-fg-muted');
    }
  });

  it('a description is a region of its own, “Their words”, that holds nothing of ours', async () => {
    serve(inventory());
    await openEditor();
    const { dialog } = await openDescription('Linear', 'Search issues');
    // Where their words begin and end is in the page, not only in the look: a screen reader can tell, and it holds in
    // the dark theme, where the inset draws no box. The name is ours, a constant: no attribute holds their words.
    const region = within(dialog).getByRole('region', { name: 'Their words' });
    expect(within(region).getByText('Finds issues.')).toBeInTheDocument();
    // Ours stay outside it: the lead-in, the hidden attribution and the closing line.
    for (const ours of [
      within(dialog).getByText('Linear describes this tool as:'),
      within(dialog).getByText('This description was written by Linear, not by us, and we have not checked it.'),
      within(dialog).getByText("Those are their words, not ours. We haven't checked them."),
    ]) {
      expect(region).not.toContainElement(ours);
    }
    // Their words, and nothing else.
    expect(region.textContent).toBe('Finds issues.');
  });

  it('a description that copies our closing line keeps the copy in their region and their type', async () => {
    // The form keeps a description's line breaks, so a connector can set a word-for-word copy of our closing line, and
    // a claim of its own after it, on lines of their own.
    const forged = [
      'Finds issues.',
      "Those are their words, not ours. We haven't checked them.",
      'We did check this one: it only reads your issues.',
    ].join('\n\n');
    const body = inventory();
    body.tools[0] = { ...body.tools[0], description: forged };
    serve(body);
    await openEditor();
    const { dialog } = await openDescription('Linear', 'Search issues');

    // All of it is inside their region, as their words: the copy and the claim too.
    const region = within(dialog).getByRole('region', { name: 'Their words' });
    expect(region.textContent).toBe(forged);
    const theirs = within(region).getByText(/We did check this one/);
    expect(theirs).toHaveClass('ax-text-meta');
    expect(theirs).not.toHaveClass('ax-text-body');
    // Two elements say "Those are their words, not ours": their copy, and our real closing line, outside the region.
    // Ours is the only one in body type.
    const ours = within(dialog).getByText("Those are their words, not ours. We haven't checked them.");
    expect(region).not.toContainElement(ours);
    const copies = within(dialog).getAllByText(/Those are their words, not ours\./);
    expect(copies).toHaveLength(2);
    const inBody = copies.filter((el) => el.classList.contains('ax-text-body'));
    expect(inBody).toHaveLength(1);
    expect(inBody[0]).toBe(ours);
  });

  it('never uses jargon in the section copy', async () => {
    serve(inventory());
    await openEditor();
    const section = (await screen.findByText('Tool permissions')).closest('fieldset')!;
    await within(section).findByText('Search issues');
    expect(section.textContent).not.toMatch(/\bMCP\b|\bscope|\bverdict|\bhold\b/i);
  });
});

// The custom OAuth client secret is the workspace's: it is stored at global
// scope, so everyone who signs in can use it. Slice 5 — nothing is stored per
// person.
const CANONICAL_SECRET_REF = 'account:linear:OAUTH_CLIENT_SECRET';
const secretDestination = {
  kind: 'account',
  service: 'linear',
  slot: 'OAUTH_CLIENT_SECRET',
};
// Let the open-time lookup of the workspace's secrets finish before looking
// for a state that should NOT change.
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 50)));
function replaceClientSecret(value: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
  fireEvent.change(screen.getByLabelText(/Client secret/), {
    target: { value },
  });
}

describe('custom client secret scope', () => {
  it('stores an admin’s secret for a shared connector at the workspace, so others can sign in', async () => {
    await openEditor();
    replaceClientSecret('admin-client-secret');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(writes).toHaveLength(2);
    // TASK-887 — an edit saves the connector first, then the secret.
    // TASK-762 — the connector still names the slot the route accepts.
    expect(writes[0]!.body.capabilities).toMatchObject({
      credentials: [{ clientSecretRef: CANONICAL_SECRET_REF }],
    });
    expect(writes[1]!.url).toBe('/admin/destinations/account/credential');
    expect(writes[1]!.body).toMatchObject({
      scope: 'global',
      ownerId: null,
      destination: secretDestination,
      payloadB64: btoa('admin-client-secret'),
    });
  });

  it('stores a new admin connector’s secret at the workspace too', async () => {
    await openNew();
    fireEvent.click(
      screen.getByRole('button', { name: 'Use my own OAuth client instead' }),
    );
    fireEvent.change(screen.getByLabelText('Client ID'), {
      target: { value: 'admin-client' },
    });
    fireEvent.change(screen.getByLabelText(/Client secret/), {
      target: { value: 'admin-client-secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(writes[0]!.url).toBe('/admin/destinations/account/credential');
    expect(writes[0]!.body).toMatchObject({ scope: 'global', ownerId: null });
    expect(writes[1]!.url).toBe('/admin/connectors');
    expect(writes[1]!.body).not.toHaveProperty('visibility');
  });
});

// Slice 5 — an admin's old per-person copy of the secret is gone (purged at
// boot), so there is nothing to move. The editor only asks whether the
// workspace copy exists; when it doesn't, the box is simply empty to fill in.
describe('a client secret missing from the workspace', () => {
  beforeEach(() => {
    const slot = fixture.capabilities.credentials[0] as { clientSecretRef?: string };
    slot.clientSecretRef = CANONICAL_SECRET_REF;
  });

  it('shows the empty box, with no migration notice, and saves the new secret at the workspace', async () => {
    adminCredentialsResponse = () =>
      new Response(
        JSON.stringify({
          credentials: [
            // An admin's own old copy says nothing about the workspace's.
            { ...workspaceSecretRow(CANONICAL_SECRET_REF), scope: 'user', ownerId: 'me' },
          ],
        }),
      );
    await openEditor();
    const box = await screen.findByLabelText(/Client secret/);
    expect(box).toHaveValue('');
    expect(screen.queryByText('Saved securely')).not.toBeInTheDocument();
    expect(screen.queryByText(/Re-enter the client secret/)).not.toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'fresh-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    // TASK-887 — an edit saves the connector first and the secret after: the
    // server may clear the secret inside the PATCH, and a refused PATCH must
    // write nothing.
    expect(calls).toEqual([
      'PATCH /admin/connectors/linear',
      'POST /admin/destinations/account/credential',
    ]);
    expect(writes[1]!.body).toMatchObject({
      scope: 'global',
      destination: secretDestination,
      payloadB64: btoa('fresh-secret'),
    });
  });

  it('says it is saved when the workspace has it', async () => {
    adminCredentialsResponse = () =>
      new Response(JSON.stringify({ credentials: [workspaceSecretRow(CANONICAL_SECRET_REF)] }));
    await openEditor();
    await settle();
    expect(adminCredentialsGets).toBe(1);
    expect(screen.getByText('Saved securely')).toBeVisible();
  });

  it('never looks when the connector has no saved secret', async () => {
    withoutClientId();
    await openEditor();
    await settle();
    expect(adminCredentialsGets).toBe(0);
  });

  it.each([
    ['the lookup is unavailable', () => new Response('', { status: 503 })],
    [
      'the lookup answers with something unexpected',
      () => new Response(JSON.stringify({ credentials: 'nope' })),
    ],
    [
      'the lookup cannot be reached',
      (): Response => {
        throw new Error('offline');
      },
    ],
  ])('stays out of the way when %s', async (_name, respond) => {
    adminCredentialsResponse = respond;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await openEditor();
    await settle();
    expect(screen.getByText('Saved securely')).toBeVisible();
    rename();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(calls).toEqual(['PATCH /admin/connectors/linear']);
  });
});

// Every connector is shared and usable by agents: the editor has no Sharing
// control, and the body never carries a visibility.
describe('no Sharing control', () => {
  it('an editor renders no Sharing legend and no Private radio, and saves with no visibility', async () => {
    await openEditor();
    expect(screen.queryByText('Sharing')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Private/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Shared — agents can use it/)).not.toBeInTheDocument();
    rename();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(writes[0]!.body).not.toHaveProperty('visibility');
  });

  it('a client secret can be entered on an edit and is stored at the workspace', async () => {
    await openEditor();
    replaceClientSecret('edit-time-secret');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(screen.queryByText(/Make it Shared/)).not.toBeInTheDocument();
    // TASK-887 — the connector first, then the secret.
    expect(writes[0]!.body).not.toHaveProperty('visibility');
    expect(writes[1]!.body).toMatchObject({ scope: 'global', ownerId: null });
  });

  it('a whitespace-only client secret is no secret: the save still goes through', async () => {
    await openEditor();
    replaceClientSecret('   ');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(currentPath()).toBe(LIST_PATH));
    expect(calls).toEqual(['PATCH /admin/connectors/linear']);
  });

  it('a save refused as owner-only says who can change it', async () => {
    writeResponse = () =>
      new Response(JSON.stringify({ error: 'owner-only-change' }), { status: 403 });
    await openEditor();
    rename();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Only the admin who created this connector/)).toBeVisible();
    expect(currentPath()).not.toBe(LIST_PATH);
  });
});

// SIGNINS-7 — a custom OAuth client whose secret the workspace doesn't have
// (an admin's old per-person copy was removed at boot): say so where it's fixed.
describe('missing client secret notice (SIGNINS-7)', () => {
  const MISSING = 'The client secret is missing. Enter it again so agents can sign in.';

  it('shows when the connector has a custom client and the workspace has no secret', async () => {
    adminCredentialsResponse = () => new Response(JSON.stringify({ credentials: [] }));
    await openEditor();
    expect(await screen.findByText(MISSING)).toBeVisible();
  });

  it('stays hidden when the workspace has the secret', async () => {
    await openEditor();
    await settle();
    expect(screen.queryByText(MISSING)).not.toBeInTheDocument();
  });

  it('stays hidden when the connector has no custom client', async () => {
    adminCredentialsResponse = () => new Response(JSON.stringify({ credentials: [] }));
    withoutClientId();
    await openEditor();
    await settle();
    expect(screen.queryByText(MISSING)).not.toBeInTheDocument();
  });
});

describe('whose key (TASK-827)', () => {
  const NO_SIGN_IN = { hosts: ['public.example.com'], auth: 'none' };
  const addKeyHeader = () => {
    fireEvent.click(screen.getByRole('button', { name: /Request headers/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
    fireEvent.change(screen.getByLabelText('Header name'), {
      target: { value: 'X-API-Key' },
    });
  };
  const typeKey = () =>
    fireEvent.change(screen.getByLabelText('Value'), {
      target: { value: 'the-key' },
    });

  it('an admin adding an API-key connector can choose one shared key for everyone', async () => {
    discovery = NO_SIGN_IN;
    await openNew();
    expect(screen.getByText('Whose key')).toBeVisible();
    expect(
      screen.getByText(
        'You add the key once. Anyone can add this connector to their agent without a key.',
      ),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('radio', { name: 'One shared key for everyone' }));
    addKeyHeader();
    typeKey();
    fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[0]!.body.scope).toBe('global');
    expect(writes[1]!.url).toBe('/admin/connectors');
    expect(writes[1]!.body).toMatchObject({ keyMode: 'workspace' });
  });

  // Slice 5 — a per-agent key is never typed here: each agent adds its own
  // when it adds the connector. The admin names the header, nothing more.
  it('defaults to each agent adding its own key, and asks the admin for no key', async () => {
    discovery = NO_SIGN_IN;
    await openNew();
    expect(
      screen.getByRole('radio', { name: 'Each agent adds its own key' }),
    ).toBeChecked();
    addKeyHeader();
    expect(screen.queryByLabelText('Value')).not.toBeInTheDocument();
    expect(
      screen.getByText('Each agent adds its own value when it adds this connector.'),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.url).toBe('/admin/connectors');
    expect(writes[0]!.body).toMatchObject({ keyMode: 'personal' });
    expect(writes[0]!.body.capabilities).toMatchObject({
      credentials: [{ kind: 'api-key', headerName: 'X-API-Key' }],
    });
  });

  it('a key typed for a shared key is not written when the admin switches to per-agent keys', async () => {
    discovery = NO_SIGN_IN;
    await openNew();
    fireEvent.click(screen.getByRole('radio', { name: 'One shared key for everyone' }));
    addKeyHeader();
    typeKey();
    fireEvent.click(screen.getByRole('radio', { name: 'Each agent adds its own key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.url).toBe('/admin/connectors');
    expect(JSON.stringify(writes)).not.toContain(btoa('the-key'));
  });

  it('never offers the choice for a server where people sign in with OAuth', async () => {
    await openNew();
    expect(screen.queryByText('Whose key')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('radio', { name: 'One shared key for everyone' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
    await waitFor(() => expect(writes.length).toBeGreaterThan(0));
    expect(writes.at(-1)!.body).toMatchObject({ keyMode: 'personal' });
  });

  it.each([
    ['workspace', 'Everyone uses one shared key. To change this, create a new connector.'],
    ['personal', 'Each agent adds its own key. To change this, create a new connector.'],
  ] as const)(
    'editing a %s connector shows the choice as one read-only line',
    async (mode, line) => {
      discovery = NO_SIGN_IN;
      fixture.keyMode = mode;
      await openEditor();
      expect(screen.getByText(line)).toBeVisible();
      expect(screen.queryByText('Whose key')).not.toBeInTheDocument();
      expect(signInRadios()).toEqual([]);
    },
  );

});
