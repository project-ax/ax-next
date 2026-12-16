/**
 * The connector editor pages in tests (S6b-3c). Not a test file (vitest runs `*.test.{ts,tsx}` only).
 *
 * - `openSettingsPage(route)` mounts Settings as the app does (the routed shell, history, the leave guard's question)
 *   at the route's own address, the way a pasted link arrives: nothing behind it, so back pushes the fallback.
 * - `renderGeneralForm(props)` mounts the general editor on its own, with the leave guard's question, at a connector
 *   address. Its suites test the form, and some load a connector with an MCP server, which the router would give to
 *   the remote form instead.
 * - `openRemoteForm(target, prefill?)` opens the remote MCP server form on its page. An edit and a blank create open
 *   at their own addresses through the router (an edit reads the connector first). "Set it up" mounts the form with
 *   the prefill the router gives it (cut to what the form shows), so a suite can hand it any prefill.
 * - `stubConnectorsList()` answers the reads the Connectors list makes when a page leaves for it.
 */
import { render, screen, within, type RenderResult } from '@testing-library/react';
import { vi } from 'vitest';
import { RoutedAdminShell } from '@/components/admin/__tests__/routed-admin-shell';
import { UserProvider } from '@/lib/user-context';
import { LeaveGuardHost } from '@/lib/leave-guard';
import { settingsRoutePath, type SettingsRoute } from '@/lib/settings-route';
import * as connectorsLib from '@/lib/connectors';
import * as directoryLib from '@/lib/connector-directory';
import { directoryPage } from '@/lib/__tests__/directory-fixtures';
import { prefillForRemoteForm } from '@/lib/connector-request-prefill';
import { GeneralConnectorForm } from '../GeneralConnectorForm';
import { RemoteMcpConnectorForm } from '../RemoteMcpConnectorForm';
import type { ConnectorFormProps } from '../ConnectorEditorPage';

export const LIST_PATH = '/workspace/settings/connectors';
export const DIRECTORY_PATH = '/workspace/settings/connectors/directory';
export const NEW_GENERAL_PATH = '/workspace/settings/connectors/new/general';
export const NEW_REMOTE_PATH = '/workspace/settings/connectors/new';
export const editPath = (id: string) => `/workspace/settings/connectors/${encodeURIComponent(id)}/edit`;
export const DISCARD_TITLE = 'Discard unsaved changes?';

const ADMIN = { id: 'u1', email: 'a@local', name: 'Ada', role: 'admin' } as never;

export function openSettingsPage(route: SettingsRoute): RenderResult {
  window.history.replaceState(null, '', settingsRoutePath(route));
  return render(<SettingsAt route={route} />);
}

/** The element `openSettingsPage` renders, for a suite that re-renders it. */
export function SettingsAt({ route }: { route: SettingsRoute }) {
  return (
    <UserProvider value={ADMIN}>
      <RoutedAdminShell isAdmin onClose={() => {}} initialRoute={route} />
    </UserProvider>
  );
}

export function renderGeneralForm(props: Omit<ConnectorFormProps, 'fallback'> & { fallback?: string }): RenderResult {
  window.history.replaceState(
    null,
    '',
    props.isNew || props.connector === undefined ? NEW_GENERAL_PATH : editPath(props.connector.id),
  );
  return render(
    <>
      <GeneralConnectorForm fallback={LIST_PATH} {...props} />
      <LeaveGuardHost />
    </>,
  );
}

export function openRemoteForm(target: { id: string } | 'new', prefill?: connectorsLib.ConnectorPrefill): RenderResult {
  if (target !== 'new') return openSettingsPage({ kind: 'connector-edit', connectorId: target.id });
  if (prefill === undefined) return openSettingsPage({ kind: 'connector-new', form: 'remote' });
  window.history.replaceState(null, '', NEW_REMOTE_PATH);
  return render(
    <>
      <RemoteMcpConnectorForm isNew prefill={prefillForRemoteForm(prefill)} fallback={LIST_PATH} />
      <LeaveGuardHost />
    </>,
  );
}

export function stubConnectorsList(connectors: connectorsLib.ConnectorSummary[] = []) {
  vi.spyOn(connectorsLib, 'listConnectors').mockResolvedValue(connectors);
  vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([]);
  vi.spyOn(directoryLib, 'searchDirectory').mockResolvedValue(directoryPage());
}

/** The Connectors tab's Awaiting approval shelf: a package List with this name. */
export const REQUESTS_LIST = 'Requests awaiting approval';

/** A request's row on the Awaiting approval shelf, found by the name it shows (the row had a test id before S8-5). */
export async function requestRow(name: string): Promise<HTMLElement> {
  const shelf = await screen.findByRole('list', { name: REQUESTS_LIST });
  return within(shelf).getByText(name).closest('li') as HTMLElement;
}

/** That row, or null when the shelf or the row is gone. */
export function queryRequestRow(name: string): HTMLElement | null {
  const shelf = screen.queryByRole('list', { name: REQUESTS_LIST });
  return shelf === null ? null : (within(shelf).queryByText(name)?.closest('li') ?? null);
}
