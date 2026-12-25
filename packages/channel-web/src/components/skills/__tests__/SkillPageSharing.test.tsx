/** Sharing a skill with everyone, from its own page: through the real client, with only the server stood in for. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast, ToastRegion } from '@project-ax/ui';
import { BrandingProvider } from '@/lib/branding-context';
import { LeaveGuardHost } from '@/lib/leave-guard';
import { UserProvider } from '@/lib/user-context';
import type { WorkspaceRoute } from '@/lib/workspace-route';
import { SkillPage } from '../SkillPage';
import { refusal, shared, skill, skillsServer, type StoredSkill } from './skills-server';

let warn: MockInstance;
beforeEach(() => {
  toast.dismissAll();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type State = NonNullable<StoredSkill['share']>['state'];
const EVERYONES: State[] = ['shared', 'change-waiting', 'differs'];
const notes = (state: State = 'private', over: Partial<StoredSkill> = {}) =>
  skill('notes', { title: 'Meeting notes', sharing: EVERYONES.includes(state) ? 'shared' : 'private', share: { state, nameTaken: null }, ...over });

async function open(skills: StoredSkill[], more: { admin?: boolean; canTeach?: boolean; company?: string } = {}) {
  const server = skillsServer(skills, more);
  server.company = more.company ?? server.company;
  const onNavigate = vi.fn<(route: WorkspaceRoute, opts?: { replace?: boolean }) => void>();
  render(
    <BrandingProvider>
      <UserProvider value={{ id: 'u1', email: 'u@example.com', name: 'Uma', role: more.admin === true ? 'admin' : 'user' }}>
        <SkillPage id={skills[0]!.id} onNavigate={onNavigate} />
        <LeaveGuardHost />
        <ToastRegion />
      </UserProvider>
    </BrandingProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: skills[0]!.title });
  return { server, onNavigate };
}

const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => {
  button(name).focus();
  fireEvent.click(button(name));
};
/** The buttons on the page, its menu left out. */
const names = () => screen.queryAllByRole('button').map((b) => b.textContent).filter((name) => name !== '');
const dialog = async (name: string | RegExp) => within(await screen.findByRole('dialog', { name }));
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const expectToast = (text: string) =>
  waitFor(() => expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(text));
async function openMenu() {
  fireEvent.pointerDown(button('More actions'), { button: 0, ctrlKey: false });
  return within(await screen.findByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent);
}
async function choose(name: string) {
  await openMenu();
  fireEvent.click(screen.getByRole('menuitem', { name }));
}
const text = (words: string) => screen.findByText((_t, el) => el?.tagName === 'P' && el.textContent === words);

const WAITING = 'Waiting for an admin';
const HAS_IT = 'Everyone at Example Co has this.';

describe('sharing one of your own', () => {
  it('asks first, then waits for an admin', async () => {
    const { server } = await open([notes()]);
    expect(names()).toEqual(['Share']);
    press('Share');
    const ask = await dialog('Share with everyone?');
    expect(ask.getByText('Every agent at Example Co will know it, once an admin says yes.')).toBeInTheDocument();
    // The safe one has the keyboard.
    await waitFor(() => expect(ask.getByRole('button', { name: 'Cancel' })).toHaveFocus());
    expect(server.shares).toEqual([]);
    fireEvent.click(ask.getByRole('button', { name: 'Share' }));
    await closed();
    expect(server.shares).toEqual([{ id: 'notes', revision: 'r1' }]);
    const line = await text(WAITING);
    await waitFor(() => expect(line).toHaveFocus());
    expect(names()).toEqual(['Take it back']);
    await expectToast('Sent to an admin');
  });

  it('is done at once for an admin, who asks nobody', async () => {
    await open([notes()], { admin: true });
    press('Share');
    const ask = await dialog('Share with everyone?');
    expect(ask.getByText('Every agent at Example Co will know it.')).toBeInTheDocument();
    fireEvent.click(ask.getByRole('button', { name: 'Share' }));
    expect(await text(HAS_IT)).toBeInTheDocument();
    expect(screen.queryByText(WAITING)).toBeNull();
    expect(names()).toEqual(['Stop sharing']);
    await expectToast('Shared with everyone');
  });

  it('says it without a name when the company has none', async () => {
    await open([notes('shared')], { company: '' });
    expect(await text('Everyone at your company has this.')).toBeInTheDocument();
  });

  it('isn’t offered where people can’t teach, nor for a colleague’s', async () => {
    await open([notes()], { canTeach: false });
    expect(names()).toEqual([]);
  });

  it('does nothing when they change their mind', async () => {
    const { server } = await open([notes()]);
    press('Share');
    fireEvent.click((await dialog('Share with everyone?')).getByRole('button', { name: 'Cancel' }));
    await closed();
    expect(server.shares).toEqual([]);
    await waitFor(() => expect(button('Share')).toHaveFocus());
  });

  it('says whose skill has the name already, and leads to renaming', async () => {
    const { server } = await open([notes()]);
    const taken = 'There’s already a “Meeting notes”, from Dana. Rename yours first.';
    server.intercept = (method) => (method === 'POST' ? refusal(409, 'name-taken', taken) : null);
    press('Share');
    const ask = await dialog('Share with everyone?');
    fireEvent.click(ask.getByRole('button', { name: 'Share' }));
    expect(await ask.findByText(taken)).toBeInTheDocument();
    fireEvent.click(ask.getByRole('button', { name: 'Rename' }));
    const edit = await dialog('Edit skill');
    await waitFor(() => expect(edit.getByRole('textbox', { name: 'Name' })).toHaveFocus());
    expect(screen.queryByRole('dialog', { name: 'Share with everyone?' })).toBeNull();
    // The button that led here is gone. The one that shares it isn't.
    fireEvent.click(edit.getByRole('button', { name: 'Cancel' }));
    await closed();
    await waitFor(() => expect(button('Share')).toHaveFocus());
  });

  it('says so when the skill changed since it was read, shows it as it is now, and shares nothing', async () => {
    const { server } = await open([notes()]);
    press('Share');
    Object.assign(server.skills[0]!, { steps: 'Newer steps', revision: 'r2' });
    const ask = await dialog('Share with everyone?');
    fireEvent.click(ask.getByRole('button', { name: 'Share' }));
    expect(await ask.findByText('Read it again, then share it.')).toBeInTheDocument();
    await waitFor(() => expect(document.body).toHaveTextContent('Newer steps'));
    fireEvent.click(ask.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(server.shares).toHaveLength(2));
    // Still the one they had read when the dialog came up.
    expect(server.shares.map((s) => s.revision)).toEqual(['r1', 'r1']);
    expect(server.skills[0]!.share!.state).toBe('private');
  });

  it.each([
    [404, 'This skill was deleted.'],
    [403, 'You can’t share this skill any more.'],
    [500, 'We couldn’t share this just now. Try again.'],
  ])('says why when it fails (%i)', async (status, words) => {
    const { server } = await open([notes()]);
    server.intercept = (method) => (method === 'POST' ? new Response(null, { status }) : null);
    press('Share');
    const ask = await dialog('Share with everyone?');
    fireEvent.click(ask.getByRole('button', { name: 'Share' }));
    expect(await ask.findByText(words)).toBeInTheDocument();
  });

  describe('that the safety check has a warning about', () => {
    const WARNING = 'Check this before you share it. It seems to send a password or key somewhere.';
    async function warned() {
      const { server } = await open([notes()], { admin: true });
      server.flags = () => WARNING;
      press('Share');
      const ask = await dialog('Share with everyone?');
      fireEvent.click(ask.getByRole('button', { name: 'Share' }));
      expect(await ask.findByText(WARNING)).toBeInTheDocument();
      return { server, anyway: () => fireEvent.click(ask.getByRole('button', { name: 'Share anyway' })) };
    }

    it('goes out when the admin says so', async () => {
      const { server, anyway } = await warned();
      expect(server.skills[0]!.sharing).toBe('private');
      const now = performance.now.bind(performance);
      vi.spyOn(performance, 'now').mockImplementation(() => now() + 500);
      anyway();
      expect(await text(HAS_IT)).toBeInTheDocument();
      expect(server.shares).toEqual([{ id: 'notes', revision: 'r1' }, { id: 'notes', revision: 'r1', anyway: true }]);
    });

    it('doesn’t go out by the second half of a double click', async () => {
      const { server, anyway } = await warned();
      anyway();
      await act(async () => {});
      expect(server.shares).toHaveLength(1);
      expect(server.skills[0]!.sharing).toBe('private');
      expect(screen.getByText(WARNING)).toBeInTheDocument();
    });
  });
});

describe('while it waits for an admin', () => {
  it('can be taken back', async () => {
    const { server } = await open([notes('waiting')]);
    expect(await text(WAITING)).toBeInTheDocument();
    expect(names()).toEqual(['Take it back']);
    press('Take it back');
    await waitFor(() => expect(screen.queryByText(WAITING)).toBeNull());
    expect(server.requests).toContain('DELETE /api/skills/notes/share?only=request');
    expect(server.skills[0]!.share!.state).toBe('private');
    await waitFor(() => expect(button('Share')).toHaveFocus());
    await expectToast('Taken back');
  });

  it('says so when an admin answered first, and shows what they said', async () => {
    const { server } = await open([notes('waiting')]);
    Object.assign(server.skills[0]!, { sharing: 'shared', share: { state: 'shared', nameTaken: null } });
    press('Take it back');
    const said = await screen.findByText('An admin has answered already.');
    expect(await text(HAS_IT)).toBeInTheDocument();
    await waitFor(() => expect(said.closest('[tabindex="-1"]')).toHaveFocus());
    expect(names()).toEqual(['Stop sharing']);
  });

  it('says so when it can’t be taken back just now, and leaves it waiting', async () => {
    const { server } = await open([notes('waiting')]);
    server.intercept = (method) => (method === 'DELETE' ? new Response(null, { status: 500 }) : null);
    press('Take it back');
    expect(await screen.findByText('We couldn’t take this back just now. Try again.')).toBeInTheDocument();
    expect(await text(WAITING)).toBeInTheDocument();
    server.intercept = null;
    press('Take it back');
    await waitFor(() => expect(screen.queryByText(/couldn’t take this back/)).toBeNull());
  });

  it('says when another skill has the name by now, and leads to renaming', async () => {
    await open([notes('waiting', { share: { state: 'waiting', nameTaken: { title: 'Meeting notes', by: 'Dana' } } })]);
    expect(await text('There’s already a “Meeting notes”, from Dana. Rename yours to share it.')).toBeInTheDocument();
    expect(screen.getByText('Dana', { selector: 'bdi' })).toBeInTheDocument();
    expect(names()).toEqual(['Rename', 'Take it back']);
    press('Rename');
    expect((await dialog('Edit skill')).getByText('An admin will get this version to read instead.')).toBeInTheDocument();
  });

  it('doesn’t name whoever nobody can name', async () => {
    await open([notes('waiting', { share: { state: 'waiting', nameTaken: { title: 'Meeting notes', by: null } } })]);
    expect(await text('There’s already a “Meeting notes”. Rename yours to share it.')).toBeInTheDocument();
  });
});

describe('once everyone has it', () => {
  it('says so, and stops sharing after asking', async () => {
    const { server } = await open([notes('shared')]);
    expect(await text(HAS_IT)).toBeInTheDocument();
    expect(await openMenu()).toEqual(['Edit', 'Delete']);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    press('Stop sharing');
    const ask = await dialog('Stop sharing Meeting notes?');
    expect(ask.getByText('Everyone’s agents will forget it, except yours.')).toBeInTheDocument();
    fireEvent.click(ask.getByRole('button', { name: 'Stop sharing' }));
    await closed();
    expect(server.requests).toContain('DELETE /api/skills/notes/share');
    expect(screen.queryByText(HAS_IT)).toBeNull();
    await waitFor(() => expect(button('Share')).toHaveFocus());
    await expectToast('Sharing stopped');
  });

  it('says when it can’t stop just now', async () => {
    const { server } = await open([notes('shared')]);
    server.intercept = (method) => (method === 'DELETE' ? new Response(null, { status: 500 }) : null);
    press('Stop sharing');
    const ask = await dialog('Stop sharing Meeting notes?');
    fireEvent.click(ask.getByRole('button', { name: 'Stop sharing' }));
    expect(await ask.findByText('We couldn’t stop sharing this just now. Try again.')).toBeInTheDocument();
  });

  it('says that a change waits, and who has what meanwhile', async () => {
    await open([notes('change-waiting')]);
    expect(await text('Your change is waiting for an admin. Everyone else has the earlier version.')).toBeInTheDocument();
    expect(names()).toEqual(['Take it back', 'Stop sharing']);
  });

  it('says that an edit will wait, before it’s saved and after', async () => {
    await open([notes('shared')]);
    await choose('Edit');
    const edit = await dialog('Edit skill');
    expect(edit.getByText('Everyone else gets your change once an admin says yes.')).toBeInTheDocument();
    fireEvent.change(edit.getByRole('textbox', { name: 'How to do it' }), { target: { value: 'New steps' } });
    fireEvent.click(edit.getByRole('button', { name: 'Save' }));
    await closed();
    expect(await text('Your change is waiting for an admin. Everyone else has the earlier version.')).toBeInTheDocument();
  });

  it.each([
    ['shared', 'Everyone gets your change as soon as you save.'],
    // Another admin changed everyone's, or what they asked before they were an admin still waits.
    ['differs', 'Everyone else keeps the version they have for now.'],
    ['change-waiting', 'Everyone else keeps the version they have for now.'],
  ] as const)('tells an admin how far an edit goes (%s)', async (state, words) => {
    await open([notes(state)], { admin: true });
    await choose('Edit');
    expect((await dialog('Edit skill')).getByText(words)).toBeInTheDocument();
  });

  it('has nothing to say about an edit only their own agents will see', async () => {
    await open([notes()]);
    await choose('Edit');
    const edit = await dialog('Edit skill');
    expect(edit.queryByText(/everyone|admin/i)).toBeNull();
  });

  it('offers to share your version when everyone has another', async () => {
    const { server } = await open([notes('differs')]);
    expect(await text('Everyone else has another version.')).toBeInTheDocument();
    expect(names()).toEqual(['Share this version', 'Stop sharing']);
    press('Share this version');
    const ask = await dialog('Share this version?');
    expect(ask.getByText('It takes the place of the one everyone else has, once an admin says yes.')).toBeInTheDocument();
    fireEvent.click(ask.getByRole('button', { name: 'Share' }));
    expect(await text('Your change is waiting for an admin. Everyone else has the earlier version.')).toBeInTheDocument();
    expect(server.shares).toHaveLength(1);
  });

  it('asks for another name first when yours is taken', async () => {
    await open([notes('differs', { share: { state: 'differs', nameTaken: { title: 'Meeting notes', by: 'Dana' } } })]);
    expect(await text('There’s already a “Meeting notes”, from Dana. Rename yours to share it.')).toBeInTheDocument();
    expect(names()).toEqual(['Rename', 'Stop sharing']);
  });
});

describe('a colleague’s', () => {
  it('has no line and no button, but for an admin', async () => {
    await open([shared('triage', 'Noor', { title: 'Ticket triage' })]);
    expect(names()).toEqual([]);
    expect(screen.queryByText(HAS_IT)).toBeNull();
  });

  it('can be taken from everyone by an admin, who loses it too', async () => {
    const triage = shared('triage', 'Noor', { title: 'Ticket triage', share: { state: 'shared', nameTaken: null } });
    const { server, onNavigate } = await open([triage], { admin: true });
    expect(await text(HAS_IT)).toBeInTheDocument();
    expect(names()).toEqual(['Stop sharing']);
    press('Stop sharing');
    const ask = await dialog('Stop sharing Ticket triage?');
    expect(ask.getByText('Everyone’s agents will forget it, except Noor’s.')).toBeInTheDocument();
    fireEvent.click(ask.getByRole('button', { name: 'Stop sharing' }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ kind: 'skills' }, { replace: true }));
    expect(server.requests).toContain('DELETE /api/skills/triage/share');
  });
});

describe('deleting', () => {
  const remove = async (name: string) => {
    await choose('Delete');
    const ask = await dialog(`Delete ${name}?`);
    return { ask, go: () => fireEvent.click(ask.getByRole('button', { name: 'Delete' })) };
  };

  it.each([
    ['private', 'Your agents will forget it.', 'private'],
    ['waiting', 'Your agents will forget it.', 'private'],
    ['shared', 'Everyone’s agents will forget it.', 'shared'],
    ['differs', 'Everyone’s agents will forget it.', 'shared'],
  ] as const)('says who loses one that is %s, and sends what it said', async (state, words, sharing) => {
    const { server, onNavigate } = await open([notes(state)]);
    const { ask, go } = await remove('Meeting notes');
    expect(ask.getByText(words)).toBeInTheDocument();
    go();
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ kind: 'skills' }, { replace: true }));
    expect(server.requests).toContain(`DELETE /api/skills/notes?sharing=${sharing}`);
  });

  it('deletes nothing when everyone got it meanwhile, says so, and shows the page as it is now', async () => {
    const { server, onNavigate } = await open([notes('waiting')]);
    Object.assign(server.skills[0]!, { sharing: 'shared', share: { state: 'shared', nameTaken: null } });
    const { go } = await remove('Meeting notes');
    go();
    await closed();
    const said = await screen.findByText('Nothing was deleted. Who has this changed.');
    expect(await text(HAS_IT)).toBeInTheDocument();
    await waitFor(() => expect(said.closest('[tabindex="-1"]')).toHaveFocus());
    expect(server.skills).toHaveLength(1);
    expect(onNavigate).not.toHaveBeenCalled();
    const again = await remove('Meeting notes');
    expect(again.ask.getByText('Everyone’s agents will forget it.')).toBeInTheDocument();
    again.go();
    await waitFor(() => expect(server.skills).toEqual([]));
  });
});
