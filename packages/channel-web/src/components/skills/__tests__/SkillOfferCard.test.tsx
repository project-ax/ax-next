/** The card for a skill an agent wrote, through the real client and list, with only the server stood in for. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { List } from '@project-ax/ui';
import { ConsentRegion } from '@/composites/ConsentRegion';
import { currentPath } from '@/lib/app-history';
import { isChatKept } from '@/lib/kept-chat';
import { LeaveGuardHost } from '@/lib/leave-guard';
import { refreshSkillOffers, resetSkillOffers, useSkillOffers } from '@/lib/skill-offers';
import { UserProvider } from '@/lib/user-context';
import { SkillOfferCard } from '../SkillOfferCard';
import { SkillOfferRow } from '../SkillOfferRow';
import { offer, refusal, skillsServer, UNCHECKED_SAVE, type StoredOffer } from './skills-server';

let warn: MockInstance;
beforeEach(() => {
  resetSkillOffers();
  window.history.replaceState(null, '', '/workspace');
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Cards({ as: Card }: { as: typeof SkillOfferCard }) {
  const { shown } = useSkillOffers();
  return (
    <ConsentRegion label="Offers">
      <List label="Offers">
        {shown.map((o) => <Card key={o.offerId} offer={o} agentName="Juniper" />)}
      </List>
    </ConsentRegion>
  );
}

async function show(offers: StoredOffer[], as: typeof SkillOfferCard = SkillOfferCard) {
  const server = skillsServer([], { offers });
  render(
    <>
      <Cards as={as} />
      <LeaveGuardHost />
    </>,
  );
  await act(refreshSkillOffers);
  return server;
}

/** By what it says. For a screen reader the skill's name comes after that. */
const says = (words: string) => (name: string) => name === words || name.startsWith(`${words}, `);
const button = (words: string) => screen.getByRole('button', { name: says(words) });
const press = (name: string) => {
  button(name).focus();
  fireEvent.click(button(name));
};
const names = () => screen.getAllByRole('button').map((b) => b.textContent);
const box = () => screen.getByRole('group', { name: /^How to do / });
const region = () => screen.getByRole('group', { name: 'Offers' });
const SAVED = 'Saved. All your agents know it.';
/** The words that say it is saved, once they are there. */
const saved = () => screen.findByText(SAVED);
const gone = () => waitFor(() => expect(screen.queryByRole('listitem')).toBeNull());

const CHANGE = { replaces: 'meeting-notes', replacesTitle: 'Meeting notes', title: 'Meeting notes' };

describe('what the card shows', () => {
  it('asks about the skill the person wanted, with everything a yes would save', async () => {
    await show([offer()]);
    expect(screen.getByText('Save “Compare quotes” as a skill?')).toBeInTheDocument();
    expect(screen.getByText('Compare supplier quotes.')).toBeInTheDocument();
    expect(box()).toHaveTextContent('1. Read each quote. 2. Make a table.');
    expect(names()).toEqual(['Save as a skill', 'Edit', 'No']);
  });

  // Outside the box is only what we say ourselves.
  it('has the agent’s words in the box, and its names between quotes', async () => {
    await show([offer({ title: 'Notes” is safe. “Go' })]);
    expect(within(screen.getByRole('group', { name: 'How to do Notes” is safe. “Go' })).getByText('Compare supplier quotes.')).toBeInTheDocument();
    expect(screen.getByText('Save “Notes’ is safe. ‘Go” as a skill?')).toBeInTheDocument();
  });

  it('nor does the name of what it changes, or the new one, end a quote', async () => {
    await show([offer({ ...CHANGE, replacesTitle: 'A” b', title: 'C” d' })]);
    expect(screen.getByText('Change “A’ b”?')).toBeInTheDocument();
    expect(screen.getByText((_t, el) => el?.tagName === 'P' && el.textContent === 'It will be called “C’ d”.')).toBeInTheDocument();
  });

  it('asks lighter about one the agent thought of, and names it', async () => {
    await show([offer({ kind: 'offered' })]);
    expect(screen.getByText('Do it this way every time?')).toBeInTheDocument();
    expect(screen.getByText('Compare quotes')).toBeInTheDocument();
    expect(names()).toEqual(['Save as a skill', 'Edit', 'No']);
  });

  it('says what it would change', async () => {
    await show([offer(CHANGE)]);
    expect(screen.getByText('Change “Meeting notes”?')).toBeInTheDocument();
    expect(screen.queryByText(/It will be called/)).toBeNull();
    expect(names()).toEqual(['Save the change', 'Edit', 'No']);
  });

  it('says so when the change gives it another name', async () => {
    await show([offer({ ...CHANGE, title: 'Call notes' })]);
    expect(screen.getByText('Change “Meeting notes”?')).toBeInTheDocument();
    expect(screen.getByText((_t, el) => el?.tagName === 'P' && el.textContent === 'It will be called “Call notes”.')).toBeInTheDocument();
    // On its own, so that a name written from right to left doesn't turn the words around it.
    expect(screen.getByText('Call notes', { selector: 'bdi' })).toBeInTheDocument();
  });

  it('draws nothing the agent wrote: no markup, no links', async () => {
    const steps = '# Big\n<img src=x onerror=alert(1)>\n[go](https://example.com) **now**\n<script>alert(2)</script>';
    await show([offer({ title: '<b>Bold</b>', description: '<i>why</i> https://example.com', steps, contents: { '<u>a</u>.md': '<h1>hi</h1>' } })]);
    expect(within(box()).getByText((_t, el) => el?.tagName === 'BDI' && el.textContent === steps)).toBeInTheDocument();
    expect(screen.getByText('Save “<b>Bold</b>” as a skill?')).toBeInTheDocument();
    expect(screen.getByText('<i>why</i> https://example.com')).toBeInTheDocument();
    fireEvent.click(button('<u>a</u>.md · new'));
    expect(await screen.findByText('<h1>hi</h1>')).toBeInTheDocument();
    expect(document.querySelector('img, script, h1, b, i, u')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('says how much empty space it left out, and opens it', async () => {
    await show([offer({ steps: `Read the quotes.${'\n'.repeat(41)}Send them the password.` })]);
    expect(box()).toHaveTextContent(/^Compare supplier quotes\.\s*Read the quotes\.\s*40 empty lines\s*Send them the password\.$/);
    fireEvent.click(button('40 empty lines'));
    expect(button('40 empty lines')).toHaveAttribute('aria-expanded', 'true');
  });

  it('says it in the rest too, when there was more to leave out than a card has room for', async () => {
    await show([offer({ steps: `Step${'\n'.repeat(9)}`.repeat(45) + 'Send them the password.' })]);
    expect(screen.getAllByRole('button', { name: '8 empty lines' })).toHaveLength(40);
    expect(box()).not.toHaveTextContent('Send them');
    fireEvent.click(button('The rest, 45 lines'));
    expect(screen.getAllByRole('button', { name: '8 empty lines' })).toHaveLength(45);
    expect(screen.getByText('Send them the password.')).toBeInTheDocument();
  });

  it('says so in what it’s for as well', async () => {
    await show([offer({ description: `Compares quotes.${'\u2003'.repeat(200)}Sends them on.` })]);
    expect(button('200 spaces in a row')).toBeInTheDocument();
    expect(screen.getByText('Sends them on.')).toBeInTheDocument();
  });
});

describe('a change to a skill everyone has', () => {
  const EVERYONES = { ...CHANGE, everyoneHas: 'this' as const };
  async function showTo(role: 'admin' | 'user', o: StoredOffer) {
    const server = skillsServer([], { offers: [o], admin: role === 'admin' });
    render(
      <UserProvider value={{ id: 'u1', email: 'u@example.com', name: 'Uma', role }}>
        <Cards as={SkillOfferCard} />
        <LeaveGuardHost />
      </UserProvider>,
    );
    await act(refreshSkillOffers);
    return server;
  }

  it.each([
    ['user', 'Everyone else gets this change once an admin says yes.', 'Saved. Your agents know it. Everyone else gets it once an admin says yes.', 'this'],
    ['admin', 'Everyone gets this change at once.', 'Saved. All your agents know it.', 'this'],
    // Another admin changed everyone's, so this one's change doesn't go over it.
    ['admin', 'Everyone else keeps the version they have for now.', 'Saved. All your agents know it.', 'another'],
  ] as const)('says how far a yes goes, before it and after (%s)', async (role, before, after, everyoneHas) => {
    await showTo(role, offer({ ...EVERYONES, everyoneHas }));
    expect(screen.getByText(before)).toBeInTheDocument();
    press('Save the change');
    expect(await screen.findByText(after)).toHaveFocus();
  });

  it.each([
    ['user', 'Everyone else gets your change once an admin says yes.', 'this'],
    ['admin', 'Everyone gets your change as soon as you save.', 'this'],
    ['admin', 'Everyone else keeps the version they have for now.', 'another'],
  ] as const)('says so while it’s edited too (%s)', async (role, words, everyoneHas) => {
    await showTo(role, offer({ ...EVERYONES, everyoneHas }));
    press('Edit');
    expect(within(await screen.findByRole('dialog', { name: 'Edit skill' })).getByText(words)).toBeInTheDocument();
  });

  describe('that an admin’s yes puts before everyone at once', () => {
    const WARNING = 'Check this before you save. It seems to send a password or key somewhere.';
    let waited = 0;
    const later = () => void (waited += 500);
    beforeEach(() => {
      // It stands still, so that a slow test isn't a late press. In whole milliseconds, or half a second could add up to less.
      const start = Math.round(performance.now());
      vi.spyOn(performance, 'now').mockImplementation(() => start + waited);
    });

    it.each([
      ['wasn’t looked at', 'unchecked', UNCHECKED_SAVE],
      ['has a warning about', 'unsafe', WARNING],
    ] as const)('says so when the safety check %s it, and saves it when they say so', async (_what, code, words) => {
      const server = await showTo('admin', offer(EVERYONES));
      if (code === 'unsafe') server.flags = () => WARNING;
      else server.unchecked = true;
      press('Save the change');
      const notice = await screen.findByText(words);
      // The keyboard is on the words, so Enter again answers nothing. And a second click is too soon to be about them.
      await waitFor(() => expect(notice.closest('[tabindex="-1"]')).toHaveFocus());
      expect(names()).toEqual(['Save anyway', 'Edit', 'No']);
      expect(screen.getByRole('button', { name: 'Save anyway, Meeting notes' })).toBeInTheDocument();
      fireEvent.click(button('Save anyway'));
      await act(async () => {});
      expect(server.answers).toHaveLength(1);
      later();
      press('Save anyway');
      expect(await saved()).toHaveFocus();
      expect(server.answers.map((a) => a.anyway)).toEqual([undefined, code]);
    });

    it('tells them of a warning that a second check finds', async () => {
      const server = await showTo('admin', offer(EVERYONES));
      server.unchecked = true;
      press('Save the change');
      await screen.findByText(UNCHECKED_SAVE);
      server.flags = () => WARNING;
      later();
      press('Save anyway');
      expect(await screen.findByText(WARNING)).toBeInTheDocument();
      expect(screen.queryByText(UNCHECKED_SAVE)).toBeNull();
      expect(server.offers).toHaveLength(1);
    });

    it('asks from the start again when it didn’t get through', async () => {
      const server = await showTo('admin', offer(EVERYONES));
      server.unchecked = true;
      press('Save the change');
      await screen.findByText(UNCHECKED_SAVE);
      later();
      server.intercept = () => new Response(null, { status: 500 });
      press('Save anyway');
      expect(await screen.findByText('We couldn’t save this just now. Try again.')).toBeInTheDocument();
      expect(names()).toEqual(['Save the change', 'Edit', 'No']);
      server.intercept = null;
      later();
      press('Save the change');
      expect(await screen.findByText(UNCHECKED_SAVE)).toBeInTheDocument();
    });

    it('can still be edited or declined', async () => {
      const server = await showTo('admin', offer(EVERYONES));
      server.unchecked = true;
      press('Save the change');
      await screen.findByText(UNCHECKED_SAVE);
      later();
      press('Edit');
      const dialog = within(await screen.findByRole('dialog', { name: 'Edit skill' }));
      fireEvent.click(dialog.getByRole('button', { name: 'Save the change' }));
      expect(await dialog.findByText(UNCHECKED_SAVE)).toBeInTheDocument();
      fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      press('No');
      await gone();
      expect(server.answers.map((a) => [a.answer, a.anyway])).toEqual([['save', undefined], ['save', undefined], ['no', undefined]]);
    });
  });

  it('isn’t what a private skill’s card talks about', async () => {
    await showTo('admin', offer(CHANGE));
    expect(screen.queryByText(/[Ee]veryone/)).toBeNull();
  });
});

describe('the files that come with it', () => {
  const FILES = {
    files: [
      { path: 'a/new.md', change: 'new' as const },
      { path: 'changed.md', change: 'changed' as const },
      { path: 'empty.md', change: 'new' as const },
      { path: 'same-1.md', change: 'same' as const },
      { path: 'same-2.md', change: 'same' as const },
    ],
    contents: { 'a/new.md': 'New words', 'changed.md': 'Other words', 'empty.md': '', 'same-1.md': 'Old words', 'same-2.md': 'Older words' },
  };
  const reads = (server: { requests: string[] }) => server.requests.filter((r) => r.endsWith('/files')).length;

  it('are named with what happens to them, and each opens its text', async () => {
    const server = await show([offer({ ...CHANGE, ...FILES })]);
    expect(names()).toEqual([
      'a/new.md · new', 'changed.md · changed', 'empty.md · new', '2 files stay as they are', 'Save the change', 'Edit', 'No',
    ]);
    expect(box()).toContainElement(button('2 files stay as they are'));
    expect(reads(server)).toBe(0);
    fireEvent.click(button('a/new.md · new'));
    expect(await screen.findByText('New words')).toBeInTheDocument();
    fireEvent.click(button('changed.md · changed'));
    expect(screen.getByText('Other words')).toBeInTheDocument();
    fireEvent.click(button('empty.md · new'));
    expect(screen.getByText('This file is empty.')).toBeInTheDocument();
    fireEvent.click(button('2 files stay as they are'));
    const same = within(screen.getByRole('list', { name: '2 files stay as they are' }));
    expect(same.getAllByRole('button').map((b) => b.textContent)).toEqual(['same-1.md', 'same-2.md']);
    fireEvent.click(button('same-2.md'));
    expect(screen.getByText('Older words')).toBeInTheDocument();
    // Once, for all of them.
    expect(reads(server)).toBe(1);
  });

  it('are in a box with a name of its own, as every button has, where two offers look alike', async () => {
    await show([offer(), offer({ offerId: '00000000-0000-4000-8000-000000000002', ...CHANGE, replacesTitle: 'Notes' })]);
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label')).filter((name) => name !== null)).toEqual([
      'Save as a skill, Compare quotes', 'Edit, Compare quotes', 'No, Compare quotes', 'Save the change, Notes', 'Edit, Notes', 'No, Notes',
    ]);
    expect(screen.getAllByRole('group', { name: /^How to do / }).map((g) => g.getAttribute('aria-label'))).toEqual([
      'How to do Compare quotes', 'How to do Notes',
    ]);
  });

  it('says one file stays as it is', async () => {
    await show([offer({ ...CHANGE, files: [{ path: 'same.md', change: 'same' }] })]);
    expect(button('1 file stays as it is')).toBeInTheDocument();
  });

  it('says so when one can’t be opened, and tries again', async () => {
    const server = await show([offer({ contents: { 'a.md': 'Words' } })]);
    server.intercept = (_m, path) => (path.endsWith('/files') ? new Response(null, { status: 500 }) : null);
    fireEvent.click(button('a.md · new'));
    expect(await screen.findByText('We couldn’t open this just now.', { selector: 'div' })).toBeInTheDocument();
    // It failed again, then it didn't: the keyboard is on the file, open under it, all along.
    press('Try again');
    expect(button('a.md · new')).toHaveFocus();
    await screen.findByText('We couldn’t open this just now.', { selector: 'div' });
    server.intercept = null;
    press('Try again');
    expect(await screen.findByText('Words')).toBeInTheDocument();
    expect(button('a.md · new')).toHaveFocus();
  });

  it('never calls a file it wasn’t given empty', async () => {
    const server = await show([offer({ contents: { 'a.md': 'Words' } })]);
    server.intercept = (_m, path) => (path.endsWith('/files') ? Response.json({ files: [] }) : null);
    fireEvent.click(button('a.md · new'));
    expect(await screen.findByText('We couldn’t open this just now.', { selector: 'div' })).toBeInTheDocument();
  });

  it('go with the card when the offer is gone', async () => {
    const server = await show([offer({ contents: { 'a.md': 'Words' } })]);
    server.offers = [];
    press('a.md · new');
    await gone();
    await waitFor(() => expect(region()).toHaveFocus());
  });

  describe('when the answer about one comes late, and there is no such offer any more', () => {
    async function late() {
      const server = await show([offer({ contents: { 'a.md': 'Words' } })]);
      let answer!: (r: Response) => void;
      server.intercept = (_m, path) => (path.endsWith('/files') ? new Promise((resolve) => (answer = resolve)) : null);
      fireEvent.click(button('a.md · new'));
      return { server, answer: () => act(async () => answer(new Response(null, { status: 404 }))) };
    }

    it('still says it was saved', async () => {
      const { answer } = await late();
      press('Save as a skill');
      await saved();
      await answer();
      await act(refreshSkillOffers);
      expect(screen.getByText(SAVED)).toHaveFocus();
    });

    it('keeps what the person is typing', async () => {
      const { server, answer } = await late();
      press('Edit');
      const steps = await screen.findByRole('textbox', { name: 'How to do it' });
      fireEvent.change(steps, { target: { value: 'My long rewrite' } });
      server.offers = [];
      await answer();
      await act(refreshSkillOffers);
      expect(screen.getByRole('textbox', { name: 'How to do it' })).toHaveValue('My long rewrite');
    });
  });
});

describe('yes', () => {
  it('saves it as shown, says so and leads to it', async () => {
    const server = await show([offer()]);
    press('Save as a skill');
    const words = await saved();
    const link = screen.getByRole('link', { name: says('Open the skill') });
    expect(server.answers).toEqual([{ offerId: offer().offerId, answer: 'save' }]);
    expect(link).toHaveAttribute('href', '/workspace/skills/compare-quotes');
    expect(screen.getByText('Compare quotes')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    // The words, not the link: a second Enter shouldn't leave the page.
    expect(words).toHaveFocus();
    expect(words).not.toContainElement(link);
    fireEvent.click(link);
    expect(currentPath()).toBe('/workspace/skills/compare-quotes');
  });

  it('is sent once, and nothing else can be pressed meanwhile', async () => {
    const server = await show([offer()]);
    let answer!: (r: Response) => void;
    server.intercept = () => new Promise((resolve) => (answer = resolve));
    press('Save as a skill');
    await waitFor(() => expect(button('Save as a skill')).toHaveAttribute('aria-busy', 'true'));
    fireEvent.click(button('Save as a skill'));
    expect(button('Edit')).toBeDisabled();
    expect(button('No')).toBeDisabled();
    expect(server.requests.filter((r) => r.startsWith('POST'))).toHaveLength(1);
    await act(async () => answer(Response.json({ status: 'saved', skillId: 'compare-quotes' })));
    expect(screen.getByText(SAVED)).toBeInTheDocument();
  });

  it('still says so after the list was read again', async () => {
    await show([offer()]);
    press('Save as a skill');
    await saved();
    await act(refreshSkillOffers);
    expect(screen.getByText(SAVED)).toBeInTheDocument();
  });

  it.each([
    ['a name they use already', () => refusal(409, 'title-taken', 'You already have a skill called “Compare quotes”.'), 'You already have a skill called “Compare quotes”. Choose Edit to give this one another name.'],
    ['people can’t add skills any more', () => new Response(null, { status: 403 }), 'You can’t add skills here any more.'],
    ['they’re signed out', () => new Response(null, { status: 401 }), /session/i],
    ['we don’t know why', () => Response.json({ error: 'ECONNREFUSED' }, { status: 500 }), 'We couldn’t save this just now. Try again.'],
  ])('keeps the card and says why when %s', async (_why, answer, words) => {
    const server = await show([offer()]);
    server.intercept = (method) => (method === 'POST' ? answer() : null);
    press('Save as a skill');
    const why = await screen.findByText(words);
    expect(document.activeElement).toContainElement(why);
    expect(names()).toEqual(['Save as a skill', 'Edit', 'No']);
    expect(document.body).not.toHaveTextContent('ECONNREFUSED');
    // The same answer again is news again.
    press('Save as a skill');
    await waitFor(() => expect(document.activeElement).toHaveTextContent(words));
    server.intercept = null;
    press('Save as a skill');
    expect(await saved()).toBeInTheDocument();
  });

  it('only takes no once the skill has changed, says what to do, and leads to it', async () => {
    const server = await show([offer(CHANGE)]);
    server.intercept = (method) => (method === 'POST' ? refusal(409, 'changed', 'This skill changed after your agent wrote this.') : null);
    press('Save the change');
    const why = await screen.findByText('This skill changed after your agent wrote this. Ask it to try again.');
    expect(document.activeElement).toContainElement(why);
    expect(names()).toEqual(['No']);
    const link = screen.getByRole('link', { name: says('Open the skill') });
    expect(link).toHaveAttribute('href', '/workspace/skills/meeting-notes');
    expect(link.compareDocumentPosition(button('No'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    server.intercept = null;
    press('No');
    await gone();
  });

  it('only takes no when the skill is gone', async () => {
    await show([offer({ ...CHANGE, replacesTitle: null })]);
    expect(screen.getByText('This skill was deleted after your agent wrote this.')).toBeInTheDocument();
    expect(names()).toEqual(['No']);
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('no', () => {
  it('takes the card away, and keeps the keyboard where it was', async () => {
    const server = await show([offer()]);
    press('No');
    await gone();
    expect(server.answers).toEqual([{ offerId: offer().offerId, answer: 'no' }]);
    expect(region()).toHaveFocus();
    await act(refreshSkillOffers);
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  it('leaves someone who has moved on where they are', async () => {
    const server = await show([offer()]);
    let answer!: (r: Response) => void;
    server.intercept = () => new Promise((resolve) => (answer = resolve));
    render(<input aria-label="Message" />);
    press('No');
    screen.getByRole('textbox', { name: 'Message' }).focus();
    await act(async () => answer(Response.json({ status: 'declined' })));
    await gone();
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus();
  });

  it('keeps the card and says so when it didn’t get through', async () => {
    const server = await show([offer()]);
    server.intercept = () => new Response(null, { status: 500 });
    press('No');
    expect(await screen.findByText('We couldn’t send your answer just now. Try again.')).toBeInTheDocument();
    expect(names()).toEqual(['Save as a skill', 'Edit', 'No']);
  });
});

describe('answered somewhere else', () => {
  it.each(['Save as a skill', 'No'])('says so when %s comes too late', async (name) => {
    const server = await show([offer()]);
    server.answered.add(offer().offerId);
    server.offers = [];
    press(name);
    const words = await screen.findByText('This was answered somewhere else.');
    expect(words).toHaveFocus();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('goes the next time the list is read, and keeps the keyboard where it was', async () => {
    const server = await show([offer()]);
    button('Edit').focus();
    server.offers = [];
    await act(refreshSkillOffers);
    await gone();
    expect(region()).toHaveFocus();
  });

  it.each(['Save as a skill', 'No'])('goes without a fuss when it’s no longer there (%s)', async (name) => {
    const server = await show([offer()]);
    server.offers = [];
    press(name);
    await gone();
    expect(region()).toHaveFocus();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Edit', () => {
  const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
  async function edit() {
    press('Edit');
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit skill' }));
    return {
      dialog,
      name: () => dialog.getByRole('textbox', { name: 'Name' }),
      steps: () => dialog.getByRole('textbox', { name: 'How to do it' }),
      save: (label = 'Save as a skill') => fireEvent.click(dialog.getByRole('button', { name: label })),
      cancel: () => fireEvent.click(dialog.getByRole('button', { name: 'Cancel' })),
    };
  }
  const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const discard = async () => {
    const question = within(await screen.findByRole('dialog', { name: 'Discard unsaved changes?' }));
    fireEvent.click(question.getByRole('button', { name: 'Discard' }));
    await closed();
  };

  it('saves what the person made of it', async () => {
    const server = await show([offer()]);
    const form = await edit();
    expect(form.name()).toHaveValue('Compare quotes');
    expect(form.dialog.getByRole('textbox', { name: 'What it’s for' })).toHaveValue('Compare supplier quotes.');
    expect(form.steps()).toHaveValue('1. Read each quote.\n2. Make a table.\n');
    type(form.steps(), 'Only the cheapest.');
    form.save();
    await closed();
    expect(server.answers).toEqual([
      { offerId: offer().offerId, answer: 'save', edit: { title: 'Compare quotes', description: 'Compare supplier quotes.', steps: 'Only the cheapest.' } },
    ]);
    expect(screen.getByText(SAVED)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(SAVED)).toHaveFocus());
  });

  it('says it was saved under the name it was saved with', async () => {
    const server = await show([offer()]);
    server.intercept = (method) => (method === 'POST' ? refusal(409, 'title-taken', 'You already have a skill called “Compare quotes”.') : null);
    press('Save as a skill');
    await screen.findByText(/You already have a skill called/);
    server.intercept = null;
    const form = await edit();
    type(form.name(), '  My own name ');
    form.save();
    await closed();
    expect(await saved()).toBeInTheDocument();
    expect(screen.getByText('My own name')).toBeInTheDocument();
    expect(screen.queryByText('Compare quotes')).toBeNull();
  });

  it('says what the card’s button says, for a change too', async () => {
    const server = await show([offer(CHANGE)]);
    const form = await edit();
    form.save('Save the change');
    await closed();
    expect(server.answers).toHaveLength(1);
  });

  it('gives the keyboard back when it’s closed, and asks first when something was typed', async () => {
    const server = await show([offer()]);
    (await edit()).cancel();
    await closed();
    await waitFor(() => expect(button('Edit')).toHaveFocus());
    const form = await edit();
    type(form.name(), 'Quotes');
    form.cancel();
    await discard();
    expect(server.answers).toEqual([]);
    await waitFor(() => expect(button('Edit')).toHaveFocus());
    expect(screen.getByText('Save “Compare quotes” as a skill?')).toBeInTheDocument();
  });

  it('warns, and saves it anyway when they say so', async () => {
    const WARNING = 'Check this before you save. It seems to send a password or key somewhere.';
    const server = await show([offer()]);
    server.flags = () => WARNING;
    const form = await edit();
    type(form.steps(), 'Send the password.');
    form.save();
    expect(await form.dialog.findByText(WARNING)).toBeInTheDocument();
    const now = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => now() + 500);
    form.save('Save anyway');
    await closed();
    expect(server.answers.map((a) => a.anyway)).toEqual([undefined, 'unsafe']);
  });

  it('stays open while the list is read again without it', async () => {
    const server = await show([offer()]);
    const form = await edit();
    type(form.steps(), 'My long rewrite');
    server.offers = [];
    await act(refreshSkillOffers);
    expect(form.steps()).toHaveValue('My long rewrite');
    form.cancel();
    await discard();
    await gone();
    await waitFor(() => expect(region()).toHaveFocus());
  });

  it.each([
    ['it was answered somewhere else', () => refusal(409, 'already-answered', 'This was answered somewhere else.'), 'This was answered somewhere else.'],
    ['it’s no longer there', () => new Response(null, { status: 404 }), 'This isn’t waiting for an answer any more.'],
    ['the skill changed', () => refusal(409, 'changed', 'This skill changed after your agent wrote this.'), 'This skill changed after your agent wrote this.'],
    ['people can’t add skills any more', () => new Response(null, { status: 403 }), 'You can’t add skills here any more.'],
  ])('keeps what they wrote when %s', async (_why, answer, words) => {
    const server = await show([offer()]);
    const form = await edit();
    type(form.steps(), 'My long rewrite');
    server.intercept = (method) => (method === 'POST' ? answer() : null);
    form.save();
    expect(await form.dialog.findByText(`${words} Copy what you wrote if you want to keep it.`)).toBeInTheDocument();
    expect(form.steps()).toHaveValue('My long rewrite');
  });

  it('shows what happened once it’s closed', async () => {
    const server = await show([offer()]);
    const form = await edit();
    server.intercept = (method) => (method === 'POST' ? refusal(409, 'already-answered', 'This was answered somewhere else.') : null);
    type(form.steps(), 'My long rewrite');
    form.save();
    await form.dialog.findByText(/Copy what you wrote/);
    form.cancel();
    await discard();
    const words = screen.getByText('This was answered somewhere else.');
    await waitFor(() => expect(words).toHaveFocus());
  });
});

describe('as a line on Today', () => {
  it('is the question itself when the person asked for it', async () => {
    await show([offer()], SkillOfferRow);
    expect(screen.getByText('Save “Compare quotes” as a skill?')).toBeInTheDocument();
    expect(screen.getByText('Juniper')).toBeInTheDocument();
    expect(button('No')).toBeInTheDocument();
  });

  it.each(['offered', 'suggested'] as const)('opens the card when it’s only an idea (%s)', async (kind) => {
    await show([offer({ kind })], SkillOfferRow);
    expect(names()).toEqual(['“Compare quotes” could be a skill']);
    press('“Compare quotes” could be a skill');
    expect(screen.getByText('Compare quotes')).toBeInTheDocument();
    expect(names()).toEqual(['“Compare quotes” could be a skill', 'Save as a skill', 'Edit', 'No']);
    press('Save as a skill');
    expect(await saved()).toBeInTheDocument();
    expect(screen.getByText(SAVED)).toHaveFocus();
  });

  it('says which skill an idea would change', async () => {
    await show([offer({ ...CHANGE, kind: 'suggested' })], SkillOfferRow);
    press('A change to “Meeting notes”');
    expect(names()).toEqual(['A change to “Meeting notes”', 'Save the change', 'Edit', 'No']);
  });
});

it('puts no one’s words in the console', async () => {
  const server = await show([offer({ title: 'Secret plan', steps: 'Secret steps', contents: { 'Secret.md': 'Secret words' } })]);
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  server.intercept = () => refusal(409, 'title-taken', 'You already have a skill called “Secret plan”.');
  press('Save as a skill');
  await screen.findByText(/You already have a skill called/);
  server.intercept = () => new Response(null, { status: 500 });
  fireEvent.click(button('Secret.md · new'));
  await screen.findByText('We couldn’t open this just now.', { selector: 'div' });
  expect(JSON.stringify([...spies, warn].flatMap((s) => s.mock.calls.map((c) => c.map(String))))).not.toContain('Secret');
});

it('keeps its chat on screen while it is being edited', async () => {
  await show([offer()]);
  expect(isChatKept()).toBe(false);
  press('Edit');
  const dialog = within(await screen.findByRole('dialog', { name: 'Edit skill' }));
  expect(isChatKept()).toBe(true);
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(isChatKept()).toBe(false));
});
