/**
 * AppGrantEditor on the package FormDialog: what Save needs, one request for
 * two presses, a stale answer, the Allow-only rule, and focus return. The wire
 * client and the two connector hooks are stubbed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import type { AppGrant, AppLink } from '@ax/apps-bridge-contract';
import type { AgentConnectorTool } from '@/lib/workspace-types';
import { AppGrantEditor, type AppGrantEditorTarget } from '../AppGrantEditor';

const api = vi.hoisted(() => ({ saveGrant: vi.fn() }));
vi.mock('@/lib/agent-apps', async (original) => ({
  ...(await original<typeof import('@/lib/agent-apps')>()),
  ...api,
}));

const hooks = vi.hoisted(() => ({ tools: [] as AgentConnectorTool[] }));
vi.mock('@/lib/agent-connectors', () => ({
  useAgentConnectors: () => ({
    connectors: [
      { id: 'linear', name: 'Linear' },
      { id: 'github', name: 'GitHub' },
    ],
    status: 'ok',
    manageable: true,
    refresh: vi.fn(),
  }),
}));
vi.mock('@/lib/agent-connector-tools', async (original) => ({
  ...(await original<typeof import('@/lib/agent-connector-tools')>()),
  useConnectorTools: (_a: string, connectorId: string) => ({
    data: {
      connector: { id: connectorId, name: connectorId, access: 'personal' },
      status: 'ok',
      checkedAt: null,
      possiblyIncomplete: false,
      tools: hooks.tools,
    },
    status: 'ok',
    pending: new Set(),
    setVerdict: vi.fn(),
    reload: vi.fn(),
  }),
}));

const NS = 'c0123456789';
const key = (name: string) => `mcp.${NS}.${name}`;
const tool = (name: string, verdict: AgentConnectorTool['verdict']): AgentConnectorTool => ({
  toolKey: key(name),
  title: name,
  description: `What ${name} does`,
  readOnly: null,
  outward: null,
  verdict,
  ceiling: 'allow',
});
const GRANT: AppGrant = {
  connectorId: 'linear',
  connectorName: 'Linear',
  mode: 'builder',
  tools: [{ toolKey: key('search_issues'), name: 'search_issues' }],
};
const LINK: AppLink = { appId: 'app_1', appName: 'Sprint board', createdAt: '2026-11-21T10:00:00.000Z', grants: [GRANT] };

function Harness({ grant, onSaved, onStale }: { grant: AppGrant | null; onSaved: () => void; onStale: () => void }) {
  const [target, setTarget] = useState<AppGrantEditorTarget | null>(null);
  return (
    <>
      <button onClick={() => setTarget({ link: LINK, grant })}>Edit row</button>
      <AppGrantEditor agentId="a1" target={target} onClose={() => setTarget(null)} onSaved={onSaved} onStale={onStale} />
    </>
  );
}

async function open(grant: AppGrant | null, onSaved = vi.fn(), onStale = vi.fn()) {
  render(<Harness grant={grant} onSaved={onSaved} onStale={onStale} />);
  const opener = screen.getByRole('button', { name: 'Edit row' });
  opener.focus();
  fireEvent.click(opener);
  return { dialog: await screen.findByRole('dialog'), onSaved, onStale };
}

beforeEach(() => {
  api.saveGrant.mockReset();
  hooks.tools = [tool('search_issues', 'allow'), tool('create_issue', 'hold'), tool('delete_issue', 'deny')];
});

describe('AppGrantEditor', () => {
  it('Save is disabled until a connector and a tool are picked', async () => {
    const { dialog } = await open(null);
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Connector' }), { target: { value: 'github' } });
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'search_issues' }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled());
  });

  it('one request for two presses, then the dialog closes and the page reads again', async () => {
    let finish: () => void = () => {};
    api.saveGrant.mockReturnValue(new Promise<void>((r) => (finish = r)));
    const { dialog, onSaved } = await open(GRANT);
    const save = within(dialog).getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(api.saveGrant).toHaveBeenCalledTimes(1));
    expect(onSaved).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.saveGrant).toHaveBeenCalledTimes(1);
  });

  it('a stale answer reads the page again and shows agentAppsErrorCopy in the dialog', async () => {
    const { agentAppsErrorCopy, AgentAppsError } = await import('@/lib/agent-apps');
    const err = new AgentAppsError(404, 'not-linked');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    api.saveGrant.mockRejectedValue(err);
    const { dialog, onStale, onSaved } = await open(GRANT);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toBeTruthy());
    expect(within(dialog).getByRole('alert').textContent).toContain(agentAppsErrorCopy(err) as string);
    expect(onStale).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it("a non-Allow tool can't be newly ticked, and its why line describes it", async () => {
    const { dialog } = await open(GRANT);
    const asks = within(dialog).getByRole('checkbox', { name: 'create_issue' });
    expect(asks).toBeDisabled();
    fireEvent.click(asks);
    expect(asks).not.toBeChecked();
    expect(asks).toHaveAccessibleDescription(expect.stringContaining("Asks first, so apps can't use it."));
  });

  it("a granted tool no longer offered says Saving removes it and isn't sent", async () => {
    api.saveGrant.mockResolvedValue(undefined);
    const stale: AppGrant = { ...GRANT, tools: [...GRANT.tools, { toolKey: key('old_tool'), name: 'old_tool' }] };
    const { dialog } = await open(stale);
    expect(within(dialog).getByText('No longer offered. Saving removes it.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveGrant).toHaveBeenCalledWith('a1', {
        appId: 'app_1',
        connectorId: 'linear',
        mode: 'builder',
        toolKeys: [key('search_issues')],
      }),
    );
  });

  it("Cancel closes and returns focus to the row's Edit", async () => {
    const { dialog } = await open(GRANT);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit row' })));
  });
});
