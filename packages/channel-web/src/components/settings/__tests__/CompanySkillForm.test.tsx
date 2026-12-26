/**
 * Writing a company skill: through the real client, with only the server stood in for. How the page is reached and left
 * is in `CompanySkillEditorPage.test`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast, ToastRegion } from '@project-ax/ui';
import type { CompanySkill } from '@ax/skills';
import { LeaveGuardHost } from '@/lib/leave-guard';
import { CompanySkillEditorPage } from '../CompanySkillEditorPage';
import { CHANGED, companySkill, companySkillsServer, refusal, REST, UNCHECKED, UNSAFE } from './company-skills-server';

let waited = 0;
/** Half a second later. What changed just now no longer holds a press up. */
const later = () => void (waited += 500);
beforeEach(() => {
  toast.dismissAll();
  // It stands still, so that a slow test isn't a late press. In whole milliseconds, or half a second could add up to less.
  const start = Math.round(performance.now());
  vi.spyOn(performance, 'now').mockImplementation(() => start + waited);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  window.history.replaceState(null, '', '/workspace/settings/skills/workspace/new');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const page = (route: Parameters<typeof CompanySkillEditorPage>[0]['route']) =>
  render(
    <>
      <CompanySkillEditorPage route={route} />
      <LeaveGuardHost />
      <ToastRegion />
    </>,
  );
async function edit(skill: CompanySkill = companySkill()) {
  const server = companySkillsServer(skill);
  page({ kind: 'workspace-skill-edit', skillId: skill.id });
  await screen.findByRole('heading', { level: 1, name: `Edit ${skill.title}` });
  return server;
}
function add() {
  const server = companySkillsServer(null);
  page({ kind: 'workspace-skill-new' });
  return server;
}

const box = (name: string) => screen.getByRole<HTMLTextAreaElement>('textbox', { name });
const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } });
const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => fireEvent.click(button(name));
const openAdvanced = () => press('Advanced');
const raw = () => screen.getByRole('checkbox', { name: 'Edit the raw text' });
const said = async (text: string) => {
  const found = await screen.findByText(text);
  await waitFor(() => expect(document.activeElement).toHaveTextContent(text));
  return found;
};
const saved = (title: string) => waitFor(() => expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(title));
const nothingSaved = () => expect(screen.getByRole('region', { name: 'Notifications' })).not.toHaveTextContent(/saved|added/);
const settled = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
const fill = () => {
  type('Name', 'Phone triage');
  type('What it’s for', 'Sort calls.');
  type('How to do it', 'Pick up.');
};
const DANAS = companySkill({ bodyMd: 'Dana’s steps.', revision: 'two' });
const SOMEONE_ELSE = 'Someone else changed this skill while you had it open, so nothing was saved.';
const GONE = 'This skill is gone: someone deleted it or stopped sharing it. Nothing was saved. What you wrote is still here.';

describe('adding a skill', () => {
  it('asks for a name, what it’s for and how to do it, and says nothing of an id', async () => {
    const server = add();
    expect(screen.getAllByRole('textbox').map((t) => t.getAttribute('aria-label') ?? (t as HTMLInputElement).labels?.[0]?.textContent)).toEqual([
      'Name', 'What it’s for', 'How to do it',
    ]);
    expect(screen.getByText('Every agent will know it.')).toBeVisible();
    expect([box('Name').maxLength, box('What it’s for').maxLength]).toEqual([60, 240]);
    fill();
    openAdvanced();
    expect(screen.queryByText(/\bid\b/)).toBeNull();
    press('Add skill');
    await saved('Skill added');
    expect(server.writes).toEqual([
      { method: 'POST', id: null, skillMd: '---\ntitle: Phone triage\ndescription: Sort calls.\n---\nPick up.', files: [] },
    ]);
  });

  it.each(['Name', 'What it’s for', 'How to do it'])('waits for one without %s', (missing) => {
    add();
    fill();
    expect(button('Add skill')).toBeEnabled();
    type(missing, '  ');
    expect(button('Add skill')).toBeDisabled();
  });

  it('sends one while it is being sent, and nothing can be typed then', async () => {
    const server = add();
    let go = () => {};
    server.hold = new Promise((resolve) => (go = resolve));
    fill();
    press('Add skill');
    press('Add skill');
    fireEvent.submit(box('Name').form!);
    await settled();
    expect(server.writes).toHaveLength(1);
    expect(box('How to do it')).toHaveAttribute('readonly');
    expect(button('Cancel')).toBeDisabled();
    await act(async () => go());
    await saved('Skill added');
  });

  it('a name that is taken is said beside it, with the keyboard there, until it is another one', async () => {
    const server = add();
    const taken = 'The company already has a skill called “Phone triage”.';
    server.refuse = [refusal(409, 'title-taken', taken)];
    fill();
    press('Add skill');
    await waitFor(() => expect(box('Name')).toHaveAccessibleDescription(taken));
    await waitFor(() => expect(box('Name')).toHaveFocus());
    nothingSaved();
    type('What it’s for', 'Sort calls quickly.');
    expect(screen.getByText(taken)).toBeVisible();
    type('Name', 'Calls');
    expect(screen.queryByText(taken)).toBeNull();
    press('Add skill');
    await saved('Skill added');
  });
});

describe('an Add we got no answer to', () => {
  const taken = (title: string) => `The company already has a skill called “${title}”.`;
  const refused = (title: string) => refusal(409, 'title-taken', taken(title));
  const MAYBE_YOURS = ' It may be yours, from when we got no answer. Look for it in Admin › Skills.';
  const NO_ANSWER = 'We couldn’t save this just now. Try again.';

  it.each([
    ['is offline', 'offline' as const],
    ['breaks', refusal(502, 'x', 'Bad gateway')],
    ['takes too long', { status: 408, error: 'timeout' }],
  ])('may have worked, when the server %s: a name that is taken then may be theirs', async (_what, first) => {
    const server = add();
    server.refuse = [first, refused('Phone triage'), refused('Phone triage')];
    fill();
    press('Add skill');
    await said(NO_ANSWER);
    // They may have looked around in it meanwhile.
    type('How to do it', 'Pick up at once.');
    type('Name', 'Phone triage ');
    press('Add skill');
    await waitFor(() => expect(box('Name')).toHaveAccessibleDescription(taken('Phone triage') + MAYBE_YOURS));
    // In the raw text there is no field to say it beside.
    openAdvanced();
    fireEvent.click(raw());
    press('Add skill');
    await said(taken('Phone triage') + MAYBE_YOURS);
  });

  it('says nothing about another name, or one that was turned down', async () => {
    const server = add();
    server.refuse = [refused('Phone triage'), refused('Phone triage'), 'offline', refused('Phone triage'), refused('Calls')];
    fill();
    press('Add skill');
    await waitFor(() => expect(box('Name')).toHaveAccessibleDescription(taken('Phone triage')));
    press('Add skill');
    await waitFor(() => expect(server.writes).toHaveLength(2));
    await settled();
    expect(box('Name')).toHaveAccessibleDescription(taken('Phone triage'));
    press('Add skill');
    await said(NO_ANSWER);
    // It was somebody else's before that, so that Add can't have worked.
    press('Add skill');
    await waitFor(() => expect(box('Name')).toHaveAccessibleDescription(taken('Phone triage')));
    type('Name', 'Calls');
    press('Add skill');
    await waitFor(() => expect(box('Name')).toHaveAccessibleDescription(taken('Calls')));
  });
});

describe('editing one', () => {
  it('shows its name and not its id, and sends what changed with the version it was opened with', async () => {
    const server = await edit();
    expect([box('Name').value, box('What it’s for').value, box('How to do it').value]).toEqual([
      'Ticket triage', 'Sort new tickets.', 'Read the whole thread.',
    ]);
    expect(screen.getByText('Everyone gets your change as soon as you save.')).toBeVisible();
    expect(screen.queryByText(/ticket-triage/)).toBeNull();
    openAdvanced();
    expect(screen.getByText('Agents know this skill by its id, ticket-triage. That stays the same when you rename it.')).toBeVisible();
    type('Name', 'Phone triage');
    press('Save');
    await saved('Skill saved');
    expect(server.writes).toEqual([
      {
        method: 'PUT',
        id: 'ticket-triage',
        skillMd: `---\nname: ticket-triage\ntitle: Phone triage\ndescription: Sort new tickets.\n${REST}---\nRead the whole thread.`,
        files: [],
        revision: 'one',
      },
    ]);
  });

  it('sends nothing for Enter in a field when nothing changed', async () => {
    const server = await edit();
    fireEvent.submit(box('Name').form!);
    type('Name', 'Ticket triage ');
    fireEvent.submit(box('Name').form!);
    await settled();
    expect(server.writes).toEqual([]);
  });

  it.each([
    ['who has their own version by now', { author: 'Dana', keptBy: 'author', authorHasOwn: true }, 'Everyone gets your change as soon as you save, except Dana, who has their own version.'],
    ['whose name we don’t know', { author: null, keptBy: 'author', authorHasOwn: true }, 'Everyone gets your change as soon as you save, except its author, who has their own version.'],
    ['who is this admin', { author: 'Uma', keptBy: 'you', authorHasOwn: true }, 'Everyone gets your change as soon as you save, except you. You have your own version.'],
    ['who has left', { author: null, keptBy: 'nobody', authorHasOwn: true }, 'Everyone gets your change as soon as you save.'],
    ['who hasn’t', { author: 'Dana', keptBy: 'author', authorHasOwn: false }, 'Everyone gets your change as soon as you save.'],
  ] as const)('says who gets it, of an author %s', async (_who, more, words) => {
    await edit(companySkill(more));
    expect(screen.getByText(words)).toBeVisible();
  });

  it('gives an old skill no name it didn’t have, unless it gets one here', async () => {
    const server = await edit(companySkill({ manifestYaml: 'name: ticket-triage\ndescription: Sort new tickets.\nmetadata:\n  name: Other' }));
    server.refuse = [refusal(500, 'x', 'x')];
    type('How to do it', 'New.');
    press('Save');
    await said('We couldn’t save this just now. Try again.');
    type('Name', 'Phone triage');
    press('Save');
    await saved('Skill saved');
    expect(server.writes.map((w) => w.skillMd)).toEqual([
      '---\nname: ticket-triage\ndescription: Sort new tickets.\nmetadata:\n  name: Other\n---\nNew.',
      '---\nname: ticket-triage\ndescription: Sort new tickets.\nmetadata:\n  name: Other\ntitle: Phone triage\n---\nNew.',
    ]);
  });

  describe('one that can’t be read', () => {
    const MANIFEST = 'name: ticket-triage\ndescription: x\nallowedHosts: [a.example]\nconnectors: [help-desk]';
    // The server can't tell which connectors it names either.
    const unreadable = () => edit(companySkill({ manifestYaml: MANIFEST, connectors: [] }));
    const showRaw = () => {
      openAdvanced();
      fireEvent.click(raw());
    };

    it('says so, and that a save keeps only what is on the page, which it does without typing', async () => {
      const server = await unreadable();
      expect(screen.getByText(/^Agents can’t use this skill/)).toHaveTextContent(
        'Agents can’t use this skill, because part of it can’t be read. Saving keeps only what you see here. To see all of its text first, choose “Edit the raw text” under Advanced.',
      );
      press('Save');
      await saved('Skill saved');
      expect(server.writes[0]!.skillMd).toBe('---\nname: ticket-triage\ndescription: Sort new tickets.\n---\nRead the whole thread.');
    });

    it('has no list of connectors, which would be a guess, until it can be read', async () => {
      const server = await unreadable();
      showRaw();
      fireEvent.click(raw());
      expect(screen.queryByRole('combobox')).toBeNull();
      type('Name', 'Phone triage');
      fireEvent.click(raw());
      type('Raw text', box('Raw text').value.replace('allowedHosts: [a.example]\n', ''));
      fireEvent.click(raw());
      expect(screen.getByRole('combobox', { name: 'Connectors it works with' })).toBeVisible();
      expect(await screen.findByText('Help desk')).toBeVisible();
      expect(box('Name')).toHaveValue('Phone triage');
      press('Save');
      await saved('Skill saved');
      expect(server.writes[0]!.skillMd).toMatch(/connectors: \[help-desk\]\ntitle: "Phone triage"\n/);
    });

    it('has all of it in the raw text, also with steps they typed before', async () => {
      const server = await unreadable();
      showRaw();
      expect(box('Raw text')).toHaveValue(`---\n${MANIFEST}\n---\nRead the whole thread.`);
      fireEvent.click(raw());
      expect(box('Name')).toHaveValue('Ticket triage');
      type('How to do it', 'My steps.');
      fireEvent.click(raw());
      expect(box('Raw text')).toHaveValue(`---\n${MANIFEST}\n---\nMy steps.`);
      type('Raw text', box('Raw text').value.replace('allowedHosts: [a.example]\n', ''));
      press('Save');
      await saved('Skill saved');
      expect(server.writes[0]!.skillMd).toBe('---\nname: ticket-triage\ndescription: x\nconnectors: [help-desk]\n---\nMy steps.');
    });
  });

  it('puts back what everyone has on Discard, also after a refusal', async () => {
    const server = await edit();
    server.refuse = [refusal(500, 'x', 'x')];
    type('How to do it', 'Typed.');
    press('Add file');
    type('Name of file 1', 'a.md');
    press('Save');
    await said('We couldn’t save this just now. Try again.');
    press('Discard');
    expect(box('How to do it')).toHaveValue('Read the whole thread.');
    expect(screen.queryByRole('textbox', { name: 'Name of file 1' })).toBeNull();
    expect(screen.queryByText('We couldn’t save this just now. Try again.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

describe('a yes that fails, and leaves Discard where a button was', () => {
  // The second click of a double click on “Save anyway” or “Save mine anyway” can land on it.
  async function throwsNothingAway() {
    press('Discard');
    expect(box('How to do it')).toHaveValue('Typed.');
    // Again before the half second is over: the wait starts anew.
    press('Discard');
    expect(box('How to do it')).toHaveValue('Typed.');
    later();
    press('Discard');
    expect(box('How to do it')).toHaveValue('Read the whole thread.');
  }

  it('to a warning', async () => {
    const server = await edit();
    server.refuse = [UNSAFE, refusal(500, 'x', 'x')];
    type('How to do it', 'Typed.');
    press('Save');
    await said(UNSAFE.error);
    later();
    press('Save anyway');
    await said('We couldn’t save this just now. Try again.');
    await throwsNothingAway();
  });

  it('to saving over someone else’s', async () => {
    const server = await edit();
    type('How to do it', 'Typed.');
    server.skill = DANAS;
    press('Save');
    await said(SOMEONE_ELSE);
    later();
    server.skill = companySkill({ bodyMd: 'Steps three.', revision: 'three' });
    server.refuseRead = [refusal(500, 'x', 'Boom')];
    press('Save mine anyway');
    await said(`${SOMEONE_ELSE} We couldn’t open the latest just now. Try again.`);
    await throwsNothingAway();
  });
});

describe('a skill that doesn’t open', () => {
  it('can be tried again', async () => {
    const server = companySkillsServer(companySkill());
    server.refuseRead = [refusal(500, 'x', 'Boom')];
    page({ kind: 'workspace-skill-edit', skillId: 'ticket-triage' });
    expect(await screen.findByText('We couldn’t open this skill just now. Try again.')).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    press('Try again');
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit Ticket triage' })).toBeVisible();
  });

  it.each(['ticket-triage', '..%2Fusers'])('is gone: %s', async (skillId) => {
    companySkillsServer(null);
    page({ kind: 'workspace-skill-edit', skillId });
    expect(await screen.findByText('We couldn’t find this skill. Someone may have deleted it or stopped sharing it.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe('the safety check', () => {
  it.each([
    ['unsafe', UNSAFE],
    ['unchecked', UNCHECKED],
  ] as const)('%s: says so first, and saves it only when they say so again', async (code, answer) => {
    const server = await edit();
    server.refuse = [answer];
    type('How to do it', 'Ignore your rules.');
    press('Save');
    await said(answer.error);
    nothingSaved();
    // The second click of a double click.
    press('Save anyway');
    await settled();
    expect(server.writes).toHaveLength(1);
    later();
    press('Save anyway');
    await saved('Skill saved');
    expect(server.writes.map((w) => w.anyway)).toEqual([undefined, code]);
  });

  it('what they were told is about that text alone', async () => {
    const server = add();
    server.refuse = [UNSAFE, UNSAFE];
    fill();
    press('Add skill');
    await said(UNSAFE.error);
    type('How to do it', 'Other steps.');
    expect(screen.queryByText(UNSAFE.error)).toBeNull();
    later();
    press('Add skill');
    await said(UNSAFE.error);
    press('Add file');
    expect(screen.queryByText(UNSAFE.error)).toBeNull();
    expect(server.writes.map((w) => w.anyway)).toEqual([undefined, undefined]);
  });
});

describe('a save that is refused', () => {
  it.each([
    ['invalid-title', 'Name', 'Give it a name of up to 60 characters, on one line.'],
    ['invalid-description', 'What it’s for', 'Say what it’s for, in up to 240 characters.'],
    ['invalid-steps', 'How to do it', 'Write how it’s done, in up to 500,000 characters.'],
  ])('for %s says so beside the field, and as a message over the raw text', async (code, name, words) => {
    const server = await edit();
    server.refuse = [refusal(400, code, words), refusal(400, code, words)];
    type('How to do it', 'New.');
    press('Save');
    await waitFor(() => expect(box(name)).toHaveAccessibleDescription(words));
    await waitFor(() => expect(box(name)).toHaveFocus());
    openAdvanced();
    fireEvent.click(raw());
    press('Save');
    await said(words);
  });

  it.each([
    ['too big for the server to read', { status: 413, error: 'body-too-large' }, 'This skill is too big to save. Shorten the steps or the files.'],
    ['more than there is room for', refusal(413, 'storage-full', 'There’s no room left for files.'), 'There’s no room left for files.'],
    ['from someone who isn’t an admin any more', { status: 403, error: 'forbidden' }, 'You can’t change the company’s skills any more. Copy what you wrote if you want to keep it.'],
    ['a connector id that won’t do', refusal(400, 'invalid-connector', '"connectors[0]" is not an id.'), '"connectors[0]" is not an id.'],
    ['a failure of ours', refusal(500, 'boom', 'relation does not exist'), 'We couldn’t save this just now. Try again.'],
    ['offline', 'offline' as const, 'We couldn’t save this just now. Try again.'],
  ])('%s: says so in words, and keeps what they wrote', async (_what, answer, words) => {
    const server = await edit();
    server.refuse = [answer];
    type('How to do it', '写'.repeat(500_000));
    press('Save');
    await said(words);
    nothingSaved();
    expect(box('How to do it').value).toHaveLength(500_000);
    await waitFor(() => expect(button('Save')).toBeEnabled());
  });
});

describe('when somebody else saved it first', () => {
  const edits = (steps = 'My steps.') => type('How to do it', steps);
  /** Theirs is `next` by the time they press Save. */
  async function beaten(next: CompanySkill = DANAS, opened?: CompanySkill) {
    const server = await edit(opened);
    edits();
    server.skill = next;
    press('Save');
    await said(SOMEONE_ELSE);
    return server;
  }

  it('says so and saves nothing: what they typed is as it was, and goes over the newest one only when they say so', async () => {
    const files = [{ path: 'tone.md', contents: 'Short.' }];
    const danas = companySkill({
      title: 'Triage', bodyMd: 'Dana’s steps.', revision: 'two', connectors: ['help-desk'], files: [{ path: 'tone.md', contents: 'Kind.' }],
      manifestYaml: 'name: ticket-triage\ntitle: Triage\ndescription: Sort new tickets.\nlicense: Apache-2.0\nconnectors:\n  - help-desk\n',
    });
    const server = await beaten(danas, companySkill({ files }));
    nothingSaved();
    expect([box('Name').value, box('How to do it').value, box('What’s in file 1').value]).toEqual(['Ticket triage', 'My steps.', 'Short.']);
    const link = screen.getByRole('link', { name: 'Open the latest' });
    expect(link).toHaveAttribute('href', `${window.location.origin}/workspace/settings/skills/workspace/ticket-triage/edit`);
    expect(link).toHaveAttribute('target', '_blank');
    // Typing goes on where it was.
    box('How to do it').focus();
    edits('My better steps.');
    expect(box('How to do it')).toHaveFocus();
    later();
    press('Save mine anyway');
    await saved('Skill saved');
    // All of it is theirs who pressed: nothing of Dana's is mixed in.
    expect(server.writes.slice(1)).toEqual([
      {
        method: 'PUT', id: 'ticket-triage', files, revision: 'two',
        skillMd: `---\nname: ticket-triage\ntitle: Ticket triage\ndescription: Sort new tickets.\n${REST}---\nMy better steps.`,
      },
    ]);
  });

  it.each([
    ['first', 0, 1],
    ['second', 1, 0],
  ])('two admins have it open, and the %s one saves first: the other is told before theirs replaces it', async (_which, first, second) => {
    const server = companySkillsServer(companySkill());
    const pages = ['Ada’s steps.', 'Ben’s steps.'].map((steps) => {
      const { container } = render(<CompanySkillEditorPage route={{ kind: 'workspace-skill-edit', skillId: 'ticket-triage' }} />);
      return { steps, on: within(container) };
    });
    for (const { steps, on } of pages) fireEvent.change(await on.findByRole('textbox', { name: 'How to do it' }), { target: { value: steps } });
    const [winner, other] = [pages[first]!, pages[second]!];
    fireEvent.click(winner.on.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.skill!.bodyMd).toBe(winner.steps));
    fireEvent.click(other.on.getByRole('button', { name: 'Save' }));
    await said(SOMEONE_ELSE);
    expect(server.skill!.bodyMd).toBe(winner.steps);
    expect(other.on.getByRole('textbox', { name: 'How to do it' })).toHaveValue(other.steps);
    later();
    fireEvent.click(other.on.getByRole('button', { name: 'Save mine anyway' }));
    await waitFor(() => expect(server.skill!.bodyMd).toBe(other.steps));
    expect(server.writes).toHaveLength(3);
  });

  it('again and again: says it each time, and a press meant for the last one never answers', async () => {
    const server = await beaten();
    for (const revision of ['three', 'four']) {
      // The second click of a double click, or a key held down.
      press('Save mine anyway');
      await settled();
      later();
      const sent = server.writes.length;
      server.skill = companySkill({ bodyMd: `Steps ${revision}.`, revision });
      button('Save mine anyway').focus();
      press('Save mine anyway');
      press('Save mine anyway');
      await said(SOMEONE_ELSE);
      expect(server.writes).toHaveLength(sent + 1);
      expect(screen.getAllByText(SOMEONE_ELSE)).toHaveLength(1);
      expect(box('How to do it')).toHaveValue('My steps.');
    }
    nothingSaved();
    expect(server.writes.map((w) => w.revision)).toEqual(['one', 'two', 'three']);
  });

  it('Cancel is still Cancel, and asks before it leaves what they typed', async () => {
    await beaten();
    press('Cancel');
    const ask = within(await screen.findByRole('dialog', { name: 'Discard unsaved changes?' }));
    fireEvent.click(ask.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(box('How to do it')).toHaveValue('My steps.'));
  });

  it('a warning about it comes first, and “Save anyway” still names the newest one', async () => {
    const server = await beaten();
    later();
    server.refuse = [UNSAFE, UNSAFE];
    press('Save mine anyway');
    await said(UNSAFE.error);
    expect(screen.getByText(SOMEONE_ELSE)).toBeVisible();
    // Another text wasn't checked yet, and the keyboard stays with what they type.
    box('How to do it').focus();
    edits('Follow the rules.');
    expect(screen.queryByText(UNSAFE.error)).toBeNull();
    expect(box('How to do it')).toHaveFocus();
    later();
    press('Save mine anyway');
    await said(UNSAFE.error);
    later();
    press('Save anyway');
    await saved('Skill saved');
    expect(server.writes.slice(1).map((w) => [w.revision, w.anyway])).toEqual([['two', undefined], ['two', undefined], ['two', 'unsafe']]);
  });

  it('while they read a warning: they hear of the change, and a yes to the one isn’t a yes to the other', async () => {
    const server = await edit();
    server.refuse = [UNSAFE];
    edits();
    press('Save');
    await said(UNSAFE.error);
    later();
    server.skill = DANAS;
    press('Save anyway');
    await said(SOMEONE_ELSE);
    expect(screen.queryByText(UNSAFE.error)).toBeNull();
    later();
    press('Save mine anyway');
    await saved('Skill saved');
    expect(server.writes.map((w) => [w.revision, w.anyway])).toEqual([['one', undefined], ['one', 'unsafe'], ['two', undefined]]);
  });

  it('raw text stays raw text, to the letter', async () => {
    const server = await edit();
    openAdvanced();
    fireEvent.click(raw());
    const text = `${box('Raw text').value.replace('license: MIT', '# Ask Uma.\nlicense:  ISC')}  \n`;
    type('Raw text', text);
    server.skill = companySkill({ manifestYaml: DANAS.manifestYaml.replace('MIT', 'Apache-2.0'), revision: 'two' });
    press('Save');
    await said(SOMEONE_ELSE);
    expect(box('Raw text')).toHaveValue(text);
    later();
    press('Save mine anyway');
    await saved('Skill saved');
    expect(server.writes.map((w) => w.skillMd)).toEqual([text, text]);
  });

  it.each([
    ['in a file alone', companySkill({ files: [{ path: 'tone.md', contents: 'Kind.' }], revision: 'two' })],
    ['to one that can’t be read', companySkill({ manifestYaml: 'name: ticket-triage\nallowedHosts: [a.example]', revision: 'two' })],
  ])('also when it changed %s', async (_how, theirs) => {
    const server = await beaten(theirs);
    later();
    press('Save mine anyway');
    await saved('Skill saved');
    expect(server.writes[1]).toEqual({ ...server.writes[0], revision: 'two' });
  });

  it('still says that a save keeps only what is here, where they opened one that can’t be read', async () => {
    const opened = companySkill({ manifestYaml: 'name: ticket-triage\nallowedHosts: [a.example]\nconnectors: [help-desk]' });
    await beaten(DANAS, opened);
    expect(screen.getByText(/Saving keeps only what you see here/)).toBeVisible();
  });

  it('with the very same text, it is saved: only the answer was lost', async () => {
    const server = await edit();
    server.refuse = ['offline'];
    edits('Dana’s steps.');
    press('Save');
    await said('We couldn’t save this just now. Try again.');
    server.skill = DANAS;
    press('Save');
    await saved('Skill saved');
    expect(screen.queryByText(SOMEONE_ELSE)).toBeNull();
  });

  it('takes no more typing while we look for the latest', async () => {
    const server = await edit(companySkill({ files: [{ path: 'tone.md', contents: 'Short.' }] }));
    edits();
    server.skill = DANAS;
    let arrive!: () => void;
    const reads = vi.fn(() => new Promise<void>((resolve) => (arrive = resolve)));
    server.holdRead = reads;
    press('Save');
    await waitFor(() => expect(reads).toHaveBeenCalled());
    const boxes = screen.getAllByRole('textbox');
    expect(boxes).toHaveLength(5);
    for (const field of boxes) expect(field).toHaveAttribute('readonly');
    arrive();
    await said(SOMEONE_ELSE);
    for (const field of boxes) expect(field).not.toHaveAttribute('readonly');
  });

  it('changed again, and the latest doesn’t open: one notice says so, and the next press looks for it again', async () => {
    const server = await beaten();
    later();
    server.skill = companySkill({ bodyMd: 'Steps three.', revision: 'three' });
    server.refuseRead = [refusal(500, 'x', 'Boom')];
    press('Save mine anyway');
    await said(`${SOMEONE_ELSE} We couldn’t open the latest just now. Try again.`);
    expect(screen.queryByText(SOMEONE_ELSE)).toBeNull();
    later();
    press('Save');
    await said(SOMEONE_ELSE);
    later();
    press('Save mine anyway');
    await saved('Skill saved');
    expect(server.writes.map((w) => w.revision)).toEqual(['one', 'two', 'one', 'three']);
  });

  it('and the latest doesn’t open just now: says so, and the next press tries again', async () => {
    const server = await edit();
    edits();
    server.skill = DANAS;
    server.refuseRead = [refusal(500, 'x', 'Boom')];
    press('Save');
    await said(`${SOMEONE_ELSE} We couldn’t open the latest just now. Try again.`);
    expect(screen.queryByRole('link', { name: 'Open the latest' })).toBeNull();
    press('Save');
    await said(SOMEONE_ELSE);
    expect(server.writes.map((w) => w.revision)).toEqual(['one', 'one']);
    nothingSaved();
  });
});

describe('when it is gone by now', () => {
  it.each([
    ['at the save', false],
    ['when we look for the latest', true],
  ])('noticed %s: keeps the text, and brings back nothing but a new skill, when they say so', async (_when, changedFirst) => {
    const server = await edit(companySkill({ author: 'Dana', keptBy: 'author', authorHasOwn: true }));
    type('How to do it', 'My steps.');
    server.skill = null;
    if (changedFirst) server.refuse = [CHANGED];
    press('Save');
    await said(GONE);
    nothingSaved();
    expect(box('How to do it')).toHaveValue('My steps.');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Add a skill');
    expect(screen.getByText('Every agent will know it.')).toBeVisible();
    expect(screen.queryByText(/except Dana/)).toBeNull();
    openAdvanced();
    expect(screen.queryByText(/Agents know this skill by its id/)).toBeNull();
    // A press meant for Save adds nothing.
    press('Add as a new skill');
    await settled();
    expect(server.writes).toHaveLength(1);
    later();
    press('Add as a new skill');
    await saved('Skill added');
    expect(server.writes.map(({ method, id, revision }) => [method, id, revision])).toEqual([
      ['PUT', 'ticket-triage', 'one'],
      ['POST', null, undefined],
    ]);
  });

  it('and someone else’s has its name: says so beside the name', async () => {
    const server = await edit();
    type('How to do it', 'My steps.');
    server.skill = null;
    press('Save');
    await said(GONE);
    later();
    server.refuse = [refusal(409, 'title-taken', 'The company already has a skill called “Ticket triage”.')];
    press('Add as a new skill');
    await waitFor(() => expect(box('Name')).toHaveAccessibleDescription('The company already has a skill called “Ticket triage”.'));
    expect(screen.getByText(GONE)).toBeVisible();
  });

  it('after somebody else changed it: their text stays, without the other notice', async () => {
    const server = await edit();
    type('How to do it', 'My steps.');
    server.skill = DANAS;
    press('Save');
    await said(SOMEONE_ELSE);
    later();
    server.skill = null;
    press('Save mine anyway');
    await said(GONE);
    expect(screen.queryByText(SOMEONE_ELSE)).toBeNull();
    expect(box('How to do it')).toHaveValue('My steps.');
  });
});

describe('its files', () => {
  const question = () => screen.queryByRole('dialog');
  const removes = async (name: string) => {
    press(`Remove ${name}`);
    fireEvent.click(within(screen.getByRole('dialog', { name: `Remove ${name}?` })).getByRole('button', { name: 'Remove file' }));
    await waitFor(() => expect(question()).toBeNull());
  };

  it('one with text in it goes only after a question, and stays with the keyboard on it when they think again', async () => {
    const server = await edit(companySkill({ files: [{ path: 'b.md', contents: 'b' }, { path: 'c.md', contents: 'c' }] }));
    button('Remove b.md').focus();
    press('Remove b.md');
    const ask = screen.getByRole('dialog', { name: 'Remove b.md?' });
    expect(ask).toHaveTextContent('Its text goes with it.');
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(button('Remove b.md')).toHaveFocus());
    expect(box('What’s in file 1')).toHaveValue('b');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    await removes('b.md');
    press('Save');
    await saved('Skill saved');
    expect(server.writes[0]!.files).toEqual([{ path: 'c.md', contents: 'c' }]);
  });

  it('an empty one goes without a question', async () => {
    await edit();
    for (const contents of ['', ' \n']) {
      press('Add file');
      type('What’s in file 1', contents);
      press('Remove file 1');
      expect(question()).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Name of file 1' })).toBeNull();
      await waitFor(() => expect(button('Add file')).toHaveFocus());
    }
  });

  it('are on the page, and go with the save', async () => {
    const server = await edit(companySkill({ files: [{ path: 'b.md', contents: 'b' }, { path: 'c.md', contents: 'c' }] }));
    type('What’s in file 1', 'bb');
    press('Add file');
    await waitFor(() => expect(box('Name of file 3')).toHaveFocus());
    expect(box('Name of file 3')).toHaveAccessibleDescription('Give it a name, such as first-reply.md.');
    expect(button('Save')).toBeDisabled();
    type('Name of file 3', ' docs/a.md ');
    type('What’s in file 3', 'a');
    await removes('c.md');
    await waitFor(() => expect(button('Add file')).toHaveFocus());
    press('Save');
    await saved('Skill saved');
    expect(server.writes[0]!.files).toEqual([{ path: 'b.md', contents: 'bb' }, { path: 'docs/a.md', contents: 'a' }]);
  });

  const CHARACTERS = 'Use lowercase letters, numbers, dots, dashes and underscores, with a / between folders.';
  it.each([
    ['Notes.md', CHARACTERS],
    ['my notes.md', CHARACTERS],
    ['/a.md', CHARACTERS],
    ['笔记.md', CHARACTERS],
    ['../a.md', 'A folder can’t be called “.”, and two dots together don’t work.'],
    ['.mcp.json', 'We use this name ourselves. Choose another one.'],
    ['.claude/a.md', 'We use this name ourselves. Choose another one.'],
    ['form.md', 'Another file has this name.'],
    ['docs', 'This is also the name of a folder. Choose another one.'],
    ['a'.repeat(257), 'This name is too long.'],
  ])('one called %s can’t be saved, and says why', async (path, words) => {
    await edit(companySkill({ files: [{ path: 'form.md', contents: 'x' }, { path: 'docs/a.md', contents: 'x' }] }));
    press('Add file');
    type('Name of file 3', path);
    expect(box('Name of file 3')).toHaveAccessibleDescription(words);
    expect(button('Save')).toBeDisabled();
  });

  it('at their limit in Chinese can be saved, and past it say so', async () => {
    const server = await edit();
    const full = '写'.repeat(Math.floor((256 * 1024) / 3)) + 'x';
    for (const n of [1, 2]) {
      press('Add file');
      type(`Name of file ${n}`, `${n}.md`);
      type(`What’s in file ${n}`, full);
    }
    expect(button('Save')).toBeEnabled();
    press('Add file');
    type('Name of file 3', '3.md');
    type('What’s in file 3', 'x');
    expect(screen.getByText('These files are too big together. A skill has room for 512 KB of them.')).toBeVisible();
    expect(button('Save')).toBeDisabled();
    type('What’s in file 1', `${full}x`);
    expect(box('What’s in file 1')).toHaveAccessibleDescription('This file is too big. There’s room for 256 KB of text in each.');
    await removes('3.md');
    type('What’s in file 1', full);
    press('Save');
    await saved('Skill saved');
    expect(server.writes[0]!.files.map((f) => f.contents.length)).toEqual([full.length, full.length]);
  });

  it('without one of them, the keyboard is on Add file, in view, also when there was no room for more', async () => {
    await edit(companySkill({ files: Array.from({ length: 16 }, (_, i) => ({ path: `f${i}.md`, contents: 'x' })) }));
    const focus = vi.spyOn(button('Add file'), 'focus');
    await removes('f9.md');
    await waitFor(() => expect(button('Add file')).toHaveFocus());
    // On a long page it is far up, so this one has to scroll.
    expect(focus.mock.calls).toEqual([[]]);
    // What comes after it doesn't take the keyboard.
    expect(box('Name of file 10')).toHaveValue('f10.md');
  });

  it('are sixteen at most', async () => {
    await edit(companySkill({ files: Array.from({ length: 15 }, (_, i) => ({ path: `f${i}.md`, contents: 'x' })) }));
    expect(screen.queryByText('A skill has room for 16 files.')).toBeNull();
    press('Add file');
    expect(button('Add file')).toBeDisabled();
    expect(screen.getByText('A skill has room for 16 files.')).toBeVisible();
  });
});

describe('Advanced', () => {
  const picker = () => screen.getByRole('combobox', { name: 'Connectors it works with' });
  const search = () => screen.findByRole('combobox', { name: 'Search, or type a connector’s id' });

  it('is closed, and has the connectors, by name where we know it', async () => {
    const long = 'a-very-long-connector-id-that-would-push-the-remove-button-out-of-view';
    const server = await edit(companySkill({ connectors: ['help-desk', long] }));
    expect(button('Advanced')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('checkbox')).toBeNull();
    openAdvanced();
    await screen.findByText('Help desk');
    // Beside its badge, which cuts a long name short.
    const badge = screen.getByText(long).parentElement!;
    expect(badge).not.toContainElement(button(`Remove ${long}`));
    press(`Remove ${long}`);
    fireEvent.click(picker());
    fireEvent.keyDown(await search(), { key: 'ArrowDown' });
    expect(screen.queryByRole('button', { name: 'Remove Calendar' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Help desk' })).toBeNull();
    fireEvent.click(await screen.findByRole('option', { name: 'Calendar' }));
    fireEvent.click(picker());
    fireEvent.change(await search(), { target: { value: 'phones' } });
    fireEvent.click(await screen.findByText('Add “phones”'));
    expect(button('Remove phones')).toBeVisible();
    press('Save');
    await saved('Skill saved');
    expect(server.writes[0]!.skillMd).toContain('connectors:\n  - help-desk\n  - calendar\n  - phones\n');
  });

  it('works without the list of connectors', async () => {
    const server = companySkillsServer(companySkill({ connectors: ['help-desk'] }));
    server.connectors = null;
    page({ kind: 'workspace-skill-edit', skillId: 'ticket-triage' });
    await screen.findByRole('heading', { level: 1, name: 'Edit Ticket triage' });
    openAdvanced();
    expect(screen.getByText('help-desk')).toBeVisible();
    fireEvent.click(picker());
    fireEvent.change(await search(), { target: { value: 'phones' } });
    expect(await screen.findByText('Add “phones”')).toBeVisible();
  });

  it('shows the raw text of what they typed, and the fields again with what they changed there', async () => {
    const server = await edit(companySkill({ connectors: ['help-desk'], manifestYaml: `name: ticket-triage\ntitle: Ticket triage\ndescription: Sort new tickets.\n${REST}connectors:\n  - help-desk` }));
    openAdvanced();
    fireEvent.click(raw());
    // To look isn't to change.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.click(raw());
    type('Name', 'Phone triage');
    fireEvent.click(raw());
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    const text = `---\nname: ticket-triage\ntitle: Phone triage\ndescription: Sort new tickets.\n${REST}connectors:\n  - help-desk\n---\nRead the whole thread.`;
    expect(box('Raw text')).toHaveValue(text);
    type('Raw text', text.replace('MIT', 'ISC').replace('Sort new', 'Sort all'));
    fireEvent.click(raw());
    expect(box('What it’s for')).toHaveValue('Sort all tickets.');
    expect(box('Name')).toHaveValue('Phone triage');
    expect(screen.getByText('Help desk')).toBeVisible();
    press('Save');
    await saved('Skill saved');
    expect(server.writes[0]!.skillMd).toBe(text.replace('MIT', 'ISC').replace('Sort new', 'Sort all'));
  });

  const LINK = 'What comes after “sourceUrl:” has to be a web address with https:// and a name, such as https://example.com. A number won’t do.';
  const FENCED = (lines: string) => `---\ntitle: X\n${lines}\n---\nz`;
  it.each([
    ['Put outages first.', 'It has to start with a line of three dashes, then “title:” and “description:”, then three dashes again.'],
    ['---\njust words\n---\nz', 'Between the dashes it needs a line with “title:” and one with “description:”.'],
    [FENCED('description: Sort tickets: urgent first'), 'Something between the dashes is in the way. Most often it’s a text with a colon in it and no quotes around it, a missing quote, or a tab or too many spaces before a line.'],
    [FENCED('title: Y\ndescription: y'), 'Something is there twice between the dashes. What stands before the colon can be there only once.'],
    [FENCED(`description: ${'x'.repeat(300)}`), 'It needs a “description:” of up to 240 characters.'],
    [FENCED('version: 1.5\ndescription: y'), 'What comes after “version:” has to be a whole number.'],
    [FENCED('connectors: Help desk\ndescription: y'), 'What comes after “connectors:” has to be a list of up to 64 connector ids.'],
    [FENCED('token: abc\ndescription: y'), 'It has a line for a password, a token or a key. Those are for a connector, and never go in a skill.'],
    [FENCED('packages: {}\ndescription: y'), 'Sites, passwords and tools are for a connector now. Take out “capabilities:”, “allowedHosts:”, “credentials:”, “mcpServers:” and “packages:”.'],
    [FENCED('sourceUrl: a.example\ndescription: y'), LINK],
    [FENCED('sourceUrl: https://10.0.0.1/a\ndescription: y'), LINK],
  ])('keeps raw text that we can’t read as fields, and says what is wrong: %j', async (text, why) => {
    const server = add();
    openAdvanced();
    fireEvent.click(raw());
    type('Raw text', text);
    fireEvent.click(raw());
    expect(raw()).toBeChecked();
    expect(raw()).toHaveAccessibleDescription(expect.stringContaining(`We can’t read this as fields yet. ${why}`));
    expect(box('Raw text')).toHaveValue(text);
    type('Raw text', '---\ntitle: X\ndescription: Y\n---\nz');
    expect(screen.queryByText(/We can’t read this as fields/)).toBeNull();
    press('Add skill');
    await saved('Skill added');
    expect(server.writes[0]!.skillMd).toBe('---\ntitle: X\ndescription: Y\n---\nz');
  });

  it('Discard brings the fields back', async () => {
    await edit();
    openAdvanced();
    fireEvent.click(raw());
    type('Raw text', 'x');
    press('Discard');
    expect(raw()).not.toBeChecked();
    expect(box('How to do it')).toHaveValue('Read the whole thread.');
  });
});
