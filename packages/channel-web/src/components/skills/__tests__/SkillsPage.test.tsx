/** The Skills page, through the real client, with only the server stood in for (`skills-server.ts`). */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { WorkspaceRoute } from '@/lib/workspace-route';
import { SkillsPage } from '../SkillsPage';
import { shared, skill, skillsServer, type StoredSkill } from './skills-server';

let warn: MockInstance;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  vi.unstubAllGlobals();
});

function open() {
  const onNavigate = vi.fn<(route: WorkspaceRoute) => void>();
  const onTeach = vi.fn();
  render(<SkillsPage onNavigate={onNavigate} onTeach={onTeach} />);
  return { onNavigate, onTeach };
}

const ready = () => screen.findByRole('heading', { level: 1, name: 'Skills' }).then(() => screen.findAllByRole('listitem'));
const titles = () => screen.queryAllByRole('listitem').map((row) => within(row).getByRole('link').textContent);
const buttons = () => screen.queryAllByRole('button').map((b) => b.textContent);
const oneTitle = () => expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);

/** Nine. The server sends them A to Z; here they're out of order, so a page that sorted them itself would show. */
const NINE: StoredSkill[] = [
  skill('w', { title: 'Weekly update' }),
  skill('b', { title: 'Brand voice', description: 'How we write to customers' }),
  skill('m', { title: 'Meeting notes' }),
  skill('a', { title: 'Answer a review' }),
  skill('q', { title: 'Compare quotes', description: 'Price, delivery and warranty' }),
  shared('t', 'Noor Haddad', { title: 'Ticket triage' }),
  shared('r', 'Dana Kim', { title: 'Release notes', description: 'What customers see' }),
  shared('c', 'Noor Haddad', { title: 'Client brief' }),
  shared('o', null, { title: 'Offer letter' }),
];

describe('the Skills page', () => {
  it('lists yours first, then your team’s, each saying who it’s from', async () => {
    skillsServer([skill('notes', { title: 'Meeting notes' }), shared('triage', 'Noor', { title: 'Ticket triage' }), shared('offer', null, { title: 'Offer letter' })]);
    open();
    await ready();
    expect(titles()).toEqual(['Meeting notes', 'Ticket triage', 'Offer letter']);
    const team = within(screen.getByRole('region', { name: 'From your team' }));
    const [triage, offer] = team.getAllByRole('listitem');
    expect(triage).toHaveTextContent('From Noor');
    expect(offer).not.toHaveTextContent('From');
    expect(team.queryByText('Meeting notes')).toBeNull();
    expect(screen.getByText('Teach it once. All your agents will know it.')).toBeInTheDocument();
    oneTitle();
    expect(buttons()).toEqual(['Teach a skill']);
  });

  it('has no team section without a team’s skill, and no empty list without your own', async () => {
    skillsServer([skill('notes')]);
    open();
    await ready();
    expect(screen.queryByRole('heading', { name: 'From your team' })).toBeNull();
    expect(screen.getAllByRole('list')).toHaveLength(1);
  });

  it('opens a skill at its own address', async () => {
    skillsServer([skill('notes', { title: 'Meeting notes' })]);
    const { onNavigate } = open();
    await ready();
    const link = screen.getByRole('link', { name: 'Meeting notes' });
    expect(link).toHaveAttribute('href', '/workspace/skills/notes');
    fireEvent.click(link);
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'skill', id: 'notes' });
  });

  it('draws what people wrote as text', async () => {
    const nasty = '<img src=x onerror=alert(1)> **bold**';
    skillsServer([shared('x', nasty, { title: nasty, description: nasty })]);
    open();
    const [row] = await ready();
    expect(row!.querySelector('img, strong')).toBeNull();
    expect(row!.textContent!.split(nasty)).toHaveLength(4);
  });

  it('shows someone new how it works, with one thing to do', async () => {
    skillsServer([]);
    const { onTeach } = open();
    expect(await screen.findByRole('heading', { level: 1, name: 'Teach it once' })).toBeInTheDocument();
    expect(screen.getByText('Show one agent how you like something done. All your agents will know it.')).toBeInTheDocument();
    oneTitle();
    expect(buttons()).toEqual(['Teach a skill']);
    fireEvent.click(screen.getByRole('button', { name: 'Teach a skill' }));
    expect(onTeach).toHaveBeenCalledTimes(1);
  });

  it('doesn’t offer to teach when that’s off, with skills or without', async () => {
    const server = skillsServer([shared('triage', 'Noor')], { canTeach: false });
    const first = render(<SkillsPage onNavigate={vi.fn()} onTeach={vi.fn()} />);
    await ready();
    expect(buttons()).toEqual([]);
    expect(screen.queryByText(/Teach it once/)).toBeNull();
    first.unmount();
    server.skills = [];
    open();
    expect(await screen.findByText('No skills yet')).toBeInTheDocument();
    expect(screen.queryByText(/Teach it once/)).toBeNull();
    expect(buttons()).toEqual([]);
    oneTitle();
  });

  it('doesn’t offer to teach when there is no agent to teach', async () => {
    skillsServer([skill('notes')]);
    render(<SkillsPage onNavigate={vi.fn()} />);
    await ready();
    expect(buttons()).toEqual([]);
  });

  it('says so when it can’t load, and tries again', async () => {
    const server = skillsServer([skill('notes', { title: 'Meeting notes' })]);
    server.intercept = () => new Response(null, { status: 500 });
    open();
    expect(await screen.findByText('We couldn’t load your skills just now. Nothing was lost.')).toBeInTheDocument();
    oneTitle();
    expect(buttons()).toEqual(['Try again']);
    server.intercept = null;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('link', { name: 'Meeting notes' })).toBeInTheDocument();
  });

  it('has one title while it loads, and nothing to press yet', () => {
    skillsServer([]).intercept = () => new Promise(() => {});
    open();
    oneTitle();
    expect(screen.getByRole('status')).toHaveTextContent('Loading skills');
    expect(buttons()).toEqual([]);
  });
});

describe('looking for a skill', () => {
  const search = () => screen.getByRole('searchbox', { name: 'Search skills' });
  const type = (value: string) => fireEvent.change(search(), { target: { value } });

  it('comes past eight skills, yours and your team’s together', async () => {
    skillsServer(NINE.slice(0, 8));
    const { unmount } = render(<SkillsPage onNavigate={vi.fn()} />);
    await ready();
    expect(screen.queryByRole('searchbox')).toBeNull();
    unmount();
    skillsServer(NINE);
    open();
    await ready();
    expect(search()).toBeInTheDocument();
  });

  it('looks through names, descriptions and people, in both groups, and never reorders', async () => {
    skillsServer(NINE);
    open();
    await ready();
    const all = NINE.map((s) => s.title);
    expect(titles()).toEqual(all);
    type('  NOTES ');
    expect(titles()).toEqual(['Meeting notes', 'Release notes']);
    type('customers');
    expect(titles()).toEqual(['Brand voice', 'Release notes']);
    type('noor');
    expect(titles()).toEqual(['Ticket triage', 'Client brief']);
    type('');
    expect(titles()).toEqual(all);
  });

  it('takes each word by itself, wherever it is', async () => {
    skillsServer(NINE);
    open();
    await ready();
    type('triage noor');
    expect(titles()).toEqual(['Ticket triage']);
    type('customers  brand');
    expect(titles()).toEqual(['Brand voice']);
    type('brand noor');
    expect(titles()).toEqual([]);
  });

  it('says when nothing matches, and keeps the field', async () => {
    skillsServer(NINE);
    open();
    await ready();
    type(' zebra ');
    expect(screen.getByText((_t, el) => el?.tagName === 'P' && el.textContent === 'Nothing called “zebra”.')).toBeInTheDocument();
    expect(screen.queryAllByRole('listitem')).toEqual([]);
    expect(screen.queryByRole('heading', { name: 'From your team' })).toBeNull();
    expect(search()).toHaveValue(' zebra ');
    type('brand');
    expect(screen.queryByText(/Nothing called/)).toBeNull();
  });
});
