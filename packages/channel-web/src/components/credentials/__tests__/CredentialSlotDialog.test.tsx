import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { CredentialSlotDialog, type CredentialSlotDialogProps } from '../CredentialSlotDialog';

function renderDialog(props: Partial<CredentialSlotDialogProps> & Pick<CredentialSlotDialogProps, 'destination' | 'slot' | 'scope' | 'current'>) {
  const onSaved = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <CredentialSlotDialog open onOpenChange={onOpenChange} label="Linear token" onSaved={onSaved} {...props} />,
  );
  return { onSaved, onOpenChange };
}

describe('CredentialSlotDialog', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('POSTs base64-encoded payload to the right route for skill-slot', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 204 }),
    );
    const { onSaved, onOpenChange } = renderDialog({
      destination: { kind: 'skill-slot', skillId: 'linear-tracker', slot: 'LINEAR_TOKEN' },
      slot: { label: 'LINEAR_TOKEN', kind: 'api-key' },
      scope: { scope: 'agent', ownerId: 'agt-1' },
      current: { set: false },
    });
    fireEvent.change(screen.getByLabelText(/api key/i), { target: { value: 'sk-test-123' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    // A save closes the dialog.
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(fetchMock).toHaveBeenCalledWith(
      '/admin/destinations/skill-slot/credential',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining(
          // base64('sk-test-123') === 'c2stdGVzdC0xMjM='
          '"payloadB64":"c2stdGVzdC0xMjM="',
        ),
      }),
    );
  });

  it('is a dialog named "Add your …" with the "Used by" line as its description, when there is one', () => {
    renderDialog({
      destination: { kind: 'skill-slot', skillId: 'linear-tracker', slot: 'LINEAR_TOKEN' },
      slot: { label: 'LINEAR_TOKEN', kind: 'api-key' },
      scope: { scope: 'agent', ownerId: 'agt-1' },
      current: { set: false },
      label: 'Linear token',
      usedBy: 'the Linear tracker skill',
    });
    const dialog = screen.getByRole('dialog', { name: 'Add your Linear token' });
    expect(dialog).toHaveAccessibleDescription('Used by the Linear tracker skill.');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('is named "Replace your …" when a key is saved, with no description when nothing uses it by name', () => {
    renderDialog({
      destination: { kind: 'provider', provider: 'openrouter' },
      slot: { label: 'OPENROUTER_API_KEY', kind: 'api-key' },
      scope: { scope: 'global', ownerId: null },
      current: { set: true },
      label: 'OpenRouter API key',
    });
    const dialog = screen.getByRole('dialog', { name: 'Replace your OpenRouter API key' });
    expect(dialog).not.toHaveAttribute('aria-describedby');
  });

  it('asks for the key in a secret field password managers leave alone, and Save keeps its name while it saves', async () => {
    let answer!: (r: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise<Response>((resolve) => (answer = resolve)));
    const { onSaved } = renderDialog({
      destination: { kind: 'provider', provider: 'anthropic' },
      slot: { label: 'ANTHROPIC_API_KEY', kind: 'api-key' },
      scope: { scope: 'user', ownerId: 'alice' },
      current: { set: false },
    });
    const field = screen.getByLabelText('API key');
    expect(field).toHaveAttribute('type', 'password');
    expect(field).toHaveAttribute('autocomplete', 'off');
    // autocomplete="off" alone doesn't stop 1Password, LastPass or Bitwarden offering to save it.
    expect(field).toHaveAttribute('data-1p-ignore');
    expect(field).toHaveAttribute('data-lpignore', 'true');
    expect(field).toHaveAttribute('data-bwignore');
    expect(field).toBeRequired();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(field, { target: { value: 'sk-test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-busy', 'true'));
    answer(new Response(null, { status: 204 }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'Save' })).not.toHaveAttribute('aria-busy');
  });

  it('the key field is disabled while saving', async () => {
    let answer!: (r: Response) => void;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise<Response>((resolve) => (answer = resolve)));
    const { onSaved } = renderDialog({
      destination: { kind: 'provider', provider: 'anthropic' },
      slot: { label: 'ANTHROPIC_API_KEY', kind: 'api-key' },
      scope: { scope: 'user', ownerId: 'alice' },
      current: { set: false },
    });
    const field = screen.getByLabelText('API key');
    fireEvent.change(field, { target: { value: 'sk-test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(field).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    // A second press while the save is out sends nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    answer(new Response(null, { status: 204 }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it('routes user-scope to /settings/destinations/...', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 204 }),
    );
    renderDialog({
      destination: { kind: 'provider', provider: 'anthropic' },
      slot: { label: 'ANTHROPIC_API_KEY', kind: 'api-key' },
      scope: { scope: 'user', ownerId: 'alice' },
      current: { set: false },
    });
    fireEvent.change(screen.getByLabelText(/api key/i), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0]![0]).toBe('/settings/destinations/provider/credential');
  });

  it('shows a clear "key is saved" cue + Replace when a key is set (no per-key Remove)', () => {
    renderDialog({
      destination: { kind: 'account', service: 'gdrive' },
      slot: { label: 'TOKEN', kind: 'api-key' },
      scope: { scope: 'user', ownerId: 'alice' },
      current: { set: true },
    });
    // The secret can't be shown, but the saved state must be unmistakable.
    expect(screen.getByText('A key is saved — enter a new one to replace it.')).toBeInTheDocument();
    // The action is "Replace" (not "Save"), and there is NO per-key Remove button.
    expect(screen.getByRole('button', { name: /^replace$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^save$/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /remove/i })).toBeNull();
  });

  it('shows no saved cue and a plain "Save" when empty', () => {
    renderDialog({
      destination: { kind: 'account', service: 'gdrive' },
      slot: { label: 'TOKEN', kind: 'api-key' },
      scope: { scope: 'user', ownerId: 'alice' },
      current: { set: false },
    });
    expect(screen.queryByText(/a key is saved/i)).toBeNull();
    expect(screen.getByRole('button', { name: /^save$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove/i })).toBeNull();
  });

  it('shows a rejected replacement reason, keeps the saved key cue, and allows retry', async () => {
    const message = 'OpenRouter rejected that key. Double-check you copied the whole thing from openrouter.ai/keys.';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: message }), { status: 422 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const { onSaved } = renderDialog({
      destination: { kind: 'provider', provider: 'openrouter' },
      slot: { label: 'OPENROUTER_API_KEY', kind: 'api-key' },
      scope: { scope: 'global', ownerId: null },
      current: { set: true },
    });
    fireEvent.change(screen.getByLabelText(/replace api key/i), { target: { value: 'invalid-key' } });
    fireEvent.click(screen.getByRole('button', { name: /^replace$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('dialog').textContent).not.toContain('invalid-key');
    expect(screen.getByText(/a key is saved/i)).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/replace api key/i), { target: { value: 'valid-key' } });
    fireEvent.click(screen.getByRole('button', { name: /^replace$/i }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(message)).toBeNull();
  });

  it('Remove key still asks first, and a removal closes the dialog and refreshes', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const { onSaved, onOpenChange } = renderDialog({
      destination: { kind: 'routine-hmac', agentId: 'a', routineId: 'r1' },
      slot: { label: 'Signing secret', kind: 'api-key' },
      scope: { scope: 'agent', ownerId: 'a' },
      current: { set: true },
      expectedRevision: 'rev7',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove key' }));
    const confirm = await screen.findByRole('dialog', { name: 'Remove this key?' });
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Remove key' }));
    // onSaved is the caller's refresh; the key dialog closes with it.
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
  });
});
