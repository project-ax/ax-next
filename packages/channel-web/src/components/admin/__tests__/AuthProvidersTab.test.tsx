import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react';
import { AuthProvidersTab } from '../AuthProvidersTab';
import type { AuthProviderEntry } from '@/lib/auth-providers';

// Mock the wire clients at the lib boundary — no network.
vi.mock('@/lib/auth-providers', () => ({
  listAuthProviders: vi.fn(),
  setAuthProviderEnabled: vi.fn(),
  deleteAuthProvider: vi.fn(),
}));
// AddProviderForm only renders in the add flow; stub it out.
vi.mock('../AddProviderForm', () => ({ AddProviderForm: () => null }));

import { listAuthProviders, deleteAuthProvider, setAuthProviderEnabled } from '@/lib/auth-providers';

/** Opens a row's actions menu (a package Menu opens on pointerdown) and picks an item. */
async function pickAction(method: string, item: string) {
  fireEvent.pointerDown(await screen.findByRole('button', { name: `Actions for ${method}` }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

/** A promise the test settles by hand, to hold a request in flight. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const mockList = vi.mocked(listAuthProviders);
const mockDelete = vi.mocked(deleteAuthProvider);

const PROVIDER: AuthProviderEntry = {
  kind: 'google',
  clientId: 'client-123.apps.googleusercontent.com',
  discoveryUrl: null,
  allowedDomains: null,
  enabled: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('AuthProvidersTab — styled delete confirm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockList.mockResolvedValue([PROVIDER]);
    mockDelete.mockResolvedValue(undefined);
  });

  it('does not use the OS confirm; clicking remove opens a styled dialog', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    render(<AuthProvidersTab />);

    await waitFor(() => {
      expect(screen.getByText('Google')).toBeTruthy();
    });

    await pickAction('Google', 'Remove Google');

    await waitFor(() => {
      expect(screen.getByText('Remove provider?')).toBeTruthy();
    });
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Google');
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('confirm path → calls deleteAuthProvider with the kind', async () => {
    render(<AuthProvidersTab />);
    await waitFor(() => {
      expect(screen.getByText('Google')).toBeTruthy();
    });

    await pickAction('Google', 'Remove Google');
    await waitFor(() => {
      expect(screen.getByText('Remove provider?')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith('google');
    });
  });

  // S5b Review Focus 3: the removed row took the control that opened the
  // confirmation with it, so focus parks on the page's primary action rather
  // than falling to <body>.
  it('after a confirmed removal, focus lands on Add provider', async () => {
    mockList.mockResolvedValueOnce([PROVIDER]).mockResolvedValueOnce([]);
    render(<AuthProvidersTab />);
    await pickAction('Google', 'Remove Google');
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add provider' })));
  });

  it('cancel path → dialog closes and deleteAuthProvider is NOT called', async () => {
    render(<AuthProvidersTab />);
    await waitFor(() => {
      expect(screen.getByText('Google')).toBeTruthy();
    });

    await pickAction('Google', 'Remove Google');
    await waitFor(() => {
      expect(screen.getByText('Remove provider?')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(screen.queryByText('Remove provider?')).toBeNull();
    });
    expect(mockDelete).not.toHaveBeenCalled();
  });
});

describe('AuthProvidersTab — sign-in methods list', () => {
  const GITHUB: AuthProviderEntry = { ...PROVIDER, kind: 'github', clientId: 'gh-1' };
  const mockSet = vi.mocked(setAuthProviderEnabled);

  beforeEach(() => {
    vi.clearAllMocks();
    mockList.mockResolvedValue([PROVIDER, GITHUB]);
    mockSet.mockResolvedValue(undefined);
    mockDelete.mockResolvedValue(undefined);
  });

  it('is one named list with a row per method, each with a switch and an actions menu', async () => {
    render(<AuthProvidersTab />);
    const list = await screen.findByRole('list', { name: 'Sign-in methods' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByRole('switch', { name: 'Disable Google' })).toBeInTheDocument();
    expect(within(rows[0]!).getByRole('button', { name: 'Actions for Google' })).toBeInTheDocument();
  });

  it('each method shows "Client ID: …" under its name; nothing opens from the row', async () => {
    render(<AuthProvidersTab />);
    const list = await screen.findByRole('list', { name: 'Sign-in methods' });
    const [google, github] = within(list).getAllByRole('listitem');
    expect(within(google!).getByText('Client ID: client-123.apps.googleusercontent.com')).toBeInTheDocument();
    expect(within(github!).getByText('Client ID: gh-1')).toBeInTheDocument();
    // The whole ID can be read on a phone (S6-walk): it wraps, and nothing clamps it to two lines as a row
    // description is.
    const id = within(google!).getByText('Client ID: client-123.apps.googleusercontent.com');
    expect(id.closest('[data-part="description"]')).toBeNull();
    expect(id.closest('[class*="line-clamp"]')).toBeNull();
    expect(id.className).toMatch(/ax-break-words/);
    // The name is text, not a button that opens a sheet.
    expect(within(google!).getByText('Google').closest('button')).toBeNull();
    expect(within(list).queryByRole('button', { name: 'Google' })).toBeNull();
    fireEvent.click(within(google!).getByText('Google'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('"Remove {method}" is in the row\'s actions menu and asks "Remove provider?" first', async () => {
    render(<AuthProvidersTab />);
    await pickAction('GitHub', 'Remove GitHub');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Remove provider?')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Remove the GitHub identity provider?');
    expect(mockDelete).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('github'));
  });

  it('flipping the switch toggles the method and never opens a dialog', async () => {
    render(<AuthProvidersTab />);
    const list = await screen.findByRole('list', { name: 'Sign-in methods' });
    fireEvent.click(within(list).getByRole('switch', { name: 'Disable Google' }));
    await waitFor(() => expect(mockSet).toHaveBeenCalledWith('google', false));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('while a switch\'s change is out it keeps focus and is aria-disabled, and a second press sends nothing', async () => {
    const held = deferred();
    mockSet.mockReturnValueOnce(held.promise);
    render(<AuthProvidersTab />);
    const google = await screen.findByRole('switch', { name: 'Disable Google' });
    google.focus();
    fireEvent.click(google);
    await waitFor(() => expect(google).toHaveAttribute('aria-disabled', 'true'));
    expect(google).not.toBeDisabled();
    expect(document.activeElement).toBe(google);
    // Only the switch whose change is out is busy.
    expect(screen.getByRole('switch', { name: 'Disable GitHub' })).not.toHaveAttribute('aria-disabled');

    fireEvent.click(google);
    fireEvent.keyDown(google, { key: 'Enter' });
    expect(mockSet).toHaveBeenCalledTimes(1);

    mockList.mockResolvedValue([{ ...PROVIDER, enabled: false }, GITHUB]);
    held.resolve();
    const after = await screen.findByRole('switch', { name: 'Enable Google' });
    await waitFor(() => expect(after).not.toHaveAttribute('aria-disabled'));
    expect(mockSet).toHaveBeenCalledTimes(1);
  });

  /**
   * TASK-342's guard read `providers`, which isn't re-read until a change lands. Two switch-offs in a row, the
   * second before the first landed, both skipped the warning — and the second one locked everyone out.
   */
  it('two methods switched off one after the other, before the first lands: the second asks "Turn off the only way to sign in?"', async () => {
    const held = deferred();
    mockSet.mockReturnValueOnce(held.promise);
    render(<AuthProvidersTab />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Disable Google' }));
    await waitFor(() => expect(mockSet).toHaveBeenCalledWith('google', false));

    fireEvent.click(screen.getByRole('switch', { name: 'Disable GitHub' }));
    expect(await screen.findByText('Turn off the only way to sign in?')).toBeInTheDocument();
    expect(mockSet).toHaveBeenCalledTimes(1);
    held.resolve();
  });

  it('a switch-off that fails gives its count back: the other method then turns off without asking', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const held = deferred();
    mockSet.mockReturnValueOnce(held.promise);
    render(<AuthProvidersTab />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Disable Google' }));
    held.reject(new Error('boom'));
    await screen.findByRole('alert');

    // Google is still on, so GitHub is not the last way in.
    fireEvent.click(screen.getByRole('switch', { name: 'Disable GitHub' }));
    await waitFor(() => expect(mockSet).toHaveBeenCalledWith('github', false));
    expect(screen.queryByText('Turn off the only way to sign in?')).toBeNull();
  });

  it('a switch-off the re-read shows did not stick gives its count back too', async () => {
    // The server answered, but Google is still on when the list comes back.
    render(<AuthProvidersTab />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Disable Google' }));
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
    const google = screen.getByRole('switch', { name: 'Disable Google' });
    await waitFor(() => expect(google).not.toHaveAttribute('aria-disabled'));

    fireEvent.click(screen.getByRole('switch', { name: 'Disable GitHub' }));
    await waitFor(() => expect(mockSet).toHaveBeenCalledWith('github', false));
    expect(screen.queryByText('Turn off the only way to sign in?')).toBeNull();
  });

  it('a switch-off that lands still leaves the other method as the last one', async () => {
    render(<AuthProvidersTab />);
    mockList.mockResolvedValue([{ ...PROVIDER, enabled: false }, GITHUB]);
    fireEvent.click(await screen.findByRole('switch', { name: 'Disable Google' }));
    const google = await screen.findByRole('switch', { name: 'Enable Google' });
    await waitFor(() => expect(google).not.toHaveAttribute('aria-disabled'));

    fireEvent.click(screen.getByRole('switch', { name: 'Disable GitHub' }));
    expect(await screen.findByText('Turn off the only way to sign in?')).toBeInTheDocument();
    expect(mockSet).toHaveBeenCalledTimes(1);
  });

  // A change that lands is real whether or not the list comes back: the guard must count it, and the page still
  // says the list couldn't be loaded.
  it('a switch-off that lands before a failed re-read still counts: the last method on asks first', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(<AuthProvidersTab />);
    const google = await screen.findByRole('switch', { name: 'Disable Google' });
    mockList.mockRejectedValue(new Error('list down'));
    fireEvent.click(google);
    expect(await screen.findByText('We couldn’t load your sign-in methods.')).toBeInTheDocument();
    await waitFor(() => expect(google).not.toHaveAttribute('aria-disabled'));

    fireEvent.click(screen.getByRole('switch', { name: 'Disable GitHub' }));
    expect(await screen.findByText('Turn off the only way to sign in?')).toBeInTheDocument();
    expect(mockSet).toHaveBeenCalledTimes(1);
    // The load error still shows, and the row shows what landed.
    expect(screen.getByText('We couldn’t load your sign-in methods.')).toBeInTheDocument();
    expect(google).not.toBeChecked();
  });

  it('a switch-on that lands before a failed re-read counts as on: the other method turns off without asking', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockList.mockResolvedValue([{ ...PROVIDER, enabled: false }, GITHUB]);
    render(<AuthProvidersTab />);
    const google = await screen.findByRole('switch', { name: 'Enable Google' });
    mockList.mockRejectedValue(new Error('list down'));
    fireEvent.click(google);
    expect(await screen.findByText('We couldn’t load your sign-in methods.')).toBeInTheDocument();
    await waitFor(() => expect(google).not.toHaveAttribute('aria-disabled'));

    fireEvent.click(screen.getByRole('switch', { name: 'Disable GitHub' }));
    await waitFor(() => expect(mockSet).toHaveBeenCalledWith('github', false));
    expect(screen.queryByText('Turn off the only way to sign in?')).toBeNull();
    expect(screen.getByText('We couldn’t load your sign-in methods.')).toBeInTheDocument();
    expect(google).toBeChecked();
  });

  // Review C1: a landed switch-off must not count twice (once in the list, once in flight) while its re-read is out.
  it('a switch-off that has landed but whose re-read is still out: the last method on asks first', async () => {
    render(<AuthProvidersTab />);
    const google = await screen.findByRole('switch', { name: 'Disable Google' });
    const reread = deferred<AuthProviderEntry[]>();
    mockList.mockReturnValueOnce(reread.promise);
    fireEvent.click(google);
    // The write has landed (the row shows off) and the re-read is out (still busy).
    await waitFor(() => expect(google).not.toBeChecked());
    expect(google).toHaveAttribute('aria-disabled', 'true');

    fireEvent.click(screen.getByRole('switch', { name: 'Disable GitHub' }));
    expect(await screen.findByText('Turn off the only way to sign in?')).toBeInTheDocument();
    expect(mockSet).toHaveBeenCalledTimes(1);
    reread.resolve([{ ...PROVIDER, enabled: false }, GITHUB]);
  });

  it('a switch-on still in flight is no way in yet: switching off the method that is on asks first', async () => {
    mockList.mockResolvedValue([{ ...PROVIDER, enabled: false }, GITHUB]);
    const held = deferred();
    mockSet.mockReturnValueOnce(held.promise);
    render(<AuthProvidersTab />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Enable Google' }));
    await waitFor(() => expect(mockSet).toHaveBeenCalledWith('google', true));

    fireEvent.click(screen.getByRole('switch', { name: 'Disable GitHub' }));
    expect(await screen.findByText('Turn off the only way to sign in?')).toBeInTheDocument();
    expect(mockSet).toHaveBeenCalledTimes(1);
    held.resolve();
  });

  // Two re-reads out at once can come back in either order. An older one landing last must not bring back a method
  // a newer change already switched off.
  it('a re-read that comes back after a newer one is ignored: the last method on still asks first', async () => {
    mockList.mockResolvedValueOnce([PROVIDER, { ...GITHUB, enabled: false }]);
    render(<AuthProvidersTab />);
    // GitHub on: it lands, and its re-read (older) is held.
    const older = deferred<AuthProviderEntry[]>();
    mockList.mockReturnValueOnce(older.promise);
    fireEvent.click(await screen.findByRole('switch', { name: 'Enable GitHub' }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Disable GitHub' })).toBeChecked());
    // Google off: GitHub counts as on now, so this goes straight through; its re-read (newer) is held too.
    const newer = deferred<AuthProviderEntry[]>();
    mockList.mockReturnValueOnce(newer.promise);
    const google = screen.getByRole('switch', { name: 'Disable Google' });
    fireEvent.click(google);
    await waitFor(() => expect(mockSet).toHaveBeenCalledWith('google', false));
    expect(screen.queryByText('Turn off the only way to sign in?')).toBeNull();
    await waitFor(() => expect(google).not.toBeChecked());

    // The newer re-read comes back first; then the older one, read before Google's change, says Google is on.
    newer.resolve([{ ...PROVIDER, enabled: false }, GITHUB]);
    await waitFor(() => expect(google).not.toHaveAttribute('aria-disabled'));
    older.resolve([PROVIDER, GITHUB]);
    await waitFor(() => expect(screen.getByRole('switch', { name: /GitHub/ })).not.toHaveAttribute('aria-disabled'));

    fireEvent.click(screen.getByRole('switch', { name: 'Disable GitHub' }));
    expect(await screen.findByText('Turn off the only way to sign in?')).toBeInTheDocument();
    expect(mockSet).toHaveBeenCalledTimes(2);
    expect(google).not.toBeChecked();
  });

  it('a removal that lands before a failed re-read still counts: the last method on asks first', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(<AuthProvidersTab />);
    await pickAction('Google', 'Remove Google');
    mockList.mockRejectedValue(new Error('list down'));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('We couldn’t load your sign-in methods.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByRole('switch', { name: 'Disable GitHub' }));
    expect(await screen.findByText('Turn off the only way to sign in?')).toBeInTheDocument();
    expect(mockSet).not.toHaveBeenCalled();
    expect(screen.queryByRole('switch', { name: /Google/ })).toBeNull();
  });

  it('a failed change frees its switch and shows "We couldn’t change that sign-in method. Give it another try in a moment."', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const held = deferred();
    mockSet.mockReturnValueOnce(held.promise);
    render(<AuthProvidersTab />);
    const google = await screen.findByRole('switch', { name: 'Disable Google' });
    fireEvent.click(google);
    await waitFor(() => expect(google).toHaveAttribute('aria-disabled', 'true'));
    held.reject(new Error('boom'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We couldn’t change that sign-in method. Give it another try in a moment.',
    );
    await waitFor(() => expect(google).not.toHaveAttribute('aria-disabled'));
    expect(google).toBeChecked();
  });
});
