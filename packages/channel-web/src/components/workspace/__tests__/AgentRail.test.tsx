/**
 * The rail and settings are security surfaces, so these tests are mostly about what it is
 * NOT allowed to say.
 *
 * The rule underneath all of them: an empty list is a CLAIM. A block that has
 * nothing to show has to say WHY — nothing there, no producer here, or a read
 * that failed — because "we can't tell you" and "it cannot do that" are
 * opposite answers and a bare empty state renders as the second one.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { workspaceApi, type WorkspaceAgent } from '@/lib/workspace-api';
import { AgentRailContent } from '../AgentRail';
import { Section } from '@project-ax/ui';
import { AgentSettings } from '../AgentSettings';
import { expectDocumentOrder } from '@/test-utils/document-order';
import { describedRow, mcpRow, rail, siteGrant } from './rail-fixture';

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      rail: vi.fn(),
      connectors: vi.fn(async () => ({ connectors: [], shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true })),
      revokeGrant: vi.fn(),
      abilities: vi.fn(),
      setAbility: vi.fn(),
    },
  };
});

const railMock = vi.mocked(workspaceApi.rail);
const revokeMock = vi.mocked(workspaceApi.revokeGrant);
const abilitiesMock = vi.mocked(workspaceApi.abilities);
const ALL_ON = { webSearch: true, readPages: true, runCode: true };

function agent(over: Partial<WorkspaceAgent> = {}): WorkspaceAgent {
  return {
    id: 'a-quill',
    name: 'Quill',
    state: 'resting',
    now: null,
    counter: null,
    startedAt: null,
    stoppedReason: null,
    ...over,
  };
}

/** Permissions and grants moved intact into the settings section (TASK-889). */
function renderConnectorsSettings() {
  const r = render(
    <AgentSettings agent={agent()} section="connectors" onSection={vi.fn()}
      onBack={vi.fn()} stacked={false} busy={false} instructions={null} memory={null} />,
  );
  return { ...r, container: document.body };
}

/** Open "See everything it can do" — where the rules list moved (TASK-738). */
async function openPermissions(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'See everything it can do' }));
  await screen.findByRole('dialog', { name: 'Everything Quill can do' });
}

/** Expand the collapsed "Granted by you" group. */
async function openGrants(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: /Granted by you/ }));
}

/**
 * The open dialog a popover trigger controls: the one its `aria-controls` names.
 *
 * Not `findByRole('dialog')`: these popovers open inside "Everything Quill can do", itself a dialog, so two are open at
 * once, and the outer one is still there after the popover closes. The trigger's own `aria-controls` says which dialog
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
 * Their words belong in text nodes. In an attribute they become a name a screen reader speaks, or a tooltip, in our
 * voice — so a pin wants this empty.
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

beforeEach(() => {
  vi.clearAllMocks();
  railMock.mockResolvedValue(rail());
  abilitiesMock.mockResolvedValue({ abilities: ALL_ON });
});

describe('AgentSettings — "See everything it can do"', () => {
  it('groups allow first, then hold, then deny', async () => {
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: false,
          unrestrictedTools: false,
          rows: [
            describedRow({
              verdict: 'allow',
              capability: 'search the web',
              source: 'rule:web.search',
            }),
            describedRow({
              verdict: 'hold',
              capability: 'install a skill it wrote for itself',
              source: 'rule:skills.propose',
            }),
            describedRow({
              verdict: 'deny',
              capability: 'start a hidden helper agent',
              source: 'rule:builtins.task',
            }),
          ],
        },
      }),
    );
    const { container } = renderConnectorsSettings();
    await openPermissions();

    await screen.findByText(/search the web/);
    const text = container.textContent ?? '';
    expect(text.indexOf('search the web')).toBeLessThan(
      text.indexOf('install a skill it wrote for itself'),
    );
    expect(text.indexOf('install a skill it wrote for itself')).toBeLessThan(
      text.indexOf('start a hidden helper agent'),
    );
  });

  it('frames from the verdict, never from the clause', async () => {
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: false,
          unrestrictedTools: false,
          rows: [
            // A clause that smuggled in a deny word was already rejected by
            // @ax/tool-policy's lint. This pins that the RENDERER would not
            // have believed it either.
            describedRow({ verdict: 'allow', capability: 'never delete anything' }),
          ],
        },
      }),
    );
    const { container } = renderConnectorsSettings();
    await openPermissions();

    await screen.findByText(/never delete anything/);
    expect(container.textContent).toMatch(/Can never delete anything — on its own/);
    expect(container.textContent).not.toMatch(/Cannot/);
  });

  it('says out loud when a rule only applies in some cases (TASK-267)', async () => {
    /*
      "Can delete a folder and everything in it — asks you first" tells the
      reader every such call stops for them. If the rule's predicate only holds
      the recursive ones, the rest do not stop for anybody. The qualifier is the
      difference between a claim we enforce and one we do not.
    */
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: false,
          unrestrictedTools: false,
          rows: [
            describedRow({
              verdict: 'hold',
              capability: 'delete a folder and everything in it',
              source: 'rule:files.delete-recursive',
              provenance: 'rule',
              conditional: true,
            }),
          ],
        },
      }),
    );
    const { container } = renderConnectorsSettings();
    await openPermissions();

    await screen.findByText(/delete a folder and everything in it/);
    expect(container.textContent).toMatch(
      /Can delete a folder and everything in it — asks you first, in some cases/,
    );
  });

  it('renders an MCP tool mechanically and attributes the vendor prose', async () => {
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: false,
          unrestrictedTools: false,
          rows: [mcpRow()],
        },
      }),
    );
    const { container } = renderConnectorsSettings();
    await openPermissions();

    await screen.findByText('mcp.linear.create_issue');
    // Our claim: the tool name and the verdict. Nothing else.
    expect(container.textContent).toMatch(/Can use.*mcp\.linear\.create_issue/s);
    expect(container.textContent).toMatch(/asks you first/);
    /*
      THE ROW MUST READ AS LESS TRUSTWORTHY, NOT MERELY LESS DETAILED. The
      sentence is about the TOOL — "we can't tell you what this does" — not
      about the description text, and it names who the tool came from. A muted
      "not verified" hung off the end of the row reads as a documentation
      quibble; this cannot.
    */
    expect(
      screen.getByText(/We can't tell you what this does — it comes from linear/),
    ).toBeTruthy();
    // The vendor's words are NOT on the row — they are behind the affordance.
    expect(screen.queryByText('Creates an issue in Linear')).toBeNull();
    expect(screen.getByText(/What linear says it does/)).toBeTruthy();

    fireEvent.click(screen.getByText(/What linear says it does/));
    expect(await screen.findByText('Creates an issue in Linear')).toBeTruthy();
    // …and attributed, inside the disclosure, in their voice not ours.
    expect(screen.getByText(/linear describes this tool as/)).toBeTruthy();
    expect(screen.getByText(/This description was written by linear, not by us/)).toHaveClass('ax-sr-only');
    expect(screen.getByText(/Those are their words, not ours/)).toBeTruthy();
  });

  it('their description opens from its words, in order, and Escape puts focus back', async () => {
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: false,
          unrestrictedTools: false,
          rows: [mcpRow()],
        },
      }),
    );
    renderConnectorsSettings();
    await openPermissions();

    const trigger = await screen.findByRole('button', { name: 'What linear says it does' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');

    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await dialogOpenedBy(trigger);
    // Open: the trigger says so, and focus has left it for the dialog.
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    // Who wrote it and that we haven't checked it come before their words; what we can vouch for comes last.
    expectDocumentOrder([
      within(dialog).getByText(/linear describes this tool as:/),
      within(dialog).getByText(/This description was written by linear, not by us/),
      within(dialog).getByText('Creates an issue in Linear'),
      within(dialog).getByText(/whether it has to ask you first\./),
    ]);

    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(dialog).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('their words are never an attribute', async () => {
    // 60 characters: the server fences `theirName` to RAIL_LABEL_MAX_CHARS.
    const who = 'w'.repeat(60);
    const description = '<img src=x onerror=alert(1)> [x](javascript:alert(1)) **b**';
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: false,
          unrestrictedTools: false,
          rows: [mcpRow({ theirName: who, theirDescription: description })],
        },
      }),
    );
    renderConnectorsSettings();
    await openPermissions();

    const trigger = await screen.findByRole('button', { name: `What ${who} says it does` });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await dialogOpenedBy(trigger);
    // On the page, word for word. Without this, a popover that drew nothing would pass every check below.
    expect(within(dialog).getByText(description)).toBeInTheDocument();

    expect(attributesHolding(document.body, 'onerror')).toEqual([]);
    expect(attributesHolding(document.body, who)).toEqual([]);
    expect(document.querySelector('img')).toBeNull();
  });

  it('their words are in the muted meta type, and our two lines around them in body type', async () => {
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: false,
          unrestrictedTools: false,
          rows: [mcpRow()],
        },
      }),
    );
    renderConnectorsSettings();
    await openPermissions();

    const trigger = await screen.findByRole('button', { name: 'What linear says it does' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await dialogOpenedBy(trigger);
    const words = within(dialog).getByText('Creates an issue in Linear');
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
      within(dialog).getByText('linear describes this tool as:'),
      within(dialog).getByText(/^Those are their words, not ours\./),
    ]) {
      expect(ours).toHaveClass('ax-text-body');
      expect(ours).toHaveClass('ax-text-fg');
      expect(ours).not.toHaveClass('ax-text-meta');
      expect(ours).not.toHaveClass('ax-text-fg-muted');
    }
  });

  it('their words are a region of their own, “Their words”, that holds nothing of ours', async () => {
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: false,
          unrestrictedTools: false,
          rows: [mcpRow()],
        },
      }),
    );
    renderConnectorsSettings();
    await openPermissions();

    const trigger = await screen.findByRole('button', { name: 'What linear says it does' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await dialogOpenedBy(trigger);
    // Where their words begin and end is in the page, not only in the look: a screen reader can tell, and it holds in
    // the dark theme, where the inset draws no box. The name is ours, a constant: no attribute holds their words.
    const region = within(dialog).getByRole('region', { name: 'Their words' });
    expect(within(region).getByText('Creates an issue in Linear')).toBeInTheDocument();
    // Ours stay outside it: the lead-in, the hidden attribution and the closing line.
    for (const ours of [
      within(dialog).getByText('linear describes this tool as:'),
      within(dialog).getByText(/^This description was written by linear, not by us/),
      within(dialog).getByText(/^Those are their words, not ours\./),
    ]) {
      expect(region).not.toContainElement(ours);
    }
    // Their words, and nothing else.
    expect(region.textContent).toBe('Creates an issue in Linear');
  });

  it('their description opens a dialog named by its trigger', async () => {
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: false,
          unrestrictedTools: false,
          rows: [mcpRow()],
        },
      }),
    );
    renderConnectorsSettings();
    await openPermissions();

    const trigger = await screen.findByRole('button', { name: 'What linear says it does' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(await screen.findByRole('dialog', { name: 'What linear says it does' })).toBe(await dialogOpenedBy(trigger));
  });

  it('on a row that runs on its own, their description vouches for that, not for asking first', async () => {
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: false,
          unrestrictedTools: false,
          rows: [mcpRow({ verdict: 'allow' })],
        },
      }),
    );
    renderConnectorsSettings();
    await openPermissions();

    const trigger = await screen.findByRole('button', { name: 'What linear says it does' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await dialogOpenedBy(trigger);
    expect(within(dialog).getByText(/whether it can run on its own\./)).toBeInTheDocument();
    expect(within(dialog).queryByText(/ask you first/)).toBeNull();
  });

  it('renders an unmapped capability explicitly rather than omitting it (H4)', async () => {
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: false,
          unrestrictedTools: false,
          rows: [
            {
              verdict: 'allow',
              capability: '',
              source: 'tool:some_unmapped_tool',
              provenance: 'unmapped',
              described: false,
              conditional: false,
              effect: [],
              mechanicalLabel: 'some_unmapped_tool',
              theirDescription: null,
              theirName: null,
            },
          ],
        },
      }),
    );
    const { container } = renderConnectorsSettings();
    await openPermissions();

    expect(await screen.findByText('some_unmapped_tool')).toBeTruthy();
    expect(container.textContent).toMatch(/We haven't described this one/);
    // Nobody else's prose to offer, so no affordance that would promise some.
    expect(screen.queryByText(/says it does/)).toBeNull();
  });

  it('still renders a row it can neither describe nor name', async () => {
    // A described row whose clause fenced away to nothing, with no tool name
    // behind it. Rare, and it still gets a row: dropping it would hide reach
    // the agent has (H4), and an empty code block would read as a rendering
    // bug rather than as a capability.
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: false,
          unrestrictedTools: false,
          rows: [
            {
              verdict: 'allow',
              capability: '',
              source: 'rule:mystery',
              provenance: 'unmapped',
              described: false,
              conditional: false,
              effect: [],
              mechanicalLabel: null,
              theirDescription: null,
              theirName: null,
            },
          ],
        },
      }),
    );
    const { container } = renderConnectorsSettings();
    await openPermissions();

    await screen.findByText(/rule:mystery/);
    expect(container.textContent).toMatch(/Can do something we can't put a name to/);
    expect(container.textContent).toMatch(/We haven't described this one/);
    expect(container.querySelector('code')).toBeNull();
  });

  describe('effect disclosure (TASK-329)', () => {
    it('renders the "Costs money" marker on a spends+allow row', async () => {
      railMock.mockResolvedValue(
        rail({
          permissions: {
            status: 'ok',
            incomplete: false,
            unrestrictedTools: false,
            rows: [describedRow({ verdict: 'allow', effect: ['spends'] })],
          },
        }),
      );
      renderConnectorsSettings();
      await openPermissions();

      await screen.findByText(/search the web/);
      expect(await screen.findByText('Costs money')).toBeTruthy();
    });

    it('renders the "Affects the outside world" marker on an outward+hold row', async () => {
      // The lint means `outward` can never be `allow`, so `hold` is the
      // realistic verdict for the first outward row this surface will ever
      // carry — the card asks for that row to render with no further work.
      railMock.mockResolvedValue(
        rail({
          permissions: {
            status: 'ok',
            incomplete: false,
            unrestrictedTools: false,
            rows: [describedRow({ verdict: 'hold', effect: ['outward'] })],
          },
        }),
      );
      renderConnectorsSettings();
      await openPermissions();

      await screen.findByText(/search the web/);
      expect(await screen.findByText('Affects the outside world')).toBeTruthy();
    });

    it('TASK-383: draws the marker on an UNDESCRIBED row that declares an effect', async () => {
      /*
        A row shape nothing rendered before this card, because nothing could
        produce it. The mechanical base row's `effect` was hardcoded `[]`, so
        "we cannot describe this tool" and "nobody classified its effects" were
        the same row in practice, and every effect test above uses
        `describedRow`. Now the base row reads `EvaluateResult.effect` — a
        `when`-only tool's fall-through carries the union of its rules' effects
        — and `described: false` with `['spends']` is a real, shippable row.

        It is not a contradiction: we cannot say what the tool does IN OUR
        WORDS, and the table can still say the call costs money. The renderer
        already handles it — the badge map sits OUTSIDE both `described`
        branches in `PermissionLine` — so this test changes no component code.
        It exists because "already handles it" is a claim, and an unasserted
        claim about a shape that was previously unreachable is exactly the kind
        of thing that quietly stops being true.

        Both halves are asserted on purpose: the trust line proves the row
        really did take the undescribed path (a test that only found the badge
        would pass against a row that rendered as described), and the badge
        proves disclosure survived it.
      */
      railMock.mockResolvedValue(
        rail({
          permissions: {
            status: 'ok',
            incomplete: false,
            unrestrictedTools: false,
            rows: [
              mcpRow({
                verdict: 'hold',
                effect: ['spends'],
                theirDescription: null,
                theirName: null,
                source: 'tool:delete_file',
                provenance: 'unmapped',
                mechanicalLabel: 'delete_file',
              }),
            ],
          },
        }),
      );
      renderConnectorsSettings();
      await openPermissions();

      expect(await screen.findByText(/We haven't described this one/)).toBeTruthy();
      expect(await screen.findByText('Costs money')).toBeTruthy();
    });

    it('suppresses the marker on a deny row that still declares an effect (D3)', async () => {
      // A `deny` row says "Cannot X" — the call never happens, so there is no
      // spend to disclose. "Cannot pay an invoice — Costs money" would read as
      // reach the agent HAS to someone scanning for money-spenders, which is
      // backwards. The wire row still carries `effect: ['spends']` faithfully;
      // only the renderer declines to draw it.
      railMock.mockResolvedValue(
        rail({
          permissions: {
            status: 'ok',
            incomplete: false,
            unrestrictedTools: false,
            rows: [
              describedRow({
                verdict: 'deny',
                capability: 'pay an invoice',
                effect: ['spends'],
              }),
            ],
          },
        }),
      );
      renderConnectorsSettings();
      await openPermissions();

      // The row itself must render — otherwise this test would pass whether
      // or not the suppression logic exists at all.
      await screen.findByText(/pay an invoice/);
      expect(screen.queryByText('Costs money')).toBeNull();
    });

    it('renders no marker for an unclassified row — exactly one marker across the two rows', async () => {
      /*
        Unclassified is an EMPTY ARRAY (TASK-330), and this is the row that
        declares nothing.

        The FIRST version of this test rendered a lone unclassified row and
        asserted `queryByText('Costs money')` was null. That test could not
        fail, and review caught it: back when the field was nullable, deleting
        the `effect !== null` guard rendered `EffectMark({ effect: null })`,
        whose `EFFECT_DISCLOSURES[null]` is `undefined` — spreading `undefined`
        is legal, so the button rendered with NO TEXT, threw nothing, and a
        query for "Costs money" was still null. The assertion passed against
        working code, broken code, and a mutation of the very guard it named.

        So this counts BADGES, not words, and it pairs the unclassified row
        with a spends row. Querying by the trailing "Details." of the trigger's
        `aria-label` finds a marker even when its visible label fenced away to
        nothing, which is exactly the empty-badge case the old test was blind
        to: one marker means the renderer CAN draw one and drew none for the
        unclassified row; two means it is drawing something for `[]`.
      */
      railMock.mockResolvedValue(
        rail({
          permissions: {
            status: 'ok',
            incomplete: false,
            unrestrictedTools: false,
            rows: [
              describedRow({
                verdict: 'allow',
                capability: 'search the web',
                source: 'rule:web.search',
                effect: ['spends'],
              }),
              describedRow({
                verdict: 'allow',
                capability: 'read files in its own workspace',
                source: 'rule:sandbox.read',
                effect: [],
              }),
            ],
          },
        }),
      );
      renderConnectorsSettings();
      await openPermissions();

      await screen.findByText(/read files in its own workspace/);
      expect(screen.getAllByRole('button', { name: /Details\.$/ })).toHaveLength(1);
      // …and it is the spending row's, not a nameless badge on the other one.
      expect(
        screen.getByRole('button', { name: /Details\.$/ }).textContent,
      ).toBe('Costs money');
    });

    it('opens the popover and shows the per-use cost detail', async () => {
      railMock.mockResolvedValue(
        rail({
          permissions: {
            status: 'ok',
            incomplete: false,
            unrestrictedTools: false,
            rows: [describedRow({ verdict: 'allow', effect: ['spends'] })],
          },
        }),
      );
      renderConnectorsSettings();
      await openPermissions();

      const trigger = await screen.findByText('Costs money');
      fireEvent.click(trigger);
      expect(await screen.findByText(/paid request/)).toBeTruthy();
    });

    it('an effect badge opens its detail, and Escape puts focus back on it', async () => {
      railMock.mockResolvedValue(
        rail({
          permissions: {
            status: 'ok',
            incomplete: false,
            unrestrictedTools: false,
            rows: [describedRow({ verdict: 'allow', effect: ['spends'] })],
          },
        }),
      );
      renderConnectorsSettings();
      await openPermissions();

      const trigger = await screen.findByRole('button', { name: /Details\.$/ });
      expect(trigger.textContent).toBe('Costs money');
      expect(trigger).toHaveAttribute('aria-expanded', 'false');

      trigger.focus();
      fireEvent.click(trigger);
      const dialog = await dialogOpenedBy(trigger);
      // Open: the trigger says so, and focus has left it for the dialog.
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
      expect(within(dialog).getByText(/paid request/)).toBeInTheDocument();

      fireEvent.keyDown(dialog, { key: 'Escape' });
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(dialog).not.toBeInTheDocument();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('an effect badge opens a dialog named like its trigger', async () => {
      railMock.mockResolvedValue(
        rail({
          permissions: {
            status: 'ok',
            incomplete: false,
            unrestrictedTools: false,
            rows: [describedRow({ verdict: 'allow', effect: ['spends'] })],
          },
        }),
      );
      renderConnectorsSettings();
      await openPermissions();

      const trigger = await screen.findByRole('button', { name: /Details\.$/ });
      trigger.focus();
      fireEvent.click(trigger);
      expect(await screen.findByRole('dialog', { name: /^Costs money.*Details\.$/ })).toBe(await dialogOpenedBy(trigger));
    });

    it('never renders the same visible string for the two effects', async () => {
      railMock.mockResolvedValue(
        rail({
          permissions: {
            status: 'ok',
            incomplete: false,
            unrestrictedTools: false,
            rows: [
              describedRow({
                verdict: 'allow',
                capability: 'search the web',
                source: 'rule:web.search',
                effect: ['spends'],
              }),
              describedRow({
                verdict: 'hold',
                capability: 'post a message where others can see it',
                source: 'rule:messaging.post',
                effect: ['outward'],
              }),
            ],
          },
        }),
      );
      renderConnectorsSettings();
      await openPermissions();

      expect(await screen.findByText('Costs money')).toBeTruthy();
      expect(await screen.findByText('Affects the outside world')).toBeTruthy();
    });

    it('draws BOTH disclosures on one row that declares two (TASK-330)', async () => {
      /*
        `web_extract` is the first shipped rule to declare a SET: it spends
        money AND it hands the URL to a third party that sees the request. A
        renderer that drew only the first member would show "Costs money" and
        silently swallow the outward half — understating reach, which is the
        one direction design H4 forbids, and precisely the state the rail was
        in before this card.

        Counts BADGES rather than only querying the two strings, for the same
        reason the unclassified test above does: a marker whose visible label
        came out empty is still a marker, and "there are exactly two" is the
        assertion that a one-badge renderer cannot pass.
      */
      railMock.mockResolvedValue(
        rail({
          permissions: {
            status: 'ok',
            incomplete: false,
            unrestrictedTools: false,
            rows: [
              describedRow({
                verdict: 'hold',
                capability: 'read a web page, and remember the site it came from',
                source: 'rule:web.extract',
                provenance: 'rule',
                conditional: true,
                effect: ['spends', 'outward'],
              }),
            ],
          },
        }),
      );
      const { container } = renderConnectorsSettings();
      await openPermissions();

      await screen.findByText(/read a web page/);
      const marks = screen.getAllByRole('button', { name: /Details\.$/ });
      expect(marks).toHaveLength(2);
      // Two facts, read as two, in the order the rule declared them.
      expect(marks.map((m) => m.textContent)).toEqual([
        'Costs money',
        'Affects the outside world',
      ]);
      // The verdict frame still leads the row — the badges qualify it, they
      // do not replace it.
      expect(container.textContent).toMatch(
        /Can read a web page, and remember the site it came from — asks you first, in some cases/,
      );
    });
  });

  it('says the list is not a limit when the agent has no tool allow-list', async () => {
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: false,
          unrestrictedTools: true,
          rows: [describedRow()],
        },
      }),
    );
    const { container } = renderConnectorsSettings();

    // The tab's rule count must not read as a limit on tool reach.
    await openPermissions();
    expect(screen.getByText(/search the web/)).toBeTruthy();
    // Plain language, and it leads with the consequence. It fires for every
    // default personal agent, so it must not read as an error either.
    expect(container.textContent).toMatch(/Nothing limits which tools Quill can use/);
    expect(container.textContent).toMatch(/not a boundary/);
    // The warning refers to the visible rows.
    expect(container.textContent).toMatch(/The rules above are what's installed today/);
    expect(container.textContent).not.toMatch(/list above/);
  });

  it('says so when a source did not answer, instead of shipping a short list', async () => {
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'ok',
          incomplete: true,
          unrestrictedTools: false,
          rows: [describedRow()],
        },
      }),
    );
    const { container } = renderConnectorsSettings();

    // A short list still explains that one of its sources did not answer.
    await openPermissions();
    expect(screen.getByText(/search the web/)).toBeTruthy();
    expect(container.textContent).toMatch(/the rules above may be missing something/);
    expect(container.textContent).not.toMatch(/this list may be/);
  });

  it('distinguishes "no producer" from "read failed" from "nothing there"', async () => {
    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'unavailable',
          incomplete: true,
          unrestrictedTools: false,
          rows: [],
        },
      }),
    );
    const first = renderConnectorsSettings();
    await openPermissions();
    expect(
      await screen.findByText(/doesn’t publish the rules that govern Quill/),
    ).toBeTruthy();
    first.unmount();

    railMock.mockResolvedValue(
      rail({
        permissions: {
          status: 'failed',
          incomplete: true,
          unrestrictedTools: false,
          rows: [],
        },
      }),
    );
    renderConnectorsSettings();
    await openPermissions();
    expect(
      await screen.findByText(/couldn’t read the rules that govern Quill/),
    ).toBeTruthy();
  });

  it('never makes a claim about the agent’s reach from an empty list', async () => {
    const { container } = renderConnectorsSettings();
    await screen.findByText(/Granted by you/);
    const text = container.textContent ?? '';

    // The specific false sentences an earlier revision shipped, and the shape
    // of any replacement for them.
    expect(text).not.toMatch(/talk to you and nothing else/);
    expect(text).not.toMatch(/will ask before/);
    expect(text).not.toMatch(/nothing else/i);
  });
});

describe('AgentSettings — rules are disclosed behind "See everything it can do"', () => {
  const rows = [describedRow(), mcpRow()];
  beforeEach(() => {
    railMock.mockResolvedValue(rail({ permissions: {
      status: 'ok', incomplete: false, unrestrictedTools: false, rows,
    } }));
  });

  it('reveals every rule only once the permissions dialog opens in settings', async () => {
    renderConnectorsSettings();
    await screen.findByRole('heading', { name: 'What Quill can do' });
    expect(screen.queryByRole('tab', { name: 'Connectors' })).toBeNull();
    expect(document.body.textContent).not.toContain(rows[0]!.source);
    await openPermissions();
    for (const row of rows) expect(document.body.textContent).toContain(row.source);
  });

  it('keeps the unknown-reach sentence for an empty list', async () => {
    railMock.mockResolvedValue(rail({ permissions: {
      status: 'ok', incomplete: false, unrestrictedTools: false, rows: [],
    } }));
    renderConnectorsSettings();
    await openPermissions();
    expect(await screen.findByText(/Nothing here describes Quill/)).toBeTruthy();
  });
});

/*
  The panel body, shared by the desktop column (the page's aside, named for the
  view by `AgentView`, so the landmark checks live in `AgentViewTabs.test.tsx`)
  and the sheet below `lg`.
*/
describe('AgentRailContent — the side panel body', () => {
  const body = <p>Panel body fixture</p>;

  it('heads the body with the view it shows, and its meta beside it', () => {
    render(<AgentRailContent panel="files" meta="3 files">{body}</AgentRailContent>);
    const heading = screen.getByRole('heading', { level: 2, name: 'Files' });
    expect(heading.parentElement).toContainElement(screen.getByText('3 files'));
    expect(screen.getByText('Panel body fixture')).toBeTruthy();
  });

  it.each([
    ['memory', 'Memory'],
    ['activity', 'Activity'],
  ] as const)('heads the %s view "%s"', (panel, label) => {
    render(<AgentRailContent panel={panel}>{body}</AgentRailContent>);
    expect(screen.getByRole('heading', { level: 2, name: label })).toBeTruthy();
  });

  // The level is the context's, not the call site's: a package Heading.
  it('takes its heading level from where it is placed', () => {
    render(<Section title="Outer"><AgentRailContent panel="files">{body}</AgentRailContent></Section>);
    expect(screen.getByRole('heading', { level: 3, name: 'Files' })).toBeTruthy();
  });

  /*
    The header's icon toggles are the only way in and out. A collapse button
    or a tab strip here would be a second, disagreeing answer to "how do I
    get this back".
  */
  it('has no tabs, no collapse control and no chats', () => {
    render(<AgentRailContent panel="files">{body}</AgentRailContent>);
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('button', { name: /Current conversation/ })).toBeNull();
  });

  it('draws no meta line when there is none to show', () => {
    render(<AgentRailContent panel="files" meta={null}>{body}</AgentRailContent>);
    expect(screen.getByRole('heading', { level: 2 }).parentElement?.textContent).toBe('Files');
  });

  // A bare panel's content draws its own header (an open artifact).
  it('draws no heading row when bare', () => {
    render(<AgentRailContent panel="artifacts" bare>{body}</AgentRailContent>);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByText('Panel body fixture')).toBeTruthy();
  });
});

describe('AgentSettings — "Granted by you"', () => {
  it('is a separate group, sourced from the grant record, with revoke', async () => {
    railMock.mockResolvedValue(
      rail({ grants: { status: 'ok', rows: [siteGrant()], incomplete: false, shared: false } }),
    );
    renderConnectorsSettings();
    await openGrants();

    expect(await screen.findByText('api.linear.app')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Revoke' })).toBeTruthy();
  });

  it('"Granted by you" starts closed inside a heading, and mounts its grants only while open', async () => {
    railMock.mockResolvedValue(
      rail({ grants: { status: 'ok', rows: [siteGrant()], incomplete: false, shared: false } }),
    );
    renderConnectorsSettings();

    const toggle = await screen.findByRole('button', { name: /Granted by you/ });
    // The toggle counts the grant once the rail has landed. Before that the group has nothing to show open or closed,
    // so the absence below would prove nothing.
    await waitFor(() => expect(toggle).toHaveTextContent(/1$/));
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('heading', { name: /Granted by you/ })).toContainElement(toggle);
    expect(screen.queryByText('api.linear.app')).toBeNull();

    fireEvent.click(toggle);
    expect(await screen.findByText('api.linear.app')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('api.linear.app')).toBeNull();
  });

  it('the Revoke button revokes — and re-reads rather than removing the row itself', async () => {
    railMock.mockResolvedValue(
      rail({ grants: { status: 'ok', rows: [siteGrant()], incomplete: false, shared: false } }),
    );
    revokeMock.mockResolvedValue({ revoked: true });
    renderConnectorsSettings();
    await openGrants();

    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    // Asks first: nothing is revoked until the dialog's Revoke is clicked.
    const dialog = await screen.findByRole('dialog', { name: 'Revoke this permission?' });
    expect(revokeMock).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => {
      expect(revokeMock).toHaveBeenCalledWith('a-quill', {
        grant: 'site',
        host: 'api.linear.app',
      });
    });
    // The list is re-read from the server. A row that vanished on click without
    // the server agreeing would be this surface lying where it matters most.
    await waitFor(() => {
      expect(railMock.mock.calls.length).toBeGreaterThan(1);
    });
    /*
      And the receipt does not overstate what just happened. A site grant is
      loaded into the egress allowlist when a session OPENS, so a conversation
      already running keeps it until it ends. A bare "Revoked." would let
      somebody believe they had stopped something mid-flight.
    */
    expect(revokeMock).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Revoked\./)).toBeTruthy();
    expect(screen.getByText(/may still have it until it finishes/)).toBeTruthy();
  });

  it('reports "already gone" as a refusal, not as a success', async () => {
    railMock.mockResolvedValue(
      rail({ grants: { status: 'ok', rows: [siteGrant()], incomplete: false, shared: false } }),
    );
    revokeMock.mockResolvedValue({ revoked: false });
    renderConnectorsSettings();
    await openGrants();

    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke' }));
    expect(await screen.findByText(/already gone/)).toBeTruthy();
  });

  it('says nothing changed when the revoke itself failed', async () => {
    railMock.mockResolvedValue(
      rail({ grants: { status: 'ok', rows: [siteGrant()], incomplete: false, shared: false } }),
    );
    revokeMock.mockRejectedValue(new Error('boom'));
    renderConnectorsSettings();
    await openGrants();

    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke' }));
    expect(await screen.findByText(/Nothing changed/)).toBeTruthy();
  });

  it('offers no Revoke control when this deployment cannot honour one', async () => {
    railMock.mockResolvedValue(
      rail({
        grants: {
          status: 'ok',
          rows: [siteGrant({ revocable: false })],
          incomplete: false,
          shared: false,
        },
      }),
    );
    renderConnectorsSettings();
    await openGrants();

    await screen.findByText('api.linear.app');
    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull();
  });

  it("a team agent: the group is yours and your team's, and a site you can't remove says who can", async () => {
    railMock.mockResolvedValue(
      rail({
        grants: {
          status: 'ok',
          rows: [siteGrant({ revocable: false })],
          incomplete: false,
          shared: true,
        },
      }),
    );
    renderConnectorsSettings();

    expect(
      await screen.findByRole('button', { name: /Granted by you and your team/ }),
    ).toBeTruthy();
    await openGrants();
    await screen.findByText('api.linear.app');
    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull();
    expect(
      screen.getByText(
        'Sites allowed here reach everyone who uses Quill. A team admin can remove them.',
      ),
    ).toBeTruthy();
  });

  it('a team agent: a site you can remove shows Revoke and no "ask an admin" line', async () => {
    railMock.mockResolvedValue(
      rail({
        grants: {
          status: 'ok',
          rows: [siteGrant({ revocable: true })],
          incomplete: false,
          shared: true,
        },
      }),
    );
    renderConnectorsSettings();
    await openGrants();

    expect(await screen.findByRole('button', { name: 'Revoke' })).toBeTruthy();
    expect(screen.queryByText(/A team admin can remove them/)).toBeNull();
  });

  it('a team agent with nothing granted says nobody has granted anything', async () => {
    railMock.mockResolvedValue(
      rail({ grants: { status: 'ok', rows: [], incomplete: false, shared: true } }),
    );
    renderConnectorsSettings();
    await openGrants();

    expect(
      await screen.findByText(
        'Nothing yet — nobody has granted anything beyond the rules above.',
      ),
    ).toBeTruthy();
  });

  it('a personal agent: the heading and notes are unchanged', async () => {
    railMock.mockResolvedValue(
      rail({
        grants: {
          status: 'ok',
          rows: [siteGrant({ revocable: false })],
          incomplete: false,
          shared: false,
        },
      }),
    );
    renderConnectorsSettings();

    const trigger = await screen.findByRole('button', { name: /Granted by you/ });
    expect(trigger.textContent).not.toMatch(/your team/);
    await openGrants();
    await screen.findByText('api.linear.app');
    expect(screen.queryByText(/reach everyone who uses/)).toBeNull();
    expect(screen.queryByText(/A team admin can remove/)).toBeNull();
  });

  it('a personal agent with nothing granted keeps its own empty note', async () => {
    renderConnectorsSettings();
    await openGrants();
    expect(
      await screen.findByText(
        /Nothing yet — you haven.t granted anything beyond the rules above\./,
      ),
    ).toBeTruthy();
  });
});

describe('AgentSettings — "Granted by you" when the read did not work', () => {
  it('a failed read is an alert with Try again, and Try again reads the rail again', async () => {
    railMock.mockResolvedValueOnce(
      rail({ grants: { status: 'failed', rows: [], incomplete: true, shared: false } }),
    );
    renderConnectorsSettings();
    await openGrants();

    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert).toHaveTextContent(/couldn.t read a record of what you.ve granted just now/);
    const calls = railMock.mock.calls.length;
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(railMock.mock.calls.length).toBeGreaterThan(calls));
  });

  it('a deployment with no record of grants says so quietly, with nothing to try again', async () => {
    railMock.mockResolvedValue(
      rail({ grants: { status: 'unavailable', rows: [], incomplete: true, shared: false } }),
    );
    renderConnectorsSettings();
    await openGrants();

    const note = await screen.findByText(/doesn.t keep a record of what you.ve granted/);
    expect(note.closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('AgentSettings — permissions that would not load', () => {
  it('drops the rail rather than showing stale claims beside an error', async () => {
    railMock.mockRejectedValue(new Error('workspace /rail → 500'));
    const { container } = renderConnectorsSettings();
    await openPermissions();

    await waitFor(() => {
      expect(container.textContent).toMatch(/unknown rather than empty/);
    });
    // And no "This week" panel standing beside the error. A number read
    // before the failure would be the stale claim this test is named for.
    expect(screen.queryByText('This week')).toBeNull();
  });
});

