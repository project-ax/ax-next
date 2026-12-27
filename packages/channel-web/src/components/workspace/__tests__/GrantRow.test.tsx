/**
 * The workspace grant row (TASK-350): a blocked site, whose answer goes to
 * `/api/chat/allow-host`. The other kind, a connector the agent asked to use,
 * is drawn by `ConnectorGrantRow` and pinned in ConnectorGrantRow.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, test, vi, type MockInstance } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { GrantRow } from '../GrantRow';
import { grantLanding } from './grant-landing';
import { expectDocumentOrder } from '@/test-utils/document-order';
import { rowItemsThatWontShrink } from '@/test-utils/flex-shrink';
import { grantKey } from '@/lib/workspace-grant-store';
import { HTTP_SERVER_ERROR } from '@/lib/http';
import {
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
  hostGrantTitle,
} from '@/lib/grant-copy';
import { toast } from '@project-ax/ui';
import type { PermissionRequest } from '@/server/types';

function row(request: PermissionRequest) {
  const onResolved = vi.fn();
  const onGranted = vi.fn(async () => true as const);
  const { unmount } = render(
    <GrantRow
      agentName={null}
      grant={{ key: grantKey(request, 'a-quill'), request, conversationId: 'cnv-1', agentId: 'a-quill' }}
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

const hostReq: PermissionRequest = {
  kind: 'host',
  host: 'example.org',
  sessionId: 'sess-9',
};

let show: MockInstance<typeof toast.show>;

beforeEach(() => {
  show = vi.spyOn(toast, 'show');
});

afterEach(() => {
  vi.restoreAllMocks();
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
 * Not `data-testid`. The row's `grant-<key>` handle holds the host, because a host grant's key is `host:<host>`. It is test plumbing that nothing shows and assistive tech never reads, and the tests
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

describe('a host grant', () => {
  test('posts to allow-host, and picks nothing up: a site stops nothing', async () => {
    const fetchMock = okFetch();
    const { onResolved, onGranted } = row(hostReq);

    expect(screen.getByText('Allow access to example.org?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /just this once/i }));

    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('host:example.org'));
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).toEqual(['/api/chat/allow-host']);
    expect(onGranted).not.toHaveBeenCalled();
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
    A connector's "Not now" is written down on the server, because it is pending
    there and would otherwise come back on the next mount
    (ConnectorGrantRow.test.tsx). A site keeps the old path, and that is not an
    oversight. A host wall is turn-scoped and `chunk-buffer.ts`'s
    `pendingGrantsForUser` deliberately never enumerates it, so this refusal
    cannot come back on a reload — there is nothing to suppress. Recording it
    would be worse than useless: a later session that hits the same wall is a
    genuinely NEW need, and an old "not now" would answer it in the person's
    absence. So the obvious over-fix — make every "Not now" durable — fails here.
  */
  test('a host grant stays purely local — nothing is sent, the row goes at once', () => {
    const fetchMock = okFetch();
    const { onResolved } = row(hostReq);

    fireEvent.click(screen.getByRole('button', { name: GRANT_REJECT_LABEL }));

    expect(onResolved).toHaveBeenCalledWith('host:example.org');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('says what "Not now" actually means', () => {
    // "Not now" reads as permanent and it is not: it comes back when the agent
    // hits that wall again.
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

});

/*
  S7b-4 moves this row onto package parts, and what must not move with it is pinned here: the order it reads in,
  which buttons it offers and in what order, what is held while an answer is on its way, and that text from the model
  stays text. Every query asks for words, roles, labels
  and the `grant-<key>` scope, never for how the row is drawn, so each one holds on the old DOM and the new one.
*/
describe('S7b-4: the row keeps its order and busy state', () => {
  describe('order', () => {
    test('the host arm reads: the question, why, the host, the three answers, then what "Not now" means', () => {
      row(hostReq);
      const scope = scopeOf(hostReq);
      expectDocumentOrder([
        screen.getByText(hostGrantTitle(hostReq)),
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
        screen.getByText(hostGrantTitle(hostReq)),
        screen.getByText(HOST_WALL_EXPLANATION),
        within(scope).getByText('example.org'),
        alert,
        screen.getByRole('button', { name: HOST_ALLOW_ONCE_LABEL }),
        screen.getByRole('button', { name: HOST_ALLOW_ALWAYS_LABEL }),
        screen.getByRole('button', { name: GRANT_REJECT_LABEL }),
        screen.getByText(GRANT_REJECT_HINT),
      ]);
    });

  });

  describe('buttons', () => {
    test('the host arm offers once, always, then not now', () => {
      row(hostReq);
      expect(buttonNames(scopeOf(hostReq))).toEqual([HOST_ALLOW_ONCE_LABEL, HOST_ALLOW_ALWAYS_LABEL, GRANT_REJECT_LABEL]);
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

  });

  describe('what each arm says', () => {
    test('the host arm says why it is asking', () => {
      row(hostReq);
      expect(screen.getByText(HOST_WALL_EXPLANATION)).toBeInTheDocument();
    });

    test('at rest it raises no alert', () => {
      row(hostReq);
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });
});

describe('S7b-4: text the row did not write', () => {
  /*
    The host is chosen by the model. Each payload is the shape of one way text turns into something else: HTML that
    builds an element, a markdown link that builds an `href`, markdown emphasis that builds a `strong`. The row must
    show it as given, build nothing from it, and put it nowhere a browser loads or names something. That it is in no
    attribute at all, `title` included, is pinned in "the host arm on package parts".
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
    expect(li.textContent).toContain(hostGrantTitle(request));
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
    const question = within(li).getByText(hostGrantTitle(request));
    expect(question).toHaveClass('ax-break-words');
    for (const el of [question, code]) {
      expect(rowItemsThatWontShrink(el, li)).toEqual([]);
      for (let node: Element | null = el; node !== null && node !== li; node = node.parentElement) {
        const classes = node.classList;
        expect(['ax-truncate', 'truncate'].filter((c) => classes.contains(c)), `<${node.tagName.toLowerCase()}>`).toEqual([]);
      }
    }
  });

  test('makes the failure box the row\u2019s landing element and still the one alert', async () => {
    // This pins WHICH node is the landing (the alert itself, tabindex -1). That focus actually moves there is pinned in
    // consent-focus.test.tsx ("lands on the failure" cases), which fail if the Notice loses `ref={answerRef}`.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 500 }));
    row(hostReq);

    fireEvent.click(screen.getByRole('button', { name: HOST_ALLOW_ONCE_LABEL }));

    const landing = await waitFor(() => grantLanding(grantKey(hostReq, 'a-quill')));
    // Focus lands on the words that say what went wrong, not on a box around them.
    expect(landing.getAttribute('role')).toBe('alert');
    // The same node, not one that looks like it: `toEqual` would compare the two structurally.
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toBe(landing);
    expect(landing).toHaveTextContent(HTTP_SERVER_ERROR);
  });
});
