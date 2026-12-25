/** The + of a message box: a file, or skills by name. Through the real client, with only the server stood in for. */
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Composer } from '@project-ax/ui';
import { shared, skill, skillsServer, type SkillsServer, type StoredSkill } from '@/components/skills/__tests__/skills-server';
import { isChatKept } from '@/lib/kept-chat';
import { LeaveGuardHost } from '@/lib/leave-guard';
import { chatPlace, changeDraft, readDraft, useDraft } from '@/lib/workspace-draft-store';
import { AddToMessage, PickedSkills } from '../AddToMessage';

const PLACE = chatPlace('a-quill', 'c1');
const QUOTES = skill('compare-quotes', { title: 'Compare quotes' });
const NOTES = skill('notes', { title: 'Meeting notes' });
const VOICE = shared('brand-voice', 'Noor', { title: 'Brand voice' });
const NOORS = shared('compare-quotes', 'Noor', { title: 'Compare quotes (Noor)' });

let warn: MockInstance;
let server: SkillsServer;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  vi.unstubAllGlobals();
});

function Box({ disabled = false, onFiles = () => {} }: { disabled?: boolean; onFiles?: (files: File[]) => void }) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const { text } = useDraft(PLACE);
  return (
    <>
      <PickedSkills place={PLACE} fieldRef={fieldRef} disabled={disabled} />
      <Composer
        label="Message Quill"
        fieldRef={fieldRef}
        value={text}
        onChange={(value) => changeDraft(PLACE, () => ({ text: value }))}
        onSend={() => {}}
        tools={<AddToMessage place={PLACE} fieldRef={fieldRef} disabled={disabled} onFiles={onFiles} />}
      />
      <LeaveGuardHost />
    </>
  );
}
function show(skills: StoredSkill[], props: Parameters<typeof Box>[0] = {}) {
  server = skillsServer(skills);
  return render(<Box {...props} />);
}

const field = () => screen.getByRole('textbox', { name: 'Message Quill' });
const add = () => screen.getByRole('button', { name: 'Add to your message' });
const openMenu = async () => {
  fireEvent.pointerDown(add(), { button: 0, ctrlKey: false });
  return within(await screen.findByRole('menu'));
};
async function openSkills() {
  fireEvent.click((await openMenu()).getByRole('menuitem', { name: 'Use a skill' }));
  return within(await screen.findByRole('dialog', { name: 'Use a skill' }));
}
const boxes = (part: Pick<typeof screen, 'getAllByRole'>) => part.getAllByRole('checkbox').map((b) => (b as HTMLInputElement).labels?.[0]?.textContent);
const tags = () => {
  const list = screen.queryByRole('list', { name: 'Skills to use', hidden: true });
  return list === null ? [] : within(list).getAllByRole('listitem', { hidden: true }).map((i) => i.textContent);
};
const done = (dialog: ReturnType<typeof within>) => fireEvent.click(dialog.getByRole('button', { name: 'Done' }));
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

describe('the menu', () => {
  it('holds a file and a skill', async () => {
    show([QUOTES]);
    const menu = await openMenu();
    expect(menu.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Upload a file', 'Use a skill']);
    // Nobody asked for a skill yet.
    expect(server.requests).toEqual([]);
  });

  it('opens the browser’s own dialog for a file, and hands over what is chosen', async () => {
    const onFiles = vi.fn();
    show([QUOTES], { onFiles });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const click = vi.spyOn(input, 'click');
    fireEvent.click((await openMenu()).getByRole('menuitem', { name: 'Upload a file' }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    const file = new File(['x'], 'notes.pdf');
    fireEvent.change(input, { target: { files: [file] } });
    expect(onFiles).toHaveBeenCalledExactlyOnceWith([file]);
  });

  it('is off while the message can’t be changed, and so are its tags', () => {
    changeDraft(PLACE, () => ({ skills: [QUOTES] }));
    show([QUOTES], { disabled: true });
    expect(add()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove Compare quotes' })).toBeDisabled();
  });
});

describe('the menu, when a message goes out while it is open', () => {
  it('has nothing left to choose', async () => {
    const { rerender } = show([QUOTES]);
    const menu = await openMenu();
    const click = vi.spyOn(document.querySelector<HTMLInputElement>('input[type="file"]')!, 'click');
    rerender(<Box disabled />);
    for (const item of menu.getAllByRole('menuitem')) {
      expect(item).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(item);
    }
    expect(click).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    // It is there again as soon as there is something to do in it.
    rerender(<Box />);
    for (const item of menu.getAllByRole('menuitem')) expect(item).not.toHaveAttribute('aria-disabled');
  });
});

describe('picking skills', () => {
  it('lists yours, then your team’s, under the names the list gives them', async () => {
    show([QUOTES, NOTES, VOICE, NOORS]);
    const dialog = await openSkills();
    await dialog.findByRole('checkbox', { name: 'Compare quotes' });
    expect(boxes(within(dialog.getByRole('group', { name: 'Yours' })))).toEqual(['Compare quotes', 'Meeting notes']);
    expect(boxes(within(dialog.getByRole('group', { name: 'From your team' })))).toEqual(['Brand voice', 'Compare quotes (Noor)']);
    expect(dialog.queryByRole('searchbox')).toBeNull();
    // One way out besides Escape.
    expect(dialog.getAllByRole('button').map((b) => b.textContent)).toEqual(['Done']);
  });

  it('keeps the chat it picks for on screen while it is open', async () => {
    show([QUOTES]);
    expect(isChatKept()).toBe(false);
    const dialog = await openSkills();
    expect(isChatKept()).toBe(true);
    fireEvent.click(dialog.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(isChatKept()).toBe(false));
  });

  it('leaves out a part with nothing in it', async () => {
    show([VOICE]);
    const dialog = await openSkills();
    await dialog.findByRole('checkbox', { name: 'Brand voice' });
    expect(dialog.queryByRole('group', { name: 'Yours' })).toBeNull();
  });

  it('puts a tag on the message with each tick, in that order, and takes it off again', async () => {
    show([QUOTES, NOTES, VOICE, NOORS]);
    const dialog = await openSkills();
    const box = (name: string) => dialog.getByRole('checkbox', { name });
    fireEvent.click(await dialog.findByRole('checkbox', { name: 'Compare quotes (Noor)' }));
    expect(tags()).toEqual(['Compare quotes (Noor)']);
    fireEvent.click(box('Meeting notes'));
    fireEvent.click(box('Compare quotes'));
    expect(tags()).toEqual(['Compare quotes (Noor)', 'Meeting notes', 'Compare quotes']);
    // Only the one that was meant, though another has its id.
    fireEvent.click(box('Compare quotes (Noor)'));
    expect(tags()).toEqual(['Meeting notes', 'Compare quotes']);
    expect(box('Compare quotes')).toBeChecked();
    expect(box('Compare quotes (Noor)')).not.toBeChecked();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it.each([
    ['Done', done],
    ['Escape', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
  ])('goes back to the message with %s, with the words still in it', async (_how, close) => {
    show([QUOTES, NOTES]);
    fireEvent.change(field(), { target: { value: 'Which one is better?' } });
    const dialog = await openSkills();
    const first = await dialog.findByRole('checkbox', { name: 'Compare quotes' });
    await waitFor(() => expect(first).toHaveFocus());
    fireEvent.click(first);
    close(dialog);
    await closed();
    await waitFor(() => expect(field()).toHaveFocus());
    expect(field()).toHaveValue('Which one is better?');
    expect(tags()).toEqual(['Compare quotes']);
    // And it knows them the next time.
    const again = await openSkills();
    expect(await again.findByRole('checkbox', { name: 'Compare quotes' })).toBeChecked();
    expect(again.getByRole('checkbox', { name: 'Meeting notes' })).not.toBeChecked();
  });

  it('goes back to the message when the last tag is taken off', () => {
    changeDraft(PLACE, () => ({ text: 'Which one?', skills: [QUOTES, VOICE] }));
    show([]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Compare quotes' }));
    expect(screen.getByRole('button', { name: 'Remove Brand voice' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Brand voice' }));
    expect(field()).toHaveFocus();
    expect(tags()).toEqual([]);
    expect(readDraft(PLACE)).toMatchObject({ text: 'Which one?', skills: [] });
  });

  it('has a search field past eight, and keeps the ticks a search hides', async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => skill(`s-${i}`, { title: `Skill ${String(i + 1).padStart(2, '0')}` }));
    show([...many(19), VOICE]);
    const dialog = await openSkills();
    const search = await dialog.findByRole('searchbox', { name: 'Search skills' });
    await waitFor(() => expect(search).toHaveFocus());
    expect(boxes(dialog)).toHaveLength(20);
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Skill 07' }));
    fireEvent.change(search, { target: { value: 'brand' } });
    expect(boxes(dialog)).toEqual(['Brand voice']);
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Brand voice' }));
    fireEvent.change(search, { target: { value: 'zebra' } });
    expect(dialog.getByText('Nothing called “zebra”.')).toBeInTheDocument();
    expect(dialog.queryByRole('checkbox')).toBeNull();
    expect(tags()).toEqual(['Skill 07', 'Brand voice']);
    fireEvent.change(search, { target: { value: '' } });
    expect(dialog.getByRole('checkbox', { name: 'Skill 07' })).toBeChecked();
  });

  it('has none past eight only', async () => {
    show(Array.from({ length: 8 }, (_, i) => skill(`s-${i}`)));
    const dialog = await openSkills();
    await dialog.findByRole('checkbox', { name: 's-0' });
    expect(dialog.queryByRole('searchbox')).toBeNull();
  });

  it('only ever shows a name as text', async () => {
    const title = '<img src=x onerror=alert(1)> “a”, “b” and “c”.';
    show([skill('odd', { title })]);
    const dialog = await openSkills();
    fireEvent.click(await dialog.findByRole('checkbox', { name: title }));
    expect(tags()).toEqual([title]);
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('when there is nothing to pick from', () => {
  it('says so when the list can’t be read, and tries again', async () => {
    show([QUOTES]);
    server.intercept = () => new Response(null, { status: 500 });
    const dialog = await openSkills();
    expect(await dialog.findByText('We couldn’t load your skills just now.')).toBeInTheDocument();
    server.intercept = null;
    fireEvent.click(dialog.getByRole('button', { name: 'Try again' }));
    const first = await dialog.findByRole('checkbox', { name: 'Compare quotes' });
    // The button it was on is gone.
    await waitFor(() => expect(first).toHaveFocus());
  });

  it('says that the person has to sign in again, where trying again can’t help', async () => {
    show([QUOTES]);
    server.intercept = () => new Response(null, { status: 401 });
    const dialog = await openSkills();
    expect(await dialog.findByText(/sign in again/i)).toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('leads to the Skills page when there are none', async () => {
    show([]);
    const dialog = await openSkills();
    expect(await dialog.findByText('No skills yet.')).toBeInTheDocument();
    const link = dialog.getByRole('link', { name: 'Go to Skills' });
    expect(link).toHaveAttribute('href', '/workspace/skills');
    changeDraft(PLACE, () => ({ text: 'Half a sent' }));
    fireEvent.click(link);
    // Inside the app: a page that loads again would lose the words.
    await waitFor(() => expect(window.location.pathname).toBe('/workspace/skills'));
    expect(readDraft(PLACE).text).toBe('Half a sent');
  });

  it('can be closed while the list is on its way', async () => {
    show([QUOTES]);
    server.intercept = () => new Promise(() => {});
    const dialog = await openSkills();
    expect(dialog.getByText('Loading skills')).toBeInTheDocument();
    done(dialog);
    await closed();
    await waitFor(() => expect(field()).toHaveFocus());
  });
});
