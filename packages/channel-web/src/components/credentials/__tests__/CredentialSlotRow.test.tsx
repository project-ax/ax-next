import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { List } from '@project-ax/ui';
import { CredentialSlotRow } from '../CredentialSlotRow';

describe('CredentialSlotRow', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/credentials')) {
        // Status pill query — empty list = "Not set"
        return new Response(JSON.stringify({ credentials: [] }), {
          status: 200,
        });
      }
      return new Response(null, { status: 204 });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('preserves non-routine key entry while the admin status list is pending', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(() => new Promise<Response>(() => {}));
    render(<CredentialSlotRow destination={{ kind: 'provider', provider: 'openrouter' }} slot={{ label: 'OPENROUTER_API_KEY', kind: 'api-key' }} scope={{ scope: 'global', ownerId: null }} />);
    expect(screen.getByRole('button', { name: 'Add key' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Add key' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('renders a humanized slot label and an Add key button when not set', async () => {
    render(
      <CredentialSlotRow
        destination={{
          kind: 'skill-slot',
          skillId: 'linear-tracker',
          slot: 'LINEAR_TOKEN',
        }}
        slot={{ label: 'LINEAR_TOKEN', kind: 'api-key' }}
        scope={{ scope: 'agent', ownerId: 'agt-1' }}
      />,
    );
    expect(await screen.findByText('Linear token')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: /add key/i }),
    ).toBeInTheDocument();
  });

  it('the key dialog opens from the row and from "Add key"/"Replace key"', async () => {
    const openrouter = {
      destination: { kind: 'provider', provider: 'openrouter' },
      slot: { label: 'OPENROUTER_API_KEY', kind: 'api-key' },
      scope: { scope: 'global', ownerId: null },
    } as const;
    // A row with a display name: the row itself opens it.
    const first = render(<List label="Providers"><CredentialSlotRow {...openrouter} displayName="OpenRouter" /></List>);
    fireEvent.click(await screen.findByRole('button', { name: 'OpenRouter' }));
    expect(await screen.findByRole('dialog', { name: 'Add your OpenRouter API key' })).toBeInTheDocument();
    first.unmount();

    // Without one, the trailing "Add key" opens it.
    const second = render(<CredentialSlotRow {...openrouter} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add key' }));
    expect(await screen.findByRole('dialog', { name: 'Add your OpenRouter API key' })).toBeInTheDocument();
    second.unmount();

    // With a key saved, it is "Replace key", and the dialog is "Replace your …".
    vi.mocked(globalThis.fetch).mockImplementation(async () =>
      new Response(JSON.stringify({ credentials: [{ scope: 'global', ownerId: null, ref: 'provider:openrouter', kind: 'api-key', createdAt: '' }] }), { status: 200 }),
    );
    render(<CredentialSlotRow {...openrouter} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Replace key' }));
    expect(await screen.findByRole('dialog', { name: 'Replace your OpenRouter API key' })).toBeInTheDocument();
  });

  it('Cancel and Escape close it, and focus returns to the opener', async () => {
    render(
      <CredentialSlotRow
        destination={{ kind: 'provider', provider: 'openrouter' }}
        slot={{ label: 'OPENROUTER_API_KEY', kind: 'api-key' }}
        scope={{ scope: 'global', ownerId: null }}
      />,
    );
    const opener = await screen.findByRole('button', { name: 'Add key' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());

    fireEvent.click(opener);
    // Each opening starts empty.
    const again = await screen.findByRole('dialog');
    expect(within(again).getByLabelText('API key')).toHaveValue('');
    fireEvent.keyDown(within(again).getByLabelText('API key'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('a save failure shows in the dialog and keeps the typed key out of the DOM text', async () => {
    const typed = 'sk-or-very-secret-123';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      if (String(input).includes('/credentials'))
        return new Response(JSON.stringify({ credentials: [] }), { status: 200 });
      // A refusal that echoes the key back: only a known reason is ever shown.
      return new Response(JSON.stringify({ error: `Bad key ${typed}` }), { status: 422 });
    });
    const onSaved = vi.fn();
    render(
      <CredentialSlotRow
        destination={{ kind: 'provider', provider: 'openrouter' }}
        slot={{ label: 'OPENROUTER_API_KEY', kind: 'api-key' }}
        scope={{ scope: 'global', ownerId: null }}
        onSaved={onSaved}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add key' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('API key'), { target: { value: typed } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('We could not confirm this key. Check it and try again.');
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(document.body.textContent).not.toContain(typed);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('labels opaque routine destinations from an authorized lookup and sends its revision', async () => {
    const fetch = vi.mocked(globalThis.fetch);
    fetch.mockImplementation(async (input) => {
      if (String(input).includes('/settings/routines/'))
        return new Response(
          JSON.stringify({
            routine: {
              name: 'Daily digest',
              revision: 'rev7',
              permissions: { manageSecret: true },
            },
          }),
          { status: 200 },
        );
      if (String(input).includes('/settings/destinations/routine-hmac/credential'))
        return new Response(JSON.stringify({ configured: false }), {
          status: 200,
        });
      return new Response(null, { status: 204 });
    });
    render(
      <CredentialSlotRow
        destination={{
          kind: 'routine-hmac',
          agentId: 'a',
          routineId: 'rtn_opaque',
        }}
        slot={{ label: 'HMAC secret', kind: 'api-key' }}
        scope={{ scope: 'agent', ownerId: 'a' }}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /add key/i })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: /add key/i }));
    expect((await screen.findByRole('dialog')).textContent).toContain(
      'the Daily digest routine',
    );
    expect(screen.getByRole('dialog').textContent).not.toContain('rtn_opaque');
    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) =>
            String(url).includes('/destinations/routine-hmac/') &&
            String(init?.body).includes('rev7'),
        ),
      ).toBe(true),
    );
  });

  /**
   * A browser walk opened the OpenRouter key sheet and read:
   *
   *     Add your OpenRouter API key
   *     Used by OpenRouter.
   *
   * For a `provider` (and `account`) destination `humanDestination` returns the
   * bare service name, and `humanizeSlotLabel` has already folded that same name
   * into the title — so the description repeats the line above it and tells the
   * reader nothing, at the moment they are deciding whether to hand over a
   * secret.
   */
  it('drops the "Used by" line when the title already names the service', async () => {
    render(
      <CredentialSlotRow
        destination={{ kind: 'provider', provider: 'openrouter' }}
        slot={{ label: 'OPENROUTER_API_KEY', kind: 'api-key' }}
        scope={{ scope: 'global', ownerId: null }}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /add key/i }));
    const dialog = await screen.findByRole('dialog');

    expect(dialog.textContent).toContain('OpenRouter API key');
    expect(dialog.textContent).not.toContain('Used by');
  });

  /**
   * The counterpart, so the fix above cannot become "never show it". For a
   * skill the description adds a noun the title does not have — "the Linear
   * SKILL" — which is the disambiguation it was written for.
   */
  it('keeps the "Used by" line when it names something the title does not', async () => {
    render(
      <CredentialSlotRow
        destination={{
          kind: 'skill-slot',
          skillId: 'linear-tracker',
          slot: 'LINEAR_TOKEN',
        }}
        slot={{ label: 'LINEAR_TOKEN', kind: 'api-key' }}
        scope={{ scope: 'agent', ownerId: 'agt-1' }}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /add key/i }));
    const dialog = await screen.findByRole('dialog');

    expect(dialog.textContent).toContain('Used by the Linear tracker skill.');
  });
});

describe('CredentialSlotRow as a list row', () => {
  afterEach(() => vi.restoreAllMocks());

  it('a key row with no display name is a one-row list: label, status in the row, Add key beside it', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(JSON.stringify({ credentials: [] }), { status: 200 }),
    );
    render(
      <CredentialSlotRow
        destination={{ kind: 'provider', provider: 'openrouter' }}
        slot={{ label: 'OPENROUTER_API_KEY', kind: 'api-key' }}
        scope={{ scope: 'global', ownerId: null }}
      />,
    );
    const list = await screen.findByRole('list');
    const row = within(list).getByRole('listitem');
    await waitFor(() => expect(row).toHaveTextContent('Not set'));
    expect(within(row).getByRole('button', { name: 'Add key' })).toBeEnabled();
  });
});
