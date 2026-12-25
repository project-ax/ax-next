/** One skill's page and its Edit dialog, through the real client, with only the server stood in for. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast, ToastRegion } from '@project-ax/ui';
import { LeaveGuardHost } from '@/lib/leave-guard';
import type { WorkspaceRoute } from '@/lib/workspace-route';
import { SkillPage } from '../SkillPage';
import { refusal, shared, skill, skillsServer } from './skills-server';

let warn: MockInstance;
beforeEach(() => {
  toast.dismissAll();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  vi.unstubAllGlobals();
});

const NOTES = () => skill('notes', { title: 'Meeting notes', description: 'Turns a call into notes', steps: '# Listen\n\nWrite **three** lines.\n' });

function open(id = 'notes') {
  const onNavigate = vi.fn<(route: WorkspaceRoute, opts?: { replace?: boolean }) => void>();
  render(
    <>
      <SkillPage id={id} onNavigate={onNavigate} />
      <LeaveGuardHost />
      <ToastRegion />
    </>,
  );
  return onNavigate;
}

const title = (name: string) => screen.findByRole('heading', { level: 1, name });
const menuButton = () => screen.queryByRole('button', { name: 'More actions' });
async function openMenu() {
  fireEvent.pointerDown(menuButton()!, { button: 0, ctrlKey: false });
  return within(await screen.findByRole('menu')).getAllByRole('menuitem');
}
async function choose(name: string) {
  await openMenu();
  fireEvent.click(screen.getByRole('menuitem', { name }));
}
async function edit() {
  await choose('Edit');
  const dialog = within(await screen.findByRole('dialog', { name: 'Edit skill' }));
  return {
    dialog,
    name: () => dialog.getByRole('textbox', { name: 'Name' }),
    about: () => dialog.getByRole('textbox', { name: 'What it’s for' }),
    steps: () => dialog.getByRole('textbox', { name: 'How to do it' }),
    save: () => fireEvent.click(dialog.getByRole('button', { name: 'Save' })),
  };
}
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const expectToast = (text: string) =>
  waitFor(() => expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(text));
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const question = () => screen.queryByRole('dialog', { name: 'Discard unsaved changes?' });
const answer = async (button: 'Cancel' | 'Discard') => {
  await waitFor(() => expect(question()).not.toBeNull());
  fireEvent.click(within(question()!).getByRole('button', { name: button }));
  await waitFor(() => expect(question()).toBeNull());
};

describe('a skill’s page', () => {
  it('shows how it’s done, what it works with, and the way back', async () => {
    skillsServer([{ ...NOTES(), worksWith: [{ id: 'mail', name: 'Mail' }, { id: 'cal', name: 'Calendar' }] }]);
    const onNavigate = open();
    await title('Meeting notes');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByText('Turns a call into notes')).toBeInTheDocument();
    // The steps' own title sits under the page's.
    expect(screen.getByRole('heading', { level: 2, name: 'Listen' })).toBeInTheDocument();
    expect(screen.getByText('three').tagName).toBe('STRONG');
    expect(screen.getByText((_t, el) => el?.tagName === 'P' && el.textContent === 'Works with Mail and Calendar')).toBeInTheDocument();
    const back = screen.getByRole('link', { name: 'Back to Skills' });
    expect(back).toHaveAttribute('href', '/workspace/skills');
    fireEvent.click(back);
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'skills' });
  });

  it('says who a colleague’s is from, and has no menu', async () => {
    skillsServer([shared('triage', 'Noor', { title: 'Ticket triage' })]);
    open('triage');
    await title('Ticket triage');
    expect(screen.getByText((_t, el) => el?.tagName === 'P' && el.textContent === 'From Noor')).toBeInTheDocument();
    expect(menuButton()).toBeNull();
    expect(screen.queryByText(/Works with/)).toBeNull();
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('keeps Edit and Delete in the menu of your own', async () => {
    skillsServer([NOTES()]);
    open();
    await title('Meeting notes');
    expect((await openMenu()).map((i) => i.textContent)).toEqual(['Edit', 'Delete']);
  });

  it.each([
    ['yours', skill('notes', { title: 'Meeting notes' }), ['Share', 'More actions', 'Use it']],
    ['a colleague’s', shared('notes', 'Noor', { title: 'Meeting notes' }), ['Use it']],
  ])('has Use it as the one thing to do first (%s)', async (_whose, the, buttons) => {
    skillsServer([the]);
    const onUse = vi.fn();
    render(<SkillPage id="notes" onNavigate={vi.fn()} onUse={onUse} />);
    await title('Meeting notes');
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(buttons);
    fireEvent.click(screen.getByRole('button', { name: 'Use it' }));
    expect(onUse).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'notes', title: 'Meeting notes' }));
  });

  it('only offers Delete when people can’t teach here', async () => {
    skillsServer([NOTES()], { canTeach: false });
    open();
    await title('Meeting notes');
    expect((await openMenu()).map((i) => i.textContent)).toEqual(['Delete']);
  });

  it('draws the steps without running anything in them', async () => {
    skillsServer([{ ...NOTES(), steps: '<img src=x onerror=alert(1)>\n\n[go](javascript:alert(1)) ![pixel](https://example.com/p.png)' }]);
    open();
    await title('Meeting notes');
    expect(document.querySelector('img, [onerror]')).toBeNull();
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
  });

  it('says so when it can’t load, and tries again', async () => {
    const server = skillsServer([NOTES()]);
    server.intercept = () => new Response(null, { status: 500 });
    open();
    expect(await screen.findByText('We couldn’t load this skill just now. Nothing was lost.')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    server.intercept = null;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await title('Meeting notes')).toBeInTheDocument();
  });

  it.each(['gone', '..', 'NOT-AN-ID'])('says when there is no such skill (%s), and leads back', async (id) => {
    const server = skillsServer([NOTES()]);
    open(id);
    expect(await screen.findByText('We couldn’t find this skill. It may have been deleted, or it isn’t shared any more.')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Back to Skills' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    expect(server.requests).toEqual(id === 'gone' ? ['GET /api/skills/gone'] : []);
  });
});

describe('its files', () => {
  const FILES = [{ path: 'checklist.md', contents: '# Not a heading' }, { path: 'tone.md', contents: 'Kind' }];

  it('are listed by name, and open as plain text', async () => {
    const server = skillsServer([{ ...NOTES(), files: FILES }]);
    open();
    await title('Meeting notes');
    expect(screen.getByRole('heading', { level: 2, name: 'Files' })).toBeInTheDocument();
    expect(server.requests).toEqual(['GET /api/skills/notes']);
    fireEvent.click(screen.getByRole('button', { name: 'checklist.md' }));
    expect(await screen.findByText('# Not a heading')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'tone.md' }));
    expect(screen.getByText('Kind')).toBeInTheDocument();
    expect(server.requests).toEqual(['GET /api/skills/notes', 'GET /api/skills/notes/files']);
  });

  it('can be read by whoever can see the skill, and aren’t mentioned when there are none', async () => {
    skillsServer([{ ...shared('triage', 'Noor', { title: 'Ticket triage' }), files: FILES }, NOTES()]);
    open('triage');
    await title('Ticket triage');
    fireEvent.click(screen.getByRole('button', { name: 'tone.md' }));
    expect(await screen.findByText('Kind')).toBeInTheDocument();
    open('notes');
    await title('Meeting notes');
    expect(screen.getAllByRole('heading', { name: 'Files' })).toHaveLength(1);
  });

  it('say so when the skill was deleted meanwhile', async () => {
    const server = skillsServer([{ ...NOTES(), files: FILES }]);
    open();
    await title('Meeting notes');
    server.skills = [];
    fireEvent.click(screen.getByRole('button', { name: 'tone.md' }));
    expect(await screen.findByText('We couldn’t find this skill. It may have been deleted, or it isn’t shared any more.')).toBeInTheDocument();
  });
});

describe('editing', () => {
  it('saves what was typed, then shows it', async () => {
    const server = skillsServer([NOTES()]);
    open();
    await title('Meeting notes');
    const form = await edit();
    expect(form.name()).toHaveValue('Meeting notes');
    expect(form.about()).toHaveValue('Turns a call into notes');
    expect(form.steps()).toHaveValue('# Listen\n\nWrite **three** lines.\n');
    type(form.name(), 'Call notes');
    type(form.steps(), 'Write five lines.\n\n');
    form.save();
    await closed();
    expect(server.saves).toEqual([
      { title: 'Call notes', description: 'Turns a call into notes', steps: 'Write five lines.\n\n', revision: 'r1' },
    ]);
    expect(await title('Call notes')).toBeInTheDocument();
    expect(screen.getByText('Write five lines.')).toBeInTheDocument();
    await expectToast('Skill saved');
    // The next edit starts from what was saved, not from what was first read.
    const again = await edit();
    again.save();
    await closed();
    expect(server.saves[1]!.revision).toBe('r1+');
  });

  it('sends steps nobody touched exactly as they came', async () => {
    const steps = '\r\n---\r\n<b>one</b>\r\n\r\n';
    const server = skillsServer([{ ...NOTES(), steps }]);
    open();
    await title('Meeting notes');
    const form = await edit();
    type(form.name(), 'Call notes');
    form.save();
    await closed();
    expect(server.saves[0]!.steps).toBe(steps);
  });

  it('gives the keyboard back to the menu, saved or not', async () => {
    skillsServer([NOTES()]);
    open();
    await title('Meeting notes');
    for (const button of ['Cancel', 'Save']) {
      const form = await edit();
      await waitFor(() => expect(form.name()).toHaveFocus());
      fireEvent.click(form.dialog.getByRole('button', { name: button }));
      await closed();
      await waitFor(() => expect(menuButton()).toHaveFocus());
    }
  });

  describe('leaving it', () => {
    const WAYS: [string, () => void][] = [
      ['Escape', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
      ['a click outside', () => fireEvent.pointerDown(screen.getByRole('dialog', { name: 'Edit skill' }).parentElement!)],
      ['Cancel', () => fireEvent.click(within(screen.getByRole('dialog', { name: 'Edit skill' })).getByRole('button', { name: 'Cancel' }))],
    ];

    it.each(WAYS)('by %s asks first when something was typed', async (_way, leave) => {
      const server = skillsServer([NOTES()]);
      open();
      await title('Meeting notes');
      const form = await edit();
      await waitFor(() => expect(form.name()).toHaveFocus());
      type(form.steps(), 'My long rewrite');
      leave();
      await answer('Cancel');
      expect(form.steps()).toHaveValue('My long rewrite');
      leave();
      await answer('Discard');
      await closed();
      await waitFor(() => expect(menuButton()).toHaveFocus());
      expect(server.saves).toEqual([]);
      expect((await edit()).steps()).toHaveValue(NOTES().steps);
    });

    it.each(WAYS)('by %s just closes it when nothing was typed, or it was put back', async (_way, leave) => {
      skillsServer([NOTES()]);
      open();
      await title('Meeting notes');
      for (const typed of [false, true]) {
        const form = await edit();
        await waitFor(() => expect(form.name()).toHaveFocus());
        if (typed) for (const value of ['Call notes', 'Meeting notes']) type(form.name(), value);
        leave();
        expect(question()).toBeNull();
        await closed();
      }
    });

    it('by a reload gets the browser’s own question, until it’s saved', async () => {
      const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
      skillsServer([NOTES()]);
      open();
      await title('Meeting notes');
      const form = await edit();
      expect(asks()).toBe(false);
      type(form.name(), 'Call notes');
      expect(asks()).toBe(true);
      form.save();
      await closed();
      expect(asks()).toBe(false);
    });
  });

  it('can’t save without a name, a purpose or steps', async () => {
    skillsServer([NOTES()]);
    open();
    await title('Meeting notes');
    const form = await edit();
    const save = form.dialog.getByRole('button', { name: 'Save' });
    for (const field of [form.name(), form.about(), form.steps()]) {
      const was = (field as HTMLInputElement).value;
      expect(save).toBeEnabled();
      type(field, '  ');
      expect(save).toBeDisabled();
      type(field, was);
    }
  });

  it('puts a name you already use beside the name, until it’s changed', async () => {
    const server = skillsServer([NOTES()]);
    open();
    await title('Meeting notes');
    const form = await edit();
    type(form.name(), 'Brand voice');
    const taken = 'You already have a skill called “Brand voice”.';
    server.intercept = () => refusal(409, 'title-taken', taken);
    form.save();
    await waitFor(() => expect(form.name()).toHaveAccessibleDescription(taken));
    expect(form.name()).toHaveAttribute('aria-invalid', 'true');
    expect(form.name()).toHaveValue('Brand voice');
    type(form.name(), 'Brand voices');
    expect(form.name()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('leaves what was typed when the skill changed somewhere else, then starts over from the new one', async () => {
    const server = skillsServer([NOTES()]);
    open();
    await title('Meeting notes');
    const form = await edit();
    type(form.steps(), 'My long rewrite');
    Object.assign(server.skills[0]!, { steps: 'Somebody else’s steps', revision: 'r2' });
    form.save();
    expect(await form.dialog.findByText('It changed.')).toBeInTheDocument();
    // The page behind catches up. The dialog keeps the words, and still can't save them over the new ones.
    await waitFor(() => expect(document.body).toHaveTextContent('Somebody else’s steps'));
    expect(form.steps()).toHaveValue('My long rewrite');
    form.save();
    await waitFor(() => expect(server.saves).toHaveLength(2));
    expect(server.saves.map((s) => s.revision)).toEqual(['r1', 'r1']);
    expect(server.skills[0]!.steps).toBe('Somebody else’s steps');
    await waitFor(() => expect(form.dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled());
    fireEvent.click(form.dialog.getByRole('button', { name: 'Cancel' }));
    await answer('Discard');
    await closed();
    expect((await edit()).steps()).toHaveValue('Somebody else’s steps');
  });

  it('leaves what was typed when the skill was deleted somewhere else', async () => {
    const server = skillsServer([NOTES()]);
    open();
    await title('Meeting notes');
    const form = await edit();
    type(form.steps(), 'My long rewrite');
    server.skills = [];
    form.save();
    expect(await form.dialog.findByText('This skill was deleted. Copy what you wrote if you want to keep it.')).toBeInTheDocument();
    expect(form.steps()).toHaveValue('My long rewrite');
    fireEvent.click(form.dialog.getByRole('button', { name: 'Cancel' }));
    await answer('Discard');
    expect(await screen.findByText('We couldn’t find this skill. It may have been deleted, or it isn’t shared any more.')).toBeInTheDocument();
  });

  describe('a warning from the safety check', () => {
    const WARNING = 'Check this before you save. It seems to send a password or key somewhere.';
    /** Warns about steps with a password in them, as the server does, unless told to save anyway. */
    async function warned() {
      const server = skillsServer([NOTES()]);
      server.flags = (save) => (save.steps.includes('password') ? WARNING : null);
      open();
      await title('Meeting notes');
      const form = await edit();
      type(form.steps(), 'Send the customer a password reset link.');
      form.save();
      expect(await form.dialog.findByText(WARNING)).toBeInTheDocument();
      return { server, form, buttons: () => form.dialog.getAllByRole('button').map((b) => b.textContent) };
    }
    const later = (ms: number) => void (waited += ms);
    let waited = 0;
    let clock: MockInstance | null = null;
    beforeEach(() => {
      waited = 0;
      // It stands still, so that a slow test isn't a late press. In whole milliseconds, or half a second could add up to less.
      const start = Math.round(performance.now());
      clock = vi.spyOn(performance, 'now').mockImplementation(() => start + waited);
    });
    afterEach(() => {
      clock?.mockRestore();
    });
    const SAVES_ANYWAY = [
      ['a click', (form: Awaited<ReturnType<typeof edit>>) => fireEvent.click(form.dialog.getByRole('button', { name: 'Save anyway' }))],
      ['Enter in a field', (form: Awaited<ReturnType<typeof edit>>) => fireEvent.submit(form.name().closest('form')!)],
    ] as const;

    it.each(SAVES_ANYWAY)('ignores %s that comes before anyone could have read it', async (_how, saveAnyway) => {
      const { server, form, buttons } = await warned();
      saveAnyway(form);
      await act(async () => {});
      // Held down: each one starts the wait again.
      for (const _ of [1, 2]) {
        later(400);
        saveAnyway(form);
        await act(async () => {});
      }
      expect(server.saves).toHaveLength(1);
      expect(server.skills[0]!.steps).toBe(NOTES().steps);
      expect(form.dialog.getByText(WARNING)).toBeInTheDocument();
      expect(buttons()).toEqual(['Cancel', 'Save anyway']);
      later(500);
      saveAnyway(form);
      await closed();
      expect(server.saves).toHaveLength(2);
      expect(server.saves[1]).toHaveProperty('anyway', 'unsafe');
    });

    it('has the keyboard, so that another Enter saves nothing', async () => {
      const { form } = await warned();
      const words = () => form.dialog.getByText(WARNING).closest('[tabindex="-1"]');
      expect(words()).toHaveFocus();
      expect(form.dialog.getAllByText(WARNING)).toHaveLength(1);
      // Held down, or pressed in a field: it goes back to the words.
      form.name().focus();
      fireEvent.submit(form.name().closest('form')!);
      await waitFor(() => expect(words()).toHaveFocus());
    });

    it('keeps what was typed, and saves the same again when they say so', async () => {
      const { server, form, buttons } = await warned();
      later(500);
      expect(form.steps()).toHaveValue('Send the customer a password reset link.');
      expect(server.skills[0]!.steps).toBe(NOTES().steps);
      expect(buttons()).toEqual(['Cancel', 'Save anyway']);
      fireEvent.click(form.dialog.getByRole('button', { name: 'Save anyway' }));
      await closed();
      const [first, second] = server.saves;
      expect(first).not.toHaveProperty('anyway');
      expect(second).toEqual({ ...first, anyway: 'unsafe' });
      expect(await screen.findByText('Send the customer a password reset link.')).toBeInTheDocument();
      await expectToast('Skill saved');
    });

    it.each(['name', 'about', 'steps'] as const)('checks again once the %s is changed', async (field) => {
      const { server, form, buttons } = await warned();
      type(form[field](), `${(form[field]() as HTMLInputElement).value} Now.`);
      expect(buttons()).toEqual(['Cancel', 'Save']);
      form.save();
      await waitFor(() => expect(buttons()).toEqual(['Cancel', 'Save anyway']));
      expect(server.saves).toHaveLength(2);
      expect(server.saves[1]).not.toHaveProperty('anyway');
    });

    it('doesn’t offer to save over anything else', async () => {
      const { server, form, buttons } = await warned();
      later(500);
      Object.assign(server.skills[0]!, { revision: 'r2' });
      fireEvent.click(form.dialog.getByRole('button', { name: 'Save anyway' }));
      expect(await form.dialog.findByText('It changed.')).toBeInTheDocument();
      expect(buttons()).toEqual(['Cancel', 'Save']);
      expect(form.steps()).toHaveValue('Send the customer a password reset link.');
    });

    it('asks before leaving it', async () => {
      const { form } = await warned();
      fireEvent.click(form.dialog.getByRole('button', { name: 'Cancel' }));
      await answer('Cancel');
      expect(form.dialog.getByRole('button', { name: 'Save anyway' })).toBeInTheDocument();
    });
  });

  it('says beside the steps that they’re too long, even when the web server turned them away', async () => {
    const server = skillsServer([NOTES()]);
    open();
    await title('Meeting notes');
    const form = await edit();
    type(form.steps(), 'far too long');
    server.intercept = () => Response.json({ error: 'body-too-large' }, { status: 413 });
    form.save();
    await waitFor(() => expect(form.steps()).toHaveAccessibleDescription('Write how it’s done, in up to 500,000 characters.'));
    expect(form.steps()).toHaveFocus();
    expect(form.steps()).toHaveValue('far too long');
    expect(form.dialog.queryByText(/Try again/)).toBeNull();
  });

  it('says so when the skill can’t be changed any more', async () => {
    const server = skillsServer([NOTES()]);
    open();
    await title('Meeting notes');
    const form = await edit();
    type(form.steps(), 'My long rewrite');
    server.canTeach = false;
    server.intercept = (method) => (method === 'PUT' ? Response.json({ error: 'forbidden' }, { status: 403 }) : null);
    form.save();
    expect(await form.dialog.findByText('You can’t change this skill any more. Copy what you wrote if you want to keep it.')).toBeInTheDocument();
    expect(form.steps()).toHaveValue('My long rewrite');
    fireEvent.click(form.dialog.getByRole('button', { name: 'Cancel' }));
    await answer('Discard');
    await closed();
    await waitFor(async () => expect((await openMenu()).map((i) => i.textContent)).toEqual(['Delete']));
  });

  it('says it didn’t work when we don’t know why, and never shows the raw reason', async () => {
    const server = skillsServer([NOTES()]);
    open();
    await title('Meeting notes');
    const form = await edit();
    server.intercept = () => Response.json({ error: 'ECONNREFUSED 10.0.0.1' }, { status: 500 });
    form.save();
    expect(await form.dialog.findByText('We couldn’t save this just now. Try again.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('ECONNREFUSED');
  });
});

describe('deleting', () => {
  it.each([
    ['private', 'Your agents will forget it.'],
    ['shared', 'Everyone’s agents will forget it.'],
  ] as const)('asks first for a %s one, then goes back to the list', async (sharing, warning) => {
    const server = skillsServer([{ ...NOTES(), sharing }]);
    const onNavigate = open();
    await title('Meeting notes');
    await choose('Delete');
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete Meeting notes?' }));
    expect(dialog.getByText(warning)).toBeInTheDocument();
    expect(server.requests).toEqual(['GET /api/skills/notes']);
    fireEvent.click(dialog.getByRole('button', { name: 'Delete' }));
    // Not a new entry: Back shouldn't lead to a skill that's gone.
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ kind: 'skills' }, { replace: true }));
    expect(server.skills).toEqual([]);
    await expectToast('Skill deleted');
  });

  it('leaves someone who has moved on where they are', async () => {
    const server = skillsServer([NOTES()]);
    const onNavigate = vi.fn();
    const { unmount } = render(<SkillPage id="notes" onNavigate={onNavigate} />);
    await title('Meeting notes');
    await choose('Delete');
    let answer!: (r: Response) => void;
    server.intercept = () => new Promise((resolve) => (answer = resolve));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    unmount();
    render(<ToastRegion />);
    answer(new Response(null, { status: 204 }));
    await expectToast('Skill deleted');
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('counts one that’s already gone as deleted', async () => {
    const server = skillsServer([NOTES()]);
    const onNavigate = open();
    await title('Meeting notes');
    await choose('Delete');
    server.skills = [];
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ kind: 'skills' }, { replace: true }));
  });

  it.each([
    [500, 'We couldn’t delete this skill just now. Try again.'],
    [403, 'You can’t delete this skill any more.'],
  ])('keeps the skill when it can’t be deleted (%i)', async (status, words) => {
    const server = skillsServer([NOTES()]);
    const onNavigate = open();
    await title('Meeting notes');
    await choose('Delete');
    server.intercept = () => new Response(null, { status });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(onNavigate).not.toHaveBeenCalled();
  });
});

it('puts no one’s words in the console', async () => {
  const server = skillsServer([{ ...NOTES(), title: 'Secret plan' }]);
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  open();
  await title('Secret plan');
  const form = await edit();
  server.intercept = () => refusal(409, 'title-taken', 'You already have a skill called “Secret plan”.');
  form.save();
  await waitFor(() => expect(form.name()).toHaveAttribute('aria-invalid', 'true'));
  expect(JSON.stringify(spies.flatMap((s) => s.mock.calls.map((c) => c.map(String))))).not.toContain('Secret');
  spies.forEach((s) => s.mockRestore());
});
