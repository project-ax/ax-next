/**
 * The workspace grant row (TASK-350).
 *
 * Two kinds, and — the thing the card body got wrong — TWO different POST
 * targets. A `skill` grant goes to `/api/chat/permission-decision`; a `host`
 * grant goes to `/api/chat/allow-host`, because `PermissionDecisionRequest`
 * names a skill and has no host arm at all.
 *
 * Slice 2c removed the `connector` arm: an agent-proposed connector goes to
 * the workspace admins (Admin › Connectors › Awaiting approval), never to a
 * card here.
 */
import { afterEach, beforeEach, describe, expect, test, vi, type MockInstance } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { GrantRow } from '../GrantRow';
import { grantLanding } from './grant-landing';
import { expectDocumentOrder } from '@/test-utils/document-order';
import { rowItemsThatWontShrink } from '@/test-utils/flex-shrink';
import { grantKey } from '@/lib/workspace-grant-store';
import {
  getGrantDraft,
  resetGrantDraftsForTest,
  setGrantDraftValue,
} from '@/lib/workspace-grant-drafts';
import { HTTP_SERVER_ERROR, HTTP_UNAVAILABLE } from '@/lib/http';
import {
  AUTHORED_SKILL_WARNING,
  GRANT_CONNECT_LABEL,
  GRANT_CONNECTING_LABEL,
  GRANT_NOT_RESUMED,
  GRANT_NOT_RESUMED_BUSY,
  GRANT_NOT_RESUMED_DISMISS,
  GRANT_NO_CONVERSATION,
  GRANT_REASSURANCE,
  GRANT_REJECT_HINT,
  GRANT_REJECT_LABEL,
  HOST_ALLOW_ALWAYS_LABEL,
  HOST_ALLOW_ONCE_LABEL,
  HOST_ALLOWED_DETAIL,
  HOST_ALLOWED_TITLE,
  HOST_ALLOWING_LABEL,
  HOST_ENDED_DETAIL,
  HOST_ENDED_TITLE,
  HOST_FOR_NOW_TITLE,
  HOST_LIST_FULL_DETAIL,
  HOST_NOT_KEPT_DETAIL,
  HOST_WALL_EXPLANATION,
  KEY_SAFETY,
  PACKAGES_LINE,
  REACH_LEAD_IN,
  SLOT_HINT,
  connectorSetupHint,
  grantTitle,
  type SkillOrHostRequest,
} from '@/lib/grant-copy';
import { connectorAccessCopy } from '@/lib/connector-access-copy';
import { humanizeId, humanizeSlotLabel } from '@/lib/humanize';
import { toast } from '@project-ax/ui';
import type { PermissionRequest } from '@/server/types';
import type { GrantResume } from '@/lib/workspace-resume';
import type { WorkspaceGrant } from '@/lib/workspace-grant-store';

function row(
  request: PermissionRequest,
  conversationId: string | null = 'cnv-1',
  /**
   * Did the agent start again (TASK-374)? Defaults to yes, because that is the
   * path every pre-existing case here was written against: the row resolves and
   * disappears. The `false` case gets its own describe block.
   */
  onGranted: (grant: WorkspaceGrant) => Promise<GrantResume> = vi.fn(async () => true),
) {
  const onResolved = vi.fn();
  const { unmount } = render(
    <GrantRow
      agentName={null}
      grant={{ key: grantKey(request, 'a-quill'), request, conversationId, agentId: 'a-quill' }}
      onResolved={onResolved}
      onGranted={onGranted}
    />,
  );
  return { onResolved, onGranted, unmount };
}

function okFetch() {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
}

const skillReq: PermissionRequest = {
  kind: 'skill',
  skillId: 'linear-issues',
  description: 'File and read Linear issues',
  hosts: ['api.linear.app'],
  slots: [{ slot: 'api_key', kind: 'api-key' }],
};

/** A skill that needs no key — reach only. */
const reachOnlyReq: PermissionRequest = {
  ...skillReq,
  slots: [],
};

const hostReq: PermissionRequest = {
  kind: 'host',
  host: 'example.org',
  sessionId: 'sess-9',
};

/**
 * Every part a skill row can draw, at once (S7b-4): the agent wrote it, it reaches two hosts, it asks for a key, it
 * uses a key the person already has, it needs a connector key nobody here can type, and it downloads a package. Its
 * slots are a skill key to type (`api_key`), an already-set-up connector key (`webhook_secret`, its account `linear`)
 * and a connector key the agent doesn't have yet (`linear_token`). "Linear" is in the title, the saved account and the
 * connector hint, which is why the order pins below compare elements, not words.
 */
const fullSkillReq: SkillOrHostRequest = {
  kind: 'skill', skillId: 'linear-issues', description: 'File and read Linear issues', authored: true,
  hosts: ['api.linear.app', 'uploads.linear.app'],
  slots: [
    { slot: 'api_key', kind: 'api-key' },
    { slot: 'webhook_secret', kind: 'api-key', haveExisting: true, account: 'linear' },
    { slot: 'linear_token', kind: 'api-key', service: 'linear' },
  ],
  packages: { npm: ['left-pad'], pypi: [] },
};

let show: MockInstance<typeof toast.show>;

beforeEach(() => {
  show = vi.spyOn(toast, 'show');
});

afterEach(() => {
  vi.restoreAllMocks();
  resetGrantDraftsForTest();
  toast.dismissAll();
});

/** A 200 whose body is the route's "Just this once" answer, `{ added }`. */
function hostFetch(added: unknown) {
  return hostAnswer({ added });
}

/**
 * A 200 whose body is exactly `body` — e.g. an "Always" answer,
 * `{ added, kept, full? }`. A fresh `Response` per call: a body reads once.
 */
function hostAnswer(body: unknown) {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => new Response(JSON.stringify(body), { status: 200 }));
}

/**
 * Every request waits until `release()`, then answers 200 with `body`: the row's busy state, held still long enough
 * to look at. A fresh `Response` per call, as in `hostAnswer`.
 */
function heldFetch(body: unknown) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    await gate;
    return new Response(JSON.stringify(body), { status: 200 });
  });
  return { spy, release };
}

/** The row's own scope, `grant-<key>`: everything under its title. */
const scopeOf = (request: PermissionRequest): HTMLElement => screen.getByTestId(`grant-${grantKey(request, 'a-quill')}`);

/** The names of the buttons in a scope, in document order. */
const buttonNames = (scope: HTMLElement): Array<string | null> =>
  within(scope).getAllByRole('button').map((b) => b.textContent);

/**
 * Every attribute in the row (its `li` and everything inside it) whose value holds `text`, as `tag[name]`.
 *
 * Not `data-testid`. The row's `grant-<key>` handle holds the host, because a host grant's key is `host:<host>` (and a
 * skill grant's holds the skill id). It is test plumbing that nothing shows and assistive tech never reads, and the tests
 * that find a row need it whole.
 */
function attributesHolding(li: Element, text: string): string[] {
  const found: string[] = [];
  for (const el of [li, ...Array.from(li.querySelectorAll('*'))]) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.name !== 'data-testid' && attr.value.includes(text)) found.push(`${el.tagName.toLowerCase()}[${attr.name}]`);
    }
  }
  return found;
}

describe('a payload the guard lets through but the row must survive', () => {
  /*
    `isRenderableGrant` deliberately does not require `description` or
    `packages`: neither decides whether the question can be ANSWERED, and
    refusing a grant over one would trade a plain-looking row for a question
    that silently never gets asked. That trade is only honest if the row
    actually tolerates their absence — and it did not.

    Both of these threw `TypeError` during render. The workspace
    `ErrorBoundary` catches the throw, which makes it look survivable, but it
    is scoped to the whole surface: ONE such row took every other legible grant
    AND every decision down with it. That is the exact failure the shape guard
    beside it exists to prevent, still reachable through the fields the guard
    was told it could skip.

    Caught in review, not by these tests — the first version of the guard's
    comment asserted "a missing description renders a shabby row, never a
    throw", which was simply false. The rule worth keeping: a guard may only
    leave a field out if the renderer is known to tolerate its absence. Check
    it; do not infer it from the field sounding decorative.
  */

  test('a skill with no description renders an answerable row, not the word "undefined"', () => {
    // `haveExisting` so Connect is genuinely ENABLED: the claim being pinned is
    // that the grant is still answerable, and an unfilled slot would disable
    // the button for an unrelated and correct reason, making the assertion say
    // less than it looks like it says.
    const noDescription = {
      kind: 'skill',
      skillId: 'linear-issues',
      hosts: ['api.linear.app'],
      slots: [{ slot: 'api_key', kind: 'api-key', haveExisting: true }],
    } as unknown as PermissionRequest;

    row(noDescription);

    expect(screen.getByText('Connect Linear issues')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^connect$/i })).toBeEnabled();
    expect(screen.getByText(GRANT_REASSURANCE)).toBeTruthy();
    // NOT merely "did not throw". `String(request.description)` would also not
    // throw — and would print a paragraph reading "undefined" at the person.
    // Absent is the only acceptable rendering of an absent description.
    expect(screen.queryByText('undefined')).toBeNull();
  });

  test('a non-string description is dropped rather than rendered', () => {
    /*
      This is what the `typeof` guard buys over a bare `?? ''`, and it had a
      four-line comment calling it load-bearing and no test at all — the same
      "asserted in prose, never verified" move that produced the two bugs this
      block exists for.

      `{ length: 5 }` is the shape that separates them: `?? ''` passes it
      through (it is not nullish), `.length > 0` is then true, and React throws
      on an object child. The `typeof` check drops it instead.
    */
    const objectDescription = {
      ...skillReq,
      description: { length: 5 },
    } as unknown as PermissionRequest;

    row(objectDescription);

    expect(screen.getByText('Connect Linear issues')).toBeTruthy();
    expect(screen.queryByText('undefined')).toBeNull();
  });

  test('a half-filled packages list renders the row instead of throwing', () => {
    // `npm` and `pypi` are both required when `packages` is present, so this
    // is off-type — which is precisely why only the wire can produce it, and
    // why the type system was never going to catch it here.
    const halfPackages = {
      ...skillReq,
      packages: { pypi: ['requests'] },
    } as unknown as PermissionRequest;

    row(halfPackages);

    expect(screen.getByText('Connect Linear issues')).toBeTruthy();
    // The one list that IS there still counts: the line appears rather than
    // being quietly dropped along with the crash.
    expect(screen.getByText(PACKAGES_LINE)).toBeTruthy();
  });

  test('a packages list with npm present and pypi absent renders too', () => {
    /*
      THE OTHER DIRECTION, and it was genuinely unpinned: the `{ pypi: [...] }`
      case above short-circuits on the first operand, so deleting the `pypi?.`
      guard left the whole suite green. `{ npm: [] }` is the fixture that
      reaches the second operand — `npm.length > 0` is false, so evaluation
      continues to `pypi`, which is not there.

      `{ npm: ['x'] }` would NOT do it: a truthy first operand short-circuits
      before `pypi` is ever touched. Two guards need two fixtures.
    */
    const npmOnly = {
      ...skillReq,
      packages: { npm: [] },
    } as unknown as PermissionRequest;

    row(npmOnly);

    expect(screen.getByText('Connect Linear issues')).toBeTruthy();
    // Both lists are empty-or-absent, so there is nothing to announce.
    expect(screen.queryByText(PACKAGES_LINE)).toBeNull();
  });

  test('a non-string account does not crash the row (TASK-388)', () => {
    /*
      FOUND WHILE FIXING THE CHAT CARD, AND LIVE HERE TOO. `isRenderableGrant`
      requires a string `slot` on every element and says nothing about its
      sibling `account` — and `s.account ?? s.slot` only falls back on null and
      undefined, so an object/number/array `account` reached `humanizeId` ->
      `tokenize` -> `.replace(...)` and threw inside render, taking the whole
      surface down through the `ErrorBoundary` exactly as the two holes above
      did.

      "Our producer validates the slots" was the reassurance that hid this: it
      validates ONE FIELD of them. The fallback now lives in
      `lib/grant-shape.ts` so both renderers share it.
    */
    const objectAccount = {
      ...skillReq,
      slots: [{ slot: 'api_key', kind: 'api-key', haveExisting: true, account: {} }],
    } as unknown as PermissionRequest;

    row(objectAccount);

    // The slot is still offered, labelled off its own id — `account` decides
    // how the row READS, so it falls back rather than costing the person a row.
    expect(screen.getByText(/you already saved/)).toBeTruthy();
    expect(screen.queryByText('undefined')).toBeNull();
  });

  test('a real account still labels the slot with its service (TASK-388)', () => {
    // Positive control: the guard must not have flattened every slot to its id.
    row({
      ...skillReq,
      slots: [{ slot: 'api_key', kind: 'api-key', haveExisting: true, account: 'linear' }],
    } as PermissionRequest);

    expect(screen.getByText('Linear')).toBeTruthy();
  });

  test('an empty packages list still draws no packages line', () => {
    // The positive control for the case above: `(x?.length ?? 0) > 0` must not
    // become "packages is present, so say so".
    const emptyPackages = {
      ...skillReq,
      packages: { npm: [], pypi: [] },
    } as unknown as PermissionRequest;

    row(emptyPackages);

    expect(screen.queryByText(PACKAGES_LINE)).toBeNull();
  });
});

describe('a skill grant', () => {
  test('asks in English, and says where the key goes before asking for it', async () => {
    row(skillReq);

    // The id is humanized — `linear-issues` is what the producer calls it, not
    // what a person would.
    expect(screen.getByText('Connect Linear issues')).toBeInTheDocument();
    expect(screen.getByText('File and read Linear issues')).toBeInTheDocument();
    expect(screen.getByText(/it needs to reach:/i)).toBeInTheDocument();
    expect(screen.getByText('api.linear.app')).toBeInTheDocument();
    expect(screen.getByText(KEY_SAFETY)).toBeInTheDocument();
    expect(screen.getByText(GRANT_REASSURANCE)).toBeInTheDocument();
  });

  test('cannot be connected until the key is there, and says why', () => {
    row(skillReq);

    expect(screen.getByRole('button', { name: /^connect$/i })).toBeDisabled();
    expect(screen.getByText(SLOT_HINT)).toBeInTheDocument();
  });

  test('writes the key, then posts the decision, then drops the row', async () => {
    const fetchMock = okFetch();
    const { onResolved } = row(skillReq);

    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'lin_test_123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('skill:linear-issues'));

    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).toContain('/settings/destinations/skill-slot/credential');
    expect(urls).toContain('/api/chat/permission-decision');

    // base64('lin_test_123') === 'bGluX3Rlc3RfMTIz' — the key is never sent raw.
    const cred = fetchMock.mock.calls.find(
      (c) => c[0] === '/settings/destinations/skill-slot/credential',
    );
    expect(cred?.[1]?.body).toContain('"payloadB64":"bGluX3Rlc3RfMTIz"');

    const decision = fetchMock.mock.calls.find(
      (c) => c[0] === '/api/chat/permission-decision',
    );
    // The WHOLE body: the decision names a skill and nothing else. Slice 2c
    // removed the connector arm, so no `connectorId` can ride it.
    expect(JSON.parse(String(decision?.[1]?.body))).toEqual({
      conversationId: 'cnv-1',
      skillId: 'linear-issues',
      shown: { hosts: ['api.linear.app'], slots: ['api_key'], npm: [], pypi: [] },
    });
    // CSRF: the route is gated on this header, not on a token.
    expect(decision?.[1]?.headers).toMatchObject({ 'x-requested-with': 'ax-admin' });

    // THE PROPERTY THAT MATTERS: the secret went to the vault and nowhere else.
    // Asserting it is in the credential body proves it arrived; only this
    // proves it did not ALSO ride the decision, which is the request that gets
    // logged, replayed and correlated downstream. Both spellings, because
    // "it is base64 so it is fine" is not a thing.
    expect(decision?.[1]?.body).not.toContain('lin_test_123');
    expect(decision?.[1]?.body).not.toContain('bGluX3Rlc3RfMTIz');
  });
});

describe('a host grant', () => {
  test('posts to allow-host — NOT to the decision route, which has no host arm', async () => {
    const fetchMock = okFetch();
    const { onResolved } = row(hostReq);

    expect(screen.getByText('Allow access to example.org?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /just this once/i }));

    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('host:example.org'));
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).toContain('/api/chat/allow-host');
    expect(urls).not.toContain('/api/chat/permission-decision');
    expect(fetchMock.mock.calls[0]?.[1]?.body).toContain('"persist":false');
    expect(fetchMock.mock.calls[0]?.[1]?.body).toContain('"sessionId":"sess-9"');
  });

  test('"Always for this agent" is the durable answer — it persists', async () => {
    const fetchMock = okFetch();
    row(hostReq);

    fireEvent.click(screen.getByRole('button', { name: /always for this agent/i }));

    await waitFor(() =>
      expect(fetchMock.mock.calls[0]?.[1]?.body).toContain('"persist":true'),
    );
  });

  test('"Just this once" on a live session: the row goes, and a toast says the site is allowed', async () => {
    hostFetch(true);
    const { onResolved } = row(hostReq);

    fireEvent.click(screen.getByRole('button', { name: /just this once/i }));

    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('host:example.org'));
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith({ title: HOST_ALLOWED_TITLE, description: HOST_ALLOWED_DETAIL });
    expect(JSON.stringify(show.mock.calls)).not.toContain('example.org');
  });

  /*
    "Always for this agent" says whether the site was KEPT (TASK-1212). Three
    rules hold whatever the words become: never "Site allowed" or "from now
    on" unless it was kept, a full list says it is full, and never the host
    (model-chosen text).
  */
  const alwaysCases: Array<[string, { added: boolean; kept: boolean; full?: true }, string, string]> = [
    ['kept, while the session was live', { added: true, kept: true }, HOST_ALLOWED_TITLE, HOST_ALLOWED_DETAIL],
    ['kept after the session had ended', { added: false, kept: true }, HOST_ALLOWED_TITLE, HOST_ALLOWED_DETAIL],
    ['the list is full, live', { added: true, kept: false, full: true }, HOST_FOR_NOW_TITLE, HOST_LIST_FULL_DETAIL],
    ['the list is full, ended', { added: false, kept: false, full: true }, HOST_ENDED_TITLE, HOST_LIST_FULL_DETAIL],
    ['not kept, live', { added: true, kept: false }, HOST_FOR_NOW_TITLE, HOST_NOT_KEPT_DETAIL],
    ['not kept, ended', { added: false, kept: false }, HOST_ENDED_TITLE, HOST_ENDED_DETAIL],
  ];
  test.each(alwaysCases)(
    '"Always for this agent", %s: the row goes, and the toast says so',
    async (_label, answer, title, detail) => {
      const fetchMock = hostAnswer(answer);
      const { onResolved } = row(hostReq);

      fireEvent.click(screen.getByRole('button', { name: /always for this agent/i }));

      await waitFor(() => expect(onResolved).toHaveBeenCalledWith('host:example.org'));
      expect(fetchMock.mock.calls[0]?.[1]?.body).toContain('"persist":true');
      expect(show).toHaveBeenCalledTimes(1);
      expect(show).toHaveBeenCalledWith({ title, description: detail });
      const said = JSON.stringify(show.mock.calls);
      expect(said).not.toContain('example.org');
      if (!answer.kept) expect(said).not.toMatch(/site allowed|from now on/i);
      if (answer.full === true) expect(said).toMatch(/full/i);
    },
  );

  test('an "Always" answer that does not say whether the site was kept: the row goes with no toast', async () => {
    hostAnswer({ added: true });
    const { onResolved } = row(hostReq);

    fireEvent.click(screen.getByRole('button', { name: /always for this agent/i }));

    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('host:example.org'));
    expect(show).not.toHaveBeenCalled();
  });

  test("Always sends the grant's agentId; Just this once does not", async () => {
    const fetchMock = hostAnswer({ added: false, kept: true });
    const always = row(hostReq);
    fireEvent.click(screen.getByRole('button', { name: /always for this agent/i }));
    await waitFor(() => expect(always.onResolved).toHaveBeenCalled());
    always.unmount();

    const once = row(hostReq);
    fireEvent.click(screen.getByRole('button', { name: /just this once/i }));
    await waitFor(() => expect(once.onResolved).toHaveBeenCalled());

    const sent = fetchMock.mock.calls.map((c) => JSON.parse(c[1]?.body as string) as unknown);
    expect(sent).toStrictEqual([
      { sessionId: 'sess-9', host: 'example.org', persist: true, agentId: 'a-quill' },
      { sessionId: 'sess-9', host: 'example.org', persist: false },
    ]);
  });

  test('a session that had already ended: the row goes, and the toast says nothing changed', async () => {
    hostFetch(false);
    const { onResolved } = row(hostReq);

    fireEvent.click(screen.getByRole('button', { name: /just this once/i }));

    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('host:example.org'));
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith({ title: HOST_ENDED_TITLE, description: HOST_ENDED_DETAIL });
    expect(JSON.stringify(show.mock.calls)).not.toContain('example.org');
  });

  test("an answer it can't read: the row goes with no toast", async () => {
    okFetch();
    const { onResolved } = row(hostReq);

    fireEvent.click(screen.getByRole('button', { name: /just this once/i }));

    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('host:example.org'));
    expect(show).not.toHaveBeenCalled();
  });

  test('offers all three answers — once, always, and no', () => {
    row(hostReq);

    expect(screen.getByRole('button', { name: /just this once/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /always for this agent/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /not now/i })).toBeInTheDocument();
  });
});

describe('turning a grant down (TASK-444)', () => {
  /*
    THE CLAIM THIS BLOCK REPLACES was "turning a grant down is purely local —
    it drops the row and calls nothing". True of the code, wrong about the
    product. A `skill` grant is pending ON THE SERVER:
    `pendingGrantsForUser` enumerates it on every workspace mount, so a refusal
    nobody recorded came straight back on the next reload and re-asked a
    question the person had already answered — and the only way to find that
    out was to reload and see it again.

    A `host` grant keeps the old path, and that is not an oversight. See the
    host case near the bottom of this block.
  */

  test('a skill grant is recorded as declined BEFORE the row goes', async () => {
    const fetchMock = okFetch();
    const { onResolved } = row(skillReq);

    fireEvent.click(screen.getByRole('button', { name: GRANT_REJECT_LABEL }));

    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('skill:linear-issues'));

    const decline = fetchMock.mock.calls.find(
      (c) => c[0] === '/api/workspace/grants/decline',
    );
    expect(decline).toBeDefined();
    expect(decline?.[1]?.method).toBe('POST');
    // The WHOLE body, not a `toContain`: the point of this wire shape is that
    // no storage key crosses it (invariant 1), and only an exact match can say
    // that a `key`, a `prefix` or a client-supplied timestamp is ABSENT.
    expect(JSON.parse(String(decline?.[1]?.body))).toEqual({
      agentId: 'a-quill',
      kind: 'skill',
      subjectId: 'linear-issues',
    });
    // CSRF: this route is gated on the header, like every other workspace write.
    expect(decline?.[1]?.headers).toMatchObject({ 'x-requested-with': 'ax-admin' });
  });

  test('a decline the server never heard leaves the row where it was', async () => {
    /*
      503 is the answer when there is nowhere durable to write the refusal —
      and it is exactly the case where dropping the row would be a lie, because
      that grant is coming back on the next mount. So the row stays and says
      so. Resolving silently here would be the same false promise this card is
      about, one layer down.
    */
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 503 }));
    const { onResolved } = row(skillReq);

    fireEvent.click(screen.getByRole('button', { name: GRANT_REJECT_LABEL }));

    expect(await screen.findByText(HTTP_UNAVAILABLE)).toBeInTheDocument();
    expect(onResolved).not.toHaveBeenCalled();
    expect(screen.getByTestId('grant-skill:linear-issues')).toBeInTheDocument();
    // Still answerable — the way out came back rather than staying disabled.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: GRANT_REJECT_LABEL })).toBeEnabled(),
    );
    // No status code and no route name on screen.
    expect(screen.queryByText(/503/)).not.toBeInTheDocument();
    expect(screen.queryByText(/grants\/decline/)).not.toBeInTheDocument();
  });

  test('the half-typed key is gone the moment the decline lands', async () => {
    okFetch();
    const { onResolved } = row(skillReq);

    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'lin_partial' },
    });
    fireEvent.click(screen.getByRole('button', { name: GRANT_REJECT_LABEL }));

    // BOTH halves, because they are two different stores and only one of them
    // used to be cleared: `workspace-grant-drafts.ts` outlives the component
    // (TASK-389), and `values` is what THIS render is painting. A row that
    // clears the draft and goes on showing the secret has withdrawn nothing.
    expect(getGrantDraft(grantKey(skillReq, 'a-quill'))).toEqual({});
    expect(screen.getByLabelText('API key')).toHaveValue('');
    await waitFor(() => expect(onResolved).toHaveBeenCalled());
  });

  test('the half-typed key is gone even when the decline FAILS', async () => {
    // The person's intent is withdrawal. Whether we managed to tell the server
    // is our problem, not a reason to leave their key on screen — so the clear
    // is unconditional, and happens before the POST is even attempted.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 503 }));
    row(skillReq);

    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'lin_partial' },
    });
    fireEvent.click(screen.getByRole('button', { name: GRANT_REJECT_LABEL }));

    expect(getGrantDraft(grantKey(skillReq, 'a-quill'))).toEqual({});
    expect(screen.getByLabelText('API key')).toHaveValue('');
    expect(await screen.findByText(HTTP_UNAVAILABLE)).toBeInTheDocument();
  });

  test('a host grant stays purely local — nothing is sent, the row goes at once', () => {
    /*
      THE ARM THAT MUST NOT CHANGE, which is why this is a case of its own and
      not "the old test, kept". A host wall is turn-scoped and
      `chunk-buffer.ts`'s `pendingGrantsForUser` deliberately never enumerates
      it, so this refusal cannot come back on a reload — there is nothing to
      suppress. Recording it would be worse than useless: a later session that
      hits the same wall is a genuinely NEW need, and an old "not now" would
      answer it in the person's absence.

      So the obvious over-fix — make every "Not now" durable — fails here.
    */
    const fetchMock = okFetch();
    const { onResolved } = row(hostReq);

    fireEvent.click(screen.getByRole('button', { name: GRANT_REJECT_LABEL }));

    expect(onResolved).toHaveBeenCalledWith('host:example.org');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('the skill arm says what "Not now" actually means', () => {
    // "Not now" reads as permanent and it is not. The hint is what makes the
    // label honest — without it the copy promises a dismissal while the code
    // delivers a deferral.
    row(skillReq);

    expect(screen.getByText(GRANT_REJECT_HINT)).toBeInTheDocument();
  });

  test('the host arm says it too — it is true of both', () => {
    // A host "Not now" also only comes back when the agent hits that wall
    // again. Same sentence, different reason.
    row(hostReq);

    expect(screen.getByText(GRANT_REJECT_HINT)).toBeInTheDocument();
  });
});

describe('when the POST fails', () => {
  test('the row stays, says a sentence, and never shows the status', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 500 }));
    const { onResolved } = row(hostReq);

    fireEvent.click(screen.getByRole('button', { name: /just this once/i }));

    expect(await screen.findByText(HTTP_SERVER_ERROR)).toBeInTheDocument();
    // Not cleared: a silent clear would read as "granted" for something that
    // was not.
    expect(onResolved).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    // The row is still answerable — the button came back.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /just this once/i })).toBeEnabled(),
    );
    // No status code, no route name, no reason code on screen.
    expect(screen.queryByText(/500/)).not.toBeInTheDocument();
    expect(screen.queryByText(/allow-host/)).not.toBeInTheDocument();
  });

  test('a failed credential write does not go on to grant the capability', async () => {
    // The key write is first. If it fails, the decision POST must not run —
    // otherwise the grant lands with no key behind it and the agent fails later
    // for a reason nobody can trace back to here.
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 500 }));
    const { onResolved } = row(skillReq);

    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'lin_test_123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    await screen.findByText(HTTP_SERVER_ERROR);
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).not.toContain('/api/chat/permission-decision');
    expect(onResolved).not.toHaveBeenCalled();
  });
});

describe('without a conversation', () => {
  test('the connect button is disabled, and says why', () => {
    // A SLOTLESS request on purpose. Using the skill fixture here proved
    // nothing: its unfilled `api_key` slot disables Connect on its own, so the
    // test passed with the conversation guard deleted. This fixture has no
    // slots, so the only thing that can disable this button is the missing
    // conversation.
    row(reachOnlyReq, null);

    expect(screen.getByRole('button', { name: /^connect$/i })).toBeDisabled();
    // And it is not a dead control: the one disabled state a person cannot fix
    // by typing is the one that most needs a sentence.
    expect(screen.getByText(GRANT_NO_CONVERSATION)).toBeInTheDocument();
  });

  test('a filled slot is not enough on its own', () => {
    // The other half of the same guard: fill the key, still no conversation.
    row(skillReq, null);
    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'lin_test_123' },
    });

    expect(screen.getByRole('button', { name: /^connect$/i })).toBeDisabled();
    expect(screen.getByText(GRANT_NO_CONVERSATION)).toBeInTheDocument();
  });
});

describe('a half-typed value surviving the row leaving and re-entering the thread (TASK-389)', () => {
  /*
    THIS IS THE CORE ACCEPTANCE TEST, and it FAILS against pre-fix code: `values`
    was `useState<Record<string,string>>({})`, seeded fresh on every mount, so a
    row that unmounts (tab switch, route change — see `workspace-grant-drafts.ts`
    and TASK-389's plan for which of the card's three named paths actually
    reproduce) and remounts starts blank. Simulated here as unmount + a FRESH
    `GrantRow` instance for the same grant key, which is exactly what both real
    render sites (`TodayView`, `AgentConversation`) do: they don't keep the old
    component around, they stop rendering it and later render a brand new one.
  */
  test('a partially-typed key survives unmount and remount', () => {
    const { unmount } = render(
      <GrantRow
        agentName={null}
        grant={{ key: grantKey(skillReq, 'a-quill'), request: skillReq, conversationId: 'cnv-1', agentId: 'a-quill' }}
        onResolved={vi.fn()}
        onGranted={vi.fn(async () => true)}
      />,
    );

    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'lin_partial' },
    });
    expect(screen.getByLabelText('API key')).toHaveValue('lin_partial');

    unmount();

    render(
      <GrantRow
        agentName={null}
        grant={{ key: grantKey(skillReq, 'a-quill'), request: skillReq, conversationId: 'cnv-1', agentId: 'a-quill' }}
        onResolved={vi.fn()}
        onGranted={vi.fn(async () => true)}
      />,
    );

    expect(screen.getByLabelText('API key')).toHaveValue('lin_partial');
  });

  test('approving the grant clears the draft — a stale secret does not outlive its prompt', async () => {
    okFetch();
    row(skillReq);

    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'lin_partial' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    // The clear happens after the PERMISSION-DECISION post, not the earlier
    // credential write `okFetch` also satisfies — wait on the draft itself
    // rather than an intermediate fetch call, so this doesn't depend on
    // exactly which microtask ordering resolves first.
    await waitFor(() => expect(getGrantDraft(grantKey(skillReq, 'a-quill'))).toEqual({}));
  });

  test('turning the grant down clears the draft too', async () => {
    // `okFetch` because turning a skill grant down now POSTs the decline
    // (TASK-444). The clear itself is still SYNCHRONOUS — it happens before
    // the request, on purpose — so the assertion below is unchanged; the await
    // only lets the request this click started finish inside the test.
    const fetchMock = okFetch();
    row(skillReq);

    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'lin_partial' },
    });
    fireEvent.click(screen.getByRole('button', { name: /not now/i }));

    expect(getGrantDraft(grantKey(skillReq, 'a-quill'))).toEqual({});
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  });
});

/*
  TASK-700 — the launch disclosure (TASK-328) on the surface the assistant itself
  raises: it proposed a skill and asks for the key to make it work.
  This is the most likely place for a first-time person to hand an assistant a key,
  in the middle of a conversation, so it says — next to the key, before Connect —
  what that key lets the assistant do.

  It follows the KEY, not the kind: a grant with key slots (typed OR already saved)
  is handing access over; a grant with none (reach only) is not, and a notice there would be about something that is not
  happening.
*/
describe('access disclosure (TASK-700)', () => {
  const NOTICE = 'connector-access-notice';

  test('a grant asking for a key shows the key notice, between the key and Connect', () => {
    row(skillReq);
    const notice = screen.getByTestId(NOTICE);
    expect(notice).toHaveTextContent(connectorAccessCopy('key').headline);
    expect(notice).toHaveTextContent(connectorAccessCopy('key').details);
    const keySafety = screen.getByText(KEY_SAFETY);
    const reassurance = screen.getByText(GRANT_REASSURANCE);
    const connect = screen.getByRole('button', { name: /^connect$/i });
    // Reads top to bottom: where the key goes -> what it lets the agent do ->
    // the reassurance about the button -> the button.
    expectDocumentOrder([keySafety, notice, reassurance, connect]);
  });

  test('a grant whose key is already saved still shows it: Connect attaches that key', () => {
    row({ ...skillReq, slots: [{ slot: 'api_key', kind: 'api-key', haveExisting: true }] });
    expect(screen.getAllByTestId(NOTICE)).toHaveLength(1);
  });

  test('one notice however many keys the grant asks for', () => {
    row({
      ...skillReq,
      slots: [
        { slot: 'client_id', kind: 'api-key' },
        { slot: 'client_secret', kind: 'api-key' },
      ],
    });
    expect(screen.getAllByLabelText(/api key|client/i).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByTestId(NOTICE)).toHaveLength(1);
  });

  test('a grant that needs no key hands over no key, so shows no notice', () => {
    row(reachOnlyReq);
    expect(screen.queryByTestId(NOTICE)).toBeNull();
  });

  test('a host grant is about a site, not a key: no notice', () => {
    row(hostReq);
    expect(screen.queryByTestId(NOTICE)).toBeNull();
  });

  test('once the grant has landed and the row only reports the stopped agent, the notice is gone', async () => {
    okFetch();
    // The agent did not start again -> the row stays, wearing one sentence.
    const saved: PermissionRequest = { ...skillReq, slots: [{ slot: 'api_key', kind: 'api-key', haveExisting: true }] };
    row(saved, 'cnv-1', vi.fn(async () => false));
    expect(screen.getByTestId(NOTICE)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));
    const line = await waitFor(() => grantLanding(grantKey(saved, 'a-quill')));
    expect(line.textContent).toBe(GRANT_NOT_RESUMED);
    expect(screen.queryByTestId(NOTICE)).toBeNull();
  });

  test('it is a note, so a failed connect is still the only alert on the row', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 500 }));
    row({ ...skillReq, slots: [{ slot: 'api_key', kind: 'api-key', haveExisting: true }] });
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));
    await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByTestId(NOTICE)).toBeInTheDocument();
  });
});

describe('invalid caller-id credential floor', () => {
  test('does not submit a blank skill destination floor', async () => {
    const fetchMock = okFetch();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const slots = [{ slot: 'api_key', kind: 'api-key' as const }];
    const request: PermissionRequest = { ...skillReq, skillId: '   ', slots };
    const { onResolved, onGranted } = row(request);
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'test-only-key' } });
    const connect = screen.getByRole('button', { name: /^connect$/i });
    expect(connect).toBeEnabled();
    fireEvent.click(connect);
    const error = await screen.findByRole('alert');
    expect(error.textContent?.trim()).not.toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onResolved).not.toHaveBeenCalled();
    expect(onGranted).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /^connect$/i })).toBeEnabled();
  });
});

/*
  Slice 5 — a connector's key (`account:<service>`) belongs to the agent or the
  workspace, never to the person answering the card. So the card asks for no
  connector key: it says who can add one. A skill's own key (`skill-slot`) is
  still the person's to type.
*/
describe('a grant that needs a connector key', () => {
  // SIGNINS-7 — the card can't tell whether the connector is already on the
  // agent (only its sign-in missing) or not added yet, so one sentence covers
  // both, and points at the place that fixes either.
  const ASK_ADMIN = 'Add Linear to this agent, or sign it in, from its Connectors tab.';
  const connectorSlotReq: PermissionRequest = {
    ...skillReq,
    slots: [{ slot: 'api_key', kind: 'api-key', service: 'linear' }],
  };

  test('says where to add or sign it in, and offers no key field', () => {
    row(connectorSlotReq);
    expect(screen.getByText(ASK_ADMIN)).toBeInTheDocument();
    // A note, so a failed Connect stays the row's only alert.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByLabelText('API key')).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByText(KEY_SAFETY)).toBeNull();
    // Nothing is handed over from here, so there is no key to disclose.
    expect(screen.queryByTestId('connector-access-notice')).toBeNull();
    // Nothing typed here can fill it, so it doesn't hold Connect back.
    expect(screen.getByRole('button', { name: /^connect$/i })).toBeEnabled();
    expect(screen.queryByText(SLOT_HINT)).toBeNull();
  });

  test('a legacy card naming the account the same way gets the same answer', () => {
    row({ ...skillReq, slots: [{ slot: 'api_key', kind: 'api-key', account: 'linear' }] });
    expect(screen.getByText(ASK_ADMIN)).toBeInTheDocument();
    expect(screen.queryByLabelText('API key')).toBeNull();
  });

  test('Connect writes no connector key — not even one left in a draft — and posts the decision', async () => {
    const fetchMock = okFetch();
    const key = grantKey(connectorSlotReq, 'a-quill');
    setGrantDraftValue(key, 'api_key', 'lin_left_over');
    const { onResolved } = row(connectorSlotReq);
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));
    await waitFor(() => expect(onResolved).toHaveBeenCalled());
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.filter((u) => u.includes('/destinations/'))).toEqual([]);
    expect(urls).toContain('/api/chat/permission-decision');
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain(btoa('lin_left_over'));
  });

  test('a connector key the agent already has is used, not asked about', () => {
    row({
      ...skillReq,
      slots: [{ slot: 'api_key', kind: 'api-key', service: 'linear', haveExisting: true }],
    });
    expect(screen.queryByText(ASK_ADMIN)).toBeNull();
    expect(screen.getByText(/already set up/)).toBeInTheDocument();
    expect(screen.getByTestId('connector-access-notice')).toBeInTheDocument();
  });

  test('a skill’s own key beside it is still asked for, and written', async () => {
    const fetchMock = okFetch();
    const mixed: PermissionRequest = {
      ...skillReq,
      slots: [
        { slot: 'api_key', kind: 'api-key', service: 'linear' },
        { slot: 'webhook_secret', kind: 'api-key' },
      ],
    };
    const { onResolved } = row(mixed);
    expect(screen.getByText(ASK_ADMIN)).toBeInTheDocument();
    const field = screen.getByLabelText(/webhook secret/i);
    expect(screen.getByRole('button', { name: /^connect$/i })).toBeDisabled();
    fireEvent.change(field, { target: { value: 'whsec_1' } });
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));
    await waitFor(() => expect(onResolved).toHaveBeenCalled());
    const creds = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/destinations/'));
    expect(creds.map((c) => c[0])).toEqual(['/settings/destinations/skill-slot/credential']);
  });
});

describe('a grant that landed while the agent was still working on a reply (TASK-1150)', () => {
  test('says so, keeps the row, and Got it clears it', async () => {
    okFetch();
    const { onResolved } = row(
      { ...skillReq, slots: [{ slot: 'api_key', kind: 'api-key', haveExisting: true }] },
      'cnv-1',
      vi.fn(async (): Promise<GrantResume> => 'reply-when-done'),
    );
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    expect(await screen.findByText(GRANT_NOT_RESUMED_BUSY)).toBeInTheDocument();
    expect(screen.queryByText(GRANT_NOT_RESUMED)).toBeNull();
    expect(onResolved).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(onResolved).toHaveBeenCalledTimes(1);
  });
});

/*
  S7b-4 moves this row onto package parts, and what must not move with it is pinned here: the order each arm reads in,
  which buttons it offers and in what order, what is held while an answer is on its way, what gates Connect, where a
  typed key goes, and that text from the model or a third party stays text. Every query asks for words, roles, labels
  and the `grant-<key>` scope, never for how the row is drawn, so each one holds on the old DOM and the new one.
*/
describe('S7b-4: each arm keeps its order, gating and busy state', () => {
  /** `fullSkillReq`'s already-set-up key: a connector key (its account is `linear`), so "set up", not "saved". */
  const SAVED_LINE = 'Using the Linear webhook secret that’s already set up.';

  /** `fullSkillReq`'s row from its title down to the reassurance, as elements, top to bottom. */
  function fullSkillHead(): HTMLElement[] {
    const scope = scopeOf(fullSkillReq);
    return [
      screen.getByText(grantTitle(fullSkillReq)),
      screen.getByText('File and read Linear issues'),
      screen.getByText(AUTHORED_SKILL_WARNING),
      screen.getByText(REACH_LEAD_IN),
      within(scope).getByText('api.linear.app'),
      within(scope).getByText('uploads.linear.app'),
      screen.getByLabelText('API key'),
      // The account the saved key belongs to, then the sentence about it.
      within(scope).getByText('Linear'),
      screen.getByText(SAVED_LINE),
      screen.getByText(connectorSetupHint('linear')),
      screen.getByTestId('connector-access-notice'),
      screen.getByText(PACKAGES_LINE),
      screen.getByText(GRANT_REASSURANCE),
    ];
  }

  describe('order', () => {
    test('the host arm reads: the question, why, the host, the three answers, then what "Not now" means', () => {
      row(hostReq);
      const scope = scopeOf(hostReq);
      expectDocumentOrder([
        screen.getByText(grantTitle(hostReq)),
        screen.getByText(HOST_WALL_EXPLANATION),
        within(scope).getByText('example.org'),
        screen.getByRole('button', { name: HOST_ALLOW_ONCE_LABEL }),
        screen.getByRole('button', { name: HOST_ALLOW_ALWAYS_LABEL }),
        screen.getByRole('button', { name: GRANT_REJECT_LABEL }),
        screen.getByText(GRANT_REJECT_HINT),
      ]);
    });

    test('a failed host answer says so between the host and the answers', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 500 }));
      row(hostReq);

      fireEvent.click(screen.getByRole('button', { name: HOST_ALLOW_ONCE_LABEL }));

      const alert = await screen.findByRole('alert');
      await waitFor(() => expect(screen.getByRole('button', { name: HOST_ALLOW_ONCE_LABEL })).toBeEnabled());
      const scope = scopeOf(hostReq);
      expectDocumentOrder([
        screen.getByText(grantTitle(hostReq)),
        screen.getByText(HOST_WALL_EXPLANATION),
        within(scope).getByText('example.org'),
        alert,
        screen.getByRole('button', { name: HOST_ALLOW_ONCE_LABEL }),
        screen.getByRole('button', { name: HOST_ALLOW_ALWAYS_LABEL }),
        screen.getByRole('button', { name: GRANT_REJECT_LABEL }),
        screen.getByText(GRANT_REJECT_HINT),
      ]);
    });

    test('the skill arm reads top to bottom, and its answers come after everything they answer', () => {
      row(fullSkillReq);
      expectDocumentOrder([
        ...fullSkillHead(),
        screen.getByRole('button', { name: GRANT_CONNECT_LABEL }),
        screen.getByRole('button', { name: GRANT_REJECT_LABEL }),
        screen.getByText(SLOT_HINT),
        screen.getByText(GRANT_REJECT_HINT),
      ]);
    });

    test('a key the skill already has reads its name, then "you already saved", in its slot’s place', () => {
      /*
        The skill's OWN saved key: no account and no service, so it says "you already saved", where `fullSkillReq`'s
        saved key is a connector's and says "already set up". A key to type comes before it and a connector key after
        it, so this also holds the slots in the order the grant lists them.
      */
      const ownKeyReq: PermissionRequest = {
        ...skillReq,
        slots: [
          { slot: 'client_id', kind: 'api-key' },
          { slot: 'api_key', kind: 'api-key', haveExisting: true },
          { slot: 'linear_token', kind: 'api-key', service: 'linear' },
        ],
      };
      row(ownKeyReq);
      const scope = scopeOf(ownKeyReq);
      expectDocumentOrder([
        screen.getByText(grantTitle(ownKeyReq)),
        screen.getByText('File and read Linear issues'),
        screen.getByText(REACH_LEAD_IN),
        within(scope).getByText('api.linear.app'),
        screen.getByLabelText('Client ID'),
        // The saved key's name, then the sentence about it.
        within(scope).getByText('API key'),
        screen.getByText('Using the API key you already saved.'),
        screen.getByText(connectorSetupHint('linear')),
        screen.getByTestId('connector-access-notice'),
        screen.getByText(GRANT_REASSURANCE),
        screen.getByRole('button', { name: GRANT_CONNECT_LABEL }),
        screen.getByRole('button', { name: GRANT_REJECT_LABEL }),
        screen.getByText(SLOT_HINT),
        screen.getByText(GRANT_REJECT_HINT),
      ]);
    });

    test('a failed Connect says so between the reassurance and Connect', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 500 }));
      row(fullSkillReq);

      fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'lin_test_123' } });
      fireEvent.click(screen.getByRole('button', { name: GRANT_CONNECT_LABEL }));

      const alert = await screen.findByRole('alert');
      await waitFor(() => expect(screen.getByRole('button', { name: GRANT_CONNECT_LABEL })).toBeEnabled());
      expectDocumentOrder([
        ...fullSkillHead(),
        alert,
        screen.getByRole('button', { name: GRANT_CONNECT_LABEL }),
        screen.getByRole('button', { name: GRANT_REJECT_LABEL }),
        screen.getByText(GRANT_REJECT_HINT),
      ]);
    });

    test('the stalled arm keeps only its sentence and its way out, under the title it answers', async () => {
      okFetch();
      row(fullSkillReq, 'cnv-1', vi.fn(async () => false));

      fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'lin_test_123' } });
      fireEvent.click(screen.getByRole('button', { name: GRANT_CONNECT_LABEL }));

      await waitFor(() => grantLanding(grantKey(fullSkillReq, 'a-quill')));
      const scope = scopeOf(fullSkillReq);
      expect(scope.textContent).toBe(GRANT_NOT_RESUMED + GRANT_NOT_RESUMED_DISMISS);
      expectDocumentOrder([screen.getByText(grantTitle(fullSkillReq)), scope]);
    });
  });

  describe('buttons', () => {
    test('the host arm offers once, always, then not now', () => {
      row(hostReq);
      expect(buttonNames(scopeOf(hostReq))).toEqual([HOST_ALLOW_ONCE_LABEL, HOST_ALLOW_ALWAYS_LABEL, GRANT_REJECT_LABEL]);
    });

    test('the skill arm offers Connect, then Not now', () => {
      row(fullSkillReq);
      expect(buttonNames(scopeOf(fullSkillReq))).toEqual([GRANT_CONNECT_LABEL, GRANT_REJECT_LABEL]);
    });

    test('the stalled arm offers only Got it', async () => {
      okFetch();
      row(fullSkillReq, 'cnv-1', vi.fn(async () => false));
      fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'lin_test_123' } });
      fireEvent.click(screen.getByRole('button', { name: GRANT_CONNECT_LABEL }));

      await waitFor(() => grantLanding(grantKey(fullSkillReq, 'a-quill')));
      expect(buttonNames(scopeOf(fullSkillReq))).toEqual([GRANT_NOT_RESUMED_DISMISS]);
    });
  });

  describe('busy', () => {
    test('while "Always for this agent" is on its way every answer is held, and the first reads "Allowing…"', async () => {
      /*
        The quirk is pinned on purpose: the label swap lives on "Just this once" whichever host button was pressed. A
        follow-up moves every consent button to the package's busy state at once; until then the row keeps it.
      */
      const held = heldFetch({ added: true, kept: true });
      const { onResolved } = row(hostReq);

      const always = screen.getByRole('button', { name: HOST_ALLOW_ALWAYS_LABEL });
      always.focus();
      fireEvent.click(always);

      const buttons = within(scopeOf(hostReq)).getAllByRole('button');
      expect(buttons.map((b) => b.textContent)).toEqual([HOST_ALLOWING_LABEL, HOST_ALLOW_ALWAYS_LABEL, GRANT_REJECT_LABEL]);
      for (const b of buttons) expect(b).toBeDisabled();
      expect(held.spy).toHaveBeenCalledTimes(1);

      held.release();
      await waitFor(() => expect(onResolved).toHaveBeenCalledWith('host:example.org'));
      expect(held.spy).toHaveBeenCalledTimes(1);
    });

    test('a second press of "Just this once" while the first is on its way sends nothing more', async () => {
      const held = heldFetch({ added: true });
      const { onResolved } = row(hostReq);

      const once = screen.getByRole('button', { name: HOST_ALLOW_ONCE_LABEL });
      fireEvent.click(once);
      fireEvent.click(once);
      held.release();

      await waitFor(() => expect(onResolved).toHaveBeenCalledTimes(1));
      expect(held.spy).toHaveBeenCalledTimes(1);
    });

    test('while Connect is on its way it reads "Connecting…" and neither answer can be pressed', async () => {
      const held = heldFetch({ ok: true });
      const { onResolved } = row(skillReq);

      fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'lin_test_123' } });
      fireEvent.click(screen.getByRole('button', { name: GRANT_CONNECT_LABEL }));

      const buttons = within(scopeOf(skillReq)).getAllByRole('button');
      expect(buttons.map((b) => b.textContent)).toEqual([GRANT_CONNECTING_LABEL, GRANT_REJECT_LABEL]);
      for (const b of buttons) expect(b).toBeDisabled();

      held.release();
      await waitFor(() => expect(onResolved).toHaveBeenCalledWith('skill:linear-issues'));
    });
  });

  describe('gating', () => {
    test('without a conversation the hint says what is missing: the key first, then the conversation', () => {
      row(skillReq, null);
      expect(screen.getByText(SLOT_HINT)).toBeInTheDocument();
      expect(screen.queryByText(GRANT_NO_CONVERSATION)).toBeNull();

      fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'lin_test_123' } });

      expect(screen.queryByText(SLOT_HINT)).toBeNull();
      expect(screen.getByText(GRANT_NO_CONVERSATION)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: GRANT_CONNECT_LABEL })).toBeDisabled();
    });

    test('a key of only spaces is no key: Connect stays off and the hint stays', () => {
      row(skillReq);
      fireEvent.change(screen.getByLabelText('API key'), { target: { value: '   ' } });

      expect(screen.getByRole('button', { name: GRANT_CONNECT_LABEL })).toBeDisabled();
      expect(screen.getByText(SLOT_HINT)).toBeInTheDocument();
    });

    test('a pasted key is trimmed before it is written, and the decision carries neither form of it', async () => {
      const fetchMock = okFetch();
      const { onResolved } = row(skillReq);

      fireEvent.change(screen.getByLabelText('API key'), { target: { value: '  sk-walk  ' } });
      fireEvent.click(screen.getByRole('button', { name: GRANT_CONNECT_LABEL }));
      await waitFor(() => expect(onResolved).toHaveBeenCalled());

      const cred = fetchMock.mock.calls.find((c) => c[0] === '/settings/destinations/skill-slot/credential');
      expect(JSON.parse(String(cred?.[1]?.body))).toMatchObject({ payloadB64: btoa('sk-walk') });
      const decision = fetchMock.mock.calls.find((c) => c[0] === '/api/chat/permission-decision');
      expect(decision).toBeDefined();
      expect(String(decision?.[1]?.body)).not.toContain('sk-walk');
      expect(String(decision?.[1]?.body)).not.toContain(btoa('sk-walk'));
    });
  });

  describe('what each arm says', () => {
    test('the authored warning shows exactly when the agent wrote the skill', () => {
      const authored = row({ ...skillReq, authored: true });
      expect(screen.getByText(AUTHORED_SKILL_WARNING)).toBeInTheDocument();
      authored.unmount();

      const notAuthored = row({ ...skillReq, authored: false });
      expect(screen.queryByText(AUTHORED_SKILL_WARNING)).toBeNull();
      notAuthored.unmount();

      row(skillReq);
      expect(screen.queryByText(AUTHORED_SKILL_WARNING)).toBeNull();
    });

    test('the host arm says why it is asking', () => {
      row(hostReq);
      expect(screen.getByText(HOST_WALL_EXPLANATION)).toBeInTheDocument();
    });

    test.each([
      ['host', hostReq],
      ['skill', skillReq],
    ] as const)('the %s arm at rest raises no alert', (_arm, request) => {
      row(request);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    test('a resume that throws still stalls the row with the sentence, never an alert, and the typed key is gone', async () => {
      okFetch();
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { onResolved } = row(
        skillReq,
        'cnv-1',
        vi.fn(async (): Promise<GrantResume> => {
          throw new Error('the resume blew up');
        }),
      );

      fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'lin_test_123' } });
      expect(getGrantDraft(grantKey(skillReq, 'a-quill'))).toEqual({ api_key: 'lin_test_123' });
      fireEvent.click(screen.getByRole('button', { name: GRANT_CONNECT_LABEL }));

      const line = await waitFor(() => grantLanding(grantKey(skillReq, 'a-quill')));
      expect(line.textContent).toBe(GRANT_NOT_RESUMED);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(getGrantDraft(grantKey(skillReq, 'a-quill'))).toEqual({});
      expect(onResolved).not.toHaveBeenCalled();
    });
  });
});

describe('S7b-4: the key field, and text the row did not write', () => {
  test('the key field is a secret field: masked, not remembered, not spellchecked, and says where the key goes', () => {
    row(skillReq);
    const input = screen.getByLabelText('API key') as HTMLInputElement;

    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(input).toHaveAttribute('spellcheck', 'false');
    // Each password manager's own opt-out: `autocomplete="off"` alone doesn't stop them offering to save the key.
    expect(input).toHaveAttribute('data-1p-ignore');
    expect(input).toHaveAttribute('data-lpignore', 'true');
    expect(input).toHaveAttribute('data-bwignore');
    expect(input).toHaveAccessibleDescription(KEY_SAFETY);
  });

  /*
    The host, the skill's description and its reach hosts are chosen by the model, and the account and the connector
    service come off the wire. Each payload is the shape of one way text turns into something else: HTML that builds
    an element, a markdown link that builds an `href`, markdown emphasis that builds a `strong`. The row must show the
    host, the description and the reach hosts as given, and the account and the service as the words it makes of them,
    build nothing from any of them, and put none of them where a browser loads or names something. Since the move took
    the badges off, that means no attribute at all, `title` included: the skill grant's pin is below, and the host
    arm's is in "the host arm on package parts".
  */
  const PAYLOADS = ['<img src=x onerror=alert(1)>', '[x](javascript:alert(1))', '**b**'] as const;

  function expectInert(li: Element, payload: string): void {
    expect(li.querySelector('img, script, iframe, object, embed, a, strong, b, em')).toBeNull();
    for (const el of Array.from(li.querySelectorAll('*'))) {
      for (const name of ['href', 'src', 'alt', 'aria-label']) {
        const value = el.getAttribute(name) ?? '';
        expect(value, `${el.tagName.toLowerCase()}[${name}]`).not.toContain('onerror');
        expect(value, `${el.tagName.toLowerCase()}[${name}]`).not.toContain('javascript:');
        expect(value, `${el.tagName.toLowerCase()}[${name}]`).not.toContain(payload);
      }
    }
  }

  test.each(PAYLOADS)('a host of %s stays text on the host arm', (payload) => {
    const request: PermissionRequest = { kind: 'host', host: payload, sessionId: 'sess-9' };
    row(request);
    const li = scopeOf(request).closest('li')!;

    expectInert(li, payload);
    // The host, drawn whole as its own words (and in the question above it).
    expect(within(li).getAllByText(payload)).toHaveLength(1);
    expect(li.textContent).toContain(grantTitle(request));
  });

  test.each(PAYLOADS)('%s in every field of a skill grant stays text', (payload) => {
    const request: PermissionRequest = {
      ...fullSkillReq,
      description: payload,
      hosts: [payload, 'uploads.linear.app'],
      slots: [
        { slot: 'api_key', kind: 'api-key' },
        { slot: 'webhook_secret', kind: 'api-key', haveExisting: true, account: payload },
        { slot: 'linear_token', kind: 'api-key', service: payload },
      ],
    };
    row(request);
    const li = scopeOf(request).closest('li')!;

    expectInert(li, payload);
    // The description and the reach host, each drawn whole as its own words. The account and the connector service
    // are turned into words (`humanizeId`), so they can't show as given.
    expect(within(li).getAllByText(payload)).toHaveLength(2);
    // Those words still show, as text: the account names the key the agent already has, the sentence after it says
    // which key that is, and the service is named in the hint about adding it.
    expect(within(li).getByText(humanizeId(payload))).toBeInTheDocument();
    expect(within(li).getByText(`Using the ${humanizeSlotLabel('webhook_secret', payload)} that’s already set up.`)).toBeInTheDocument();
    expect(within(li).getByText(connectorSetupHint(payload))).toBeInTheDocument();
    // And none of it is in an attribute, `title` included.
    expect(attributesHolding(li, payload)).toEqual([]);
  });

  test('the packages line says that something is downloaded, never what', () => {
    row(fullSkillReq);
    expect(screen.getByText(PACKAGES_LINE)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('left-pad');
  });
});

/*
  S7b-4 moves the host arm onto package parts, and two things in it change on purpose.

  The host was a `StatusBadge`, which draws one line, cuts a long name off with an ellipsis and copies the whole name
  into `title`. On the one surface that asks "allow this site?", that hid the end of a long name, which is the part that
  says where it really goes, and it put a name the model chose into an attribute. The host becomes code: whole,
  wrapping, and in no attribute.

  The failure was a `section` around the danger notice, so focus landed on a box that held the alert. Now the notice is
  the landing itself, and it is still the row's one alert.
*/
describe('S7b-4: the host arm on package parts', () => {
  /** The host the fixtures ask about, then the three hostile shapes the text pins above use. */
  const HOSTS = ['example.org', '<img src=x onerror=alert(1)>', '[x](javascript:alert(1))', '**b**'] as const;

  test.each(HOSTS)('shows the host %s whole, as code, in no attribute', (host) => {
    const request: PermissionRequest = { ...hostReq, host };
    row(request);
    const scope = scopeOf(request);

    // `title` included: that was the badge's copy.
    expect(attributesHolding(scope.closest('li')!, host)).toEqual([]);
    const code = within(scope).getByText(host);
    expect(code.tagName).toBe('CODE');
    // A name that has to be read exactly: page translation must not rewrite it.
    expect(code).toHaveAttribute('translate', 'no');
  });

  test('lets a 120-character host wrap inside the row, and cuts it nowhere', () => {
    /*
      A host can be one unbroken run, and on a 390px phone it has to wrap inside the row, in the question and on its
      own line, rather than push the row and the page wider or end in an ellipsis. jsdom lays nothing out, so this pins
      what the wrap depends on: each box breaks a long token, no flex row between it and the row holds the box at the
      token's full width (`rowItemsThatWontShrink` says why, and what Chrome measured), and nothing on the way clips it
      to one line.
    */
    const host = `${'h'.repeat(116)}.dev`;
    expect(host).toHaveLength(120);
    const request: PermissionRequest = { ...hostReq, host };
    row(request);
    const scope = scopeOf(request);
    const li = scope.closest('li')!;

    const code = within(scope).getByText(host);
    expect(code).toHaveClass('ax-break-anywhere');
    const question = within(li).getByText(grantTitle(request));
    expect(question).toHaveClass('ax-break-words');
    for (const el of [question, code]) {
      expect(rowItemsThatWontShrink(el, li)).toEqual([]);
      for (let node: Element | null = el; node !== null && node !== li; node = node.parentElement) {
        const classes = node.classList;
        expect(['ax-truncate', 'truncate'].filter((c) => classes.contains(c)), `<${node.tagName.toLowerCase()}>`).toEqual([]);
      }
    }
  });

  /** A skill grant whose key is already saved, so Connect is live without typing. */
  const savedKeyReq: PermissionRequest = { ...skillReq, slots: [{ slot: 'api_key', kind: 'api-key', haveExisting: true }] };

  test.each([
    ['host', hostReq, HOST_ALLOW_ONCE_LABEL],
    ['skill', savedKeyReq, GRANT_CONNECT_LABEL],
  ] as const)('makes the failure box the row\u2019s landing element and still the one alert, on the %s arm', async (_arm, request, answer) => {
    // This pins WHICH node is the landing (the alert itself, tabindex -1). That focus actually moves there is pinned in
    // consent-focus.test.tsx ("lands on the failure" cases), which fail if the Notice loses `ref={answerRef}`.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 500 }));
    row(request);

    fireEvent.click(screen.getByRole('button', { name: answer }));

    const landing = await waitFor(() => grantLanding(grantKey(request, 'a-quill')));
    // Focus lands on the words that say what went wrong, not on a box around them.
    expect(landing.getAttribute('role')).toBe('alert');
    // The same node, not one that looks like it: `toEqual` would compare the two structurally.
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toBe(landing);
    expect(landing).toHaveTextContent(HTTP_SERVER_ERROR);
  });
});

/*
  S7b-4 moves the skill arm onto package parts, and one thing in it changes on purpose. The reach hosts and the saved
  account were `StatusBadge`s, like the host arm's host: one line, a long name cut off with an ellipsis, and the whole
  name copied into `title`. The hosts are what the skill will reach and the account is whose key it will use, so the end
  of a long one is the part that matters. The hosts become code and the account becomes text: whole, wrapping, and in no
  attribute.
*/
describe('S7b-4: the skill arm on package parts', () => {
  /** Every element in the row that has a `title`, as `tag[title="…"]`: a badge copies its words there. */
  function titlesIn(li: Element): string[] {
    return Array.from(li.querySelectorAll('[title]'), (el) => `${el.tagName.toLowerCase()}[title="${el.getAttribute('title')}"]`);
  }

  /** `el`, then each of its ancestors below `stop`. */
  function upTo(el: Element, stop: Element): Element[] {
    const chain: Element[] = [];
    for (let node: Element | null = el; node !== null && node !== stop; node = node.parentElement) chain.push(node);
    return chain;
  }

  test('puts no text of the grant in a title', () => {
    row(fullSkillReq);
    expect(titlesIn(scopeOf(fullSkillReq).closest('li')!)).toEqual([]);
  });

  test('puts nothing it was handed in any attribute, the words it makes of them included', () => {
    /*
      One marker word in every field the row is handed: the skill id, the description, a reach host, the slot ids, a
      saved key's account, a connector's service and a package. Some fields show as given, and some are turned into
      words first ("account-quokka" reads "Account quokka"), so the check looks for the marker in either case, not for
      each field as given. The raw-payload pins above can't see the second kind.
    */
    const request: PermissionRequest = {
      kind: 'skill', skillId: 'skill-quokka', description: 'Reads quokka issues', hosts: ['api.quokka.example'],
      slots: [
        { slot: 'slot_quokka', kind: 'api-key' },
        { slot: 'saved_quokka', kind: 'api-key', haveExisting: true },
        { slot: 'webhook_secret', kind: 'api-key', haveExisting: true, account: 'account-quokka' },
        { slot: 'token', kind: 'api-key', service: 'service-quokka' },
      ],
      packages: { npm: ['quokka-pad'], pypi: [] },
    };
    row(request);
    const li = scopeOf(request).closest('li')!;

    // Each field is on screen, so the check below can't pass by drawing nothing.
    for (const words of [
      'Connect Skill quokka',
      'Reads quokka issues',
      'api.quokka.example',
      'Slot quokka',
      'Using the Saved quokka you already saved.',
      'Account quokka',
      'Add Service quokka to this agent',
    ]) {
      expect(li.textContent).toContain(words);
    }
    expect([...attributesHolding(li, 'quokka'), ...attributesHolding(li, 'Quokka')]).toEqual([]);
  });

  test('shows each reach host whole, as code', () => {
    if (fullSkillReq.kind !== 'skill') throw new Error('fullSkillReq is a skill grant');
    row(fullSkillReq);
    const scope = scopeOf(fullSkillReq);

    for (const host of fullSkillReq.hosts) {
      const code = within(scope).getByText(host);
      expect(code.tagName).toBe('CODE');
      expect(code.textContent).toBe(host);
      // A name that has to be read exactly: page translation must not rewrite it.
      expect(code).toHaveAttribute('translate', 'no');
    }
  });

  test('lets long third-party names wrap inside the row, and cuts them nowhere', () => {
    /*
      Every name a skill grant shows can be one unbroken run: the skill id, the description and the reach hosts come
      from the model, and the account, the key's slot id and the connector's service come off the wire. On a 390px
      phone each has to wrap inside the row rather than push the row and the page wider, or end in an ellipsis. jsdom
      lays nothing out, so this pins what the wrap depends on, as the host arm's pin does: the box breaks a long token
      (the box itself or a box around it inside the row, since the break is inherited), no flex row between it and the
      row holds it at the token's full width (`rowItemsThatWontShrink`), and nothing on the way keeps it to one line.
    */
    const run = (c: string): string => c.repeat(120);
    const host = `${'h'.repeat(116)}.dev`;
    const request: PermissionRequest = {
      kind: 'skill', skillId: run('n'), description: run('d'), hosts: [host, 'uploads.linear.app'],
      slots: [
        { slot: run('k'), kind: 'api-key' },
        { slot: 'webhook_secret', kind: 'api-key', haveExisting: true, account: run('a') },
        { slot: 'linear_token', kind: 'api-key', service: run('s') },
      ],
    };
    row(request);
    const scope = scopeOf(request);
    const li = scope.closest('li')!;

    const names: Array<[string, HTMLElement]> = [
      ['the title', within(li).getByText(grantTitle(request))],
      ['the description', within(scope).getByText(run('d'))],
      ['the reach host', within(scope).getByText(host)],
      // The field's label: the words are in the label's `bdi`.
      ['the key field label', within(scope).getByText(humanizeSlotLabel(run('k')))],
      ['the saved account', within(scope).getByText(humanizeId(run('a')))],
      ['the sentence about its key', within(scope).getByText(`Using the ${humanizeSlotLabel('webhook_secret', run('a'))} that’s already set up.`)],
      // The words are the Notice's body.
      ['the connector hint', within(scope).getByText(connectorSetupHint(run('s')))],
    ];
    const tag = (node: Element): string => `<${node.tagName.toLowerCase()}>`;
    const breaks = (node: Element): boolean =>
      node.classList.contains('ax-break-words') || node.classList.contains('ax-break-anywhere');
    const oneLine = (c: string): boolean =>
      ['ax-truncate', 'truncate', 'ax-whitespace-nowrap', 'whitespace-nowrap'].includes(c) || /^(ax-)?line-clamp/.test(c);
    // Every problem, for every name, so a failure lists them all.
    const problems: string[] = [];
    for (const [name, el] of names) {
      const chain = upTo(el, li);
      for (const held of rowItemsThatWontShrink(el, li)) problems.push(`${name}: a row holds ${tag(held)} at full width`);
      if (!chain.some(breaks)) problems.push(`${name}: nothing breaks a long token`);
      for (const node of chain) {
        for (const c of Array.from(node.classList).filter(oneLine)) problems.push(`${name}: ${tag(node)}.${c} keeps it to one line`);
      }
    }
    expect(problems).toEqual([]);
  });
});
