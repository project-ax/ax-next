import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CredentialSlotRow } from '../CredentialSlotRow';
import { REQUEST_TIMEOUT_MS } from '@/lib/http';

const row = (routineId = 'first') => <CredentialSlotRow
  destination={{ kind: 'routine-hmac', agentId: 'agent', routineId }}
  slot={{ label: 'Webhook HMAC secret', kind: 'api-key' }}
  scope={{ scope: 'agent', ownerId: 'agent' }}
/>;
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function directory() { return response({ routine: { name: 'Daily digest', revision: 'rev7', permissions: { manageSecret: true } } }); }
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}

describe('own routine signing-secret controls', () => {
  beforeEach(() => { vi.spyOn(globalThis, 'fetch'); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('leaves Checking after a stalled status deadline and can retry', async () => {
    vi.useFakeTimers();
    let available = false;
    vi.mocked(globalThis.fetch).mockImplementation(async input => {
      if (String(input).includes('/settings/routines/')) return directory();
      return available ? response({ configured: true }) : new Promise<Response>(() => {});
    });
    render(row());
    await act(async () => { await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1); });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not check the signing secret.');
    expect(screen.queryByText('Checking…')).not.toBeInTheDocument();
    expect(screen.queryByText('Not set')).not.toBeInTheDocument();
    vi.useRealTimers();
    available = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('after Remove, focus is back on the opener even while the status is still being re-read', async () => {
    let configured = true;
    let hold = false;
    let release: () => void = () => {};
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/settings/routines/')) return directory();
      if (url.includes('/settings/destinations/routine-hmac/credential')) {
        if (init?.method === 'DELETE') { configured = false; hold = true; return new Response(null, { status: 204 }); }
        if (hold) await new Promise<void>(r => { release = r; });
        return response({ configured });
      }
      return response({ error: 'forbidden' }, 403);
    });
    render(row());
    const opener = await screen.findByRole('button', { name: 'Replace key' });
    opener.focus(); // a real click focuses its button; fireEvent doesn't
    fireEvent.click(opener);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove key' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Remove this key?' })).getByRole('button', { name: 'Remove key' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
    // The re-read is parked; wait for it to have started before letting it answer.
    await waitFor(() => expect(screen.getByText('Checking…')).toBeInTheDocument());
    await act(async () => { release(); });
    expect(await screen.findByText('Not set')).toBeInTheDocument();
  });

  it('after Save, focus is back on the opener even while the status is still being re-read', async () => {
    let configured = false;
    let hold = false;
    let release: () => void = () => {};
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/settings/routines/')) return directory();
      if (url.includes('/settings/destinations/routine-hmac/credential')) {
        if (init?.method === 'POST') { configured = true; hold = true; return new Response(null, { status: 204 }); }
        if (hold) await new Promise<void>(r => { release = r; });
        return response({ configured });
      }
      return response({ error: 'forbidden' }, 403);
    });
    render(row());
    const opener = await screen.findByRole('button', { name: 'Add key' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('API key'), { target: { value: 'whsec_test' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
    // The re-read is parked; wait for it to have started before letting it answer.
    await waitFor(() => expect(screen.getByText('Checking…')).toBeInTheDocument());
    await act(async () => { release(); });
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('loads configured state without the global list and removes an existing key', async () => {
    let configured = true;
    const fetch = vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/settings/routines/')) return directory();
      if (url.includes('/settings/destinations/routine-hmac/credential')) {
        if (init?.method === 'DELETE') { configured = false; return new Response(null, { status: 204 }); }
        return response({ configured });
      }
      return response({ error: 'forbidden' }, 403);
    });
    render(row());
    const opener = await screen.findByRole('button', { name: 'Replace key' });
    opener.focus(); // a real click focuses its button; fireEvent doesn't
    fireEvent.click(opener);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove key' }));
    // Asks first; the confirm button of the same name does the removal.
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Remove this key?' })).getByRole('button', { name: 'Remove key' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // The re-read must not disable the opener, or the restore has nothing to land on and focus falls to <body>.
    expect(await screen.findByText('Not set')).toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/admin/credentials'))).toBe(false);
    const deletion = fetch.mock.calls.find(([, init]) => init?.method === 'DELETE');
    expect(JSON.parse(String(deletion?.[1]?.body))).toMatchObject({ expectedRevision: 'rev7', destination: { routineId: 'first' } });
  });

  it('saves with the authoritative revision then refreshes configured state', async () => {
    let configured = false;
    const fetch = vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/settings/routines/')) return directory();
      if (url.includes('/settings/destinations/routine-hmac/credential')) {
        if (init?.method === 'POST') { configured = true; return new Response(null, { status: 204 }); }
        return response({ configured });
      }
      return response({ error: 'forbidden' }, 403);
    });
    render(row());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add key' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Add key' }));
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    const write = fetch.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(String(write?.[0])).toBe('/settings/destinations/routine-hmac/credential');
    expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ expectedRevision: 'rev7' });
  });

  it('shows a retryable status error rather than a false unset state', async () => {
    let available = false;
    vi.mocked(globalThis.fetch).mockImplementation(async input => {
      if (String(input).includes('/settings/routines/')) return directory();
      return available ? response({ configured: true }) : response({ error: 'PRIVATE outage' }, 503);
    });
    render(row());
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not check the signing secret.');
    expect(screen.queryByText('Not set')).not.toBeInTheDocument();
    expect(screen.queryByText(/PRIVATE/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add key' })).toBeDisabled();
    available = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('ignores a late configured result from the previous task', async () => {
    const first = deferred();
    const fetch = vi.mocked(globalThis.fetch).mockImplementation(async input => {
      const url = String(input);
      if (url.includes('/settings/routines/')) return directory();
      if (url.includes('/settings/destinations/routine-hmac/credential')) return url.includes('routineId=first') ? first.promise : response({ configured: false });
      return response({ credentials: [] });
    });
    const view = render(row());
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).includes('routineId=first'))).toBe(true));
    view.rerender(row('second'));
    expect(await screen.findByText('Not set')).toBeInTheDocument();
    await act(async () => { first.resolve(response({ configured: true })); });
    expect(screen.getByText('Not set')).toBeInTheDocument();
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
  });

  it('keeps the saved state and draft when a write fails without exposing response details', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      if (String(input).includes('/settings/routines/')) return directory();
      if (init?.method === 'POST' || init?.method === 'DELETE') return response({ error: 'PRIVATE secret error' }, 503);
      return response({ configured: true });
    });
    render(row());
    fireEvent.click(await screen.findByRole('button', { name: 'Replace key' }));
    fireEvent.change(screen.getByLabelText('Replace API key'), { target: { value: 'keep this draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    expect(await screen.findByRole('alert')).not.toHaveTextContent('PRIVATE');
    expect(screen.getByLabelText('Replace API key')).toHaveValue('keep this draft');
    fireEvent.click(screen.getByRole('button', { name: 'Remove key' }));
    const confirm = await screen.findByRole('dialog', { name: 'Remove this key?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Remove key' }));
    // The failure is said inside the confirmation, without the response details.
    await waitFor(() => expect(within(confirm).getByRole('alert')).toBeInTheDocument());
    expect(within(confirm).getByRole('alert')).not.toHaveTextContent('PRIVATE');
    expect(within(confirm).getByRole('button', { name: 'Remove key' })).toBeEnabled();
    expect(screen.getByLabelText('Replace API key')).toHaveValue('keep this draft');
    expect(screen.getByText('Saved')).toBeInTheDocument();
  });

  it('does not close a new task draft when an old task save completes', async () => {
    const save = deferred();
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      if (String(input).includes('/settings/routines/')) return directory();
      if (init?.method === 'POST') return save.promise;
      return String(input).includes('/admin/credentials') ? response({ credentials: [] }) : response({ configured: false });
    });
    const view = render(row());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add key' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Add key' }));
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'old secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    view.rerender(row('second'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add key' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Add key' }));
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'new draft' } });
    await act(async () => { save.resolve(new Response(null, { status: 204 })); });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByLabelText('API key')).toHaveValue('new draft');
  });
});
