/**
 * Admin › Skills: the company's skills, and what an admin can do to them. Opening its editors, and who sees the page at
 * all, are pinned on the real App (`CompanySkillEditorPage.test`, `settings-url.test`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CompanySkillItem } from '@ax/skills';
import { HttpError, HTTP_SESSION_ENDED } from '@/lib/http';
import { deleteSkill, listSkills } from '@/lib/skills';
import { CompanySkillsTab } from '../CompanySkillsTab';

vi.mock('@/lib/skills', () => ({ listSkills: vi.fn(), deleteSkill: vi.fn() }));

const skill = (id: string, title: string, description: string, more: Partial<CompanySkillItem> = {}): CompanySkillItem => ({
  id, title, description, author: null, ...more,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(listSkills).mockResolvedValue([
    skill('weekly-report', 'Weekly <b>report</b>', '<b>Write</b> the report.'),
    skill('triage-2', 'Triage', 'Sort tickets.'),
  ]);
  vi.mocked(deleteSkill).mockResolvedValue(undefined);
});

async function openMenu(name: string): Promise<HTMLElement> {
  fireEvent.pointerDown(await screen.findByRole('button', { name: `Actions for ${name}` }), { button: 0, ctrlKey: false });
  return screen.findByRole('menu');
}

async function askToDelete(name: string): Promise<HTMLElement> {
  fireEvent.click(within(await openMenu(name)).getByRole('menuitem', { name: 'Delete' }));
  return screen.findByRole('dialog', { name: `Delete ${name}?` });
}

describe('CompanySkillsTab', () => {
  it('lists the company’s skills by name, their descriptions as text', async () => {
    render(<CompanySkillsTab />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading skills');
    const list = await screen.findByRole('list', { name: 'The company’s skills' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText('Weekly <b>report</b>')).toBeVisible();
    expect(within(list).getByText('<b>Write</b> the report.')).toBeVisible();
  });

  it('offers add, edit and delete, and nothing to install, attach, share or review', async () => {
    render(<CompanySkillsTab />);
    const menu = await openMenu('Triage');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Edit', 'Delete']);
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Add skill',
      'Actions for Weekly <b>report</b>',
      'Actions for Triage',
    ]);
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('asks before it deletes one, then drops the row and parks focus on Add skill', async () => {
    render(<CompanySkillsTab />);
    let ask = await askToDelete('Triage');
    expect(ask).toHaveTextContent('Everyone’s agents will forget it.');
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteSkill).not.toHaveBeenCalled();

    ask = await askToDelete('Triage');
    fireEvent.click(within(ask).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('Triage')).toBeNull());
    expect(deleteSkill).toHaveBeenCalledExactlyOnceWith('triage-2');
    expect(screen.getByText('Weekly <b>report</b>')).toBeVisible();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add skill' })).toHaveFocus());
  });

  it.each([
    ['an admin, here', { author: null }, 'Everyone’s agents will forget it.'],
    ['this admin', { author: 'Uma', keptBy: 'you' }, 'Everyone else’s agents will forget it. Yours keep your own version.'],
    ['Noor', { author: 'Noor', keptBy: 'author' }, 'Everyone’s agents will forget it, yours too. Noor’s agents keep Noor’s own version.'],
    ['someone we can’t name', { author: null, keptBy: 'author' }, 'Everyone’s agents will forget it, yours too. Its author’s agents keep their own version.'],
    ['someone who has left', { author: null, keptBy: 'nobody' }, 'Everyone’s agents will forget it, yours too. Whoever shared it has left, so nobody keeps it.'],
  ] as const)('says who keeps one that was added by %s', async (_who, more, words) => {
    vi.mocked(listSkills).mockResolvedValue([skill('triage', 'Triage', 'Sort tickets.', more)]);
    render(<CompanySkillsTab />);
    expect(within(await askToDelete('Triage')).getByText(words)).toBeVisible();
  });

  it.each([
    ['fails', new Error('skills API 500: {"error":"internal"}'), 'We couldn’t delete this just now. Try again.'],
    ['is refused, to someone who isn’t an admin any more,', new HttpError('/admin/skills/triage-2', 403), 'You can’t delete this skill any more.'],
    ['comes after their session ended', new HttpError('/admin/skills/triage-2', 401), HTTP_SESSION_ENDED],
  ])('a deletion that %s says so in the question, and the skill stays', async (_how, failure, words) => {
    vi.mocked(deleteSkill).mockRejectedValue(failure);
    render(<CompanySkillsTab />);
    const ask = await askToDelete('Triage');
    fireEvent.click(within(ask).getByRole('button', { name: 'Delete' }));
    expect(await within(ask).findByText(words)).toBeVisible();
    expect(ask).not.toHaveTextContent(/skills API|→/);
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
