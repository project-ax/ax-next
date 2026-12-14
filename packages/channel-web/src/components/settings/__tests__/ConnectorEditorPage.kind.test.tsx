import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import * as oauthLib from '@/lib/connectors-oauth';
import { holdListing, forgetListing } from '@/lib/connector-setup-handoff';
import { directoryEntry } from '@/lib/__tests__/directory-fixtures';
import { openSettingsPage, SettingsAt } from './connector-pages';

// S6b-3c: which editor a new connector's page opens. "New connector" asked what kind (TASK-1239) and its answer is the
// address; "Set it up" from a request or a listing decides by what it carries.
describe('ConnectorEditorPage kind (TASK-1239)', () => {
  // The remote form reads AX's OAuth client details on mount; keep it offline.
  beforeEach(() => {
    vi.spyOn(oauthLib, 'getOAuthClientMetadata').mockRejectedValue(new Error('offline'));
    forgetListing();
  });
  afterEach(() => vi.restoreAllMocks());

  it('…/connectors/new opens the remote MCP form', () => {
    openSettingsPage({ kind: 'connector-new', form: 'remote' });
    expect(screen.getByLabelText('Server URL')).toBeInTheDocument();
    expect(screen.queryByLabelText(/paste a docker-compose/i)).toBeNull();
  });

  it('…/connectors/new/general opens the general editor blank, on Direct API, with the compose paste', async () => {
    openSettingsPage({ kind: 'connector-new', form: 'general' });
    expect(await screen.findByRole('heading', { level: 1, name: 'New connector' })).toBeInTheDocument();
    const page = screen.getByRole('main');
    expect(within(page).getByRole('radio', { name: /direct api/i })).toBeChecked();
    expect(within(page).queryByLabelText(/^url$/i)).toBeNull();
    expect(within(page).getByLabelText(/service name/i)).toHaveValue('');
    expect(within(page).getByLabelText(/paste a docker-compose/i)).toBeInTheDocument();
  });

  it('a listing opens the remote form, filled in from it', () => {
    holdListing(directoryEntry());
    openSettingsPage({ kind: 'connector-listing' });
    expect(screen.getByLabelText('Server URL')).toHaveValue('https://mcp.linear.app/mcp');
    expect(screen.queryByLabelText(/paste a docker-compose/i)).toBeNull();
  });

  it('keeps what the admin typed when the parent re-renders', async () => {
    const route = { kind: 'connector-new', form: 'general' } as const;
    const { rerender } = openSettingsPage(route);
    fireEvent.change(await screen.findByLabelText(/service name/i), { target: { value: 'Dev stack' } });
    rerender(<SettingsAt route={route} />);
    expect(screen.getByLabelText(/service name/i)).toHaveValue('Dev stack');
  });
});
