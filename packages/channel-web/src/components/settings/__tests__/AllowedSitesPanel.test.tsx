import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { AllowedSitesPanel } from '../AllowedSitesPanel';
import * as agentsLib from '@/lib/agents';
import * as connLib from '@/lib/connections';

const AGENTS = [
  { agentId: 'a1', displayName: 'Research', visibility: 'personal' as const },
  { agentId: 'a2', displayName: 'Code', visibility: 'personal' as const },
];

// A row is a list item whose title is the host (plain text: the row has no primary action).
const LIST = 'Allowed sites';
const hostItem = (el: HTMLElement) => el.closest('li')!;
const findRow = async (host: string) => hostItem(await within(await screen.findByRole('list', { name: LIST })).findByText(host));
const getRow = (host: string) => hostItem(within(screen.getByRole('list', { name: LIST })).getByText(host));
const queryRow = (host: string) => {
  const list = screen.queryByRole('list', { name: LIST });
  const el = list === null ? null : within(list).queryByText(host);
  return el === null ? null : hostItem(el);
};

describe('AllowedSitesPanel', () => {
  beforeEach(() => {
    vi.spyOn(agentsLib, 'listChatAgents').mockResolvedValue(AGENTS);
    // 'all.example.com' applies to BOTH agents; 'one.example.com' to a1 only.
    vi.spyOn(connLib, 'listAllAllowedSites').mockResolvedValue([
      { host: 'all.example.com', agentId: 'a1', grantedAt: 't' },
      { host: 'all.example.com', agentId: 'a2', grantedAt: 't' },
      { host: 'one.example.com', agentId: 'a1', grantedAt: 't' },
    ]);
    vi.spyOn(connLib, 'setSiteAgents').mockResolvedValue();
  });
  afterEach(() => vi.restoreAllMocks());

  it('names every agent a site applies to, in the row, with nothing clamped away', async () => {
    vi.spyOn(connLib, 'listAllAllowedSites').mockResolvedValue([
      { host: 'two.example.com', agentId: 'a1', grantedAt: 't' },
    ]);
    vi.spyOn(agentsLib, 'listChatAgents').mockResolvedValue([...AGENTS, { agentId: 'a3', displayName: 'Third', visibility: 'personal' as const }]);
    render(<AllowedSitesPanel />);
    const row = await findRow('two.example.com');
    expect(within(row).getByText('Research')).toBeInTheDocument();
    expect(row.querySelector('[data-part="description"]')).toBeNull();
  });

  it('lists each host once; "All agents" when it covers every agent, else per-agent badges', async () => {
    render(<AllowedSitesPanel />);
    const allRow = await findRow('all.example.com');
    expect(within(allRow).getByText('All agents')).toBeInTheDocument();

    const oneRow = getRow('one.example.com');
    // The a1-only host shows the agent name, NOT "All agents".
    expect(within(oneRow).getByText('Research')).toBeInTheDocument();
    expect(within(oneRow).queryByText('All agents')).toBeNull();
  });

  it('adds a site applied to all agents by default', async () => {
    render(<AllowedSitesPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a site' }));

    // Dialog opens; default is all agents checked.
    const host = await screen.findByLabelText('Site');
    fireEvent.change(host, { target: { value: 'new.example.com' } });
    expect((screen.getByRole('checkbox', { name: 'All agents' }) as HTMLInputElement)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() =>
      expect(connLib.setSiteAgents).toHaveBeenCalledWith(
        'new.example.com',
        expect.arrayContaining(['a1', 'a2']),
        [],
      ),
    );
    // Refresh after save.
    await waitFor(() =>
      expect((connLib.listAllAllowedSites as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(2),
    );
  });

  it('edits a host to add another agent (reconciles against the current set)', async () => {
    render(<AllowedSitesPanel />);
    const oneRow = await findRow('one.example.com');
    fireEvent.click(within(oneRow).getByRole('button', { name: 'Edit' }));

    // Edit dialog for one.example.com: a1 checked, a2 not. Check a2 → save.
    await screen.findByText('Edit agents for one.example.com');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Code' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(connLib.setSiteAgents).toHaveBeenCalledWith(
        'one.example.com',
        expect.arrayContaining(['a1', 'a2']),
        ['a1'],
      ),
    );
  });

  it('removes a host by revoking it for all its agents', async () => {
    render(<AllowedSitesPanel />);
    const allRow = await findRow('all.example.com');
    fireEvent.click(within(allRow).getByRole('button', { name: 'Remove' }));

    // Asks first: nothing is revoked until the dialog's "Remove site" is clicked.
    const dialog = await screen.findByRole('dialog', { name: 'Remove all.example.com?' });
    expect(connLib.setSiteAgents).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove site' }));

    await waitFor(() =>
      expect(connLib.setSiteAgents).toHaveBeenCalledWith(
        'all.example.com',
        [],
        expect.arrayContaining(['a1', 'a2']),
      ),
    );
    expect(connLib.setSiteAgents).toHaveBeenCalledTimes(1);
  });

  it('after a site is removed, focus lands on Add a site', async () => {
    render(<AllowedSitesPanel />);
    const oneRow = await findRow('one.example.com');
    vi.mocked(connLib.listAllAllowedSites).mockResolvedValue([
      { host: 'all.example.com', agentId: 'a1', grantedAt: 't' },
      { host: 'all.example.com', agentId: 'a2', grantedAt: 't' },
    ]);
    fireEvent.click(within(oneRow).getByRole('button', { name: 'Remove' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove one.example.com?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove site' }));
    await waitFor(() => expect(queryRow('one.example.com')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add a site' })));
  });

  it('Cancel on the remove dialog revokes nothing', async () => {
    render(<AllowedSitesPanel />);
    const allRow = await findRow('all.example.com');
    fireEvent.click(within(allRow).getByRole('button', { name: 'Remove' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove all.example.com?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(connLib.setSiteAgents).not.toHaveBeenCalled();
  });

  it('disables Add when the user has no agents', async () => {
    vi.spyOn(agentsLib, 'listChatAgents').mockResolvedValue([]);
    vi.spyOn(connLib, 'listAllAllowedSites').mockResolvedValue([]);
    render(<AllowedSitesPanel />);
    await screen.findByText('No allowed sites yet');
    expect(screen.getByText('Add one above.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a site' })).toBeDisabled();
  });

  describe('the site dialog (S6b-1)', () => {
    it('Add stays disabled until a host and an agent are chosen', async () => {
      render(<AllowedSitesPanel />);
      fireEvent.click(await screen.findByRole('button', { name: 'Add a site' }));
      const dialog = await screen.findByRole('dialog', { name: 'Add a site' });
      const add = within(dialog).getByRole('button', { name: 'Add' });
      // Every agent is picked by default; the host is not.
      expect(add).toBeDisabled();
      fireEvent.change(within(dialog).getByLabelText('Site'), { target: { value: '   ' } });
      expect(add).toBeDisabled();
      fireEvent.change(within(dialog).getByLabelText('Site'), { target: { value: 'new.example.com' } });
      expect(add).toBeEnabled();
      fireEvent.click(within(dialog).getByRole('checkbox', { name: 'All agents' }));
      expect(add).toBeDisabled();
      fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Code' }));
      expect(add).toBeEnabled();
      fireEvent.click(add);
      await waitFor(() => expect(connLib.setSiteAgents).toHaveBeenCalledWith('new.example.com', ['a2'], []));
    });

    it('a server rejection shows in the dialog', async () => {
      vi.spyOn(connLib, 'setSiteAgents').mockRejectedValue(new Error('That host is not allowed.'));
      render(<AllowedSitesPanel />);
      fireEvent.click(await screen.findByRole('button', { name: 'Add a site' }));
      const dialog = await screen.findByRole('dialog', { name: 'Add a site' });
      fireEvent.change(within(dialog).getByLabelText('Site'), { target: { value: 'bad host' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('That host is not allowed.');
      // It stays open with what was typed, and nothing is re-read.
      expect(within(dialog).getByLabelText('Site')).toHaveValue('bad host');
      expect(connLib.listAllAllowedSites).toHaveBeenCalledTimes(1);
    });

    it('Edit opens with that host\'s agents', async () => {
      render(<AllowedSitesPanel />);
      fireEvent.click(within(await findRow('one.example.com')).getByRole('button', { name: 'Edit' }));
      const dialog = await screen.findByRole('dialog', { name: 'Edit agents for one.example.com' });
      expect(within(dialog).getByRole('checkbox', { name: 'Research' })).toBeChecked();
      expect(within(dialog).getByRole('checkbox', { name: 'Code' })).not.toBeChecked();
      expect(within(dialog).getByRole('checkbox', { name: 'All agents' })).not.toBeChecked();
      // Edit has no host field: the host is fixed.
      expect(within(dialog).queryByLabelText('Site')).toBeNull();
      expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      fireEvent.click(within(getRow('all.example.com')).getByRole('button', { name: 'Edit' }));
      const second = await screen.findByRole('dialog', { name: 'Edit agents for all.example.com' });
      expect(within(second).getByRole('checkbox', { name: 'All agents' })).toBeChecked();
    });
  });

  describe('team agents are not managed here', () => {
    const WITH_TEAM = [
      ...AGENTS,
      { agentId: 't1', displayName: 'Team Bot', visibility: 'team' as const },
    ];

    it("lists personal agents' sites only; a team agent's rows and badge never show", async () => {
      vi.spyOn(agentsLib, 'listChatAgents').mockResolvedValue(WITH_TEAM);
      vi.spyOn(connLib, 'listAllAllowedSites').mockResolvedValue([
        { host: 'all.example.com', agentId: 'a1', grantedAt: 't' },
        { host: 'all.example.com', agentId: 'a2', grantedAt: 't' },
        { host: 'all.example.com', agentId: 't1', grantedAt: 't' },
        { host: 'teamonly.example.com', agentId: 't1', grantedAt: 't' },
      ]);
      render(<AllowedSitesPanel />);
      const allRow = await findRow('all.example.com');
      // Still "All agents": every PERSONAL agent has it; the team agent is not counted.
      expect(within(allRow).getByText('All agents')).toBeInTheDocument();
      expect(screen.queryByText('Team Bot')).toBeNull();
      expect(queryRow('teamonly.example.com')).toBeNull();
      expect(
        screen.getByText(/A team agent’s sites are in that agent’s settings, under Connectors\./),
      ).toBeInTheDocument();
    });

    it('removing a host only touches the personal agents that hold it', async () => {
      vi.spyOn(agentsLib, 'listChatAgents').mockResolvedValue(WITH_TEAM);
      vi.spyOn(connLib, 'listAllAllowedSites').mockResolvedValue([
        { host: 'all.example.com', agentId: 'a1', grantedAt: 't' },
        { host: 'all.example.com', agentId: 't1', grantedAt: 't' },
      ]);
      render(<AllowedSitesPanel />);
      const row = await findRow('all.example.com');
      fireEvent.click(within(row).getByRole('button', { name: 'Remove' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Remove site' }));
      await waitFor(() =>
        expect(connLib.setSiteAgents).toHaveBeenCalledWith('all.example.com', [], ['a1']),
      );
    });

    it('Add a site offers personal agents only, and "All agents" means all of them', async () => {
      vi.spyOn(agentsLib, 'listChatAgents').mockResolvedValue(WITH_TEAM);
      render(<AllowedSitesPanel />);
      fireEvent.click(await screen.findByRole('button', { name: 'Add a site' }));
      fireEvent.change(await screen.findByLabelText('Site'), {
        target: { value: 'new.example.com' },
      });
      expect(screen.queryByRole('checkbox', { name: 'Team Bot' })).toBeNull();
      expect(screen.getByRole('checkbox', { name: 'Research' })).toBeTruthy();
      expect(
        screen.getByText(/Choose which of your personal agents may reach this site\./),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      await waitFor(() =>
        expect(connLib.setSiteAgents).toHaveBeenCalledWith('new.example.com', ['a1', 'a2'], []),
      );
    });

    it('while a new site saves, Add keeps its name and says it is busy, and Cancel waits', async () => {
      vi.spyOn(agentsLib, 'listChatAgents').mockResolvedValue(WITH_TEAM);
      let finish!: () => void;
      vi.spyOn(connLib, 'setSiteAgents').mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
      render(<AllowedSitesPanel />);
      fireEvent.click(await screen.findByRole('button', { name: 'Add a site' }));
      fireEvent.change(await screen.findByLabelText('Site'), { target: { value: 'new.example.com' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Add' })).toHaveAttribute('aria-busy', 'true'));
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
      finish();
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Add' })).toBeNull());
    });

    it('when the only agents are team agents, says where their sites are; Add is disabled', async () => {
      vi.spyOn(agentsLib, 'listChatAgents').mockResolvedValue([WITH_TEAM[2]!]);
      // The team agent has a site. It is still not this panel's to show.
      vi.spyOn(connLib, 'listAllAllowedSites').mockResolvedValue([
        { host: 'teamonly.example.com', agentId: 't1', grantedAt: 't' },
      ]);
      render(<AllowedSitesPanel />);
      // Not "add one above": there is nothing here to add one to.
      await screen.findByText('Your agents are all team agents');
      expect(screen.getByText('Their sites are in each agent’s settings, under Connectors.')).toBeInTheDocument();
      expect(screen.queryByText('No allowed sites yet')).toBeNull();
      expect(queryRow('teamonly.example.com')).toBeNull();
      expect(screen.getByRole('button', { name: 'Add a site' })).toBeDisabled();
    });

    it('when the agent list fails, the panel says so instead of showing an empty list', async () => {
      vi.spyOn(agentsLib, 'listChatAgents').mockRejectedValue(new Error('nope'));
      render(<AllowedSitesPanel />);
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      expect(queryRow('all.example.com')).toBeNull();
      expect(screen.queryByText('No allowed sites yet')).toBeNull();
      expect(screen.getByRole('button', { name: 'Add a site' })).toBeDisabled();
    });

    it('Try again re-reads both lists, and the list appears once they come back', async () => {
      const agents = vi
        .spyOn(agentsLib, 'listChatAgents')
        .mockRejectedValueOnce(new Error('nope'))
        .mockResolvedValue([WITH_TEAM[0]!]);
      const sites = vi
        .spyOn(connLib, 'listAllAllowedSites')
        .mockRejectedValueOnce(new Error('nope'))
        .mockResolvedValue([{ host: 'back.example.com', agentId: WITH_TEAM[0]!.agentId, grantedAt: 't' }]);
      render(<AllowedSitesPanel />);
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      // A failed read is not an empty list.
      expect(screen.queryByText('No allowed sites yet')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await findRow('back.example.com')).toBeInTheDocument();
      expect(agents).toHaveBeenCalledTimes(2);
      expect(sites).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });
});
