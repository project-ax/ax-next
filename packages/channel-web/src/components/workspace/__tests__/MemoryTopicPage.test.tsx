/** One topic: a heading for each thing in it, and what is known about that. */
import { act, cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workspaceApi, WorkspaceApiError } from '@/lib/workspace-api';
import type { MemoryPages } from '@/lib/workspace-types';
import { savedAs } from '@/test-utils/memory';
import { freezeClock, thawClock } from '@/test-utils/time';
import { advice, button, click, COMPANY, customers, dialog, fellside, lines, list, listed, outage, pagesOf, press, renewal, row, seats, SENTENCE, show, spare, thing, times, topic, type } from './memory-pages-fixture';

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      readMemoryPages: vi.fn(),
      correctMemory: vi.fn(),
      uncorrectMemory: vi.fn(),
      forgetMemory: vi.fn(),
      forgetMemoryThing: vi.fn(),
      unforgetMemory: vi.fn(),
    },
  };
});
const api = vi.mocked(workspaceApi);
const answers = (pages: MemoryPages) => api.readMemoryPages.mockResolvedValue(pages);
const harbor = thing('t-harb', 'Harbor Dental', [{ text: 'Harbor Dental signed in May.', memories: [row('h1', 'signed')] }]);
const oldpine = thing('t-pine', 'Oldpine', [{ text: 'Oldpine left last year.', memories: [row('p1', 'left')] }], { over: true, more: [row('p2', 'paid late')] });
const CUSTOMERS = pagesOf([{ ...customers, things: [fellside, harbor, oldpine] }]);
const EVERYTHING = ['m1', 'm2', 'm3', 'm4', 'm5'];
const NOTHING_HERE = 'Juniper doesn’t remember anything here now.';
const PRESS_IT = 'Something off? Press it to fix it.';
const headings = () => screen.getAllByRole('heading', { level: 2 }).map((one) => one.textContent);

beforeEach(() => {
  freezeClock();
  vi.resetAllMocks();
  answers(CUSTOMERS);
  api.correctMemory.mockImplementation(savedAs('new'));
  api.uncorrectMemory.mockResolvedValue({ undone: true });
  api.forgetMemory.mockResolvedValue({ forgotten: true });
  api.forgetMemoryThing.mockResolvedValue({ ids: EVERYTHING });
  api.unforgetMemory.mockResolvedValue({ restored: [] });
});
afterEach(thawClock);

describe('a topic', () => {
  it('has a heading for each thing, its lines, and the rest in folds', async () => {
    await show({ at: 'customers' });
    expect(screen.getByRole('heading', { level: 1, name: 'Customers and partners' })).toBeInTheDocument();
    expect(headings()).toEqual(['Fellside', 'Harbor Dental']);
    expect(listed('Fellside').map((one) => one.textContent)).toEqual([SENTENCE, 'Fellside note: renews in March']);
    expect(times('Oldpine left last year.')).toBe(0);
    await press('1 more');
    expect(listed('More about Fellside')[0]).toHaveTextContent(/^Fellside note: likes a call before noonTue 12:00 PM/);
    await press('Finished');
    expect(headings()).toEqual(['Fellside', 'Harbor Dental', 'Oldpine']);
    await press('What Juniper told you');
    expect(listed('What Juniper told you')[0]).toHaveTextContent(/^Offer Fellside a credit\.Tue 12:00 PM/);
  });

  it('every line opens for who can change it, those in the folds too', async () => {
    await show({ at: 'customers' });
    for (const fold of ['1 more', 'Finished', 'What Juniper told you']) await press(fold);
    for (const line of screen.getAllByRole('listitem')) expect(within(line).getAllByRole('button')).toHaveLength(1);
    await press('Oldpine left last year.');
    expect(within(dialog()).getByRole('button', { name: 'Forget all of “Oldpine”' })).toBeInTheDocument();
    await press('Cancel');
    // What it said itself belongs to the topic, not to one thing.
    await press('Offer Fellside a credit.');
    expect(within(dialog()).queryByRole('button', { name: /^Forget all of/ })).toBeNull();
  });

  it('nothing opens for who can’t, and there is nothing to undo', async () => {
    answers({ ...CUSTOMERS, shared: true, canChange: false });
    await show({ at: 'customers', agent: { access: 'audience' } });
    for (const fold of ['1 more', 'Finished', 'What Juniper told you']) await press(fold);
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
    for (const line of screen.getAllByRole('listitem')) expect(within(line).queryAllByRole('button')).toEqual([]);
  });

  it('a thing with no more, and a topic with nothing finished or told, has no fold', async () => {
    answers(pagesOf([topic('customers', 'Customers and partners', [harbor])]));
    await show({ at: 'customers' });
    expect(screen.getAllByRole('button').map((one) => one.textContent)).toEqual(['Memory', 'Harbor Dental signed in May.']);
  });
});

describe('that a line can be pressed', () => {
  const memo = row('q1', 'one thing', { aboutText: 'Quarry' });
  const quarry = (over: Parameters<typeof thing>[3] = {}) => pagesOf([topic('market', 'Market', [thing('q', 'Quarry', [{ memories: [memo] }], over)])]);

  it('is said once, under the title and over the first thing', async () => {
    await show({ at: 'customers' });
    expect(times(PRESS_IT)).toBe(1);
    const line = screen.getByText(PRESS_IT);
    const after = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(screen.getByRole('heading', { level: 1 }), line)).toBe(true);
    expect(after(line, screen.getByRole('heading', { level: 2, name: 'Fellside' }))).toBe(true);
  });

  it('not to who can’t change it', async () => {
    answers({ ...CUSTOMERS, shared: true, canChange: false });
    await show({ at: 'customers', agent: { access: 'audience' } });
    expect(headings()).toEqual(['Fellside', 'Harbor Dental']);
    expect(times(PRESS_IT)).toBe(0);
  });

  it('not where nothing is, nor while it reads, nor when it couldn’t be read', async () => {
    answers({ ...COMPANY, emptyTopics: [{ id: 'market', name: 'Market' }] });
    await show({ at: 'market' });
    expect(times(NOTHING_HERE)).toBe(1);
    expect(times(PRESS_IT)).toBe(0);
    cleanup();

    api.readMemoryPages.mockReturnValue(new Promise(() => {}));
    await show({ at: 'customers' });
    expect(screen.getByRole('status')).toHaveTextContent('Reading what Juniper remembers');
    expect(times(PRESS_IT)).toBe(0);
    cleanup();

    api.readMemoryPages.mockRejectedValue(new WorkspaceApiError('/agents/a1/memory/pages', 503));
    await show({ at: 'customers' });
    expect(times('We could not read these memories.')).toBe(1);
    expect(times(PRESS_IT)).toBe(0);
  });

  it('not on the page with the topics, nor over a short list', async () => {
    answers(COMPANY);
    await show();
    expect(list('Topics')).toBeInTheDocument();
    expect(times(PRESS_IT)).toBe(0);
    cleanup();

    answers(pagesOf([customers]));
    await show();
    expect(list('What Juniper remembers')).toBeInTheDocument();
    expect(times(PRESS_IT)).toBe(0);
  });

  it('goes with the last line, and is back with it', async () => {
    answers(quarry());
    await show({ at: 'market' });
    expect(times(PRESS_IT)).toBe(1);
    await press('Quarry note: one thing');
    await press('Forget this');
    expect(listed('Quarry').map((one) => one.textContent)).toEqual(['Forgotten.Undo']);
    expect(times(PRESS_IT)).toBe(0);
    await press(/^Undo/);
    expect(times(PRESS_IT)).toBe(1);
  });

  it('goes with the last of two, when the one before it has left the page', async () => {
    answers(quarry({ more: [spare] }));
    await show({ at: 'market' });
    api.readMemoryPages.mockRejectedValue(new WorkspaceApiError('/agents/a1/memory/pages', 503));
    await press('1 more');
    await press('Quarry note: one thing');
    await press('Forget this');
    await press('Fellside note: likes a call before noon');
    await press('Forget this');
    expect(screen.getAllByRole('listitem').map((one) => one.textContent)).toEqual(['Forgotten.Undo']);
    expect(times(PRESS_IT)).toBe(0);
  });

  it('goes with all of the last thing', async () => {
    answers(quarry({ more: [spare] }));
    api.forgetMemoryThing.mockResolvedValue({ ids: ['q1', 'm4'] });
    await show({ at: 'market' });
    await press('Quarry note: one thing');
    await press('Forget all of “Quarry”');
    expect(listed('Quarry').map((one) => one.textContent)).toEqual(['Forgotten. Juniper won’t remember anything new that mentions “Quarry” unless you ask.Undo']);
    expect(times(PRESS_IT)).toBe(0);
  });

  it.each([
    ['“1 more”', quarry({ more: [spare] }).topics[0]!],
    ['“What Juniper told you”', { ...quarry().topics[0]!, told: [advice] }],
  ])('stays while there is one in %s', async (_, left) => {
    answers(pagesOf([left]));
    await show({ at: 'market' });
    await press('Quarry note: one thing');
    await press('Forget this');
    expect(times(PRESS_IT)).toBe(1);
  });

  it('isn’t read out again when a line changes', async () => {
    await show({ at: 'customers' });
    const line = screen.getByText(PRESS_IT);
    await press(SENTENCE);
    await type('Fellside dropped 45 seats.');
    // The same words in the same place, in no region that speaks, and not part of what the keyboard lands on.
    expect(screen.getByText(PRESS_IT)).toBe(line);
    expect(line.closest('[role="status"],[role="alert"],[aria-live]')).toBeNull();
    expect(line).not.toHaveAttribute('id');
    expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleDescription('');
  });
});

describe('a topic that isn’t there', () => {
  it('says that nothing is, under its own name, with the way back', async () => {
    answers({ ...COMPANY, emptyTopics: [{ id: 'people', name: 'People' }, { id: 'market', name: 'Market' }] });
    await show({ at: 'market' });
    expect(screen.getByRole('heading', { level: 1, name: 'Market' })).toBeInTheDocument();
    expect(times(NOTHING_HERE)).toBe(1);
    await press('Back to Memory');
    expect(list('Topics')).toBeInTheDocument();
    // Its row isn't there either.
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });

  it('an address that is no topic has no name', async () => {
    answers({ ...COMPANY, emptyTopics: [{ id: 'market', name: 'Market' }] });
    await show({ at: 'marketing' });
    expect(screen.getByRole('heading', { level: 1, name: 'Memory' })).toBeInTheDocument();
    expect(times(NOTHING_HERE)).toBe(1);
  });

  it('while it reads there are rows, and no claim', async () => {
    api.readMemoryPages.mockReturnValue(new Promise(() => {}));
    await show({ at: 'customers' });
    expect(screen.getByRole('status')).toHaveTextContent('Reading what Juniper remembers');
    expect(times(NOTHING_HERE)).toBe(0);
  });

  it('nothing is sorted yet, and then nobody answers any more: that isn’t the same as nothing being there', async () => {
    thawClock();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    answers(pagesOf([], { total: 5, unsorted: 5, sorting: 'working' }));
    await show({ at: 'customers' });
    api.readMemoryPages.mockRejectedValue(new WorkspaceApiError('/agents/a1/memory/pages', 401));
    await vi.waitFor(() => vi.advanceTimersByTimeAsync(5000).then(() => expect(times('We could not read these memories.')).toBe(1)));
    expect(times(NOTHING_HERE)).toBe(0);
    vi.useRealTimers();
  });

  it('it couldn’t be read, and Try again reads it', async () => {
    api.readMemoryPages.mockRejectedValueOnce(new WorkspaceApiError('/agents/a1/memory/pages', 503));
    await show({ at: 'customers' });
    expect(times('We could not read these memories.')).toBe(1);
    expect(times(NOTHING_HERE)).toBe(0);
    await press('Try again');
    expect(headings()).toEqual(['Fellside', 'Harbor Dental']);
  });

  it('the last of it was forgotten, and nobody has answered since', async () => {
    answers(pagesOf([topic('goals', 'Goals and plans', lines(9)), topic('market', 'Market', [], [row('w3', 'three', { aboutText: 'the agent' })])]));
    await show({ at: 'market' });
    api.readMemoryPages.mockRejectedValue(new WorkspaceApiError('/agents/a1/memory/pages', 503));
    await press('What Juniper told you');
    await press('Three');
    await press('Forget this');
    await press('Back to Memory');
    await press('Market');
    expect(times(NOTHING_HERE)).toBe(1);
  });

  it('once the last of it was forgotten, its name stays', async () => {
    const memo = row('q1', 'one thing', { aboutText: 'Quarry' });
    answers(pagesOf([topic('market', 'Market', [thing('q', 'Quarry', [{ memories: [memo] }], { more: [renewal] })])]));
    await show({ at: 'market' });
    await press('Quarry note: one thing');
    await press('Forget this');
    await press('1 more');
    answers(pagesOf([], { total: 0 }));
    api.forgetMemory.mockRejectedValue(new WorkspaceApiError('/agents/a1/memory/forget', 409));
    await press('Fellside note: renews in March');
    await press('Forget this');
    await press('Cancel');
    expect(times(NOTHING_HERE)).toBe(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Market' })).toBeInTheDocument();
  });
});

describe('forget all of a thing', () => {
  const forgetFellside = async () => {
    await show({ at: 'customers' });
    await press(SENTENCE);
    await press('Forget all of “Fellside”');
  };

  it('its heading stays, over one row that says so, and what the agent told you about it goes too', async () => {
    await forgetFellside();
    expect(api.forgetMemoryThing.mock.calls).toEqual([['a1', 't-fell']]);
    expect(headings()).toEqual(['Fellside', 'Harbor Dental']);
    expect(listed('Fellside').map((one) => one.textContent)).toEqual(['Forgotten. Juniper won’t remember anything new that mentions “Fellside” unless you ask.Undo']);
    expect(screen.queryByRole('button', { name: '1 more' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'What Juniper told you' })).toBeNull();
    expect(screen.getByText('Forgotten. Juniper won’t remember anything new that mentions “Fellside” unless you ask.')).toHaveFocus();
  });

  it('Undo sends what the answer named, not what the page had, and lands on the heading', async () => {
    api.forgetMemoryThing.mockResolvedValue({ ids: [...EVERYTHING, 'draft'] });
    await forgetFellside();
    await click('Undo forgetting: Everything about “Fellside”');
    expect(api.unforgetMemory.mock.calls).toEqual([['a1', [...EVERYTHING, 'draft']]]);
    expect(listed('Fellside')).toHaveLength(2);
    expect(screen.getByRole('heading', { name: 'Fellside' })).toHaveFocus();
  });

  it('also a thing of single memories, each of which went with it', async () => {
    api.forgetMemoryThing.mockResolvedValue({ ids: ['h1'] });
    await show({ at: 'customers' });
    await press('Harbor Dental signed in May.');
    await press('Forget all of “Harbor Dental”');
    expect(headings()).toEqual(['Fellside', 'Harbor Dental']);
    expect(listed('Harbor Dental').map((one) => one.textContent)).toEqual(['Forgotten. Juniper won’t remember anything new that mentions “Harbor Dental” unless you ask.Undo']);
  });

  it('there was nothing left to forget: no Undo', async () => {
    api.forgetMemoryThing.mockResolvedValue({ ids: [] });
    await forgetFellside();
    expect(listed('Fellside').map((one) => one.textContent)).toEqual(['Forgotten.']);
  });

  it('Undo failed', async () => {
    api.unforgetMemory.mockRejectedValue(new WorkspaceApiError('/agents/a1/memory/unforget', 503));
    await forgetFellside();
    await press(/^Undo/);
    expect(times('We couldn’t bring it back. Try again.')).toBe(1);
    expect(button(/^Undo/)).toHaveFocus();
    // The name can be let go already, so the row promises nothing any more.
    expect(listed('Fellside').map((one) => one.textContent)).toEqual(['Forgotten.UndoWe couldn’t bring it back. Try again.']);
  });

  it('the next change takes the heading away', async () => {
    await forgetFellside();
    answers(pagesOf([topic('customers', 'Customers and partners', [harbor])]));
    await press('Harbor Dental signed in May.');
    await type('Harbor Dental signed in June.');
    expect(headings()).toEqual(['Harbor Dental']);
    expect(button('Harbor Dental signed in June.')).toHaveFocus();
  });

  it('and what was forgotten before it stays away when nobody answers what is there now', async () => {
    await forgetFellside();
    api.readMemoryPages.mockRejectedValue(new WorkspaceApiError('/agents/a1/memory/pages', 503));
    await press('Harbor Dental signed in May.');
    await press('Forget this');
    expect(headings()).toEqual(['Harbor Dental']);
    expect(screen.queryByRole('button', { name: 'What Juniper told you' })).toBeNull();
  });

  it('it is gone meanwhile: the dialog says so, and closing it reads the page again', async () => {
    api.forgetMemoryThing.mockRejectedValue(new WorkspaceApiError('/agents/a1/memory/forget-thing', 409));
    await forgetFellside();
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('This memory has changed in the meantime');
    answers(pagesOf([topic('customers', 'Customers and partners', [harbor])]));
    await press('Cancel');
    expect(headings()).toEqual(['Harbor Dental']);
  });
});

/** A pass writes one thing after the other, and until it has written one that shows its memories one by one. */
describe('the sort goes on while somebody is at it', () => {
  const of = (sentences: MemoryPages['topics'][number]['things'][number]['sentences'], over?: Partial<MemoryPages>) =>
    pagesOf([topic('customers', 'Customers and partners', [thing('t-fell', 'Fellside', sentences)])], over);
  const APART = of([{ memories: [seats] }, { memories: [outage] }, { memories: [renewal] }], { sorting: 'working' });
  const TOGETHER = of([{ text: SENTENCE, memories: [seats, outage] }, { memories: [renewal] }]);
  const SEATS = 'Fellside note: dropped 40 seats';
  const OUTAGE = 'Fellside: HL7 messages stalled for six hours';
  const RENEWAL = 'Fellside note: renews in March';
  const said = () => listed('Fellside').map((one) => one.textContent);
  const reads = () => api.readMemoryPages.mock.calls.length;
  const seconds = (n: number) => act(() => vi.advanceTimersByTimeAsync(n * 1000));
  beforeEach(() => {
    thawClock();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => void vi.useRealTimers());

  it.each([
    ['forgotten', () => press('Forget this'), ['Forgotten.Undo', OUTAGE, RENEWAL]],
    ['corrected', () => type('Fellside dropped 50 seats.'), ['Fellside dropped 50 seats.Undo', OUTAGE, RENEWAL]],
  ])('a line stays what it was while its dialog is open, and is the one that says it was %s', async (_what, change, lines) => {
    answers(APART);
    await show({ at: 'customers' });
    await press(SEATS);
    answers(TOGETHER);
    await seconds(20);
    expect(reads()).toBe(1);
    await change();
    expect(said()).toEqual(lines);
    expect(document.activeElement).toHaveTextContent(/^(Forgotten|Fellside dropped 50 seats)\.$/);
    await seconds(60);
    expect(said()).toEqual(lines);
    await press(/^Undo/);
    await seconds(5);
    expect(said()).toEqual([SENTENCE, RENEWAL]);
  });

  it('an answer that was already on its way doesn’t move it either, and closed without a change it goes on', async () => {
    answers(APART);
    await show({ at: 'customers' });
    let land!: () => void;
    api.readMemoryPages.mockReturnValueOnce(new Promise((done) => (land = () => done(TOGETHER))));
    await seconds(5);
    expect(reads()).toBe(2);
    await press(SEATS);
    land();
    await seconds(20);
    expect(reads()).toBe(2);
    await press('Cancel');
    expect(said()).toEqual([SEATS, OUTAGE, RENEWAL]);
    answers(TOGETHER);
    await seconds(5);
    expect(said()).toEqual([SENTENCE, RENEWAL]);
    await seconds(20);
    expect(reads()).toBe(3);
  });

  it('a sentence that stands apart again by the second change is one row that says so', async () => {
    answers(TOGETHER);
    await show({ at: 'customers' });
    await press(RENEWAL);
    await press('Forget this');
    answers(of([{ memories: [seats] }, { memories: [outage] }]));
    await press(SENTENCE);
    await press('Forget this');
    expect(api.forgetMemory).toHaveBeenLastCalledWith('a1', ['m1', 'm2'], { correctedToo: true });
    expect(said()).toEqual(['Forgotten.Undo']);
    await press(`Undo forgetting: ${SENTENCE}`);
    // And then what is there now is wanted all the same.
    await seconds(5);
    expect(said()).toEqual([SEATS, OUTAGE]);
  });

  it('a line that has become half of a sentence by the second change says it for itself, not for the sentence', async () => {
    answers(APART);
    await show({ at: 'customers' });
    await press(RENEWAL);
    await press('Forget this');
    answers(of([{ text: SENTENCE, memories: [seats, outage] }]));
    await press(SEATS);
    await press('Forget this');
    expect(api.forgetMemory).toHaveBeenLastCalledWith('a1', ['m1'], { correctedToo: true });
    expect(said()).toEqual(['Forgotten.Undo', OUTAGE]);
    expect(button(`Undo forgetting: ${SEATS}`)).toBeInTheDocument();
  });

  it.each([
    ['another topic', pagesOf([topic('goals', 'Goals and plans', [thing('t-fell', 'Fellside', [{ memories: [seats] }])]), topic('customers', 'Customers and partners', [harbor])])],
    ['another thing', pagesOf([topic('customers', 'Customers and partners', [thing('t-else', 'Fell', [{ memories: [seats] }])])])],
    ['a fold', pagesOf([topic('customers', 'Customers and partners', [thing('t-fell', 'Fellside', [{ memories: [outage] }], { more: [seats] })])])],
    ['Finished', pagesOf([topic('customers', 'Customers and partners', [thing('t-fell', 'Fellside', [{ memories: [seats] }], { over: true })])])],
    ['what the agent told', pagesOf([topic('customers', 'Customers and partners', [harbor], [seats])])],
  ])('a line that has gone to %s by the second change stays where it was pressed', async (_where, now) => {
    answers(APART);
    await show({ at: 'customers' });
    await press(RENEWAL);
    await press('Forget this');
    answers(now);
    await press(SEATS);
    await press('Forget this');
    expect(said()).toEqual(['Forgotten.Undo', OUTAGE]);
  });

  it.each([
    ['is gone', pagesOf([topic('customers', 'Customers and partners', [fellside])])],
    ['has gone to another topic', pagesOf([topic('customers', 'Customers and partners', [fellside]), topic('goals', 'Goals and plans', [], [advice])])],
  ])('nor does what the agent told that %s by then', async (_where, now) => {
    answers(pagesOf([customers]));
    await show({ at: 'customers' });
    await press(RENEWAL);
    await press('Forget this');
    answers(now);
    await press('What Juniper told you');
    await press('Offer Fellside a credit.');
    await press('Forget this');
    expect(listed('What Juniper told you').map((one) => one.textContent)).toEqual(['Forgotten.Undo']);
  });

  it.each([
    ['another topic', pagesOf([topic('goals', 'Goals and plans', [fellside]), topic('customers', 'Customers and partners', [harbor])])],
    ['Finished', pagesOf([topic('customers', 'Customers and partners', [{ ...fellside, over: true }])])],
  ])('so does a thing that has gone to %s', async (_where, now) => {
    answers(APART);
    await show({ at: 'customers' });
    await press(RENEWAL);
    await press('Forget this');
    answers(now);
    await press(SEATS);
    await press('Forget all of “Fellside”');
    expect(headings()).toEqual(['Fellside']);
    expect(said()).toEqual(['Forgotten. Juniper won’t remember anything new that mentions “Fellside” unless you ask.Undo']);
  });
});

describe('a line in a fold', () => {
  it('keeps its place and the fold stays open, also after the next change', async () => {
    await show({ at: 'customers' });
    await press('What Juniper told you');
    await press('1 more');
    await press('Fellside note: likes a call before noon');
    await press('Forget this');
    expect(listed('More about Fellside').map((one) => one.textContent)).toEqual(['Forgotten.Undo']);
    answers(pagesOf([{ ...customers, things: [{ ...fellside, more: [] }, harbor, oldpine] }]));
    await press('Offer Fellside a credit.');
    await type('Offer Fellside two credits.');
    expect(listed('What Juniper told you')[0]).toHaveTextContent('Offer Fellside two credits.');
    expect(screen.queryByRole('list', { name: 'More about Fellside' })).toBeNull();
    expect(screen.queryByRole('button', { name: '1 more' })).toBeNull();
  });

  it('says how many are left, and then nothing, when nobody answers what is there now', async () => {
    const two = [row('w1', 'one'), row('w2', 'two')];
    answers(pagesOf([topic('market', 'Market', [thing('q', 'Quarry', [], { more: two })], [row('w3', 'three', { aboutText: 'the agent' })])]));
    await show({ at: 'market' });
    api.readMemoryPages.mockRejectedValue(new WorkspaceApiError('/agents/a1/memory/pages', 503));
    await press('2 more');
    await press('Fellside note: one');
    expect(within(dialog()).getByRole('button', { name: 'Forget all of “Quarry”' })).toBeInTheDocument();
    await press('Forget this');
    await press('Fellside note: two');
    await press('Forget this');
    expect(headings()).toEqual(['Quarry']);
    expect(button('1 more')).toBeInTheDocument();
    await press('What Juniper told you');
    await press('Three');
    await press('Forget this');
    expect(screen.queryAllByRole('heading', { level: 2 })).toEqual([]);
    expect(listed('What Juniper told you').map((one) => one.textContent)).toEqual(['Forgotten.Undo']);
    expect(times(NOTHING_HERE)).toBe(0);
  });

  it('corrected, it has the new words, and not the day the old ones were noted', async () => {
    await show({ at: 'customers' });
    await press('1 more');
    await press('Fellside note: likes a call before noon');
    await type('Fellside likes a call after noon.');
    expect(listed('More about Fellside').map((one) => one.textContent)).toEqual(['Fellside likes a call after noon.Undo']);
  });

  it('a sentence without words of its own is the memory, corrected and forgotten by its id', async () => {
    await show({ at: 'customers' });
    await press('Fellside note: renews in March');
    expect(within(dialog()).getByText(/^From a chat/)).toBeInTheDocument();
    await press('Forget this');
    expect(api.forgetMemory.mock.calls).toEqual([['a1', ['m3'], { correctedToo: true }]]);
  });
});
