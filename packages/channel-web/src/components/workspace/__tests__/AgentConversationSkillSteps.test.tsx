/** The skills a reply used, in the line above it: what the closed line counts, and a row for each once it is open. */
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { shared, skill as own, skillsServer, type StoredSkill } from '@/components/skills/__tests__/skills-server';
import { liveReplyMessages, type LiveSegment } from '@/lib/live-segments';
import { shapeSteps, type WorkspaceToolCall } from '@/lib/workspace-steps';
import type { ThreadMessage } from '@/lib/workspace-types';
import { AgentConversation } from '../AgentConversation';

let warn: MockInstance;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  window.history.replaceState(null, '', '/workspace/agents/juniper');
});
afterEach(() => {
  warn.mockRestore();
  vi.unstubAllGlobals();
});

const AGENT = { id: 'juniper', name: 'Juniper', state: 'resting' as const, now: null, counter: null, startedAt: null, stoppedReason: null };

let calls = 0;
const call = (name: string, over: Partial<WorkspaceToolCall> = {}): WorkspaceToolCall => ({ id: `c${++calls}`, name, status: 'done', ...over });
const skill = (id: string, over: Partial<WorkspaceToolCall> = {}) => call('Skill', { skill: id, ...over });
const bash = (over: Partial<WorkspaceToolCall> = {}) => call('Bash', { detail: 'ls', ...over });

/** One turn of the agent's: these words, then these calls. Live while `at` is ''. */
function turn(of: WorkspaceToolCall[], { id = 't1', text = '', at = '2026-12-25T10:00:00.000Z' } = {}): ThreadMessage {
  const panel = shapeSteps(of)!;
  return { kind: 'steps', id, text, at, stepsLabel: panel.label, steps: panel.steps };
}

function view(thread: ThreadMessage[], over: Partial<ComponentProps<typeof AgentConversation>> = {}) {
  return (
    <AgentConversation
      agent={AGENT}
      thread={thread}
      conversationId="chat-1"
      decisions={[]}
      readOnly={false}
      // As the page has it: at work for as long as a reply has no time.
      streaming={thread.some((m) => 'at' in m && m.at === '')}
      onSend={vi.fn()}
      onApprove={vi.fn()}
      onDismiss={vi.fn()}
      onUndo={vi.fn()}
      approvalRead="ok"
      onRetryApprovals={vi.fn()}
      grants={[]}
      onGrantResolved={vi.fn()}
      onGranted={vi.fn(async () => true)}
      {...over}
    />
  );
}

const TEAM: StoredSkill[] = [
  own('friday-client-update', { title: 'Friday client update' }),
  shared('ticket-triage', 'Noor Haddad', { title: 'Ticket triage' }),
  shared('brand-voice', 'Dana Kim', { title: 'Brand voice' }),
  own('meeting-notes', { title: 'Meeting notes' }),
  shared('help-page', null, { title: 'Help page' }),
];

const READ = 'GET /api/skills';
const reads = (server: ReturnType<typeof skillsServer>) => server.requests.filter((r) => r === READ).length;
/** Until the answers there are have come in. */
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });

async function show(thread: ThreadMessage[], { skills = TEAM, ...over }: { skills?: StoredSkill[] } & Partial<ComponentProps<typeof AgentConversation>> = {}) {
  const server = skillsServer(skills);
  const drawn = render(view(thread, over));
  await settle();
  return { server, ...drawn };
}

const line = (n = 0): HTMLElement => screen.getAllByTestId('workspace-steps')[n]!;
const closed = (n = 0): HTMLElement => within(line(n)).getAllByRole('button')[0]!;
/** The rows of an open list, not the ones inside a row. */
const rowsOf = (list: HTMLElement): HTMLElement[] => [...list.children] as HTMLElement[];
/** What each row says. Opens the line first. */
function rows(n = 0): string[] {
  if (closed(n).getAttribute('aria-expanded') === 'false') fireEvent.click(closed(n));
  return rowsOf(within(line(n)).getAllByRole('list')[0]!).map((li) => li.textContent);
}
/** What a row holds, once it is open. */
function inside(name: string): string[] {
  const button = within(line()).getByRole('button', { name });
  fireEvent.click(button);
  return rowsOf(within(button.closest('li')!).getByRole('list')).map((li) => li.textContent);
}

describe('the skills a reply used', () => {
  it('are counted first in the closed line, and each has a row where it was first used', async () => {
    await show([turn([bash(), skill('friday-client-update'), bash(), bash(), skill('ticket-triage')])]);
    expect(closed()).toHaveAccessibleName('Used 2 skills, ran 3 commands');
    expect(rows()).toEqual(['Ran a command', 'Used Friday client update', 'Ran 2 commands', 'Used Ticket triage, from Noor Haddad']);
  });

  it('link to their pages by name, and a row with a link is no button', async () => {
    await show([turn([bash(), skill('ticket-triage'), skill('friday-client-update')])]);
    rows();
    const link = screen.getByRole('link', { name: 'Ticket triage' });
    expect(link).toHaveAttribute('href', '/workspace/skills/ticket-triage');
    expect(within(link.closest('li')!).queryByRole('button')).toBeNull();
    // Another tab is the browser's to open. This page only notes that nobody stopped it, because jsdom can't.
    let stopped: boolean | undefined;
    document.addEventListener('click', (e) => { stopped = e.defaultPrevented; e.preventDefault(); }, { once: true });
    fireEvent.click(link, { metaKey: true });
    expect(stopped).toBe(false);
    expect(window.location.pathname).toBe('/workspace/agents/juniper');
    fireEvent.click(link);
    expect(window.location.pathname).toBe('/workspace/skills/ticket-triage');
  });

  it('say who wrote them only when that is somebody else we know', async () => {
    const mine = own('my-own', { title: 'My own', author: 'Vinay Pulim' });
    await show([turn([bash(), skill('meeting-notes'), skill('help-page'), skill('my-own')])], { skills: [...TEAM, mine] });
    expect(rows()).toEqual(['Ran a command', 'Used Meeting notes', 'Used Help page', 'Used My own']);
  });

  it('don’t say it twice when the title already does', async () => {
    const LONG = 'Alexandria Konstantinopoulos-Featherstonehaugh-Wellington-Smythe';
    await show([turn([bash(), skill('meeting-notes'), skill('notes-company'), skill('notes-company-2')])], {
      skills: [
        own('meeting-notes', { title: 'Meeting notes' }),
        shared('notes-company', 'Noor Haddad', { title: 'Meeting notes (Noor Haddad)' }),
        // The server shortens a name that doesn't fit.
        shared('notes-company-2', LONG, { title: `Meeting n… (${LONG.slice(0, 40)}…)` }),
      ],
    });
    // Two with one title, told apart by whose they are.
    expect(rows()).toEqual(['Ran a command', 'Used Meeting notes', 'Used Meeting notes (Noor Haddad)', `Used Meeting n… (${LONG.slice(0, 40)}…)`]);
  });

  it('still say it when the title has something else in brackets', async () => {
    await show([turn([bash(), skill('a'), skill('b')])], {
      skills: [shared('a', 'Noor', { title: 'Triage (urgent)' }), shared('b', 'Noor', { title: 'Triage (Dana…)' })],
    });
    expect(rows()).toEqual(['Ran a command', 'Used Triage (urgent), from Noor', 'Used Triage (Dana…), from Noor']);
  });

  it('count and show once, however often they were opened', async () => {
    await show([turn([skill('ticket-triage'), bash(), skill('ticket-triage'), bash(), skill('ticket-triage')])]);
    expect(closed()).toHaveAccessibleName('Used a skill, ran 2 commands');
    expect(rows()).toEqual(['Used Ticket triage, from Noor Haddad', 'Ran 2 commands']);
  });

  it('stay out of the agent’s own summaries, which keep their place and their other steps', async () => {
    await show([
      turn([
        skill('ticket-triage', { intent: 'Sorting the tickets.' }),
        bash(),
        skill('brand-voice'),
        call('Read', { detail: 'a.ts' }),
        skill('friday-client-update', { intent: 'Getting the update’s steps.' }),
      ]),
    ]);
    expect(rows()).toEqual(['Used Ticket triage, from Noor Haddad', 'Sorting the tickets.', 'Used Brand voice, from Dana Kim', 'Used Friday client update']);
    expect(inside('Sorting the tickets.')).toEqual(['ls', 'Read a.ts']);
  });

  it('are one closed row when there are more than three, and open to their names in order', async () => {
    const five = ['ticket-triage', 'friday-client-update', 'brand-voice', 'meeting-notes', 'help-page'].map((id) => skill(id));
    await show([turn([bash(), five[0]!, five[1]!, bash(), five[2]!, five[3]!, five[4]!, skill('ticket-triage')])]);
    expect(closed()).toHaveAccessibleName('Used 5 skills, ran 2 commands');
    expect(rows()).toEqual(['Ran a command', 'Used 5 skills', 'Ran a command']);
    expect(inside('Used 5 skills')).toEqual(['Ticket triage, from Noor Haddad', 'Friday client update', 'Brand voice, from Dana Kim', 'Meeting notes', 'Help page']);
    expect(screen.getByRole('link', { name: 'Help page' })).toBeInTheDocument();
  });

  it('keep a row each when there are three, however often each was opened', async () => {
    await show([turn([skill('ticket-triage'), skill('brand-voice'), skill('ticket-triage'), skill('help-page'), bash()])]);
    expect(rows()).toHaveLength(4);
  });

  it('are just names when there is nothing else, and never folded again', async () => {
    const all = ['ticket-triage', 'friday-client-update', 'brand-voice', 'meeting-notes', 'help-page'];
    await show([turn(all.map((id) => skill(id)))]);
    expect(closed()).toHaveAccessibleName('Used 5 skills');
    expect(rows()).toEqual(['Ticket triage, from Noor Haddad', 'Friday client update', 'Brand voice, from Dana Kim', 'Meeting notes', 'Help page']);
    expect(within(line()).getAllByRole('button')).toHaveLength(1);
  });

  it('show in the stretch that opened them', async () => {
    await show([
      turn([skill('ticket-triage')], { id: 't1', text: 'Let me look.' }),
      turn([bash()], { id: 't2', text: 'Now the numbers.' }),
      turn([skill('ticket-triage'), skill('brand-voice')], { id: 't3', text: 'And the words.' }),
      { kind: 'agent', id: 't4', text: 'Done.', at: '2026-12-25T10:00:09.000Z' },
    ]);
    expect([0, 1, 2].map((n) => closed(n).textContent)).toEqual(['Used a skill', 'Ran a command', 'Used 2 skills']);
    expect(rows(0)).toEqual(['Ticket triage, from Noor Haddad']);
    expect(rows(2)).toEqual(['Ticket triage, from Noor Haddad', 'Brand voice, from Dana Kim']);
  });
});

describe('a skill that didn’t open', () => {
  it('keeps a marked row of its own, and isn’t counted', async () => {
    await show([turn([bash({ intent: 'Looking around.' }), skill('ticket-triage', { status: 'failed' }), bash()])]);
    expect(closed()).toHaveAccessibleName('Ran 2 commands');
    expect(rows()).toEqual(['Looking around.', "Using Ticket triage — didn't finish"]);
    const row = screen.getByRole('link', { name: 'Ticket triage' }).closest('li')!;
    expect(row.querySelector('[data-tone="danger"]')).not.toBeNull();
  });

  it('and then did has both rows', async () => {
    await show([turn([skill('ticket-triage', { status: 'failed' }), skill('ticket-triage')])]);
    expect(closed()).toHaveAccessibleName('Used a skill');
    // It is among other rows, so it says what happened to it.
    expect(rows()).toEqual(["Using Ticket triage — didn't finish", 'Used Ticket triage, from Noor Haddad']);
  });

  it('and is the only step names itself in the closed line, in the page’s words', async () => {
    await show([turn([skill('ticket-triage', { status: 'failed' })])], { skills: [shared('ticket-triage', 'Noor', { title: 'Tickets — urgent first' })] });
    expect(closed()).toHaveTextContent(/^Using Tickets — urgent first — didn't finish$/);
    expect(closed().querySelector('[data-tone]')).toBeNull();
  });

  it('and was tried twice doesn’t read as if it was used', async () => {
    const twice = [skill('ticket-triage', { status: 'failed' }), skill('ticket-triage', { status: 'failed' })];
    await show([turn(twice)], { skills: [own('ticket-triage', { title: 'Tickets — urgent first' })] });
    expect(closed()).toHaveTextContent(/^Using Tickets — urgent first — didn't finish$/);
  });

  it('because it waits is marked in the closed line too', async () => {
    await show([turn([skill('brand-voice'), skill('ticket-triage', { status: 'waiting' })])]);
    expect(closed()).toHaveAccessibleName('Used a skill, 1 waiting for you');
    expect(closed().querySelector('[data-tone="warning"]')).not.toBeNull();
    expect(rows()).toEqual(['Used Brand voice, from Dana Kim', 'Using Ticket triage — waiting for you']);
  });

  it('is never folded away with the ones that did', async () => {
    const four = ['ticket-triage', 'friday-client-update', 'brand-voice', 'meeting-notes'].map((id) => skill(id));
    await show([turn([...four, skill('help-page', { status: 'failed' })])]);
    expect(rows()).toEqual(['Used 4 skills', "Using Help page — didn't finish"]);
  });
});

describe('while the agent works', () => {
  const live = (of: WorkspaceToolCall[]) => turn(of, { id: 'pending-agent-0', at: '' });

  it('the line names the skill, by the name it has now', async () => {
    await show([live([bash(), skill('friday-client-update', { status: 'running' })])], { skills: [own('friday-client-update', { title: 'Weekly note to clients' })] });
    expect(closed()).toHaveTextContent(/^Using Weekly note to clients…$/);
    // The line is a button already.
    expect(within(closed()).queryByRole('link')).toBeNull();
    expect(rows()).toEqual(['Ran a command', 'Using Weekly note to clients — in progress']);
  });

  it('the agent’s own words win', async () => {
    await show([live([skill('friday-client-update', { status: 'running', intent: 'Getting the client’s week together.' })])]);
    expect(closed()).toHaveAccessibleName('Getting the client’s week together.');
    expect(rows()).toEqual(['Using Friday client update — in progress']);
  });
});

describe('an open line that goes on', () => {
  const live = (of: WorkspaceToolCall[]) => [turn(of, { id: 'pending-agent-0', at: '' })];
  const recall = (over: Partial<WorkspaceToolCall> = {}) => call('memory_recall', { id: 'm', phrase: 'Searching memory', ...over });
  const ran = (id: string, over: Partial<WorkspaceToolCall> = {}) => bash({ id, detail: `ls ${id}`, ...over });
  /** In the list: the line itself may say the same. */
  const button = (name: string | RegExp) => within(within(line()).getAllByRole('list')[0]!).getByRole('button', { name });

  it('keeps the rows under one that goes away, and what was open in them', async () => {
    const { rerender } = await show(live([recall({ status: 'running' }), ran('1'), ran('2'), skill('ticket-triage')]));
    rows();
    fireEvent.click(button('Ran 2 commands'));
    const [commands, link] = [button('Ran 2 commands'), screen.getByRole('link')];
    link.focus();
    rerender(view(live([recall(), ran('1'), ran('2'), skill('ticket-triage')])));
    expect(rows()).toEqual(['Ran 2 commandsls 1ls 2', 'Used Ticket triage, from Noor Haddad']);
    expect(button('Ran 2 commands')).toBe(commands);
    expect(screen.getByRole('link')).toBe(link);
    expect(link).toHaveFocus();
  });

  it('keeps a row from its start to its end', async () => {
    const { rerender } = await show(live([ran('1', { status: 'running' }), skill('ticket-triage', { id: 's', status: 'running' })]));
    rows();
    fireEvent.click(button(/in progress/));
    const link = screen.getByRole('link');
    link.focus();
    rerender(view(live([ran('1'), skill('ticket-triage', { id: 's' })])));
    expect(rows()).toEqual(['Ran a commandls 1', 'Used Ticket triage, from Noor Haddad']);
    expect(screen.getByRole('link')).toBe(link);
    expect(link).toHaveFocus();
  });

  it('keeps the other rows when the fourth skill folds the ones before it', async () => {
    const three = ['ticket-triage', 'brand-voice', 'meeting-notes'].map((id) => skill(id));
    const { rerender } = await show(live([...three, ran('1'), ran('2')]));
    rows();
    fireEvent.click(button('Ran 2 commands'));
    const commands = button('Ran 2 commands');
    rerender(view(live([...three, ran('1'), ran('2'), skill('help-page')])));
    expect(rows()).toEqual(['Used 4 skills', 'Ran 2 commandsls 1ls 2']);
    expect(button('Ran 2 commands')).toBe(commands);
  });

  describe('while the reply streams in', () => {
    /** The reply so far: words, then the commands that followed them. */
    const streamed = (...said: Array<[text: string, ...ids: string[]]>) =>
      liveReplyMessages(said.map(([text, ...callIds]): LiveSegment => ({ text, callIds })), said.flatMap(([, ...ids]) => ids.map((id) => ran(id))));
    /** Opens the line and puts the keyboard on it. What comes back says it is still the one line, open and focused. */
    const hold = () => {
      fireEvent.click(closed());
      const held = closed();
      held.focus();
      return () => {
        expect(screen.getAllByTestId('workspace-steps')).toHaveLength(1);
        expect(closed()).toBe(held);
        expect(held).toHaveFocus();
        expect(held).toHaveAttribute('aria-expanded', 'true');
      };
    };

    it.each(['', 'Let me look.'])('blank lines between two commands leave the line alone, after "%s"', async (words) => {
      const { rerender } = await show(streamed([words, '1']));
      const same = hold();
      rerender(view(streamed([words, '1'], ['\n\n'])));
      same();
      rerender(view(streamed([words, '1'], ['\n\n', '2'])));
      same();
      expect(rows()).toEqual(['Ran 2 commands']);
      // Words that begin with them are said once, and close nothing.
      rerender(view(streamed([words, '1'], ['\n\n', '2'], ['\n\nAll good.'])));
      same();
      expect(screen.getAllByText('All good.')).toHaveLength(1);
    });

    it('a turn that goes on from a stored reply leaves its line alone, to the end', async () => {
      const stored = turn([ran('1')], { text: 'Let me look.' });
      const { rerender } = await show([stored]);
      const same = hold();
      rerender(view([stored, ...streamed(['', '2'])]));
      same();
      rerender(view([stored, ...streamed(['', '2'], ['All good.'])]));
      same();
      rerender(view([stored, turn([ran('2')], { id: 't2' }), { kind: 'agent', id: 't3', text: 'All good.', at: '2026-12-25T10:01:00.000Z' }]));
      same();
      expect(screen.getAllByText('All good.')).toHaveLength(1);
    });

    it('a search nobody sees leaves only the words after it', async () => {
      await show(liveReplyMessages([{ text: '', callIds: ['m'] }, { text: 'Hello.', callIds: [] }], [recall()]));
      expect(screen.getByText('Hello.')).toBeInTheDocument();
      expect(screen.queryByTestId('workspace-steps')).toBeNull();
    });

    it('the row that was open is the one that stays open, also after a search nobody sees', async () => {
      const stored = turn([ran('1')]);
      const [search, look, run] = [recall(), call('Grep', { id: 'g', detail: 'refund' }), ran('2')];
      const { rerender } = await show([stored, ...liveReplyMessages([{ text: '', callIds: ['m'] }, { text: '\n\n', callIds: ['g', '2'] }], [search, look, run])]);
      rows();
      fireEvent.click(within(rowsOf(within(line()).getAllByRole('list')[0]!)[2]!).getByRole('button'));
      const before = rows();
      expect(before[2]).toContain('ls 2');
      rerender(view([stored, turn([search], { id: 't2' }), turn([look, run], { id: 't3' })]));
      expect(rows()).toEqual(before);
    });
  });

  it('keeps a step open inside the agent’s summary when it is done', async () => {
    const lookup = (status: WorkspaceToolCall['status']) =>
      call('Grep', { id: 'g', detail: 'refund', intent: 'Looking for the refund rule.', status });
    const { rerender } = await show(live([lookup('running'), ran('1', { status: 'running' })]));
    rows();
    fireEvent.click(button('Looking for the refund rule.'));
    const inner = () => within(within(line()).getAllByRole('list')[1]!).getByRole('button');
    fireEvent.click(inner());
    const step = inner();
    rerender(view(live([lookup('done'), ran('1', { status: 'running' })])));
    expect(inner()).toBe(step);
    expect(step).toHaveAttribute('aria-expanded', 'true');
  });

  it('tells a summary from the skill it came with', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await show(live([skill('ticket-triage', { intent: 'Sorting the tickets.' }), ran('1')]));
    expect(rows()).toEqual(['Used Ticket triage, from Noor Haddad', 'Sorting the tickets.']);
    // Two rows with one key: React says so, and may draw one twice.
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('keeps a group open while it grows', async () => {
    const { rerender } = await show(live([ran('1'), ran('2'), skill('ticket-triage')]));
    rows();
    fireEvent.click(button('Ran 2 commands'));
    rerender(view(live([ran('1'), ran('2'), ran('3'), skill('ticket-triage')])));
    expect(rows()).toEqual(['Ran 3 commandsls 1ls 2ls 3', 'Used Ticket triage, from Noor Haddad']);
  });

  it('keeps the agent’s summary when the search it began with is over', async () => {
    const why = { intent: 'Checking what we know.' };
    const { rerender } = await show(live([recall({ status: 'running', ...why }), ran('1'), ran('2', { status: 'running' })]));
    rows();
    fireEvent.click(button('Checking what we know.'));
    const summary = button('Checking what we know.');
    rerender(view(live([recall(why), ran('1'), ran('2')])));
    expect(button('Checking what we know.')).toBe(summary);
    expect(rows()).toEqual(['Checking what we know.ls 1ls 2']);
  });
});

describe('the names', () => {
  const NAMELESS = [own('meeting-notes', { title: 'Meeting notes' })];

  it('are read once for a chat, and only when it used a skill', async () => {
    const { server, rerender } = await show([turn([bash()])]);
    expect(reads(server)).toBe(0);
    const first = turn([skill('ticket-triage')], { id: 'a' });
    rerender(view([first]));
    await settle();
    expect(reads(server)).toBe(1);
    // One the list has already, and the same ones again.
    rerender(view([first, turn([skill('brand-voice'), skill('ticket-triage')], { id: 'b' })]));
    await settle();
    expect(reads(server)).toBe(1);
  });

  it('are read again for a skill the list doesn’t have, once', async () => {
    const { server, rerender } = await show([turn([skill('meeting-notes')], { id: 'a' })], { skills: [...NAMELESS] });
    server.skills.push(own('just-taught', { title: 'Taught a minute ago' }));
    const next = turn([bash(), skill('just-taught', { status: 'running' })], { id: 'pending-agent-0', at: '' });
    const user: ThreadMessage = { kind: 'user', id: 'u', text: 'Now this' };
    rerender(view([turn([skill('meeting-notes')], { id: 'a' }), user, next]));
    await settle();
    expect(reads(server)).toBe(2);
    expect(closed(1)).toHaveTextContent(/^Using Taught a minute ago…$/);
    // And one it doesn't have then either isn't asked for over and over.
    for (const id of ['x', 'y', 'z']) {
      rerender(view([turn([skill('nobody-has-it')], { id })]));
      await settle();
    }
    expect(reads(server)).toBe(3);
  });

  it('are read one list at a time', async () => {
    const server = skillsServer(TEAM);
    let answer!: () => void;
    const waits = new Promise<null>((resolve) => { answer = () => resolve(null); });
    server.intercept = () => waits;
    const { rerender } = render(view([turn([skill('ticket-triage')], { id: 'a' })]));
    rerender(view([turn([skill('ticket-triage'), skill('brand-voice')], { id: 'a' })]));
    await settle();
    expect(reads(server)).toBe(1);
    answer();
    await settle();
    expect(reads(server)).toBe(1);
    expect(rows()).toEqual(['Ticket triage, from Noor Haddad', 'Brand voice, from Dana Kim']);
  });

  const plain = async (server: ReturnType<typeof skillsServer>) => {
    render(view([turn([bash(), skill('ticket-triage')])]));
    await settle();
    expect(reads(server)).toBe(1);
    expect(closed()).toHaveAccessibleName('Used a skill, ran a command');
    expect(rows()).toEqual(['Ran a command', 'Used Ticket triage']);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  };

  it('are what the id says for a skill that is gone', async () => {
    await plain(skillsServer(NAMELESS));
  });

  it('are what the id says when the list can’t be read, and the log has no name in it', async () => {
    const server = skillsServer(TEAM);
    server.intercept = (_method, path) => (path === '/api/skills' ? new Response(null, { status: 500 }) : null);
    await plain(server);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/triage/i);
  });

  it('are asked for once more in the next chat when they couldn’t be read, and not over and over', async () => {
    const server = skillsServer(TEAM);
    let down = true;
    server.intercept = (_method, path) => (down && path === '/api/skills' ? new Response(null, { status: 500 }) : null);
    const thread = [turn([bash(), skill('ticket-triage')])];
    const { rerender } = render(view(thread));
    await settle();
    rerender(view([turn([bash(), skill('ticket-triage'), bash()])]));
    await settle();
    expect(reads(server)).toBe(1);
    rerender(view(thread, { conversationId: 'chat-2' }));
    await settle();
    expect(reads(server)).toBe(2);
    down = false;
    rerender(view(thread, { conversationId: 'chat-1' }));
    await settle();
    expect(reads(server)).toBe(3);
    expect(rows()).toEqual(['Ran a command', 'Used Ticket triage, from Noor Haddad']);
    // Now that they are known, no chat asks again.
    rerender(view(thread, { conversationId: 'chat-2' }));
    await settle();
    expect(reads(server)).toBe(3);
  });

  it('are what the id says until the list is there, then change where they are', async () => {
    const server = skillsServer(TEAM);
    let answer!: () => void;
    const waits = new Promise<null>((resolve) => { answer = () => resolve(null); });
    server.intercept = () => waits;
    render(view([turn([bash(), skill('ticket-triage')])]));
    expect(rows()).toEqual(['Ran a command', 'Used Ticket triage']);
    answer();
    await waitFor(() => expect(rows()).toEqual(['Ran a command', 'Used Ticket triage, from Noor Haddad']));
  });

  it('are what the id says in a chat from somewhere else, whose ids may be somebody else’s', async () => {
    const thread = [turn([bash(), skill('ticket-triage')])];
    const elsewhere = { readOnly: true, readOnlyNote: 'Reply in Slack.' };
    const { server, rerender } = await show(thread, elsewhere);
    const plainly = () => {
      expect(rows()).toEqual(['Ran a command', 'Used Ticket triage']);
      expect(screen.queryByRole('link')).toBeNull();
    };
    expect(reads(server)).toBe(0);
    plainly();
    // Also right after one of our own chats, when the names are known.
    rerender(view(thread));
    await settle();
    expect(rows()).toEqual(['Ran a command', 'Used Ticket triage, from Noor Haddad']);
    rerender(view(thread, elsewhere));
    plainly();
  });
});

describe('a name somebody else wrote', () => {
  const HOSTILE = '<img src=x onerror=alert(1)> **b** [x](javascript:alert(1))';

  it('is text, and in no attribute', async () => {
    await show([turn([bash(), skill('ticket-triage'), skill('brand-voice', { status: 'failed' })])], {
      skills: [shared('ticket-triage', HOSTILE, { title: HOSTILE }), shared('brand-voice', 'Dana', { title: HOSTILE })],
    });
    expect(rows()).toEqual(['Ran a command', `Used ${HOSTILE}, from ${HOSTILE}`, `Using ${HOSTILE} — didn't finish`]);
    expect(line().querySelector('img, b, strong, script')).toBeNull();
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/workspace/skills/ticket-triage', '/workspace/skills/brand-voice']);
    const holding = [...line().querySelectorAll('*')].flatMap((el) => el.getAttributeNames().filter((name) => (el.getAttribute(name) ?? '').includes('alert')));
    expect(holding).toEqual([]);
  });

  it('can’t turn the line around it, and keeps its own direction', async () => {
    await show([turn([skill('ticket-triage', { status: 'running' }), skill('brand-voice'), bash()], { at: '' })], {
      skills: [shared('ticket-triage', 'נור', { title: 'מיון פניות' }), shared('brand-voice', 'Dana\u202E\nKim', { title: 'Brand\u202Eeciov' })],
    });
    const isolated = [...line().querySelectorAll('bdi')].map((b) => b.textContent);
    expect(isolated).toEqual(['מיון פניות']);
    expect(rows()).toEqual(['Using מיון פניות — in progress', 'Used Brand eciov, from Dana Kim', 'Ran a command']);
    expect([...line().querySelectorAll('li bdi')].map((b) => b.textContent)).toEqual(['מיון פניות', 'Brand eciov', 'Dana Kim']);
  });

  it('is found in its sentence even when the sentence starts the same way', async () => {
    await show([turn([bash(), skill('u')])], { skills: [own('u', { title: 'Used' })] });
    rows();
    expect(screen.getByRole('link', { name: 'Used' }).closest('li')).toHaveTextContent('Used Used');
    expect(screen.getByRole('link', { name: 'Used' }).previousSibling?.textContent).toBe('Used ');
  });
});

describe('memories', () => {
  const recall = (over: Partial<WorkspaceToolCall> = {}) => call('memory_recall', { phrase: 'Searching memory', ...over });

  it('have no row and no count once they are found', async () => {
    await show([turn([recall(), skill('ticket-triage'), bash(), recall(), bash()])]);
    expect(closed()).toHaveAccessibleName('Used a skill, ran 2 commands');
    expect(rows()).toEqual(['Used Ticket triage, from Noor Haddad', 'Ran 2 commands']);
  });

  it('leave a reply that did nothing else without a line', async () => {
    await show([turn([recall()], { text: 'Let me think.' }), { kind: 'agent', id: 't2', text: 'It was Tuesday.', at: '2026-12-25T10:00:09.000Z' }]);
    expect(screen.queryByTestId('workspace-steps')).toBeNull();
    expect(screen.getByText('It was Tuesday.')).toBeInTheDocument();
  });

  it('keep a row when that went wrong', async () => {
    await show([turn([recall({ status: 'failed' }), bash()])]);
    expect(rows()).toEqual(["Searching memory — didn't finish", 'Ran a command']);
  });
});
