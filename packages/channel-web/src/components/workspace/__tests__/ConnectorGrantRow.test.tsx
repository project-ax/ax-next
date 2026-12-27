/**
 * The card an agent's `request_connector` raises: "Let Juniper use Help desk?",
 * Add and Not now.
 *
 * Faked at the network, not at our own modules, so what these pin is what
 * leaves the browser: the attach, the sign-in, the refusal, and when the turn
 * is picked up again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { GrantRow } from '../GrantRow';
import { grantLanding } from './grant-landing';
import { expectDocumentOrder } from '@/test-utils/document-order';
import { rowItemsThatWontShrink } from '@/test-utils/flex-shrink';
import { connectorAccessCopy } from '@/lib/connector-access-copy';
import { emptyCapabilities, type Connector } from '@/lib/connectors';
import { GRANT_NOT_RESUMED, GRANT_NOT_RESUMED_BUSY, GRANT_NOT_RESUMED_MOVED_ON, GRANT_REJECT_HINT } from '@/lib/grant-copy';
import { OAUTH_MESSAGE_TYPE } from '@/lib/oauth-callback-bridge';
import { UserProvider } from '@/lib/user-context';
import {
  getWorkspaceGrantSnapshot,
  grantKey,
  useWorkspaceGrants,
  workspaceGrantActions,
  type WorkspaceGrant,
} from '@/lib/workspace-grant-store';
import type { GrantResume, ResumeGrant } from '@/lib/workspace-resume';
import type { PermissionRequest } from '@/server/types';

type ConnectorRequest = Extract<PermissionRequest, { kind: 'connector' }>;

const AGENT = 'a-juniper';
const CONNECTORS = `/api/workspace/agents/${AGENT}/connectors`;
const TITLE = 'Let Juniper use Help desk?';

const card = (over: Partial<ConnectorRequest> = {}): ConnectorRequest => ({
  kind: 'connector',
  connectorId: 'help-desk',
  name: 'Help desk',
  needs: 'nothing',
  ...over,
});

const HELP_DESK: Connector = {
  id: 'help-desk',
  name: 'Help desk',
  description: '',
  usageNote: '',
  keyMode: 'personal',
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
  capabilities: {
    ...emptyCapabilities(),
    credentials: [{ slot: 'token', kind: 'api-key', description: 'Paste a Help desk API token.' }],
  },
};

interface Sent {
  call: string;
  body: unknown;
}
/** Every request the browser made, as `METHOD path`, with its JSON body. */
let sent: Sent[];
/** What each `METHOD path` answers: `[status, body]`. A missing one fails the test. */
let answers: Record<string, [number, unknown]>;
/** What the agent has, and whether other people use it. */
const agentConnectors = (ids: string[] = [], shared = false) => ({
  connectors: ids.map((id) => ({
    id,
    name: id,
    source: 'attached',
    editable: false,
    health: 'ok',
    removable: true,
  })),
  shared,
  connectorsSupported: true,
  manageable: true,
  sharedCredentials: true,
});
let popup: { closed: boolean; close: () => void };

beforeEach(() => {
  sent = [];
  answers = {
    [`GET ${CONNECTORS}`]: [200, agentConnectors()],
    [`POST ${CONNECTORS}`]: [200, { attached: true, changed: true }],
    'GET /settings/connectors/help-desk': [200, { connector: HELP_DESK }],
    'POST /api/connectors/oauth/begin': [200, { authorizationUrl: 'https://provider.example/auth' }],
    'POST /api/workspace/grants/decline': [200, { declined: true }],
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const call = `${init?.method ?? 'GET'} ${String(input)}`;
    sent.push({ call, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    const answer = answers[call];
    if (answer === undefined) throw new Error(`unexpected request: ${call}`);
    return new Response(JSON.stringify(answer[1]), { status: answer[0] });
  });
  popup = { closed: false, close: vi.fn() };
  vi.spyOn(window, 'open').mockImplementation(() => popup as unknown as Window);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const posts = (path = CONNECTORS) => sent.filter((s) => s.call === `POST ${path}`).map((s) => s.body);

function show(
  request: ConnectorRequest = card(),
  o: { agentName?: string | null; resume?: () => Promise<GrantResume>; admin?: boolean } = {},
) {
  const grant: WorkspaceGrant = {
    key: grantKey(request, AGENT),
    request,
    conversationId: 'cnv-1',
    agentId: AGENT,
  };
  const onResolved = vi.fn();
  const onGranted = vi.fn(o.resume ?? (async (): Promise<GrantResume> => true));
  render(
    <UserProvider value={{ id: 'u1', email: 'u@example.com', name: 'Uma', role: o.admin === true ? 'admin' : 'user' }}>
      <GrantRow
        grant={grant}
        agentName={o.agentName === undefined ? 'Juniper' : o.agentName}
        onResolved={onResolved}
        onGranted={onGranted}
      />
    </UserProvider>,
  );
  return { grant, onResolved, onGranted };
}

const add = () => fireEvent.click(screen.getByRole('button', { name: 'Add' }));
/** The sign-in's callback page speaking to the page that opened it. */
const signedIn = (oauth: 'success' | 'error', reason?: string) =>
  act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: window.location.origin,
        data: { type: OAUTH_MESSAGE_TYPE, connector: 'help-desk', oauth, ...(reason ? { reason } : {}) },
      }),
    );
  });

describe('what it asks', () => {
  const ACCESS = 'It can then read and change things there. Tools set to Allow won’t ask first.';
  const MORE = 'What to know before you add it';

  it('names the agent and the connector, says what a yes means in one line, with Add and Not now', () => {
    show();
    expect(screen.getByText(TITLE)).toBeInTheDocument();
    expect(screen.getByText(ACCESS)).toBeInTheDocument();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([MORE, 'Add', 'Not now']);
    expect(screen.getByText(GRANT_REJECT_HINT)).toBeInTheDocument();
  });

  it.each([
    ['nothing', 'attach'],
    ['sign-in', 'sign-in'],
    ['key', 'key'],
  ] as const)('the full notice is one press away, word for word (%s)', (needs, kind) => {
    show(card({ needs }));
    expect(screen.queryByTestId('connector-access-notice')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: MORE }));
    const notice = screen.getByTestId('connector-access-notice');
    expect(notice).toHaveTextContent(connectorAccessCopy(kind).headline);
    expect(notice).toHaveTextContent(connectorAccessCopy(kind).details);
  });

  it('says what comes first when it takes a sign-in or a key, before what a yes means, the name kept apart from our words', () => {
    show(card({ needs: 'sign-in', name: 'عربي' }));
    const line = screen.getByText(/^You’ll sign in to/);
    expect(line).toHaveTextContent('You’ll sign in to عربي first.');
    expect(within(line).getByText('عربي').tagName).toBe('BDI');
    expect(line.compareDocumentPosition(screen.getByText(ACCESS))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('a key: said on the card too', () => {
    show(card({ needs: 'key' }));
    expect(screen.getByText(/^You’ll add a key for/)).toHaveTextContent('You’ll add a key for Help desk first.');
    expect(screen.getByText(ACCESS)).toBeInTheDocument();
  });

  it('names are plain text on one line: nothing in one can reorder or break the question', () => {
    show(card({ name: 'Help\u202E\ndesk' }), { agentName: 'Juni\u202Eper' });
    expect(screen.getByText('Let Juni per use Help desk?')).toBeInTheDocument();
  });

  it('an agent whose name isn’t known here is still asked about', () => {
    show(card(), { agentName: null });
    expect(screen.getByText('Let this agent use Help desk?')).toBeInTheDocument();
  });
});

describe('how it reads', () => {
  it('top to bottom: the question, what comes first, what a yes means, the answers, then what "Not now" means', () => {
    show(card({ needs: 'sign-in' }));
    expectDocumentOrder([
      screen.getByText(TITLE),
      screen.getByText(/^You’ll sign in to/),
      screen.getByText(/^It can then read and change things there/),
      screen.getByRole('button', { name: 'What to know before you add it' }),
      screen.getByRole('button', { name: 'Add' }),
      screen.getByRole('button', { name: 'Not now' }),
      screen.getByText(GRANT_REJECT_HINT),
    ]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a refusal is the one alert, between what a yes means and the answers', async () => {
    answers[`POST ${CONNECTORS}`] = [500, {}];
    show();
    add();
    const alert = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toEqual([alert]);
    expectDocumentOrder([
      screen.getByText(/^It can then read and change things there/),
      alert,
      screen.getByRole('button', { name: 'Add' }),
    ]);
  });

  // `isRenderableGrant` lets a card through without a name, because it can
  // still be answered. It must not ask about "undefined".
  it('a card with no name is asked about by its id', () => {
    show(card({ connectorId: 'ticket-desk', name: undefined as unknown as string }));
    expect(screen.getByText('Let Juniper use Ticket desk?')).toBeInTheDocument();
  });

  it.each(['<img src=x onerror=alert(1)>', '[x](javascript:alert(1))', '**b**'])(
    'a name of %s stays text, and is in no attribute',
    (name) => {
      const { grant } = show(card({ name, needs: 'key' }));
      const li = screen.getByTestId(`grant-${grant.key}`).closest('li')!;
      expect(li.textContent).toContain(`Let Juniper use ${name}?`);
      expect(li.querySelector('img, script, iframe, object, embed, a, strong, b, em')).toBeNull();
      const attributes = Array.from(li.querySelectorAll('*')).flatMap((el) => Array.from(el.attributes));
      expect(attributes.filter((a) => a.value.includes(name))).toEqual([]);
    },
  );

  it('a long name wraps inside the row, and is cut nowhere', () => {
    // jsdom lays nothing out, so this pins what the wrap depends on: each box
    // breaks a long run, no flex row holds it at full width, and nothing keeps
    // it to one line. (A name is at most 60 characters by the time it is here.)
    const name = 'n'.repeat(60);
    const { grant } = show(card({ name, needs: 'key' }));
    const li = screen.getByTestId(`grant-${grant.key}`).closest('li')!;
    for (const el of [screen.getByText(`Let Juniper use ${name}?`), screen.getByText(/^You’ll add a key for/)]) {
      expect(el).toHaveClass('ax-break-words');
      expect(rowItemsThatWontShrink(el, li)).toEqual([]);
      for (let node: Element | null = el; node !== null && node !== li; node = node.parentElement) {
        expect(node).not.toHaveClass('ax-truncate');
      }
    }
  });
});

describe('Add, when there is nothing else to do', () => {
  it('adds it to the agent once, with no key, then picks the turn up and goes', async () => {
    const { grant, onGranted, onResolved } = show();
    add();
    add();
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith(grant.key));
    expect(posts()).toEqual([{ connectorId: 'help-desk' }]);
    expect(onGranted.mock.calls).toEqual([[grant]]);
  });

  it('shows it is working from the press until the turn is picked up; Not now waits', async () => {
    let resumed: (r: GrantResume) => void = () => undefined;
    const { onGranted, onResolved } = show(card(), { resume: () => new Promise((resolve) => (resumed = resolve)) });
    const button = screen.getByRole('button', { name: 'Add' });
    add();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: 'Not now' })).toBeDisabled();
    await waitFor(() => expect(onGranted).toHaveBeenCalled());
    expect(button).toHaveAttribute('aria-busy', 'true');
    resumed(true);
    await waitFor(() => expect(onResolved).toHaveBeenCalled());
  });

  it('does not pick the turn up before the connector is on', async () => {
    let answer: (r: Response) => void = () => undefined;
    const { onGranted, onResolved } = show();
    vi.mocked(globalThis.fetch).mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    add();
    await act(async () => {});
    expect(onGranted).not.toHaveBeenCalled();
    answer(new Response(JSON.stringify({ attached: true, changed: true }), { status: 200 }));
    await waitFor(() => expect(onResolved).toHaveBeenCalled());
    expect(onGranted).toHaveBeenCalledTimes(1);
  });

  // Somebody added it elsewhere, and this page was still asking. The request may
  // be long finished, and then this Add changed nothing and there is nothing to say.
  it.each<[string, [number, unknown]]>([
    ['409', [409, { error: 'already-attached' }]],
    ['nothing changed', [200, { attached: true, changed: false }]],
  ])('already on the agent (%s), and the chat has moved on: the row just goes', async (_name, answer) => {
    answers[`POST ${CONNECTORS}`] = answer;
    const { grant, onGranted, onResolved } = show(card(), { resume: async () => 'moved-on' });
    add();
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith(grant.key));
    expect(onGranted.mock.calls).toEqual([[grant]]);
    expect(screen.queryByText(/Added\./)).toBeNull();
  });

  it('added, and the chat has moved on: it says that nothing was sent, and what to do', async () => {
    const { grant, onResolved } = show(card(), { resume: async () => 'moved-on' });
    add();
    expect(await screen.findByText(`Added. ${GRANT_NOT_RESUMED_MOVED_ON}`)).toBe(grantLanding(grant.key));
    expect(onResolved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(onResolved).toHaveBeenCalledWith(grant.key);
  });

  it.each([
    [500, 'boom', /We couldn’t add Help desk to Juniper just now/],
    [403, 'forbidden', /Only a workspace admin can add Help desk to Juniper/],
    [409, 'connector-needs-shared-key', /doesn’t have its shared key yet\. Ask a workspace admin/],
    [409, 'connector-needs-sign-in', /added by signing in\. Add it from Juniper’s settings/],
    [400, 'connector-needs-key', /needs a key first\. Add it from Juniper’s settings/],
  ])('refused (%i %s): it says why, in our words, and asks still', async (status, error, words) => {
    answers[`POST ${CONNECTORS}`] = [status, { error, message: 'server text' }];
    const { grant, onGranted, onResolved } = show();
    add();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(words);
    expect(alert).not.toHaveTextContent('server text');
    // Focus lands on the words, as it does for every other grant.
    expect(document.activeElement).toBe(grantLanding(grant.key));
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
    expect(onGranted).not.toHaveBeenCalled();
    expect(onResolved).not.toHaveBeenCalled();
  });

  it('added, but the turn did not start again: it says so and leaves only "Got it"', async () => {
    const { grant, onResolved } = show(card(), { resume: async () => false });
    add();
    expect(await screen.findByText(`Added. ${GRANT_NOT_RESUMED}`)).toBe(grantLanding(grant.key));
    expect(screen.getByText(TITLE)).toBeInTheDocument();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Got it']);
    expect(onResolved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(onResolved).toHaveBeenCalledWith(grant.key);
  });

  it('added while the agent was still working on a reply: it says that instead (TASK-1150)', async () => {
    const { onResolved } = show(card(), { resume: async () => 'reply-when-done' });
    add();
    expect(await screen.findByText(`Added. ${GRANT_NOT_RESUMED_BUSY}`)).toBeInTheDocument();
    expect(screen.queryByText(`Added. ${GRANT_NOT_RESUMED}`)).toBeNull();
    expect(onResolved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(onResolved).toHaveBeenCalledTimes(1);
  });

  it('added, and picking the turn up blew up: the sentence, never an alert, because the Add worked', async () => {
    const { grant, onResolved } = show(card(), {
      resume: async () => {
        throw new Error('the resume blew up');
      },
    });
    add();
    expect(await screen.findByText(`Added. ${GRANT_NOT_RESUMED}`)).toBe(grantLanding(grant.key));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onResolved).not.toHaveBeenCalled();
  });
});

describe('Add, when it takes a key', () => {
  const field = () => screen.findByLabelText(/token/i);

  it('opens the key form; saving sends the key with the Add, and only then is the turn picked up', async () => {
    const { onGranted, onResolved } = show(card({ needs: 'key' }));
    add();
    const dialog = await screen.findByRole('dialog', { name: 'Add Help desk' });
    fireEvent.change(await field(), { target: { value: ' hd_secret ' } });
    expect(posts()).toEqual([]);
    expect(onGranted).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onResolved).toHaveBeenCalled());
    expect(posts()).toEqual([
      { connectorId: 'help-desk', keys: [{ slot: 'token', payloadB64: btoa('hd_secret') }] },
    ]);
    expect(onGranted).toHaveBeenCalledTimes(1);
  });

  it('the form cleans the stored name it reads, like the card does its own', async () => {
    answers['GET /settings/connectors/help-desk'] = [200, { connector: { ...HELP_DESK, name: 'Help\u202E\ndesk' } }];
    show(card({ needs: 'key' }));
    add();
    await field();
    const dialog = screen.getByRole('dialog', { name: 'Add Help desk' });
    expect(dialog.textContent).not.toContain('\u202E');
  });

  it('a refused key keeps the form and what was typed; nothing is picked up', async () => {
    answers[`POST ${CONNECTORS}`] = [500, {}];
    const { onGranted } = show(card({ needs: 'key' }));
    add();
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(await field(), { target: { value: 'hd_secret' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(await within(dialog).findByText(/We couldn’t add Help desk to Juniper just now/)).toBeInTheDocument();
    expect(await field()).toHaveValue('hd_secret');
    expect(onGranted).not.toHaveBeenCalled();
  });

  it('closing the form changes nothing: the question is still there', async () => {
    const { onGranted, onResolved } = show(card({ needs: 'key' }));
    add();
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
    expect(posts()).toEqual([]);
    expect(onGranted).not.toHaveBeenCalled();
    expect(onResolved).not.toHaveBeenCalled();
  });

  it('an admin’s form reads the connector the way an admin’s pages do', async () => {
    answers['GET /admin/connectors/help-desk'] = [200, { connector: HELP_DESK }];
    show(card({ needs: 'key' }), { admin: true });
    add();
    expect(await field()).toBeInTheDocument();
    expect(sent.map((s) => s.call)).not.toContain('GET /settings/connectors/help-desk');
  });
});

describe('Add, when it takes a sign-in', () => {
  const BEGIN = '/api/connectors/oauth/begin';
  /** The agent's own list has answered, so the card knows whether other people use it. */
  const knownAgent = () => waitFor(() => expect(sent.map((s) => s.call)).toContain(`GET ${CONNECTORS}`)).then(() => act(async () => {}));

  it('opens the sign-in; success picks the turn up, and nothing is attached from here', async () => {
    const { grant, onGranted, onResolved } = show(card({ needs: 'sign-in' }));
    await knownAgent();
    add();
    await waitFor(() => expect(window.open).toHaveBeenCalled());
    expect(posts(BEGIN)).toEqual([{ connectorId: 'help-desk', agentId: AGENT, mode: 'add' }]);
    expect(onGranted).not.toHaveBeenCalled();
    // While it waits there is one thing to do.
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['What to know before you add it', 'Cancel']);
    // The callback adds it before it says so: the page's word and the agent's list agree.
    answers[`GET ${CONNECTORS}`] = [200, agentConnectors(['help-desk'])];
    await signedIn('success');
    await waitFor(() => expect(onResolved).toHaveBeenCalled());
    await act(async () => {});
    expect(onGranted.mock.calls).toEqual([[grant]]);
    expect(posts()).toEqual([]);
  });

  it('once signed in, it stops saying a sign-in comes first, and shows it is picking up', async () => {
    show(card({ needs: 'sign-in' }), { resume: () => new Promise(() => undefined) });
    await knownAgent();
    expect(screen.getByText(/^You’ll sign in to/)).toBeInTheDocument();
    add();
    await waitFor(() => expect(window.open).toHaveBeenCalled());
    await signedIn('success');
    expect(screen.queryByText(/^You’ll sign in to/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Add' })).toHaveAttribute('aria-busy', 'true');
  });

  it('a sign-in that fails says why and asks still', async () => {
    const { onGranted } = show(card({ needs: 'sign-in' }));
    await knownAgent();
    add();
    await waitFor(() => expect(window.open).toHaveBeenCalled());
    await signedIn('error', 'cancelled');
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in was cancelled, so nothing was added.');
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
    expect(onGranted).not.toHaveBeenCalled();
  });

  it('a sign-in whose success message was lost still counts once the agent has the connector', async () => {
    const { grant, onGranted, onResolved } = show(card({ needs: 'sign-in' }));
    await knownAgent();
    add();
    await waitFor(() => expect(window.open).toHaveBeenCalled());
    answers[`GET ${CONNECTORS}`] = [200, agentConnectors(['help-desk'])];
    popup.closed = true;
    await waitFor(() => expect(onResolved).toHaveBeenCalled(), { timeout: 2_000 });
    // The list can't say who added it, so it isn't claimed as this sign-in's.
    expect(onGranted.mock.calls).toEqual([[grant]]);
  });

  it('already on the agent (409) is a sign-in nobody needs', async () => {
    answers[`POST ${BEGIN}`] = [409, { error: 'already-attached' }];
    const { grant, onGranted, onResolved } = show(card({ needs: 'sign-in' }));
    await knownAgent();
    add();
    await waitFor(() => expect(onResolved).toHaveBeenCalled());
    expect(onGranted.mock.calls).toEqual([[grant]]);
    expect(window.open).not.toHaveBeenCalled();
  });

  it('on an agent other people use, it asks before it signs in as you for all of them', async () => {
    answers[`GET ${CONNECTORS}`] = [200, agentConnectors([], true)];
    show(card({ needs: 'sign-in' }));
    await knownAgent();
    add();
    expect(
      await screen.findByText(/lets Juniper use your Help desk account for everyone who uses this agent/),
    ).toBeInTheDocument();
    expect(posts(BEGIN)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(posts(BEGIN)).toHaveLength(1));
  });
});

describe('Not now', () => {
  it('is written down for that agent and that connector, then the row goes', async () => {
    const { grant, onGranted, onResolved } = show(card({ needs: 'key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith(grant.key));
    expect(posts('/api/workspace/grants/decline')).toEqual([
      { agentId: AGENT, kind: 'connector', subjectId: 'help-desk' },
    ]);
    expect(posts()).toEqual([]);
    expect(onGranted).not.toHaveBeenCalled();
  });

  it('a card that is already gone (404) is answered: no error, the row goes', async () => {
    answers['POST /api/workspace/grants/decline'] = [404, { error: 'grant-not-pending' }];
    const { grant, onResolved } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith(grant.key));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stays, and says so, when we could not write it down', async () => {
    answers['POST /api/workspace/grants/decline'] = [503, { error: 'declines-unavailable' }];
    const { grant, onResolved } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(await screen.findByRole('alert')).toBe(grantLanding(grant.key));
    expect(onResolved).not.toHaveBeenCalled();
  });
});

describe('in a page that has been open a while', () => {
  /** The rows as Today draws them: off the real store. */
  function Queue({ onGranted }: { onGranted: ResumeGrant }) {
    return useWorkspaceGrants().grants.map((g) => (
      <GrantRow
        key={g.key}
        grant={g}
        agentName="Juniper"
        onResolved={workspaceGrantActions.resolve}
        onGranted={onGranted}
      />
    ));
  }
  function open(request: ConnectorRequest, resume: () => Promise<GrantResume> = async () => true) {
    workspaceGrantActions.resetForTest();
    workspaceGrantActions.raise(request, { agentId: AGENT, conversationId: 'cnv-1' });
    const onGranted = vi.fn(resume);
    return { onGranted, ...render(<Queue onGranted={onGranted} />) };
  }
  const waiting = () => getWorkspaceGrantSnapshot().grants.map((g) => g.key);

  it('a connector the agent turns out to have is not asked about', async () => {
    answers[`GET ${CONNECTORS}`] = [200, agentConnectors(['help-desk'])];
    const { onGranted } = open(card({ needs: 'sign-in' }));
    await waitFor(() => expect(waiting()).toEqual([]));
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(onGranted).not.toHaveBeenCalled();
  });

  it('another list read does not take the row away before it has said how its own Add ended', async () => {
    let resumed: (r: GrantResume) => void = () => undefined;
    const { onGranted } = open(card(), () => new Promise((resolve) => (resumed = resolve)));
    add();
    await waitFor(() => expect(onGranted).toHaveBeenCalled());
    act(() => workspaceGrantActions.connectorsAdded(AGENT, ['help-desk']));
    expect(screen.getByText(TITLE)).toBeInTheDocument();
    resumed(false);
    expect(await screen.findByText(`Added. ${GRANT_NOT_RESUMED}`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(waiting()).toEqual([]));
  });

  it('leaving the page once it is added does not leave the question behind', async () => {
    const { onGranted, unmount } = open(card(), () => new Promise(() => undefined));
    add();
    await waitFor(() => expect(onGranted).toHaveBeenCalled());
    unmount();
    expect(waiting()).toEqual([]);
  });

  it('leaving it unanswered leaves the question', () => {
    const { unmount } = open(card());
    unmount();
    expect(waiting()).toEqual([`connector:${AGENT}:help-desk`]);
  });
});
