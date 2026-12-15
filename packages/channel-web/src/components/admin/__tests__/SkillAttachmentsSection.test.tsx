import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { toast } from '@project-ax/ui';
import { SkillAttachmentsSection } from '../SkillAttachmentsSection';
import { isLeaveGuarded } from '@/lib/leave-guard';
import type { SkillSummary } from '@ax/skills';

vi.mock('@/lib/skills', () => ({
  listSkills: vi.fn(),
}));

vi.mock('@/lib/admin', () => ({
  patchAgentSkillAttachments: vi.fn(),
}));

// CredentialSlotRow makes fetch calls internally; mock at the fetch level
// rather than mocking the whole component (we want to verify it renders).
// Each test that needs it will spy on globalThis.fetch.

import { listSkills } from '@/lib/skills';
import { patchAgentSkillAttachments } from '@/lib/admin';

const mockListSkills = vi.mocked(listSkills);
const mockPatch = vi.mocked(patchAgentSkillAttachments);

const GITHUB_SKILL: SkillSummary = {
  id: 'github-api',
  description: 'Interacts with the GitHub REST API.',
  version: 1,
  scope: 'global',
  connectors: [],
  defaultAttached: false,
  updatedAt: '2026-05-18T10:00:00.000Z',
};

const SLACK_SKILL: SkillSummary = {
  id: 'slack-notify',
  description: 'Posts to Slack.',
  version: 0,
  scope: 'global',
  connectors: [],
  defaultAttached: false,
  updatedAt: '2026-05-17T08:00:00.000Z',
};

const AGENT_ID = 'agent-123';

/** Open the picker and pick `id` (waits for the skill list, which fills the picker). */
async function attach(id: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Attach skill' }));
  fireEvent.click(screen.getByRole('combobox', { name: 'Skill to attach' }));
  const listbox = await screen.findByRole('listbox');
  fireEvent.click(within(listbox).getByRole('option', { name: id }));
}

/** Two timeouts, as `afterDialogCloses` waits: lets a queued focus restore land. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

// Minimal fetch stub that satisfies CredentialSlotRow's adminCredentials.list() call
const credentialsFetchStub = vi.fn().mockResolvedValue(
  new Response(JSON.stringify({ credentials: [] }), { status: 200 }),
);

beforeEach(() => {
  vi.resetAllMocks();
  mockListSkills.mockResolvedValue([GITHUB_SKILL, SLACK_SKILL]);
  credentialsFetchStub.mockResolvedValue(
    new Response(JSON.stringify({ credentials: [] }), { status: 200 }),
  );
  vi.spyOn(globalThis, 'fetch').mockImplementation(credentialsFetchStub);
  mockPatch.mockResolvedValue({
    id: AGENT_ID,
    ownerId: 'u1',
    ownerType: 'user',
    visibility: 'personal',
    displayName: 'Test Agent',
    allowedTools: [],
    mcpConfigIds: [],
    model: 'claude-sonnet-4-6',
    skillAttachments: [],
    connectorAttachments: [],
    createdAt: '2026-05-18T00:00:00.000Z',
    updatedAt: '2026-05-18T00:00:00.000Z',
  });
});

describe('SkillAttachmentsSection', () => {
  it('TASK-100: renders NO per-skill credential row (a skill declares no slots)', async () => {
    vi.mocked(listSkills).mockResolvedValue([
      {
        id: 'linear-tracker',
        description: 'tracks linear issues',
        version: 1,
        scope: 'global' as const,
        connectors: ['linear'],
        defaultAttached: false,
        updatedAt: new Date().toISOString(),
      },
    ]);
    render(
      <SkillAttachmentsSection
        isAdmin
        agentId="agt-1"
        initialAttachments={[{ skillId: 'linear-tracker', credentialBindings: {} }]}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText('linear-tracker')).toBeInTheDocument();
    });
    // A skill declares no credential slots → no "Set credential" affordance.
    expect(screen.queryByRole('button', { name: /add key/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Linear token')).not.toBeInTheDocument();
  });

  it('renders existing attachments (skill id only — no slot labels)', async () => {
    render(
      <SkillAttachmentsSection
        isAdmin
        agentId={AGENT_ID}
        initialAttachments={[
          { skillId: 'github-api', credentialBindings: {} },
        ]}
        onSaved={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('GitHub API')).toBeTruthy();
    });
    expect(screen.queryByText('GITHUB_TOKEN')).toBeNull();
  });

  it('clicking "Attach skill" shows a picker with skills not already attached', async () => {
    render(
      <SkillAttachmentsSection
        isAdmin
        agentId={AGENT_ID}
        initialAttachments={[
          { skillId: 'github-api', credentialBindings: {} },
        ]}
        onSaved={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('GitHub API')).toBeTruthy();
    });

    // Click "Attach skill" button
    fireEvent.click(screen.getByRole('button', { name: /attach skill/i }));

    // The picker should now be visible; slack-notify is not yet attached
    await waitFor(() => {
      expect(screen.getByText('Cancel')).toBeTruthy();
    });
    // The picker is named, offers only what isn't attached, and picking attaches it.
    fireEvent.click(screen.getByRole('combobox', { name: 'Skill to attach' }));
    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).queryByRole('option', { name: 'github-api' })).toBeNull();
    fireEvent.click(within(listbox).getByRole('option', { name: 'slack-notify' }));
    expect(await screen.findByRole('button', { name: 'Detach slack-notify' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Skill to attach' })).toBeNull();
  });

  it('arrowing through the picker attaches nothing; only a pick attaches, and exactly that skill', async () => {
    render(<SkillAttachmentsSection isAdmin agentId={AGENT_ID} initialAttachments={[]} onSaved={vi.fn()} />);
    await screen.findByText(/No skills attached\./);
    fireEvent.click(screen.getByRole('button', { name: /attach skill/i }));
    // A native select would commit on the first ArrowDown (Chrome/Edge on Windows/Linux, Firefox) and attach
    // github-api before the keyboard user reached the skill they want.
    const trigger = screen.getByRole('combobox', { name: 'Skill to attach' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.queryByRole('button', { name: /^Detach / })).toBeNull();
    // Enter or Space on the trigger (a button) is a click: it opens the list.
    fireEvent.click(trigger);
    const listbox = await screen.findByRole('listbox');
    const search = screen.getByRole('combobox', { name: 'Search skills' });
    const highlighted = () =>
      within(listbox).getAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true')?.textContent;
    await waitFor(() => expect(highlighted()).toBe('github-api'));
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    await waitFor(() => expect(highlighted()).toBe('slack-notify'));
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    await waitFor(() => expect(highlighted()).toBe('slack-notify'));
    // Nothing attached yet: the picker is still up, and no row has a Detach.
    expect(screen.queryByRole('button', { name: /^Detach / })).toBeNull();
    expect(screen.getByText(/No skills attached\./)).toBeInTheDocument();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(await screen.findByRole('button', { name: 'Detach slack-notify' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Detach github-api' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Skill to attach' })).toBeNull();
    // Saving sends exactly the picked skill.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mockPatch).toHaveBeenCalledWith(AGENT_ID, [{ skillId: 'slack-notify', credentialBindings: {} }]),
    );
  });

  it('TASK-100: Save calls patchAgentSkillAttachments with EMPTY bindings', async () => {
    const onSaved = vi.fn();
    render(
      <SkillAttachmentsSection
        isAdmin
        agentId={AGENT_ID}
        initialAttachments={[
          { skillId: 'github-api', credentialBindings: {} },
          { skillId: 'slack-notify', credentialBindings: {} },
        ]}
        onSaved={onSaved}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('GitHub API')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Detach slack-notify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      // A skill declares no credential slots → the attachment carries no bindings.
      expect(mockPatch).toHaveBeenCalledWith(AGENT_ID, [
        { skillId: 'github-api', credentialBindings: {} },
      ]);
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
  });

  it('a failed skill-list read offers Try again, which reads it again (a save error has no such button)', async () => {
    mockListSkills.mockReset();
    mockListSkills.mockRejectedValueOnce(new Error('skills-list-down'));
    mockListSkills.mockResolvedValueOnce([GITHUB_SKILL, SLACK_SKILL]);
    render(<SkillAttachmentsSection isAdmin agentId={AGENT_ID} initialAttachments={[]} onSaved={vi.fn()} />);
    await screen.findByText('skills-list-down');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('skills-list-down')).toBeNull());
    expect(mockListSkills).toHaveBeenCalledTimes(2);
    mockPatch.mockRejectedValueOnce(new Error('foreign key violation'));
    await attach('github-api');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('foreign key violation');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('server-side error surfaces inline', async () => {
    mockPatch.mockRejectedValueOnce(new Error('foreign key violation'));
    render(
      <SkillAttachmentsSection
        isAdmin
        agentId={AGENT_ID}
        initialAttachments={[]}
        onSaved={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/No skills attached\./)).toBeTruthy();
    });

    await attach('github-api');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.getByText('foreign key violation')).toBeTruthy();
    });
  });

  /**
   * TASK-343 / audit D9 — the missing-metadata guard's message.
   *
   * "Cannot save: missing skill metadata for x,y" names our own internal
   * shortfall and leaves the reader with nothing to do about it. The ids go to
   * the console; the sentence says which one and what to do.
   */
  it('says what to do when a skill’s details could not be loaded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(
      <SkillAttachmentsSection
        isAdmin
        agentId={AGENT_ID}
        // Attached, but absent from the catalog the component just fetched.
        initialAttachments={[
          { skillId: 'ghost-skill', credentialBindings: {} },
          { skillId: 'github-api', credentialBindings: {} },
        ]}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Detach github-api' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(screen.getByText(/Remove it from the list and try again/i)).toBeTruthy(),
    );
    // Humanized in the sentence, exact in the console.
    expect(screen.getByText(/“Ghost skill”/)).toBeTruthy();
    expect(screen.queryByText(/missing skill metadata/i)).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      '[skill-attachments] missing skill metadata for',
      ['ghost-skill'],
    );
    // Nothing was sent — the guard still blocks the save.
    expect(mockPatch).not.toHaveBeenCalled();

    warn.mockRestore();
  });

  it('clicking detach removes the attachment from the in-memory list', async () => {
    render(
      <SkillAttachmentsSection
        isAdmin
        agentId={AGENT_ID}
        initialAttachments={[
          { skillId: 'github-api', credentialBindings: {} },
          { skillId: 'slack-notify', credentialBindings: {} },
        ]}
        onSaved={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('GitHub API')).toBeTruthy();
      expect(screen.getByText('Slack notify')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Detach github-api' }));

    await waitFor(() => {
      expect(screen.queryByText('GitHub API')).toBeNull();
      expect(screen.getByText('Slack notify')).toBeTruthy();
    });

    // The patch should NOT be called — detach is local-only until Save
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it('skill with no credential slots renders without a Set credential button', async () => {
    render(
      <SkillAttachmentsSection
        isAdmin
        agentId={AGENT_ID}
        initialAttachments={[
          { skillId: 'slack-notify', credentialBindings: {} },
        ]}
        onSaved={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Slack notify')).toBeTruthy();
    });

    // slack-notify has no credentials, so no Set credential button
    expect(screen.queryByRole('button', { name: /add key/i })).toBeNull();
  });
});

describe('SkillAttachmentsSection list', () => {
  it('lists attached skills as rows of one named list, each with its own Detach', async () => {
    render(
      <SkillAttachmentsSection
        isAdmin
        agentId={AGENT_ID}
        initialAttachments={[{ skillId: 'github-api', credentialBindings: {} }]}
        onSaved={vi.fn()}
      />,
    );
    const list = await screen.findByRole('list', { name: 'Attached skills' });
    const row = within(list).getByRole('listitem');
    expect(row).toHaveTextContent('GitHub API');
    expect(within(row).getByRole('button', { name: 'Detach github-api' })).toBeInTheDocument();
  });
});

describe('SkillAttachmentsSection save bar and focus', () => {
  let showToast: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    toast.dismissAll();
    showToast = vi.spyOn(toast, 'show');
  });

  const github = { skillId: 'github-api', credentialBindings: {} };
  const slack = { skillId: 'slack-notify', credentialBindings: {} };

  it('the skills heading is "Skills"', () => {
    render(<SkillAttachmentsSection isAdmin agentId={AGENT_ID} initialAttachments={[]} />);
    expect(screen.getByRole('heading', { name: 'Skills' })).toBeInTheDocument();
  });

  it('no save bar until the list changes; Discard puts the saved list back', async () => {
    render(<SkillAttachmentsSection isAdmin agentId={AGENT_ID} initialAttachments={[github]} />);
    await screen.findByText('GitHub API');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save attachments' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Detach github-api' }));
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(screen.getByRole('button', { name: 'Detach github-api' })).toBeInTheDocument();
  });

  it('Save sends the list, toasts "Skills saved", calls onSaved, and the bar goes', async () => {
    const onSaved = vi.fn();
    render(<SkillAttachmentsSection isAdmin agentId={AGENT_ID} initialAttachments={[github]} onSaved={onSaved} />);
    await screen.findByText('GitHub API');
    await attach('slack-notify');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith([github, slack]));
    expect(mockPatch).toHaveBeenCalledWith(AGENT_ID, [github, slack]);
    expect(showToast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Skills saved' }));
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull());
  });

  it('a failed save keeps the bar and the list and shows the error; Discard clears it', async () => {
    mockPatch.mockRejectedValueOnce(new Error('nope-server'));
    render(<SkillAttachmentsSection isAdmin agentId={AGENT_ID} initialAttachments={[github]} />);
    await screen.findByText('GitHub API');
    await attach('slack-notify');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('nope-server');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Detach slack-notify' })).toBeInTheDocument();
    expect(showToast).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByText('nope-server')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Detach slack-notify' })).toBeNull();
  });

  it('after picking a skill, focus is on "Attach skill", or on the new row\'s Detach when nothing is left to attach', async () => {
    render(<SkillAttachmentsSection isAdmin agentId={AGENT_ID} initialAttachments={[]} />);
    await attach('github-api');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach skill' })).toHaveFocus());
    await attach('slack-notify');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Detach slack-notify' })).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Attach skill' })).toBeNull();
  });

  it('Discard that takes away the row focus came from puts focus on "Attach skill", never <body> (S6-walk)', async () => {
    render(<SkillAttachmentsSection isAdmin agentId={AGENT_ID} initialAttachments={[]} />);
    await attach('github-api');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach skill' })).toHaveFocus());
    await attach('slack-notify');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Detach slack-notify' })).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Detach github-api' }));
    await settle();
    expect(screen.getByRole('button', { name: 'Detach slack-notify' })).toHaveFocus();
    // Tab from that row's Detach to the bar's Discard: the saved list has no rows, so the Detach goes too.
    const discard = screen.getByRole('button', { name: 'Discard' });
    act(() => discard.focus());
    fireEvent.click(discard);
    expect(screen.queryByRole('button', { name: 'Detach slack-notify' })).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach skill' })).toHaveFocus());
  });

  it('Cancel in the picker puts focus back on "Attach skill"', async () => {
    render(<SkillAttachmentsSection isAdmin agentId={AGENT_ID} initialAttachments={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Attach skill' }));
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    cancel.focus();
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach skill' })).toHaveFocus());
  });

  it('after Detach, focus is on the next row\'s Detach, else the previous row\'s, else "Attach skill"', async () => {
    const third = { skillId: 'zeta-skill', credentialBindings: {} };
    mockListSkills.mockResolvedValue([GITHUB_SKILL, SLACK_SKILL, { ...SLACK_SKILL, id: 'zeta-skill' }]);
    render(<SkillAttachmentsSection isAdmin agentId={AGENT_ID} initialAttachments={[github, slack, third]} />);
    await screen.findByText('GitHub API');
    const detach = (id: string) => screen.getByRole('button', { name: `Detach ${id}` });
    fireEvent.click(detach('slack-notify'));
    await waitFor(() => expect(detach('zeta-skill')).toHaveFocus());
    fireEvent.click(detach('zeta-skill'));
    await waitFor(() => expect(detach('github-api')).toHaveFocus());
    fireEvent.click(detach('github-api'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach skill' })).toHaveFocus());
    await settle();
  });
  it('turns the leave guard on while it holds edits or is saving, and off once they are saved or discarded', async () => {
    let finish: () => void = () => {};
    mockPatch.mockReturnValue(new Promise((resolve) => (finish = () => resolve(undefined as never))));
    render(<SkillAttachmentsSection isAdmin agentId={AGENT_ID} initialAttachments={[]} />);
    await screen.findByRole('button', { name: 'Attach skill' });
    expect(isLeaveGuarded()).toBe(false);
    await attach('github-api');
    await waitFor(() => expect(isLeaveGuarded()).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(isLeaveGuarded()).toBe(false));
    await attach('github-api');
    await waitFor(() => expect(isLeaveGuarded()).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    // Still on while the save is in flight.
    expect(isLeaveGuarded()).toBe(true);
    await act(async () => { finish(); });
    await waitFor(() => expect(isLeaveGuarded()).toBe(false));
    await settle();
  });
});
