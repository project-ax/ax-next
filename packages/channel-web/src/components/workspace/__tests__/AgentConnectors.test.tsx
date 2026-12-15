/**
 * The agent's connector list (TASK-739, connectors-rail slice 6).
 *
 * Pinned: rows are the connector NAME only; slice 3's row menu — Edit (the
 * details view) and Remove from <agent>, led by Sign in again on a row whose
 * sign-in expired (Sign in on one never signed in), or Add key on a row whose
 * key is missing — for whoever may choose the agent's account; a plain member
 * gets only Edit (the same view, within the TASK-809 ceiling). The old flow's Retry, Reconnect, Team key and
 * Remove team sign-in are never drawn. Removing asks first, never drops a
 * row the server still has, and never says anyone was signed out. The empty
 * state; "+ Add" / "Add connector" open the Add subview (TASK-740).
 *
 * TASK-741 (slice 8): an errored row wears ONE red mark after its name; the
 * reason is the row's description, read with its title (the mark itself is
 * decorative and does nothing).
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { workspaceApi, WorkspaceApiError, type AgentDetail } from '@/lib/workspace-api';
import { BeginOAuthError, beginOAuth, getOAuthStatus } from '@/lib/connectors-oauth';
import type { AgentConnectorRow, AgentConnectorToolsRead } from '@/lib/workspace-types';
import type { AuthUser } from '@/lib/auth';
import { UserProvider } from '@/lib/user-context';
import { AgentSettings } from '../AgentSettings';
import { rail } from './rail-fixture';
import { OAUTH_MESSAGE_TYPE } from '@/lib/oauth-callback-bridge';

/** The title of the row an icon sits in, only if the icon comes after it: the icon is "right after its name". */
function rowTitleBefore(icon: HTMLElement): string | null | undefined {
  const title = icon.closest('li')?.querySelector('button');
  if (title == null) return undefined;
  return title.compareDocumentPosition(icon) & Node.DOCUMENT_POSITION_FOLLOWING ? title.textContent : undefined;
}

/** The status mark in the row whose title button is `name`: a decorative svg carrying `data-tone`. */
function rowMark(name: string): HTMLElement {
  const title = screen.getByRole('button', { name });
  const mark = title.closest('li')?.querySelector<HTMLElement>('[data-tone]');
  if (mark == null) throw new Error(`no status mark in the ${name} row`);
  return mark;
}

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      rail: vi.fn(),
      revokeGrant: vi.fn(),
      abilities: vi.fn(),
      setAbility: vi.fn(),
      connectors: vi.fn(),
      removeConnector: vi.fn(),
      connectorTools: vi.fn(),
      setToolVerdict: vi.fn(),
    },
  };
});

vi.mock('@/lib/connectors-oauth', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/connectors-oauth');
  return {
    ...actual,
    getOAuthStatus: vi.fn(async () => 'needs-reconnect'),
    beginOAuth: vi.fn(),
  };
});

const connectorsMock = vi.mocked(workspaceApi.connectors);
const removeMock = vi.mocked(workspaceApi.removeConnector);
const railMock = vi.mocked(workspaceApi.rail);

const ROWS: AgentConnectorRow[] = [
  { id: 'linear', name: 'Linear', source: 'attached', editable: true, health: 'ok', removable: true },
  { id: 'gmail', name: 'Gmail', source: 'attached', editable: false, health: 'ok', removable: true },
];

function detail(): AgentDetail {
  return {
    agent: {
      id: 'a-quill',
      name: 'Quill',
      state: 'resting',
      now: null,
      counter: null,
      startedAt: null,
      stoppedReason: null,
    },
    conversationId: null,
    thread: [],
    decisions: { status: 'ok' },
    past: [],
    memory: { rules: { status: 'unavailable', doc: null } },
  };
}

const ADMIN: AuthUser = { id: 'u-admin', email: 'admin@example.com', name: 'Ada', role: 'admin' };

/** Rendered with no signed-in user unless one is given (useUser() → null). */
function renderTab(user?: AuthUser) {
  const tab = (
    <AgentSettings agent={detail().agent} section="connectors" onSection={vi.fn()} onBack={vi.fn()} stacked startOnList={false} busy={false} instructions={null} memory={null} />
  );
  return render(user ? <UserProvider value={user}>{tab}</UserProvider> : tab);
}

async function openMenu(name: string) {
  const trigger = await screen.findByRole('button', { name: `Actions for ${name}` });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  return screen.findByRole('menu');
}

beforeEach(() => {
  vi.clearAllMocks();
  railMock.mockResolvedValue(rail());
  vi.mocked(workspaceApi.abilities).mockResolvedValue({
    abilities: { webSearch: true, readPages: true, runCode: true },
  });
  connectorsMock.mockResolvedValue({ connectors: ROWS, shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false });
});

describe('connector list', () => {
  it('shows full-width connector rows with a status and a details action', async () => {
    renderTab();
    expect(await screen.findByText('Linear')).toBeTruthy();
    expect(screen.getByText('Gmail')).toBeTruthy();
    const heading = screen.getByRole('heading', { level: 2, name: 'Connectors' });
    expect(heading.textContent).toBe('Connectors');
    expect(screen.getAllByText('Ready to use')).toHaveLength(2);
    // One named list; each row's single primary action (its title) opens the details view.
    const list = screen.getByRole('list', { name: 'Quill’s connectors' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByRole('button', { name: 'Linear' })).toBeTruthy();
    expect(within(list).getByRole('button', { name: 'Gmail' })).toBeTruthy();
    expect(connectorsMock).toHaveBeenCalledWith('a-quill');
  });

  it('draws "+ Add" beside the heading, and it opens the Add subview (TASK-740)', async () => {
    renderTab();
    await screen.findByText('Linear');
    fireEvent.click(screen.getByRole('button', { name: 'Add connector' }));
    expect(await screen.findByRole('heading', { name: 'Add a connector' })).toBeTruthy();
  });

  it('says it could not read the list rather than showing an empty one', async () => {
    connectorsMock.mockRejectedValue(new WorkspaceApiError('/agents/a-quill/connectors', 500));
    renderTab();
    expect(await screen.findByText(/couldn’t read Quill’s connectors/)).toBeTruthy();
    expect(screen.queryByText(/No connectors yet/)).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('Try again after a failed list read re-reads it', async () => {
    connectorsMock.mockRejectedValueOnce(new WorkspaceApiError('/agents/a-quill/connectors', 500));
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Linear')).toBeTruthy();
    expect(connectorsMock).toHaveBeenCalledTimes(2);
  });
});

const NS = 'c0123456789';
function toolsRead(): AgentConnectorToolsRead {
  return {
    connector: { id: 'linear', name: 'Linear', access: 'personal' },
    status: 'ok',
    checkedAt: '2026-10-02T10:00:00.000Z',
    possiblyIncomplete: false,
    tools: [
      {
        toolKey: `mcp.${NS}.Search issues`,
        title: 'Search issues',
        description: '',
        readOnly: true,
        outward: null,
        verdict: 'allow',
        ceiling: 'allow',
      },
      {
        toolKey: `mcp.${NS}.Create issue`,
        title: 'Create issue',
        description: '',
        readOnly: false,
        outward: true,
        verdict: 'hold',
        ceiling: 'allow',
      },
    ],
  };
}

/** Every menu item's text, in order. */
async function menuItems(name: string) {
  const menu = await openMenu(name);
  return within(menu)
    .getAllByRole('menuitem')
    .map((i) => i.textContent);
}

/** Slice 3 — the old flow's items, which no state may ever draw again. */
const GONE = /Retry|Reconnect|Team key|Remove team sign-in|View details|Edit permissions/;

describe('row menu (slice 3: Edit and Remove, plus a fix when needed)', () => {
  it('a healthy row’s menu is exactly Edit and Remove from <agent>', async () => {
    renderTab();
    expect(await menuItems('Linear')).toEqual(['Edit', 'Remove from Quill']);
  });

  it('is the same for a connector this person cannot edit — never the Settings editor', async () => {
    renderTab();
    const menu = await openMenu('Gmail');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Edit',
      'Remove from Quill',
    ]);
    expect(within(menu).queryByText('Edit connector')).toBeNull();
  });

  it('Edit opens the details view, whose per-tool choices write the verdict', async () => {
    const toolsMock = vi.mocked(workspaceApi.connectorTools);
    const setMock = vi.mocked(workspaceApi.setToolVerdict);
    toolsMock.mockResolvedValue(toolsRead());
    setMock.mockResolvedValue({
      tool: { toolKey: `mcp.${NS}.Create issue`, verdict: 'deny', ceiling: 'allow' },
    });
    renderTab();
    const menu = await openMenu('Linear');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Edit' }));
    // The details subview, not a dialog.
    await screen.findByRole('button', { name: 'Connectors' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toolsMock).toHaveBeenCalledWith('a-quill', 'linear', false);
    expect(await screen.findByText('Search issues')).toBeTruthy();
    const create = screen.getByRole('group', { name: 'What it may do with Create issue' });
    fireEvent.click(within(create).getByRole('radio', { name: 'Deny' }));
    await waitFor(() =>
      expect(setMock).toHaveBeenCalledWith('a-quill', 'linear', `mcp.${NS}.Create issue`, 'deny'),
    );
  });

  it('the details view’s own menu has no Edit — the view already is it', async () => {
    vi.mocked(workspaceApi.connectorTools).mockResolvedValue(toolsRead());
    renderTab();
    const menu = await openMenu('Linear');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Edit' }));
    await screen.findByRole('button', { name: 'Connectors' });
    expect(await menuItems('Linear')).toEqual(['Remove from Quill']);
  });

  it('an expired row leads with Sign in again', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [{ ...ROWS[1]!, health: 'needs-reconnect' }],
      shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false,
    });
    renderTab();
    expect(await menuItems('Gmail')).toEqual(['Sign in again', 'Edit', 'Remove from Quill']);
  });

  // Ruling: never signed in → "Sign in"; only an expired row says "again".
  it('the row Sign in action opens the existing agent sign-in dialog', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [{ ...ROWS[1]!, health: 'needs-sign-in', setup: 'sign-in' }],
      shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false,
    });
    vi.mocked(getOAuthStatus).mockResolvedValue('not-connected');
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Sign in to Gmail' })).toBeTruthy();
    expect(within(dialog).getByText('Sign in and Quill can use Gmail.')).toBeTruthy();
  });

  it('a row never signed in leads with Sign in', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [{ ...ROWS[1]!, health: 'needs-sign-in', setup: 'sign-in' }],
      shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false,
    });
    renderTab();
    expect(await menuItems('Gmail')).toEqual(['Sign in', 'Edit', 'Remove from Quill']);
  });

  it('a missing key leads with Add key', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [{ ...ROWS[1]!, health: 'needs-sign-in', setup: 'add-key' }],
      shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false,
    });
    renderTab();
    expect(await menuItems('Gmail')).toEqual(['Add key', 'Edit', 'Remove from Quill']);
  });

  it('an unreachable row offers no fix: there is nothing to retry from here', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [{ ...ROWS[1]!, health: 'unreachable' }],
      shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false,
    });
    renderTab();
    expect(await screen.findByText('Can’t reach it')).toBeVisible();
    expect(await menuItems('Gmail')).toEqual(['Edit', 'Remove from Quill']);
  });

  it.each([
    ['ok', {}],
    ['needs-reconnect', {}],
    ['needs-reconnect (team)', { sharedSignIn: true as const }],
    ['needs-sign-in', { setup: 'sign-in' as const }],
    ['needs-sign-in', { setup: 'add-key' as const }],
    ['needs-sign-in', { setup: 'ask-admin' as const }],
    ['unreachable', {}],
    ['not-loaded', {}],
  ])('never draws Retry, Reconnect, Team key or Remove team sign-in (%s %j)', async (label, extra) => {
    const health = label.split(' ')[0] as AgentConnectorRow['health'];
    for (const shared of [false, true]) {
      for (const sharedCredentials of shared ? [true, false] : [false]) {
        cleanup();
        connectorsMock.mockResolvedValue({
          connectors: [{ ...ROWS[0]!, health, ...extra }],
          shared,
          connectorsSupported: true,
          manageable: true,
          sharedCredentials,
        });
        renderTab();
        const menu = await openMenu('Linear');
        expect(menu.textContent ?? '').not.toMatch(GONE);
      }
    }
  });
});

// Slice 3 — "Sign in again" is the agent's own sign-in: the popup begins as a
// sign-in-again on THIS agent, and a success re-reads the list.
describe('Sign in again', () => {
  const beginMock = vi.mocked(beginOAuth);
  const statusMock = vi.mocked(getOAuthStatus);

  it('begins a sign-in-again on this agent, and finishing it re-reads the list', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [{ ...ROWS[1]!, health: 'needs-reconnect' }],
      shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false,
    });
    beginMock.mockResolvedValue({ authorizationUrl: 'https://auth.example/authorize' });
    statusMock.mockResolvedValue('needs-reconnect');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      renderTab();
      const menu = await openMenu('Gmail');
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Sign in again' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByRole('heading', { name: 'Sign in to Gmail again' })).toBeTruthy();
      await waitFor(() =>
        expect(statusMock).toHaveBeenCalledWith({ connectorId: 'gmail', agentId: 'a-quill' }),
      );
      // "Sign in again" wording all the way through — never "Reconnect".
      expect(await within(dialog).findByText('Sign-in expired')).toBeTruthy();
      expect(within(dialog).queryByText(/Reconnect/)).toBeNull();
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Sign in again' }));
      await waitFor(() => expect(beginMock).toHaveBeenCalledTimes(1));
      expect(beginMock).toHaveBeenCalledWith({ connectorId: 'gmail', agentId: 'a-quill', mode: 'sign-in-again' });
    } finally {
      open.mockRestore();
    }
  });

  it('the sign-in dialog has a Cancel button and the access notice', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [{ ...ROWS[1]!, health: 'needs-reconnect' }],
      shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false,
    });
    statusMock.mockResolvedValue('needs-reconnect');
    renderTab();
    const menu = await openMenu('Gmail');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Sign in again' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('connector-access-notice')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('connecting closes the dialog and re-reads the list', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [{ ...ROWS[1]!, health: 'needs-reconnect' }],
      shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false,
    });
    beginMock.mockResolvedValue({ authorizationUrl: 'https://auth.example/authorize' });
    statusMock.mockResolvedValue('needs-reconnect');
    const open = vi.spyOn(window, 'open').mockReturnValue({ closed: false, close: vi.fn() } as unknown as Window);
    try {
      renderTab();
      const menu = await openMenu('Gmail');
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Sign in again' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Sign in again' }));
      await waitFor(() => expect(beginMock).toHaveBeenCalledTimes(1));
      // Rows are read when the tab mounts: count only the re-read the connect causes.
      const before = connectorsMock.mock.calls.length;
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: { type: OAUTH_MESSAGE_TYPE, connector: 'gmail', oauth: 'success' },
        }),
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect(connectorsMock.mock.calls.length).toBe(before + 1));
    } finally {
      open.mockRestore();
    }
  });

  it('a row never signed in opens "Sign in to <name>", and its button says Sign in', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [{ ...ROWS[1]!, health: 'needs-sign-in', setup: 'sign-in' }],
      shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false,
    });
    beginMock.mockResolvedValue({ authorizationUrl: 'https://auth.example/authorize' });
    statusMock.mockResolvedValue('not-connected');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      renderTab();
      const menu = await openMenu('Gmail');
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Sign in' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByRole('heading', { name: 'Sign in to Gmail' })).toBeTruthy();
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Sign in' }));
      await waitFor(() => expect(beginMock).toHaveBeenCalledTimes(1));
      expect(beginMock).toHaveBeenCalledWith({ connectorId: 'gmail', agentId: 'a-quill', mode: 'sign-in-again' });
      // (The popup is blocked here, so only the button and title are pinned.)
      expect(within(dialog).queryByRole('button', { name: /again|Reconnect/ })).toBeNull();
    } finally {
      open.mockRestore();
    }
  });

  it('a refusal because the connector left the agent says so, in our words', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [{ ...ROWS[1]!, health: 'needs-reconnect' }],
      shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false,
    });
    statusMock.mockResolvedValue('needs-reconnect');
    beginMock.mockRejectedValue(new BeginOAuthError(409, 'not-on-agent', 'not-on-agent'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderTab();
    const menu = await openMenu('Gmail');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Sign in again' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Sign in again' }));
    expect(
      await within(dialog).findByText("This connector isn't on this agent any more."),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/Please try again/)).toBeNull();
    warn.mockRestore();
  });

  it('on a team agent, its admin is asked first — everyone will act as the signer', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [{ ...ROWS[1]!, health: 'needs-reconnect', sharedSignIn: true }],
      shared: true, connectorsSupported: true, manageable: true, sharedCredentials: true,
    });
    renderTab();
    expect(await screen.findByText('Team sign-in expired')).toBeVisible();
    const menu = await openMenu('Gmail');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Sign in again' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Sign in, and Quill will use your Gmail account for everyone who uses this agent.')).toBeTruthy();
    expect(await within(dialog).findByText(/^Signing in lets this agent use your .+ account for everyone who uses this agent\./)).toBeTruthy();
  });
});

describe('remove', () => {
  // A modal menu here leaves the page unclickable after its dialog removes
  // the trigger (production, 2026-10-19).
  it('the connector menu never locks the page', async () => {
    renderTab();
    const menu = await openMenu('Linear');
    expect(within(menu).getAllByRole('menuitem')).not.toHaveLength(0);
    expect(document.body.style.pointerEvents).not.toBe('none');
  });

  it('asks first, and Keep it changes nothing', async () => {
    renderTab();
    const menu = await openMenu('Linear');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remove from Quill' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Remove Linear from Quill?')).toBeTruthy();
    // Remove deletes this agent's sign-in and keys for it too: it says so.
    expect(within(dialog).getByText(/including its sign-in and keys/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(removeMock).not.toHaveBeenCalled();
  });

  it('removes on confirm, then draws what the server re-read and refreshes the rail', async () => {
    removeMock.mockResolvedValue({ removed: true, cleanup: 'complete' });
    renderTab();
    const menu = await openMenu('Linear');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remove from Quill' }));
    const dialog = await screen.findByRole('dialog');
    const railReads = railMock.mock.calls.length;
    connectorsMock.mockResolvedValue({ connectors: [ROWS[1]!], shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByText('Linear')).toBeNull());
    expect(removeMock).toHaveBeenCalledWith('a-quill', 'linear');
    expect(screen.getByText('Gmail')).toBeTruthy();
    // The rail's grants are re-read: the connector's approved access went too.
    await waitFor(() => expect(railMock.mock.calls.length).toBeGreaterThan(railReads));
  });

  // The row's ⋯ that opened the confirmation goes with the row, so focus parks on the tab's Add connector.
  it('after a removal, focus lands on Add connector above the rows that are left', async () => {
    removeMock.mockResolvedValue({ removed: true, cleanup: 'complete' });
    renderTab();
    const menu = await openMenu('Linear');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remove from Quill' }));
    const dialog = await screen.findByRole('dialog');
    connectorsMock.mockResolvedValue({ connectors: [ROWS[1]!], shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByText('Linear')).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add connector' })).toHaveFocus());
  });

  it('after removing the last one, focus lands on the empty state’s Add connector', async () => {
    removeMock.mockResolvedValue({ removed: true, cleanup: 'complete' });
    connectorsMock.mockResolvedValue({ connectors: [ROWS[0]!], shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false });
    renderTab();
    const menu = await openMenu('Linear');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remove from Quill' }));
    const dialog = await screen.findByRole('dialog');
    connectorsMock.mockResolvedValue({ connectors: [], shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('No connectors yet')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add connector' })).toHaveFocus());
  });

  it('keeps the row and says nothing changed when the remove fails', async () => {
    removeMock.mockRejectedValue(new WorkspaceApiError('/agents/a-quill/connectors/linear', 500));
    renderTab();
    const menu = await openMenu('Linear');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remove from Quill' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText(/couldn’t remove Linear just now\. Nothing changed\./)).toBeTruthy();
    expect(screen.getByText('Linear')).toBeTruthy();
  });

  it('says so when the connector went but some cleanup did not', async () => {
    removeMock.mockResolvedValue({ removed: true, cleanup: 'partial' });
    renderTab();
    const menu = await openMenu('Linear');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remove from Quill' }));
    connectorsMock.mockResolvedValue({ connectors: [ROWS[1]!], shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false });
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
    // Neutral: the step that failed may be the sign-in or key cleanup, not
    // only approved access.
    expect(
      await screen.findByText('Removed Linear. Some of Linear’s details couldn’t be cleaned up.'),
    ).toBeTruthy();
    expect(screen.queryByText(/approved/)).toBeNull();
  });

  // Slice 3 — Remove deletes the agent's own sign-in; nobody is signed out of
  // anything, so there is nothing to say about it — even if an old server says so.
  it('shows no signed-out notice', async () => {
    removeMock.mockResolvedValue({ removed: true, cleanup: 'complete', signedOut: true } as never);
    renderTab();
    const menu = await openMenu('Linear');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remove from Quill' }));
    connectorsMock.mockResolvedValue({ connectors: [ROWS[1]!], shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false });
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByText('Linear')).toBeNull());
    expect(screen.queryByText(/signed you out|sign you out/)).toBeNull();
  });
});

// TASK-798 / slice 3 — on a team agent the account is the agent's, and only
// a team admin may choose it: everyone else sees who it acts as, with no
// actions. A plain member keeps Edit (the details view, within the ceiling).
describe('a member on a team agent', () => {
  const MEMBER_ROWS: AgentConnectorRow[] = [
    { id: 'linear', name: 'Linear', source: 'attached', editable: true, health: 'ok', removable: false },
    { id: 'gmail', name: 'Gmail', source: 'attached', editable: false, health: 'needs-sign-in', setup: 'ask-owner', removable: false },
    { id: 'notion', name: 'Notion', source: 'attached', editable: false, health: 'needs-reconnect', removable: false },
    { id: 'jira', name: 'Jira', source: 'attached', editable: false, health: 'needs-reconnect', sharedSignIn: true, removable: false },
    // An older server may still say add-key to a member: the rail decides too.
    { id: 'brave', name: 'Brave', source: 'attached', editable: false, health: 'needs-sign-in', setup: 'add-key', removable: false },
  ];
  const ASK_OWNER = 'Ask the agent’s owner to set it up';
  const EXPIRED_ASK_OWNER = 'Sign-in expired. Ask the agent’s owner to sign in again.';

  function asMember(connectors: AgentConnectorRow[] = MEMBER_ROWS) {
    connectorsMock.mockResolvedValue({ connectors, shared: true, connectorsSupported: true, manageable: false, sharedCredentials: false });
  }

  it('offers no "+ Add"', async () => {
    asMember();
    renderTab();
    await screen.findByText('Linear');
    expect(screen.queryByRole('button', { name: 'Add connector' })).toBeNull();
  });

  it('offers no "Add connector" in the empty state, and does not tell them to add one', async () => {
    asMember([]);
    renderTab();
    expect(await screen.findByText('No connectors yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add connector' })).toBeNull();
    expect(screen.getByText(/Ask the agent’s owner/)).toBeTruthy();
    expect(screen.queryByText(/Connect a tool like Linear/)).toBeNull();
  });

  it.each(['Linear', 'Gmail', 'Notion', 'Jira', 'Brave'])(
    // Ruling: "Edit" for everyone — the view is editable within the
    // TASK-809 ceiling, so "View details" would mislead.
    '%s: only Edit — no Sign in again, Add key or Remove',
    async (name) => {
      asMember();
      renderTab();
      expect(await menuItems(name)).toEqual(['Edit']);
    },
  );

  it('an ask-owner row wears the neutral mark, and its title is described by who can set it up', async () => {
    asMember();
    renderTab();
    expect(await screen.findByText(ASK_OWNER)).toBeVisible();
    const mark = rowMark('Gmail');
    expect(rowTitleBefore(mark)).toBe('Gmail');
    expect(mark.getAttribute('data-tone')).toBe('neutral');
    expect(screen.queryByRole('button', { name: ASK_OWNER })).toBeNull();
    expect(screen.getByRole('button', { name: 'Gmail' })).toHaveAccessibleDescription(ASK_OWNER);
  });

  it('an expired sign-in — theirs or the team’s — says who can fix it', async () => {
    asMember();
    renderTab();
    expect(await screen.findAllByText(EXPIRED_ASK_OWNER)).toHaveLength(2);
    expect(['Notion', 'Jira'].map((n) => rowTitleBefore(rowMark(n)))).toEqual(['Notion', 'Jira']);
    expect(screen.queryByRole('button', { name: EXPIRED_ASK_OWNER })).toBeNull();
    for (const n of ['Notion', 'Jira']) {
      expect(screen.getByRole('button', { name: n })).toHaveAccessibleDescription(EXPIRED_ASK_OWNER);
    }
  });

  it('Edit opens the details view, with no setup button', async () => {
    asMember([MEMBER_ROWS[4]!]);
    vi.mocked(workspaceApi.connectorTools).mockResolvedValue(toolsRead());
    renderTab();
    const menu = await openMenu('Brave');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Edit' }));
    await screen.findByRole('button', { name: 'Connectors' });
    expect(screen.queryByRole('button', { name: /^(Sign in|Add key)$/ })).toBeNull();
    // Nothing for them in the details view's menu either: no ⋯ at all.
    expect(screen.queryByRole('button', { name: 'Actions for Brave' })).toBeNull();
  });

  it('a workspace admin who is not the team’s admin may remove, but not sign in', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [{ id: 'gmail', name: 'Gmail', source: 'attached', editable: false, health: 'needs-reconnect', sharedSignIn: true, removable: true }],
      shared: true, connectorsSupported: true, manageable: true, sharedCredentials: false,
    });
    renderTab();
    expect(await screen.findByText(EXPIRED_ASK_OWNER)).toBeVisible();
    expect(await menuItems('Gmail')).toEqual(['Edit', 'Remove from Quill']);
  });

  it('the team’s admin gets Add, Sign in, Add key and Remove', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [
        { id: 'linear', name: 'Linear', source: 'attached', editable: true, health: 'ok', removable: true },
        { id: 'gmail', name: 'Gmail', source: 'attached', editable: false, health: 'needs-sign-in', setup: 'sign-in', removable: true },
        { id: 'brave', name: 'Brave', source: 'attached', editable: false, health: 'needs-sign-in', setup: 'add-key', removable: true },
      ],
      shared: true,
      connectorsSupported: true,
      manageable: true, sharedCredentials: true,
    });
    renderTab();
    await screen.findByText('Linear');
    expect(screen.getByRole('button', { name: 'Add connector' })).toBeTruthy();
    expect(await menuItems('Gmail')).toEqual(['Sign in', 'Edit', 'Remove from Quill']);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(await menuItems('Brave')).toEqual(['Add key', 'Edit', 'Remove from Quill']);
  });
});

describe('empty state', () => {
  it('says there are no connectors yet, with the copy and "Add connector"', async () => {
    connectorsMock.mockResolvedValue({ connectors: [], shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false });
    renderTab();
    expect(await screen.findByText('No connectors yet')).toBeTruthy();
    expect(
      screen.getByText('Connect a tool like Linear or Gmail and Quill can work in it for you.'),
    ).toBeTruthy();
    // The empty state's own button, not a second "+ Add" in the header.
    expect(screen.getByRole('button', { name: 'Add connector' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Add connector' })).toHaveLength(1);
    // No count when there is nothing to count.
    expect(screen.getByRole('heading', { level: 2, name: 'Connectors' }).textContent).toBe(
      'Connectors',
    );
  });
});

describe('connector health (TASK-741)', () => {
  const ERRORED: AgentConnectorRow[] = [
    { id: 'linear', name: 'Linear', source: 'attached', editable: true, health: 'ok', removable: true },
    { id: 'gmail', name: 'Gmail', source: 'attached', editable: false, health: 'needs-reconnect', removable: true },
    { id: 'slack', name: 'Slack', source: 'attached', editable: true, health: 'unreachable', removable: true },
  ];

  beforeEach(() => {
    connectorsMock.mockResolvedValue({ connectors: ERRORED, shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false });
  });

  it('puts ONE mark after an errored name, and the reason as the row’s visible status', async () => {
    renderTab();
    expect(await screen.findByText('Sign-in expired')).toBeVisible();
    expect(screen.getByText('Can’t reach it')).toBeVisible();
    // Right after the name, inside the same row.
    expect(rowTitleBefore(rowMark('Gmail'))).toBe('Gmail');
    expect(rowTitleBefore(rowMark('Slack'))).toBe('Slack');
    expect(rowMark('Gmail').getAttribute('data-tone')).toBe('danger');
    expect(rowMark('Slack').getAttribute('data-tone')).toBe('danger');
    // The mark is not a control: the reason is not a button's name any more.
    expect(screen.queryByRole('button', { name: 'Sign-in expired' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Can’t reach it' })).toBeNull();
  });

  it('the reason is the row title’s description, so a screen reader hears it with the name', async () => {
    renderTab();
    await screen.findByText('Sign-in expired');
    expect(screen.getByRole('button', { name: 'Gmail' })).toHaveAccessibleDescription(/Sign-in expired/);
  });

  // TASK-756 — a team agent's shared sign-in is the team's, not this person's.
  it('names a shared expired sign-in as the team’s', async () => {
    connectorsMock.mockResolvedValue({
      connectors: [
        { id: 'gmail', name: 'Gmail', source: 'attached', editable: false, health: 'needs-reconnect', sharedSignIn: true, removable: true },
      ],
      shared: true,
      connectorsSupported: true, manageable: true, sharedCredentials: true,
    });
    renderTab();
    expect(await screen.findByText('Team sign-in expired')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Gmail' })).toHaveAccessibleDescription(/Team sign-in expired/);
    expect(screen.queryByText('Sign-in expired')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Team sign-in expired' })).toBeNull();
  });
});

describe("a connector a session can't fully load (TASK-745)", () => {
  const NOT_LOADED: AgentConnectorRow[] = [
    { id: 'linear', name: 'Linear', source: 'attached', editable: true, health: 'not-loaded', removable: true },
    { id: 'gmail', name: 'Gmail', source: 'attached', editable: false, health: 'not-loaded', removable: true },
  ];

  beforeEach(() => {
    connectorsMock.mockResolvedValue({ connectors: NOT_LOADED, shared: false, connectorsSupported: true, manageable: true, sharedCredentials: false });
  });

  const ASK_ADMIN = 'Couldn’t load it. Ask a workspace admin to fix it.';
  const FIX_IN_SETTINGS = 'Couldn’t load it. Fix it in Admin › Connectors.';

  it('wears the error mark after its name; someone who isn’t an admin is told to ask one — even for a connector they may edit', async () => {
    renderTab();
    expect(await screen.findAllByText(ASK_ADMIN)).toHaveLength(2);
    expect(['Linear', 'Gmail'].map((n) => rowTitleBefore(rowMark(n)))).toEqual(['Linear', 'Gmail']);
    expect(rowMark('Linear').getAttribute('data-tone')).toBe('danger');
    expect(screen.queryByRole('button', { name: ASK_ADMIN })).toBeNull();
    // The old advice pointed at a menu item the rail no longer has.
    expect(screen.queryByRole('button', { name: /Edit connector/ })).toBeNull();
    // No jargon reaches the person.
    expect(document.body.textContent ?? '').not.toMatch(/MCP|namespace/i);
  });

  it('a workspace admin is pointed at Admin › Connectors, whether or not the row is editable', async () => {
    renderTab(ADMIN);
    expect(await screen.findAllByText(FIX_IN_SETTINGS)).toHaveLength(2);
    expect(['Linear', 'Gmail'].map((n) => rowTitleBefore(rowMark(n)))).toEqual(['Linear', 'Gmail']);
    expect(screen.queryByText(ASK_ADMIN)).toBeNull();
  });

  it('the reason is the row title’s description', async () => {
    renderTab(ADMIN);
    await screen.findAllByText(FIX_IN_SETTINGS);
    expect(screen.getByRole('button', { name: 'Linear' })).toHaveAccessibleDescription(FIX_IN_SETTINGS);
  });

  it('offers no fix — signing in again would not fix it — and no Edit connector', async () => {
    renderTab();
    let menu = await openMenu('Linear');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Edit',
      'Remove from Quill',
    ]);
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    menu = await openMenu('Gmail');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Edit',
      'Remove from Quill',
    ]);
  });
});

describe("an agent whose model can't use connectors (TASK-761)", () => {
  const NOTICE = 'Quill’s model can’t use connectors yet, so nothing here applies to Quill for now.';

  it('says so plainly and offers no Add, while still listing what is there', async () => {
    connectorsMock.mockResolvedValue({ connectors: ROWS, shared: false, connectorsSupported: false, manageable: true, sharedCredentials: false });
    renderTab();
    expect(await screen.findByText(NOTICE)).toBeTruthy();
    expect(screen.getByText('Linear')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add connector' })).toBeNull();
  });

  it('replaces the empty state (and its "Add connector") with the same notice', async () => {
    connectorsMock.mockResolvedValue({ connectors: [], shared: false, connectorsSupported: false, manageable: true, sharedCredentials: false });
    renderTab();
    expect(await screen.findByText(NOTICE)).toBeTruthy();
    expect(screen.queryByText('No connectors yet')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add connector' })).toBeNull();
  });

  it('shows no notice for an agent that can use them', async () => {
    renderTab();
    await screen.findByText('Linear');
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.getByRole('button', { name: 'Add connector' })).toBeTruthy();
  });
});
