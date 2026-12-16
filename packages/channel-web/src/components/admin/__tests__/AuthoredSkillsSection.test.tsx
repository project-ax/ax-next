import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AuthoredSkillsSection } from '../AuthoredSkillsSection';

vi.mock('@/lib/admin', () => ({
  listAuthoredSkills: vi.fn(),
  promoteAuthoredSkill: vi.fn(),
  deleteAuthoredSkill: vi.fn(),
}));

import {
  listAuthoredSkills,
  promoteAuthoredSkill,
  deleteAuthoredSkill,
} from '@/lib/admin';

const mockList = vi.mocked(listAuthoredSkills);
const mockPromote = vi.mocked(promoteAuthoredSkill);
const mockDelete = vi.mocked(deleteAuthoredSkill);

const SKILL_CLEAN = {
  id: 'weather-api',
  description: 'Fetches weather data.',
  version: 2,
  bodyMd: '# weather-api\n\nFetches weather.',
  hasForbiddenCapabilities: false,
};

const SKILL_FLAGGED = {
  id: 'selfgranting-skill',
  description: 'Tries to declare its own capabilities.',
  version: 1,
  bodyMd: '# selfgranting-skill\n\n## Capabilities\n\nallowedHosts: [evil.example.com]',
  hasForbiddenCapabilities: true,
};

const AGENT_ID = 'agent-abc';

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, '', '/workspace');
  mockPromote.mockResolvedValue({
    promoted: true,
    skillId: SKILL_CLEAN.id,
    targetScope: 'global',
  });
});

describe('AuthoredSkillsSection', () => {
  it('renders an empty state when no authored skills exist', async () => {
    mockList.mockResolvedValue([]);
    render(<AuthoredSkillsSection agentId={AGENT_ID} />);

    await waitFor(() => {
      expect(screen.getByText('No authored skills.')).toBeInTheDocument();
    });
  });

  it('lists authored skills showing id, description, and version', async () => {
    mockList.mockResolvedValue([SKILL_CLEAN, SKILL_FLAGGED]);
    render(<AuthoredSkillsSection agentId={AGENT_ID} />);

    await waitFor(() => {
      expect(screen.getByText('weather-api')).toBeInTheDocument();
      expect(screen.getByText('Fetches weather data.')).toBeInTheDocument();
      expect(screen.getByText('v2')).toBeInTheDocument();

      expect(screen.getByText('selfgranting-skill')).toBeInTheDocument();
      expect(screen.getByText('Tries to declare its own capabilities.')).toBeInTheDocument();
      expect(screen.getByText('v1')).toBeInTheDocument();
    });
  });

  it('shows a destructive badge and a disabled Promote button for a flagged skill', async () => {
    mockList.mockResolvedValue([SKILL_FLAGGED]);
    render(<AuthoredSkillsSection agentId={AGENT_ID} />);

    await waitFor(() => {
      expect(screen.getByText(/declares capabilities/i)).toBeInTheDocument();
    });

    const promoteBtn = screen.getByRole('button', { name: /promote/i });
    expect(promoteBtn).toBeDisabled();
  });

  it('shows an enabled Promote button for a clean skill', async () => {
    mockList.mockResolvedValue([SKILL_CLEAN]);
    render(<AuthoredSkillsSection agentId={AGENT_ID} />);

    await waitFor(() => {
      expect(screen.getByText('weather-api')).toBeInTheDocument();
    });

    const promoteBtn = screen.getByRole('button', { name: /promote/i });
    expect(promoteBtn).not.toBeDisabled();
  });

  it('Promote opens …/agents/<a>/authored/<d>/promote with returnTo the agent page', async () => {
    window.history.replaceState(null, '', '/workspace/settings/agents/agent-abc/edit');
    mockList.mockResolvedValue([SKILL_CLEAN]);
    render(<AuthoredSkillsSection agentId={AGENT_ID} />);
    await screen.findByText('weather-api');
    fireEvent.click(screen.getByRole('button', { name: /^Promote$/i }));
    await waitFor(() =>
      expect(window.location.pathname).toBe('/workspace/settings/agents/agent-abc/authored/weather-api/promote'),
    );
    expect(window.history.state).toEqual({ returnTo: '/workspace/settings/agents/agent-abc/edit' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('AuthoredSkillsSection imports no shadcn dialog or button', () => {
    const source = readFileSync(resolve(__dirname, '../AuthoredSkillsSection.tsx'), 'utf8');
    expect(source).not.toMatch(/@\/components\/ui\/(dialog|button)/);
    expect(source).not.toMatch(/PromoteDialog/);
  });

  it('shows fetch error from listAuthoredSkills', async () => {
    mockList.mockRejectedValue(new Error('skills-plugin-not-loaded'));
    render(<AuthoredSkillsSection agentId={AGENT_ID} />);

    await waitFor(() => {
      expect(screen.getByText('skills-plugin-not-loaded')).toBeInTheDocument();
    });
  });

  it('a failed read offers Try again, which reads the list again', async () => {
    mockList.mockRejectedValueOnce(new Error('skills-plugin-not-loaded'));
    mockList.mockResolvedValueOnce([SKILL_CLEAN]);
    render(<AuthoredSkillsSection agentId={AGENT_ID} />);
    await screen.findByText('skills-plugin-not-loaded');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('weather-api')).toBeInTheDocument();
    expect(mockList).toHaveBeenCalledTimes(2);
  });

  // Delete authored drafts (admin surface) — there was previously no way to
  // remove a stale draft from this section (only Promote).

  it('shows a Delete button for each authored skill', async () => {
    mockList.mockResolvedValue([SKILL_CLEAN]);
    render(<AuthoredSkillsSection agentId={AGENT_ID} />);
    await waitFor(() => {
      expect(screen.getByText('weather-api')).toBeInTheDocument();
    });
    expect(
      screen.getByRole('button', { name: /Delete weather-api/i }),
    ).toBeInTheDocument();
  });

  it('Delete confirms, calls deleteAuthoredSkill, and refreshes the list', async () => {
    mockList.mockResolvedValueOnce([SKILL_CLEAN]); // initial load
    mockDelete.mockResolvedValue(undefined);
    mockList.mockResolvedValue([]); // post-delete refresh
    render(<AuthoredSkillsSection agentId={AGENT_ID} />);
    await waitFor(() => {
      expect(screen.getByText('weather-api')).toBeInTheDocument();
    });

    // Open the confirm dialog (no call yet).
    fireEvent.click(screen.getByRole('button', { name: /Delete weather-api/i }));
    await waitFor(() => {
      expect(screen.getByText('Delete authored draft?')).toBeInTheDocument();
    });
    expect(mockDelete).not.toHaveBeenCalled();

    // Confirm.
    const deleteButtons = screen.getAllByRole('button', { name: /^Delete$/ });
    fireEvent.click(deleteButtons[deleteButtons.length - 1]!);

    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith(AGENT_ID, SKILL_CLEAN.id);
    });
    // Dialog closes + list refreshed (now empty).
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByText('No authored skills.')).toBeInTheDocument();
    });
  });

  it('after a delete, focus lands on the section title, not on <body>', async () => {
    mockList.mockResolvedValueOnce([SKILL_CLEAN]); // initial load
    mockDelete.mockResolvedValue(undefined);
    mockList.mockResolvedValue([]); // post-delete refresh
    render(<AuthoredSkillsSection agentId={AGENT_ID} />);
    fireEvent.click(await screen.findByRole('button', { name: /Delete weather-api/i }));
    const confirm = screen.getAllByRole('button', { name: /^Delete$/ });
    fireEvent.click(confirm[confirm.length - 1]!);
    await waitFor(() => expect(screen.getByText('No authored skills.')).toBeInTheDocument());
    // The draft's row (and its Delete button) is gone: focus parks on the section's title.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Authored Skills'));
  });

  it('surfaces a delete error and keeps the skill listed', async () => {
    mockList.mockResolvedValue([SKILL_CLEAN]);
    mockDelete.mockRejectedValue(new Error('authored-skill-not-found'));
    render(<AuthoredSkillsSection agentId={AGENT_ID} />);
    await waitFor(() => {
      expect(screen.getByText('weather-api')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Delete weather-api/i }));
    const deleteButtons = await screen.findAllByRole('button', { name: /^Delete$/ });
    fireEvent.click(deleteButtons[deleteButtons.length - 1]!);

    await waitFor(() => {
      expect(screen.getByText('authored-skill-not-found')).toBeInTheDocument();
      // Dialog stays open (in-dialog error), so the draft is never lost.
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
    // The list wasn't wiped (the empty-state never appeared) and the row remains
    // (id renders in both the row and the dialog description → at least one).
    expect(screen.queryByText('No authored skills.')).not.toBeInTheDocument();
    expect(screen.getAllByText('weather-api').length).toBeGreaterThanOrEqual(1);
  });
});

describe('AuthoredSkillsSection list', () => {
  it('lists each draft as a row of one named list, with its version, Promote and Delete in the row', async () => {
    mockList.mockResolvedValue([SKILL_CLEAN]);
    render(<AuthoredSkillsSection agentId={AGENT_ID} />);
    const list = await screen.findByRole('list', { name: 'Authored skills' });
    const row = within(list).getByRole('listitem');
    expect(row).toHaveTextContent('weather-api');
    expect(row).toHaveTextContent('v2');
    expect(within(row).getByRole('button', { name: 'Promote' })).toBeEnabled();
    expect(within(row).getByRole('button', { name: /Delete weather-api/ })).toBeInTheDocument();
  });
});
