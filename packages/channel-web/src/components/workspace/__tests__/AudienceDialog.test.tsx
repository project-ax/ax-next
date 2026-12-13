/**
 * AudienceDialog: at the people cap, Just me and Everyone must stay choosable
 * (the cap line tells people to choose Everyone), and only the people search
 * is switched off. Save decides "is this widening?" against the audience as
 * saved NOW, not as the section last read it: another owner may have narrowed
 * it in another tab.
 *
 * The "on FormDialog (S6b-3b)" block covers the picker and its share confirm
 * on the package FormDialog: Save off with no change, a narrowing saving at
 * once, a widening opening the confirm (whose Cancel keeps the draft), one write
 * for two presses, a failed Share staying open with its error, focus on
 * "Change" after a Share that lands, and "Remove connections first".
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Button } from '@project-ax/ui';
import type { SharingView } from '@ax/agents';
import { getAdminAgent, listAdminAgents, type AdminAgent } from '@/lib/admin';
import { HttpError } from '@/lib/http';
import { AUDIENCE_MEMBERS_MAX } from '@/lib/agent-sharing';
import { searchPeople, setAudience, SharingRequestError } from '@/lib/agent-sharing-api';
import { workspaceApi } from '@/lib/workspace-api';
import { SHARING_COPY } from '@/lib/sharing-copy';
import { AudienceDialog } from '../AudienceDialog';

vi.mock('@/lib/admin', async (original) => ({
  ...(await original<typeof import('@/lib/admin')>()),
  listAdminAgents: vi.fn(),
  getAdminAgent: vi.fn(),
}));
vi.mock('@/lib/agent-sharing-api', async (original) => ({
  ...(await original<typeof import('@/lib/agent-sharing-api')>()),
  searchPeople: vi.fn(),
  setAudience: vi.fn(),
}));
vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return { ...actual, workspaceApi: { connectors: vi.fn() } };
});

const getAgentMock = vi.mocked(getAdminAgent);
const setAudienceMock = vi.mocked(setAudience);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listAdminAgents).mockResolvedValue([]);
  vi.mocked(searchPeople).mockResolvedValue([{ id: 'carol', displayName: 'Carol' }]);
  vi.mocked(workspaceApi.connectors).mockResolvedValue({
    connectors: [],
    shared: false,
    manageable: true,
    sharedCredentials: false,
    connectorsSupported: true,
  });
});

/** Juniper as the server answers it now. */
function agentNow(audience: SharingView['audience']): AdminAgent {
  return {
    id: 'a1',
    ownerId: 'owner',
    ownerType: 'user',
    visibility: 'personal',
    displayName: 'Juniper',
    allowedTools: [],
    mcpConfigIds: [],
    model: 'x/y',
    skillAttachments: [],
    connectorAttachments: [],
    shared: audience.kind !== 'just-me',
    isOwner: true,
    sharing: { audience, owners: [{ id: 'owner', displayName: 'Owner', creator: true }] },
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
  };
}

function renderDialog(
  saved: SharingView['audience'],
  handlers: { onSaved?: (s: SharingView) => void; onClose?: () => void } = {},
) {
  render(
    <AudienceDialog
      open
      agentId="a1"
      agentName="Juniper"
      saved={saved}
      ownerIds={new Set(['owner'])}
      onSaved={handlers.onSaved ?? vi.fn()}
      onOpenConnections={vi.fn()}
      onClose={handlers.onClose ?? vi.fn()}
    />,
  );
  return screen.getByRole('dialog', { name: SHARING_COPY.picker.title('Juniper') });
}

async function pickCarol(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole('combobox', { name: SHARING_COPY.picker.fieldLabel }));
  fireEvent.change(screen.getByRole('combobox', { name: SHARING_COPY.picker.placeholder }), {
    target: { value: 'Ca' },
  });
  fireEvent.click(await screen.findByRole('option', { name: 'Carol' }, { timeout: 10_000 }));
}

describe('AudienceDialog — Save reads what is saved now', () => {
  it('asks first when another owner narrowed it since: Everyone here, just-me now, a list in the draft', async () => {
    getAgentMock.mockResolvedValue(agentNow({ kind: 'just-me' }));
    const dialog = renderDialog({ kind: 'everyone' });
    await pickCarol(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: SHARING_COPY.picker.save }));

    expect(
      await screen.findByRole('dialog', { name: SHARING_COPY.confirm.title('Juniper', ['Carol']) }),
    ).toBeTruthy();
    expect(getAgentMock).toHaveBeenCalledWith('a1');
    expect(setAudienceMock).not.toHaveBeenCalled();
  });

  it('the confirmation fails closed when the agent has connections attached but the read names none', async () => {
    getAgentMock.mockResolvedValue({ ...agentNow({ kind: 'just-me' }), connectorAttachments: ['gmail'] });
    const dialog = renderDialog({ kind: 'just-me' });
    await pickCarol(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: SHARING_COPY.picker.save }));

    const confirm = await screen.findByRole('dialog', {
      name: SHARING_COPY.confirm.title('Juniper', ['Carol']),
    });
    expect(
      await within(confirm).findByText(SHARING_COPY.confirm.connectionsFailed('Juniper')),
    ).toBeTruthy();
    expect(within(confirm).getByRole('button', { name: SHARING_COPY.confirm.share })).toBeDisabled();
  });

  it('if the fresh read fails, says so, logs it and saves nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    getAgentMock.mockRejectedValue(new Error('read agent: 500'));
    const dialog = renderDialog({ kind: 'everyone' });
    await pickCarol(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: SHARING_COPY.picker.save }));

    expect(await within(dialog).findByText(SHARING_COPY.errors.generic)).toBeTruthy();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: SHARING_COPY.picker.save })).toBeEnabled(),
    );
    expect(setAudienceMock).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('dialog', { name: SHARING_COPY.confirm.title('Juniper', ['Carol']) }),
    ).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('AudienceDialog — what a failed read says', () => {
  const { sharing: _sharing, ...noSharing } = agentNow({ kind: 'everyone' });
  it.each([
    ['a 404 says the agent is gone', () => Promise.reject(new HttpError('/admin/agents/a1', 404)), SHARING_COPY.errors.notFound('Juniper')],
    [
      'a 403 says only its owners can change it (no longer an owner, say)',
      () => Promise.reject(new HttpError('/admin/agents/a1', 403)),
      SHARING_COPY.errors.forbidden('Juniper'),
    ],
    ['an answer without sharing says only its owners can change it', () => Promise.resolve(noSharing as AdminAgent), SHARING_COPY.errors.forbidden('Juniper')],
    ['anything else says it generically', () => Promise.reject(new Error('read agent: 500')), SHARING_COPY.errors.generic],
  ])('a failed fresh read shows the not-found / forbidden / generic copy and writes nothing: %s', async (_, read, words) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    getAgentMock.mockImplementation(read);
    const onClose = vi.fn();
    const dialog = renderDialog({ kind: 'everyone' }, { onClose });
    await pickCarol(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: SHARING_COPY.picker.save }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(words);
    for (const other of [SHARING_COPY.errors.notFound('Juniper'), SHARING_COPY.errors.forbidden('Juniper'), SHARING_COPY.errors.generic]) {
      if (other !== words) expect(within(dialog).queryByText(other)).toBeNull();
    }
    expect(setAudienceMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: SHARING_COPY.confirm.title('Juniper', ['Carol']) })).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('AudienceDialog — Save judges against the fresh read', () => {
  const carolOnly = {
    kind: 'list',
    members: [{ type: 'user', id: 'carol', displayName: 'Carol' }],
  } as SharingView['audience'];

  it('writes nothing when someone already saved exactly this, and closes', async () => {
    getAgentMock.mockResolvedValue(agentNow(carolOnly));
    const onSaved = vi.fn();
    const onClose = vi.fn();
    const dialog = renderDialog({ kind: 'just-me' }, { onSaved, onClose });
    await pickCarol(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: SHARING_COPY.picker.save }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(setAudienceMock).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledWith(agentNow(carolOnly).sharing);
  });

  it('says people may remember when the fresh audience shows this takes the agent from someone', async () => {
    const dave = {
      kind: 'list',
      members: [{ type: 'user', id: 'dave', displayName: 'Dave' }],
    } as SharingView['audience'];
    getAgentMock.mockResolvedValue(agentNow(dave));
    const dialog = renderDialog({ kind: 'just-me' });
    await pickCarol(dialog);
    expect(screen.queryByText(SHARING_COPY.picker.narrowed('Juniper'))).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: SHARING_COPY.picker.save }));
    await screen.findByRole('dialog', { name: SHARING_COPY.confirm.title('Juniper', ['Carol']) });
    expect(screen.getByText(SHARING_COPY.picker.narrowed('Juniper'))).toBeTruthy();
  });
});

describe('AudienceDialog — failures are logged', () => {
  it('a list of agents that cannot be read hides Same people as, and is logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(listAdminAgents).mockRejectedValue(new Error('list agents: 500'));
    renderDialog({ kind: 'just-me' });
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: SHARING_COPY.picker.sameAs })).toBeNull();
    warn.mockRestore();
  });

  it('a refused save shows the words and is logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    getAgentMock.mockResolvedValue(agentNow({ kind: 'everyone' }));
    setAudienceMock.mockRejectedValue(new SharingRequestError('/admin/agents/a1/audience', 403, 'forbidden'));
    const dialog = renderDialog({ kind: 'everyone' });
    await pickCarol(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: SHARING_COPY.picker.save }));
    expect(await within(dialog).findByText(SHARING_COPY.errors.forbidden('Juniper'))).toBeTruthy();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

function fullList(): SharingView['audience'] {
  return {
    kind: 'list',
    members: Array.from({ length: AUDIENCE_MEMBERS_MAX }, (_, i) => ({
      type: 'user' as const,
      id: `u-${i}`,
      displayName: `Person ${i}`,
    })),
  } as SharingView['audience'];
}

describe('AudienceDialog at the people cap', () => {
  it('keeps Everyone and Just me choosable; only the people search is off', () => {
    render(
      <AudienceDialog
        open
        agentId="a1"
        agentName="Juniper"
        saved={fullList()}
        ownerIds={new Set(['owner'])}
        onSaved={vi.fn()}
        onOpenConnections={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(SHARING_COPY.picker.peopleCap)).toBeTruthy();
    const field = screen.getByRole('combobox', { name: SHARING_COPY.picker.fieldLabel });
    expect((field as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(field);
    const input = screen.getByRole('combobox', { name: SHARING_COPY.picker.placeholder }) as HTMLInputElement;
    expect(input.disabled).toBe(true);
    fireEvent.click(screen.getByText(SHARING_COPY.picker.everyoneOption));
    expect(screen.getByText(SHARING_COPY.audience.everyone)).toBeTruthy();
    expect(screen.queryByText(SHARING_COPY.picker.peopleCap)).toBeNull();
  });
});

describe('AudienceDialog — what is chosen so far is rows of one list (S4)', () => {
  const draftList = (dialog: HTMLElement) => within(dialog).getByRole('list', { name: SHARING_COPY.picker.fieldLabel });

  it('people are rows, each with its own Remove; removing the last leaves Just me', () => {
    const dialog = renderDialog({
      kind: 'list',
      members: [
        { type: 'user', id: 'carol', displayName: 'Carol' },
        { type: 'user', id: 'dave', displayName: 'Dave' },
      ],
    } as SharingView['audience']);
    const rows = within(draftList(dialog)).getAllByRole('listitem');
    expect(rows.map((r) => within(r).getByRole('button').getAttribute('aria-label'))).toEqual([
      SHARING_COPY.picker.remove('Carol'),
      SHARING_COPY.picker.remove('Dave'),
    ]);
    fireEvent.click(within(rows[0]!).getByRole('button', { name: SHARING_COPY.picker.remove('Carol') }));
    fireEvent.click(within(dialog).getByRole('button', { name: SHARING_COPY.picker.remove('Dave') }));
    expect(within(dialog).queryByRole('list', { name: SHARING_COPY.picker.fieldLabel })).toBeNull();
    expect(within(dialog).getByText(SHARING_COPY.picker.emptyDraft('Juniper'))).toBeTruthy();
  });

  it('Everyone is one row of the same list, with its hint and its own Remove', () => {
    const dialog = renderDialog({ kind: 'everyone' });
    const [row, ...rest] = within(draftList(dialog)).getAllByRole('listitem');
    expect(rest).toHaveLength(0);
    expect(within(row!).getByText(SHARING_COPY.audience.everyone)).toBeTruthy();
    expect(within(row!).getByText(SHARING_COPY.picker.everyoneHint)).toBeTruthy();
    fireEvent.click(within(row!).getByRole('button', { name: SHARING_COPY.picker.remove(SHARING_COPY.audience.everyone) }));
    expect(within(dialog).getByText(SHARING_COPY.picker.emptyDraft('Juniper'))).toBeTruthy();
  });
});

/** The section's Change button and the dialog it opens, closing it the way AgentSharing does. */
function Section({ saved, onSaved, onOpenConnections }: {
  saved: SharingView['audience'];
  onSaved: (s: SharingView) => void;
  onOpenConnections: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button intent="secondary" onClick={() => setOpen(true)}>
        {SHARING_COPY.change}
      </Button>
      <AudienceDialog
        open={open}
        agentId="a1"
        agentName="Juniper"
        saved={saved}
        ownerIds={new Set(['owner'])}
        onSaved={onSaved}
        onOpenConnections={onOpenConnections}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

function renderSection(saved: SharingView['audience']) {
  const onSaved = vi.fn();
  const onOpenConnections = vi.fn();
  render(<Section saved={saved} onSaved={onSaved} onOpenConnections={onOpenConnections} />);
  const change = screen.getByRole('button', { name: SHARING_COPY.change });
  change.focus();
  fireEvent.click(change);
  const dialog = screen.getByRole('dialog', { name: SHARING_COPY.picker.title('Juniper') });
  return { onSaved, onOpenConnections, change, dialog };
}

function pickEveryone(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole('combobox', { name: SHARING_COPY.picker.fieldLabel }));
  fireEvent.click(screen.getByRole('option', { name: new RegExp(`^${SHARING_COPY.picker.everyoneOption}`, 'u') }));
}

const confirmEveryone = () => screen.findByRole('dialog', { name: SHARING_COPY.confirm.title('Juniper', 'everyone') });
const saveButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: SHARING_COPY.picker.save });

async function shareReady(confirm: HTMLElement): Promise<HTMLElement> {
  const share = within(confirm).getByRole('button', { name: SHARING_COPY.confirm.share });
  await waitFor(() => expect(share).toBeEnabled());
  return share;
}

describe('AudienceDialog on FormDialog (S6b-3b)', () => {
  it('Save with no change is disabled', () => {
    const { dialog } = renderSection({ kind: 'everyone' });
    expect(saveButton(dialog)).toBeDisabled();
    // The package footer's Cancel, the same words as before.
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('a narrowing saves straight away and closes', async () => {
    getAgentMock.mockResolvedValue(agentNow({ kind: 'everyone' }));
    setAudienceMock.mockResolvedValue(agentNow({ kind: 'just-me' }).sharing!);
    const { dialog, onSaved, change } = renderSection({ kind: 'everyone' });
    fireEvent.click(within(dialog).getByRole('button', { name: SHARING_COPY.picker.remove(SHARING_COPY.audience.everyone) }));
    expect(within(dialog).getByText(SHARING_COPY.picker.narrowed('Juniper'))).toBeTruthy();
    fireEvent.click(saveButton(dialog));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(setAudienceMock).toHaveBeenCalledTimes(1);
    expect(setAudienceMock).toHaveBeenCalledWith('a1', { kind: 'just-me' });
    expect(onSaved).toHaveBeenCalledWith(agentNow({ kind: 'just-me' }).sharing);
    expect(workspaceApi.connectors).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(change));
  });

  it('a widening opens the confirm; its Cancel returns to the picker with the draft intact', async () => {
    getAgentMock.mockResolvedValue(agentNow({ kind: 'just-me' }));
    const { dialog } = renderSection({ kind: 'just-me' });
    pickEveryone(dialog);
    fireEvent.click(saveButton(dialog));

    const confirm = await confirmEveryone();
    await shareReady(confirm);
    // The picker's 'keep-open' doesn't pull focus back out from under the confirm.
    await waitFor(() => expect(confirm.contains(document.activeElement)).toBe(true));
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: SHARING_COPY.confirm.title('Juniper', 'everyone') })).toBeNull(),
    );
    const picker = screen.getByRole('dialog', { name: SHARING_COPY.picker.title('Juniper') });
    expect(
      within(picker).getByRole('button', { name: SHARING_COPY.picker.remove(SHARING_COPY.audience.everyone) }),
    ).toBeTruthy();
    expect(saveButton(picker)).toBeEnabled();
    expect(setAudienceMock).not.toHaveBeenCalled();
    // Focus is back in the picker, not lost to the page.
    await waitFor(() => expect(picker.contains(document.activeElement)).toBe(true));
  });

  it('Share writes once for two presses', async () => {
    getAgentMock.mockResolvedValue(agentNow({ kind: 'just-me' }));
    let land!: (s: SharingView) => void;
    setAudienceMock.mockReturnValue(new Promise((resolve) => (land = resolve)));
    const { dialog, onSaved } = renderSection({ kind: 'just-me' });
    pickEveryone(dialog);
    fireEvent.click(saveButton(dialog));

    const confirm = await confirmEveryone();
    const share = await shareReady(confirm);
    fireEvent.click(share);
    fireEvent.click(share);
    fireEvent.submit(share.closest('form')!);
    expect(setAudienceMock).toHaveBeenCalledTimes(1);

    // While it's sharing, Escape and Cancel do nothing.
    fireEvent.keyDown(confirm, { key: 'Escape' });
    expect(within(confirm).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('dialog', { name: SHARING_COPY.confirm.title('Juniper', 'everyone') })).toBeTruthy();

    land(agentNow({ kind: 'everyone' }).sharing!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(setAudienceMock).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('a failed Share shows sharingErrorMessage inside the confirm and stays open', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    getAgentMock.mockResolvedValue(agentNow({ kind: 'just-me' }));
    setAudienceMock.mockRejectedValue(new SharingRequestError('/admin/agents/a1/audience', 503, 'unavailable'));
    const { dialog, onSaved } = renderSection({ kind: 'just-me' });
    pickEveryone(dialog);
    fireEvent.click(saveButton(dialog));

    const confirm = await confirmEveryone();
    fireEvent.click(await shareReady(confirm));

    expect(await within(confirm).findByRole('alert')).toHaveTextContent(SHARING_COPY.errors.accountsUnavailable);
    expect(within(dialog).queryByText(SHARING_COPY.errors.accountsUnavailable)).toBeNull();
    expect(screen.getByRole('dialog', { name: SHARING_COPY.confirm.title('Juniper', 'everyone') })).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    // It can be tried again from where it is.
    await shareReady(confirm);
    warn.mockRestore();
  });

  it('after a Share that landed both close and focus is on "Change"', async () => {
    getAgentMock.mockResolvedValue(agentNow({ kind: 'just-me' }));
    setAudienceMock.mockResolvedValue(agentNow({ kind: 'everyone' }).sharing!);
    const { dialog, onSaved, change } = renderSection({ kind: 'just-me' });
    pickEveryone(dialog);
    fireEvent.click(saveButton(dialog));

    const confirm = await confirmEveryone();
    fireEvent.click(await shareReady(confirm));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onSaved).toHaveBeenCalledWith(agentNow({ kind: 'everyone' }).sharing);
    await waitFor(() => expect(document.activeElement).toBe(change));
  });

  it('Remove connections first closes both and calls onOpenConnections', async () => {
    getAgentMock.mockResolvedValue({ ...agentNow({ kind: 'just-me' }), connectorAttachments: ['gmail'] });
    vi.mocked(workspaceApi.connectors).mockResolvedValue({
      connectors: [{ id: 'gmail', name: 'Gmail', source: 'attached', editable: false, health: 'ok', removable: true }],
      shared: false,
      manageable: true,
      sharedCredentials: false,
      connectorsSupported: true,
    });
    const { dialog, onOpenConnections, onSaved } = renderSection({ kind: 'just-me' });
    pickEveryone(dialog);
    fireEvent.click(saveButton(dialog));

    const confirm = await confirmEveryone();
    fireEvent.click(await within(confirm).findByRole('button', { name: SHARING_COPY.confirm.removeConnectionsFirst }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onOpenConnections).toHaveBeenCalledTimes(1);
    expect(setAudienceMock).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('the dialogs import no shadcn dialog, button or spinner', () => {
    for (const file of ['AudienceDialog.tsx', 'ShareConfirmDialog.tsx']) {
      const src = readFileSync(join(__dirname, '..', file), 'utf8');
      expect(src).not.toMatch(/from '@\/components\/ui\/(?:dialog|button|spinner)'/);
    }
  });
});
