/**
 * Admin › Skills: the company's skills, and what an admin can do to them. Opening its editors, and who sees the page at
 * all, are pinned on the real App (`CompanySkillEditorPage.test`, `settings-url.test`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { SkillSummary } from '@ax/skills';
import { deleteSkill, listSkills } from '@/lib/skills';
import { CompanySkillsTab } from '../CompanySkillsTab';

vi.mock('@/lib/skills', () => ({ listSkills: vi.fn(), deleteSkill: vi.fn() }));

const skill = (id: string, description: string): SkillSummary => ({
  id,
  description,
  version: 1,
  scope: 'global',
  connectors: [],
  defaultAttached: false,
  updatedAt: '2026-05-20T10:00:00.000Z',
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(listSkills).mockResolvedValue([skill('weekly-report', '<b>Write</b> the report.'), skill('triage', 'Sort tickets.')]);
  vi.mocked(deleteSkill).mockResolvedValue(undefined);
});

async function openMenu(name: string): Promise<HTMLElement> {
  fireEvent.pointerDown(await screen.findByRole('button', { name: `Actions for ${name}` }), { button: 0, ctrlKey: false });
  return screen.findByRole('menu');
}

async function askToRemove(name: string): Promise<HTMLElement> {
  fireEvent.click(within(await openMenu(name)).getByRole('menuitem', { name: 'Remove' }));
  return screen.findByRole('dialog', { name: `Remove ${name}?` });
}

describe('CompanySkillsTab', () => {
  it('lists the company’s skills by name, their descriptions as text', async () => {
    render(<CompanySkillsTab />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading skills');
    const list = await screen.findByRole('list', { name: 'The company’s skills' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText('Weekly report')).toBeVisible();
    expect(within(list).getByText('<b>Write</b> the report.')).toBeVisible();
  });

  it('offers add, edit and remove, and nothing to install, attach, share or review', async () => {
    render(<CompanySkillsTab />);
    const menu = await openMenu('Triage');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Edit', 'Remove']);
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Add skill',
      'Actions for Weekly report',
      'Actions for Triage',
    ]);
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('asks before it removes one, then drops the row and parks focus on Add skill', async () => {
    render(<CompanySkillsTab />);
    let ask = await askToRemove('Triage');
    expect(ask).toHaveTextContent('Everyone’s agents will forget it. If a colleague shared it, theirs keep it.');
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteSkill).not.toHaveBeenCalled();

    ask = await askToRemove('Triage');
    fireEvent.click(within(ask).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByText('Triage')).toBeNull());
    expect(deleteSkill).toHaveBeenCalledExactlyOnceWith('triage');
    expect(screen.getByText('Weekly report')).toBeVisible();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add skill' })).toHaveFocus());
  });

  it('a removal that fails says so in the question, and the skill stays', async () => {
    vi.mocked(deleteSkill).mockRejectedValue(new Error('skills API 500: {"error":"internal"}'));
    render(<CompanySkillsTab />);
    const ask = await askToRemove('Triage');
    fireEvent.click(within(ask).getByRole('button', { name: 'Remove' }));
    expect(await within(ask).findByText('We couldn’t remove this skill just now. Try again.')).toBeVisible();
    expect(screen.queryByText(/skills API/)).toBeNull();
    expect(screen.getByText('Triage')).toBeInTheDocument();
  });

  it('with none, says what adding one does', async () => {
    vi.mocked(listSkills).mockResolvedValue([]);
    render(<CompanySkillsTab />);
    expect(await screen.findByText('No skills yet')).toBeVisible();
    expect(screen.getByText('Add one, and every agent will know it.')).toBeVisible();
  });

  it('a list that didn’t load says so, and Try again reads it again', async () => {
    vi.mocked(listSkills).mockRejectedValueOnce(new Error('skills API 500: {"error":"internal"}'));
    render(<CompanySkillsTab />);
    expect(await screen.findByText('We couldn’t load the company’s skills just now. Nothing was lost.')).toBeVisible();
    expect(screen.queryByText('No skills yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Triage')).toBeVisible();
  });
});
