/**
 * TASK-1093 — coming back from Slack's Allow page.
 *
 * @ax/channel-slack's OAuth callback sends the admin's browser to
 * `/?slack=connected|cancelled|failed`. The app reads that once, takes it out
 * of the address bar, says what happened in a toast and opens Admin › Slack,
 * where the tab shows how things stand. Only an admin can have started an
 * install, so for anyone else the word is cleaned away and nothing else
 * happens: a link someone sends round can't make the app announce a
 * connection.
 *
 * The real `App`, `AdminShell` and `WorkspaceShell` mount here; their data
 * layers are mocked (the same mocks as `settings-return-focus.test.tsx`), and
 * so is Slack's (its requests are pinned in `admin-slack.test.tsx`).
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { getSession, type AuthSession } from '../lib/auth';
import { fetchBootstrapStatus } from '../lib/bootstrap-status';
import { fetchSlackStatus } from '../lib/slack-admin';
import { toast } from '@project-ax/ui';
import { rail as railFixture } from '../components/workspace/__tests__/rail-fixture';

/** The visible toast stack (a hidden announcer repeats each toast's words for screen readers). */
const toasts = () => within(screen.getByRole('region', { name: 'Notifications' }));
const findToast = async (text: string | RegExp) =>
  within(await screen.findByRole('region', { name: 'Notifications' })).findByText(text);

vi.mock('../lib/bootstrap-status', () => ({
  fetchBootstrapStatus: vi.fn(async () => 'completed'),
}));

vi.mock('../lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/auth')>();
  return { ...actual, getSession: vi.fn(async () => null) };
});

vi.mock('../lib/slack-admin', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/slack-admin')>();
  return { ...actual, fetchSlackStatus: vi.fn() };
});

// Admin › Slack's team bots card (TASK-1172) reads its own route: none, here.
vi.mock('../lib/slack-bots-admin', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/slack-bots-admin')>();
  return { ...actual, fetchSlackBots: vi.fn(async () => ({ state: 'ready', bots: [] })) };
});

vi.mock('../lib/skills-api', async (original) => ({ ...(await original<object>()), readSkillOffers: async () => [] }));
vi.mock('../lib/workspace-api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    workspaceApi: {
      board: vi.fn(async () => ({ agents: [] })),
      agent: vi.fn(),
      route: vi.fn(),
      decisions: vi.fn(async () => ({ decisions: [] })),
      conversationDecisions: vi.fn(async () => ({ decisions: [] })),
      approveDecision: vi.fn(),
      dismissDecision: vi.fn(),
      undoDecision: vi.fn(),
      grants: vi.fn(async () => ({ grants: [] })),
      tasks: vi.fn(async () => ({ tasks: [], unavailableAgents: [] })),
      rail: vi.fn(async () => railFixture()),
      revokeGrant: vi.fn(),
    },
  };
});

const ALICE: AuthSession = {
  user: { id: 'u2', email: 'alice@local', name: 'Alice', role: 'user' },
};
const ALICE_ADMIN: AuthSession = { user: { ...ALICE.user, role: 'admin' } };

function installShellFetch(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/chat/agents')) {
      return {
        ok: true,
        status: 200,
        json: async () => [{ agentId: 'a1', displayName: 'Scout', visibility: 'personal' }],
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  }) as unknown as typeof fetch;
}

let replaceState: MockInstance<History['replaceState']>;

/** Arrive at `/` with `search`, on the real address (S6b-3a: Settings reads it); only the app's own writes are kept. */
function arriveAt(search: string): void {
  window.history.replaceState(null, '', `/${search}`);
  replaceState.mockClear();
}

beforeEach(() => {
  toast.dismissAll();
  vi.mocked(getSession).mockReset();
  vi.mocked(fetchBootstrapStatus).mockReset();
  vi.mocked(fetchBootstrapStatus).mockResolvedValue('completed');
  vi.mocked(fetchSlackStatus).mockReset();
  vi.mocked(fetchSlackStatus).mockResolvedValue({
    state: 'connected',
    botName: 'canopy',
    workspaceName: 'Canopy Works',
    connectedBy: 'Alice',
    connectedAt: '2026-11-13T12:00:00.000Z',
    leftoverApps: [],
  });
  installShellFetch();
  replaceState = vi.spyOn(window.history, 'replaceState');
});

afterEach(() => {
  replaceState.mockRestore();
  toast.dismissAll();
});

/** The address the app put in the bar for the Slack return, if it did. */
function cleanedTo(): string | undefined {
  const call = replaceState.mock.calls.find(([, , url]) => url === '/' || String(url).startsWith('/?'));
  return call === undefined ? undefined : String(call[2]);
}

describe('back from Slack (TASK-1093)', () => {
  it('an admin lands on Admin › Slack, hears it is connected, and the address loses ?slack', async () => {
    vi.mocked(getSession).mockResolvedValue(ALICE_ADMIN);
    arriveAt('?slack=connected');
    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Slack' })).toBeInTheDocument();
    expect(await screen.findByText('Connected to Canopy Works')).toBeInTheDocument();
    expect(await findToast('Slack is connected.')).toBeInTheDocument();
    expect(cleanedTo()).toBe('/');
    // S6b-3a: then Settings' own address.
    expect(window.location.pathname + window.location.search).toBe('/workspace/settings/slack');
  });

  it.each([
    ['cancelled', 'Slack install was cancelled.'],
    ['failed', "We couldn't finish connecting Slack. Try again."],
  ])('%s: the toast says so, once', async (outcome, message) => {
    vi.mocked(getSession).mockResolvedValue(ALICE_ADMIN);
    arriveAt(`?slack=${outcome}`);
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Slack' })).toBeInTheDocument();
    expect(await findToast(message)).toBeInTheDocument();
    expect(toasts().getAllByText(message)).toHaveLength(1);
  });

  it('someone who is not an admin gets no toast and no Settings, and the address is still cleaned', async () => {
    vi.mocked(getSession).mockResolvedValue(ALICE);
    arriveAt('?slack=connected');
    render(<App />);

    await waitFor(() => expect(screen.getByRole('button', { name: /Alice/ })).toBeInTheDocument());
    expect(screen.queryByRole('heading', { level: 1, name: 'Slack' })).toBeNull();
    expect(screen.queryByText('Slack is connected.')).toBeNull();
    expect(fetchSlackStatus).not.toHaveBeenCalled();
    expect(cleanedTo()).toBe('/');
  });

  it('a word that is not one of the three is not a return: nothing opens and nothing is said', async () => {
    vi.mocked(getSession).mockResolvedValue(ALICE_ADMIN);
    arriveAt('?slack=hacked');
    render(<App />);

    await waitFor(() => expect(screen.getByRole('button', { name: /Alice/ })).toBeInTheDocument());
    expect(screen.queryByRole('heading', { level: 1, name: 'Slack' })).toBeNull();
    expect(screen.queryByText(/Slack/)).toBeNull();
    expect(cleanedTo()).toBeUndefined();
  });
});
