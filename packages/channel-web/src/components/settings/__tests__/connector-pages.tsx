/**
 * The connector editor pages in tests (S6b-3c). Not a test file (vitest runs `*.test.{ts,tsx}` only).
 *
 * - `openSettingsPage(route)` mounts Settings as the app does (the routed shell, history, the leave guard's question)
 *   at the route's own address, the way a pasted link arrives: nothing behind it, so back pushes the fallback.
 * - `renderGeneralForm(props)` mounts the general editor on its own, with the leave guard's question, at a connector
 *   address. Its suites test the form, and some load a connector with an MCP server, which the router would give to
 *   the remote form instead.
 * - `stubConnectorsList()` answers the reads the Connectors list makes when a page leaves for it.
 */
import { render, type RenderResult } from '@testing-library/react';
import { vi } from 'vitest';
import { RoutedAdminShell } from '@/components/admin/__tests__/routed-admin-shell';
import { UserProvider } from '@/lib/user-context';
import { LeaveGuardHost } from '@/lib/leave-guard';
import { settingsRoutePath, type SettingsRoute } from '@/lib/settings-route';
import * as connectorsLib from '@/lib/connectors';
import * as directoryLib from '@/lib/connector-directory';
import { directoryPage } from '@/lib/__tests__/directory-fixtures';
import { GeneralConnectorForm } from '../GeneralConnectorForm';
import type { ConnectorFormProps } from '../ConnectorEditorPage';

export const LIST_PATH = '/workspace/settings/connectors';
export const DIRECTORY_PATH = '/workspace/settings/connectors/directory';
export const NEW_GENERAL_PATH = '/workspace/settings/connectors/new/general';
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

export function stubConnectorsList(connectors: connectorsLib.ConnectorSummary[] = []) {
  vi.spyOn(connectorsLib, 'listConnectors').mockResolvedValue(connectors);
  vi.spyOn(connectorsLib, 'listAuthoredProposals').mockResolvedValue([]);
  vi.spyOn(directoryLib, 'searchDirectory').mockResolvedValue(directoryPage());
}
