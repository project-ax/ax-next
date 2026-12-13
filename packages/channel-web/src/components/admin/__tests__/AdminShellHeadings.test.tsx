/**
 * The Settings shell's heading OUTLINE (TASK-446).
 *
 * WHAT WAS ACTUALLY MEASURED, and it is narrower than the card claimed. The
 * card said `AdminShell` "renders zero h1–h3 at all". In jsdom on 2026-09-19,
 * against the commit before the fix, six of the nine tabs already rendered a
 * heading — `h2: Teams`, `h2: AI model keys`, `h3: Installed`, and so on. What
 * was true of all nine was narrower and still a real barrier:
 *
 *   - NO `h1`, anywhere, on any tab. The pane title — the one piece of text
 *     that says which of the nine surfaces you are on — was a `<span>`.
 *   - The two tabs everyone sees first (Skills, Connectors) opened at `h3`,
 *     skipping two levels before they began.
 *
 * So this file asserts the whole outline per tab rather than "an h1 exists":
 * the fix is the outline being right, and the ways to get it wrong (two `h1`s,
 * a body that still opens at `h3` under the new `h1`) would each pass a
 * presence check. See `test-utils/heading-outline.ts` for the four rules and
 * why "no headings at all" is one of them.
 *
 * ("Nine" is the count when that was measured. More tabs have come since —
 * Usage (TASK-692), Storage (TASK-690), Slack (TASK-1093) among them — and
 * `TABS` below is the live list.)
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render as renderComponent, screen, fireEvent, waitFor } from '@testing-library/react';
import { RoutedAdminShell as AdminShell } from './routed-admin-shell';
import type { AdminTabId } from '../AdminSidebar';
import { UserProvider } from '../../../lib/user-context';
import type { AuthUser } from '../../../lib/auth';
import { routineApi } from '@/lib/routines';
import { listDefaultRoutines } from '@/lib/default-routines';
import {
  headingOutline,
  headingOutlineProblems,
} from '@/test-utils/heading-outline';

// Routines reads through these two lib modules rather than bare fetch (routines-default-parity.test.tsx mocks the same).
vi.mock('@/lib/routines', async (original) => ({
  ...(await original<typeof import('@/lib/routines')>()),
  routineApi: { list: vi.fn(), recentFires: vi.fn(), fireNow: vi.fn(), listAgentDefaults: vi.fn(), setAgentDefaultEnabled: vi.fn(), getConsent: vi.fn() },
}));
vi.mock('@/lib/default-routines', async (original) => ({
  ...(await original<typeof import('@/lib/default-routines')>()),
  listDefaultRoutines: vi.fn(),
}));

/*
  Every tab fetches on mount. These stubs answer with empty collections so the
  bodies render their real chrome (which is where the headings are) rather than
  an error pane — see `AdminShell.test.tsx`, which documents the same routes.
*/
function render(...args: Parameters<typeof renderComponent>) {
  const result = renderComponent(...args);
  const administration = screen.queryByRole('button', { name: 'Administration' });
  if (administration?.getAttribute('aria-expanded') === 'false') fireEvent.click(administration);
  return result;
}

const fetchMock = vi.fn();
function emptyResponse(url: string): Response {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  if (
    /\/admin\/credentials(\?|$)/.test(url) ||
    /\/settings\/credentials(\?|$)/.test(url)
  ) {
    return json({ credentials: [] });
  }
  if (/\/settings\/skills\/authored(\?|$)/.test(url)) return json({ skills: [] });
  if (/\/settings\/skills(\?|$)/.test(url)) return json({ skills: [] });
  if (/\/api\/chat\/catalog-skills(\?|$)/.test(url)) return json({ skills: [] });
  if (/\/admin\/catalog\/requests(\?|$)/.test(url)) return json({ requests: [] });
  if (/\/api\/chat\/connections\//.test(url)) return json({ agentId: 'a1', skills: [] });
  if (/\/api\/chat\/agents(\?|$)/.test(url)) return json([]);
  // UsageTab (TASK-692) reads a usage report; an empty day is a valid one.
  if (/\/admin\/usage(\?|$)/.test(url)) {
    return json({
      windowHours: 24,
      truncated: false,
      limits: { dailySpendUsd: 5, turnsPerHour: 60, assumedTurnCostUsd: 0.25, fleetDailySpendUsd: 100 },
      totals: { turns: 0, spendUsd: 0, users: 0 },
      users: [],
    });
  }
  // StorageTab (TASK-690): the person's own reading, and the admin report.
  if (/\/settings\/storage(\?|$)/.test(url)) {
    return json({
      usedBytes: 1_048_576,
      limitBytes: 1_073_741_824,
      warnBytes: 858_993_459,
      workspaceBytes: 1_048_576,
      fileBytes: 0,
      status: 'ok',
    });
  }
  if (/\/admin\/storage(\?|$)/.test(url)) {
    return json({
      limits: { limitMb: 1024, warnPercent: 80 },
      defaults: { limitMb: 1024, warnPercent: 80 },
      bounds: { limitMb: { min: 64, max: 10_485_760 }, warnPercent: { min: 1, max: 99 } },
      owners: [],
      ownerCount: 0,
      totalBytes: 0,
    });
  }
  // SlackTab (TASK-1093): nothing connected yet, so the form and its card show.
  if (/\/admin\/slack(\?|$)/.test(url)) {
    return json({ state: 'not-connected', defaultBotName: 'canopy', canConnect: true });
  }
  // Its team bots card (TASK-1172) reads its own list: none.
  if (/\/admin\/slack\/bots(\?|$)/.test(url)) {
    return json({ bots: [] });
  }
  if (url.startsWith('/admin/models/policy')) return json({ source: 'builtin', version: 0, allowed: ['anthropic/claude-sonnet-4-6'], default: 'anthropic/claude-sonnet-4-6' });
  if (url.startsWith('/admin/models/catalog')) return json({ providers: [] });
  return json({ providers: [], agents: [], teams: [], connectors: [] });
}

beforeEach(() => {
  vi.mocked(routineApi.list).mockResolvedValue({ routines: [], unreadable: [] });
  vi.mocked(routineApi.listAgentDefaults).mockResolvedValue([]);
  vi.mocked(listDefaultRoutines).mockResolvedValue([]);
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  fetchMock.mockImplementation((input: RequestInfo | URL) =>
    Promise.resolve(emptyResponse(String(input))),
  );
});

const fakeUser: AuthUser = {
  id: 'u1',
  email: 'ana@example.co',
  name: 'Ana K.',
  role: 'admin',
};

function renderShell() {
  return render(
    <UserProvider value={fakeUser}>
      <AdminShell isAdmin onClose={vi.fn()} />
    </UserProvider>,
  );
}

/**
 * Every tab in the nav, as `[the word on its button, the `h1` it must produce]`.
 * For all but one the two are the same word; Usage is the exception (the nav
 * says "Usage", the page says "Usage and limits"), which is why this is a pair
 * and not a bare name.
 *
 * `Connectors` and `Routines` are absent DELIBERATELY. Both bodies throw in
 * jsdom under a bare `fetch` stub (they read through `lib/*` modules that this
 * file does not mock), which would make their rows measure the stub rather than
 * the outline. `ConnectorsTab.test.tsx` — which has those modules mocked
 * properly — carries the outline assertion for the Connectors body instead, and
 * `RoutinesTab` has no headings of its own to place.
 *
 * `Sites` (slice 2a) is absent for the same reason as Connectors: its two
 * panels read through `lib/*` modules this file doesn't mock.
 * `SitesTab.test.tsx` carries its outline.
 */
const TABS: ReadonlyArray<readonly [nav: string, title: string]> = [
  ['Skills', 'Skills'],
  ['Agents', 'Agents'],
  ['AI model keys', 'AI model keys'],
  ['Models', 'Available models'],
  ['Helper model', 'Helper model'],
  ['Sign-in methods', 'Sign-in methods'],
  ['Teams', 'Teams'],
  ['Slack', 'Slack'],
  ['Branding', 'Branding'],
  ['Usage', 'Usage and limits'],
  ['Storage', 'Storage'],
];

const SCOPE_MARKER = 'Workspace setting — applies to everyone';

describe('AdminShell heading outline', () => {
  for (const [nav, title] of TABS) {
    it(`heads the ${nav} tab with a single h1 and no skipped levels`, async () => {
      renderShell();
      fireEvent.click(screen.getByRole('button', { name: nav }));

      await waitFor(() => expect(headingOutlineProblems()).toEqual([]));

      const h1s = screen.getAllByRole('heading', { level: 1 });
      expect(h1s).toHaveLength(1);
      // The `h1` is the pane title, so it says which tab you are on.
      expect(h1s[0]?.textContent).toBe(title);
    });
  }

  /*
    THE DEFAULT TAB, spelled out. Skills is what everyone lands on, and it is
    one of the two that used to open at `h3`: its two shelves were `h3`s under
    no `h1` at all. Pinning the exact outline (rather than "problems === []")
    is what stops a future edit from satisfying the generic guard by DELETING
    the shelf headings instead of levelling them.
  */
  it('opens Skills at the pane title and steps down one level to the shelves', async () => {
    renderShell();

    await waitFor(() =>
      expect(headingOutline()).toEqual([
        'h1: Skills',
        'h2: Installed',
        'h2: Not installed · available in your workspace',
      ]),
    );
  });

  /*
    USAGE, spelled out (TASK-692). Its two blocks are `Section`s under the page,
    so their titles are real h2s and the outline steps h1 -> h2 -> h2. Model
    prices is a Section too, but inside the collapsed Advanced row, so it isn't
    in the outline. Pinning the exact outline (rather than "no problems") also
    stops a future edit from passing the generic guard by dropping a Section
    title.
  */
  it('gives Usage and limits one h1 and its two sections as h2s', async () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Usage' }));

    await waitFor(() =>
      expect(headingOutline()).toEqual([
        'h1: Usage and limits',
        'h2: Last 24 hours',
        'h2: Limits',
      ]),
    );
    expect(headingOutlineProblems()).toEqual([]);
  });

  /*
    STORAGE, spelled out (TASK-690). Same construction as Usage: each block is a
    `Section` under the page, so its title is an h2. An admin's page has two
    (Your storage, then Workspace, whose limits and everyone's storage are rows
    inside it); an ordinary person's has one, and that one is the same Section.
    Pinning both outlines exactly (rather than "no problems") also stops an edit
    from passing the generic guard by dropping a Section title, and pins that
    the admin half is ADDED to the person's Section rather than replacing it.
  */
  it('gives an admin Storage one h1 and its two sections as h2s', async () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Storage' }));

    await waitFor(() =>
      expect(headingOutline()).toEqual([
        'h1: Storage',
        'h2: Your storage',
        'h2: Workspace',
      ]),
    );
    expect(headingOutlineProblems()).toEqual([]);
    // Storage is not in the Administration group, so the page carries no marker; only the Workspace section does.
    expect(screen.getAllByText(SCOPE_MARKER)).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'Workspace' })).toHaveTextContent(SCOPE_MARKER);
  });

  it('gives an ordinary person Storage one h1 and just their own card', async () => {
    render(
      <UserProvider value={{ ...fakeUser, role: 'user' }}>
        <AdminShell isAdmin={false} onClose={vi.fn()} />
      </UserProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Storage' }));

    await waitFor(() =>
      expect(headingOutline()).toEqual(['h1: Storage', 'h2: Your storage']),
    );
    expect(headingOutlineProblems()).toEqual([]);
    expect(screen.queryByText(SCOPE_MARKER)).toBeNull();
  });

  /*
    SLACK, spelled out. Unconnected, the connect card is a Section under the page: h1 -> h2. The page is in the
    Administration group, so it carries the scope marker once, from the page header.
  */
  it('gives an unconnected Slack one h1 and the connect card as an h2', async () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Slack' }));

    await waitFor(() =>
      expect(headingOutline()).toEqual([
        'h1: Slack',
        'h2: Connect a Slack workspace',
      ]),
    );
    expect(headingOutlineProblems()).toEqual([]);
    expect(screen.getAllByText(SCOPE_MARKER)).toHaveLength(1);
  });

  /*
    ROUTINES, spelled out. The page is a ListPage with the category tabs in it. "Workspace defaults" is the admin's
    panel, and its Section is the one place on this page that says it applies to everyone. A non-admin has no such tab.
  */
  it('gives Routines one h1 over h2 panel sections, and shows the workspace marker only on the defaults tab', async () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Routines' }));

    await waitFor(() => expect(headingOutline()[0]).toBe('h1: Routines'));
    // Every Tabs panel stays mounted, so the defaults panel's Section (and its scope marker) is in the DOM, just not
    // visible until its tab opens. The self-improvement panel is mounted too, so the outline (which counts every DOM
    // heading, shown or not) has its h2 beside the defaults one.
    expect(screen.getByText(SCOPE_MARKER)).not.toBeVisible();

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Workspace defaults' }));
    await waitFor(() =>
      expect(headingOutline()).toEqual(['h1: Routines', 'h2: Skill self-improvement', 'h2: Default routines']),
    );
    expect(headingOutlineProblems()).toEqual([]);
    expect(screen.getAllByText(SCOPE_MARKER)).toHaveLength(1);
    expect(screen.getByText(SCOPE_MARKER)).toBeVisible();
    expect(screen.getByRole('region', { name: 'Default routines' })).toHaveTextContent(SCOPE_MARKER);
  });

  it('gives a non-admin Routines no Workspace defaults tab', async () => {
    render(
      <UserProvider value={{ ...fakeUser, role: 'user' }}>
        <AdminShell isAdmin={false} onClose={vi.fn()} />
      </UserProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Routines' }));

    await waitFor(() => expect(headingOutline()[0]).toBe('h1: Routines'));
    expect(screen.queryByRole('tab', { name: 'Workspace defaults' })).toBeNull();
    expect(screen.queryByText(SCOPE_MARKER)).toBeNull();
  });

  /*
    OPENING SETTINGS ON ANY TAB, WHILE IT IS STILL LOADING (S5b Review Focus 1).
    Settings takes focus to the page title on open (TASK-510), deep links
    included (`/?admin=slack`, the rail's "Fix this" → AI model keys). Once a
    tab renders its own page type, a tab whose loading or error branch returned
    outside that page would have no h1 at mount and leave focus on `<body>`.
    `fetch` never resolves here, so every tab is mid-load at mount.
  */
  const ALL_TABS: ReadonlyArray<readonly [id: AdminTabId, title: string]> = [
    ['skills', 'Skills'],
    ['sites', 'Sites'],
    ['agents', 'Agents'],
    ['routines', 'Routines'],
    ['storage', 'Storage'],
    ['connectors', 'Connectors'],
    ['providers', 'AI model keys'],
    ['models', 'Available models'],
    ['model-config', 'Helper model'],
    ['auth-providers', 'Sign-in methods'],
    ['teams', 'Teams'],
    ['slack', 'Slack'],
    ['branding', 'Branding'],
    ['usage', 'Usage and limits'],
  ];

  it.each(ALL_TABS)('focuses the %s page title on open, while the tab is still loading', (id, title) => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    renderComponent(
      <UserProvider value={fakeUser}>
        <AdminShell isAdmin initialTab={id} onClose={vi.fn()} />
      </UserProvider>,
    );
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(document.activeElement).toBe(h1s[0]);
    expect(h1s[0]?.textContent).toBe(title);
  });

  /*
    The nav column sits BEFORE the pane in the DOM, and its two group labels
    ("Settings", "Admin") are not headings — if they were, the outline would
    open on them and the page title would read as a subsection of the nav group
    it came from. They stay `div`s; naming the nav groups is an `aria-label`
    job, and a separate one (TASK-437 territory).
  */
  it('does not let the sidebar group labels into the outline', async () => {
    renderShell();

    await waitFor(() => expect(headingOutlineProblems()).toEqual([]));
    expect(headingOutline()[0]).toBe('h1: Skills');
    expect(headingOutline()).not.toContain('h2: Settings');
    expect(headingOutline()).not.toContain('h2: Admin');
  });
});
