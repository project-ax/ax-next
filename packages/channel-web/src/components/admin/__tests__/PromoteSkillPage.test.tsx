/**
 * Promote skill on a page (S6b-3b): `…/agents/<a>/authored/<d>/promote`, an admin's page on the shared `EditorPage`.
 * The shell mounts as it does in the app (routed shell, history, the leave guard's question); only the data calls are
 * mocked. Pages are checked for what they do, not how they look.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RoutedAdminShell } from './routed-admin-shell';
import { getAdminAgent, listAuthoredSkills, promoteAuthoredSkill, type AuthoredSkill } from '@/lib/admin';
import { UserProvider } from '@/lib/user-context';

vi.mock('@/lib/admin', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listAuthoredSkills: vi.fn(),
  promoteAuthoredSkill: vi.fn(),
  deleteAuthoredSkill: vi.fn(),
  getAdminAgent: vi.fn(),
}));

const AGENT_EDIT = '/workspace/settings/agents/agent-abc/edit';
const PROMOTE = '/workspace/settings/agents/agent-abc/authored/weather-api/promote';
const DISCARD_TITLE = 'Discard unsaved changes?';
const CLEAN: AuthoredSkill = {
  id: 'weather-api',
  description: 'Fetches weather data.',
  version: 2,
  bodyMd: '# weather-api',
  hasForbiddenCapabilities: false,
};
const FLAGGED: AuthoredSkill = { ...CLEAN, hasForbiddenCapabilities: true };
const ADMIN = { id: 'u1', email: 'a@local', name: 'Ada', role: 'admin' } as never;

function open() {
  // Opened from the agent's edit page: that entry sits behind this one, so back steps onto it.
  window.history.replaceState(null, '', AGENT_EDIT);
  window.history.pushState({ returnTo: AGENT_EDIT }, '', PROMOTE);
  render(
    <UserProvider value={ADMIN}>
      <RoutedAdminShell
        isAdmin
        onClose={() => {}}
        initialRoute={{ kind: 'skill-promote', agentId: 'agent-abc', skillId: 'weather-api' }}
      />
    </UserProvider>,
  );
}
const form = () => screen.getByRole('button', { name: 'Promote' }).closest('form')!;
const question = () => screen.queryByRole('dialog', { name: DISCARD_TITLE });

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, '', '/workspace');
  vi.mocked(listAuthoredSkills).mockResolvedValue([CLEAN]);
  vi.mocked(promoteAuthoredSkill).mockResolvedValue({ promoted: true, skillId: 'weather-api', targetScope: 'global' });
  vi.mocked(getAdminAgent).mockReturnValue(new Promise(() => {}));
});

describe('Promote skill on a page', () => {
  it('shows the title and, once the draft loaded, its description', async () => {
    open();
    expect(await screen.findByRole('heading', { name: 'Promote skill' })).toBeInTheDocument();
    expect(
      await screen.findByText(/Install weather-api \(v2\) as a managed skill\. Choose the scope and the capabilities/),
    ).toBeInTheDocument();
    expect(listAuthoredSkills).toHaveBeenCalledWith('agent-abc');
  });

  it('Promote sends the grants with blank rows dropped and slots trimmed, once for two presses, and returns', async () => {
    let finish: () => void = () => {};
    vi.mocked(promoteAuthoredSkill).mockReturnValue(
      new Promise((resolve) => (finish = () => resolve({ promoted: true, skillId: 'weather-api', targetScope: 'user' }))),
    );
    open();
    await screen.findByRole('button', { name: 'Promote' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Target scope' }), { target: { value: 'user' } });
    fireEvent.click(screen.getByRole('button', { name: /add host/i }));
    fireEvent.click(screen.getByRole('button', { name: /add host/i }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Allowed host 1' }), { target: { value: 'api.weather.com' } });
    fireEvent.click(screen.getByRole('button', { name: /add credential/i }));
    fireEvent.click(screen.getByRole('button', { name: /add credential/i }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Credential slot 1' }), { target: { value: '  WEATHER_KEY  ' } });
    // A click, then Enter in a field, before the first has landed.
    fireEvent.click(within(form()).getByRole('button', { name: 'Promote' }));
    fireEvent.submit(form());
    await waitFor(() => expect(within(form()).getByRole('button', { name: 'Promote' })).toHaveAttribute('aria-busy', 'true'));
    expect(promoteAuthoredSkill).toHaveBeenCalledTimes(1);
    expect(promoteAuthoredSkill).toHaveBeenCalledWith('agent-abc', {
      skillId: 'weather-api',
      targetScope: 'user',
      grants: {
        allowedHosts: ['api.weather.com'],
        credentials: [{ slot: 'WEATHER_KEY', kind: 'api-key' }],
        mcpServers: [],
      },
    });
    finish();
    // Leaves without asking: a promote that landed holds nothing unsaved.
    await waitFor(() => expect(window.location.pathname).toBe(AGENT_EDIT));
    expect(question()).toBeNull();
    expect(promoteAuthoredSkill).toHaveBeenCalledTimes(1);
  });

  it('a failed promote shows its error and stays', async () => {
    vi.mocked(promoteAuthoredSkill).mockRejectedValue(new Error('invalid-host: not a valid hostname'));
    open();
    await screen.findByRole('button', { name: 'Promote' });
    fireEvent.click(screen.getByRole('button', { name: 'Promote' }));
    expect(await screen.findByText('invalid-host: not a valid hostname')).toBeInTheDocument();
    expect(window.location.pathname).toBe(PROMOTE);
    expect(screen.getByRole('button', { name: 'Promote' })).toBeEnabled();
  });

  it('a draft that isn\'t there says so', async () => {
    vi.mocked(listAuthoredSkills).mockResolvedValue([{ ...CLEAN, id: 'other' }]);
    open();
    expect(
      await screen.findByText('We couldn’t find that draft. It may have been promoted or deleted.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Promote' })).toBeNull();
  });

  it('a failed read shows its error with Try again', async () => {
    vi.mocked(listAuthoredSkills).mockRejectedValueOnce(new Error('skills-plugin-not-loaded'));
    open();
    expect(await screen.findByText('skills-plugin-not-loaded')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Promote' })).toBeEnabled();
  });

  it('a draft that declares capabilities can\'t be promoted', async () => {
    vi.mocked(listAuthoredSkills).mockResolvedValue([FLAGGED]);
    open();
    expect(await screen.findByText(/declares capabilities — remove from SKILL.md before promoting/)).toBeInTheDocument();
    const promote = screen.getByRole('button', { name: 'Promote' });
    expect(promote).toBeDisabled();
    fireEvent.submit(form());
    expect(promoteAuthoredSkill).not.toHaveBeenCalled();
  });

  it('leaving with a host added asks', async () => {
    open();
    await screen.findByRole('button', { name: 'Promote' });
    fireEvent.click(screen.getByRole('button', { name: /add host/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    let ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe(PROMOTE);
    expect(screen.getByRole('textbox', { name: 'Allowed host 1' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    ask = await screen.findByRole('dialog', { name: DISCARD_TITLE });
    fireEvent.click(within(ask).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(window.location.pathname).toBe(AGENT_EDIT));
    expect(promoteAuthoredSkill).not.toHaveBeenCalled();
  });

  it('Cancel with nothing added leaves without asking', async () => {
    open();
    await screen.findByRole('button', { name: 'Promote' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(window.location.pathname).toBe(AGENT_EDIT));
    expect(question()).toBeNull();
  });
});
